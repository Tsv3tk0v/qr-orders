// Проба на приложението в емулатор срещу истинския местен сървър (виж .github/workflows/android.yml):
//   node android/test/e2e.mjs <apk> <папка от build-local.mjs>
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [apk, appDir] = process.argv.slice(2).map((p) => resolve(p));
const APP = 'bg.qrorders.device';
const PG = process.env.QR_PG_BIN ?? readdirSync('/usr/lib/postgresql').sort().map((v) => `/usr/lib/postgresql/${v}/bin`).at(-1);
const dataDir = mkdtempSync(join(tmpdir(), 'qr-android-'));
mkdirSync('android-shots', { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] });
const sh = (cmd) => { try { return adb('shell', cmd); } catch (e) { return String(e.stdout ?? '') + String(e.stderr ?? ''); } };
let shotNo = 0;
const shot = (name) => { try { writeFileSync(`android-shots/${String(++shotNo).padStart(2, '0')}-${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26, timeout: 60_000 })); } catch { /* без снимка */ } };
const step = (t) => console.log(`\n== ${t}`);
async function until(what, fn, ms = 60_000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(700); }
  shot('ne-dochakah');
  console.log('--- кой какво пуска ---\n', sh('logcat -d -s ActivityTaskManager:I ActivityManager:I RoleService:* RoleControllerServiceImpl:* | grep -iE "START u0|qrorders|launcher|role|kill" | tail -45'));
  console.log('--- сривове ---\n', sh('logcat -b crash -d').slice(-3500));
  console.log(sh('dumpsys activity activities | grep -E "ResumedActivity|mFocused" | head -5'), sh(`logcat -d -t 80 *:W | grep -iE "qrorders|chromium|AndroidRuntime" | tail -40`), texts().join(' | '));
  throw new Error(`не дочаках: ${what} ${last ?? ''}`);
}

// --- Екранът на таблета: какво пише и докосване по надпис ---
let nodes = [];
function dump() {
  sh('uiautomator dump /sdcard/ui.xml');
  const xml = sh('cat /sdcard/ui.xml');
  nodes = [...xml.matchAll(/<node [^>]*>/g)].map(([n]) => {
    const at = (k) => (new RegExp(` ${k}="([^"]*)"`).exec(n)?.[1] ?? '').replace(/&#10;/g, '\n').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(at('bounds'));
    return { text: at('text') || at('content-desc'), x: b ? (Number(b[1]) + Number(b[3])) / 2 : 0, y: b ? (Number(b[2]) + Number(b[4])) / 2 : 0 };
  }).filter((n) => n.text);
  // Системни прозорци, които човек затваря веднъж.
  const full = nodes.some((n) => /^Viewing full screen/i.test(n.text)) && nodes.find((n) => /^got it$/i.test(n.text));
  if (full) { shot('tsyal-ekran'); tap(full); return []; }
  const wait = nodes.find((n) => n.text === 'Wait'); if (wait) { tap(wait); return []; }
  return nodes;
}
const texts = () => { try { return dump().map((n) => n.text); } catch { return []; } };
const find = (re) => dump().find((n) => re.test(n.text));
const inFront = () => /bg\.qrorders\.device/.test(sh('dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"'));
const tap = (n) => sh(`input tap ${Math.round(n.x)} ${Math.round(n.y)}`);

// --- Сървърът ---
let proc; let log = '';
async function start(port) {
  proc = spawn(process.execPath, [join(appDir, 'server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env,
    QR_APP_DIR: appDir, QR_DATA_DIR: dataDir, QR_PG_BIN: PG, QR_PORT: String(port), QR_STOP_ON_STDIN: '1', QR_LOG_CONSOLE: '1' } });
  proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  await until('сървърът', async () => (await fetch(`http://localhost:${port}/api/health`)).ok, 90_000).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  base = `http://localhost:${port}`;
}
const stop = () => { const done = new Promise((r) => proc.once('exit', r)); proc.stdin.end(); return done; };
let base; const jar = new Map();
async function call(method, path, body) {
  const r = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { origin: base, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) } });
  for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); jar.set(k, v.join('=')); }
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const tablet = async (kind) => (await call('GET', '/api/helper/status')).tablets.find((t) => t.kind === kind);
const onlineSince = (kind, since) => until(`${kind} на линия`, async () => { const t = await tablet(kind); return t?.online && new Date(t.lastSeenAt).getTime() > since - 1000 && t; }, 150_000);

