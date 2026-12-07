#!/usr/bin/env python3
"""Demucs 分离包装：在 GTX 1050 Ti / cuDNN 9.28 上，默认 cuDNN 卷积会报
"GET was unable to find an engine to execute this computation"（实测）；
关闭 cuDNN 后同一段音频 GPU 分离正常且更快。这里统一关掉 cuDNN 再调用 demucs。
"""
import sys

import torch

torch.backends.cudnn.enabled = False

import demucs.separate  # noqa: E402

if __name__ == "__main__":
    demucs.separate.main(sys.argv[1:])
