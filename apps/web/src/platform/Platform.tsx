import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { Button, ErrorBox, Field, Input, LangSwitch, Notice, Toggle } from '../components/ui';
import { AuthGate } from '../admin/Login';

export function Platform({ baseDomain }: { baseDomain: string }) {
  const { data: status } = useLoad<{ needsSetup: boolean; localMode: boolean; native: boolean; onServer: boolean }>('/api/setup/status');
  const [setupDone, setSetupDone] = useState(false);
  if (!status) return null;
  if (status.native) return status.onServer ? <NativeSetup /> : <SetupElsewhere />;
  // Офлайн режим: след настройката същият адрес вече е бизнесът → към админ панела.
  if (status.needsSetup && !setupDone) return <Setup local={status.localMode}
    onDone={() => (status.localMode ? location.assign('/admin') : setSetupDone(true))} />;
  return <AuthGate>{() => <Businesses baseDomain={baseDomain} />}</AuthGate>;
}

/** Първо отваряне на местния сървър: на самия компютър, без код (реш. 25). След него — „Помощник“. */
function NativeSetup() {
  const { t } = useI18n();
  const [f, setF] = useState({ businessName: '', email: '', password: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true);
    try {
      await api.post('/api/setup', f);
      await api.post('/api/auth/login', { email: f.email, password: f.password });
      location.assign('/admin/helper');
    } catch (err) { setError(err); setBusy(false); }
  };
  const restore = async (file: File) => {
    setError(null); setBusy(true);
    try { await api.uploadBackup('/api/setup/restore', file); setRestoring(true); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  // Сървърът се пуска наново с данните от архива: чакаме бизнеса да се появи.
  useEffect(() => {
    if (!restoring) return;
    const iv = setInterval(() => {
      api.get<{ kind: string }>('/api/context').then((c) => { if (c.kind === 'business') location.assign('/admin'); }).catch(() => {});
    }, 1500);
    return () => clearInterval(iv);
  }, [restoring]);
  return (
    <div className="auth-page">
      <div className="auth-top"><LangSwitch /></div>
      <form className="auth-card" onSubmit={submit}>
        <h1>{t('setup.nativeTitle')}</h1>
        {restoring ? <Notice>{t('setup.restoring')}</Notice> : (
          <>
            <p className="muted">{t('setup.nativeHint')}</p>
            <Field label={t('setup.business')}><Input required autoFocus maxLength={120} value={f.businessName} onChange={(e) => setF({ ...f, businessName: e.target.value })} /></Field>
            <Field label={t('auth.email')}><Input type="email" autoComplete="username" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <Field label={t('setup.password')}><Input type="password" autoComplete="new-password" minLength={10} required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
            <ErrorBox error={error} />
            <Button big disabled={busy}>{t('setup.go')}</Button>
            <label className="link-btn center">{t('setup.haveBackup')}
              <input type="file" accept=".qrbackup" hidden disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; if (file) void restore(file); e.target.value = ''; }} /></label>
          </>
        )}
      </form>
    </div>
  );
}

/** Таблет или телефон, отворен преди настройката: казва къде да се направи и продължава сам след нея. */
function SetupElsewhere() {
  const { t } = useI18n();
  useEffect(() => {
    const iv = setInterval(() => { api.get<{ kind: string }>('/api/context').then((c) => { if (c.kind === 'business') location.reload(); }).catch(() => {}); }, 4000);
    return () => clearInterval(iv);
  }, []);
  return <div className="cust-center"><div><h1>{t('setup.elsewhereTitle')}</h1><p className="muted">{t('setup.elsewhereHint')}</p></div></div>;
}

