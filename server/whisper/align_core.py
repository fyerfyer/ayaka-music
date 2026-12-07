#!/usr/bin/env python3
"""歌词对齐共享核心：设备探测、ASR 缓存、人声分离、逐行匹配。

被两个入口复用：
- align_worker.py：Node 常驻 worker（JSON lines，模型只加载一次）
- align_lyrics.py：单次 CLI（调试/手工重跑）

设计约束：
- 不调用 lyric_align 的 interpolate_gaps：它会把连续未匹配行压成同一个时间戳。
  未匹配行的时间映射由 Node 侧 mapping.ts 用原始 LRC 先验完成。
- 段落缓存按音频内容 hash + 模型/语言/VAD/分离设置失效；命中时不加载模型。
"""
from __future__ import annotations

import gc
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any, Callable

VERSION = 2
DEFAULT_SEGMENT_CACHE_DIR = "segments"
DEFAULT_STEM_CACHE_DIR = "stems"


def rewrite_proxy_env() -> None:
    """huggingface_hub 走 httpx，只认 socks5h://；本机 all_proxy=socks:// 会把模型下载直接打挂。"""
    for key in ("all_proxy", "ALL_PROXY"):
        value = os.environ.get(key)
        if value and value.startswith("socks://"):
            os.environ[key] = "socks5h://" + value[len("socks://"):]


def cuda_probe() -> tuple[bool, str | None]:
    try:
        import ctranslate2

        return ctranslate2.get_cuda_device_count() > 0, None
    except Exception as exc:  # pragma: no cover - 环境相关
        return False, str(exc)


def choose_device(device: str, compute_type: str) -> tuple[str, str, str | None]:
    """auto = 有 CUDA 用 CUDA（Pascal 只支持 int8/float32，默认 int8）。"""
    cuda_error: str | None = None
    if device == "auto":
        available, cuda_error = cuda_probe()
        device = "cuda" if available else "cpu"
    if device == "cuda":
        # GTX 1050 Ti（CC 6.1）实测拒绝 float16/int8_float16，int8 映射到 int8_float32
        if compute_type in ("auto", "float16", "int8_float16", "int8_float32"):
            compute_type = "int8"
    else:
        if compute_type == "auto":
            compute_type = "int8"
        if compute_type in ("float16", "int8_float16"):
            compute_type = "int8"
    return device, compute_type, cuda_error


def detect_language(lines: list[str], requested: str = "auto") -> str | None:
    if requested and requested != "auto":
        return requested
    text = "\n".join(lines)
    if re.search(r"[ぁ-んァ-ン]", text):
        return "ja"
    # 纯汉字无法从文本区分中日，交给 ASR 自检测
    return None


def audio_digest(path: str | Path) -> str:
    """完整内容 hash（5MB 音频约 10ms），避免 mtime 变但内容相同的缓存失效。"""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def cache_key(
    audio_hash: str,
    model: str,
    language: str | None,
    vad: bool,
    separate: bool,
    variant: str = "",
) -> str:
    raw = (
        f"v{VERSION}|{audio_hash}|{model}|{language or 'auto'}|{int(vad)}|{int(separate)}|{variant}"
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def load_segments_cache(cache_dir: str | Path | None, key: str) -> list[Any] | None:
    if not cache_dir:
        return None
    path = Path(cache_dir) / DEFAULT_SEGMENT_CACHE_DIR / f"{key}.json"
    if not path.exists():
        return None
    try:
        from lyric_align.model import Segment

        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("version") != VERSION:
            return None
        return [Segment.from_dict(item) for item in data.get("segments", [])]
    except Exception:
        return None


def save_segments_cache(
    cache_dir: str | Path | None,
    key: str,
    segments: list[Any],
    meta: dict[str, Any],
) -> None:
    if not cache_dir:
        return
    path = Path(cache_dir) / DEFAULT_SEGMENT_CACHE_DIR / f"{key}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": VERSION,
        "meta": meta,
        "segments": [segment.to_dict() for segment in segments],
    }
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def clear_model(model: Any) -> None:
    del model
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def load_whisper_model(model_size: str, device: str, compute_type: str) -> Any:
    from faster_whisper import WhisperModel

    return WhisperModel(model_size, device=device, compute_type=compute_type)


def transcribe_segments(
    model: Any,
    audio_path: str | Path,
    *,
    language: str | None,
    beam_size: int = 1,
    vad: bool = False,
    progress: Callable[[float, str], None] | None = None,
) -> list[Any]:
    """返回 lyric_align Segment 列表；按 segment.end / 音频时长回报转写进度。"""
    from faster_whisper import decode_audio
    from lyric_align.model import Segment, Word

    # decode_audio 只用于拿时长；faster-whisper 内部仍会自行解码
    try:
        duration = len(decode_audio(str(audio_path), sampling_rate=16000)) / 16000
    except Exception:
        duration = 0.0

    kwargs: dict[str, Any] = dict(
        language=language,
        word_timestamps=True,
        beam_size=max(1, int(beam_size)),
        vad_filter=bool(vad),
    )
    if vad:
        kwargs["vad_parameters"] = dict(min_silence_duration_ms=500)
    segments_iter, _info = model.transcribe(str(audio_path), **kwargs)
    out: list[Any] = []
    last_report = 0.0
    for seg in segments_iter:
        words = [Word(float(w.start), float(w.end), w.word) for w in (seg.words or [])]
        out.append(Segment(float(seg.start), float(seg.end), seg.text.strip(), words))
        if progress and duration > 0:
            now = time.monotonic()
            if now - last_report > 0.5:
                last_report = now
                progress(min(0.95, max(0.0, float(seg.end) / duration)), f"segment {len(out)}")
    return out


