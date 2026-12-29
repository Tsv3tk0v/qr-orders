import type { WindowsPrinters } from '../print/service';
import type { Backups } from './backup';
import type { DiscoveryAnswer } from './discovery';

/** Какво местният сървър дава на приложението (реш. 24). В облака го няма. */
export interface NativeHost {
  version: string;
  startedAt: Date;
  dataDir: string;
  /** Папка за автоматичния импорт на артикули (вместо SFTP). */
  importDir: string;
  adminToken: string;
  httpPort(): number;
  discover(nonce?: string): Promise<DiscoveryAnswer>;
  /** Успя ли да отвори порта за автоматично намиране. */
  discoveryOk(): boolean;
  databaseOk(): Promise<boolean>;
  backups: Backups;
  backupCopyDir(): string | null;
  setBackupCopyDir(dir: string | null): Promise<void>;
  /** Рестарт, при който базата се връща от архива. */
  requestRestore(name: string): void;
  /** true/false = има ли правило в защитната стена; null = не може да се провери. */
  firewallOk(): Promise<boolean | null>;
  /** Други дискове, подходящи за втори архив (напр. USB). */
  otherDrives(): Promise<string[]>;
  logTail(lines: number): string;
  windowsPrinters?: WindowsPrinters;
}
