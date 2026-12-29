import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';

export interface LanAddress { name: string; address: string; prefix: number; virtual: boolean }

/** Адаптери на виртуални машини, VPN и Docker — таблетите не са в тях. */
const VIRTUAL = /vethernet|wsl|docker|vmware|virtualbox|vbox|hyper-v|tailscale|zerotier|wireguard|openvpn|\btap\b|\btun\d*|br-|virbr|loopback/i;

/** IPv4 адресите на този компютър; истинските мрежови карти са първи. */
export function lanAddresses(ifs = networkInterfaces()): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [name, list] of Object.entries(ifs)) {
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4' || a.address.startsWith('169.254.')) continue;
      out.push({ name, address: a.address, prefix: Number(a.cidr?.split('/')[1] ?? 24), virtual: VIRTUAL.test(name) });
    }
  }
  return out.sort((x, y) => Number(x.virtual) - Number(y.virtual));
}

const toInt = (ip: string) => ip.split('.').reduce((n, p) => (n * 256 + Number(p)) >>> 0, 0);
const toIp = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function broadcastOf(address: string, prefix: number): string {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return toIp((toInt(address) | ~mask) >>> 0);
}

/** Адресите в подмрежата. Голяма мрежа (напр. 10.0.0.0/8) се свива до /22 около нас — до 1022 адреса. */
export function hostsAround(address: string, prefix: number): string[] {
  const p = Math.min(30, Math.max(22, prefix));
  const mask = (0xffffffff << (32 - p)) >>> 0;
  const net = (toInt(address) & mask) >>> 0;
  const size = 2 ** (32 - p);
  const out: string[] = [];
  for (let i = 1; i < size - 1; i++) { const ip = toIp((net + i) >>> 0); if (ip !== address) out.push(ip); }
  return out;
}

export function portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (ok: boolean) => { clearTimeout(t); s.destroy(); resolve(ok); };
    const t = setTimeout(() => done(false), timeoutMs);
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** Кои от адресите отговарят на порта (напр. 9100 — принтери). */
export async function scanPort(hosts: string[], port: number, timeoutMs = 500, parallel = 128): Promise<string[]> {
  const found: string[] = [];
  const queue = [...hosts];
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    for (let h = queue.shift(); h; h = queue.shift()) if (await portOpen(h, port, timeoutMs)) found.push(h);
  }));
  return found.sort((a, b) => toInt(a) - toInt(b));
}

export const normalizeMac = (m: string) => m.toLowerCase().replace(/[^0-9a-f]/g, '');

/** Разчита „arp -a“ (Windows, на всеки език) и /proc/net/arp (Linux). */
export function parseArp(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const ip = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(line)?.[1];
    const mac = /\b([0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){5})\b/.exec(line)?.[1];
    if (!ip || !mac) continue;
    const m = normalizeMac(mac);
    if (m !== '000000000000' && m !== 'ffffffffffff') out.set(ip, m);
  }
  return out;
}

export async function arpTable(): Promise<Map<string, string>> {
  try {
    if (process.platform === 'win32') {
      const text = await new Promise<string>((res, rej) =>
        execFile('arp', ['-a'], { windowsHide: true, timeout: 5000 }, (e, out) => (e ? rej(e) : res(out))));
      return parseArp(text);
    }
    return parseArp(await readFile('/proc/net/arp', 'utf8'));
  } catch { return new Map(); }
}
