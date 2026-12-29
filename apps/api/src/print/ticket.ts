import type { Tx } from '../db/pool';
import type { OrderView } from '../orders/repo';
import { buildTicket, type TicketData } from './escpos';
import { buildRasterTicket, type PaperWidth } from './raster';

/** Бележката на поръчка по настройките на обекта: картинка (по подразбиране) или текст с кодова таблица. */
export async function buildLocationTicket(tx: Tx, businessName: string, o: OrderView, statusUrl: string) {
  const l = (await tx.query<{ name: string; ticketQr: boolean; host: string | null; port: number; codepage: number;
    mode: 'raster' | 'text'; width: PaperWidth }>(
    `SELECT name, ticket_qr AS "ticketQr", printer_host AS host, printer_port AS port, printer_codepage AS codepage,
       printer_mode AS mode, printer_width AS width FROM locations WHERE id = $1`, [o.locationId])).rows[0]!;
  const bg = o.locale === 'bg';
  const t: TicketData = {
    businessName, locationName: l.name, number: o.number, createdAt: new Date(o.createdAt),
    locale: o.locale, items: o.items, totalCents: o.totalCents,
    statusUrl: l.ticketQr ? statusUrl : undefined,
    scanText: bg ? 'Сканирайте, за да следите поръчката си' : 'Scan to follow your order',
    footer: bg ? 'Това не е фискален бон.' : 'This is not a fiscal receipt.',
  };
  return { data: l.mode === 'raster' ? buildRasterTicket(t, l.width) : buildTicket(t, l.codepage),
    printer: l.host ? { host: l.host, port: l.port } : null };
}
