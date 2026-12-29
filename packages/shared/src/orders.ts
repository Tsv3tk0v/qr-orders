export const ORDER_STATUSES = ['pending', 'accepted', 'ready', 'collected', 'rejected', 'no_show', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ACTIVE_STATUSES: readonly OrderStatus[] = ['pending', 'accepted', 'ready'];

export type OrderChannel = 'qr' | 'kiosk';

/** Действия на кухнята и до какъв статус водят (от кои статуси са позволени). */
export const KITCHEN_ACTIONS = {
  accept: { from: ['pending'], to: 'accepted' },
  reject: { from: ['pending'], to: 'rejected' },
  ready: { from: ['accepted'], to: 'ready' },
  back: { from: ['accepted', 'ready'], to: null },   // връща една стъпка назад
  collected: { from: ['ready'], to: 'collected' },
  no_show: { from: ['ready'], to: 'no_show' },
} as const satisfies Record<string, { from: readonly OrderStatus[]; to: OrderStatus | null }>;
export type KitchenAction = keyof typeof KITCHEN_ACTIONS;

export function nextStatus(action: KitchenAction, current: OrderStatus): OrderStatus | null {
  const a = KITCHEN_ACTIONS[action];
  if (!(a.from as readonly OrderStatus[]).includes(current)) return null;
  if (a.to) return a.to;
  return current === 'ready' ? 'accepted' : 'pending';
}

/** QR (реш. 3, 26): на колко секунди се сменя кодът — по обект; важат текущият и предишният. */
export const QR_PERIODS = [30, 60, 120, 300] as const;
export type QrPeriod = (typeof QR_PERIODS)[number];
export const QR_PERIOD_DEFAULT: QrPeriod = 60;

/** Време за поръчване след сканиране (реш. 26): от сканирането до „Изпрати поръчката“, по обект. */
export const ORDER_WINDOW = { defaultMinutes: 2, minMinutes: 1, maxMinutes: 30, /** Толкова закъснение на мрежата се прощава. */ graceSeconds: 5 };
/** Сесията живее поне толкова, за да може клиентът да следи и откаже поръчката си. */
export const SESSION_MINUTES = 20;

export const KIOSK_THEMES = ['light', 'tiles'] as const;
export type KioskTheme = (typeof KIOSK_THEMES)[number];

/** Код за следене: без лесни за бъркане знаци (0/O, 1/I/L). */
export const PUBLIC_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export function formatPublicCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Лимити за една поръчка. */
export const ORDER_LIMITS = { maxLines: 30, maxQty: 20, noteLength: 120 };

export const DEVICE_KINDS = ['kiosk', 'kitchen', 'board'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

// --- Табло (реш. 23) -------------------------------------------------------------

export const BOARD_LIMITS = {
  /** Най-много номера в „Готвят се“ — винаги. */
  cookingMax: 12,
  /** Най-много номера в „Готови“ — избира се по обект; по подразбиране 3. */
  readyMaxChoices: [3, 6] as const,
  readyMaxDefault: 3,
  /** Колко време стои готовият номер на таблото (мин) — по подразбиране 1, настройка по обект. */
  readyMinutesDefault: 1,
  readyMinutesMax: 30,
  /** Колко секунди трае ефектът „надуване“ при нов готов номер. */
  popSeconds: 8,
} as const;
export type BoardReadyMax = (typeof BOARD_LIMITS.readyMaxChoices)[number];

/** Какво праща сървърът на таблото. Подредбата и изтичането на времето се правят на екрана. */
export interface BoardSnapshot {
  /** Най-рано приетият първо — той ще е първи готов. */
  cooking: number[];
  /** Най-новият първо. `age` = секунди от „Готова“ в момента на изпращане. */
  ready: { n: number; age: number }[];
  /** Колко секунди готовият номер стои на таблото. */
  readyWindow: number;
  readyMax: BoardReadyMax;
}

export interface BoardView {
  cooking: number[];
  cookingMore: number;
  ready: { n: number; age: number }[];
  readyMore: number;
  /** 1 = 2 колони (до 6), 2 = 3 колони (7–12). */
  cookingLevel: 1 | 2;
  /** 1 = списък (до 3); 2 = голям бутон за най-новия + плочки под него (4–6). */
  readyLevel: 1 | 2;
}

/**
 * Плочките под големия бутон (при 4–6 готови): колко от 6 колони заема всяка.
 * 1–3 плочки са на един ред; 4 са 2+2; 5 са 3+2 — последният ред се разпъва, без празни места.
 */
export function readyChipSpans(chips: number): number[] {
  if (chips <= 0) return [];
  if (chips <= 3) return Array(chips).fill(6 / chips);
  if (chips === 4) return [3, 3, 3, 3];
  return [2, 2, 2, 3, 3];
}

/** Какво се вижда `elapsed` секунди след получаване на снимъка: изтекли номера се махат, останалото се реже по лимитите. */
export function boardView(snap: BoardSnapshot, elapsed = 0): BoardView {
  const alive = snap.ready.map((r) => ({ n: r.n, age: r.age + elapsed })).filter((r) => r.age < snap.readyWindow);
  const ready = alive.slice(0, snap.readyMax);
  const cooking = snap.cooking.slice(0, BOARD_LIMITS.cookingMax);
  return {
    cooking, cookingMore: snap.cooking.length - cooking.length,
    ready, readyMore: alive.length - ready.length,
    cookingLevel: cooking.length <= 6 ? 1 : 2,
    readyLevel: ready.length <= 3 ? 1 : 2,
  };
}
