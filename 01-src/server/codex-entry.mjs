import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { AppError, insist } from './errors.mjs';
import { configFile } from './native-sources.mjs';
import { resolveWorker } from './worker.mjs';

const run = promisify(execFile);
const canonical = (path) =>
  process.platform === 'win32' ? resolve(path.replace(/^\\\\\?\\/, '')).toLowerCase() : resolve(path);
const market = 'agenttb-local',
  selector = 'agenttb@agenttb-local';
const prompt =
  '---\ndescription: 查找、比较并使用本地 AgentTB 工具\nargument-hint: [任务]\n---\n\n通过 AgentTB 完成下面的任务。已知合适工具时直接使用，需要选型时先调用 agenttb_catalog，然后仅查看选中项。\n\n$ARGUMENTS\n';
async function readOptional(file) {
  try {
    const meta = await lstat(file);
    if (!meta.isFile() || meta.isSymbolicLink() || meta.size > 8192) return '[existing]';
    return await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
export async function codexEntryStatus(spec) {
  const conf = await configFile(spec.connection.path, 'toml');
  const file = join(spec.root, 'prompts', 'agenttb.md');
  const content = await readOptional(file);
  const enabled = conf?.plugins?.[selector]?.enabled === true;
  return { plugin: enabled, slash: content === prompt, slashConflict: content !== null && content !== prompt };
}
export async function enableCodexEntry(software) {
  const spec = software.spec('codex');
  insist((await software.status(spec)).connected, '请先连接 Codex 的 AgentTB MCP', 409);
  const root = await realpath(join(dirname(software.runtime.bridge), 'codex-marketplace'));
  const cli = await resolveWorker({ adapter: 'codex', client: 'app_codex', cwd: software.store.root });
  const conf = await configFile(spec.connection.path, 'toml');
  const existing = conf?.marketplaces?.[market];
  if (existing) {
    const path = typeof existing.source === 'string' ? existing.source : (existing.source?.path ?? existing.path);
    const stored = typeof path === 'string' && (await realpath(path).catch(() => null));
    insist(
      stored && canonical(stored) === canonical(root),
      '同名 Codex 插件市场来自其他目录',
      409,
      'native_conflict'
    );
  }
  const command = async (args) => {
    try {
      await run(cli.executable, [...cli.baseArgs, 'plugin', ...args], {
        cwd: root,
        timeout: 45000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      });
    } catch (e) {
      throw new AppError(
        'Codex 插件登记失败。' +
          String(e.stderr || e.message)
            .replace(/https?:\/\/\S+/g, '[地址]')
            .slice(0, 240),
        409,
        'plugin_install'
      );
    }
  };
  if (!existing) await command(['marketplace', 'add', root, '--json']);
  const prior = await codexEntryStatus(spec);
  if (!prior.plugin) await command(['add', selector, '--json']);
  const folder = join(spec.root, 'prompts'),
    file = join(folder, 'agenttb.md');
  if (!prior.slash && !prior.slashConflict) {
    await mkdir(folder, { recursive: true });
    insist(!(await lstat(folder)).isSymbolicLink(), '提示词目录是外部链接，请使用 /skills 入口', 409);
    try {
      await writeFile(file, prompt, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  return codexEntryStatus(spec);
}