def parse_lyrics(path: str | Path) -> list[str]:
    lines: list[str] = []
    for raw in Path(path).read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if re.fullmatch(r"\[[^\]]+\]", line):
            continue  # 段落标记
        lines.append(line)
    return lines


def separate_available() -> bool:
    try:
        import demucs  # noqa: F401
        import torch  # noqa: F401

        return True
    except Exception:
        return False


def separate_vocals(
    audio_path: str | Path,
    cache_dir: str | Path,
    *,
    model: str = "htdemucs",
    device: str | None = None,
) -> str | None:
    """Demucs 人声分离；未安装返回 None（调用方决定回退混音）。

    用独立包装脚本在子进程里关闭 cuDNN 再跑 Demucs：GTX 1050 Ti + cuDNN 9.28
    实测默认路径报 "GET was unable to find an engine"，关闭 cuDNN 后 GPU 正常。
    显存不足/驱动错误时回退 CPU（慢，但不会让整次对齐失败）。
    """
    if not separate_available():
        return None
    import shutil
    import subprocess

    audio = Path(audio_path)
    # 必须按音频内容 hash 建 stem 目录：所有缓存音频都叫 source.bin，只按文件名
    # 会把第一首歌的人声误用到所有歌（实测踩过）。
    key = f"{model}-{audio_digest(audio)[:16]}"
    stem_dir = Path(cache_dir) / DEFAULT_STEM_CACHE_DIR / key
    stem = stem_dir / "vocals.wav"
    if stem.exists() and stem.stat().st_size > 0:
        return str(stem)
    stem_dir.mkdir(parents=True, exist_ok=True)
    tmp_out = stem_dir / "demucs"
    wrapper = Path(__file__).with_name("demucs_separate.py")
    base = [
        sys.executable,
        str(wrapper),
        "-n", model,
        "--two-stems", "vocals",
        "-o", str(tmp_out),
        str(audio),
    ]
    chosen = device or "cpu"
    try:
        subprocess.run([*base, "-d", chosen], check=True)
    except Exception as exc:
        if chosen != "cuda":
            raise
        human(f"Demucs GPU 分离失败，回退 CPU（会明显变慢）: {exc}")
        subprocess.run([*base, "-d", "cpu"], check=True)
    produced = tmp_out / model / audio.stem / "vocals.wav"
    if not produced.exists():
        raise FileNotFoundError(f"Demucs 完成但未找到 vocal stem: {produced}")
    shutil.move(str(produced), str(stem))
    shutil.rmtree(tmp_out, ignore_errors=True)
    return str(stem)


def align_lines(
    segments: list[Any],
    lines: list[str],
    *,
    window: int = 4,
) -> tuple[list[Any], int, float]:
    """试 auto / auto±1 三个全局 pairing，取匹配数最多且增益足够的那个。

    `auto_pairing` 是“总行数 / 段数”的四舍五入，删掉制作名单后行数从 48→45 就可能
    从 pairing=2 掉到 1，匹配数从 42 掉到 26（实测同一首 INTERCUT OVERDOSE）。
    这里多跑两次纯 Python 匹配（毫秒级），比一次错误 pairing 便宜得多。
    auto+1 只有在匹配数明显增加时才采用，避免 pairing=3 把整首硬塞进错误段落。
    """
    from lyric_align.anchor import align, auto_pairing
    from lyric_align.normalize import default_threshold

    auto = auto_pairing(lines, segments)
    threshold = default_threshold(lines)
    candidates = sorted({max(1, auto - 1), auto, min(3, auto + 1)})
    evaluated: list[tuple[int, list[Any], int, float]] = []
    for pairing in candidates:
        aligned = align(segments, lines, pairing=pairing, threshold=threshold, window=window)
        matched = sum(1 for item in aligned if item.matched)
        mean_score = (
            sum(float(item.score) for item in aligned if item.matched) / matched
            if matched > 0
            else 0.0
        )
        evaluated.append((pairing, aligned, matched, mean_score))
    baseline = next(item for item in evaluated if item[0] == auto)
    best = max(evaluated, key=lambda item: (item[2], item[3]))
    if best[0] != auto:
        required_gain = max(2, int(baseline[2] * 0.1))
        if best[2] - baseline[2] < required_gain:
            best = baseline
    return best[1], best[0], threshold


def aligned_to_json(aligned: list[Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in aligned:
        out.append(
            {
                "text": item.line,
                "start": None if item.start is None else round(float(item.start), 3),
                "end": None if item.end is None else round(float(item.end), 3),
                "matched": bool(item.matched),
                "score": round(float(item.score), 3),
            }
        )
    return out


def json_line(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def human(message: str) -> None:
    sys.stderr.write(message + "\n")
    sys.stderr.flush()
