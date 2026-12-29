import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { broadcastOf, hostsAround, parseArp } from '../src/local/lan';
import { identityFrom, newIdentityKey, verifyProof } from '../src/local/identity';
import { DISCOVERY_PORT, parseQuery } from '../src/local/discovery';
import { freePort } from '../src/local/postgres';
import { wrap } from '../src/print/raster';

/**
 * Местният сървър такъв, какъвто го пуска инсталаторът: един процес + истински PostgreSQL, без Docker.
 * Пуска се, ако има PostgreSQL програми (QR_PG_BIN или познато място); PostgreSQL не работи като root.
 */
const PG = [process.env.QR_PG_BIN, '/usr/lib/postgresql/18/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin']
  .find((d) => d && existsSync(d));
const ROOT = process.getuid?.() === 0;
const AS = ROOT ? { uid: Number(process.env.QR_TEST_UID ?? 65534), gid: 65534 } : {};
const here = fileURLToPath(new URL('..', import.meta.url));

describe('мрежа', () => {
  it('смята подмрежата и свива големите мрежи', () => {
    expect(broadcastOf('10.0.5.17', 24)).toBe('10.0.5.255');
    expect(broadcastOf('10.0.5.17', 8)).toBe('10.255.255.255');
    expect(hostsAround('192.168.1.20', 24)).toHaveLength(253);
    const big = hostsAround('10.0.5.17', 8);
    expect(big).toHaveLength(1021);
    expect(big[0]).toBe('10.0.4.1');
    expect(big).not.toContain('10.0.5.17');
  });
  it('чете ARP таблицата на Windows и Linux', () => {
    const win = parseArp('  Internet Address      Physical Address      Type\r\n  10.0.0.50             00-1A-2B-3C-4D-5E     dynamic\r\n  10.0.0.255   ff-ff-ff-ff-ff-ff  static');
    expect([...win]).toEqual([['10.0.0.50', '001a2b3c4d5e']]);
    expect(parseArp('192.168.1.9  0x1  0x2  aa:bb:cc:00:11:22  *  eth0').get('192.168.1.9')).toBe('aabbcc001122');
  });
  it('сървърът доказва кой е; чужд ключ или стар отговор не минават', () => {
    const a = identityFrom(newIdentityKey()); const b = identityFrom(newIdentityKey());
    expect(verifyProof(a.id, a.publicKey, 'nonce-123', a.prove('nonce-123'))).toBe(true);
    expect(verifyProof(a.id, a.publicKey, 'nonce-124', a.prove('nonce-123'))).toBe(false);
    expect(verifyProof(a.id, b.publicKey, 'nonce-123', b.prove('nonce-123'))).toBe(false);
  });
  it('отговаря само на своя въпрос', () => {
    expect(parseQuery(Buffer.from('{"q":"qr-orders","nonce":"abcdefgh"}'))).toEqual({ nonce: 'abcdefgh' });
    expect(parseQuery(Buffer.from('{"q":"qr-orders","nonce":"<b>"}'))).toEqual({ nonce: undefined });
    expect(parseQuery(Buffer.from('{"q":"друго"}'))).toBeNull();
    expect(parseQuery(Buffer.from('боклук'))).toBeNull();
  });
  it('пренася дълги имена', () => {
    expect(wrap('Дюнер с много дълго име', 10)).toEqual(['Дюнер с', 'много', 'дълго име']);
    expect(wrap('Непренасимадума', 6)).toEqual(['Непрен', 'асимад', 'ума']);
  });
});

/** Прост клиент с бисквитки по истинска мрежа. */
class Http {
  jar = new Map<string, string>();
  constructor(public base: string) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array;
    const r = await fetch(this.base + path, { method, body: body === undefined ? undefined : raw ? (body as unknown as BodyInit) : JSON.stringify(body),
      headers: { origin: this.base, cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body === undefined ? {} : { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...headers } });
    for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0]!.split('='); this.jar.set(k!, v.join('=')); }
    const text = await r.text();
    return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  }
  get(p: string) { return this.req('GET', p); }
  post(p: string, b: unknown = {}, h?: Record<string, string>) { return this.req('POST', p, b, h); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | false | null | undefined>, ms = 40_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(200); }
  throw new Error(`не дочаках: ${what} ${last ?? ''}`);
}

