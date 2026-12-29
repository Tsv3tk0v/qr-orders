import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { access, constants, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { parseKey } from '../auth/crypto';
import { createPool, withScope, type Db } from '../db/pool';
import { migrate } from '../db/migrate';
import { buildApp } from '../http/app';
import { startJobs } from '../jobs';
import { createMailer } from '../mail';
import { ensureBusinessFolders } from '../menu/import/sftp';
import { resolveSingle } from '../tenancy/repo';
import { VERSION } from '../version';
import { Backups } from './backup';
import { ConfigStore } from './config';
import { startDiscovery, type DiscoveryAnswer } from './discovery';
import type { NativeHost } from './host';
import { identityFrom } from './identity';
import { FileLog } from './log';
import { freePort, LocalPostgres } from './postgres';
import { firewallOk, otherDrives, windowsPrinters } from './windows';

/**
 * Местният сървър (реш. 24): един процес, който сам прави базата, пуска я, пази я, архивира и отговаря на таблетите.
 * На Windows го държи услугата „QR Orders“ (QrOrders.exe service).
 *
 *   <инсталация>/node.exe, server.mjs, web/, migrations/, pgsql/, QrOrders.exe
 *   <данни>/config.json (тайни), pg/ (база), backups/, import/, logs/, public/port.txt
 */
const appDir = process.env.QR_APP_DIR ?? dirname(process.execPath);
const dataDir = process.env.QR_DATA_DIR
  ?? (process.platform === 'win32' ? join(process.env.ProgramData ?? 'C:\\ProgramData', 'QR Orders') : '/var/lib/qr-orders');
const pgBin = process.env.QR_PG_BIN ?? join(appDir, 'pgsql', 'bin');
const webDir = process.env.WEB_DIST ?? join(appDir, 'web');
process.env.QR_MIGRATIONS_DIR ??= join(appDir, 'migrations');

mkdirSync(dataDir, { recursive: true });
const log = new FileLog(join(dataDir, 'logs', 'server.log'));
const cfg = new ConfigStore(dataDir);
const publicDir = join(dataDir, 'public');
const restoreFlag = join(dataDir, 'restore.request');
const startedAt = new Date();

const tryPort = (port: number) => new Promise<boolean>((resolve) => {
  const s = createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)));
});

