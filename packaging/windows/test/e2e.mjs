// Пълен път на истински Windows: инсталация, услуга, намиране, поръчка, печат, сривове, обновяване, поправка, премахване.
//   node packaging/windows/test/e2e.mjs <първа версия.msi> <втора версия.msi>
import { execFileSync, spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const [msi1, msi2] = process.argv.slice(2).map((p) => resolve(p)); // msiexec иска пълен път
const DATA = join(process.env.ProgramData, 'QR Orders');
const APP = join(process.env.ProgramFiles, 'QR Orders');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (m) => console.log(`\n=== ${m}`);
const ps = (c) => execFileSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8' }).trim();
function msiexec(args, what) {
  const log = join(tmpdir(), `msi-${what}.log`);
  const r = spawnSync('msiexec', [...args, '/qn', '/norestart', '/l*v', log], { stdio: 'inherit' });
  if (r.status !== 0) {
    const t = readFileSync(log, 'utf16le').split(/\r?\n/);
    const i = t.findIndex((l) => /Return value 3|върна.*3/.test(l));
    console.log(t.slice(Math.max(0, i - 40), i + 5).join('\n') || t.slice(-60).join('\n'));
    throw new Error(`msiexec ${what}: ${r.status}`);
  }
}
async function until(what, fn, ms = 120_000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(500); }
  const logs = join(DATA, 'logs');
  for (const f of existsSync(logs) ? readdirSync(logs) : []) console.log(`--- ${f}\n${readFileSync(join(logs, f), 'utf8').slice(-4000)}`);
  throw new Error(`не дочаках: ${what} ${last ?? ''}`);
}
const port = () => Number(readFileSync(join(DATA, 'public', 'port.txt'), 'utf8'));
const healthy = () => until('сървърът', async () => (await fetch(`http://localhost:${port()}/api/health`)).ok);
class Http {
  jar = new Map();
  constructor(host = 'localhost') { this.host = host; }
  get base() { return `http://${this.host}:${port()}`; }
  async req(method, path, body, headers = {}) {
    const origin = port() === 80 ? `http://${this.host}` : this.base;
    const r = await fetch(this.base + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { origin,
      cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } });
    for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); this.jar.set(k, v.join('=')); }
    const t = await r.text(); let json = null; try { json = JSON.parse(t); } catch { /* не е JSON */ }
    return { status: r.status, text: t, json };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}, h) { return this.req('POST', p, b, h); }
}
const procs = (name) => ps(`(Get-CimInstance Win32_Process -Filter "Name='${name}'" | Where-Object { $_.ExecutablePath -like '*QR Orders*' }).ProcessId`).split(/\s+/).filter(Boolean).map(Number);
const kill = (pid) => ps(`Stop-Process -Id ${pid} -Force`);

step('инсталация');
msiexec(['/i', msi1], 'install');
await healthy();
const svc = JSON.parse(ps(`Get-CimInstance Win32_Service -Filter "Name='QrOrders'" | Select-Object State,StartMode,StartName | ConvertTo-Json`));
console.log(svc);
assert.equal(svc.State, 'Running'); assert.equal(svc.StartMode, 'Auto'); assert.match(svc.StartName, /LocalService/i);
assert.match(ps(`(Get-NetFirewallRule -DisplayName 'QR Orders' | Get-NetFirewallApplicationFilter).Program`), /QR Orders\\node\.exe/i);
assert.equal(ps(`(Get-NetFirewallRule -DisplayName 'QR Orders').Profile`), 'Any');
assert.match(ps('powercfg /requests'), /QrOrders|QR/i, 'компютърът трябва да се държи буден');
console.log('порт', port(), '| памет MB', ps(`[math]::Round(((Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*QR Orders*' }) | Measure-Object WorkingSetSize -Sum).Sum/1MB)`));
// Тайните са само за администратори; портът и папката за импорт — за всички.
const acl = (p) => ps(`(Get-Acl -LiteralPath '${p}').Sddl`);
assert.ok(!/;;;(BU|WD|AU)\)/.test(acl(join(DATA, 'config.json'))), acl(join(DATA, 'config.json')));
assert.match(acl(join(DATA, 'public', 'port.txt')), /;;;BU\)/);
assert.ok(existsSync(join(process.env.ProgramData, 'Microsoft\\Windows\\Start Menu\\Programs\\QR поръчки\\QR поръчки – Помощник.lnk')));

