#!/usr/bin/env python3
"""
HappyWan 按需模块路由切片脚本
用法:
  python3 scripts/slice_context.py --ratio 16:9 --scene dialogue
  python3 scripts/slice_context.py --ratio 16:9 --scene combat --tier R2 --multi [--print]
"""

import argparse
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

COMMON_MODULES = [
    "references/director-decision.md",
    "references/blocking-and-spatial.md",
    "references/camera-and-blocking.md",
    "references/pacing-dialogue-sound.md",
    "references/happywan-native-spec.md",
]

COMBAT_CORE = "references/combat-core-and-physics.md"
COMBAT_MOVES = "references/combat-moves-library.md"
COMBAT_SCENES_MULTI = "references/combat-scenes-and-multi.md"


def main():
    parser = argparse.ArgumentParser(description="按戏份类型与动作档位输出 happywan-director 必读模块清单")
    parser.add_argument("--ratio", choices=["9:16", "16:9"], required=True, help="目标画幅")
    parser.add_argument(
        "--scene",
        choices=["dialogue", "combat", "mixed"],
        default="dialogue",
        help="戏份类型：dialogue(纯文戏)、combat(打斗戏)、mixed(文武混合)",
    )
    parser.add_argument(
        "--tier",
        choices=["R1", "R2", "R3"],
        default="R1",
        help="打斗动作档位：R1(写实格斗)、R2(传统武侠)、R3(玄幻仙侠)",
    )
    parser.add_argument(
        "--multi",
        action="store_true",
        help="是否涉及多人围攻(1v2/1v3/2v2)或需选经典打戏场景底座",
    )
    parser.add_argument("--print", dest="do_print", action="store_true", help="直接打印挂载模块正文")
    args = parser.parse_args()

    modules = list(COMMON_MODULES)
    if args.scene in ("combat", "mixed"):
        modules.append(COMBAT_CORE)
        modules.append(COMBAT_MOVES)
        if args.multi:
            modules.append(COMBAT_SCENES_MULTI)

    tier_info = f" | 档位: {args.tier}" if args.scene in ("combat", "mixed") else ""
    multi_info = " | 多人/场景库: ON" if (args.scene in ("combat", "mixed") and args.multi) else ""
    print(f"=== happywan-director 挂载清单 | 画幅: {args.ratio} | 戏份: {args.scene}{tier_info}{multi_info} ===")
    for rel in modules:
        p = BASE_DIR / rel
        status = "OK" if p.exists() else "MISSING"
        print(f"- {rel} [{status}]")

    if args.do_print:
        for rel in modules:
            p = BASE_DIR / rel
            if p.exists():
                print(f"\n{'=' * 20} {rel} {'=' * 20}\n")
                print(p.read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
