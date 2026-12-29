import { timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { withScope } from '../../db/pool';
import { AuthError, audit, insertUser } from '../../auth/service';
import { insertBusiness, insertLocation } from '../../tenancy/repo';
import { newTabletPin } from '../../devices/repo';
import { newUploadName, readHeader } from '../../local/backup';
import { RateLimiter } from '../ratelimit';
import { isOnServer } from './helper';

/**
 * Първоначална настройка (само на admin.<домейн>, само докато няма админ на платформата).
 * Кодът за настройка се генерира от инсталатора и се показва на екрана му.
 */
export async function setupRoutes(app: FastifyInstance) {
  const { db, setupCode, localMode, baseDomain, native } = app.deps;
  const limiter = new RateLimiter(10, 10 * 60_000, app.deps.rateLimitScale);
  app.addHook('onRequest', async (req) => {
    if (req.tenant.kind !== 'platform') throw new AuthError('not_found', 404);
  });
  const hasAdmin = () => withScope(db, { platform: true }, async (tx) =>
    (await tx.query(`SELECT 1 FROM users WHERE business_id IS NULL LIMIT 1`)).rows.length > 0);

  const hasBusiness = () => withScope(db, { platform: true }, async (tx) =>
    (await tx.query(`SELECT 1 FROM businesses LIMIT 1`)).rows.length > 0);

  app.get('/status', async (req) => ({
    needsSetup: (Boolean(setupCode) || Boolean(native)) && !(localMode ? await hasBusiness() : await hasAdmin()),
    localMode: Boolean(localMode),
    // Местният сървър се настройва от самия компютър и затова не иска код.
    needsCode: !native, native: Boolean(native), onServer: Boolean(native) && isOnServer(req),
  }));

  /** Преместване на нов компютър: вместо нова настройка се качва архив от стария. */
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  app.post('/restore', async (req, reply) => {
    if (!native || !isOnServer(req)) throw new AuthError('setup_on_server', 403);
    if (await hasBusiness()) throw new AuthError('already_set_up', 409);
    await mkdir(native.backups.dir, { recursive: true });
    const name = newUploadName();
    const file = join(native.backups.dir, name);
    await pipeline(req.body as NodeJS.ReadableStream, createWriteStream(file, { mode: 0o600 }));
    try { await readHeader(file); } catch { await rm(file, { force: true }); throw new AuthError('bad_backup', 400); }
    native.requestRestore(name);
    return reply.code(202).send({ ok: true });
  });

  app.post<{ Body: { code?: string; email: string; password: string; name?: string; businessName?: string } }>('/', { schema: { body: {
    type: 'object', required: ['email', 'password'], additionalProperties: false, properties: {
      code: { type: 'string', maxLength: 64 }, email: { type: 'string', maxLength: 254 },
      password: { type: 'string', maxLength: 200 }, name: { type: 'string', maxLength: 100 },
      businessName: { type: 'string', minLength: 1, maxLength: 120 } } } } },
  async (req, reply) => {
    if (!limiter.allow(req.ip)) throw new AuthError('rate_limited', 429);
    if (native) {
      if (!isOnServer(req)) throw new AuthError('setup_on_server', 403);
    } else {
      const given = Buffer.from((req.body.code ?? '').trim().toUpperCase());
      const expected = Buffer.from((setupCode ?? '').toUpperCase());
      if (!setupCode || given.length !== expected.length || !timingSafeEqual(given, expected)) {
        throw new AuthError('invalid_setup_code', 401);
      }
    }
    if (localMode) {
      // Офлайн режим: бизнес + обект с киоск + собственик наведнъж; без админ на платформата.
      if (!req.body.businessName?.trim()) throw new AuthError('validation', 400);
      const owner = await withScope(db, { platform: true }, async (tx) => {
        await tx.query('LOCK TABLE businesses IN SHARE ROW EXCLUSIVE MODE');
        if ((await tx.query(`SELECT 1 FROM businesses LIMIT 1`)).rows.length) throw new AuthError('already_set_up', 409);
        const b = await insertBusiness(tx, { slug: 'local', name: req.body.businessName!.trim() }, baseDomain);
        const l = await insertLocation(tx, b.id, { slug: 'main', name: req.body.businessName!.trim(), qrEnabled: false, kioskEnabled: true }, baseDomain);
        // Бележката няма QR: адресът на статуса работи само в WiFi мрежата на обекта.
        await tx.query('UPDATE locations SET ticket_qr = false, tablet_pin = $2 WHERE id = $1', [l.id, newTabletPin()]);
        // Автоматичният импорт чете от папка на същия компютър, затова е включен веднага.
        if (native) await tx.query('INSERT INTO import_settings (business_id, sftp_enabled) VALUES ($1, true)', [b.id]);
        const u = await insertUser(tx, b.id, { email: req.body.email, name: req.body.name, role: 'owner', password: req.body.password });
        await audit(tx, b.id, { action: 'setup.completed', actorId: u.id, data: { mode: 'local' }, ip: req.ip });
        return u;
      });
      return reply.code(201).send(owner);
    }
    const user = await withScope(db, { platform: true }, async (tx) => {
      await tx.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
      if ((await tx.query(`SELECT 1 FROM users WHERE business_id IS NULL LIMIT 1`)).rows.length) {
        throw new AuthError('already_set_up', 409);
      }
      const u = await insertUser(tx, null, { email: req.body.email, name: req.body.name, role: 'platform_admin',
        password: req.body.password });
      await audit(tx, null, { action: 'setup.completed', actorId: u.id, ip: req.ip });
      return u;
    });
    return reply.code(201).send(user);
  });
}
