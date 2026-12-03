import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { parse as toml } from 'smol-toml';
import { parse as json } from 'jsonc-parser';
import { parseDocument } from 'yaml';
import { digest, inside, MAX_TEXT_BYTES } from './files.mjs';

const enc = (value) => String(value ?? '').trim().slice(0, 150);
const npmName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i;
const profileName = /^[a-z0-9_-]+$/i;
const pool = { user: '个人', project: '项目', system: '系统自带' };

export async function readable(path, kind) {
  try {
    const info = await stat(path);
    return kind === 'directory' ? info.isDirectory() : info.isFile();
  } catch { return false; }
}

async function children(path, { hidden = false } = {}) {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((item) => hidden || !item.name.startsWith('.'));
  } catch { return []; }
}

async function directories(path) {
  const entries = await children(path);
  const result = [];
  for (const item of entries) {
    const target = join(path, item.name);
    if (item.isDirectory() || item.isSymbolicLink() && await readable(target, 'directory')) result.push(target);
  }
  return result;
}

export async function smallText(path) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_TEXT_BYTES) return null;
    return (await readFile(path, 'utf8')).replace(/^\uFEFF/, '');
  } catch { return null; }
}

export function parseConfig(text, syntax) {
  if (syntax === 'toml') return toml(text);
  if (syntax === 'yaml') {
    const parsed = parseDocument(text, { strict: false });
    if (parsed.errors.length) throw new Error('无法解析 YAML 配置');
    return parsed.toJS({ maxAliasCount: 30 });
  }
  const errors = [];
  const value = json(text, errors, { allowTrailingComma: true, allowEmptyContent: true });
  if (errors.length) throw new Error('无法解析 JSON 配置');
  return value ?? {};
}

export async function configFile(path, syntax) {
  const text = await smallText(path);
  if (text === null) return null;
  try { return parseConfig(text, syntax); } catch { return undefined; }
}

export function locations(options = {}, env = process.env) {
  const home = resolve(options.home || homedir());
  const roaming = options.roaming || env.APPDATA || join(home, '.config');
  const local = options.local || env.LOCALAPPDATA || join(home, '.local');
  const existing = options.home ? {} : env;
  const codex = existing.CODEX_HOME || join(home, '.codex');
  const claude = existing.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const hermes = existing.HERMES_HOME || (process.platform === 'win32' || options.local ? join(local, 'hermes') : join(home, '.hermes'));
  const dsh = existing.DSH_HOME || join(home, '.dsh');
  const devin = process.platform === 'win32' || options.roaming ? join(roaming, 'devin') : join(home, '.config', 'devin');
  const sharedSkills = join(home, '.agents', 'skills');
  const list = [
    { id: 'codex', name: 'Codex', exe: 'codex', root: codex, skills: sharedSkills, connection: { path: join(codex, 'config.toml'), format: 'toml', key: 'mcp_servers' } },
    { id: 'claude', name: 'Claude Code', exe: 'claude', root: claude, skills: join(claude, 'skills'), connection: {
      path: existing.CLAUDE_CONFIG_DIR ? join(claude, '.claude.json') : join(home, '.claude.json'), format: 'json', key: 'mcpServers',
    } },
    { id: 'hermes', name: 'Hermes Agent', exe: 'hermes', root: hermes, skills: join(hermes, 'skills'), connection: { path: join(hermes, 'config.yaml'), format: 'yaml', key: 'mcp_servers' } },
    { id: 'deepseek', name: 'DeepSeek Harness', exe: 'dsh', root: dsh, skills: join(dsh, 'skills'), connection: {
      path: join(dsh, 'profiles', 'desktop', 'cordis.patch.yml'), format: 'cordis', label: 'Desktop 配置',
    } },
    { id: 'devin', name: 'Devin', exe: 'devin', root: devin, skills: join(home, '.config', 'devin', 'skills'), connection: { path: join(devin, 'mcp_config.json'), format: 'json', key: 'mcpServers' } },
    { id: 'obsidian', name: 'Obsidian', root: resolve(options.obsidian || existing.AGENTTB_OBSIDIAN_VAULT || join(home, 'Documents', 'Obsidian')), skills: '' },
  ];
  return { home, sharedSkills, roaming, specs: new Map(list.map((item) => [item.id, item])) };
}

