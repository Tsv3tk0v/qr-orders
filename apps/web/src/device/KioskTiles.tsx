import { useState, type ReactNode } from 'react';
import type { Locale } from '@qr/shared';
import { useI18n } from '../lib/i18n';
import type { CartLine } from '../lib/cart';
import { hasOptions, useItemOptions } from '../lib/options';
import { logoFor } from '../lib/theme';
import { ErrorBox, ItemImage, Logo } from '../components/ui';
import { lineTotal, type MenuItem } from '../customer/Customer';
import { useDoneText, useLineDetails, type KioskView } from './Kiosk';
import './tiles.css';

const PATHS = {
  next: 'M9 5l7 7-7 7', back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5',
  restart: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
  printer: 'M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z',
} as const;
function Icon({ name, w = 3 }: { name: keyof typeof PATHS; w?: number }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={PATHS[name]} /></svg>;
}

function Qty({ value, onChange, min = 0, light }: { value: number; onChange: (q: number) => void; min?: number; light?: boolean }) {
  return (
    <span className={`kt-qty${light ? ' is-light' : ''}`}>
      <button aria-label="−" disabled={value <= min} onClick={() => onChange(value - 1)}><Icon name="minus" /></button>
      <b>{value}</b>
      <button aria-label="+" disabled={value >= 20} onClick={() => onChange(value + 1)}><Icon name="plus" /></button>
    </span>
  );
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const LANG: Record<Locale, string> = { bg: 'Български', en: 'English' };

/** Киоск, тема „Плочки“ (реш. 26; мокъпи К1т–К5т): плочка до плочка, едри цели, една лента с действието отдолу. */
export function TilesKiosk({ v }: { v: KioskView }) {
  const { t, text, price, locale, setLocale } = useI18n();
  const details = useLineDetails();
  const doneText = useDoneText(v.done);
  const [edit, setEdit] = useState<CartLine | null>(null);
  const { me, menu, cart } = v;
  const brand = <><Logo url={logoFor(me.business.brand, false)} name={me.business.name} size={56} /><strong>{me.business.name}</strong></>;

  if (v.step === 'start') {
    const hit = menu?.items.find((i) => i.badgeHit && i.imageUrl) ?? menu?.items.find((i) => i.imageUrl);
    return (
      <div className="kt kt-start" onClick={() => v.setStep('menu')}>
        <header>{brand}
          {me.business.enabledLocales.length > 1 && (
            <div className="kt-lang" onClick={(e) => e.stopPropagation()}>
              {me.business.enabledLocales.map((l) => <button key={l} className={l === locale ? 'is-on' : ''} onClick={() => setLocale(l)}>{LANG[l]}</button>)}
            </div>
          )}
        </header>
        <div className="kt-start-text">
          <h1>{t('kiosk.orderHere')}</h1>
          <p>{t('kiosk.subtitle')}</p>
        </div>
        <div className="kt-start-photo">{hit?.imageUrl && <img src={hit.imageUrl} alt="" />}</div>
        <button className="kt-start-go"><b>{t('kiosk.start')}</b><i><Icon name="next" /></i></button>
      </div>
    );
  }
  if (v.step === 'done' && v.done) {
    return (
      <div className="kt kt-done">
        <header>{brand}<i className="kt-ok"><Icon name="check" w={3.4} /></i></header>
        <h1>{doneText.title}</h1>
        <p>{doneText.sub}</p>
        <div className={`kt-number${v.done.number > 99 ? ' is-long' : ''}`}><small>{t('cust.yourNumber')}</small><b>{v.done.number}</b>
          <span>{me.business.name}, {new Date(v.done.createdAt).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' })}</span></div>
        <div className="kt-watch"><i />{t('kiosk.watchScreen')}</div>
        <button className="kt-go" onClick={v.restart}>{t('common.done')}</button>
        <small className="kt-next">{t('kiosk.newIn', { s: Math.max(0, v.countdown) })}</small>
      </div>
    );
  }

  const frame = (body: ReactNode, slab?: ReactNode) => (
    <div className="kt">
      <header>{brand}<button className="kt-restart" onClick={v.restart}><Icon name="restart" w={2.4} />{t('kiosk.restart')}</button></header>
      {body}
      {slab && <footer className="kt-slab">{slab}</footer>}
    </div>
  );
  const editing = edit && v.byId.get(edit.itemId);
  if (edit && editing) {
    return frame(<ItemPage key={edit.key} item={editing} initial={edit} back={t('kiosk.yourOrder')} onBack={() => setEdit(null)}
      action={t('common.save')} onSave={(l) => { cart.replace(edit.key, l); setEdit(null); }} />);
  }
  if (v.open) {
    return frame(<ItemPage key={v.open.id} item={v.open} back={t('kiosk.backToMenu')} onBack={() => v.setOpen(null)}
      action={t('cust.add')} onSave={(l) => { cart.add(l); v.setOpen(null); }} />);
  }
  if (v.step === 'cart') {
    return frame(
      <main className="kt-cart">
        <h1>{t('kiosk.yourOrder')}</h1>
        {cart.lines.length === 0 && <p className="kt-note">{t('cust.emptyCart')}</p>}
        {cart.lines.map((l) => {
          const item = v.byId.get(l.itemId);
          if (!item) return null;
          const d = details(item, l);
          return (
            <div key={l.key} className="kt-line">
              <ItemImage url={item.imageUrl} name={text(item.name)} size={112} />
              <div className="grow"><b>{text(item.name)}</b>
                {d.addons && <span>{d.addons}</span>}{d.removed && <span>{d.removed}</span>}
                {hasOptions(item) && <button className="kt-edit" onClick={() => setEdit(l)}>{t('common.edit')}</button>}</div>
              <div className="kt-line-end"><em>{price(lineTotal(item, l.qty, l.addons))}</em><Qty value={l.qty} onChange={(q) => cart.setQty(l.key, q)} /></div>
            </div>
          );
        })}
        <div className="kt-total">{t('common.total')}<em>{price(v.total)}</em></div>
        <div className="kt-hint">{me.location.hasPrinter && <i><Icon name="printer" w={2} /></i>}{t(me.location.hasPrinter ? 'kiosk.printHint' : 'kiosk.screenHint')}</div>
        <ErrorBox error={v.error} />
      </main>,
      <>
        <button className="kt-go is-white" onClick={() => v.setStep('menu')}><Icon name="back" />{t('cust.menu')}</button>
        <button className="kt-go grow" disabled={v.busy || v.count === 0} onClick={v.order}><span>{t('kiosk.order')}</span><span>{price(v.total)}</span></button>
      </>,
    );
  }
  return frame(
    <>
      <nav className="kt-tabs">
        {menu?.categories.map((c) => (
          <button key={c.id} className={c.id === v.cat ? 'is-on' : ''}
            onClick={(e) => { v.setCat(c.id); e.currentTarget.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); }}>{text(c.name)}</button>
        ))}
      </nav>
      {v.shown.some(hasOptions) && <p className="kt-sub">{t('kiosk.addonsAfter')}</p>}
      <main className="kt-grid" key={v.cat}>{v.shown.map((i) => <Tile key={i.id} item={i} v={v} />)}</main>
    </>,
    v.count > 0 && (
      <>
        <div><small>{v.count === 1 ? t('kiosk.item1') : t('kiosk.items', { n: v.count })}</small><b>{price(v.total)}</b></div>
        <button className="kt-go" onClick={() => v.setStep('cart')}>{t('kiosk.toOrder')}<Icon name="next" /></button>
      </>
    ),
  );
}

function Tile({ item, v }: { item: MenuItem; v: KioskView }) {
  const { t, text, price } = useI18n();
  const lines = v.cart.lines.filter((l) => l.itemId === item.id);
  const last = lines[lines.length - 1];
  // Без добавки и „без“ няма какво да се избира: едно докосване = в поръчката.
  const add = () => (hasOptions(item) ? v.setOpen(item) : v.cart.add({ itemId: item.id, qty: 1, removed: [], addons: [] }));
  return (
    <div className={`kt-tile${last ? ' is-in' : ''}`}>
      <button className="kt-tile-main" onClick={add}>
        <ItemImage url={item.imageUrl} name={text(item.name)} size={232} />
        <span className="kt-name"><b>{text(item.name)}</b><em>{price(item.priceCents)}</em></span>
        <i className="kt-plus"><Icon name="plus" /></i>
      </button>
      {item.badgeHit && <span className="kt-hit">{t('kiosk.hit')}</span>}
      {last && <Qty value={lines.reduce((s, l) => s + l.qty, 0)} onChange={(q) => v.cart.setQty(last.key, last.qty + q - lines.reduce((s, l) => s + l.qty, 0))} />}
    </div>
  );
}

function ItemPage({ item, initial, back, onBack, action, onSave }: { item: MenuItem; initial?: CartLine; back: string; onBack: () => void;
  action: string; onSave: (l: Omit<CartLine, 'key'>) => void }) {
  const { t, text, price } = useI18n();
  const o = useItemOptions(item, initial);
  return (
    <>
      <main className="kt-item">
        <button className="kt-back" onClick={onBack}><Icon name="back" />{back}</button>
        <section className="kt-hero">
          <ItemImage url={item.imageUrl} name={text(item.name)} size={212} />
          <div><h2>{text(item.name)}</h2><em>{price(item.priceCents)}</em>
            {text(item.description) && <p>{text(item.description)}</p>}
            {item.allergens.length > 0 && <p>{t('cust.allergens')}: {item.allergens.map((a) => t(`allergen.${a}` as 'allergen.milk').toLowerCase()).join(', ')}</p>}</div>
        </section>
        {item.addons.length > 0 && (
          <section>
            <h3>{t('kiosk.addons')}<span>{item.maxAddons ? t('cust.upTo', { n: item.maxAddons }) : t('common.optional')}</span></h3>
            {item.addons.map((a) => {
              const q = o.addons[a.id] ?? 0;
              return a.maxQty > 1 ? (
                <div key={a.id} className={`kt-opt${q ? ' is-on' : ''}`}>{text(a.name)}<em>+{price(a.priceCents)}</em>
                  <span className="kt-qty"><button aria-label="−" disabled={!q} onClick={() => o.setAddon(a.id, q - 1)}><Icon name="minus" /></button><b>{q}</b>
                    <button aria-label="+" disabled={q >= o.maxOf(a)} onClick={() => o.setAddon(a.id, q + 1)}><Icon name="plus" /></button></span></div>
              ) : (
                <button key={a.id} className={`kt-opt${q ? ' is-on' : ''}`} aria-pressed={q > 0} disabled={o.isFull(a.id)} onClick={() => o.setAddon(a.id, q ? 0 : 1)}>
                  <i>{q > 0 && <Icon name="check" w={3.4} />}</i>{text(a.name)}<em>+{price(a.priceCents)}</em></button>
              );
            })}
          </section>
        )}
        {o.removable.length > 0 && (
          <section>
            <h3>{t('cust.without')}<span>{t('cust.removeFrom')}</span></h3>
            <div className="kt-without">{o.removable.map((b) => {
              const on = o.removed.includes(b.id);
              return <button key={b.id} aria-pressed={on} className={on ? 'is-on' : ''} onClick={() => o.toggleRemoved(b.id)}>
                {on && <Icon name="check" w={3.4} />}{upperFirst(`${t('cust.noWord')} ${text(b.name).toLowerCase()}`)}</button>;
            })}</div>
          </section>
        )}
      </main>
      <footer className="kt-slab"><Qty light min={1} value={o.qty} onChange={o.setQty} />
        <button className="kt-go grow" onClick={() => onSave(o.line())}><span>{action}</span><span>{price(lineTotal(item, o.qty, o.chosen))}</span></button></footer>
    </>
  );
}
