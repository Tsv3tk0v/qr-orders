import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrinterError, type WindowsPrinters } from '../print/service';

const call = (file: string, args: string[], timeout: number) => new Promise<{ code: number; out: string }>((resolve) => {
  execFile(file, args, { windowsHide: true, timeout, encoding: 'utf8' }, (err, out) =>
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(out) }));
});

/** Принтерите на Windows през QrOrders.exe (winspool, сурови байтове — работи с всеки драйвер). */
export function windowsPrinters(tool: string): WindowsPrinters {
  return {
    async list() {
      const r = await call(tool, ['printers'], 15_000);
      return r.out.replace(/^\uFEFF/, '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    },
    async print(name, data) {
      const dir = await mkdtemp(join(tmpdir(), 'qr-'));
      try {
        const f = join(dir, 'ticket.bin');
        await writeFile(f, data);
        const r = await call(tool, ['print', name, f], 15_000);
        if (r.code === 2) throw new PrinterError('printer_missing');
        if (r.code !== 0) throw new PrinterError('printer_error');
      } finally { await rm(dir, { recursive: true, force: true }); }
    },
  };
}

export const FIREWALL_RULE = 'QR Orders';

export async function firewallOk(): Promise<boolean | null> {
  if (process.platform !== 'win32') return null;
  const r = await call('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${FIREWALL_RULE}`], 10_000);
  return r.code === 0;
}

/** Други дискове (напр. USB) — предложения за втори архив. */
export async function otherDrives(systemDrive = process.env.SystemDrive ?? 'C:'): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const out: string[] = [];
  for (const l of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    if (`${l}:` === systemDrive.toUpperCase()) continue;
    if (await access(`${l}:\\`).then(() => true, () => false)) out.push(`${l}:\\QR Orders`);
  }
  return out;
}
