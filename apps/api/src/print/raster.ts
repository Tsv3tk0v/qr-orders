import QRCode from 'qrcode';
import { formatPrice, pickText } from '@qr/shared';
import type { TicketData } from './escpos';
import { BIG, BOLD, DIGITS, DIGITS58, SMALL, type Face } from './font';

/**
 * Бележката като картинка (реш. 25). Кирилицата и „€“ излизат еднакво на всеки ESC/POS принтер,
 * без кодови таблици. 80 мм = 576 точки, 58 мм = 384 точки.
 */
export type PaperWidth = 58 | 80;
const DOTS: Record<PaperWidth, number> = { 80: 576, 58: 384 };

class Canvas {
  private rows: Uint8Array[] = [];
  readonly stride: number;
  constructor(readonly width: number) { this.stride = width / 8; }
  get height() { return this.rows.length; }

  space(h: number) { for (let i = 0; i < h; i++) this.rows.push(new Uint8Array(this.stride)); }

  private dot(x: number, y: number) {
    if (x >= 0 && x < this.width) this.rows[y]![x >> 3]! |= 0x80 >> (x & 7);
  }

  private glyph(f: Face, ch: string, x0: number, y0: number) {
    const i = f.chars.indexOf(ch);
    const at = (i < 0 ? f.chars.indexOf('?') : i);
    if (at < 0) return;
    const stride = Math.ceil(f.w / 8);
    const base = at * stride * f.h;
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        if (f.data[base + y * stride + (x >> 3)]! & (0x80 >> (x & 7))) this.dot(x0 + x, y0 + y);
      }
    }
  }

  private put(f: Face, s: string, x: number, y0: number) { [...s].forEach((ch, i) => this.glyph(f, ch, x + i * f.w, y0)); }
  cols(f: Face) { return Math.floor(this.width / f.w); }

  /** Един ред; дългият текст се пренася по думи. */
  text(s: string, f: Face = SMALL, align: 'left' | 'center' = 'left', indent = 0) {
    for (const line of wrap(s, this.cols(f) - indent)) {
      const y = this.height;
      this.space(f.h);
      const w = [...line].length * f.w;
      this.put(f, line, align === 'center' ? Math.floor((this.width - w) / 2) : indent * f.w, y);
    }
  }

  /** Име отляво (пренася се), цена отдясно на първия ред. */
  pair(left: string, right: string, f: Face = SMALL) {
    const lines = wrap(left, this.cols(f) - [...right].length - 1);
    lines.forEach((l, i) => {
      const y = this.height;
      this.space(f.h);
      this.put(f, l, i ? 3 * f.w : 0, y);
      if (i === 0) this.put(f, right, this.width - [...right].length * f.w, y);
    });
  }

  rule() {
    this.space(8);
    const y = this.height;
    this.space(2);
    for (let x = 0; x < this.width; x++) if (x % 12 < 8) { this.dot(x, y); this.dot(x, y + 1); }
    this.space(8);
  }

  qr(value: string) {
    const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const scale = Math.max(3, Math.floor(200 / modules.size));
    const x0 = Math.floor((this.width - modules.size * scale) / 2);
    const y0 = this.height;
    this.space(modules.size * scale);
    for (let r = 0; r < modules.size; r++) for (let c = 0; c < modules.size; c++) {
      if (!modules.get(r, c)) continue;
      for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) this.dot(x0 + c * scale + x, y0 + r * scale + y);
    }
  }

  /** GS v 0 на ленти по 200 реда — евтините принтери имат малка памет. */
  toEscPos(): Buffer {
    const parts: Buffer[] = [];
    for (let y = 0; y < this.height; y += 200) {
      const band = this.rows.slice(y, y + 200);
      parts.push(Buffer.from([0x1d, 0x76, 0x30, 0, this.stride & 0xff, this.stride >> 8, band.length & 0xff, band.length >> 8]),
        Buffer.concat(band));
    }
    return Buffer.concat(parts);
  }

  /** За проверка в тестовете и за преглед: PBM (P4). */
  toPbm(): Buffer {
    return Buffer.concat([Buffer.from(`P4\n${this.width} ${this.height}\n`), ...this.rows.map((r) => Buffer.from(r))]);
  }
}

export function wrap(s: string, cols: number): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of s.trim().split(/\s+/)) {
    while ([...word].length > cols) {
      if (line) { out.push(line); line = ''; }
      out.push([...word].slice(0, cols).join(''));
      word = [...word].slice(cols).join('');
    }
    if (!line) line = word;
    else if ([...line].length + 1 + [...word].length <= cols) line += ` ${word}`;
    else { out.push(line); line = word; }
  }
  out.push(line);
  return out;
}

export function drawTicket(t: TicketData, paper: PaperWidth): Canvas {
  const bg = t.locale === 'bg';
  const c = new Canvas(DOTS[paper]);
  const price = (cents: number) => formatPrice(cents, t.locale).replace(/[\u00a0\u202f]/g, ' ');
  const time = t.createdAt.toLocaleString(bg ? 'bg-BG' : 'en-GB',
    { timeZone: 'Europe/Sofia', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    .replace(/[\u00a0\u202f]/g, ' ');
  c.space(8);
  c.text(t.businessName, BIG, 'center');
  if (t.locationName && t.locationName !== t.businessName) c.text(t.locationName, SMALL, 'center');
  c.rule();
  c.text(bg ? 'ВАШИЯТ НОМЕР' : 'YOUR NUMBER', BOLD, 'center');
  c.space(10);
  c.text(String(t.number), paper === 80 ? DIGITS : DIGITS58, 'center');
  c.space(10);
  c.text(time, SMALL, 'center');
  c.rule();
  for (const it of t.items) {
    c.pair(`${it.qty}× ${pickText(it.name, t.locale)}`, price(it.lineCents), BOLD);
    for (const a of it.addons) c.text(`+ ${a.qty > 1 ? `${a.qty}× ` : ''}${pickText(a.name, t.locale)}`, SMALL, 'left', 3);
    for (const r of it.removed) c.text(`– ${bg ? 'без' : 'no'} ${pickText(r.name, t.locale)}`, SMALL, 'left', 3);
  }
  if (t.items.length) { c.rule(); c.pair(bg ? 'СТОЙНОСТ' : 'TOTAL', price(t.totalCents), BOLD); }
  if (t.statusUrl) { c.space(16); c.qr(t.statusUrl); if (t.scanText) c.text(t.scanText, SMALL, 'center'); }
  c.rule();
  c.text(t.footer, SMALL, 'center');
  return c;
}

export function buildRasterTicket(t: TicketData, paper: PaperWidth = 80): Buffer {
  return Buffer.concat([
    Buffer.from([0x1b, 0x40]),
    drawTicket(t, paper).toEscPos(),
    Buffer.from([0x0a, 0x0a, 0x0a, 0x0a]),
    // Принтерите 58 мм обикновено нямат нож и биха отпечатали командата като знаци.
    paper === 80 ? Buffer.from([0x1d, 0x56, 0x42, 0]) : Buffer.alloc(0),
  ]);
}
