import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { BOARD_LIMITS, boardView, readyChipSpans, type BoardSnapshot, type I18nText } from '@qr/shared';
import { api, ApiError } from '../lib/api';
import { beep, useLoad, useNow, useStream, safeStorage } from '../lib/hooks';
import { I18nProvider, useI18n } from '../lib/i18n';
import { applyBrand, logoFor } from '../lib/theme';
import { Clock, ErrorBox, LangSwitch, LiveDot, Logo, QrCode } from '../components/ui';
import { Kiosk } from './Kiosk';
import { useCornerTaps, usePing, type DeviceMe } from './shared';

/** Общо за кухня, табло и киоск: зарежда устройството; ако не е свързано → /device. */
export function DeviceScreen({ kind }: { kind: DeviceMe['device']['kind'] }) {
  const { data, error, reload } = useLoad<DeviceMe>('/api/device/me');
  const nav = useNavigate();
  useCornerTaps(() => nav('/device?change=1'));
  // Таблетът може да тръгне преди сървъра (сутрин, след спиране на тока) — опитва, докато стане.
  const waiting = Boolean(error) && !data && !(error instanceof ApiError && error.status < 500);
  useEffect(() => {
    if (!waiting) return;
    const iv = setInterval(reload, 5000);
    return () => clearInterval(iv);
  }, [waiting, reload]);
  useEffect(() => {
    if (!data) return;
    applyBrand(data.business.brand, data.business.theme);
    if (data.location.exitPin) window.QRBridge?.setExitPin?.(data.location.exitPin);
  }, [data]);
  if (error instanceof ApiError && error.status === 401) return <Navigate to="/device" replace />;
  if (error && !data) return <div className="cust-center"><ErrorBox error={error} /></div>;
  if (!data) return null;
  if (data.device.kind !== kind) return <Navigate to={`/${data.device.kind}`} replace />;
  return (
    <I18nProvider initial={data.business.defaultLocale} storageKey={`locale:${kind}`}>
      {kind === 'kitchen' && <Kitchen me={data} />}
      {kind === 'board' && <Board me={data} />}
      {kind === 'kiosk' && <Kiosk me={data} />}
    </I18nProvider>
  );
}

// --- Кухня ---------------------------------------------------------------------

interface KOrder {
  id: string; number: number; status: 'pending' | 'accepted' | 'ready'; channel: 'qr' | 'kiosk'; note: string | null;
  createdAt: string; acceptedAt: string | null; readyAt: string | null;
  items: { qty: number; name: I18nText; note: string | null; removed: { name: I18nText }[]; addons: { name: I18nText; qty: number }[] }[];
}

