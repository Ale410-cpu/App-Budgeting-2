#!/usr/bin/env python3
"""Sostituisce <input type="number"> con <AmountInput> e <input type="date"> con <DateInput>."""
import re
import sys


def find_tag_end(text, start):
    """Ritorna l'indice (esclusivo) della fine del tag che inizia a `start`."""
    i = start
    depth = 0
    quote = None
    while i < len(text):
        c = text[i]
        if quote:
            if c == '\\':
                i += 2
                continue
            if c == quote:
                quote = None
            i += 1
            continue
        if c in '"\'':
            quote = c
            i += 1
            continue
        if c == '{':
            depth += 1
        elif c == '}':
            depth -= 1
        elif c == '/' and depth == 0 and i + 1 < len(text) and text[i + 1] == '>':
            return i + 2
        i += 1
    return -1


def convert(content):
    out = content
    changed = 0
    for kind, component in (('number', 'AmountInput'), ('date', 'DateInput')):
        pos = 0
        while True:
            idx = out.find('<input', pos)
            if idx == -1:
                break
            end = find_tag_end(out, idx)
            if end == -1:
                break
            tag = out[idx:end]
            if f'type="{kind}"' in tag:
                new_tag = tag.replace('<input', f'<{component}', 1)
                # Rimuove l'attributo type; se è da solo su una riga elimina
                # anche la riga vuota risultante.
                new_tag = re.sub(rf'\n[ \t]*type="{kind}"[ \t]*\n', '\n', new_tag)
                new_tag = new_tag.replace(f' type="{kind}"', '')
                if kind == 'number':
                    # min/max devono essere numerici per il componente
                    new_tag = re.sub(r'\bmin="([^"]*)"', r'min={\1}', new_tag)
                    new_tag = re.sub(r'\bmax="([^"]*)"', r'max={\1}', new_tag)
                out = out[:idx] + new_tag + out[end:]
                changed += 1
                pos = idx + len(new_tag)
            else:
                pos = idx + 6
    return out, changed


for path in sys.argv[1:]:
    with open(path, encoding='utf-8') as fh:
        content = fh.read()
    new_content, changed = convert(content)
    if changed:
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write(new_content)
    print(f'{path}: {changed} elementi convertiti')
