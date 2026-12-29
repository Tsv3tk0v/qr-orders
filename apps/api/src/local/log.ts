import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

/** Дневник във файл: до 5 MB, пазят се текущият и предишният. */
export class FileLog {
  private size: number;
  constructor(readonly file: string, private max = 5 * 1024 * 1024) {
    mkdirSync(dirname(file), { recursive: true });
    this.size = existsSync(file) ? statSync(file).size : 0;
  }
  write(line: string) {
    try {
      if (this.size > this.max) { renameSync(this.file, `${this.file}.1`); this.size = 0; }
      appendFileSync(this.file, line);
      this.size += Buffer.byteLength(line);
    } catch { /* пълен диск не бива да спира поръчките */ }
  }
  info = (msg: string) => { this.write(`${JSON.stringify({ time: new Date().toISOString(), msg })}\n`); if (process.env.QR_LOG_CONSOLE) console.log(msg); };
  tail(lines: number): string {
    const read = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
    return (read(`${this.file}.1`) + read(this.file)).trimEnd().split('\n').slice(-lines).join('\n');
  }
}
