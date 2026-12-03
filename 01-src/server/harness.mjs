import { createHash, randomBytes } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, resolve } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { parse as parseJson } from 'jsonc-parser';
import { AppError, insist, label, record, safeId, textValue } from './errors.mjs';
import { directoryFiles, digest, existingChild, fileDigest, inside, lexicalChild, safeFilename } from './files.mjs';
import { assignNew } from './custom-shelves.mjs';
import { canRun } from './catalog.mjs';
import { findCommand } from './runtime.mjs';
import { newId, now } from './store.mjs';
import { reportProgress } from './progress.mjs';

const HOMEPATH = homedir();
const home = (...parts) => join(HOMEPATH, ...parts);
const codex = process.env.CODEX_HOME || home('.codex');
const claude = process.env.CLAUDE_CONFIG_DIR || home('.claude');
const hermes = process.env.HERMES_HOME || join(process.env.LOCALAPPDATA || home('.config'), 'hermes');
const catalogSpecs = [
  { id: 'codex', name: 'Codex', exe: 'codex', dirs: [join(codex, 'skills'), home('.agents', 'skills')],
    files: [join(codex, 'config.toml')] },
  { id: 'claude', name: 'Claude Code', exe: 'claude', dirs: [join(claude, 'skills')],
    files: [home('.claude.json')] },
  { id: 'claude-desktop', name: 'Claude Desktop', exe: 'claude-desktop', dirs: [],
    files: [join(process.env.APPDATA || home('.config'), 'Claude', 'claude_desktop_config.json')] },
  { id: 'hermes', name: 'Hermes Agent', exe: 'hermes', dirs: [join(hermes, 'skills'), home('.hermes', 'skills')], files: [] },
  { id: 'cursor', name: 'Cursor', exe: 'cursor', dirs: [home('.cursor', 'skills')], files: [home('.cursor', 'mcp.json')] },
  { id: 'opencode', name: 'OpenCode', exe: 'opencode', dirs: [home('.config', 'opencode', 'skills')],
    files: [home('.config', 'opencode', 'opencode.json'), home('.config', 'opencode', 'opencode.jsonc')] },
  { id: 'gemini', name: 'Gemini CLI', exe: 'gemini', dirs: [home('.gemini', 'skills')], files: [home('.gemini', 'settings.json')] },
  { id: 'copilot', name: 'GitHub Copilot', exe: 'copilot', dirs: [home('.copilot', 'skills')], files: [home('.copilot', 'mcp-config.json')] },
  { id: 'openclaw', name: 'OpenClaw', exe: 'openclaw', dirs: [home('.openclaw', 'skills'), home('.openclaw', 'workspace', 'skills')], files: [] },
  { id: 'windsurf', name: 'Windsurf', exe: 'windsurf', dirs: [home('.codeium', 'windsurf', 'skills')],
    files: [home('.codeium', 'windsurf', 'mcp_config.json')] },
];

async function kind(path) {
  try {
    const details = await stat(path);
    return details.isFile() ? 'file' : details.isDirectory() ? 'folder' : '';
  } catch {
    return '';
  }
}