function Kitchen({ me }: { me: DeviceMe }) {
  const { t, text, err } = useI18n();
  const { data, online } = useStream<{ orders: KOrder[] }>('/api/device/stream');
  const { lost, printerError } = usePing(me);
  const [tab, setTab] = useState<'all' | 'pending' | 'accepted' | 'ready'>('all');
  const store = safeStorage('local');
  const [sound, setSound] = useState(store.get('kitchen-sound') !== 'off');
  const [error, setError] = useState<string | null>(null);
  const now = useNow(15_000);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!data) return;
    const ids = new Set(data.orders.filter((o) => o.status === 'pending' || o.channel === 'kiosk').map((o) => o.id));
    if (seen.current && sound && [...ids].some((id) => !seen.current!.has(id))) beep();
    seen.current = ids;
  }, [data, sound]);

  const act = async (o: KOrder, action: string) => {
    if (action === 'reject' && !confirm(t('kitchen.confirmReject', { n: o.number }))) return;
    if (action === 'no_show' && !confirm(t('kitchen.confirmNoShow', { n: o.number }))) return;
    try { setError(null); await api.post(`/api/device/orders/${o.id}/${action}`); } catch (e) { setError(err(e)); }
  };
  const orders = data?.orders ?? [];
  const count = (s: string) => orders.filter((o) => o.status === s).length;
  const cards = orders.filter((o) => o.status !== 'ready' && (tab === 'all' || o.status === tab));
  const ready = orders.filter((o) => o.status === 'ready');
  const mins = (iso: string | null) => (iso ? Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60000)) : 0);
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="kitchen">
      <header className="k-head">
        <strong className="k-title">{t('kitchen.title')}</strong>
        {(['all', 'pending', 'accepted', 'ready'] as const).map((s) => (
          <button key={s} className={`k-tab${tab === s ? ' is-on' : ''}`} onClick={() => setTab(s)}>
            {s === 'all' ? t('common.all') : s === 'pending' ? t('kitchen.new') : s === 'accepted' ? t('kitchen.cooking') : t('kitchen.ready')}
            <b className={`k-badge k-${s}`}>{s === 'all' ? orders.length : count(s)}</b>
          </button>
        ))}
        <span className="grow" />
        <LiveDot online={online && !lost} />
        <button className="k-icon" title={t('kitchen.sound')} onClick={() => { setSound(!sound); store.set('kitchen-sound', sound ? 'off' : 'on'); }}>
          {sound ? '🔊' : '🔇'}
        </button>
        <LangSwitch locales={me.business.enabledLocales} />
        <Clock />
      </header>
      {lost && <div className="k-error">{t('help.lost')}</div>}
      {!lost && printerError && printerError !== 'printer_not_set' && <div className="k-error">🖨 {t('kitchen.printer')} {err({ code: printerError })}</div>}
      {error && <div className="k-error">{error}</div>}
      <main className="k-grid">
        {(tab === 'ready' ? ready : cards).map((o) => {
          const hasMods = o.items.some((i) => i.addons.length || i.removed.length || i.note) || Boolean(o.note);
          return (
            <article key={o.id} className={`k-card k-${o.status}`}>
              <div className="k-card-head">
                <span className="k-num"><small>№</small>{o.number}</span>
                <span className="k-meta">
                  <b>{o.channel === 'kiosk' ? `${t('kitchen.kiosk')} · ` : ''}{o.status === 'pending' ? t('kitchen.statusNew')
                    : o.status === 'accepted' ? t('kitchen.statusCooking') : t('kitchen.ready')}</b>
                  <span>{o.status === 'pending' ? `${hhmm(o.createdAt)} · ${t('kitchen.ago', { min: mins(o.createdAt) })}`
                    : o.acceptedAt ? `${t('kitchen.acceptedAt', { time: hhmm(o.acceptedAt) })} · ${mins(o.acceptedAt)}′` : ''}</span>
                </span>
              </div>
              {hasMods && <div className="k-warn">⚠ {t('kitchen.hasAddons')}</div>}
              <div className="k-items">
                {o.items.map((i, k) => {
                  const mod = i.addons.length || i.removed.length || i.note;
                  return (
                    <div key={k} className={`k-item${mod ? ' is-mod' : ''}`}>
                      <div className="k-item-name"><b className={`k-qty${i.qty > 1 ? ' is-multi' : ''}`}>{i.qty}×</b>{text(i.name)}</div>
                      {i.addons.map((a, j) => <div key={`a${j}`} className="k-mod k-add"><i>+</i>{a.qty > 1 ? `${a.qty}× ` : ''}{text(a.name)}</div>)}
                      {i.removed.map((r, j) => <div key={`r${j}`} className="k-mod k-no"><i>−</i>{t('kitchen.legendNo')} {text(r.name)}</div>)}
                      {i.note && <div className="k-mod k-note">✎ {i.note}</div>}
                      {!mod && <div className="k-std">{t('kitchen.standard')}</div>}
                    </div>
                  );
                })}
                {o.note && <div className="k-mod k-note">✎ {o.note}</div>}
              </div>
              <div className="k-actions">
                {o.status === 'pending' && <><button className="k-btn k-btn-reject" onClick={() => act(o, 'reject')}>{t('kitchen.reject')}</button>
                  <button className="k-btn k-btn-accept" onClick={() => act(o, 'accept')}>{t('kitchen.accept')} ›</button></>}
                {o.status === 'accepted' && <><button className="k-btn k-btn-back" onClick={() => act(o, 'back')}>‹ {t('kitchen.back')}</button>
                  <button className="k-btn k-btn-ready" onClick={() => act(o, 'ready')}>{t('kitchen.readyBtn')} ✓</button></>}
                {o.status === 'ready' && <><button className="k-btn k-btn-back" onClick={() => act(o, 'back')}>‹ {t('kitchen.back')}</button>
                  <button className="k-btn k-btn-ready" onClick={() => act(o, 'collected')}>{t('kitchen.collected')}</button></>}
              </div>
            </article>
          );
        })}
        {data && (tab === 'ready' ? ready : cards).length === 0 && <p className="k-empty">{t('kitchen.empty')}</p>}
      </main>
      <footer className="k-foot">
        <b>{t('kitchen.readyRow')}</b>
        {ready.map((o) => {
          const late = mins(o.readyAt) >= 5;
          return (
            <span key={o.id} className={`k-ready${late ? ' is-late' : ''}`}>
              № {o.number}{late && <small>{t('kitchen.waiting', { min: mins(o.readyAt) })}</small>}
              <button onClick={() => act(o, 'collected')}>{t('kitchen.collected')}</button>
              {late && <button className="is-danger" onClick={() => act(o, 'no_show')}>{t('kitchen.noShow')}</button>}
            </span>
          );
        })}
        <span className="grow" />
        <span className="k-legend"><i className="k-add">+</i>{t('kitchen.legendAdd')} <i className="k-no">−</i>{t('kitchen.legendNo')} <i className="k-note">✎</i>{t('kitchen.legendNote')}</span>
      </footer>
    </div>
  );
}