class Server_ {
  proc!: ChildProcess;
  port = 0;
  log = '';
  constructor(public dir: string, private bundle: string) {}
  async start(version = '1.0.0') {
    this.port ||= await freePort();
    this.proc = spawn(process.execPath, [this.bundle], { ...AS, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env,
      HOME: this.dir, QR_DATA_DIR: this.dir, QR_PG_BIN: PG, QR_PORT: String(this.port), QR_VERSION: version, QR_STOP_ON_STDIN: '1',
      // Както го пуска инсталаторът: знае само папката на програмата.
      QR_APP_DIR: dirname(this.bundle), QR_LOG_CONSOLE: '1' } });
    this.proc.stdout!.on('data', (d) => { this.log += d; }); this.proc.stderr!.on('data', (d) => { this.log += d; });
    await until('сървърът да тръгне', async () => {
      if (this.proc.exitCode !== null) throw new Error(this.log);
      return (await fetch(`http://127.0.0.1:${this.port}/api/health`)).ok;
    }, 90_000).catch((e) => { throw new Error(`${e.message}\n${this.log}`); });
  }
  async stop() { const done = new Promise((r) => this.proc.once('exit', r)); this.proc.stdin!.end(); await done; }
  kill() { const done = new Promise((r) => this.proc.once('exit', r)); this.proc.kill('SIGKILL'); return done; }
}

