#!/usr/bin/env python3
"""Riporta indietro la localizzazione dei numeri (formatNumber -> toFixed).

Serve per poter riapplicare lo script con la logica corretta.
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
FILES = list((ROOT / 'src' / 'renderer').rglob('*.tsx')) + list((ROOT / 'src' / 'renderer').rglob('*.ts'))
SKIP = {ROOT / 'src' / 'renderer' / 'utils' / 'italianNumber.ts'}


def reverse(text: str) -> str:
    out = []
    i = 0
    marker = 'formatNumber('
    while True:
        idx = text.find(marker, i)
        if idx == -1:
            out.append(text[i:])
            break
        out.append(text[i:idx])
        # trova la parentesi di chiusura
        depth = 0
        j = idx + len(marker) - 1
        while j < len(text):
            if text[j] == '(':
                depth += 1
            elif text[j] == ')':
                depth -= 1
                if depth == 0:
                    break
            j += 1
        inner = text[idx + len(marker):j]
        # separa l'ultimo argomento (numero di decimali)
        depth = 0
        split = -1
        for k, ch in enumerate(inner):
            if ch in '([{':
                depth += 1
            elif ch in ')]}':
                depth -= 1
            elif ch == ',' and depth == 0:
                split = k
        if split == -1:
            out.append(text[idx:j + 1])
            i = j + 1
            continue
        expr = inner[:split].strip()
        decimals = inner[split + 1:].strip()
        out.append(f'{expr}.toFixed({decimals})')
        i = j + 1
    return ''.join(out)


def main() -> int:
    for path in FILES:
        if path in SKIP:
            continue
        original = path.read_text(encoding='utf-8')
        reverted = reverse(original)
        if reverted != original:
            path.write_text(reverted, encoding='utf-8')
            print(f'reverted: {path.relative_to(ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