function Setup({ onDone, local }: { onDone: () => void; local: boolean }) {
  const { t } = useI18n();
  const [f, setF] = useState({ code: '', email: '', password: '', name: '', businessName: '' });
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    const { businessName, ...rest } = f;
    try { await api.post('/api/setup', local ? f : rest); onDone(); } catch (err) { setError(err); }
  };
  return (
    <div className="auth-page">
      <div className="auth-top"><LangSwitch /></div>
      <form className="auth-card" onSubmit={submit}>
        <h1>{t('setup.title')}</h1>
        <p className="muted">{local ? t('setup.localHint') : t('setup.hint')}</p>
        {local && <Field label={t('plat.name')}><Input required value={f.businessName} onChange={(e) => setF({ ...f, businessName: e.target.value })} /></Field>}
        <Field label={t('setup.code')}><Input className="mono" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label={t('users.name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label={t('auth.email')}><Input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label={t('auth.new')}><Input type="password" minLength={10} required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <ErrorBox error={error} />
        <Button big>{t('setup.create')}</Button>
      </form>
    </div>
  );
}

interface Biz { id: string; slug: string; name: string; status: string; createdAt: string }

function Businesses({ baseDomain }: { baseDomain: string }) {
  const { t } = useI18n();
  const { data, reload } = useLoad<Biz[]>('/api/platform/businesses');
  const [f, setF] = useState({ slug: '', name: '', ownerEmail: '', ownerPassword: '', locSlug: 'center', locName: '', kiosk: false });
  const [error, setError] = useState<unknown>(null);
  const [created, setCreated] = useState<string | null>(null);
  const port = location.port ? `:${location.port}` : '';
  const url = (slug: string) => `${location.protocol}//${slug}.${baseDomain}${port}/admin`;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      await api.post('/api/platform/businesses', {
        slug: f.slug, name: f.name, owner: { email: f.ownerEmail, password: f.ownerPassword },
        location: { slug: f.locSlug, name: f.locName || f.name, kioskEnabled: f.kiosk },
      });
      setCreated(url(f.slug)); reload();
    } catch (err) { setError(err); }
  };
  const logout = async () => { await api.post('/api/auth/logout'); location.reload(); };
  return (
    <div className="page platform">
      <div className="page-head"><h1>{t('plat.businesses')}</h1><div className="row"><LangSwitch /><Button kind="ghost" onClick={logout}>{t('nav.logout')}</Button></div></div>
      <table className="table">
        <tbody>{data?.map((b) => (
          <tr key={b.id}><td><strong>{b.name}</strong><br /><small className="mono muted">{b.slug}.{baseDomain}</small></td>
            <td>{b.status}</td>
            <td className="row"><a className="btn btn-ghost btn-sm" href={url(b.slug)} target="_blank" rel="noreferrer">{t('plat.open')} ↗</a>
              <button className="link-btn" onClick={async () => {
                const email = prompt(t('plat.owner')); if (!email) return;
                const password = prompt(t('plat.ownerPass')); if (!password) return;
                try { await api.post(`/api/platform/businesses/${b.id}/owner`, { email, password }); alert(t('plat.ownerResetDone')); }
                catch (e) { setError(e); }
              }}>{t('plat.ownerReset')}</button></td></tr>
        ))}</tbody>
      </table>
      {created && <Notice kind="ok">{t('plat.created')} <a href={created} target="_blank" rel="noreferrer" className="mono">{created}</a></Notice>}
      <form className="card form-grid" onSubmit={submit}>
        <h2>{t('plat.new')}</h2>
        <Field label={t('plat.name')}><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label={t('plat.slug')} hint={f.slug ? `${f.slug}.${baseDomain}` : undefined}>
          <Input required pattern="[a-z0-9]([a-z0-9\-]{0,30}[a-z0-9])?" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} /></Field>
        <Field label={t('plat.owner')}><Input type="email" required value={f.ownerEmail} onChange={(e) => setF({ ...f, ownerEmail: e.target.value })} /></Field>
        <Field label={t('plat.ownerPass')}><Input minLength={10} required value={f.ownerPassword} onChange={(e) => setF({ ...f, ownerPassword: e.target.value })} /></Field>
        <h3>{t('plat.location')}</h3>
        <Field label={t('plat.locName')}><Input value={f.locName} placeholder={f.name} onChange={(e) => setF({ ...f, locName: e.target.value })} /></Field>
        <Field label={t('plat.locSlug')}><Input required value={f.locSlug} onChange={(e) => setF({ ...f, locSlug: e.target.value.toLowerCase() })} /></Field>
        <Toggle checked={f.kiosk} onChange={(kiosk) => setF({ ...f, kiosk })} label={t('loc.kiosk')} />
        <ErrorBox error={error} />
        <Button kind="accent">{t('common.add')}</Button>
      </form>
    </div>
  );
}
