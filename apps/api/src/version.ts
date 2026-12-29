/** Версията; при строежа на инсталатора се заменя с истинската (apps/api/scripts/build-local.mjs). */
declare const __QR_VERSION__: string | undefined;
export const VERSION: string = typeof __QR_VERSION__ === 'string' ? __QR_VERSION__ : process.env.QR_VERSION ?? 'dev';
/** Когато се смени, екраните на таблетите се презареждат сами. */
export const BUILD: string = VERSION === 'dev' ? `dev-${process.pid}` : VERSION;
