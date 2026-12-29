import { useLoad } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { logoFor } from '../lib/theme';
import { LangSwitch, Logo } from '../components/ui';
import type { BusinessCtx } from '../App';

/** Отваря се на самия таблет (QR в „Помощник“): сваля приложението и го свързва с този сървър (реш. 25). */
export function ConnectApp({ ctx }: { ctx: BusinessCtx }) {
  const { t } = useI18n();
  const { data: server } = useLoad<{ id: string }>('/api/discover');
  const link = `qrorders://connect?url=${encodeURIComponent(location.origin)}${server?.id ? `&id=${server.id}` : ''}`;
  return (
    <main className="role connect">
      <header className="role-head">
        <span className="row"><Logo url={logoFor(ctx.business.brand, false)} name={ctx.business.name} size={44} /><strong>{ctx.business.name}</strong></span>
        <LangSwitch />
      </header>
      <h1>{t('app.title')}</h1>
      <ol>
        <li><h2>{t('app.step1')}</h2><p className="muted">{t('app.step1Hint')}</p>
          <a className="btn btn-primary btn-big" href="/app/qr-orders-device.apk" download>{t('app.download')}</a></li>
        <li><h2>{t('app.step2')}</h2><p className="muted">{t('app.step2Hint')}</p>
          <a className="btn btn-accent btn-big" href={link}>{t('app.connect')}</a></li>
      </ol>
      <a className="link-btn" href="/device">{t('app.browser')}</a>
    </main>
  );
}
