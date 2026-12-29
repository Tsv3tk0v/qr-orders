import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useCart, type Cart, type CartLine } from '../lib/cart';
import { useIdle, useLoad } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { logoFor } from '../lib/theme';
import { Button, ErrorBox, ItemImage, LangSwitch, Logo, Stepper } from '../components/ui';
import { cartTotal, ItemSheet, lineTotal, type MenuItem, type PublicMenu } from '../customer/Customer';
import { usePing, type DeviceMe } from './shared';
import { TilesKiosk } from './KioskTiles';

export interface KioskDone { number: number; createdAt: string; printed: boolean; hasPrinter: boolean }

/** Всичко, което двете теми на киоска („Бяла“ и „Плочки“) показват по различен начин. */
export interface KioskView {
  me: DeviceMe;
  menu: PublicMenu | null;
  byId: Map<string, MenuItem>;
  cart: Cart;
  count: number;
  total: number;
  step: 'start' | 'menu' | 'cart' | 'done';
  setStep: (s: 'start' | 'menu' | 'cart') => void;
  cat: string | null;
  setCat: (id: string) => void;
  shown: MenuItem[];
  open: MenuItem | null;
  setOpen: (i: MenuItem | null) => void;
  done: KioskDone | null;
  countdown: number;
  busy: boolean;
  error: unknown;
  order: () => void;
  restart: () => void;
}

interface OrderReply {
  order: { number: number; createdAt: string };
  /** Облак: печата таблетът. */
  ticket: { escposBase64: string; printer: { host: string; port: number } | null } | null;
  /** Местен вариант: сървърът вече е отпечатал. */
  print: { ok: boolean; error: string | null } | null;
}

/** Печат в облачния вариант: през приложението или, в обикновен браузър, през прозореца за печат. */
function printHere(t: NonNullable<OrderReply['ticket']>): boolean {
  if (!window.QRBridge) { setTimeout(() => window.print(), 300); return true; }
  try { return Boolean(t.printer) && window.QRBridge.printEscPos(t.printer!.host, t.printer!.port, t.escposBase64); } catch { return false; }
}

export function Kiosk({ me }: { me: DeviceMe }) {
  const { t, locale, setLocale } = useI18n();
  const { data: menu, error: menuErr, reload } = useLoad<PublicMenu>('/api/menu');
  const cart = useCart('kiosk', false);
  const [step, setStep] = useState<KioskView['step']>('start');
  const [cat, setCat] = useState<string | null>(null);
  const [open, setOpen] = useState<MenuItem | null>(null);
  const [done, setDone] = useState<KioskDone | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [countdown, setCountdown] = useState(12);
  const { lost } = usePing(me, step === 'start');
  const byId = useMemo(() => new Map(menu?.items.map((i) => [i.id, i]) ?? []), [menu]);

  const restart = () => {
    cart.clear(); setStep('start'); setOpen(null); setDone(null); setError(null); setCat(null);
    setLocale(me.business.defaultLocale); reload();
  };
  useIdle(90_000, restart, step === 'menu' || step === 'cart');
  // Менюто се зарежда и докато никой не поръчва: новите цени се виждат без рестарт.
  useEffect(() => {
    if (step !== 'start') return;
    const iv = setInterval(reload, 60_000);
    return () => clearInterval(iv);
  }, [step, reload]);
  useEffect(() => { if (!lost) reload(); }, [lost, reload]);
  useEffect(() => {
    if (step !== 'done') return;
    setCountdown(12);
    const iv = setInterval(() => setCountdown((c) => c - 1), 1000);
    return () => clearInterval(iv);
  }, [step]);
  useEffect(() => { if (step === 'done' && countdown <= 0) restart(); }, [countdown]); // eslint-disable-line react-hooks/exhaustive-deps

  const categories = menu?.categories ?? [];
  const current = cat ?? categories[0]?.id ?? null;
  const shown = current ? (categories.find((c) => c.id === current)?.itemIds ?? []).map((id) => byId.get(id)).filter(Boolean) as MenuItem[]
    : menu?.items ?? [];
  const order = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.post<OrderReply>('/api/device/kiosk/orders', { lines: cart.toApi(), locale });
      const printed = r.print ? r.print.ok : r.ticket ? printHere(r.ticket) : false;
      setDone({ number: r.order.number, createdAt: r.order.createdAt, printed, hasPrinter: r.print?.error !== 'printer_not_set' });
      cart.clear();
      setStep('done');
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (lost || (menuErr && !(menuErr instanceof ApiError))) {
    return <div className="kiosk kiosk-start"><h1>{t('kiosk.serverLost')}</h1><p className="muted">{t('kiosk.serverLostHint')}</p></div>;
  }
  const v: KioskView = { me, menu, byId, cart, count: cart.lines.reduce((s, l) => s + l.qty, 0), total: cartTotal(cart, byId),
    step, setStep, cat: current, setCat, shown, open, setOpen, done, countdown, busy, error, order: () => void order(), restart };
  return (
    <>
      {me.location.kioskTheme === 'tiles' ? <TilesKiosk v={v} /> : <LightKiosk v={v} />}
      {step === 'done' && done && !me.localMode && (
        <div className="print-only ticket">
          <h2>{me.business.name}</h2><p>{me.location.name}</p><hr /><p>{t('cust.yourNumber')}</p>
          <div className="ticket-num">{done.number}</div><hr /><p>{t('kiosk.notFiscal')}</p>
        </div>
      )}
    </>
  );
}