/** 80 е най-удобен (адресът е без порт); ако е зает от друга програма — следващият свободен. Таблетите го научават сами. */
async function choosePort(): Promise<number> {
  const wanted = process.env.QR_PORT ? [Number(process.env.QR_PORT)] : [cfg.data.port, 80, 8080, 8088, 8880].filter(Boolean);
  for (let round = 0; round < 5; round++) {
    // Собственият порт може още да се освобождава след рестарт.
    if (await tryPort(wanted[0]!)) return wanted[0]!;
    if (!cfg.data.port) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  for (const p of wanted.slice(1)) if (await tryPort(p)) return p;
  return freePort();
}

let stopping = false;
/** Разбужда цикъла: 'restart' = пусни наново (напр. връщане от архив), 'stop' = край. */
let wake: (why: 'restart' | 'stop') => void = () => {};

async function session(): Promise<'restart' | 'stop'> {
  const cleanup: (() => Promise<unknown> | unknown)[] = [];
  try {
    // 1. База
    if (!cfg.data.dbPort || !(await tryPort(cfg.data.dbPort))) {
      const probe = new LocalPostgres({ binDir: pgBin, dataDir: join(dataDir, 'pg'), logFile: '', port: cfg.data.dbPort, password: cfg.data.dbPassword, log: log.info });
      if (!cfg.data.dbPort || !(await probe.running())) cfg.set({ dbPort: await freePort() });
    }
    const pg = new LocalPostgres({ binDir: pgBin, dataDir: join(dataDir, 'pg'), logFile: join(dataDir, 'logs', 'database.log'),
      port: cfg.data.dbPort, password: cfg.data.dbPassword, log: log.info });
    await pg.init();
    await pg.start();
    cleanup.push(() => pg.stop().catch((e) => log.info(`спиране на базата: ${(e as Error).message}`)));
    await pg.ensureDatabase();

    // 2. Връщане от архив, обновяване
    const backups = new Backups(join(dataDir, 'backups'), pg, cfg, VERSION);
    if (existsSync(restoreFlag)) {
      const file = backups.path(readFileSync(restoreFlag, 'utf8').trim());
      unlinkSync(restoreFlag); // еднократно: повреден архив не бива да върти рестарти
      if (file && existsSync(file)) {
        if (cfg.data.version) await backups.create('before-restore').catch((e) => log.info(`архив преди връщане: ${e.message}`));
        log.info(`връщам от архив ${file}`);
        await backups.restore(file);
        log.info('върнато от архив');
      }
    } else if (cfg.data.version && cfg.data.version !== VERSION) {
      log.info(`обновяване ${cfg.data.version} → ${VERSION}: правя архив`);
      await backups.create('before-update');
    }
    await migrate(pg.url('qr'), (m) => log.info(`[миграции] ${m}`));
    cfg.set({ version: VERSION });

    // 3. Сървър
    const db: Db = createPool(pg.url('qr_app'));
    cleanup.push(() => db.end());
    const identity = identityFrom(cfg.data.identityKey);
    const importRoot = join(dataDir, 'import');
    let port = await choosePort();
    let discoveryOk = false;
    const discover = async (nonce?: string): Promise<DiscoveryAnswer> => {
      const biz = await resolveSingle(db);
      return { app: 'qr-orders', id: identity.id, name: biz?.business.name ?? '', port, version: VERSION, needsSetup: !biz,
        publicKey: identity.publicKey, ...(nonce ? { nonce, proof: identity.prove(nonce) } : {}) };
    };
    const tool = join(appDir, 'QrOrders.exe');
    const native: NativeHost = {
      version: VERSION, startedAt, dataDir, importDir: join(importRoot, 'local', 'import'), adminToken: cfg.data.adminToken,
      httpPort: () => port, discover, discoveryOk: () => discoveryOk, databaseOk: () => pg.accepts(), backups,
      backupCopyDir: () => cfg.data.backupCopyDir,
      async setBackupCopyDir(dir) {
        if (dir) {
          await mkdir(dir, { recursive: true });
          const probe = join(dir, '.qr-proba');
          await writeFile(probe, 'ok');
          await access(probe, constants.R_OK);
          rmSync(probe, { force: true });
        }
        cfg.set({ backupCopyDir: dir });
      },
      requestRestore(name) { writeFileSync(restoreFlag, name); setTimeout(() => wake('restart'), 500); },
      firewallOk, otherDrives, logTail: (n) => log.tail(n),
      windowsPrinters: process.platform === 'win32' && existsSync(tool) ? windowsPrinters(tool) : undefined,
    };
    const app: FastifyInstance = await buildApp({ db, baseDomain: 'local.invalid', secretsKey: parseKey(cfg.data.secretsKey),
      qrSecret: cfg.data.qrSecret, contactKey: cfg.data.contactKey, localMode: true, secureCookies: false, trustProxy: false, native,
      logger: { level: 'info', stream: { write: (s: string) => log.write(s) } } });
    await app.register(fastifyStatic, { root: webDir, wildcard: false, index: false,
      setHeaders: (res, path) => {
        res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
        if (path.endsWith('.apk')) res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      } });
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
      return reply.type('text/html').header('Cache-Control', 'no-cache').sendFile('index.html');
    });
    // Отворените живи връзки (SSE) не бива да бавят спирането.
    cleanup.push(async () => { app.server.closeAllConnections(); await app.close(); });
    await app.listen({ host: '0.0.0.0', port });
    port = (app.server.address() as { port: number }).port;
    if (!process.env.QR_PORT) cfg.set({ port });
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(publicDir, 'port.txt'), String(port));

    // 4. Намиране, импорт от папка, фонови задачи, архив
    const disc = startDiscovery(discover, log.info);
    cleanup.push(() => disc.close());
    void disc.ready.then((ok) => { discoveryOk = ok; });
    await ensureBusinessFolders(importRoot, 'local').catch((e) => log.info(`папка за импорт: ${e.message}`));
    cleanup.push(startJobs(db, createMailer(process.env.SMTP_URL || undefined, process.env.MAIL_FROM ?? 'noreply@localhost', log.info),
      { importRoot, importIntervalMin: 2, importHours: [0, 24] }, (m, e) => log.info(`${m}: ${(e as Error)?.message ?? ''}`)));

    const nightly = async () => {
      const setUp = await withScope(db, { platform: true }, async (tx) => (await tx.query('SELECT 1 FROM businesses LIMIT 1')).rowCount);
      if (!setUp) return;
      const last = (await backups.list()).find((b) => b.reason === 'nightly');
      const hours = last ? (Date.now() - last.at.getTime()) / 3_600_000 : Infinity;
      const night = new Date().getHours() === 3;
      // Компютърът може да се изключва нощем — тогава архивът се прави при първа възможност.
      if ((night && hours > 12) || hours > 25) { await backups.create('nightly'); log.info('нощен архив: готов'); }
    };
    const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
      // Без застъпване: пускането на базата може да трае повече от един интервал.
      let busy = false;
      const t = setInterval(() => {
        if (busy) return;
        busy = true;
        void fn().catch((e) => log.info(`${name}: ${(e as Error).message}`)).finally(() => { busy = false; });
      }, ms);
      cleanup.push(() => clearInterval(t));
    };
    every(10 * 60_000, 'архив', nightly);
    let misses = 0;
    every(5_000, 'база', async () => {
      if (stopping) return;
      if (await pg.accepts()) { misses = 0; return; }
      if (++misses < 2) return;
      log.info('базата не отговаря — пускам я наново');
      await pg.start();
      misses = 0;
      log.info('базата работи отново');
    });

    log.info(`QR поръчки ${VERSION} работи на порт ${port}`);
    if (stopping) return 'stop';
    return await new Promise<'restart' | 'stop'>((resolve) => { wake = resolve; });
  } finally {
    wake = () => {};
    for (const fn of cleanup.reverse()) { try { await fn(); } catch (e) { log.info(`спиране: ${(e as Error).message}`); } }
  }
}

