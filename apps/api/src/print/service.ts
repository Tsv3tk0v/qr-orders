import { connect } from 'node:net';
import type { Db } from '../db/pool';
import { withScope } from '../db/pool';
import { arpTable, hostsAround, lanAddresses, scanPort } from '../local/lan';
import { sendToPrinter } from './escpos';

/** Печат от сървъра (реш. 25): мрежов принтер или принтер, инсталиран в Windows (USB). */
export interface PrinterTarget {
  kind: 'network' | 'windows';
  host: string | null; port: number; name: string | null; mac: string | null;
}

/** Принтерите на Windows се достигат през помощната програма от инсталатора. */
export interface WindowsPrinters { list(): Promise<string[]>; print(name: string, data: Buffer): Promise<void> }

export interface PrinterState { ok: boolean; error?: string; at: number }

export class PrinterError extends Error { constructor(public code: string) { super(code); } }

const codeOf = (e: unknown): string => {
  if (e instanceof PrinterError) return e.code;
  const c = (e as { code?: string }).code ?? (e as Error).message;
  return c === 'printer_timeout' || c === 'ETIMEDOUT' || c === 'EHOSTUNREACH' ? 'printer_unreachable'
    : c === 'ECONNREFUSED' ? 'printer_refused' : 'printer_error';
};

export class PrintService {
  /** Последният резултат по обект — за „Помощник“ и за предупреждението в кухнята. */
  readonly state = new Map<string, PrinterState>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private db: Db, private windows?: WindowsPrinters, private timeoutMs = 3000) {}

  async target(businessId: string, locationId: string): Promise<PrinterTarget | null> {
    const r = await withScope(this.db, { businessId }, async (tx) => (await tx.query<PrinterTarget>(
      `SELECT printer_kind AS kind, printer_host AS host, printer_port AS port, printer_name AS name, printer_mac AS mac
       FROM locations WHERE id = $1`, [locationId])).rows[0]);
    if (!r || (r.kind === 'network' ? !r.host : !r.name)) return null;
    return r;
  }

  /** Отпечатва; пази резултата. Бележките излизат една след друга. */
  print(businessId: string, locationId: string, data: Buffer): Promise<PrinterState> {
    const job = this.queue.then(async () => {
      const state = await this.attempt(businessId, locationId, data);
      this.state.set(locationId, state);
      return state;
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async attempt(businessId: string, locationId: string, data: Buffer): Promise<PrinterState> {
    const t = await this.target(businessId, locationId);
    if (!t) return { ok: false, error: 'printer_not_set', at: Date.now() };
    let error = '';
    for (let i = 0; i < 2; i++) {
      try {
        await this.send(t, data);
        if (t.kind === 'network' && !t.mac) void this.rememberMac(businessId, locationId, t.host!);
        return { ok: true, at: Date.now() };
      } catch (e) {
        error = codeOf(e);
        // Отказът може да значи, че DHCP е сменил адреса на принтера: търсим го по MAC.
        if (i === 0 && t.kind === 'network' && t.mac) {
          const host = await this.findByMac(t.mac);
          if (host && host !== t.host) { t.host = host; await this.saveHost(businessId, locationId, host); }
        }
      }
    }
    return { ok: false, error, at: Date.now() };
  }

  private checked: { key: string; at: number; status: Promise<PaperStatus> } | null = null;
  /** Състояние на мрежов принтер. Минава през опашката: евтините принтери приемат само една връзка. */
  check(host: string, port: number): Promise<PaperStatus> {
    const key = `${host}:${port}`;
    if (this.checked?.key === key && Date.now() - this.checked.at < 8000) return this.checked.status;
    const status = this.queue.then(() => queryPrinter(host, port));
    this.queue = status.catch(() => undefined);
    this.checked = { key, at: Date.now(), status };
    return status;
  }

  private async send(t: PrinterTarget, data: Buffer) {
    if (t.kind === 'network') return sendToPrinter(t.host!, t.port, data, this.timeoutMs);
    if (!this.windows) throw new PrinterError('printer_not_supported');
    return this.windows.print(t.name!, data);
  }

  /** Мрежовите принтери (порт 9100) и инсталираните в Windows. */
  async discover(): Promise<{ network: { host: string; mac: string | null }[]; windows: string[] }> {
    const nets = lanAddresses().filter((a) => !a.virtual);
    const hosts = [...new Set(nets.flatMap((a) => hostsAround(a.address, a.prefix)))];
    const [found, windows] = await Promise.all([scanPort(hosts, 9100), this.windows?.list().catch(() => []) ?? []]);
    const arp = await arpTable();
    return { network: found.map((host) => ({ host, mac: arp.get(host) ?? null })), windows };
  }

  private async findByMac(mac: string): Promise<string | null> {
    const { network } = await this.discover();
    return network.find((n) => n.mac === mac)?.host ?? null;
  }

  private async rememberMac(businessId: string, locationId: string, host: string) {
    const mac = (await arpTable()).get(host);
    if (!mac) return;
    await withScope(this.db, { businessId }, (tx) =>
      tx.query('UPDATE locations SET printer_mac = $2 WHERE id = $1 AND printer_host = $3', [locationId, mac, host])).catch(() => {});
  }

  private saveHost(businessId: string, locationId: string, host: string) {
    return withScope(this.db, { businessId }, (tx) =>
      tx.query('UPDATE locations SET printer_host = $2 WHERE id = $1', [locationId, host]));
  }
}

export interface PaperStatus { reachable: boolean; paper: 'ok' | 'low' | 'out' | 'unknown'; cover: 'ok' | 'open' | 'unknown' }

/** Пита мрежов принтер за хартия и капак (DLE EOT). Много евтини модели не отговарят → „unknown“. */
export function queryPrinter(host: string, port: number, timeoutMs = 1500): Promise<PaperStatus> {
  return new Promise((resolve) => {
    const st: PaperStatus = { reachable: false, paper: 'unknown', cover: 'unknown' };
    const got: number[] = [];
    const s = connect({ host, port });
    const done = () => {
      clearTimeout(t); s.destroy();
      const [offline, paper] = got;
      if (offline !== undefined && (offline & 0x93) === 0x12) st.cover = offline & 0x04 ? 'open' : 'ok';
      if (paper !== undefined && (paper & 0x93) === 0x12) st.paper = paper & 0x60 ? 'out' : paper & 0x0c ? 'low' : 'ok';
      resolve(st);
    };
    const t = setTimeout(done, timeoutMs);
    s.once('error', done);
    s.once('connect', () => { st.reachable = true; s.write(Buffer.from([0x10, 0x04, 0x02, 0x10, 0x04, 0x04])); });
    s.on('data', (d) => { got.push(...d); if (got.length >= 2) done(); });
  });
}
