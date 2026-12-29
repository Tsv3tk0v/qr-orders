import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { safeStorage } from '../lib/hooks';
import { useI18n, type TKey } from '../lib/i18n';
import { Button, ErrorBox, Input, Notice, QrCode } from '../components/ui';
import { addSampleMenu } from './sample';
import './helper.css';

type Level = 'ok' | 'warn' | 'error' | 'info';
interface Check { id: string; level: Level; code: string; data?: Record<string, unknown> }
interface TestOrder {
  id: string; number: number; startedAt: number; kitchen: boolean; board: boolean;
  printer: { ok: boolean; error: string | null } | null; stage: 'cooking' | 'ready' | 'done';
}
interface Status {
  version: string; locationId: string; native: boolean; startedAt: string | null; importDir: string | null;
  checks: Check[]; urls: string[]; pin: string | null; test: TestOrder | null;
  tablets: { id: string; kind: 'kitchen' | 'board' | 'kiosk'; name: string; online: boolean; ip: string | null; appVersion: string | null; lastSeenAt: string | null }[];
  printer: { kind: 'network' | 'windows'; host: string | null; port: number; name: string | null; width: 58 | 80 };
  backups: { name: string; size: number; at: string; reason: string }[]; backupCopyDir: string | null;
}

/** Редът е и редът на първоначалната настройка: първо повредите, после меню → таблети → принтер → втори архив. */
const ORDER = ['database', 'network', 'firewall', 'disk', 'backup', 'menu', 'tablet.kitchen', 'tablet.kiosk', 'tablet.board', 'printer',
  'backupCopy', 'discovery'];
const SECTION: Record<string, string> = { database: 'server', disk: 'server', backup: 'server', backupCopy: 'server', network: 'network',
  firewall: 'network', discovery: 'network', menu: 'menu', printer: 'printer', 'tablet.kitchen': 'tablets', 'tablet.kiosk': 'tablets', 'tablet.board': 'tablets' };
/** Обект без киоск, табло или принтер е нормален: такъв ред може да се махне с „Не ми трябва“. */
const OPTIONAL = new Set(['tablet.kiosk', 'tablet.board', 'printer', 'backupCopy']);