function makeRow(spec, options) {
  const version = enc(options.version);
  const name = enc(options.name) || basename(options.path || '未知条目');
  const scope = options.scope || pool.user;
  const nativeId = options.nativeId || options.path || name;
  const id = digest([spec.id, options.type, scope, nativeId, version].join('\0')).slice(0, 24);
  return {
    id, host: spec.id, hostName: spec.name, name, version, scope,
    type: options.type, path: options.path || options.location || '',
    entry: options.entry || '', system: Boolean(options.system), installed: spec.id !== 'obsidian',
    enabled: options.enabled ?? null, subtype: options.subtype || '', trigger: enc(options.trigger),
    description: enc(options.description), components: options.components || [],
    payload: options.payload || (options.path ? { path: options.path } : null),
  };
}

async function scanSkills(spec, root, list, settings = {}) {
  for (const directory of await directories(root)) {
    const file = join(directory, 'SKILL.md');
    if (!await readable(file)) continue;
    list.push(makeRow(spec, {
      ...settings, type: 'skill', name: basename(directory), path: directory, entry: 'SKILL.md',
    }));
  }
}

async function scanFiles(spec, directory, types, list, scope, enabled = null) {
  const existing = await children(directory);
  for (const item of existing) {
    if (!item.isFile() || !types.exts.includes(extname(item.name).toLowerCase())) continue;
    list.push(makeRow(spec, { type: types.type, name: basename(item.name, extname(item.name)),
      path: join(directory, item.name), scope, enabled }));
  }
}

async function namedFile(spec, path, type, list, scope = pool.user, subtype = '') {
  if (await readable(path)) list.push(makeRow(spec, { type, path, name: basename(path), scope, subtype }));
}

export function safeMcpDefinition(name, settings) {
  if (!settings || typeof settings !== 'object') return null;
  const command = Array.isArray(settings.command) ? settings.command[0] : settings.command;
  const executable = typeof command === 'string' ? basename(command) : '';
  const args = Array.isArray(settings.args) ? settings.args : [];
  const url = settings.url ?? settings.serverUrl ?? settings.httpUrl;
  let endpoint = '';
  try { const parsed = new URL(url); endpoint = ['https:', 'http:'].includes(parsed.protocol) ? parsed.origin : ''; } catch {}
  return {
    name, transport: endpoint ? 'http' : command ? 'stdio' : enc(settings.transport || 'unknown'),
    endpoint, command: /^[a-zA-Z0-9_.+-]{1,120}$/.test(executable) ? executable : '', parameterCount: args.length,
    environmentNames: Object.keys(settings.env || {}).filter((key) => /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(key)),
    requiresHeaders: Object.keys(settings.headers || {}).length > 0,
  };
}

function mcpRow(spec, location, name, settings, scope) {
  const tools = safeMcpDefinition(name, settings);
  if (!tools) return null;
  return makeRow(spec, {
    type: 'mcp', name, scope, nativeId: location + ':' + name, location,
    enabled: settings.disabled === true || settings.enabled === false ? false : true,
    description: '从软件配置登记的 MCP 连接', payload: { text: JSON.stringify(tools, null, 2), file: 'mcp.json', distinct: true },
  });
}

function scanMcp(spec, cfg, location, list, scope = pool.user) {
  for (const [name, settings] of Object.entries(cfg?.mcp_servers ?? cfg?.mcpServers ?? {})) {
    const row = mcpRow(spec, location, name, settings, scope);
    if (row) list.push(row);
  }
}

const pluginManifests = ['.codex-plugin/plugin.json', '.devin-plugin/plugin.json', '.claude-plugin/plugin.json',
  '.agent-plugin/plugin.json', 'plugin.json', 'package.json'];

async function pluginInfo(path) {
  for (const file of pluginManifests) {
    const data = await configFile(join(path, file), 'json');
    if (data && typeof data.name === 'string') return { data, file };
  }
  return null;
}