step('настройка, намиране, роля');
const owner = new Http();
assert.deepEqual({ ...(await owner.get('/api/setup/status')).json }, { needsSetup: true, localMode: true, needsCode: false, native: true, onServer: true });
assert.match((await owner.get('/')).text, /<div id="root">/);
assert.equal((await owner.req('HEAD', '/app/qr-orders-device.apk')).status, 200);
const lanIp = Object.values(networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal).address;
const who = { email: 'boss@shop.bg', password: 'много-тайна-парола', businessName: 'Дюнер Двор' };
assert.equal((await new Http(lanIp).post('/api/setup', who)).json.error, 'setup_on_server');
assert.equal((await owner.post('/api/setup', who)).status, 201);
assert.deepEqual((await owner.post('/api/auth/login', who && { email: who.email, password: who.password })).json, { stage: 'active' });
const found = await new Promise((res, rej) => {
  const s = createSocket('udp4'); const t = setTimeout(() => rej(new Error('няма отговор по UDP')), 5000);
  s.on('message', (m) => { clearTimeout(t); s.close(); res(JSON.parse(m)); });
  s.send(JSON.stringify({ q: 'qr-orders', nonce: 'abcdefgh12345678' }), 47820, lanIp);
});
assert.equal(found.name, 'Дюнер Двор'); assert.equal(found.port, port());
let st = (await owner.get('/api/helper/status')).json;
console.log(st.checks.map((c) => `${c.level.padEnd(5)} ${c.id} ${c.code}`).join('\n'));
for (const id of ['database', 'disk', 'network', 'firewall', 'discovery']) assert.equal(st.checks.find((c) => c.id === id).level, 'ok', id);
const kiosk = new Http(lanIp);
assert.equal((await kiosk.post('/api/device/claim', { kind: 'kiosk', pin: st.pin, label: 'Киоск' })).json.name, 'Киоск 1');

step('поръчка и печат: мрежов принтер и принтер на Windows');
const jobs = [];
const printer = createServer((s) => { const p = []; s.on('data', (d) => (d[0] === 0x10 ? s.write(Buffer.from([0x12, 0x12])) : p.push(d))); s.on('end', () => { if (p.length) jobs.push(Buffer.concat(p)); s.end(); }); s.on('error', () => {}); });
await new Promise((r) => printer.listen(0, '0.0.0.0', r));
const loc = (await owner.get('/api/admin/settings')).json.locations[0];
const item = (await owner.post('/api/admin/menu/items', { name: { bg: 'Дюнер' }, priceCents: 850 })).json;
const patch = (b) => owner.req('PATCH', `/api/admin/settings/locations/${loc.id}`, b);
await patch({ printerKind: 'network', printerHost: lanIp, printerPort: printer.address().port });
const order = () => kiosk.post('/api/device/kiosk/orders', { lines: [{ itemId: item.id, qty: 1 }] });
let o = (await order()).json;
assert.equal(o.order.number, 1); assert.deepEqual(o.print, { ok: true, error: null });
await until('бележката', async () => jobs.length === 1);
// Принтер на Windows, който пише във файл: проверява целия път услуга → QrOrders.exe → winspool.
const prn = join(tmpdir(), 'qr-ticket.prn'); const prnPublic = 'C:\\Users\\Public\\qr-ticket.prn';
ps(`Add-PrinterDriver -Name 'Generic / Text Only'; Add-PrinterPort -Name '${prnPublic}'; Add-Printer -Name 'POS принтер 80' -DriverName 'Generic / Text Only' -PortName '${prnPublic}'`);
const list = (await owner.post('/api/helper/printer/find')).json;
console.log('принтери:', list);
assert.ok(list.windows.includes('POS принтер 80'));
await patch({ printerKind: 'windows', printerName: 'POS принтер 80' });
assert.deepEqual((await owner.post('/api/helper/printer/test')).json, { ok: true, error: null });
const raw = await until('файла от принтера', async () => existsSync(prnPublic) && readFileSync(prnPublic).length > 1000 && readFileSync(prnPublic), 30_000);
assert.deepEqual([...raw.subarray(0, 5)], [0x1b, 0x40, 0x1d, 0x76, 0x30], 'байтовете трябва да минат непроменени');
await patch({ printerName: 'няма такъв' });
assert.equal((await owner.post('/api/helper/printer/test')).json.error, 'printer_missing');
void prn;

