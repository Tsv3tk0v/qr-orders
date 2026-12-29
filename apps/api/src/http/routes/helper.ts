import { timingSafeEqual } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { hostname } from 'node:os';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DEVICE_KINDS } from '@qr/shared';
import { withScope, type Tx } from '../../db/pool';
import { AuthError, audit, resetAccess } from '../../auth/service';
import { newTabletPin } from '../../devices/repo';
import { ipOf, isOnline } from '../../devices/online';
import { lanAddresses } from '../../local/lan';
import { locationChannel, publish } from '../../orders/events';
import * as orders from '../../orders/repo';
import { queryPrinter } from '../../print/service';
import { buildLocationTicket } from '../../print/ticket';
import { VERSION } from '../../version';
import { requireAuth } from '../app';

/** Заявка от самия компютър, на който е сървърът — по адрес и по име (срещу подменен DNS). */
export function isOnServer(req: FastifyRequest): boolean {
  const ip = req.ip.replace(/^::ffff:/, '');
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
  return (ip === '127.0.0.1' || ip === '::1') && ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

type Level = 'ok' | 'warn' | 'error' | 'info';
/** Един ред в „Помощник“. Текстът е в интерфейса по `id` + `code`. */
export interface Check { id: string; level: Level; code: string; data?: Record<string, unknown> }

interface TestOrder {
  id: string; number: number; startedAt: number; kitchen: boolean; board: boolean;
  printer: { ok: boolean; error: string | null } | null; stage: 'cooking' | 'ready' | 'done';
}

/** „Помощник“ (реш. 24): проверява сървър, мрежа, таблети и принтер и помага да се оправят. Само местен вариант. */
export async function helperRoutes(app: FastifyInstance) {
  const { db, native } = app.deps;
  let test: TestOrder | null = null;
  const bid = (req: FastifyRequest) => (req.realm as { businessId: string }).businessId;
  const run = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) => withScope(db, { businessId: bid(req) }, fn);
  const location = (req: FastifyRequest) => {
    const t = req.tenant;
    if (t.kind !== 'business' || !t.location) throw new AuthError('not_found', 404);
    return { ...t.location, businessName: t.business.name };
  };
  const manage = { preHandler: requireAuth('settings.manage') };

  app.get('/status', manage, async (req) => {
    const loc = location(req);
    const checks: Check[] = [];
    const add = (id: string, level: Level, code: string, data?: Record<string, unknown>) => checks.push({ id, level, code, data });

    // --- Сървър ---
    if (native) {
      add('database', (await native.databaseOk()) ? 'ok' : 'error', (await native.databaseOk()) ? 'ok' : 'down');
      const fs = await statfs(native.dataDir).catch(() => null);
      if (fs) {
        const freeGb = Math.round((fs.bavail * fs.bsize) / 1e8) / 10;
        add('disk', freeGb < 1 ? 'error' : freeGb < 5 ? 'warn' : 'ok', freeGb < 5 ? 'low' : 'ok', { freeGb });
      }
      const last = (await native.backups.list())[0];
      const hours = last ? (Date.now() - last.at.getTime()) / 3_600_000 : Infinity;
      const b = native.backups.last;
      if (b && !b.ok) add('backup', 'error', 'failed', { error: b.error });
      else if (!last) add('backup', 'info', 'none');
      else add('backup', hours > 30 ? 'warn' : 'ok', hours > 30 ? 'old' : 'ok', { at: last.at });
      const copy = native.backupCopyDir();
      if (!copy) add('backupCopy', 'warn', 'none');
      else add('backupCopy', b?.copyError ? 'error' : 'ok', b?.copyError ? 'failed' : 'ok', { dir: copy, error: b?.copyError });
    }

    // --- Мрежа ---
    const lan = lanAddresses();
    const real = lan.filter((a) => !a.virtual);
    const port = native?.httpPort() ?? 80;
    const urls = (real.length ? real : lan).map((a) => `http://${a.address}${port === 80 ? '' : `:${port}`}`);
    add('network', real.length ? 'ok' : 'error', real.length ? 'ok' : 'none', { urls, hostname: hostname(), port });
    if (native) {
      const fw = await native.firewallOk();
      if (fw !== null) add('firewall', fw ? 'ok' : 'error', fw ? 'ok' : 'blocked');
      add('discovery', native.discoveryOk() ? 'ok' : 'warn', native.discoveryOk() ? 'ok' : 'busy');
    }

    // --- Таблети, принтер, меню ---
    const { devices, l, items } = await run(req, async (tx) => ({
      devices: (await tx.query<{ id: string; kind: string; name: string; appVersion: string | null; lastSeenAt: Date | null }>(
        `SELECT id, kind, name, app_version AS "appVersion", last_seen_at AS "lastSeenAt" FROM devices
         WHERE location_id = $1 AND revoked_at IS NULL AND paired_at IS NOT NULL ORDER BY kind, name`, [loc.id])).rows,
      l: (await tx.query<{ pin: string | null; kind: 'network' | 'windows'; host: string | null; port: number; name: string | null; width: number }>(
        `SELECT tablet_pin AS pin, printer_kind AS kind, printer_host AS host, printer_port AS port, printer_name AS name,
           printer_width AS width FROM locations WHERE id = $1`, [loc.id])).rows[0]!,
      items: (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM menu_items WHERE visible AND approval = 'approved'`)).rows[0]!.n,
    }));
    const tablets = devices.map((d) => ({ ...d, online: isOnline(d.id), ip: ipOf(d.id) }));
    for (const kind of DEVICE_KINDS) {
      const of = tablets.filter((d) => d.kind === kind);
      const on = of.filter((d) => d.online).length;
      add(`tablet.${kind}`, on ? 'ok' : of.length ? 'error' : 'warn', on ? 'ok' : of.length ? 'offline' : 'none', { on, total: of.length });
    }
    const set = l.kind === 'network' ? Boolean(l.host) : Boolean(l.name);
    if (!set) add('printer', 'warn', 'none');
    else if (l.kind === 'network') {
      const q = await queryPrinter(l.host!, l.port);
      const code = !q.reachable ? 'unreachable' : q.paper === 'out' ? 'paper_out' : q.cover === 'open' ? 'cover_open' : q.paper === 'low' ? 'paper_low' : 'ok';
      add('printer', code === 'ok' ? 'ok' : code === 'paper_low' ? 'warn' : 'error', code, { target: l.host });
    } else {
      const names = await native?.windowsPrinters?.list().catch(() => null);
      const last = app.printing.state.get(loc.id);
      const missing = names && !names.includes(l.name!);
      add('printer', missing || (last && !last.ok) ? 'error' : 'ok', missing ? 'missing' : last && !last.ok ? 'failed' : 'ok', { target: l.name });
    }
    add('menu', items ? 'ok' : 'warn', items ? 'ok' : 'empty', { items });

    return { version: VERSION, native: Boolean(native), startedAt: native?.startedAt ?? null, importDir: native?.importDir ?? null,
      checks, tablets, urls, pin: l.pin,
      printer: { kind: l.kind, host: l.host, port: l.port, name: l.name, width: l.width },
      backups: native ? (await native.backups.list()).slice(0, 30) : [], backupCopyDir: native?.backupCopyDir() ?? null, test };
  });

  // --- Таблети ---
  app.post('/pin', manage, (req) => run(req, async (tx) => {
    const pin = newTabletPin();
    await tx.query('UPDATE locations SET tablet_pin = $2 WHERE id = $1', [location(req).id, pin]);
    await audit(tx, bid(req), { action: 'settings.tablet_pin', actorId: req.session!.user.id, ip: req.ip });
    return { pin };
  }));

  // --- Принтер ---
  app.post('/printer/find', manage, () => app.printing.discover());
  app.post('/printer/test', manage, async (req) => {
    const loc = location(req);
    const t = await run(req, (tx) => buildLocationTicket(tx, loc.businessName, {
      locationId: loc.id, number: 88, createdAt: new Date(), locale: 'bg', totalCents: 1300,
      items: [{ qty: 1, name: { bg: 'Пробна бележка: Ю Я Щ Ъ Ж' }, unitCents: 1300, lineCents: 1300, note: null,
        removed: [{ name: { bg: 'лук' } }], addons: [{ name: { bg: 'лют сос' }, qty: 1, priceCents: 50 }] }],
    } as unknown as orders.OrderView, `http://${req.headers.host}/`));
    const s = await app.printing.print(bid(req), loc.id, t.data);
    return { ok: s.ok, error: s.error ?? null };
  });

  // --- Пробна поръчка през целия път: киоск → кухня → табло → бележка; изтрива се сама ---
  const step = (businessId: string, locationId: string, id: string) => {
    const later = (ms: number, fn: () => Promise<unknown>) => setTimeout(() => void fn().catch(() => {}), ms).unref();
    later(12_000, async () => {
      await withScope(db, { businessId }, (tx) => tx.query(
        `UPDATE orders SET status = 'ready', ready_at = now() WHERE id = $1 AND status = 'accepted'`, [id]));
      if (test?.id === id) test.stage = 'ready';
      publish(locationChannel(locationId));
    });
    later(30_000, async () => {
      await withScope(db, { businessId }, (tx) => tx.query('DELETE FROM orders WHERE id = $1 AND is_test', [id]));
      if (test?.id === id) test.stage = 'done';
      publish(locationChannel(locationId));
    });
  };
  app.post('/test-order', manage, async (req) => {
    const loc = location(req);
    if (test && test.stage !== 'done' && Date.now() - test.startedAt < 60_000) return test;
    const o = await run(req, async (tx) => {
      const item = (await tx.query<{ id: string }>(
        `SELECT id FROM menu_items WHERE visible AND approval = 'approved' ORDER BY created_at LIMIT 1`)).rows[0];
      if (!item) throw new AuthError('menu_empty', 409);
      return orders.createOrder(tx, { businessId: bid(req), locationId: loc.id, channel: 'kiosk', locale: 'bg',
        lines: [{ itemId: item.id, qty: 1 }], note: 'ПРОБА', test: true });
    });
    publish(locationChannel(loc.id));
    const online = await run(req, async (tx) => (await tx.query<{ id: string; kind: string }>(
      'SELECT id, kind FROM devices WHERE location_id = $1 AND revoked_at IS NULL', [loc.id])).rows.filter((d) => isOnline(d.id)));
    test = { id: o.id, number: o.number, startedAt: Date.now(), stage: 'cooking', printer: null,
      kitchen: online.some((d) => d.kind === 'kitchen'), board: online.some((d) => d.kind === 'board') };
    const ticket = await run(req, (tx) => buildLocationTicket(tx, loc.businessName, o, `http://${req.headers.host}/o/${o.publicCode}`));
    const s = await app.printing.print(bid(req), loc.id, ticket.data);
    test.printer = { ok: s.ok, error: s.error ?? null };
    step(bid(req), loc.id, o.id);
    return test;
  });

  // --- Архив ---
  const host = () => { if (!native) throw new AuthError('not_found', 404); return native; };
  app.post('/backup', manage, () => host().backups.create('manual'));
  app.get('/drives', manage, async () => ({ drives: await host().otherDrives() }));
  app.put<{ Body: { dir: string | null } }>('/backup-copy', { ...manage, schema: { body: { type: 'object', required: ['dir'],
    additionalProperties: false, properties: { dir: { type: ['string', 'null'], maxLength: 300 } } } } }, async (req) => {
    try { await host().setBackupCopyDir(req.body.dir?.trim() || null); }
    catch { throw new AuthError('folder_not_writable', 400); }
    return { ok: true };
  });
  app.post<{ Body: { name: string } }>('/restore', { preHandler: requireAuth('users.manage'), schema: { body: { type: 'object',
    required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 100 } } } } }, async (req, reply) => {
    const h = host();
    if (!(await h.backups.list()).some((b) => b.name === req.body.name)) throw new AuthError('not_found', 404);
    await run(req, (tx) => audit(tx, bid(req), { action: 'backup.restore', actorId: req.session!.user.id, data: { name: req.body.name }, ip: req.ip }));
    h.requestRestore(req.body.name);
    return reply.code(202).send({ ok: true });
  });

  /** Файл за поддръжка: състояние и последни съобщения, без пароли, поръчки и лични данни. */
  app.get('/support.txt', manage, async (req, reply) => {
    const res = await app.inject({ method: 'GET', url: '/api/helper/status', headers: { host: req.headers.host, cookie: req.headers.cookie } });
    const s = res.json() as Record<string, unknown>;
    delete s.pin; delete s.test;
    const text = [`QR поръчки — файл за поддръжка`, `Направен: ${new Date().toISOString()}`, `Версия: ${VERSION}`,
      `Система: ${process.platform} ${process.arch}, Node ${process.version}`, '', '--- Състояние ---', JSON.stringify(s, null, 2), '',
      '--- Последни съобщения ---', native?.logTail(1500) ?? ''].join('\n');
    const day = new Date().toISOString().slice(0, 10);
    return reply.type('text/plain; charset=utf-8').header('Content-Disposition', `attachment; filename="qr-poddrajka-${day}.txt"`).send(text);
  });

  /**
   * Забравена парола: само от компютъра на сървъра и само от помощната програма, пусната като администратор
   * (тайният ключ е в папка, достъпна само за администратори).
   */
  app.post('/reset-owner', async (req) => {
    const given = Buffer.from(String(req.headers['x-admin-token'] ?? ''));
    const want = Buffer.from(native?.adminToken ?? '');
    if (!native || !isOnServer(req) || given.length !== want.length || !timingSafeEqual(given, want)) throw new AuthError('forbidden', 403);
    if (req.tenant.kind !== 'business') throw new AuthError('not_found', 404);
    const businessId = req.tenant.business.id;
    const password = `qr-${newTabletPin()}-${newTabletPin()}`;
    const email = await withScope(db, { businessId }, async (tx) => {
      const u = (await tx.query<{ email: string }>(
        `SELECT email FROM users WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1`, [businessId])).rows[0];
      if (!u) throw new AuthError('not_found', 404);
      await resetAccess(tx, businessId, u.email, password, 'owner');
      await audit(tx, businessId, { action: 'user.owner_reset_locally', ip: req.ip });
      return u.email;
    });
    return { email, password };
  });
}
