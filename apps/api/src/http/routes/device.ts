import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DEFAULT_BRAND, DEVICE_KINDS, KITCHEN_ACTIONS, LOCALES, type DeviceKind, type KitchenAction, type Locale } from '@qr/shared';
import { withScope } from '../../db/pool';
import { AuthError } from '../../auth/service';
import { claimDevice, deviceByToken, pairDevice, type Device } from '../../devices/repo';
import { seen } from '../../devices/online';
import * as orders from '../../orders/repo';
import { locationChannel, openStream, orderChannel, publish } from '../../orders/events';
import { qrSecondsLeft, qrToken } from '../../orders/qr';
import { buildLocationTicket } from '../../print/ticket';
import { BUILD } from '../../version';
import { RateLimiter } from '../ratelimit';
import { lineSchema } from './public';

const DT = 'dt'; // токен на устройството

declare module 'fastify' {
  interface FastifyRequest { device: Device | null }
}

/** Кухня, табло и киоск в обекта. Удостоверяват се със сдвоено устройство. */
export async function deviceRoutes(app: FastifyInstance) {
  const { db, qrSecret, secureCookies, localMode } = app.deps;
  const pairLimiter = new RateLimiter(10, 10 * 60_000, app.deps.rateLimitScale);
  // Общ лимит за ПИН-а: 6 цифри не се налучкват и ако опитите идват от много адреси.
  const pinLimiter = new RateLimiter(40, 10 * 60_000, app.deps.rateLimitScale);
  app.decorateRequest('device', null);

  const tenant = (req: FastifyRequest) => {
    const t = req.tenant;
    if (t.kind !== 'business') throw new AuthError('not_found', 404);
    return t;
  };
  const bid = (req: FastifyRequest) => tenant(req).business.id;
  const origin = (req: FastifyRequest) => `${secureCookies ? 'https' : 'http'}://${req.headers.host}`;

  const requireDevice = (...kinds: Device['kind'][]) => async (req: FastifyRequest) => {
    const token = req.cookies[DT];
    const d = token ? await withScope(db, { businessId: bid(req) }, (tx) => deviceByToken(tx, token)) : null;
    if (!d) throw new AuthError('device_unpaired', 401);
    const hostLoc = tenant(req).location;
    if (hostLoc && hostLoc.id !== d.locationId) throw new AuthError('wrong_location', 403);
    if (kinds.length && !kinds.includes(d.kind)) throw new AuthError('forbidden', 403);
    req.device = d;
    seen(d.id, req.ip);
  };

  app.post<{ Body: { code: string } }>('/pair', { schema: { body: { type: 'object', required: ['code'],
    properties: { code: { type: 'string', pattern: '^[0-9]{6}$' } } } } }, async (req, reply) => {
    if (!pairLimiter.allow(req.ip)) throw new AuthError('rate_limited', 429);
    const r = await withScope(db, { businessId: bid(req) }, (tx) =>
      pairDevice(tx, bid(req), req.body.code, tenant(req).location?.id ?? null));
    if (!r) throw new AuthError('invalid_code', 401);
    reply.setCookie(DT, r.token, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies,
      maxAge: 60 * 60 * 24 * 365 * 5 });
    return r.device;
  });

  /** Местен вариант: таблетът избира ролята си сам, с ПИН-а на обекта (реш. 25). */
  app.post<{ Body: { kind: DeviceKind; pin: string; label: string } }>('/claim', { schema: { body: { type: 'object',
    required: ['kind', 'pin', 'label'], additionalProperties: false, properties: {
      kind: { type: 'string', enum: [...DEVICE_KINDS] }, pin: { type: 'string', pattern: '^[0-9]{6}$' },
      label: { type: 'string', minLength: 1, maxLength: 40 } } } } }, async (req, reply) => {
    const loc = tenant(req).location;
    if (!localMode || !loc) throw new AuthError('not_found', 404);
    if (!pairLimiter.allow(req.ip) || !pinLimiter.allow('pin')) throw new AuthError('rate_limited', 429);
    const r = await withScope(db, { businessId: bid(req) }, async (tx) => {
      const pin = (await tx.query<{ pin: string | null }>('SELECT tablet_pin AS pin FROM locations WHERE id = $1', [loc.id])).rows[0]?.pin;
      if (!pin || pin !== req.body.pin) return null;
      if (req.body.kind === 'kiosk') await tx.query('UPDATE locations SET kiosk_enabled = true WHERE id = $1', [loc.id]);
      return claimDevice(tx, bid(req), loc.id, { kind: req.body.kind, label: req.body.label, currentToken: req.cookies[DT] });
    });
    if (!r) throw new AuthError('invalid_pin', 401);
    reply.setCookie(DT, r.token, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies,
      maxAge: 60 * 60 * 24 * 365 * 5 });
    return r.device;
  });

  /** Всичко, което екранът трябва да знае: обект и марка. `rev` се сменя при промяна в админ панела. */
  const screen = async (req: FastifyRequest) => {
    const location = await withScope(db, { businessId: bid(req) }, async (tx) => (await tx.query(
      `SELECT l.id, l.slug, l.name, l.qr_enabled AS "qrEnabled", l.kiosk_enabled AS "kioskEnabled",
         CASE l.printer_kind WHEN 'windows' THEN l.printer_name ELSE l.printer_host END IS NOT NULL AS "hasPrinter",
         l.kiosk_theme AS "kioskTheme", l.qr_period_seconds AS "qrPeriodSeconds",
         -- ПИН-ът на обекта отваря и служебното меню на приложението: след смяна таблетите го научават сами.
         CASE WHEN $2 THEN l.tablet_pin END AS "exitPin"
       FROM locations l WHERE l.id = $1`, [req.device!.locationId, Boolean(localMode)])).rows[0]);
    const b = tenant(req).business;
    const business = { name: b.name, theme: b.theme, defaultLocale: b.defaultLocale, enabledLocales: b.enabledLocales,
      brand: { ...DEFAULT_BRAND, ...b.brand } };
    const rev = createHash('sha256').update(JSON.stringify([BUILD, location, business])).digest('hex').slice(0, 16);
    return { location, business, rev };
  };

  /**
   * Таблетът се обажда на 30 с: така „Помощник“ знае, че е жив, а таблетът — че сървърът работи,
   * дали има нова версия или настройка и дали принтерът има проблем.
   */
  app.get('/ping', { preHandler: requireDevice() }, async (req) => {
    const version = /QROrders\/([0-9A-Za-z.]{1,20})/.exec(req.headers['user-agent'] ?? '')?.[1];
    if (version && version !== req.device!.appVersion) {
      await withScope(db, { businessId: bid(req) }, (tx) =>
        tx.query('UPDATE devices SET app_version = $2 WHERE id = $1', [req.device!.id, version]));
    }
    const p = localMode ? app.printing.state.get(req.device!.locationId) : undefined;
    return { rev: (await screen(req)).rev, kind: req.device!.kind, printerError: p && !p.ok ? p.error : null };
  });

  app.get('/me', { preHandler: requireDevice() }, async (req) => ({ device: req.device, localMode: Boolean(localMode), ...await screen(req) }));

  app.get('/stream', { preHandler: requireDevice() }, async (req, reply) => {
    const d = req.device!;
    const snap = d.kind === 'kitchen'
      ? () => withScope(db, { businessId: bid(req) }, (tx) => orders.kitchenSnapshot(tx, d.locationId))
      : () => withScope(db, { businessId: bid(req) }, (tx) => orders.boardSnapshot(tx, d.locationId));
    openStream(req, reply, [locationChannel(d.locationId)], snap);
  });

  /** Текущият QR адрес за таблото; сменя се по настройката на обекта. */
  app.get('/qr', { preHandler: requireDevice('board', 'kiosk') }, async (req) => {
    const period = await withScope(db, { businessId: bid(req) }, async (tx) => (await tx.query<{ p: number }>(
      'SELECT qr_period_seconds AS p FROM locations WHERE id = $1', [req.device!.locationId])).rows[0]!.p);
    return { url: `${origin(req)}/q/${qrToken(qrSecret, req.device!.locationId, period)}`,
      secondsLeft: qrSecondsLeft(period), period };
  });

  app.post<{ Params: { id: string; action: KitchenAction } }>('/orders/:id/:action', {
    preHandler: requireDevice('kitchen'),
    schema: { params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' },
      action: { type: 'string', enum: Object.keys(KITCHEN_ACTIONS) } } } },
  }, async (req) => {
    const d = req.device!;
    const o = await withScope(db, { businessId: bid(req) }, (tx) =>
      orders.applyKitchenAction(tx, bid(req), d.locationId, req.params.id, req.params.action));
    publish(locationChannel(d.locationId));
    publish(orderChannel(o.id));
    return o;
  });

  const ticketFor = (req: FastifyRequest, o: orders.OrderView) => withScope(db, { businessId: bid(req) }, async (tx) => {
    const { data, printer } = await buildLocationTicket(tx, tenant(req).business.name, o, `${origin(req)}/o/${o.publicCode}`);
    return { data, printer };
  });

  /** Местен вариант: печата сървърът. Облак: байтовете отиват до таблета, той е в мрежата на принтера. */
  const printOrder = async (req: FastifyRequest, o: orders.OrderView) => {
    const t = await ticketFor(req, o);
    if (!localMode) return { ticket: { escposBase64: t.data.toString('base64'), printer: t.printer }, print: null };
    const s = await app.printing.print(bid(req), o.locationId, t.data);
    return { ticket: null, print: { ok: s.ok, error: s.error ?? null } };
  };

  /** Киоск: поръчка без QR, приема се автоматично по настройка (реш. 5) + бележка. */
  app.post<{ Body: { lines: orders.LineInput[]; locale?: Locale } }>('/kiosk/orders', {
    preHandler: requireDevice('kiosk'),
    schema: { body: { type: 'object', required: ['lines'], additionalProperties: false, properties: {
      lines: lineSchema, locale: { type: 'string', enum: [...LOCALES] } } } },
  }, async (req, reply) => {
    const d = req.device!;
    const o = await withScope(db, { businessId: bid(req) }, (tx) => orders.createOrder(tx, {
      businessId: bid(req), locationId: d.locationId, channel: 'kiosk', lines: req.body.lines,
      locale: req.body.locale ?? 'bg', deviceId: d.id,
    }));
    publish(locationChannel(d.locationId));
    return reply.code(201).send({ order: o, ...await printOrder(req, o) });
  });

  /** Повторен печат от кухнята или киоска. */
  app.post<{ Params: { id: string } }>('/orders/:id/ticket', { preHandler: requireDevice('kiosk', 'kitchen'),
    schema: { params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } } } },
  async (req) => {
    const o = await withScope(db, { businessId: bid(req) }, (tx) => orders.getOrder(tx, req.params.id));
    if (o.locationId !== req.device!.locationId) throw new AuthError('not_found', 404);
    return printOrder(req, o);
  });
}
