#!/usr/bin/env python3
"""歌词对齐常驻 worker：Node 启动一次，模型复用；空闲由 Node 侧杀进程卸载。

协议：stdin/stdout 各一行一个 JSON。
启动：python align_worker.py --model medium --device auto --compute-type int8 \
        --language auto --separate auto --cache-dir <dataDir>/cache/lyrics-align
请求：{"id":"...","audio":"/path","lyrics":["..."],"language":"auto",
       "beamSize":1,"separate":"auto","vad":false}
响应：{"type":"hello"|"progress"|"result"|"error", ...}

段落缓存命中时不会加载 Whisper 模型；Demucs 在独立子进程里跑，跑完释放显存，
然后才加载 Whisper，避免 4GB 显卡上两个模型同时占显存。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any

from align_core import (
    VERSION,
    align_lines,
    aligned_to_json,
    audio_digest,
    cache_key,
    choose_device,
    clear_model,
    detect_language,
    human,
    json_line,
    load_segments_cache,
    load_whisper_model,
    rewrite_proxy_env,
    save_segments_cache,
    separate_available,
    separate_vocals,
    transcribe_segments,
)

_model: Any = None
_model_key: tuple[str, str, str] | None = None
_device = "cpu"
_compute = "int8"


def get_model(model_size: str, device: str, compute_type: str) -> Any:
    global _model, _model_key
    key = (model_size, device, compute_type)
    if _model is not None and _model_key == key:
        return _model
    if _model is not None:
        clear_model(_model)
        _model = None
    _model = load_whisper_model(model_size, device, compute_type)
    _model_key = key
    return _model


def emit_progress(request_id: str, stage: str, progress: float, message: str = "") -> None:
    json_line(
        {
            "type": "progress",
            "id": request_id,
            "stage": stage,
            "progress": max(0.0, min(1.0, float(progress))),
            **({"message": message} if message else {}),
        }
    )


def fail(request_id: str, stage: str, message: str) -> None:
    json_line({"type": "error", "id": request_id, "stage": stage, "message": message})


def handle(job: dict[str, Any], args: argparse.Namespace) -> None:
    global _device, _compute
    request_id = str(job.get("id") or "")
    if not request_id:
        return
    started = time.monotonic()
    stage = "validate"
    try:
        audio = Path(str(job.get("audio") or ""))
        if not audio.exists() or audio.stat().st_size == 0:
            raise RuntimeError(f"音频文件不存在或为空: {audio}")
        lines = [str(line).strip() for line in job.get("lyrics") or [] if str(line).strip()]
        if not lines:
            raise RuntimeError("歌词为空")

        language = detect_language(lines, str(job.get("language") or args.language))
        beam_size = int(job.get("beamSize") or args.beam_size)
        vad = bool(job.get("vad", args.vad))
        separate_mode = str(job.get("separate") or args.separate)
        if separate_mode not in ("off", "auto", "always"):
            separate_mode = "auto"

        stage = "separate"
        asr_audio = audio
        used_separate = False
        if separate_mode != "off":
            available = separate_available()
            if not available and separate_mode == "always":
                raise RuntimeError("Demucs 未安装：pip install torch demucs，或把 lyrics.align.separate 设为 auto/off")
            if available:
                emit_progress(request_id, "separate", 0.02, "Demucs 人声分离")
                try:
                    stem = separate_vocals(
                        audio,
                        args.cache_dir,
                        model=args.demucs_model,
                        device="cuda" if _device == "cuda" else "cpu",
                    )
                    if stem:
                        asr_audio = Path(stem)
                        used_separate = True
                except Exception as exc:
                    human(f"Demucs 分离失败，回退混音: {exc}")
                    emit_progress(request_id, "separate", 0.05, "人声分离失败，回退混音")
            else:
                emit_progress(request_id, "separate", 0.05, "Demucs 未安装，使用混音")

        stage = "cache"
        digest = audio_digest(audio)
        key = cache_key(
            digest,
            args.model,
            language,
            vad,
            used_separate,
            args.demucs_model if used_separate else "",
        )
        segments = load_segments_cache(args.cache_dir, key)
        cache_hit = segments is not None
        actual_device, actual_compute = _device, _compute
        if cache_hit:
            emit_progress(request_id, "transcribe", 0.9, "复用转写缓存")
        else:
            stage = "transcribe"
            emit_progress(request_id, "transcribe", 0.1, "加载 Whisper 模型")
            try:
                model = get_model(args.model, actual_device, actual_compute)
            except Exception as exc:
                if actual_device != "cuda":
                    raise
                human(f"CUDA 模型加载失败，回退 CPU int8: {exc}")
                emit_progress(request_id, "transcribe", 0.12, "CUDA 失败，回退 CPU")
                actual_device, actual_compute = "cpu", "int8"
                globals()["_model"] = None
                globals()["_model_key"] = None
                model = get_model(args.model, actual_device, actual_compute)
                _device, _compute = actual_device, actual_compute

            emit_progress(request_id, "transcribe", 0.2, "转写中")
            try:
                segments = transcribe_segments(
                    model,
                    asr_audio,
                    language=language,
                    beam_size=beam_size,
                    vad=vad,
                    progress=lambda p, message: emit_progress(
                        request_id, "transcribe", 0.2 + p * 0.7, message
                    ),
                )
            except Exception as exc:
                if actual_device != "cuda":
                    raise
                human(f"CUDA 推理失败，回退 CPU int8 重试: {exc}")
                emit_progress(request_id, "transcribe", 0.25, "CUDA 推理失败，回退 CPU")
                globals()["_model"] = None
                globals()["_model_key"] = None
                globals()["_model"] = None
                globals()["_model_key"] = None
                model = get_model(args.model, "cpu", "int8")
                segments = transcribe_segments(
                    model,
                    asr_audio,
                    language=language,
                    beam_size=beam_size,
                    vad=vad,
                    progress=lambda p, message: emit_progress(
                        request_id, "transcribe", 0.25 + p * 0.65, message
                    ),
                )
                actual_device, actual_compute = "cpu", "int8"
                _device, _compute = actual_device, actual_compute

            if not segments:
                raise RuntimeError("转写结果为空（音频可能无人声或过于安静）")
            save_segments_cache(
                args.cache_dir,
                key,
                segments,
                {
                    "model": args.model,
                    "language": language,
                    "vad": vad,
                    "separate": used_separate,
                    "device": actual_device,
                    "computeType": actual_compute,
                },
            )

        stage = "align"
        emit_progress(request_id, "align", 0.95, "逐行匹配")
        aligned, pairing, threshold = align_lines(segments, lines)
        matched = sum(1 for item in aligned if item.matched)
        elapsed = round((time.monotonic() - started) * 1000)
        json_line(
            {
                "type": "result",
                "id": request_id,
                "version": VERSION,
                "model": args.model,
                "device": actual_device,
                "computeType": actual_compute,
                "language": language,
                "separate": used_separate,
                "pairing": pairing,
                "threshold": threshold,
                "segmentCount": len(segments),
                "cacheHit": cache_hit,
                "matched": matched,
                "total": len(aligned),
                "elapsedMs": elapsed,
                "lines": aligned_to_json(aligned),
                # 未匹配行回填用：ASR 段边界 + 文本，Node 侧据此把同一段里的多行
                # 分散到该段实际时间范围，而不是被源歌词的错误旧时间拖到间奏后。
                "segments": [
                    {
                        "start": round(float(segment.start), 3),
                        "end": round(float(segment.end), 3),
                        "text": segment.text,
                    }
                    for segment in segments
                ],
            }
        )
    except Exception as exc:
        human(f"job {request_id} 失败: {exc}")
        fail(request_id, stage, str(exc))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="medium")
    ap.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    ap.add_argument("--compute-type", default="int8")
    ap.add_argument("--language", default="auto")
    ap.add_argument("--separate", default="auto", choices=["off", "auto", "always"])
    ap.add_argument("--demucs-model", default="htdemucs")
    ap.add_argument("--beam-size", type=int, default=1)
    ap.add_argument("--vad", action="store_true")
    ap.add_argument("--cache-dir", default="")
    args = ap.parse_args()
    args.cache_dir = str(Path(args.cache_dir).expanduser()) if args.cache_dir else ""
    rewrite_proxy_env()
    global _device, _compute
    _device, _compute, cuda_error = choose_device(args.device, args.compute_type)
    json_line(
        {
            "type": "hello",
            "version": VERSION,
            "model": args.model,
            "device": _device,
            "computeType": _compute,
            "cudaError": cuda_error,
            "separateAvailable": separate_available(),
            "cacheDir": args.cache_dir,
        }
    )
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            job = json.loads(line)
        except Exception as exc:
            human(f"非法 JSON 请求: {exc}")
            continue
        if job.get("type") == "ping":
            json_line({"type": "pong", "id": job.get("id")})
            continue
        handle(job, args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
