import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DEVICE_KINDS, type DeviceKind } from '@qr/shared';
import type { BusinessCtx } from '../App';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { logoFor } from '../lib/theme';
import { Button, ErrorBox, Input, LangSwitch, Logo } from '../components/ui';

const ROLE_ICON: Record<DeviceKind, string> = {
  // Поръчване с пръст, котлон с пара, екран с номера.
  kiosk: 'M9 11V5.5a1.5 1.5 0 0 1 3 0V10m0 0V8.5a1.5 1.5 0 0 1 3 0V11m0-1a1.5 1.5 0 0 1 3 0v4.5A6.5 6.5 0 0 1 11.5 21c-2.5 0-3.9-1.2-5-3l-2.3-3.8a1.5 1.5 0 0 1 2.5-1.6L9 15V11',
  kitchen: 'M4 11h16v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-4ZM2 11h20M8 7c0-1.5 1.5-1.5 1.5-3M13 7c0-1.5 1.5-1.5 1.5-3',
  board: 'M3 5h18v12H3zM8 21h8M12 17v4M7 9v4M10 9v4M14 9h3M14 13h3',
};

/** Първи екран на таблета. Местен вариант: „Какъв ще е този таблет?“ + ПИН (реш. 25). Облак: код от админ панела. */
export function Pair({ ctx }: { ctx: BusinessCtx }) {
  const { t } = useI18n();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const change = params.has('change');
  const [ready, setReady] = useState(change);
  const [kind, setKind] = useState<DeviceKind | null>(null);
  const [byCode, setByCode] = useState(!ctx.location?.roleSelect);

  // Вече свързано устройство (напр. след рестарт на таблета) отива направо на екрана си.
  useEffect(() => {
    if (change) return;
    api.get<{ device: { kind: string } }>('/api/device/me')
      .then((d) => nav(`/${d.device.kind}`, { replace: true })).catch(() => setReady(true));
  }, [nav, change]);
  if (!ready) return null;
  if (byCode) return <div className="auth-page"><ByCode onBack={ctx.location?.roleSelect ? () => setByCode(false) : undefined} /></div>;
  if (kind) return <PinPad kind={kind} onBack={() => setKind(null)} />;
  return (
    <main className="role">
      <header className="role-head">
        <span className="row"><Logo url={logoFor(ctx.business.brand, false)} name={ctx.business.name} size={44} /><strong>{ctx.business.name}</strong></span>
        <LangSwitch />
      </header>
      <h1>{t('role.title')}</h1>
      <p className="muted">{t('role.hint')}</p>
      <div className="role-grid">
        {(['kiosk', 'kitchen', 'board'] satisfies readonly (typeof DEVICE_KINDS)[number][]).map((k) => (
          <button key={k} className={`role-btn role-${k}`} onClick={() => setKind(k)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ROLE_ICON[k]} /></svg>
            <span><b>{t(`role.${k}`)}</b><small>{t(`role.${k}.hint`)}</small></span>
          </button>
        ))}
      </div>
      <button className="link-btn" onClick={() => setByCode(true)}>{t('role.other')}</button>
    </main>
  );
}

function PinPad({ kind, onBack }: { kind: DeviceKind; onBack: () => void }) {
  const { t } = useI18n();
  const nav = useNavigate();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const claim = async (value: string) => {
    setBusy(true); setError(null);
    try {
      await api.post('/api/device/claim', { kind, pin: value, label: t(`role.${kind}`) });
      window.QRBridge?.setExitPin?.(value);
      nav(`/${kind}`, { replace: true });
    } catch (e) { setError(e); setPin(''); } finally { setBusy(false); }
  };
  const press = (d: string) => {
    if (busy || pin.length >= 6) return;
    const next = pin + d;
    setPin(next); setError(null);
    if (next.length === 6) void claim(next);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  return (
    <main className="role role-pin">
      <button className="back-link link-btn" onClick={onBack}>‹ {t('role.back')}</button>
      <h1>{t(`role.${kind}`)}</h1>
      <h2>{t('role.pinTitle')}</h2>
      <div className="pin-dots" aria-label={`${pin.length}/6`}>{[0, 1, 2, 3, 4, 5].map((i) => <i key={i} className={i < pin.length ? 'is-on' : ''}>{pin[i] ?? ''}</i>)}</div>
      <ErrorBox error={error} />
      <div className="pin-pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0'].map((d, i) => (d
          ? <button key={i} disabled={busy} onClick={() => press(d)}>{d}</button> : <span key={i} />))}
        <button disabled={busy} aria-label={t('role.delete')} onClick={() => setPin(pin.slice(0, -1))}>⌫</button>
      </div>
      <p className="muted">{t('role.pinHint')}</p>
    </main>
  );
}

function ByCode({ onBack }: { onBack?: () => void }) {
  const { t } = useI18n();
  const nav = useNavigate();
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const d = await api.post<{ kind: string }>('/api/device/pair', { code });
      nav(`/${d.kind}`, { replace: true });
    } catch (err) { setError(err); }
  };
  return (
    <form className="auth-card" onSubmit={submit}>
      <h1>{t('device.pairTitle')}</h1>
      <p className="muted">{t('device.pairHint')}</p>
      <Input className="code-input" inputMode="numeric" autoFocus maxLength={6} value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="000000" />
      <ErrorBox error={error} />
      <Button big disabled={code.length !== 6}>{t('device.pair')}</Button>
      {onBack && <button type="button" className="link-btn" onClick={onBack}>‹ {t('role.back')}</button>}
    </form>
  );
}
