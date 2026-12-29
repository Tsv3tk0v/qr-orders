import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BOARD_LIMITS, contrastRatio, DEFAULT_BRAND, FONTS, KIOSK_THEMES, MIN_CONTRAST, ORDER_WINDOW, QR_PERIODS, validateBrand,
  type BrandTokens, type KioskTheme, type Locale, type QrPeriod, type Theme } from '@qr/shared';
import { api } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { useI18n, type TKey } from '../lib/i18n';
import { applyBrand } from '../lib/theme';
import { Button, ErrorBox, Field, ImageUpload, Input, Notice, QrCode, Segmented, Toggle } from '../components/ui';
import type { BusinessCtx } from '../App';

interface LocationRow {
  id: string; slug: string; name: string; status: 'active' | 'inactive'; hostname: string | null;
  qrEnabled: boolean; kioskEnabled: boolean; qrAutoAccept: boolean; kioskAutoAccept: boolean;
  printerHost: string | null; printerPort: number; printerCodepage: number; ticketQr: boolean; prepMinutesEstimate: number;
  boardReadyMinutes: number; boardReadyMax: 3 | 6;
  qrPeriodSeconds: QrPeriod; orderWindowMinutes: number; kioskTheme: KioskTheme;
  printerKind: 'network' | 'windows'; printerName: string | null; printerMode: 'raster' | 'text'; printerWidth: 58 | 80;
}
interface Settings {
  theme: Theme; brand: BrandTokens; defaultLocale: Locale; enabledLocales: Locale[]; currency: string; locations: LocationRow[];
}

const COLOR_FIELDS: { key: keyof BrandTokens; label: TKey; against: (b: BrandTokens) => string }[] = [
  { key: 'primary', label: 'look.primary', against: () => '#FFFFFF' },
  { key: 'accent', label: 'look.accent', against: (b) => b.onAccent },
  { key: 'onAccent', label: 'look.onAccent', against: (b) => b.accent },
  { key: 'menuBackground', label: 'look.menuBackground', against: (b) => b.text },
  { key: 'boardBackground', label: 'look.boardBackground', against: () => '#FFFFFF' },
  { key: 'text', label: 'look.text', against: (b) => b.menuBackground },
];
const STATUS_FIELDS: typeof COLOR_FIELDS = [
  { key: 'cooking', label: 'look.cooking', against: () => '#FFFFFF' },
  { key: 'ready', label: 'look.ready', against: () => '#FFFFFF' },
];

export function Appearance({ ctx }: { ctx: BusinessCtx }) {
  const { t } = useI18n();
  const { data } = useLoad<Settings>('/api/admin/settings');
  const { data: versions, reload } = useLoad<{ id: string; publishedBy: string | null; createdAt: string; theme: Theme }[]>('/api/admin/settings/appearance/versions');
  if (!data) return null;
  return <AppearanceForm initial={data} versions={versions ?? []} onPublished={reload} businessName={ctx.business.name} />;
}

