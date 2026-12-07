#!/usr/bin/env python3
"""歌词时间轴对齐单次 CLI（调试/手工重跑）；服务端主路径是 align_worker.py。

用法:
  python align_lyrics.py <audio> <lyrics.txt> [--model medium] [--device auto]
      [--compute-type int8] [--language auto] [--separate auto|off|always]
      [--beam-size 1] [--vad] [--cache-dir DIR] [--json]

注意：这里不再调用 lyric_align 的 interpolate_gaps。未匹配行由 Node 侧
mapping.ts 用原始 LRC 的时间轴做稳健映射；CLI 的 LRC 输出只包含高置信行，
JSON 输出包含全部行的 matched/score，便于排查。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from align_core import (
    VERSION,
    aligned_to_json,
    audio_digest,
    cache_key,
    choose_device,
    detect_language,
    json_line,
    load_segments_cache,
    load_whisper_model,
    parse_lyrics,
    rewrite_proxy_env,
    save_segments_cache,
    separate_available,
    separate_vocals,
    transcribe_segments,
    align_lines,
)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("lyrics")
    ap.add_argument("--model", default="medium")
    ap.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    ap.add_argument("--compute-type", default="int8")
    ap.add_argument("--language", default="auto")
    ap.add_argument("--separate", default="auto", choices=["off", "auto", "always"])
    ap.add_argument("--demucs-model", default="htdemucs")
    ap.add_argument("--beam-size", type=int, default=1)
    ap.add_argument("--vad", action="store_true")
    ap.add_argument("--cache-dir", default="")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    rewrite_proxy_env()
    audio = Path(args.audio)
    if not audio.exists():
        print(f"音频不存在: {audio}", file=sys.stderr)
        return 1
    lines = parse_lyrics(args.lyrics)
    if not lines:
        print("歌词文件为空", file=sys.stderr)
        return 1
    language = detect_language(lines, args.language)
    device, compute_type, cuda_error = choose_device(args.device, args.compute_type)
    if cuda_error:
        print(f"CUDA 探测失败: {cuda_error}", file=sys.stderr)

    asr_audio = audio
    used_separate = False
    if args.separate != "off":
        if not separate_available():
            if args.separate == "always":
                print("Demucs 未安装：pip install torch demucs", file=sys.stderr)
                return 2
        else:
            try:
                stem = separate_vocals(
                    audio, args.cache_dir or str(audio.parent / "ayaka-align-cache"),
                    model=args.demucs_model, device=device,
                )
                if stem:
                    asr_audio = Path(stem)
                    used_separate = True
            except Exception as exc:
                print(f"Demucs 分离失败，回退混音: {exc}", file=sys.stderr)

    cache_dir = args.cache_dir or None
    digest = audio_digest(audio)
    key = cache_key(
        digest,
        args.model,
        language,
        args.vad,
        used_separate,
        args.demucs_model if used_separate else "",
    )
    segments = load_segments_cache(cache_dir, key)
    if segments is None:
        model = load_whisper_model(args.model, device, compute_type)
        segments = transcribe_segments(
            model, asr_audio, language=language, beam_size=args.beam_size, vad=args.vad,
        )
        if not segments:
            print("转写结果为空（音频可能无人声或过于安静）", file=sys.stderr)
            return 1
        save_segments_cache(cache_dir, key, segments, {
            "model": args.model, "language": language, "vad": args.vad,
            "separate": used_separate, "device": device, "computeType": compute_type,
        })
    aligned, pairing, threshold = align_lines(segments, lines)
    matched = sum(1 for item in aligned if item.matched)
    print(f"DEVICE {device} {compute_type}", file=sys.stderr)
    print(f"segments: {len(segments)} · pairing: {pairing} · threshold: {threshold}", file=sys.stderr)
    print(f"MATCHED {matched} {len(aligned)}", file=sys.stderr)

    if args.json:
        json_line({
            "version": VERSION,
            "model": args.model,
            "device": device,
            "computeType": compute_type,
            "language": language,
            "separate": used_separate,
            "pairing": pairing,
            "threshold": threshold,
            "segments": len(segments),
            "matched": matched,
            "total": len(aligned),
            "lines": aligned_to_json(aligned),
        })
    else:
        for item in aligned:
            if item.start is None or not item.matched:
                continue
            minutes = int(item.start // 60)
            seconds = item.start - minutes * 60
            sys.stdout.write(f"[{minutes:02d}:{seconds:05.2f}]{item.line}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
