import pg from 'pg';
import { createLitePool, isPgliteUrl } from './pglite';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

/** Контекст на заявката: един бизнес или (рядко) цялата платформа. */
export type Scope = { businessId: string } | { platform: true } | { anonymous: true };

export function createPool(connectionString: string): Db {
  if (isPgliteUrl(connectionString)) return createLitePool(connectionString);
  const pool = new pg.Pool({ connectionString, max: 10 });
  // Прекъсната свободна връзка (напр. рестарт на базата) не бива да спира целия сървър; пулът прави нова.
  pool.on('error', (e) => console.error(`[база] прекъсната връзка: ${e.message}`));
  // Същото за връзка, която в момента се ползва: заявката ѝ дава грешка, процесът остава.
  pool.on('connect', (c) => c.on('error', () => {}));
  return pool;
}

/**
 * Всяка работа с данни минава оттук: транзакция + контекст за RLS.
 * Контекстът е `SET LOCAL` и изчезва с края на транзакцията,
 * така че връзката се връща в пула чиста.
 */
export async function withScope<T>(db: Db, scope: Scope, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if ('businessId' in scope) {
      await client.query("SELECT set_config('app.business_id', $1, true)", [scope.businessId]);
    } else if ('platform' in scope) {
      await client.query("SELECT set_config('app.scope', 'platform', true)");
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
