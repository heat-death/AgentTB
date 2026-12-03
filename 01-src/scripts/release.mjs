import { spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { zipSync } from 'fflate';
import { VERSION } from '../shared/catalog.mjs';
import { installWebViewSdk } from './webview2.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tag = 'AgentTB-' + VERSION + '-win-x64';
const { values: args } = parseArgs({ options: {
  'output-root': { type: 'string' }, 'approved-release': { type: 'string' },
} });
const approval = args['approved-release'];
const official = join(root, '..', '02-产物', '22-正式发布');
if (approval !== undefined) {
  if (approval !== 'v' + VERSION || !/^\d+\.\d+\.\d+$/.test(VERSION) || args['output-root']) {
    throw new Error('正式发布须提供 --approved-release v<当前版本>，并使用默认构建目录。');
  }
  function git(...parameters) {
    const result = spawnSync('git', parameters, { cwd: root, encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error('无法核对 Git 标签或工作区。');
    return result.stdout.trim();
  }
  if (git('status', '--porcelain') || git('rev-parse', 'refs/tags/' + approval + '^{commit}') !== git('rev-parse', 'HEAD')) {
    throw new Error('正式发布需要干净工作区和指向当前提交的版本标签。');
  }
  const built = spawnSync(process.execPath, ['--import', './scripts/workspace-dependencies.mjs', './scripts/build.mjs'], { cwd: root, stdio: 'inherit', windowsHide: true });
  if (built.status !== 0) throw built.error ?? new Error('正式版本构建失败。');
}
if (args['output-root']) {
  const requested = resolve(root, args['output-root']);
  const protectedRoot = await realpath(official).catch(() => resolve(official));
  for (let dir = requested; ; dir = dirname(dir)) {
    const existing = await realpath(dir).catch(() => dir);
    const within = relative(protectedRoot, existing);
    if (within === '' || (!isAbsolute(within) && within !== '..' && !within.startsWith('../') && !within.startsWith('..\\'))) {
      throw new Error('候选包须输出到构建目录。');
    }
    if (dir === dirname(dir)) break;
  }
}
const candidates = join(root, '..', '02-产物', '23-构建与归档', 'packages');
const releases = args['output-root'] ? resolve(root, args['output-root']) :
  await mkdir(candidates, { recursive: true }).then(() => mkdtemp(join(candidates, 'candidate-')));
const output = join(releases, tag);
const runtime = join(output, 'runtime');
const thirdParty = join(output, 'licenses');
const command = process.platform === 'win32' && process.arch === 'x64';
if (!command) throw new Error('Build the Windows x64 package on Windows x64.');

const dependencyTree = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
const extra = join(root, 'design', 'licenses', 'node-' + process.version + '.txt');
const sdk = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
await mkdir(runtime, { recursive: true });
await mkdir(thirdParty, { recursive: true });
const webview = await installWebViewSdk(root, output, thirdParty);

await cp(join(root, '..', '02-产物', '23-构建与归档', 'build'), join(output, 'dist'), { recursive: true, dereference: true });
await cp(process.execPath, join(runtime, 'node.exe'));
await cp(extra, join(thirdParty, 'Node.js-' + process.version + '.txt'));
await cp(join(root, 'design', 'licenses', 'Geist-OFL.txt'), join(thirdParty, 'Geist-OFL.txt'));
await cp(join(root, '..', '00-文档', '产品文档.md'), join(output, '使用说明.md'));
for (const file of ['LICENSE','NOTICE','THIRD_PARTY_NOTICES.md']) await cp(join(root, '..', file), join(thirdParty, file));

for (const [dependency, info] of Object.entries(dependencyTree.packages)) {
  if (!dependency.startsWith('node_modules/') || info.dev || info.optional) continue;
  const source = join(root, '..', '90-依赖', dependency);
  const files = (await readdir(source, { withFileTypes: true })).filter((item) => item.isFile() && /^(?:license|licence|notice|copyright)(?:\.|$)/i.test(item.name));
  // The published compiler runtime omits the React monorepo's MIT license file.
  if (dependency === 'node_modules/react-compiler-runtime' && files.length === 0) {
    await cp(join(root, '..', '90-依赖', 'node_modules', 'react', 'LICENSE'), join(thirdParty, 'react-compiler-runtime-LICENSE.txt'));
  }
  const label = dependency.replace(/^node_modules\//, '').replaceAll('/', '-').replaceAll('@', '');
  for (const file of files) await cp(join(source, file.name), join(thirdParty, label + '-' + file.name));
}
await writeFile(join(output, '命令行入口.cmd'), [
  '@echo off', 'chcp 65001 >nul', 'setlocal', '"%~dp0runtime\\node.exe" "%~dp0dist\\cli.mjs" %*', 'endlocal', '',
].join('\r\n'), 'utf8');

const png = await readFile(join(root, 'ui', 'assets', 'agenttb.png'));
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2);
ico.writeUInt16LE(1, 4);
ico[6] = 64;
ico[7] = 64;
ico.writeUInt16LE(1, 10);
ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);
const iconPath = join(releases, 'agenttb-launcher.ico');
await writeFile(iconPath, Buffer.concat([ico, png]));
const launcher = join(output, 'AgentTB.exe');
const assembly = join(releases, 'AssemblyVersion.cs');
const windowsVersion = VERSION.split('-')[0] + '.0';
await writeFile(assembly, [
  'using System.Reflection;',
  '[assembly: AssemblyVersion("' + windowsVersion + '")]',
  '[assembly: AssemblyFileVersion("' + windowsVersion + '")]',
  '',
].join('\n'));
const compiled = spawnSync(sdk, [
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/reference:System.Windows.Forms.dll',
  '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll', ...webview.map((file) => '/reference:' + file),
  '/win32icon:' + iconPath, '/out:' + launcher, join(root, 'scripts', 'AgentTBLauncher.cs'), assembly,
], { stdio: 'inherit', windowsHide: true, shell: false });
if (compiled.error || compiled.status !== 0) throw compiled.error ?? new Error('Windows launcher build failed.');

const archive = {};
async function addDir(directory, within = '') {
  for (const child of await readdir(directory, { withFileTypes: true })) {
    const location = join(directory, child.name);
    const key = within + child.name;
    if (child.isDirectory()) await addDir(location, key + '/');
    else if (child.isFile()) archive[tag + '/' + key] = await readFile(location);
  }
}
for (const folder of ['dist', 'runtime', 'licenses']) await addDir(join(output, folder), folder + '/');
for (const name of ['AgentTB.exe', '使用说明.md', '命令行入口.cmd', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll']) archive[tag + '/' + name] = await readFile(join(output, name));
const zipped = join(releases, tag + '.zip');
const bytes = zipSync(archive, { level: 3 });
await writeFile(zipped, bytes);
const published = approval ? join(official, tag + '.zip') : undefined;
if (published) {
  await mkdir(official, { recursive: true });
  await copyFile(zipped, published, constants.COPYFILE_EXCL);
}
console.log(JSON.stringify({ launcher, zip: zipped, published, bytes: bytes.byteLength }, null, 2));
