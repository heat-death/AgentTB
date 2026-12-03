import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, '..', '02-产物', '23-构建与归档', 'build');
const publicRoot = join(dist, 'public');
await mkdir(publicRoot, { recursive: true });
await Promise.all([
  cp(join(root, 'integrations','codex'), join(dist,'codex-marketplace'), { recursive:true }),
  cp(join(root, 'ui', 'index.html'), join(publicRoot, 'index.html')),
  cp(join(root, 'ui', 'assets'), join(publicRoot, 'assets'), { recursive: true }),
  build({
    nodePaths: [join(root, '..', '90-依赖', 'node_modules')], absWorkingDir: root, entryPoints: ['ui/main.jsx'], bundle: true, outfile: join(publicRoot, 'app.js'),
    minify: true, target: ['chrome120', 'edge120', 'firefox121', 'safari17'], format: 'esm',
    external: ['/assets/*'], jsx: 'automatic', define: { 'process.env.NODE_ENV': JSON.stringify('production') }, legalComments: 'linked',
  }),
  build({
    nodePaths: [join(root, '..', '90-依赖', 'node_modules')], absWorkingDir: root, entryPoints: { server: 'server/main.mjs', cli: 'server/cli.mjs', mcp: 'server/bridge.mjs' },
    outdir: dist, outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm', target: 'node24', mainFields: ['module', 'main'],
    banner: { js: "import { createRequire as __atbCreateRequire } from 'node:module'; const require = __atbCreateRequire(import.meta.url);" },
    legalComments: 'linked',
  }),
]);
console.log('AgentTB built in 02-产物/23-构建与归档/build/');
