import { createHmac, timingSafeEqual } from 'node:crypto';
import { QR_PERIOD_DEFAULT } from '@qr/shared';

/** Номер на прозореца; дължината му (в секунди) е настройка на обекта (реш. 26). */
export const qrWindow = (period: number = QR_PERIOD_DEFAULT, nowMs = Date.now()) => Math.floor(nowMs / 1000 / period);

function sign(secret: string, locationId: string, period: number, window: number): string {
  return createHmac('sha256', secret).update(`qr:${locationId}:${period}:${window}`).digest('base64url').slice(0, 16);
}

/** Токенът в QR: „<прозорец>.<подпис>“. Подписът е обвързан с обекта и с дължината на прозореца. */
export function qrToken(secret: string, locationId: string, period: number = QR_PERIOD_DEFAULT, nowMs = Date.now()): string {
  const w = qrWindow(period, nowMs);
  return `${w}.${sign(secret, locationId, period, w)}`;
}

/** Важат текущият и предишният прозорец (реш. 3). */
export function verifyQrToken(secret: string, locationId: string, token: string,
  period: number = QR_PERIOD_DEFAULT, nowMs = Date.now()): boolean {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{16})$/.exec(token);
  if (!m) return false;
  const w = Number(m[1]);
  const now = qrWindow(period, nowMs);
  if (w !== now && w !== now - 1) return false;
  return timingSafeEqual(Buffer.from(sign(secret, locationId, period, w)), Buffer.from(m[2]!));
}

/** Секунди до смяната на кода (за брояча на таблото). */
export function qrSecondsLeft(period: number = QR_PERIOD_DEFAULT, nowMs = Date.now()): number {
  return period - Math.floor((nowMs / 1000) % period);
}