step('сривове: сървърът и базата се вдигат сами');
const nodePid = procs('node.exe')[0]; kill(nodePid);
await until('нов процес', async () => { const p = procs('node.exe'); return p.length && p[0] !== nodePid; }); await healthy();
assert.equal((await owner.get('/api/admin/orders')).json.length, 1);
const pgPid = () => Number(readFileSync(join(DATA, 'pg', 'postmaster.pid'), 'utf8').split('\n')[0]);
const oldPg = pgPid(); kill(oldPg);
await until('базата', async () => pgPid() !== oldPg && (await owner.get('/api/admin/orders')).json?.length === 1);
ps('Stop-Service QrOrders'); assert.equal(procs('postgres.exe').length, 0, 'базата спира с услугата'); assert.equal(procs('node.exe').length, 0);
ps('Start-Service QrOrders'); await healthy();

step('обновяване');
const id = (await owner.get('/api/discover')).json.id;
msiexec(['/i', msi2], 'upgrade'); await healthy();
const d2 = (await owner.get('/api/discover')).json;
assert.equal(d2.id, id); assert.notEqual(d2.version, found.version);
assert.equal((await owner.get('/api/admin/orders')).json.length, 1);
assert.equal((await kiosk.get('/api/device/ping')).json.kind, 'kiosk');
assert.ok(readdirSync(join(DATA, 'backups')).some((n) => n.includes('_before-update')));
assert.equal(ps(`(Get-NetFirewallRule -DisplayName 'QR Orders' | Measure-Object).Count`), '1');

step('архив и връщане');
const b = (await owner.post('/api/helper/backup')).json; console.log(b);
await order();
assert.equal((await owner.post('/api/helper/restore', { name: b.name })).status, 202);
await until('връщането', async () => (await owner.get('/api/admin/orders')).json?.length === 1);

step('поправка (Repair) връща липсващото правило в защитната стена');
ps(`Remove-NetFirewallRule -DisplayName 'QR Orders'`);
assert.equal((await owner.get('/api/helper/status')).json.checks.find((c) => c.id === 'firewall').code, 'blocked');
msiexec(['/fa', msi2], 'repair'); await healthy();
assert.equal((await owner.get('/api/helper/status')).json.checks.find((c) => c.id === 'firewall').code, 'ok');

step('друга програма взема порта ни');
const taken = port(); // на машините на GitHub 80 вече е зает от самия Windows
ps('Stop-Service QrOrders');
const blocker = createServer(() => {}); await new Promise((r, j) => blocker.listen(taken, '0.0.0.0', r).once('error', j));
ps('Start-Service QrOrders');
await until('друг порт', async () => port() !== taken); await healthy(); console.log('порт', taken, '→', port());
assert.equal((await owner.get('/api/discover')).json.id, id);
blocker.close();

step('забравена парола');
const token = JSON.parse(readFileSync(join(DATA, 'config.json'), 'utf8')).adminToken;
const np = (await new Http().post('/api/helper/reset-owner', {}, { 'x-admin-token': token })).json;
assert.equal((await new Http().post('/api/auth/login', np)).json.stage, 'active');
writeFileSync('support.txt', (await (async () => { const h = new Http(); await h.post('/api/auth/login', np); return h.get('/api/helper/support.txt'); })()).text);

step('премахване: програмата я няма, данните остават');
msiexec(['/x', msi2], 'uninstall');
assert.equal(ps(`(Get-Service QrOrders -ErrorAction Ignore | Measure-Object).Count`), '0');
assert.ok(!existsSync(join(APP, 'node.exe'))); assert.ok(existsSync(join(DATA, 'pg', 'PG_VERSION')));
assert.equal(ps(`(Get-NetFirewallRule -DisplayName 'QR Orders' -ErrorAction Ignore | Measure-Object).Count`), '0');
step('повторна инсталация върху старите данни');
msiexec(['/i', msi2], 'reinstall'); await healthy();
assert.equal((await owner.get('/api/discover')).json.id, id);
printer.close();
console.log('\nВСИЧКО МИНА');
process.exit(0);
