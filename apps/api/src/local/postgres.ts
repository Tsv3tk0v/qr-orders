import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import pg from 'pg';

/** Вграденият PostgreSQL: потребителят не го вижда. Слуша само на 127.0.0.1. */
export interface PgOptions { binDir: string; dataDir: string; logFile: string; port: number; password: string; log: (m: string) => void }

const exe = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n);

export function run(file: string, args: string[], opt: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: opt.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, ...opt.env } }, (err, out, stderr) => {
      if (err) reject(new Error(`${file.split(/[\\/]/).pop()}: ${(stderr || err.message).trim().slice(0, 800)}`));
      else resolve(out);
    });
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LocalPostgres {
  constructor(readonly o: PgOptions) {}
  bin(n: string) { return join(this.o.binDir, exe(n)); }
  get initialized() { return existsSync(join(this.o.dataDir, 'PG_VERSION')); }
  url(user: 'postgres' | 'qr' | 'qr_app', db = 'qr') {
    return `postgres://${user}:${encodeURIComponent(this.o.password)}@127.0.0.1:${this.o.port}/${db}`;
  }

  async version(): Promise<number> { return Number(/(\d+)/.exec((await run(this.bin('postgres'), ['--version'])).replace(/^\D*/, ''))?.[1]); }

  async init() {
    if (this.initialized) {
      const have = Number(readFileSync(join(this.o.dataDir, 'PG_VERSION'), 'utf8').trim());
      const need = await this.version();
      if (have !== need) throw new Error(`Базата е от PostgreSQL ${have}, а програмата е с ${need}. Върнете предишната версия на QR поръчки.`);
      return;
    }
    this.o.log('първо пускане: създавам базата');
    // Прекъснато първо пускане (спрян ток) оставя непълна папка — започва се наново.
    rmSync(this.o.dataDir, { recursive: true, force: true });
    const pw = `${this.o.dataDir}.pw`;
    writeFileSync(pw, this.o.password, { mode: 0o600 });
    const major = await this.version();
    try {
      await run(this.bin('initdb'), ['-D', this.o.dataDir, '-U', 'postgres', '-E', 'UTF8', '-A', 'scram-sha-256', '--pwfile', pw,
        ...(major >= 17 ? ['--locale-provider=builtin', '--builtin-locale=C.UTF-8', '--locale=C'] : ['--locale=C']),
        ...(major >= 18 ? [] : ['--data-checksums'])], { timeoutMs: 300_000 });
    } finally { rmSync(pw, { force: true }); }
  }

  async running(): Promise<boolean> {
    return run(this.bin('pg_ctl'), ['status', '-D', this.o.dataDir], { timeoutMs: 15_000 }).then(() => true, () => false);
  }

  async start() {
    const opts = [`-p ${this.o.port}`, '-c listen_addresses=127.0.0.1', '-c shared_buffers=64MB', '-c max_connections=40',
      '-c timezone=UTC', '-c log_timezone=UTC', '-c logging_collector=off', "-c lc_messages=C"];
    if (process.platform !== 'win32') opts.push('-c unix_socket_directories=');
    // Работеща база, която още не приема връзки, най-често се възстановява след спиране на тока: изчаква се.
    for (const end = Date.now() + 60_000; await this.running();) {
      if (await this.accepts()) return;
      // Останал процес на друг порт — спира се и се пуска наново.
      if (Date.now() > end) { await this.stop().catch(() => {}); break; }
      await sleep(500);
    }
    // След срив на Windows старите процеси на базата държат паметта ѝ още няколко секунди.
    for (let left = 6; ; left--) {
      try {
        await this.launch(opts);
        // pg_ctl на Windows може да приеме стария postmaster.pid за готова база. Вярваме само на истинска връзка.
        for (const end = Date.now() + 60_000; !(await this.accepts());) {
          if (Date.now() > end || !(await this.running())) throw new Error(`Базата не приема връзки: ${this.logTail()}`);
          await sleep(300);
        }
        return;
      } catch (e) {
        if (!left) throw e;
        this.o.log(`${(e as Error).message}. Опитвам пак.`);
        await sleep(3000);
      }
    }
  }

  private launch(opts: string[]) {
    return new Promise<void>((resolve, reject) => {
      // Без общи потоци: иначе pg_ctl на Windows не „свършва“, докато базата работи.
      const child = spawn(this.bin('pg_ctl'), ['start', '-w', '-t', '120', '-D', this.o.dataDir, '-l', this.o.logFile, '-o', opts.join(' ')],
        { windowsHide: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('exit', (code) => (code === 0 ? resolve()
        : reject(new Error(`Базата не тръгна (код ${code}): ${this.logTail()}`))));
    });
  }

  private logTail() {
    try { return readFileSync(this.o.logFile, 'utf8').trim().split('\n').slice(-4).join(' | ').slice(0, 600); } catch { return ''; }
  }

  async accepts(): Promise<boolean> {
    const c = new pg.Client({ connectionString: this.url('postgres', 'postgres'), connectionTimeoutMillis: 3000 });
    c.on('error', () => {});
    try { await c.connect(); await c.query('SELECT 1'); return true; } catch { return false; } finally { await c.end().catch(() => {}); }
  }

  stop() { return run(this.bin('pg_ctl'), ['stop', '-w', '-t', '60', '-m', 'fast', '-D', this.o.dataDir], { timeoutMs: 70_000 }); }

  async admin<T>(db: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: this.url('postgres', db) });
    c.on('error', () => {});
    await c.connect();
    try { return await fn(c); } finally { await c.end().catch(() => {}); }
  }

  /** Роли и празна база — същите като в db/roles.sql. */
  async ensureDatabase() {
    const pw = this.o.password.replace(/'/g, "''");
    await this.admin('postgres', async (c) => {
      for (const [role, extra] of [['qr', ''], ['qr_app', 'NOSUPERUSER NOBYPASSRLS']] as const) {
        const has = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
        await c.query(`${has ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN PASSWORD '${pw}' ${extra}`);
      }
      if (!(await c.query(`SELECT 1 FROM pg_database WHERE datname = 'qr'`)).rowCount) await c.query('CREATE DATABASE qr OWNER qr');
    });
  }

  private get conn() { return ['-h', '127.0.0.1', '-p', String(this.o.port), '-U', 'postgres', '-d', 'qr']; }

  dump(file: string) {
    return run(this.bin('pg_dump'), ['-Fc', '-Z', '6', '-f', file, ...this.conn], { timeoutMs: 30 * 60_000, env: { PGPASSWORD: this.o.password } });
  }

  /** Заменя базата с архива. */
  async restore(file: string) {
    await this.admin('postgres', async (c) => {
      await c.query('DROP DATABASE IF EXISTS qr WITH (FORCE)');
      await c.query('CREATE DATABASE qr OWNER qr');
    });
    await run(this.bin('pg_restore'), ['--exit-on-error', ...this.conn, file], { timeoutMs: 30 * 60_000, env: { PGPASSWORD: this.o.password } });
  }
}