function stop(why: string) {
  if (stopping) return;
  stopping = true;
  log.info(`спиране (${why})`);
  wake('stop');
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
process.on('uncaughtException', (e) => { log.info(`неочаквана грешка: ${e.stack ?? e.message}`); process.exitCode = 1; stop('грешка'); setTimeout(() => process.exit(1), 20_000).unref(); });
process.on('unhandledRejection', (e) => log.info(`необработена грешка: ${(e as Error)?.stack ?? String(e)}`));
// Услугата на Windows затваря входа, за да поиска спиране.
if (process.env.QR_STOP_ON_STDIN === '1') { process.stdin.resume(); process.stdin.on('end', () => stop('услугата спира')); process.stdin.on('error', () => stop('услугата спира')); }

log.info(`стартиране ${VERSION} (${process.platform} ${process.arch}, данни: ${dataDir})`);
for (;;) {
  let next: 'restart' | 'stop';
  try { next = await session(); } catch (e) {
    log.info(`не тръгна: ${(e as Error).stack ?? (e as Error).message}`);
    if (stopping) break;
    // Услугата ще опита пак след няколко секунди.
    process.exit(1);
  }
  if (next === 'stop' || stopping) break;
  log.info('рестарт по заявка');
}
log.info('спрян');
process.exit(process.exitCode ?? 0);
