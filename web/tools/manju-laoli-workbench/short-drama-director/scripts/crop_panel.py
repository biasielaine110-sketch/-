# -*- coding: utf-8 -*-
"""裁出 4 合 1 图板中的单格，用作派生资产垫图。
由系统 Python 3.14（带 Pillow）以子进程方式调用，避免服务所用的 3.13 缺 PIL。
用法: python crop_panel.py <src_png> <out_png> <variant> <kind>
  variant: base/night/mood/outdoor/...（outdoor 变体不裁）
  kind: scene(2x2田字格,取左上效果图格) / char(1x4横排,取正面全身格)
"""
import sys
from PIL import Image

src, out, variant, kind = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
im = Image.open(src)
W, H = im.size
if kind == "char":
    # 角色 1x4 横排：取第 1 格（正面全身）
    box = (0, 0, W // 4, H)
else:
    # 场景 2x2 田字格：取左上格（效果图）
    box = (0, 0, W // 2, H // 2)
crop = im.crop(box).convert("RGB")
crop.save(out, "PNG", optimize=True)
print(out)