/** „+ добавка, + добавка · без лук“ под името на продукта. */
export function useLineDetails() {
  const { t, text } = useI18n();
  return (item: MenuItem, l: Omit<CartLine, 'key'>) => ({
    addons: l.addons.map((a) => `+ ${a.qty > 1 ? `${a.qty}× ` : ''}${text(item.addons.find((x) => x.id === a.componentId)?.name ?? {})}`).join(', '),
    removed: l.removed.length ? `${t('cust.noWord')} ${l.removed.map((r) => text(item.base.find((b) => b.id === r)?.name ?? {}).toLowerCase()).join(', ')}` : '',
  });
}

/** Заглавието и пояснението след поръчка според това дали бележката е излязла. */
export function useDoneText(done: KioskDone | null) {
  const { t } = useI18n();
  const printed = done?.printed ?? false;
  return { title: printed ? t('kiosk.takeTicket') : t('kiosk.noPrinter'),
    sub: printed || !done?.hasPrinter ? t('kiosk.sentToKitchen') : t('kiosk.noPrinterHint') };
}

function LightKiosk({ v }: { v: KioskView }) {
  const { t, text, price } = useI18n();
  const details = useLineDetails();
  const doneText = useDoneText(v.done);
  const { me, menu, cart } = v;
  const heroImage = menu?.items.find((i) => i.badgeHit)?.imageUrl;
  if (v.step === 'start') {
    return (
      <div className="kiosk kiosk-start" onClick={() => v.setStep('menu')}>
        <Logo url={logoFor(me.business.brand, false)} name={me.business.name} size={72} />
        <p className="muted">{me.business.name}</p>
        <h1>{t('kiosk.orderHere')}</h1>
        <p className="muted">{t('kiosk.subtitle')}</p>
        <div className="kiosk-hero">{heroImage && <img src={heroImage} alt="" />}</div>
        <Button big>{t('kiosk.tap')} ›</Button>
        <div className="row" onClick={(e) => e.stopPropagation()}><LangSwitch locales={me.business.enabledLocales} /></div>
        {me.location.hasPrinter && <p className="muted small">{t('kiosk.footer')}</p>}
      </div>
    );
  }
  const head = (
    <header className="kiosk-head">
      <span className="row"><Logo url={logoFor(me.business.brand, false)} name={me.business.name} size={32} /><strong>{me.business.name}</strong></span>
      <span className="row"><LangSwitch locales={me.business.enabledLocales} /><button className="btn btn-ghost" onClick={v.restart}>↻ {t('kiosk.restart')}</button></span>
    </header>
  );
  if (v.step === 'done' && v.done) {
    return (
      <div className="kiosk kiosk-done">
        <div className="big-check dark">✓</div>
        <h1>{doneText.title}</h1>
        <p className="muted">{doneText.sub}</p>
        <p className="muted small upper">{t('cust.yourNumber')}</p>
        <div className="huge-number">{v.done.number}</div>
        <p className="muted small">{me.business.name} · {new Date(v.done.createdAt).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' })}</p>
        <div className="alert alert-info">🖥 {t('kiosk.watchScreen')}</div>
        <Button big onClick={v.restart}>{t('common.done')}</Button>
        <p className="muted small">{t('kiosk.newIn', { s: Math.max(0, v.countdown) })}</p>
      </div>
    );
  }
  if (v.step === 'cart') {
    return (
      <div className="kiosk">
        {head}
        <main className="kiosk-cart">
          <h1>{t('kiosk.yourOrder')}</h1>
          {cart.lines.map((l) => {
            const item = v.byId.get(l.itemId);
            if (!item) return null;
            const d = details(item, l);
            return (
              <div key={l.key} className="cart-line">
                <ItemImage url={item.imageUrl} name={text(item.name)} size={64} />
                <div className="grow">
                  <strong>{text(item.name)}</strong>
                  {d.addons && <div className="muted small">{d.addons}</div>}
                  {d.removed && <div className="muted small">{d.removed}</div>}
                </div>
                <div className="col-end"><strong>{price(lineTotal(item, l.qty, l.addons))}</strong><Stepper value={l.qty} onChange={(q) => cart.setQty(l.key, q)} /></div>
              </div>
            );
          })}
          <div className="cart-total"><span>{t('common.total')}</span><strong>{price(v.total)}</strong></div>
          <div className="alert alert-info">{me.location.hasPrinter ? `🖨 ${t('kiosk.printHint')}` : t('kiosk.screenHint')}</div>
          <ErrorBox error={v.error} />
        </main>
        <footer className="kiosk-foot">
          <Button kind="ghost" big onClick={() => v.setStep('menu')}>‹ {t('cust.menu')}</Button>
          <Button big className="grow" disabled={v.busy || v.count === 0} onClick={v.order}>
            <span>{t('kiosk.order')}</span><span>{price(v.total)}</span>
          </Button>
        </footer>
      </div>
    );
  }
  const category = menu?.categories.find((c) => c.id === v.cat);
  return (
    <div className="kiosk">
      {head}
      <div className="kiosk-body">
        <nav className="kiosk-rail">
          {menu?.categories.map((c) => <button key={c.id} className={c.id === v.cat ? 'is-on' : ''} onClick={() => v.setCat(c.id)}>{text(c.name)}</button>)}
        </nav>
        <main className="kiosk-main">
          <h1>{category ? text(category.name) : t('cust.menu')}</h1>
          <p className="muted small">{t('kiosk.addonsAfter')}</p>
          <div className="kiosk-grid">
            {v.shown.map((i) => (
              <button key={i.id} className="kiosk-card" onClick={() => v.setOpen(i)}>
                {i.badgeHit && <span className="badge-hit">{t('kiosk.hit')}</span>}
                <ItemImage url={i.imageUrl} name={text(i.name)} size={140} />
                <strong>{text(i.name)}</strong>
                <span>{price(i.priceCents)}</span>
                <span className="plus plus-dark">+</span>
              </button>
            ))}
          </div>
        </main>
      </div>
      {v.count > 0 && (
        <footer className="kiosk-foot">
          <div className="kiosk-summary" onClick={() => v.setStep('cart')}>
            <div><strong>{t('kiosk.yourOrder')}</strong><small>{v.count === 1 ? t('kiosk.item1') : t('kiosk.items', { n: v.count })} · {price(v.total)}</small></div>
            <span className="btn btn-light">{t('kiosk.toOrder')} ›</span>
          </div>
        </footer>
      )}
      {v.open && <ItemSheet item={v.open} allowNote={false} onClose={() => v.setOpen(null)} onAdd={(l) => { cart.add(l); v.setOpen(null); }} />}
    </div>
  );
}