function withSafeUrl(value) {
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

async function readMcp(config) {
  const content = await stat(config);
  if (content.size > 2 * 1024 * 1024) return [];
  const raw = await readFile(config, 'utf8');
  const parsed = config.endsWith('.toml') ? parseToml(raw) : parseJson(raw, [], { allowTrailingComma: true });
  if (!record(parsed)) return [];
  return Object.entries(parsed.mcpServers ?? parsed.mcp_servers ?? parsed.mcp ?? {})
    .filter(([, value]) => record(value)).map(([name, value]) => {
      const engine = typeof value.command === 'string' ? value.command : Array.isArray(value.command) ? value.command[0] : '';
      const url = withSafeUrl(value.url ?? value.serverUrl ?? value.httpUrl);
      return { id: digest(config + '\0' + name).slice(0, 20), type: 'mcp', name: name.slice(0, 130), transport: url ? 'http' : 'stdio',
        engine: textValue(engine, 520), url };
    });
}

function commandQuote(value) {
  return JSON.stringify(String(value).replaceAll('\\', '/'));
}

async function contentFingerprint(root) {
  const real = await realpath(root);
  const hash = createHash('sha256');
  const files = await directoryFiles(real, { strict: true });
  for (const file of files) hash.update(file.path + '\0' + await fileDigest(await existingChild(real, file.path)) + '\0');
  return hash.digest('hex');
}

export class Harnesses {
  constructor(store, catalog) {
    this.store = store;
    this.catalog = catalog;
    this.busy = new Set();
    this.lastScan = [];
  }

  list() {
    return this.store.list('harness');
  }

  save(body, actor, incomingId = '') {
    insist(actor.role === 'owner', '只有所有者可以设置 Harness', 403);
    const id = incomingId ? safeId(incomingId) : body.id ? safeId(body.id) : newId('client');
    const prior = this.store.get('harness', id);
    const value = {
      id, name: label(body.name, 'Harness 名称'), kind: textValue(body.kind, 50) || 'custom',
      mode: body.mode === 'directory' ? 'directory' : 'sandbox',
      root: body.mode === 'directory' && typeof body.root === 'string' ? resolve(body.root) : '',
      autoSync: Boolean(body.autoSync), enabled: body.enabled !== false,
      createdAt: prior?.createdAt ?? now(),
    };
    if (value.mode === 'directory') insist(isAbsolute(body.root) && body.root.trim().length > 3, '请填写已经存在的目标工作区绝对路径');
    return this.store.tx(() => {
      this.store.put('harness', id, value);
      if (!prior) assignNew(this.store,body.customShelfId,'harness',id);
      this.store.log('library', { action: 'save_harness', subject: value.name, actor: actor.name, status: 'success' });
      return value;
    });
  }

  issueKey(id) {
    const profile = this.store.require('harness', safeId(id), '找不到该 Harness');
    const key = randomBytes(26).toString('base64url');
    this.store.put('clientKey', id, { hash: digest(key), createdAt: now() });
    return { clientId: id, name: profile.name, key };
  }

  actor(id, key) {
    const profile = this.store.get('harness', id);
    const secret = this.store.get('clientKey', id);
    if (!profile?.enabled || !secret || secret.hash !== digest(key)) return null;
    return { role: 'agent', id, name: profile.name };
  }

  async detect() {
    this.lastScan = await Promise.all(catalogSpecs.map(async (spec) => {
      const [executable, discoveredDirs, discoveredFiles] = await Promise.all([
        findCommand(spec.exe), Promise.all(spec.dirs.map(async (path) => await kind(path) === 'folder' ? path : '')),
        Promise.all(spec.files.map(async (path) => await kind(path) === 'file' ? path : '')),
      ]);
      return {
        id: spec.id, name: spec.name, found: Boolean(executable || discoveredDirs.some(Boolean) || discoveredFiles.some(Boolean)),
        executable, skillDirs: discoveredDirs.filter(Boolean), configs: discoveredFiles.filter(Boolean),
      };
    }));
    return this.lastScan;
  }

  async inventory(id) {
    safeId(id);
    if (!this.lastScan.length) await this.detect();
    const checked = this.lastScan.find((entry) => entry.id === id);
    insist(checked?.found, '当前未发现该 Harness 的配置', 404);
    const entries = new Map();
    for (const directory of checked.skillDirs) {
      for (const child of await readdir(directory, { withFileTypes: true })) {
        if (child.name.startsWith('.') || !child.isDirectory()) continue;
        const folder = join(directory, child.name);
        const main = join(folder, 'SKILL.md');
        if (await kind(main) !== 'file') continue;
        const element = { id: digest(folder).slice(0, 20), type: 'skill', name: child.name, path: folder };
        entries.set(element.id, element);
      }
    }
    for (const config of checked.configs) {
      try {
        for (const entry of await readMcp(config)) entries.set(entry.id, entry);
      } catch {}
    }
    return [...entries.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  }

  async importFrom(id, inventoryId, actor) {
    const items = await this.inventory(id);
    const item = items.find((value) => value.id === inventoryId);
    insist(item, '项目已从清单中移除，请刷新', 404);
    const hosts = [{ id, name: this.lastScan.find((entry) => entry.id === id)?.name || id }];
    if (item.type === 'skill') {
      return this.catalog.importLocal({ path: item.path, type: item.type, mode: 'copy', name: item.name }, actor, 'harness', hosts);
    }
    return this.catalog.create({
      type: 'mcp', name: item.name, description: '从本机 Harness 读取的 MCP 连接条目。',
      file: 'mcp-import.json', content: JSON.stringify({ name: item.name, command: item.engine, url: item.url }, null, 2),
    }, actor, { source: { kind: 'harness', hosts } });
  }

  async target(profile, create = false) {
    const base = profile.mode === 'directory' ? profile.root : join(this.store.root, 'targets', profile.id);
    if (profile.mode === 'sandbox' && create) await mkdir(base, { recursive: true });
    if (!await kind(base)) return { base, skills: join(base, 'skills'), history: join(base, '.agenttb-history') };
    const resolved = await realpath(base);
    for (const sub of ['skills', '.agenttb-history']) {
      const expected = join(resolved, sub);
      const info = await lstat(expected).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));
      if (info) insist(info.isDirectory() && !info.isSymbolicLink() && inside(resolved, await realpath(expected)),
        '目标目录包含外部链接或文件，请换一个独立工作区', 409, 'invalid_target');
    }
    const target = { base: resolved, skills: join(resolved, 'skills'), history: join(resolved, '.agenttb-history') };
    if (create) {
      insist((await stat(resolved)).isDirectory(), '目标工作区必须是文件夹');
      await mkdir(target.skills, { recursive: true });
      await mkdir(target.history, { recursive: true });
    }
    return target;
  }

  async skillName(asset) {
    try {
      const entry = await this.catalog.referenceFile(asset, asset.file);
      if (entry.size <= 1024 * 1024) {
        const raw = await readFile(entry.path, 'utf8');
        const frontmatter = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
        const name = /^name:\s*["']?([a-z0-9][a-z0-9-]{0,63})["']?\s*$/m.exec(frontmatter?.[1] || '');
        if (name) return name[1];
      }
    } catch {}
    const proposed = (asset.scope ? posix.basename(asset.scope) : asset.name).toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
    return proposed || asset.id.replaceAll('_', '-');
  }

  async plan(id) {
    const profile = this.store.require('harness', safeId(id), '找不到该 Harness');
    const destination = await this.target(profile);
    const published = this.store.list('binding').filter((item) => item.targetId === id && item.base === destination.base);
    const known = new Map(published.map((entry) => [entry.assetId, entry]));
    const actions = [];
    const names = new Set();
    const principal = { role: 'agent', id };
    const usage = this.catalog.usage.index();
    for (const asset of usage.byId.values()) {
      if (asset.type !== 'skill' || !canRun(asset, principal) || this.catalog.usage.effective(asset, usage).mode === 'dependent') continue;
      if (!profile.enabled) break;
      const pkg = this.catalog.packageFor(asset);
      if (!pkg.snapshot && pkg.mode !== 'link') continue;
      const existing = known.get(asset.id);
      const name = existing?.name ?? await this.skillName(asset);
      const sourceVersion = pkg.mode === 'link'
        ? await this.skillFingerprint(asset).catch(() => '') : pkg.snapshot + ':' + digest(JSON.stringify(asset.overlays));
      const target = join(destination.skills, name);
      const step = { id: asset.id, title: asset.name, name, sourceVersion, action: existing ? 'update' : 'add' };
      known.delete(asset.id);
      if (!sourceVersion || names.has(name.toLowerCase())) step.action = 'conflict';
      else if (await kind(target)) {
        const info = await lstat(target);
        if (!existing || info.isSymbolicLink() || !info.isDirectory() ||
            await contentFingerprint(target).catch(() => '') !== existing.fingerprint) step.action = 'conflict';
        else if (existing.sourceVersion === sourceVersion && existing.active) step.action = 'current';
      }
      names.add(name.toLowerCase());
      actions.push(step);
    }
    for (const entry of known.values()) {
      if (!entry.active) continue;
      const target = join(destination.skills, entry.name);
      const exists = await kind(target);
      const safe = !exists || (await lstat(target)).isDirectory() && !(await lstat(target)).isSymbolicLink() &&
        await contentFingerprint(target).catch(() => '') === entry.fingerprint;
      actions.push({ id: entry.assetId, title: entry.title, name: entry.name, action: safe ? 'detach' : 'conflict' });
    }
    return { profile, destination, actions };
  }

  async skillFingerprint(asset) {
    const hash = createHash('sha256');
    for (const file of await this.catalog.files(asset, { includeCover: false })) {
      const entry = await this.catalog.referenceFile(asset, file.path);
      hash.update(file.path + '\0' + await fileDigest(entry.path) + '\0');
    }
    return hash.digest('hex');
  }

  async publish(id, actor) {
    insist(actor.role === 'owner', '只有库的所有者可以同步 Harness', 403);
    insist(!this.busy.has(id), '此工作区正在同步', 409, 'busy');
    this.busy.add(id);
    try {
      const profile = this.store.require('harness', safeId(id));
      if (profile.mode === 'directory') insist(await kind(profile.root) === 'folder', '目标工作区必须已存在');
      reportProgress({ stage: '检查待同步项目', subject: profile.name });
      await this.target(profile, true);
      const { actions, destination } = await this.plan(id);
      const results = [];
      for (const step of actions) {
        reportProgress({ stage: '同步工具', subject: step.name, overall: { done: results.length, total: actions.length, unit: 'items' } });
        if (['conflict', 'current'].includes(step.action)) {
          results.push(step);
          continue;
        }
        try {
          await this.applySkill(profile, step, destination);
          results.push(step);
        } catch (error) {
          results.push({ ...step, action: 'failed', reason: error.message?.slice(0, 250) });
        }
      }
      reportProgress({ overall: { done: results.length, total: actions.length, unit: 'items' } });
      this.store.log('library', {
        action: 'sync_harness', subject: profile.name, actor: actor.name, status: results.some((item) => item.action === 'failed') ? 'failed' : 'success',
        count: results.filter((item) => ['add', 'update', 'detach'].includes(item.action)).length,
      });
      return { destination: destination.skills, results };
    } finally {
      this.busy.delete(id);
    }
  }

  async withAssetDetach(assetId, work) {
    const active = this.store.list('binding').filter((row) => row.assetId === assetId && row.active);
    const profiles = [...new Set(active.map((row) => row.targetId))];
    insist(profiles.every((id) => !this.busy.has(id)), '关联工作区正在同步。完成后可移除。', 409, 'busy');
    for (const id of profiles) this.busy.add(id);
    try {
      const moves = [];
      const bindings = [];
      for (const row of active) {
        const profile = this.store.require('harness', safeId(row.targetId));
        const destination = await this.target(profile);
        insist(destination.base === row.base, '同步目标路径已改变。请先检查原工作区。', 409, 'target_conflict');
        const target = lexicalChild(destination.skills, row.name);
        const key = row.targetId + ':' + row.assetId;
        const exists = await lstat(target).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));
        if (exists) {
          insist(exists.isDirectory() && !exists.isSymbolicLink() && inside(destination.base, await realpath(target)) &&
            await contentFingerprint(target).catch(() => '') === row.fingerprint,
          '同步目标已有用户修改，无法自动移除。请先确认原工作区。', 409, 'target_conflict');
          await this.target(profile, true);
          moves.push({ root: destination.base, from: target, to: join(destination.history, newId('previous')),
            type: 'directory', owner: key });
        }
        bindings.push([key, row]);
      }
      return await work(moves, bindings);
    } finally {
      for (const id of profiles) this.busy.delete(id);
    }
  }

  async applySkill(profile, step, destination) {
    const target = lexicalChild(destination.skills, step.name);
    const docId = profile.id + ':' + step.id;
    const previous = this.store.get('binding', docId);
    const archive = join(destination.history, newId('previous'));
    const staged = join(destination.history, newId('publish'));
    let stagedHash = '';
    if (step.action !== 'detach') {
      const asset = this.catalog.asset(step.id);
      const files = await this.catalog.files(asset, { includeCover: false });
      for (const file of files) {
        const actual = await this.catalog.referenceFile(asset, file.path);
        const localName = file.path === asset.file ? 'SKILL.md' :
          asset.scope && file.path.startsWith(asset.scope + '/') ? file.path.slice(asset.scope.length + 1) : file.path;
        const position = lexicalChild(staged, localName);
        await mkdir(dirname(position), { recursive: true });
        await copyFile(actual.path, position);
      }
      insist(await kind(join(staged, 'SKILL.md')) === 'file', '技能没有可导出的主文件');
      stagedHash = await contentFingerprint(staged);
    }
    let held = false;
    const exists = await lstat(target).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (exists) {
      insist(previous?.base === destination.base && exists.isDirectory() && !exists.isSymbolicLink() &&
        inside(destination.base, await realpath(target)) &&
        await contentFingerprint(target) === previous.fingerprint,
      '目标已有未托管或被修改的文件，已保留', 409, 'target_conflict');
      insist(inside(destination.base, archive) && inside(destination.base, await realpath(destination.history)), '目标归档路径异常');
      await rename(target, archive);
      held = true;
    }
    try {
      if (step.action !== 'detach') {
        insist(inside(destination.base, await realpath(staged)) && inside(destination.base, target), '目标路径异常');
        await rename(staged, target);
      }
    } catch (error) {
      if (held) await rename(archive, target).catch(() => {});
      throw error;
    }
    this.store.put('binding', docId, {
      targetId: profile.id, base: destination.base, assetId: step.id, name: step.name, title: step.title,
      active: step.action !== 'detach', sourceVersion: step.sourceVersion ?? '', fingerprint: stagedHash,
    });
  }

  snippets(connection, locations, envKey = false) {
    const args = [locations.bridge, '--data', this.store.root, '--client', connection.clientId];
    const env = envKey ? { AGENTTB_CLIENT_KEY: connection.key } : undefined;
    if (!envKey) args.push('--key', connection.key);
    return {
      json: JSON.stringify({ mcpServers: { agenttb: { command: locations.node, args, env } } }, null, 2),
      toml: '[mcp_servers.agenttb]\ncommand = ' + commandQuote(locations.node) + '\nargs = [' + args.map(commandQuote).join(', ') + ']\n' +
        (envKey ? '[mcp_servers.agenttb.env]\nAGENTTB_CLIENT_KEY = ' + commandQuote(connection.key) + '\n' : ''),
      ...(envKey && { cli: { command: locations.node, args: [join(dirname(locations.bridge), 'cli.mjs'), ...args.slice(1)] } }),
    };
  }
}
