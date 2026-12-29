import { copyFile, mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PORTABLE, type ConfigStore, type LocalConfig } from './config';
import type { LocalPostgres } from './postgres';

/**
 * Архив в един файл .qrbackup: първи ред — JSON с версията и ключовете, след него базата (pg_dump -Fc).
 * С него системата се връща на същия или се мести на нов компютър, без таблетите да се свързват наново.
 */
const EXT = '.qrbackup';
const MAGIC = 'qr-orders-backup';
export const KEEP = 14;

export interface BackupInfo { name: string; size: number; at: Date; reason: string }
interface Header { magic: string; version: string; at: string; reason: string; config: Partial<LocalConfig> }

const NAME = /^qr_(\d{4}-\d{2}-\d{2}_\d{6})_([a-z-]+)\.qrbackup$/;

export class Backups {
  last: { ok: boolean; at: Date; error?: string; copyError?: string } | null = null;
  private busy: Promise<unknown> = Promise.resolve();
  constructor(readonly dir: string, private pg: LocalPostgres, private cfg: ConfigStore, private version: string) {}

  async list(): Promise<BackupInfo[]> {
    const out: BackupInfo[] = [];
    for (const name of await readdir(this.dir).catch(() => [])) {
      const m = NAME.exec(name);
      if (!m) continue;
      const s = await stat(join(this.dir, name)).catch(() => null);
      if (s) out.push({ name, size: s.size, at: s.mtime, reason: m[2]! });
    }
    return out.sort((a, b) => b.at.getTime() - a.at.getTime());
  }

  create(reason: 'nightly' | 'manual' | 'before-update' | 'before-restore'): Promise<BackupInfo> {
    const job = this.busy.then(() => this.make(reason));
    this.busy = job.catch(() => undefined);
    return job;
  }

  private async make(reason: string): Promise<BackupInfo> {
    await mkdir(this.dir, { recursive: true });
    const at = new Date();
    const stamp = at.toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '');
    const name = `qr_${stamp}_${reason}${EXT}`;
    const dump = join(this.dir, `${name}.dump`);
    const tmp = join(this.dir, `${name}.tmp`);
    try {
      await this.pg.dump(dump);
      const head: Header = { magic: MAGIC, version: this.version, at: at.toISOString(), reason,
        config: Object.fromEntries(PORTABLE.map((k) => [k, this.cfg.data[k]])) };
      const out = createWriteStream(tmp, { mode: 0o600 });
      out.write(`${JSON.stringify(head)}\n`);
      await pipeline(createReadStream(dump), out);
      const h = await open(tmp, 'r+'); await h.sync(); await h.close();
      await rename(tmp, join(this.dir, name));
      this.last = { ok: true, at };
      const copyTo = this.cfg.data.backupCopyDir;
      if (copyTo) {
        try { await mkdir(copyTo, { recursive: true }); await copyFile(join(this.dir, name), join(copyTo, name)); await this.trim(copyTo); }
        catch (e) { this.last.copyError = (e as Error).message; }
      }
      await this.trim(this.dir);
      return { name, size: (await stat(join(this.dir, name))).size, at, reason };
    } catch (e) {
      this.last = { ok: false, at, error: (e as Error).message };
      throw e;
    } finally {
      await rm(dump, { force: true }); await rm(tmp, { force: true });
    }
  }

  /** Пази последните 14 нощни и по 5 от другите видове. */
  private async trim(dir: string) {
    const by = new Map<string, string[]>();
    for (const n of (await readdir(dir)).sort().reverse()) {
      const m = NAME.exec(n);
      if (m) by.set(m[2]!, [...(by.get(m[2]!) ?? []), n]);
    }
    for (const [reason, names] of by) for (const n of names.slice(reason === 'nightly' ? KEEP : 5)) await unlink(join(dir, n)).catch(() => {});
  }

  path(name: string): string | null { return NAME.test(name) ? join(this.dir, name) : null; }

  /** Връща базата и ключовете от архив. Вика се при старт, преди сървърът да приема заявки. */
  async restore(file: string): Promise<Header> {
    const { header, offset } = await readHeader(file);
    const dump = `${file}.restore`;
    try {
      await pipeline(createReadStream(file, { start: offset }), createWriteStream(dump, { mode: 0o600 }));
      await this.pg.restore(dump);
    } finally { await rm(dump, { force: true }); }
    const keys = Object.fromEntries(PORTABLE.filter((k) => typeof header.config[k] === 'string').map((k) => [k, header.config[k]]));
    this.cfg.set(keys);
    return header;
  }
}

export async function readHeader(file: string): Promise<{ header: Header; offset: number }> {
  const h = await open(file, 'r');
  try {
    const buf = Buffer.alloc(16 * 1024);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a);
    const header = nl > 0 ? JSON.parse(buf.subarray(0, nl).toString('utf8')) as Header : null;
    if (header?.magic !== MAGIC) throw new Error('bad_backup');
    return { header, offset: nl + 1 };
  } catch { throw new Error('bad_backup'); } finally { await h.close(); }
}

export const newUploadName = () =>
  `qr_${new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '')}_uploaded${EXT}`;