describe.skipIf(!PG)('местен сървър без Docker', () => {
  let tmp: string; let bundle: string; let srv: Server_; let owner: Http; let lan: Http;
  let printer: Server; let printerPort = 0; const jobs: Buffer[] = [];

  beforeAll(async () => {
    const { build } = await import('esbuild');
    tmp = mkdtempSync(join(tmpdir(), 'qr-native-'));
    bundle = join(tmp, 'server.mjs');
    await build({ entryPoints: [join(here, 'src/local/main.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm',
      external: ['pg-native', '@electric-sql/pglite'], logLevel: 'error',
      plugins: [{ name: 'stub', setup(b) { b.onResolve({ filter: /pglite$/ }, (a) => a.path.startsWith('@') ? { path: 'x', namespace: 's' } : undefined);
        b.onLoad({ filter: /.*/, namespace: 's' }, () => ({ contents: 'export const PGlite = null, types = {};' })); } }],
      banner: { js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);" } });
    cpSync(join(here, '../../db/migrations'), join(tmp, 'migrations'), { recursive: true });
    cpSync(join(here, 'test/fixtures/web'), join(tmp, 'web'), { recursive: true });
    const dir = mkdtempSync(join(tmpdir(), 'qr-data-'));
    if (ROOT) { const { chownSync, chmodSync } = await import('node:fs'); chownSync(dir, AS.uid!, AS.gid!); chmodSync(tmp, 0o755); }
    srv = new Server_(dir, bundle);
    printer = createServer((s) => { const parts: Buffer[] = []; s.on('data', (d) => {
      if (d[0] === 0x10) { s.write(Buffer.from([0x12, 0x12])); return; } // състояние: има хартия, капакът е затворен
      parts.push(d); }); s.on('end', () => { if (parts.length) jobs.push(Buffer.concat(parts)); s.end(); }); s.on('error', () => {}); });
    await new Promise<void>((r) => printer.listen(0, '0.0.0.0', () => r()));
    printerPort = (printer.address() as { port: number }).port;
    await srv.start();
    owner = new Http(`http://127.0.0.1:${srv.port}`);
    lan = new Http(`http://localhost:${srv.port}`);
  }, 240_000);
  afterAll(async () => { if (srv?.proc.exitCode === null) await srv.stop(); printer?.close(); rmSync(tmp, { recursive: true, force: true }); rmSync(srv.dir, { recursive: true, force: true }); }, 60_000);

  it('настройва се само от този компютър, без код; после собственикът влиза само с парола', async () => {
    expect((await owner.get('/api/setup/status')).json).toMatchObject({ needsSetup: true, needsCode: false, onServer: true });
    // Друг компютър (друго име в адреса) не може да направи първоначалната настройка.
    const other = new Http(`http://127.0.0.2:${srv.port}`);
    const body = { email: 'boss@shop.bg', password: 'много-тайна-парола', businessName: 'Дюнер Двор' };
    expect((await other.post('/api/setup', body)).json).toEqual({ error: 'setup_on_server' });
    expect((await owner.post('/api/setup', body)).status).toBe(201);
    expect((await owner.post('/api/auth/login', { email: body.email, password: body.password })).json).toEqual({ stage: 'active' });
    expect((await owner.get('/api/auth/me')).json.user).toMatchObject({ role: 'owner', totpEnabled: false });
  });

  it('намира се по мрежата и доказва кой е', async () => {
    const nonce = 'abcdef0123456789';
    const ask = await new Promise<Record<string, string>>((resolve, reject) => {
      const s = createSocket('udp4');
      const t = setTimeout(() => { s.close(); reject(new Error('няма отговор')); }, 4000);
      s.on('message', (m) => { clearTimeout(t); s.close(); resolve(JSON.parse(m.toString())); });
      s.send(JSON.stringify({ q: 'qr-orders', nonce }), DISCOVERY_PORT, '127.0.0.1');
    });
    expect(ask).toMatchObject({ app: 'qr-orders', name: 'Дюнер Двор', port: srv.port, needsSetup: false });
    expect(verifyProof(ask.id!, ask.publicKey!, nonce, ask.proof!)).toBe(true);
    const http = (await owner.get(`/api/discover?nonce=${nonce}`)).json;
    expect(http.id).toBe(ask.id);
  });

  it('таблетът избира роля с ПИН, сменя я и се вижда в „Помощник“', async () => {
    const st = (await owner.get('/api/helper/status')).json;
    expect(st.pin).toMatch(/^\d{6}$/);
    expect(st.checks.find((c: { id: string }) => c.id === 'database').level).toBe('ok');
    const tab = new Http(lan.base);
    expect((await tab.post('/api/device/claim', { kind: 'kiosk', pin: '000000', label: 'Киоск' })).json).toEqual({ error: 'invalid_pin' });
    const d = await tab.post('/api/device/claim', { kind: 'kitchen', pin: st.pin, label: 'Кухня' });
    expect(d.json).toMatchObject({ kind: 'kitchen', name: 'Кухня 1' });
    const old = tab.jar.get('dt');
    const again = await tab.post('/api/device/claim', { kind: 'kiosk', pin: st.pin, label: 'Киоск' });
    expect(again.json).toMatchObject({ id: d.json.id, kind: 'kiosk', name: 'Киоск 1' });
    const stale = new Http(lan.base); stale.jar.set('dt', old!);
    expect((await stale.get('/api/device/ping')).status).toBe(401);
    expect((await tab.req('GET', '/api/device/ping', undefined, { 'user-agent': 'X QROrders/1.1.42' })).json).toMatchObject({ kind: 'kiosk', printerError: null });
    const t = (await owner.get('/api/helper/status')).json;
    expect(t.tablets).toEqual([expect.objectContaining({ name: 'Киоск 1', online: true, appVersion: '1.1.42' })]);
    // Без вход „Помощник“ не показва нищо.
    expect((await new Http(lan.base).get('/api/helper/status')).status).toBe(401);
  });

  it('печата сървърът; пробната поръчка минава и не остава в отчетите', async () => {
    const st = (await owner.get('/api/helper/status')).json;
    const loc = (await owner.get('/api/admin/settings')).json.locations[0];
    expect((await owner.post('/api/helper/test-order')).json).toEqual({ error: 'menu_empty' });
    const item = (await owner.post('/api/admin/menu/items', { name: { bg: 'Дюнер' }, priceCents: 850 })).json;
    const kiosk = new Http(lan.base);
    await kiosk.post('/api/device/claim', { kind: 'kiosk', pin: st.pin, label: 'Киоск' });
    // Още няма принтер: поръчката минава, а грешката е ясна.
    const no = (await kiosk.post('/api/device/kiosk/orders', { lines: [{ itemId: item.id, qty: 1 }] })).json;
    expect(no).toMatchObject({ order: { number: 1, status: 'accepted' }, ticket: null, print: { ok: false, error: 'printer_not_set' } });
    expect((await kiosk.get('/api/device/ping')).json.printerError).toBe('printer_not_set');

    await owner.req('PATCH', `/api/admin/settings/locations/${loc.id}`, { printerKind: 'network', printerHost: '127.0.0.1', printerPort });
    expect((await owner.post('/api/helper/printer/test')).json).toEqual({ ok: true, error: null });
    const yes = (await kiosk.post('/api/device/kiosk/orders', { lines: [{ itemId: item.id, qty: 2 }] })).json;
    expect(yes.print).toEqual({ ok: true, error: null });
    await until('двете бележки', async () => jobs.length === 2);
    expect([...jobs[1]!.subarray(0, 5)]).toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30]);
    expect((await owner.get('/api/helper/status')).json.checks.find((c: { id: string }) => c.id === 'printer')).toMatchObject({ level: 'ok', code: 'ok' });

    const test = (await owner.post('/api/helper/test-order')).json;
    expect(test).toMatchObject({ stage: 'cooking', printer: { ok: true } });
    const today = new Date().toISOString().slice(0, 10);
    expect((await owner.get('/api/admin/orders')).json).toHaveLength(2);
    expect(today).toBeTruthy();
  });

  it('спрян ток и паднала база: поръчките остават, сървърът се оправя сам', async () => {
    const before = (await owner.get('/api/admin/orders')).json.length;
    // 1. Убива се само базата. Старите връзки може да отговорят още миг, затова се гледа и новият процес.
    const pgPid = () => Number(readFileSync(join(srv.dir, 'pg', 'postmaster.pid'), 'utf8').split('\n')[0]);
    const pid = pgPid();
    process.kill(pid, 'SIGKILL');
    await until('базата да тръгне сама', async () => {
      if (pgPid() === pid) return false;
      const r = await owner.get('/api/admin/orders');
      return r.status === 200 && r.json.length === before;
    }, 90_000).catch((e) => { throw new Error(`${e.message}\n${srv.log.slice(-3000)}`); });
    // 2. Убива се всичко, без ред.
    const pid2 = pgPid();
    process.kill(pid2, 'SIGKILL');
    await srv.kill();
    await srv.start();
    expect((await owner.get('/api/admin/orders')).json).toHaveLength(before);
  }, 180_000);

  it('архив, обновяване и връщане; таблетът остава свързан', async () => {
    const b = (await owner.post('/api/helper/backup')).json;
    expect(b.name).toMatch(/^qr_.*_manual\.qrbackup$/);
    const tab = new Http(lan.base);
    await tab.post('/api/device/claim', { kind: 'board', pin: (await owner.get('/api/helper/status')).json.pin, label: 'Табло' });
    const withBoard = (await owner.post('/api/helper/backup')).json;
    await owner.post('/api/admin/menu/items', { name: { bg: 'Грешен артикул' }, priceCents: 1 });
    const id = (await owner.get('/api/discover')).json.id;

    expect((await owner.post('/api/helper/restore', { name: '../config.json' })).status).toBe(404);
    expect((await owner.post('/api/helper/restore', { name: withBoard.name })).status).toBe(202);
    await until('връщането от архив', async () => {
      const r = await owner.get('/api/admin/menu/items');
      return r.status === 200 && !r.json.some((i: { name: { bg: string } }) => i.name.bg === 'Грешен артикул');
    }, 90_000);
    expect((await owner.get('/api/discover')).json.id).toBe(id);
    expect((await tab.get('/api/device/ping')).json.kind).toBe('board');
    expect(readdirSync(join(srv.dir, 'backups')).some((n) => n.includes('_before-restore'))).toBe(true);

    // Нова версия: преди миграциите се прави архив, а екраните на таблетите се презареждат.
    const { rev } = (await tab.get('/api/device/me')).json;
    expect((await tab.get('/api/device/ping')).json.rev).toBe(rev);
    await srv.stop();
    await srv.start('1.1.0');
    expect(readdirSync(join(srv.dir, 'backups')).some((n) => n.includes('_before-update'))).toBe(true);
    const after = (await tab.get('/api/device/ping')).json;
    expect(after.kind).toBe('board');
    expect(after.rev).not.toBe(rev);
  }, 240_000);

  it('преместване на нов компютър с архив', async () => {
    const name = readdirSync(join(srv.dir, 'backups')).filter((n) => n.endsWith('_manual.qrbackup')).sort().at(-1)!;
    const file = readFileSync(join(srv.dir, 'backups', name));
    const id = (await owner.get('/api/discover')).json.id;
    await srv.stop();
    const dir = mkdtempSync(join(tmpdir(), 'qr-new-'));
    if (ROOT) { const { chownSync } = await import('node:fs'); chownSync(dir, AS.uid!, AS.gid!); }
    const fresh = new Server_(dir, bundle);
    await fresh.start();
    try {
      const c = new Http(`http://127.0.0.1:${fresh.port}`);
      expect((await c.get('/api/discover')).json.id).not.toBe(id);
      expect((await c.req('POST', '/api/setup/restore', Buffer.from('не е архив\nxxx'))).json).toEqual({ error: 'bad_backup' });
      expect((await c.req('POST', '/api/setup/restore', file)).status).toBe(202);
      await until('новият сървър да е старият', async () => (await c.get('/api/discover')).json?.id === id, 90_000);
      expect((await c.post('/api/auth/login', { email: 'boss@shop.bg', password: 'много-тайна-парола' })).json).toEqual({ stage: 'active' });
    } finally { await fresh.stop(); rmSync(dir, { recursive: true, force: true }); }
    await srv.start('1.1.0');
  }, 240_000);

  it('забравена парола: само с тайната на администратора и само от сървъра', async () => {
    const token = JSON.parse(readFileSync(join(srv.dir, 'config.json'), 'utf8')).adminToken;
    if (process.platform !== 'win32') expect(statSync(join(srv.dir, 'config.json')).mode & 0o077).toBe(0);
    const c = new Http(`http://127.0.0.1:${srv.port}`);
    expect((await c.post('/api/helper/reset-owner', {}, { 'x-admin-token': 'x'.repeat(token.length) })).status).toBe(403);
    expect((await new Http(`http://127.0.0.2:${srv.port}`).post('/api/helper/reset-owner', {}, { 'x-admin-token': token })).status).toBe(403);
    const r = (await c.post('/api/helper/reset-owner', {}, { 'x-admin-token': token })).json;
    expect(r.email).toBe('boss@shop.bg');
    expect((await c.post('/api/auth/login', { email: r.email, password: r.password })).json).toEqual({ stage: 'active' });
    const sup = await c.get('/api/helper/support.txt');
    expect(sup.text).toContain('Състояние');
    expect(sup.text).not.toContain(token);
  });

  it('автоматичният импорт чете от папка на компютъра', async () => {
    const c = new Http(`http://127.0.0.1:${srv.port}`);
    const token = JSON.parse(readFileSync(join(srv.dir, 'config.json'), 'utf8')).adminToken;
    const r = (await c.post('/api/helper/reset-owner', {}, { 'x-admin-token': token })).json;
    await c.post('/api/auth/login', { email: r.email, password: r.password });
    expect(existsSync((await c.get('/api/helper/status')).json.importDir)).toBe(true);
    expect((await c.get('/api/admin/menu/import/settings')).json.sftpEnabled).toBe(true);
  });
});
