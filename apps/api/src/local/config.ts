import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newIdentityKey } from './identity';

/** Всичко тайно на местния сървър. Прави се само при първото пускане; файлът е достъпен само за администратори. */
export interface LocalConfig {
  identityKey: string; secretsKey: string; qrSecret: string; contactKey: string;
  /** Парола за базата; базата слуша само на този компютър. */
  dbPassword: string; dbPort: number;
  /** С него помощната програма (само от администратор) сменя забравена парола. */
  adminToken: string;
  /** 0 = още не е избран. */
  port: number;
  /** Версията, която последно е работила с базата. */
  version: string;
  /** Втора папка за архивите (напр. USB). */
  backupCopyDir: string | null;
}

const token = (n = 24) => randomBytes(n).toString('base64url');

export function defaultConfig(): LocalConfig {
  return { identityKey: newIdentityKey(), secretsKey: randomBytes(32).toString('base64'), qrSecret: token(), contactKey: token(),
    dbPassword: token(), dbPort: 0, adminToken: token(32), port: 0, version: '', backupCopyDir: null };
}

export class ConfigStore {
  readonly file: string;
  data: LocalConfig;
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'config.json');
    this.data = { ...defaultConfig(), ...(existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}) };
    this.save();
  }
  set(patch: Partial<LocalConfig>) { Object.assign(this.data, patch); this.save(); }
  /** Първо нов файл, после смяна: при спиране на тока остава старият или новият, не половин. */
  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600, flush: true });
    renameSync(tmp, this.file);
  }
}

/** Кои тайни пътуват с архива, за да се премести системата на нов компютър, без таблетите да се свързват наново. */
export const PORTABLE = ['identityKey', 'secretsKey', 'qrSecret', 'contactKey'] as const;
