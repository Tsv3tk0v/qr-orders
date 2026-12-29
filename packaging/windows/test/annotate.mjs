// При неуспех показва края на лога като бележка към изпълнението — вижда се и без вход в GitHub.
import { existsSync, readFileSync } from 'node:fs';
for (const file of process.argv.slice(2)) {
  if (!existsSync(file)) continue;
  // eslint-disable-next-line no-control-regex
  const lines = readFileSync(file, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter((l) => l.trim());
  const text = lines.slice(-70).join('\n').slice(-6000);
  console.log(`::error title=${file}::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
