#!/usr/bin/env python3
"""Sostituisce i toFixed() usati per la sola visualizzazione con formatNumber().

Le occorrenze interne (precisione delle quantità, parseFloat, Number) vengono
lasciate intatte: vengono solo convertite le visualizzazioni.
"""
import re
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
FILES = list((ROOT / 'src' / 'renderer').rglob('*.tsx')) + list((ROOT / 'src' / 'renderer').rglob('*.ts'))

SKIP_FILES = {ROOT / 'src' / 'renderer' / 'utils' / 'amountInput.ts'}
SKIP_LINE_MARKERS = ("`L ${", "'M' : 'L'}", '`${index === 0 ? ')
PREFIX_SKIP = ('parseFloat(', 'Number(', '+(', '-(')


def expression_start(text: str, dot_idx: int) -> int:
    i = dot_idx - 1
    while i >= 0:
        ch = text[i]
        if ch.isspace():
            i -= 1
            continue
        if ch in ')]':
            closing, opening = (')', '(') if ch == ')' else (']', '[')
            depth = 0
            while i >= 0:
                if text[i] == closing:
                    depth += 1
                elif text[i] == opening:
                    depth -= 1
                    if depth == 0:
                        break
                i -= 1
            i -= 1
            continue
        if ch.isalnum() or ch in '_.$':
            i -= 1
            continue
        break
    return i + 1


def should_skip(text: str, start: int, decimals: int, line: str) -> bool:
    if decimals == 6:
        return True
    for marker in SKIP_LINE_MARKERS:
        if marker in line:
            return True
    prefix = text[:start].rstrip()
    for token in PREFIX_SKIP:
        if prefix.endswith(token):
            return True
    return False


def process(path: pathlib.Path) -> int:
    original = path.read_text(encoding='utf-8')
    if path in SKIP_FILES:
        return 0
    out = original
    offset = 0
    count = 0
    pattern = re.compile(r'\.toFixed\((\d)\)')
    while True:
        match = pattern.search(out, offset)
        if not match:
            break
        decimals = int(match.group(1))
        dot_idx = match.start()
        start = expression_start(out, dot_idx)
        expr = out[start:dot_idx].strip()
        line_start = out.rfind('\n', 0, dot_idx) + 1
        line_end = out.find('\n', dot_idx)
        line = out[line_start:line_end if line_end != -1 else len(out)]
        if not expr.strip() or should_skip(out, start, decimals, line):
            offset = match.end()
            continue
        replacement = f'formatNumber({expr}, {decimals})'
        out = out[:start] + replacement + out[match.end():]
        offset = start + len(replacement)
        count += 1
    if out != original:
        path.write_text(out, encoding='utf-8')
    return count


def main() -> int:
    total = 0
    for path in FILES:
        n = process(path)
        if n:
            print(f'{path.relative_to(ROOT)}: {n}')
            total += n
    print(f'totale: {total}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
