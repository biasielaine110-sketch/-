#!/usr/bin/env python3
"""
happywan-director 技能包完整性与零断链自检脚本
用法:
  python3 scripts/check_package.py
"""

import ast
import re
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def main():
    errors = []
    skill_md = BASE_DIR / "SKILL.md"
    if not skill_md.exists():
        print("[FAIL] 缺少 SKILL.md")
        sys.exit(1)

    content = skill_md.read_text(encoding="utf-8")

    # 1. 检查 YAML frontmatter
    if not content.startswith("---\n"):
        errors.append("SKILL.md 缺少 YAML frontmatter")
    else:
        fm = content.split("---", 2)[1]
        if "name: happywan-director" not in fm:
            errors.append("frontmatter 缺少精确的 name: happywan-director")
        if "description:" not in fm:
            errors.append("frontmatter 缺少 description")

    # 2. 检查 SKILL.md 引用的所有 references/ 和 scripts/ 路径是否真实存在
    referenced = set(re.findall(r"(?:references|scripts)/[A-Za-z0-9_.\-/]+", content))
    for rel in sorted(referenced):
        if not (BASE_DIR / rel).exists():
            errors.append(f"SKILL.md 引用了不存在的文件: {rel}")

    # 3. 检查磁盘上的 references/ 和 scripts/ 是否存在孤立未索引文件
    actual_files = set()
    for folder in ("references", "scripts"):
        d = BASE_DIR / folder
        if d.exists():
            for f in d.iterdir():
                if f.is_file() and not f.name.startswith("."):
                    actual_files.add(f"{folder}/{f.name}")

    orphans = sorted(actual_files - referenced)
    if orphans:
        errors.append(f"存在未在 SKILL.md 索引的孤立文件: {', '.join(orphans)}")

    # 4. 检查所有 Python 脚本语法 (使用 ast.parse 避免生成 __pycache__)
    for py_file in sorted((BASE_DIR / "scripts").glob("*.py")):
        try:
            ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        except SyntaxError as exc:
            errors.append(f"Python 语法错误 {py_file.name}: {exc}")

    if errors:
        print("=== 包级完整性自检 FAIL ===")
        for e in errors:
            print(f"- {e}")
        sys.exit(1)

    print(
        f"=== 包级完整性自检 PASS | 索引模块: {len([f for f in actual_files if f.startswith('references/')])} "
        f"| 可执行脚本: {len([f for f in actual_files if f.startswith('scripts/')])} | 零断链零孤立 ==="
    )
    sys.exit(0)


if __name__ == "__main__":
    main()