async function pluginComponents(path) {
  if (!path) return [];
  const result = [];
  for (const part of ['skills', 'rules', 'hooks', 'agents']) {
    for (const item of await children(join(path, part))) {
      if (!item.isDirectory() && !item.isFile()) continue;
      result.push({ type: { skills: 'skill', rules: 'rule', hooks: 'hook', agents: 'agent' }[part], name: enc(item.name) });
    }
  }
  for (const file of ['.mcp.json', 'mcp.json']) {
    const cfg = await configFile(join(path, file), 'json');
    for (const key of Object.keys(cfg?.mcpServers ?? {})) result.push({ type: 'mcp', name: enc(key) });
  }
  return result.slice(0, 120);
}

async function pluginRow(spec, options) {
  const info = options.path ? await pluginInfo(options.path) : null;
  const name = info?.data.name || options.name;
  const version = info?.data.version || options.version;
  const description = info?.data.description || options.description;
  const components = await pluginComponents(options.path);
  return makeRow(spec, {
    ...options, type: 'plugin', name, version, description, components, entry: info?.file || '',
    payload: options.path && info ? { path: options.path } :
      { text: JSON.stringify({ name, version, description, components }, null, 2), file: 'plugin.json', distinct: true },
  });
}

async function scanHooks(spec, file, list, scope = pool.user) {
  const cfg = await configFile(file, 'json');
  if (!cfg?.hooks || typeof cfg.hooks !== 'object' || Array.isArray(cfg.hooks)) return;
  const events = Object.keys(cfg.hooks);
  if (!events.length) return;
  const hooks = Object.fromEntries(events.map((event) => [event,
    Array.isArray(cfg.hooks[event]) ? cfg.hooks[event].flatMap((rule) =>
      Array.isArray(rule?.hooks) ? rule.hooks.map((hook) => ({ type: enc(hook?.type || 'command') })) : []) : []]));
  list.push(makeRow(spec, { type: 'hook', path: file, name: basename(file), scope,
    trigger: events.join('、'), payload: { text: JSON.stringify({ hooks }, null, 2), file: 'hooks.json', distinct: true } }));
}

