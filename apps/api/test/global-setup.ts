import { createPool } from '../src/db/pool';
import { migrate } from '../src/db/migrate';
import { TEST_MIGRATION_DB_URL } from './env';

/** Тестовата база се създава наново: празна схема + всички миграции. */
export default async function setup() {
  if (process.env.QR_SKIP_DB_SETUP === '1') return; // тестовете на местния сървър си правят собствена база
  const pool = createPool(TEST_MIGRATION_DB_URL);
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await pool.end();
  await migrate(TEST_MIGRATION_DB_URL);
}
