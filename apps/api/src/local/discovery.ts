import { createSocket, type Socket } from 'node:dgram';

/**
 * Автоматично намиране (реш. 25). Таблетът пита цялата мрежа по UDP „има ли тук QR поръчки?“,
 * сървърът отговаря с името, адреса и подписа си. Същият отговор се дава и на /api/discover —
 * за мрежи, в които broadcast не минава, а таблетът обхожда адресите един по един.
 */
export const DISCOVERY_PORT = 47820;
const APP = 'qr-orders';

export interface DiscoveryAnswer {
  app: typeof APP; id: string; name: string; port: number; version: string; needsSetup: boolean;
  publicKey: string; nonce?: string; proof?: string;
}

/** Случайното число от таблета: само букви и цифри, за да не се връща чужд текст. */
export const cleanNonce = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : undefined);

export function parseQuery(msg: Buffer): { nonce?: string } | null {
  if (msg.length > 200) return null;
  try {
    const q = JSON.parse(msg.toString('utf8')) as { q?: string; nonce?: string };
    return q.q === APP ? { nonce: cleanNonce(q.nonce) } : null;
  } catch { return null; }
}

export function startDiscovery(answer: (nonce?: string) => Promise<DiscoveryAnswer>, log: (m: string) => void,
  port = DISCOVERY_PORT): { close(): void; ready: Promise<boolean> } {
  let sock: Socket | null = null;
  let closed = false;
  let retry: NodeJS.Timeout | undefined;
  let resolveReady!: (ok: boolean) => void;
  const ready = new Promise<boolean>((r) => { resolveReady = r; });

  const open = () => {
    const s = createSocket({ type: 'udp4', reuseAddr: true });
    sock = s;
    s.on('message', (msg, from) => {
      const q = parseQuery(msg);
      if (!q) return;
      answer(q.nonce).then((a) => s.send(JSON.stringify(a), from.port, from.address, () => {})).catch(() => {});
    });
    s.on('error', (e) => {
      log(`автоматично намиране: ${e.message}`);
      resolveReady(false);
      s.close();
      if (!closed) { retry = setTimeout(open, 30_000); retry.unref(); }
    });
    s.bind(port, () => resolveReady(true));
  };
  open();
  return { ready, close() { closed = true; clearTimeout(retry); try { sock?.close(); } catch { /* вече е затворен */ } } };
}