async function scanCodex(spec, context, cfg, list) {
  await scanSkills(spec, spec.skills, list);
  await scanSkills(spec, join(spec.root, 'skills'), list);
  await scanSkills(spec, join(spec.root, 'skills', '.system'), list, { scope: pool.system, system: true });
  await namedFile(spec, join(spec.root, 'AGENTS.md'), 'rule', list);
  await namedFile(spec, join(spec.root, 'AGENTS.override.md'), 'rule', list);
  await scanHooks(spec, join(spec.root, 'hooks.json'), list);
  await scanFiles(spec, join(spec.root, 'rules'), { type: 'rule', exts: ['.md', '.rules'] }, list, pool.user);
  await scanFiles(spec, join(spec.root, 'agents'), { type: 'agent', exts: ['.md', '.toml'] }, list, pool.user);
  if (typeof cfg?.model_instructions_file === 'string') {
    const path = resolve(spec.root, cfg.model_instructions_file);
    if (inside(context.home, path)) await namedFile(spec, path, 'prompt', list);
  }
  if (typeof cfg?.developer_instructions === 'string') list.push(makeRow(spec, {
    type: 'prompt', name: 'Codex 自定义指令', location: spec.connection.path, nativeId: 'developer_instructions',
    payload: { text: cfg.developer_instructions, file: 'instructions.md' },
  }));
  for (const [key, state] of Object.entries(cfg?.plugins ?? {})) {
    const [name, market] = key.split('@');
    if (!name || !market || !profileName.test(name) || !profileName.test(market)) continue;
    const root = join(spec.root, 'plugins', 'cache', market, name);
    const paths = (await directories(root)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const path = paths[0] || '';
    list.push(await pluginRow(spec, { nativeId: key, name, version: path ? basename(path) : '', path,
      location: spec.connection.path, enabled: state?.enabled ?? null }));
    if (path) await scanSkills(spec, join(path, 'skills'), list, {
      version: basename(path), scope: '插件 · ' + name, enabled: state?.enabled ?? null,
    });
  }
  for (const plugin of await directories(join(spec.root, 'plugins', 'cache', 'openai-bundled'))) {
    const versions = (await directories(plugin)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    list.push(await pluginRow(spec, { name: basename(plugin), path: versions[0] || '', scope: pool.system, system: true }));
    if (versions[0]) await scanSkills(spec, join(versions[0], 'skills'), list, { scope: pool.system, system: true });
  }
}

export function cordisEntries(config) {
  return Array.isArray(config) ? config.filter(row => row && typeof row === 'object').flatMap(row => Array.isArray(row.insert) ? row.insert : [row]) : [];
}

async function scanDeepSeek(spec, context, list, notices) {
  await scanSkills(spec, context.sharedSkills, list);
  await namedFile(spec, join(spec.root, 'AGENTS.md'), 'rule', list);
  const scopes = [spec.root, ...(await directories(join(spec.root, 'profiles'))).filter((path) => profileName.test(basename(path)) && basename(path) !== 'node_modules')];
  for (const profile of scopes) {
    const scope = profile === spec.root ? pool.user : '配置 · ' + basename(profile);
    const file = join(profile, 'cordis.patch.yml');
    const config = await configFile(file, 'yaml');
    if (config === undefined) notices.push('无法解析 ' + file);
    const entries = cordisEntries(config);
    for (const row of entries) if (row.name === '@deepseek-ai/dsh-mcp-client') {
      const data = mcpRow(spec, file, row.config?.serverName || row.id || 'MCP', row.config, scope);
      if (data) list.push(data);
    }
    await scanSkills(spec, join(profile, 'skills'), list, { scope });
    await scanFiles(spec, join(profile, 'skills'), { type: 'skill', exts: ['.md'] }, list, scope);
    if (profile !== spec.root) await namedFile(spec, join(profile, 'AGENTS.md'), 'rule', list, scope);
    const pkg = await configFile(join(profile, 'package.json'), 'json');
    for (const [name, version] of Object.entries(pkg?.dependencies ?? {})) {
      if (!npmName.test(name)) continue;
      const full = await realpath(join(profile, 'node_modules', name)).catch(() => '');
      const path = full && inside(spec.root, full) ? full : '';
      const enabled = entries.find((entry) => entry.name === name)?.config?.enabled ?? null;
      list.push(await pluginRow(spec, { name, version, path, location: join(profile, 'package.json'), scope, nativeId: name, enabled }));
    }
    for (const row of entries) {
      for (const key of ['systemPrompt', 'system_prompt', 'systemPromptOverride', 'instructions']) {
        if (typeof row.config?.[key] !== 'string' || !row.config[key].trim()) continue;
        list.push(makeRow(spec, { type: 'prompt', name: (row.id || row.name || 'DeepSeek') + ' · ' + key,
          scope, nativeId: (row.id || row.name || 'DeepSeek') + ':' + key,
          location: file, payload: { text: row.config[key], file: 'instructions.md' } }));
      }
    }
  }
}

async function scanDevin(spec, context, list) {
  await scanSkills(spec, spec.skills, list);
  await scanSkills(spec, join(spec.root, 'skills'), list);
  await scanSkills(spec, context.sharedSkills, list);
  for (const dir of [spec.root, join(context.home, '.config', 'devin')]) {
    await namedFile(spec, join(dir, 'AGENTS.md'), 'rule', list);
    await scanHooks(spec, join(dir, 'settings.json'), list);
    await scanHooks(spec, join(dir, 'hooks.json'), list);
    await scanFiles(spec, join(dir, 'rules'), { type: 'rule', exts: ['.md'] }, list, pool.user);
    await scanFiles(spec, join(dir, 'agents'), { type: 'agent', exts: ['.md'] }, list, pool.user);
  }
  const plugins = join(spec.root, 'cli', 'plugins');
  const lock = await configFile(join(plugins, 'lock.json'), 'json');
  const caches = [];
  for (const top of await directories(join(plugins, 'cache'))) {
    const versions = await directories(top);
    for (const path of versions) caches.push({ path, manifest: await pluginInfo(path) });
  }
  for (const item of Array.isArray(lock?.resolved) ? lock.resolved : []) {
    const name = enc(item?.name);
    if (!name) continue;
    const candidates = caches.filter((data) => data.manifest?.data?.name === name);
    const match = candidates.find(({ path }) => basename(path) === item.version_dir) ?? candidates[0];
    const path = match?.path || '';
    list.push(await pluginRow(spec, { nativeId: name, name, path, version: item.version_dir, enabled: true, location: join(plugins, 'lock.json') }));
    if (path) await scanSkills(spec, join(path, 'skills'), list, {
      scope: '插件 · ' + name, version: item.version_dir, subtype: /^devin-playbooks/i.test(name) ? 'playbook' : '', enabled: true,
    });
  }
  for (const item of await directories(join(context.home, '.devin', 'extensions'))) {
    const info = await pluginInfo(item);
    if (info) list.push(await pluginRow(spec, { path: item, name: basename(item), scope: '编辑器扩展' }));
  }
}

async function scanObsidian(spec, list) {
  const skillRoot = join(spec.root, 'skills');
  for (const directory of await directories(skillRoot)) {
    if (await readable(join(directory, 'SKILL.md'))) {
      list.push(makeRow(spec, { type: 'skill', path: directory, entry: 'SKILL.md', name: basename(directory), scope: '笔记库' }));
      continue;
    }
    for (const item of await children(directory)) {
      if (item.isFile() && /(?:-skills|SKILL|README)\.md$/i.test(item.name)) {
        list.push(makeRow(spec, { type: 'skill', path: directory, entry: item.name, name: basename(directory), scope: '笔记库' }));
        break;
      }
    }
  }
  for (const item of await children(skillRoot)) if (item.isFile() && /(?:-skills|SKILL)\.md$/i.test(item.name)) {
    list.push(makeRow(spec, { type: 'skill', path: join(skillRoot, item.name), name: basename(item.name, '.md'), scope: '笔记库' }));
  }
  const extras = join(spec.root, 'deta');
  for (const item of await children(extras)) {
    if (!item.isFile()) continue;
    const file = join(extras, item.name);
    if (/\.(py|ps1|mjs|js|sh)$/i.test(item.name)) list.push(makeRow(spec, { type: 'script', path: file, scope: '笔记库' }));
    if (/(?:toolbox|工具箱).*索引\.md$/i.test(item.name)) list.push(makeRow(spec, { type: 'knowledge', path: file, scope: '笔记库' }));
    if (/skill.*\.zip$/i.test(item.name)) list.push(makeRow(spec, { type: 'skill', path: file, scope: '笔记库', payload: { archive: file } }));
    if (/\.flow\.json$/i.test(item.name)) list.push(makeRow(spec, { type: 'workflow', path: file, scope: '笔记库' }));
  }
}

export async function scanInstalled(spec, context, project = '') {
  const list = [];
  const notices = [];
  if (spec.id === 'obsidian') await scanObsidian(spec, list);
  else {
    const { path, format } = spec.connection;
    const cfg = format === 'cordis' ? null : await configFile(path, format);
    if (cfg === undefined) notices.push('无法解析 ' + path);
    if (cfg) scanMcp(spec, cfg, path, list);
    if (spec.id === 'codex') await scanCodex(spec, context, cfg, list);
    else if (spec.id === 'deepseek') await scanDeepSeek(spec, context, list, notices);
    else if (spec.id === 'devin') await scanDevin(spec, context, list);
    else {
      await scanSkills(spec, spec.skills, list);
      await namedFile(spec, join(spec.root, 'AGENTS.md'), 'rule', list);
      await namedFile(spec, join(spec.root, 'CLAUDE.md'), 'rule', list);
      await scanFiles(spec, join(spec.root, 'agents'), { type: 'agent', exts: ['.md'] }, list, pool.user);
      await scanFiles(spec, join(spec.root, 'rules'), { type: 'rule', exts: ['.md'] }, list, pool.user);
      if (spec.id === 'claude') {
        await scanHooks(spec, join(spec.root, 'settings.json'), list);
        const installPath = join(spec.root, 'plugins', 'installed_plugins.json');
        const installed = await configFile(installPath, 'json');
        const settings = await configFile(join(spec.root, 'settings.json'), 'json');
        for (const [key, rows] of Object.entries(installed?.plugins || {})) {
          for (const item of Array.isArray(rows) ? rows : []) {
            const path = typeof item.installPath === 'string' && inside(spec.root, item.installPath) ? item.installPath : '';
            list.push(await pluginRow(spec, { name: key, path, version: item.version, nativeId: key,
              scope: item.scope === 'project' ? '项目 · ' + basename(item.projectPath || '') : pool.user,
              location: installPath, enabled: settings?.enabledPlugins?.[key] ?? null }));
          }
        }
      }
      if (spec.id === 'hermes') {
        for (const section of await directories(spec.skills)) {
          if (!await readable(join(section, 'SKILL.md'))) await scanSkills(spec, section, list);
        }
        for (const part of ['plugins', 'desktop-plugins']) {
          for (const path of await directories(join(spec.root, part))) {
            const manifest = await pluginInfo(path);
            if (manifest) list.push(await pluginRow(spec, { path, scope: part === 'desktop-plugins' ? '桌面插件' : pool.user }));
          }
        }
      }
    }
    if (project && isAbsolute(project) && await readable(project, 'directory')) {
      const scope = pool.project + ' · ' + basename(project);
      await scanSkills(spec, join(project, '.agents', 'skills'), list, { scope });
      await namedFile(spec, join(project, 'AGENTS.md'), 'rule', list, scope);
      await namedFile(spec, join(project, 'AGENTS.override.md'), 'rule', list, scope);
      if (spec.id === 'codex') await scanHooks(spec, join(project, '.codex', 'hooks.json'), list, scope);
      if (spec.id === 'claude') {
        await namedFile(spec, join(project, 'CLAUDE.md'), 'rule', list, scope);
        await scanSkills(spec, join(project, '.claude', 'skills'), list, { scope });
        await scanHooks(spec, join(project, '.claude', 'settings.json'), list, scope);
        const local = join(project, '.mcp.json');
        const cfg = await configFile(local, 'json');
        if (cfg) scanMcp(spec, cfg, local, list, scope);
      }
      if (spec.id === 'deepseek') {
        await scanSkills(spec, join(project, '.dsh', 'skills'), list, { scope });
        await scanFiles(spec, join(project, '.dsh', 'skills'), { type: 'skill', exts: ['.md'] }, list, scope);
      }
      if (spec.id === 'devin') {
        await scanSkills(spec, join(project, '.devin', 'skills'), list, { scope });
        for (const config of ['mcp_config.json', 'mcp_config.local.json']) {
          const local = join(project, '.devin', config);
          const cfg = await configFile(local, 'json');
          if (cfg) scanMcp(spec, cfg, local, list, scope);
        }
        await scanHooks(spec, join(project, '.devin', 'hooks.json'), list, scope);
        await scanFiles(spec, join(project, '.devin', 'rules'), { type: 'rule', exts: ['.md'] }, list, scope);
        await scanFiles(spec, join(project, '.devin', 'agents'), { type: 'agent', exts: ['.md'] }, list, scope);
      }
    }
  }
  return {
    rows: [...new Map(list.map((row) => [row.id, row])).values()]
      .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, 'zh-CN')),
    notices,
  };
}

export async function memoryRow(spec, path, scope) {
  if (spec.id !== 'obsidian' || !isAbsolute(path)) return null;
  const real = await realpath(path).catch(() => '');
  const vault = await realpath(spec.root).catch(() => '');
  if (!real || !vault || !inside(vault, real) || !/\.md$/i.test(real) || !await readable(real)) return null;
  return makeRow(spec, { type: 'knowledge', name: basename(real, extname(real)), path: real,
    scope: enc(scope) || '个人资料', subtype: 'memory' });
}