function AppearanceForm({ initial, versions, onPublished, businessName }:
  { initial: Settings; versions: { id: string; publishedBy: string | null; createdAt: string }[]; onPublished: () => void; businessName: string }) {
  const { t } = useI18n();
  const [theme, setTheme] = useState<Theme>(initial.theme);
  const [brand, setBrand] = useState<BrandTokens>({ ...DEFAULT_BRAND, ...initial.brand });
  const [locales, setLocales] = useState<Locale[]>(initial.enabledLocales);
  const [defLocale, setDefLocale] = useState<Locale>(initial.defaultLocale);
  const [error, setError] = useState<unknown>(null);
  const [ok, setOk] = useState(false);
  const issues = validateBrand(brand);

  const publish = async () => {
    setError(null); setOk(false);
    try {
      const clean = Object.fromEntries(Object.entries(brand).filter(([, v]) => v !== '' && v !== undefined));
      await api.put('/api/admin/settings/appearance', { theme, brand: clean, enabledLocales: locales, defaultLocale: defLocale });
      setOk(true); onPublished(); applyBrand(brand, theme);
    } catch (e) { setError(e); }
  };
  const colorRow = (f: (typeof COLOR_FIELDS)[number]) => {
    const value = brand[f.key] as string;
    const valid = /^#[0-9a-fA-F]{6}$/.test(value);
    const ratio = valid ? contrastRatio(value, f.against(brand)) : 0;
    return (
      <div key={f.key} className="color-row">
        <input type="color" value={valid ? value : '#000000'} onChange={(e) => setBrand({ ...brand, [f.key]: e.target.value.toUpperCase() })} />
        <span className="grow">{t(f.label)}</span>
        {valid && <span className={`tag ${ratio >= MIN_CONTRAST ? 'tag-success' : 'tag-failed'}`}>{ratio.toFixed(1).replace('.', ',')}:1 {ratio >= MIN_CONTRAST ? '✓' : '✗'}</span>}
        <Input className="input-hex mono" value={value} onChange={(e) => setBrand({ ...brand, [f.key]: e.target.value })} />
      </div>
    );
  };

  return (
    <div className="page page-wide">
      <div className="page-head"><h1>{t('look.title')}</h1>
        <Button kind="accent" disabled={issues.length > 0} onClick={publish}>{t('look.publish')}</Button></div>
      <ErrorBox error={error} />
      {ok && <Notice kind="ok">{t('common.saved')}</Notice>}
      <div className="three-col-wide">
        <div>
          <div className="card form-grid">
            <h2>{t('look.theme')}</h2>
            <Segmented value={theme} onChange={setTheme} options={[{ value: 'light', label: t('look.theme.light') }, { value: 'classic', label: t('look.theme.classic') }]} />
            <h2>🖼 {t('look.logos')}</h2>
            <Field label={t('look.logoDark')}><ImageUpload value={brand.logoDarkUrl ?? ''} onChange={(u) => setBrand({ ...brand, logoDarkUrl: u || undefined })} /></Field>
            <Field label={t('look.logoLight')}><ImageUpload value={brand.logoLightUrl ?? ''} onChange={(u) => setBrand({ ...brand, logoLightUrl: u || undefined })} /></Field>
          </div>
          <div className="card form-grid">
            <h2>🌐 {t('look.languages')}</h2>
            <Toggle checked disabled onChange={() => {}} label={t('look.bgDefault')} />
            <Toggle checked={locales.includes('en')} onChange={(v) => { setLocales(v ? ['bg', 'en'] : ['bg']); if (!v) setDefLocale('bg'); }} label={t('look.en')} />
            <Field label={t('look.defaultLocale')}>
              <Segmented value={defLocale} onChange={setDefLocale} options={locales.map((l) => ({ value: l, label: l === 'bg' ? t('look.bgDefault') : t('look.en') }))} />
            </Field>
            <p className="muted small">{t('look.currency')}: € EUR</p>
          </div>
        </div>
        <div>
          <div className="card">
            <h2>🎨 {t('look.colors')}</h2>
            {COLOR_FIELDS.map(colorRow)}
            <p className="muted small">{t('look.contrastHint')}</p>
          </div>
          <div className="card">
            <h2>🚦 {t('look.statusColors')}</h2>
            {STATUS_FIELDS.map(colorRow)}
          </div>
          <div className="card">
            <h2>🔤 {t('look.font')}</h2>
            <Segmented value={brand.font} onChange={(font) => setBrand({ ...brand, font })} options={FONTS.map((f) => ({ value: f, label: <span style={{ fontFamily: f }}>{f}</span> }))} />
          </div>
        </div>
        <div>
          <div className="card">
            <h2>👁 {t('look.preview')}</h2>
            <Preview brand={brand} theme={theme} name={businessName} />
          </div>
          {versions.length > 0 && (
            <div className="card">
              <h2>{t('look.versions')}</h2>
              {versions.slice(0, 8).map((v) => <div key={v.id} className="row-between small"><span>{new Date(v.createdAt).toLocaleString('bg-BG')}</span><span className="muted">{v.publishedBy}</span></div>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Preview({ brand, theme, name }: { brand: BrandTokens; theme: Theme; name: string }) {
  const { t } = useI18n();
  const bg = theme === 'light' ? '#FFFFFF' : brand.menuBackground;
  return (
    <div className="preview">
      <div className="preview-phone" style={{ background: bg, color: brand.text, fontFamily: brand.font }}>
        <strong>{name}</strong>
        <div className="row"><span className="chip" style={{ background: brand.primary, color: '#fff' }}>{t('common.all')}</span><span className="chip">…</span></div>
        <div className="preview-item"><span>{t('cust.menu')}</span><span className="plus" style={{ background: brand.accent, color: brand.onAccent }}>+</span></div>
        <div className="preview-cart" style={{ background: brand.primary }}><span>{t('cust.cart')}</span><span style={{ background: brand.accent, color: brand.onAccent }}>5,60 €</span></div>
      </div>
      <div className="preview-board" style={{ background: brand.boardBackground }}>
        <div style={{ background: brand.cooking }}><small>{t('board.cooking')}</small><b>49</b><b>48</b></div>
        <div style={{ background: brand.ready }}><small>{t('board.ready')}</small><b>45</b><b>44</b></div>
      </div>
    </div>
  );
}

interface DeviceRow { id: string; locationId: string; kind: 'kitchen' | 'board' | 'kiosk'; name: string; pairedAt: string | null; lastSeenAt: string | null; revokedAt: string | null }

export function Locations({ ctx }: { ctx: BusinessCtx }) {
  const { t } = useI18n();
  const { data, reload } = useLoad<Settings>('/api/admin/settings');
  const { data: devices, reload: reloadDevices } = useLoad<DeviceRow[]>('/api/admin/devices');
  const [error, setError] = useState<unknown>(null);
  const [code, setCode] = useState<{ deviceId: string; code: string } | null>(null);
  const patch = (id: string, body: object) => api.patch(`/api/admin/settings/locations/${id}`, body).then(reload).catch(setError);
  const addDevice = async (locationId: string, kind: string) => {
    try {
      const r = await api.post<{ device: DeviceRow; pairingCode: string }>('/api/admin/devices', { locationId, kind, name: t(`device.kind.${kind}` as TKey) });
      setCode({ deviceId: r.device.id, code: r.pairingCode }); reloadDevices();
    } catch (e) { setError(e); }
  };
  const newCode = async (id: string) => {
    const r = await api.post<{ pairingCode: string }>(`/api/admin/devices/${id}/pairing-code`);
    setCode({ deviceId: id, code: r.pairingCode }); reloadDevices();
  };
  const scheme = location.protocol;
  const apkUrl = `${location.origin}/app/qr-orders-device.apk`;
  return (
    <div className="page">
      <h1>{t('loc.title')}</h1>
      <ErrorBox error={error} />
      {ctx.localMode ? <Notice>{t('loc.tabletsInHelper')} <Link to="/admin/helper">{t('nav.helper')}</Link></Notice> : <div className="card row">
        <QrCode value={apkUrl} size={110} />
        <div className="grow">
          <h2>📱 {t('loc.app')}</h2>
          <p className="muted small">{t('loc.appHint')}</p>
          <a className="mono small" href={apkUrl}>{apkUrl}</a>
        </div>
      </div>}
      {data?.locations.map((l) => {
        const base = l.hostname && !ctx.localMode ? `${scheme}//${l.hostname}${location.port ? `:${location.port}` : ''}` : location.origin;
        return (
          <div key={l.id} className="card form-grid">
            <div className="row-between"><h2>📍 {l.name}</h2><Toggle checked={l.status === 'active'} onChange={(v) => patch(l.id, { status: v ? 'active' : 'inactive' })} label={t('loc.active')} /></div>
            {!ctx.localMode && <p className="muted small">{t('loc.address')}: <a href={base} target="_blank" rel="noreferrer" className="mono">{base}</a></p>}
            <div className="two-col">
              <div className="form-grid">
                <Toggle checked={l.qrEnabled} onChange={(v) => patch(l.id, { qrEnabled: v })} label={t('loc.qr')} />
                <Toggle checked={l.qrAutoAccept} disabled={!l.qrEnabled} onChange={(v) => patch(l.id, { qrAutoAccept: v })} label={t('loc.qrAuto')} />
                <Toggle checked={l.kioskEnabled} onChange={(v) => patch(l.id, { kioskEnabled: v })} label={t('loc.kiosk')} />
                <Toggle checked={l.kioskAutoAccept} disabled={!l.kioskEnabled} onChange={(v) => patch(l.id, { kioskAutoAccept: v })} label={t('loc.kioskAuto')} />
                <Toggle checked={l.ticketQr} onChange={(v) => patch(l.id, { ticketQr: v })} label={t('loc.ticketQr')} />
              </div>
              <div className="form-grid">
                {l.printerKind === 'windows'
                  ? <p><span className="field-label">{t('loc.printer')}</span><br />{l.printerName}</p>
                  : <Field label={t('loc.printer')}><Input defaultValue={l.printerHost ?? ''} placeholder="10.0.0.50"
                    onBlur={(e) => patch(l.id, { printerHost: e.target.value.trim() || null })} /></Field>}
                {ctx.localMode && <p className="muted small">{t('loc.printerInHelper')} <Link to="/admin/helper">{t('nav.helper')}</Link></p>}
                <div className="field"><span className="field-label">{t('loc.paper')}</span>
                  <Segmented value={String(l.printerWidth)} onChange={(v) => patch(l.id, { printerWidth: Number(v) })} options={[{ value: '80', label: '80 mm' }, { value: '58', label: '58 mm' }]} /></div>
                <div className="field"><span className="field-label">{t('loc.printerMode')}</span>
                  <Segmented value={l.printerMode} onChange={(v) => patch(l.id, { printerMode: v })}
                    options={[{ value: 'raster', label: t('loc.printerMode.raster') }, { value: 'text', label: t('loc.printerMode.text') }]} /></div>
                {l.printerMode === 'text' && (
                  <div className="two-col">
                    <Field label={t('loc.printerPort')}><Input type="number" defaultValue={l.printerPort} onBlur={(e) => patch(l.id, { printerPort: Number(e.target.value) })} /></Field>
                    <Field label={t('loc.codepage')}><Input type="number" defaultValue={l.printerCodepage} onBlur={(e) => patch(l.id, { printerCodepage: Number(e.target.value) })} /></Field>
                  </div>
                )}
                <Field label={t('loc.prep')}><Input type="number" min={1} max={180} defaultValue={l.prepMinutesEstimate}
                  onBlur={(e) => patch(l.id, { prepMinutesEstimate: Number(e.target.value) })} /></Field>
              </div>
            </div>
            {l.qrEnabled && (
              <div className="two-col">
                <div className="field"><span className="field-label">{t('loc.qrPeriod')}</span>
                  <Segmented value={String(l.qrPeriodSeconds)} onChange={(v) => patch(l.id, { qrPeriodSeconds: Number(v) })}
                    options={QR_PERIODS.map((n) => ({ value: String(n), label: n < 60 ? t('loc.sec', { n }) : t('loc.min', { n: n / 60 }) }))} />
                  <span className="field-hint">{t('loc.qrPeriodHint')}</span></div>
                <Field label={t('loc.window')} hint={t('loc.windowHint')}>
                  <Input type="number" min={ORDER_WINDOW.minMinutes} max={ORDER_WINDOW.maxMinutes} defaultValue={l.orderWindowMinutes} onBlur={(e) => {
                    const n = Math.min(ORDER_WINDOW.maxMinutes, Math.max(ORDER_WINDOW.minMinutes, Math.round(Number(e.target.value)) || ORDER_WINDOW.defaultMinutes));
                    e.target.value = String(n);
                    void patch(l.id, { orderWindowMinutes: n });
                  }} /></Field>
              </div>
            )}
            {l.kioskEnabled && (
              <div className="field"><span className="field-label">{t('loc.kioskTheme')}</span>
                <Segmented value={l.kioskTheme} onChange={(v) => patch(l.id, { kioskTheme: v })}
                  options={KIOSK_THEMES.map((k) => ({ value: k, label: t(`loc.kioskTheme.${k}`) }))} /></div>
            )}
            <h3>📺 {t('device.kind.board')}</h3>
            <div className="two-col">
              <Field label={t('loc.boardMinutes')}><Input type="number" min={1} max={BOARD_LIMITS.readyMinutesMax} defaultValue={l.boardReadyMinutes}
                onBlur={(e) => patch(l.id, { boardReadyMinutes: Math.min(BOARD_LIMITS.readyMinutesMax, Math.max(1, Number(e.target.value) || 1)) })} /></Field>
              <div className="field">
                <span className="field-label">{t('loc.boardMax')}</span>
                <Segmented value={String(l.boardReadyMax)} onChange={(v) => patch(l.id, { boardReadyMax: Number(v) as 3 | 6 })}
                  options={BOARD_LIMITS.readyMaxChoices.map((n) => ({ value: String(n), label: t('loc.boardUpTo', { n }) }))} />
              </div>
            </div>
            <p className="muted small">{t('loc.boardHint')}</p>
            <h3>{t('loc.devices')}</h3>
            <table className="table">
              <tbody>{devices?.filter((d) => d.locationId === l.id).map((d) => (
                <tr key={d.id} className={d.revokedAt ? 'is-dim' : ''}>
                  <td>{d.kind === 'kitchen' ? '🍳' : d.kind === 'board' ? '📺' : '🖥'} {d.name}</td>
                  <td className="small muted">{d.revokedAt ? t('loc.revoked') : d.lastSeenAt ? `${t('loc.lastSeen')} ${new Date(d.lastSeenAt).toLocaleString('bg-BG')}` : t('loc.never')}</td>
                  <td>{code?.deviceId === d.id && <span className="pair-code mono">{code.code}</span>}</td>
                  <td className="row">
                    {!ctx.localMode && <button className="link-btn" onClick={() => newCode(d.id)}>{t('loc.newCode')}</button>}
                    {!d.revokedAt && <button className="link-btn danger" onClick={() => api.post(`/api/admin/devices/${d.id}/revoke`).then(reloadDevices)}>{t('loc.revoke')}</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
            {code && devices?.some((d) => d.id === code.deviceId && d.locationId === l.id) && (
              <Notice kind="ok">{t('loc.pairingCode')}: <b className="mono pair-code">{code.code}</b> — {t('loc.pairingHint', { url: `${base}/device` })}</Notice>
            )}
            {!ctx.localMode && <div className="row">
              {(['kitchen', 'board', 'kiosk'] as const).map((k) => (
                <Button key={k} kind="ghost" onClick={() => addDevice(l.id, k)}>+ {t(`device.kind.${k}`)}</Button>
              ))}
            </div>}
          </div>
        );
      })}
    </div>
  );
}