const when = (iso: string | Date) => new Date(iso).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function Helper() {
  const { t, tx, locale } = useI18n();
  const [s, setS] = useState<Status | null>(null);
  const [lost, setLost] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const store = safeStorage('local');
  const [skipped, setSkipped] = useState<string[]>(() => { try { return JSON.parse(store.get('helper-skip') ?? '[]'); } catch { return []; } });
  const testing = Boolean(s?.test && s.test.stage !== 'done');
  const load = useCallback(() => api.get<Status>('/api/helper/status').then((d) => { setS(d); setLost(false); })
    .catch((e) => { if (e instanceof ApiError && e.status < 500) setError(e); else setLost(true); }), []);
  useEffect(() => {
    void load();
    const iv = setInterval(() => { if (!document.hidden) void load(); }, testing ? 1500 : 6000);
    return () => clearInterval(iv);
  }, [load, testing]);

  if (error && !s) return <div className="page"><ErrorBox error={error} /></div>;
  if (!s) return <div className="page"><h1>{t('help.title')}</h1><p className="muted">{lost ? t('help.lost') : t('help.checking')}</p></div>;

  const skip = (id: string, on: boolean) => {
    const next = on ? [...skipped, id] : skipped.filter((x) => x !== id);
    setSkipped(next); store.set('helper-skip', JSON.stringify(next));
  };
  const say = (c: Check) => {
    const text = tx(`help.c.${c.id}.${c.code}`, 'help.checking');
    return text.replace(/\{(\w+)\}/g, (_, k) => {
      const v = c.data?.[k];
      return k === 'at' && v ? when(v as string) : typeof v === 'number' ? v.toLocaleString(locale === 'bg' ? 'bg-BG' : 'en-GB') : String(v ?? '');
    });
  };
  const hidden = (c: Check) => c.code === 'none' && OPTIONAL.has(c.id) && skipped.includes(c.id);
  const open = s.checks.filter((c) => (c.level === 'warn' || c.level === 'error') && !hidden(c))
    .sort((a, b) => Number(b.level === 'error' && b.code !== 'offline') - Number(a.level === 'error' && a.code !== 'offline')
      || ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  const next = open[0];
  const section = (id: string, title: TKey, children: ReactNode) => (
    <section id={`h-${id}`} className="card h-card">
      <h2>{t(title)}</h2>
      {s.checks.filter((c) => SECTION[c.id] === id).map((c) => (
        <div key={c.id} className={`h-check is-${hidden(c) ? 'skip' : c.level}`}>
          <i aria-hidden>{hidden(c) ? '–' : c.level === 'ok' ? '✓' : c.level === 'info' ? '·' : '!'}</i><span className="grow">{say(c)}</span>
          {c.code === 'none' && OPTIONAL.has(c.id) && (
            <button className="link-btn" onClick={() => skip(c.id, !hidden(c))}>{t(hidden(c) ? 'help.unskip' : 'help.skip')}</button>
          )}
        </div>
      ))}
      {children}
    </section>
  );

  return (
    <div className="page helper">
      <div className="page-head">
        <h1>{t('help.title')}</h1>
        <span className={`h-pill ${lost ? 'is-error' : open.some((c) => c.level === 'error') ? 'is-error' : open.length ? 'is-warn' : 'is-ok'}`}>
          {lost ? t('help.lost') : !open.length ? t('help.allOk') : open.length === 1 ? t('help.issue1') : t('help.issues', { n: open.length })}
        </span>
      </div>
      <ErrorBox error={error} />
      {next && !lost && (
        <a className={`h-next is-${next.level}`} href={`#h-${SECTION[next.id]}`}
          onClick={(e) => { e.preventDefault(); document.getElementById(`h-${SECTION[next.id]}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
          <small>{t('help.next')}</small><strong>{say(next)}</strong><span aria-hidden>↓</span>
        </a>
      )}
      <div className="h-cols">
        <div>
          {section('menu', 'help.sec.menu', <MenuPart empty={s.checks.some((c) => c.id === 'menu' && c.code === 'empty')} onDone={load} />)}
          {section('tablets', 'help.sec.tablets', <Tablets s={s} onChange={load} />)}
          {section('test', 'help.sec.test', <TestPart s={s} onStart={load} />)}
        </div>
        <div>
          {section('printer', 'help.sec.printer', <PrinterPart s={s} onChange={load} />)}
          {section('server', 'help.sec.server', s.native && <BackupPart s={s} onChange={load} />)}
          {section('network', 'help.sec.network', (
            <p className="muted small">{t('help.addresses')}: {s.urls.map((u) => <code key={u} className="mono">{u} </code>)}</p>
          ))}
          <section className="card h-card">
            <h2>{t('help.sec.support')}</h2>
            <p className="muted small">{t('help.supportHint')}</p>
            <a className="btn btn-ghost" href="/api/helper/support.txt" download>{t('help.support')}</a>
            <p className="muted small">{t('help.version', { v: s.version })}{s.startedAt && `, ${t('help.since', { at: when(s.startedAt) })}`}</p>
          </section>
        </div>
      </div>
    </div>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

function MenuPart({ empty, onDone }: { empty: boolean; onDone: () => Promise<void> }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  return (
    <>
      <div className="row">
        <Link className={`btn ${empty ? 'btn-ghost' : 'btn-primary'}`} to="/admin/menu">{t('help.menuOpen')}</Link>
        {empty && <Button kind="accent" disabled={busy} onClick={() => run(async () => { await addSampleMenu(); await onDone(); })}>{t('help.menuSample')}</Button>}
      </div>
      {empty && <p className="muted small">{t('help.menuSampleHint')}</p>}
      <ErrorBox error={error} />
    </>
  );
}

function Tablets({ s, onChange }: { s: Status; onChange: () => Promise<void> }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const url = s.urls[0] ? `${s.urls[0]}/app` : null;
  return (
    <>
      <div className="h-connect">
        {url && <QrCode value={url} size={148} />}
        <div className="grow">
          <p>{t('help.tabletHow')}</p>
          <p className="muted small">{t('help.tabletAuto')}</p>
          {url && <code className="mono small">{url}</code>}
        </div>
      </div>
      {s.pin && (
        <div className="h-pin"><span>{t('help.pin')}</span><b className="mono">{s.pin.slice(0, 3)} {s.pin.slice(3)}</b>
          <button className="link-btn" disabled={busy} onClick={() => confirm(t('help.pinConfirm')) && run(async () => { await api.post('/api/helper/pin'); await onChange(); })}>{t('help.pinNew')}</button></div>
      )}
      <ErrorBox error={error} />
      {s.tablets.length > 0 && (
        <ul className="h-list">
          {s.tablets.map((d) => (
            <li key={d.id}><span className={`live ${d.online ? 'is-on' : ''}`}><i /></span><b>{t(`device.kind.${d.kind}`)}</b>
              <span className="muted small grow">{d.online ? `${t('help.online')}${d.ip ? `, ${d.ip}` : ''}` : d.lastSeenAt ? `${t('loc.lastSeen')} ${when(d.lastSeenAt)}` : t('help.offline')}</span></li>
          ))}
        </ul>
      )}
    </>
  );
}

function PrinterPart({ s, onChange }: { s: Status; onChange: () => Promise<void> }) {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const [found, setFound] = useState<{ network: { host: string; mac: string | null }[]; windows: string[] } | null>(null);
  const [finding, setFinding] = useState(false);
  const [asked, setAsked] = useState<'ask' | 'yes' | 'no' | 'narrow' | null>(null);
  const [manual, setManual] = useState<string | null>(null);
  const isSet = s.printer.kind === 'network' ? Boolean(s.printer.host) : Boolean(s.printer.name);
  const save = (b: object) => run(async () => { await api.patch(`/api/admin/settings/locations/${s.locationId}`, b); setManual(null); setAsked(null); await onChange(); });
  const find = () => run(async () => {
    setFinding(true); setFound(null);
    try { setFound(await api.post('/api/helper/printer/find')); } finally { setFinding(false); }
  });
  const test = () => run(async () => {
    setAsked(null);
    const r = await api.post<{ ok: boolean; error: string | null }>('/api/helper/printer/test');
    await onChange();
    if (!r.ok) throw new ApiError(500, r.error ?? 'printer_error', null);
    setAsked('ask');
  });
  const options = found && [...found.network.map((n) => ({ key: n.host, title: t('help.printerNet'), name: n.host, on: s.printer.kind === 'network' && s.printer.host === n.host,
    body: { printerKind: 'network', printerHost: n.host, printerPort: 9100 } })),
  ...found.windows.map((w) => ({ key: w, title: t('help.printerWin'), name: w, on: s.printer.kind === 'windows' && s.printer.name === w,
    body: { printerKind: 'windows', printerName: w } }))];
  return (
    <>
      <div className="row">
        <Button kind={isSet ? 'ghost' : 'primary'} disabled={busy} onClick={find}>{t('help.printerFind')}</Button>
        {isSet && <Button kind="primary" disabled={busy} onClick={test}>{t('help.printerTest')}</Button>}
        <button className="link-btn" onClick={() => setManual(manual === null ? s.printer.host ?? '' : null)}>{t('help.printerManual')}</button>
      </div>
      {finding && <p className="muted">{t('help.printerFinding')}</p>}
      {manual !== null && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); void save({ printerKind: 'network', printerHost: manual.trim() || null, printerPort: 9100 }); }}>
          <Input className="grow mono" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="10.0.0.50" />
          <Button disabled={busy}>{t('common.save')}</Button>
        </form>
      )}
      {options && (options.length === 0 ? <Notice kind="warn">{t('help.printerNone')}</Notice> : (
        <ul className="h-list">{options.map((o) => (
          <li key={o.key}><span className="grow"><b>{o.name}</b><small className="muted">{o.title}</small></span>
            {o.on ? <span className="tag tag-success">{t('help.printerCurrent')}</span>
              : <Button kind="ghost" className="btn-sm" disabled={busy} onClick={() => save(o.body)}>{t('help.printerUse')}</Button>}</li>
        ))}</ul>
      ))}
      <ErrorBox error={error} />
      {asked === 'ask' && (
        <div className="alert alert-info">{t('help.printerTestOk')}
          <div className="row h-ask"><Button className="btn-sm" kind="success" onClick={() => setAsked('yes')}>{t('help.printerYes')}</Button>
            <Button className="btn-sm" kind="ghost" onClick={async () => { await save({ printerWidth: 58 }); setAsked('narrow'); }}>{t('help.printerNarrow')}</Button>
            <Button className="btn-sm" kind="ghost" onClick={() => setAsked('no')}>{t('help.printerNo')}</Button></div></div>
      )}
      {asked === 'narrow' && <Notice>{t('help.printerNarrowDone')}</Notice>}
      {asked === 'no' && <Notice kind="warn">{t('help.printerNoHint')}</Notice>}
    </>
  );
}

function TestPart({ s, onStart }: { s: Status; onStart: () => Promise<void> }) {
  const { t, err } = useI18n();
  const { busy, error, run } = useAction();
  const [mine, setMine] = useState(false);
  const x = mine ? s.test : null;
  const step = (ok: boolean | null, text: string) => <li className={ok === null ? 'is-wait' : ok ? 'is-ok' : 'is-bad'}><i aria-hidden>{ok === null ? '…' : ok ? '✓' : '–'}</i>{text}</li>;
  return (
    <>
      <p className="muted small">{t('help.testHint')}</p>
      <Button disabled={busy || Boolean(x && x.stage !== 'done')} onClick={() => run(async () => { await api.post('/api/helper/test-order'); setMine(true); await onStart(); })}>{t('help.test')}</Button>
      <ErrorBox error={error} />
      {x && (
        <ul className="h-steps">
          {step(true, t('help.test.order', { n: x.number }))}
          {step(x.kitchen, t(x.kitchen ? 'help.test.kitchen' : 'help.test.kitchenNo'))}
          {step(x.board, t(x.board ? 'help.test.board' : 'help.test.boardNo'))}
          {step(x.printer?.ok ?? null, x.printer && !x.printer.ok ? `${t('help.test.printerNo')}: ${err({ code: x.printer.error })}` : t('help.test.printer'))}
          {step(x.stage === 'cooking' ? null : true, t('help.test.ready'))}
          {x.stage === 'done' && step(true, t('help.test.done'))}
        </ul>
      )}
    </>
  );
}

function BackupPart({ s, onChange }: { s: Status; onChange: () => Promise<void> }) {
  const { t, tx } = useI18n();
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [dir, setDir] = useState(s.backupCopyDir ?? '');
  const [drives, setDrives] = useState<string[]>([]);
  useEffect(() => { api.get<{ drives: string[] }>('/api/helper/drives').then((r) => setDrives(r.drives)).catch(() => {}); }, []);
  const down = useRef(false);
  // След връщане сървърът се пуска наново: чакаме го да падне и да стане, после презареждаме.
  useEffect(() => {
    if (!restoring) return;
    const at = Date.now();
    const iv = setInterval(() => {
      fetch('/api/health').then((r) => { if (r.ok && (down.current || Date.now() - at > 20_000)) location.reload(); }).catch(() => { down.current = true; });
    }, 1000);
    return () => clearInterval(iv);
  }, [restoring]);
  const setCopy = (value: string | null) => run(async () => { await api.put('/api/helper/backup-copy', { dir: value }); setDir(value ?? ''); await onChange(); });
  if (restoring) return <Notice>{t('help.restoring')}</Notice>;
  return (
    <>
      <div className="row"><Button kind="ghost" disabled={busy} onClick={() => run(async () => { setOk(false); await api.post('/api/helper/backup'); setOk(true); await onChange(); })}>{t('help.backupNow')}</Button>
        {ok && <span className="tag tag-success">{t('help.backupDone')}</span>}</div>
      <ErrorBox error={error} />
      <h3>{t('help.copy')}</h3>
      <p className="muted small">{t('help.copyHint')}</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void setCopy(dir.trim() || null); }}>
        <Input className="grow mono" value={dir} onChange={(e) => setDir(e.target.value)} placeholder={t('help.copyPlaceholder')} />
        <Button disabled={busy}>{t('help.copySet')}</Button>
        {s.backupCopyDir && <button type="button" className="link-btn" onClick={() => setCopy(null)}>{t('help.copyOff')}</button>}
      </form>
      {!s.backupCopyDir && drives.length > 0 && (
        <div className="row">{drives.map((d) => <button key={d} className="chip" onClick={() => setCopy(`${d.replace(/[\\/]$/, '')}\\QR Orders`)}>{`${d.replace(/[\\/]$/, '')}\\QR Orders`}</button>)}</div>
      )}
      {s.backups.length > 0 && (
        <details>
          <summary>{t('help.backups')} ({s.backups.length})</summary>
          <ul className="h-list">{s.backups.map((b) => (
            <li key={b.name}><span className="grow"><b>{when(b.at)}</b><small className="muted">{tx(`help.reason.${b.reason}`, 'common.none')}, {(b.size / 1024 / 1024).toLocaleString('bg-BG', { maximumFractionDigits: 1 })} MB</small></span>
              <button className="link-btn danger" onClick={() => confirm(t('help.restoreConfirm', { at: when(b.at) }))
                && run(async () => { await api.post('/api/helper/restore', { name: b.name }); setRestoring(true); })}>{t('help.restore')}</button></li>
          ))}</ul>
        </details>
      )}
    </>
  );
}
