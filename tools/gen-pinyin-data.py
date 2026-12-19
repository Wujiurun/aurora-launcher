#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 src/renderer/js/ui/pinyin-data.js —— 离线字符→拼音表。

数据来源：/usr/share/unicode/Unihan_Readings.txt.bz2（Unicode 联盟 Unihan 数据库，
kHanyuPinlu 频率序优先，其次 kMandarin；去声调、ü→v、每字最多 3 个读音）。
许可：Unicode License v3（见 LICENSES/）。

用法：
  python3 tools/gen-pinyin-data.py           # 扫 renderer 源码里的汉字，重新生成
  python3 tools/gen-pinyin-data.py --stats   # 只打印覆盖率，不写文件
"""
from __future__ import annotations

import bz2
import json
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parent.parent
UNIHAN = pathlib.Path("/usr/share/unicode/Unihan_Readings.txt.bz2")
OUT = ROOT / "src/renderer/js/ui/pinyin-data.js"
SCAN_DIRS = [ROOT / "src/renderer", ROOT / "src/main"]
CJK = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")


def strip_tones(text: str) -> str:
    text = text.replace("ü", "v").replace("Ü", "V")
    text = unicodedata.normalize("NFD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.replace("ê", "e").replace("ɑ", "a").replace("ɛ", "e")
    return re.sub(r"[^a-z]", "", text.lower())


def load_readings() -> dict[str, list[str]]:
    """char -> [读音...]（按 kHanyuPinlu 频次、再 kMandarin 补）"""
    primary: dict[str, list[str]] = {}
    fallback: dict[str, list[str]] = {}
    with bz2.open(UNIHAN, "rt", encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("#") or not line.strip():
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            code, field, value = parts[0], parts[1], parts[2].strip()
            if not code.startswith("U+"):
                continue
            ch = chr(int(code[2:], 16))
            if field == "kHanyuPinlu":
                readings = []
                for token in value.split():
                    m = re.match(r"([^\s(]+)", token)
                    if not m:
                        continue
                    syl = strip_tones(m.group(1))
                    if syl and syl not in readings:
                        readings.append(syl)
                if readings:
                    primary[ch] = readings[:3]
            elif field == "kMandarin":
                syl = strip_tones(value.split()[0]) if value.split() else ""
                if syl:
                    fallback[ch] = [syl]
    merged = dict(fallback)
    merged.update(primary)
    return merged


def corpus_chars() -> set[str]:
    chars: set[str] = set()
    for base in SCAN_DIRS:
        for path in base.rglob("*"):
            if path.suffix not in {".js", ".html", ".css", ".json"}:
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            chars.update(CJK.findall(text))
    return chars


def main() -> int:
    readings = load_readings()
    chars = corpus_chars()
    covered = {ch: readings[ch] for ch in sorted(chars) if ch in readings}
    missing = sorted(ch for ch in chars if ch not in readings)
    print(f"语料汉字 {len(chars)} 个，命中 {len(covered)}，缺 {len(missing)}")
    if missing:
        print("缺字（搜索时按原字跳过，不影响其它字段）：", "".join(missing)[:200])
    if "--stats" in sys.argv:
        return 0

    lines = [
        "/**",
        " * 字符 → 拼音（无声调）。由 tools/gen-pinyin-data.py 自动生成，别手改。",
        " * 来源：Unicode Unihan 数据库的 kHanyuPinlu（频率序）/ kMandarin 字段，",
        " * 许可：Unicode License v3（见 LICENSES/）。每字最多 3 个读音，用于多音字兜底。",
        f" * 收录 {len(covered)} 字（语料里出现的全部汉字，缺 {len(missing)} 个）。",
        " */",
        "export const PINYIN = {",
    ]
    chunk = []
    for ch, reads in covered.items():
        chunk.append(f'  "{ch}": {json.dumps(reads, ensure_ascii=False, separators=(",", ":"))},')
        if len(chunk) == 8:
            lines.extend(chunk)
            chunk = []
    if chunk:
        lines.extend(chunk)
    lines.append("};")
    lines.append("")
    OUT.write_text("\n".join(lines), encoding="utf-8")
    size = OUT.stat().st_size
    print(f"写出 {OUT.relative_to(ROOT)}：{size} B")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
