// Прави от сървъра един файл за местната инсталация:  node apps/api/scripts/build-local.mjs <версия> <папка>
import { build } from 'esbuild';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const [version = 'dev', out = join(root, 'dist-local')] = process.argv.slice(2);
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(root, 'apps/api/src/local/main.ts')], outfile: join(out, 'server.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none',
  external: ['pg-native'], define: { __QR_VERSION__: JSON.stringify(version) },
  plugins: [{ name: 'no-pglite', setup(b) { // местният вариант е с истински PostgreSQL (реш. 24)
    b.onResolve({ filter: /^@electric-sql\/pglite$/ }, () => ({ path: 'pglite', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const PGlite = null, types = {};' }));
  } }],
  banner: { js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __fu}from'node:url';import{dirname as __dn}from'node:path';const require=__cr(import.meta.url),__filename=__fu(import.meta.url),__dirname=__dn(__filename);" },
});
await cp(join(root, 'apps/web/dist'), join(out, 'web'), { recursive: true });
await cp(join(root, 'db/migrations'), join(out, 'migrations'), { recursive: true });
await writeFile(join(out, 'version.txt'), version);
console.log(`server.mjs ${version} → ${out}`);
