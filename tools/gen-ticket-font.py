#!/usr/bin/env python3
"""Прави растерния шрифт за бележката (apps/api/src/print/font.ts) от DejaVu Sans Mono.
Пуска се само при промяна на шрифта:  python3 tools/gen-ticket-font.py"""
import base64, pathlib
from PIL import Image, ImageDraw, ImageFont
D = '/usr/share/fonts/truetype/dejavu/'
CHARS = [chr(c) for c in range(0x20, 0x7f)] + [chr(c) for c in range(0x400, 0x460)] + list('„“”«»–—…€№•×°·’')
def render(ch, font, w, h, base):
    im = Image.new('1', (w, h), 0); d = ImageDraw.Draw(im); d.fontmode = '1'
    x = round((w - font.getlength(ch)) / 2)
    d.text((x, base), ch, font=font, fill=1, anchor='ls')
    out = bytearray()
    for y in range(h):
        for bx in range((w + 7) // 8):
            b = 0
            for i in range(8):
                px = bx * 8 + i
                if px < w and im.getpixel((px, y)): b |= 0x80 >> i
            out.append(b)
    return bytes(out)
def table(chars, file, size, w, h, base):
    f = ImageFont.truetype(D + file, size)
    return base64.b64encode(b''.join(render(c, f, w, h, base) for c in chars)).decode()
small = table(CHARS, 'DejaVuSansMono.ttf', 20, 12, 24, 19)
bold = table(CHARS, 'DejaVuSansMono-Bold.ttf', 20, 12, 24, 19)
big = table(CHARS, 'DejaVuSansMono-Bold.ttf', 40, 24, 48, 37)
digits58 = table('0123456789', 'DejaVuSans-Bold.ttf', 176, 120, 136, 132)
digits = table('0123456789', 'DejaVuSans-Bold.ttf', 210, 144, 160, 156)
esc = ''.join(CHARS).replace('\\', '\\\\').replace("'", "\\'")
pathlib.Path('apps/api/src/print/font.ts').write_text(f"""// Генериран от tools/gen-ticket-font.py (DejaVu Sans Mono, свободен лиценз). Не се редактира на ръка.
/* eslint-disable */
export const CHARS = '{esc}';
export interface Face {{ w: number; h: number; chars: string; data: Buffer }}
const face = (w: number, h: number, chars: string, b64: string): Face => ({{ w, h, chars, data: Buffer.from(b64, 'base64') }});
export const SMALL = face(12, 24, CHARS, '{small}');
export const BOLD = face(12, 24, CHARS, '{bold}');
export const BIG = face(24, 48, CHARS, '{big}');
export const DIGITS58 = face(120, 136, '0123456789', '{digits58}');
export const DIGITS = face(144, 160, '0123456789', '{digits}');
""", encoding='utf-8')
print('ok')
