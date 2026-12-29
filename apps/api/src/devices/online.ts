/** Кои таблети са на линия сега. Живее в паметта: след рестарт се пълни до 30 секунди. */
const last = new Map<string, { at: number; ip: string }>();
export const ONLINE_MS = 75_000; // два пропуснати сигнала по 30 с

export function seen(deviceId: string, ip: string) { last.set(deviceId, { at: Date.now(), ip }); }
export function isOnline(deviceId: string): boolean { return Date.now() - (last.get(deviceId)?.at ?? 0) < ONLINE_MS; }
export function ipOf(deviceId: string): string | null { return last.get(deviceId)?.ip ?? null; }