// --- Табло -----------------------------------------------------------------------

function Board({ me }: { me: DeviceMe }) {
  const { t } = useI18n();
  const { data, online } = useStream<BoardSnapshot>('/api/device/stream');
  usePing(me);
  const [qr, setQr] = useState<{ url: string; secondsLeft: number; period: number; at: number } | null>(null);
  const now = useNow(500);

  useEffect(() => {
    if (!me.location.qrEnabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const load = () => api.get<{ url: string; secondsLeft: number; period: number }>('/api/device/qr')
      .then((q) => { setQr({ ...q, at: Date.now() }); timer = setTimeout(load, q.secondsLeft * 1000 + 300); })
      .catch(() => { timer = setTimeout(load, 5000); });
    load();
    return () => clearTimeout(timer);
  }, [me.location.qrEnabled]);

  const left = qr ? Math.max(0, qr.secondsLeft - Math.floor((now.getTime() - qr.at) / 1000)) : 0;
  // Готовите номера „остаряват“ от получаването на снимъка; изтеклите се махат без ново събитие от сървъра (реш. 23).
  const stamp = useMemo(() => Date.now(), [data]);
  const view = boardView(data ?? { cooking: [], ready: [], readyWindow: 0, readyMax: BOARD_LIMITS.readyMaxDefault },
    Math.max(0, (now.getTime() - stamp) / 1000));
  const chipSpans = readyChipSpans(Math.max(0, view.ready.length - 1));
  return (
    <div className="board" style={me.business.brand.boardBackgroundUrl ? { backgroundImage: `url(${me.business.brand.boardBackgroundUrl})` } : undefined}>
      <header className="b-head">
        <span className="row"><Logo url={logoFor(me.business.brand, true)} name={me.business.name} size={40} /><strong>{me.business.name}</strong></span>
        <span className="row"><span className={`live ${online ? 'is-on' : ''}`}><i />{t('common.live')}</span><Clock /></span>
      </header>
      <main className="b-cols">
        <section className="b-col b-cooking">
          <h2><span className="b-ico">⏱</span>{t('board.cooking')}
            {view.cookingMore > 0 && <em className="b-more">{t('board.more', { n: view.cookingMore })}</em>}
            <small>{t('board.cookingSub')}</small></h2>
          <div className={`b-list c${view.cookingLevel}`}>{view.cooking.map((n) => <div key={n} className="b-num">{n}</div>)}</div>
        </section>
        <section className="b-col b-ready">
          <h2><span className="b-ico">✓</span>{t('board.ready')}
            {view.readyMore > 0 && <em className="b-more">{t('board.more', { n: view.readyMore })}</em>}
            <small>{t('board.readySub')}</small></h2>
          <div className={`b-list lv${view.readyLevel}${view.ready.length > 4 ? ' rows2' : ''}`}>
            {view.ready.map((r, i) => (
              <div key={r.n} className={`b-num${i === 0 ? ' is-new' : ''}${r.age < BOARD_LIMITS.popSeconds ? ' is-pop' : ''}`}
                style={view.readyLevel === 2 && i > 0 ? { gridColumn: `span ${chipSpans[i - 1]}` } : undefined}>
                {r.n}
                {i === 0 ? <span className="b-take">{t('board.take')}</span>
                  : r.age >= 60 && <span className="b-ago">{Math.floor(r.age / 60)} {t('board.min')}</span>}
              </div>
            ))}
            {view.ready.length === 0 && <div className="b-num is-empty">—</div>}
          </div>
        </section>
      </main>
      {me.location.qrEnabled && qr && (
        <footer className="b-qr">
          <div className="b-qr-code"><QrCode value={qr.url} size={150} /></div>
          <div className="grow">
            <h3>{t('board.orderPhone')}</h3>
            <p>{t('board.orderPhoneSub')}</p>
            <p className="b-steps"><span>① {t('board.step1')}</span><span>② {t('board.step2')}</span><span>③ {t('board.step3')}</span></p>
          </div>
          <div className="b-timer">
            <small>{t('board.codeChanges')}</small>
            <b>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</b>
            <span className="b-bar"><i style={{ width: `${(left / (qr.period || 60)) * 100}%` }} /></span>
            <small>{t('board.onlyHere')}</small>
          </div>
        </footer>
      )}
    </div>
  );
}
