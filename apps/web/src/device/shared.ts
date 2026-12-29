import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BrandTokens, DeviceKind, KioskTheme, Locale } from '@qr/shared';
import { api, ApiError } from '../lib/api';

export interface DeviceMe {
  device: { id: string; kind: DeviceKind; name: string };
  /** Сменя се при нова версия или настройка: тогава екранът се презарежда. */
  rev: string; localMode: boolean;
  location: { id: string; name: string; qrEnabled: boolean; kioskEnabled: boolean; hasPrinter: boolean;
    exitPin: string | null; kioskTheme: KioskTheme; qrPeriodSeconds: number };
  business: { name: string; theme: 'light' | 'classic'; defaultLocale: Locale; enabledLocales: Locale[]; brand: BrandTokens };
}

declare global {
  interface Window {
    /** Мост от Android приложението. Новите функции може да липсват в старо приложение. */
    QRBridge?: {
      /** Облачен вариант: печат от таблета към принтера в мрежата. */
      printEscPos(host: string, port: number, base64: string): boolean;
      version?(): string;
      /** Местен вариант: ПИН-ът на обекта важи и за изход от приложението (реш. 25). */
      setExitPin?(pin: string): void;
      /** Сървърът не отговаря: приложението го търси наново (може да е с нов адрес). */
      serverLost?(): void;
    };
  }
}

/**
 * Таблетът се обажда на сървъра на 30 с. Открива: спрян сървър (и моли приложението да го потърси),
 * нова версия или настройка (презарежда, когато `idle`), отнето устройство и проблем с принтера.
 */
export function usePing(me: DeviceMe, idle = true) {
  const nav = useNavigate();
  const [state, setState] = useState<{ lost: boolean; printerError: string | null }>({ lost: false, printerError: null });
  const [stale, setStale] = useState(false);
  const rev = useRef(me.rev);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let fails = 0;
    let alive = true;
    const ping = async () => {
      let next = 30_000;
      try {
        const r = await api.get<{ rev: string; kind: string; printerError: string | null }>('/api/device/ping');
        fails = 0;
        if (!alive) return;
        setState({ lost: false, printerError: r.printerError });
        if (r.kind !== me.device.kind) { nav(`/${r.kind}`, { replace: true }); return; }
        if (r.rev !== rev.current) setStale(true);
      } catch (e) {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 401) { nav('/device', { replace: true }); return; }
        fails += 1;
        next = 5000;
        if (fails >= 2) { setState((s) => ({ ...s, lost: true })); window.QRBridge?.serverLost?.(); }
      }
      timer = setTimeout(ping, next);
    };
    void ping();
    return () => { alive = false; clearTimeout(timer); };
  }, [me.device.kind, nav]);
  // Нова версия или настройка: екранът се презарежда сам, но не насред поръчка.
  useEffect(() => { if (stale && idle && !state.lost) location.reload(); }, [stale, idle, state.lost]);
  return state;
}

/** Без приложение (в браузър) служебното меню е същото: 5 бързи докосвания горе вляво → смяна на ролята. */
export function useCornerTaps(onOpen: () => void) {
  const cb = useRef(onOpen);
  cb.current = onOpen;
  useEffect(() => {
    if (window.QRBridge) return;
    let n = 0; let last = 0;
    const down = (e: PointerEvent) => {
      if (e.clientX > 80 || e.clientY > 80) { n = 0; return; }
      n = Date.now() - last < 600 ? n + 1 : 1;
      last = Date.now();
      if (n >= 5) { n = 0; cb.current(); }
    };
    window.addEventListener('pointerdown', down);
    return () => window.removeEventListener('pointerdown', down);
  }, []);
}