try {
  step('сървър в мрежата на таблета');
  await start(8088);
  await call('POST', '/api/setup', { businessName: 'Дюнер Двор', email: 'a@b.bg', password: 'dobra-parola-1' });
  await call('POST', '/api/auth/login', { email: 'a@b.bg', password: 'dobra-parola-1' });
  await call('POST', '/api/admin/menu/items', { name: { bg: 'Дюнер', en: 'Doner' }, priceCents: 950 });
  const { pin, locationId } = await call('GET', '/api/helper/status');

  step('инсталиране; приложението само намира сървъра');
  await sleep(20_000); // новият емулатор да се успокои
  adb('install', '-r', apk);
  const t0 = Date.now();
  console.log(sh(`am start -W -n ${APP}/.MainActivity`));
  await sleep(1500); shot('tarsi');
  const kiosk = await until('избор на роля', () => find(/^Киоск/), 90_000);
  console.log(`намери го за ${Math.round((Date.now() - t0) / 1000)} с`); shot('rolya');

  step('става киоск с ПИН-а на обекта');
  tap(kiosk);
  await until('ПИН', () => find(/ПИН на обекта/));
  for (const d of pin) { const n = nodes.find((x) => x.text === d) ?? find(new RegExp(`^${d}$`)); tap(n); await sleep(250); }
  await until('екранът на киоска', () => tablet('kiosk'), 60_000);
  await sleep(1500); shot('sled-pin');

  step('системният въпрос: начален екран (автостарт)');
  for (let i = 0, calm = 0; i < 10 && calm < 2; i++) {
    const seen = texts().join(' | ');
    console.log(seen.slice(0, 200));
    const set = nodes.find((n) => /^Set as default$/i.test(n.text));
    if (set) {
      calm = 0;
      const mine = nodes.find((n) => /^QR (Orders|поръчки)$/.test(n.text)); if (mine) { tap(mine); await sleep(800); }
      shot('nachalen-ekran'); tap(set);
    } else calm++;
    await sleep(2500);
  }
  const holder = sh('cmd role get-role-holders android.app.role.HOME').trim();
  if (holder !== APP) throw new Error(`не е начален екран: ${holder}`);
  // В нов емулатор Google Play Services се обновява и може да убие приложението. Старият начален екран още е жив
  // и остава отгоре до рестарт на таблета; персоналът натиска „Начало“.
  if (!inFront()) { console.log('приложението е убито от системата; натискам „Начало“'); sh('input keyevent KEYCODE_HOME'); }
  await until('приложението отпред', inFront, 40_000);
  await onlineSince('kiosk', Date.now()); shot('kiosk');
  const version = (await tablet('kiosk')).appVersion;
  if (!version) throw new Error('сървърът не вижда версията на приложението');
  console.log(`версия на приложението: ${version}`);

  step('поръчка от киоска');
  await call('PATCH', `/api/admin/settings/locations/${locationId}`, { kioskTheme: 'tiles' });
  await until('темата „Плочки“ идва сама', () => find(/^English$/), 60_000);
  tap(find(/^Докоснете/));
  const tile = await until('менюто', () => find(/9,50/)); shot('menyu');
  tap(tile);
  await until('в поръчката', () => find(/Към поръчката/)).then(tap);
  await until('поръчай', () => find(/^Поръчай/)).then(tap);
  await until('номер', () => find(/Вашият номер/)); shot('nomer');
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Sofia' });
  if ((await call('GET', `/api/admin/orders?day=${day}`)).length !== 1) throw new Error('поръчката не е на сървъра');

  step('рестарт на таблета: тръгва сам, без докосване');
  adb('reboot'); await sleep(15_000); adb('wait-for-device');
  await until('Android да тръгне', () => sh('getprop sys.boot_completed').trim() === '1', 240_000);
  const booted = Date.now();
  await onlineSince('kiosk', booted); await sleep(3000); shot('sled-restart');
  if (!inFront()) throw new Error('приложението не е отпред след рестарт');

  step('убито приложение и паднал уеб двигател: връщат се сами');
  adb('root'); await sleep(4000); adb('wait-for-device');
  const pid = () => sh(`pidof ${APP}`).trim();
  const old = pid(); sh(`kill -9 ${old}`);
  await until('ново приложение', () => pid() && pid() !== old && inFront(), 60_000);
  await onlineSince('kiosk', Date.now());
  sh(`kill -9 $(ps -A -o PID,NAME | grep webview:sandboxed | awk '{print $1}')`); await sleep(6000);
  if (!inFront()) throw new Error('приложението падна заедно с уеб двигателя');
  await onlineSince('kiosk', Date.now()); shot('sled-srivove');

  step('клиент отваря настройките на таблета: киоскът се връща отпред');
  sh('am start -a android.settings.SETTINGS'); await sleep(1000);
  await until('киоскът отпред', inFront, 20_000);

  step('служебно меню с ПИН-а');
  for (let i = 0; i < 5; i++) sh('input tap 40 40');
  await until('ПИН', () => find(/^(Store PIN|ПИН на обекта)$/)); sh(`input text ${pin}`); tap(find(/^OK$/));
  await until('менюто', () => find(/^(Service menu|Служебно меню)$/)); shot('sluzhebno-menyu');
  tap(find(/^(Change role|Смени ролята)/)); await until('ролите', () => find(/^Кухня/)); tap(find(/^Кухня/));
  await until('ПИН', () => find(/ПИН на обекта/));
  for (const d of pin) { tap(nodes.find((x) => x.text === d) ?? find(new RegExp(`^${d}$`))); await sleep(250); }
  await onlineSince('kitchen', Date.now()); await sleep(2000); shot('kuhnya');
  if (await tablet('kiosk')) throw new Error('старата роля още е в списъка');

  step('сървърът е с нов адрес: таблетът го намира сам и остава свързан');
  await stop(); await sleep(3000); await start(8880);
  await onlineSince('kitchen', Date.now()); await sleep(2000); shot('nov-adres');

  step('сървърът спира и се връща');
  await stop(); await sleep(25_000); shot('bez-vrazka');
  await start(8880); await onlineSince('kitchen', Date.now()); shot('otnovo');

  console.log('\nВсичко мина.');
} catch (e) {
  console.log(`\nНЕУСПЕХ: ${e.stack ?? e}\n--- сървър ---\n${log.slice(-1500)}`);
  process.exitCode = 1;
} finally { await stop(); process.exit(); }
