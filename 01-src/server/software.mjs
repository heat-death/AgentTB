import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, rename, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { visibleTo } from './catalog.mjs';
import { isManagedSkillEntrance, NativeSkillShares } from './codex-shares.mjs';
import { cleanError, insist, textValue } from './errors.mjs';
import { directoryFiles, existingChild, fileDigest, inside, lexicalChild, MAX_DOWNLOAD_BYTES,
  MAX_PACKAGE_BYTES, MAX_TEXT_BYTES, NATIVE_SNAPSHOT_LIMITS, relativePath, unpackZip, writeSnapshot } from './files.mjs';
import { addConnection, bridgeLaunch, clientIdFor, readConnection } from './native-connections.mjs';
import { locations, memoryRow, parseConfig, readable, safeMcpDefinition, scanInstalled, smallText } from './native-sources.mjs';
import { callStdioMcp } from './protocol.mjs';
import { findCommand } from './runtime.mjs';
import { newId, now } from './store.mjs';
import { reportProgress } from './progress.mjs';

function privateFile(path) {
  return path.split('/').some((part) => /^(?:\.env(?:\..+)?|\.npmrc|\.pypirc|\.netrc|\.ssh|auth(?:[-_.](?!ors)\w+)?\.json|(?:credentials?|secrets?|tokens?|oauth)(?:[-_.]\w+)*\.(?:json|ya?ml|toml|txt|env)|sessions?|logs?|\.cache|\.git|node_modules)$/i.test(part) ||
    /\.(?:pem|key|pfx|p12|sqlite|db)$/i.test(part));
}

function mcpFile(path) {
  return /^(?:\.?mcp(?:_config)?)\.json$/i.test(basename(path));
}

function safeMcpFile(bytes) {
  let settings;
  try { settings = parseConfig(bytes.toString('utf8').replace(/^\uFEFF/, ''), 'json'); } catch { settings = {}; }
  const entries = settings.mcpServers ?? settings.mcp_servers;
  return Buffer.from(JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(entries || {})
    .map(([name, config]) => [name, safeMcpDefinition(name, config)]).filter(([, value]) => value)) }, null, 2));
}

async function fingerprint(row, files) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([row.type, row.subtype, row.payload?.distinct || row.subtype === 'memory' ? row.id : '']));
  for (const [path, content] of files.slice().sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (Buffer.isBuffer(content)) {
      hash.update(JSON.stringify([path, content.byteLength]));
      hash.update(content);
    } else {
      hash.update(JSON.stringify([path, content.size]));
      for await (const chunk of createReadStream(content.path)) hash.update(chunk);
    }
  }
  return hash.digest('hex');
}

async function writeNativeSnapshot(root, files) {
  for (const [path, content] of files) {
    if (Buffer.isBuffer(content)) {
      await writeSnapshot(root, [[path, content]]);
    } else {
      const unchanged = async () => {
        const info = await stat(content.path);
        return info.size === content.size && info.mtimeMs === content.mtimeMs;
      };
      insist(await unchanged(), '导入期间源文件发生变化，请重试', 409);
      const target = lexicalChild(root, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(content.path, target, constants.COPYFILE_EXCL);
      insist(await unchanged(), '导入期间源文件发生变化，请重试', 409);
    }
  }
}

function provenance(row, mode) {
  const { host, hostName, path, scope, version, system, installed, enabled, trigger, components } = row;
  return { key: row.id, host, hostName, path, scope, version, system, installed, enabled, trigger, components, mode };
}

function toAssetFiles(row, files) {
  let entry = row.entry || files[0]?.[0] || '';
  if (row.type === 'skill') {
    const skill = files.find(([path]) => /^skill\.md$/i.test(path));
    entry = skill?.[0] || entry;
    if (entry && !/^skill\.md$/i.test(entry)) {
      files = files.map(([path, content]) => [path === entry ? 'SKILL.md' : path, content]);
      entry = 'SKILL.md';
    }
    if (entry && /^skill\.md$/i.test(entry) && entry !== 'SKILL.md') {
      files = files.map(([path, content]) => [path === entry ? 'SKILL.md' : path, content]);
      entry = 'SKILL.md';
    }
  }
  if (!files.some(([path]) => path === entry)) entry = files[0]?.[0] || '';
  return { files, entry };
}

const detected = '已发现';
const connected = '已配置';
const verified = '调用已验证';

export class NativeSoftware {
  constructor(store, catalog, harnesses, runtime, options = {}) {
    this.store = store;
    this.catalog = catalog;
    this.harnesses = harnesses;
    this.runtime = runtime;
    this.context = locations(options.native);
    this.shares = new NativeSkillShares(store, catalog, ['codex', 'claude', 'deepseek'].map(id => this.spec(id)));
    this.probe = options.native?.probe || callStdioMcp;
    this.usePath = !options.native?.home;
  }

  spec(id) {
    const spec = this.context.specs.get(id);
    insist(spec, '找不到这款软件', 404);
    return spec;
  }

  async evidence(spec) {
    const path = spec.connection?.path;
    const files = await Promise.all([readable(spec.root, 'directory'), path ? readable(path) : false]);
    const npm = this.context.roaming ? join(this.context.roaming, 'npm', spec.exe + '.cmd') : '';
    const executable = this.usePath && spec.exe ?
      await findCommand(spec.exe) || (await readable(npm) ? npm : '') : '';
    return { found: Boolean(files.some(Boolean) || executable), executable };
  }

  managed(spec, entry) {
    if (!entry || !this.runtime?.node || !this.runtime?.bridge || entry.enabled === false || entry.disabled === true) return null;
    const key = entry.env?.AGENTTB_CLIENT_KEY;
    const id = clientIdFor(spec.id);
    if (typeof key !== 'string' || !this.harnesses.actor(id, key)) return null;
    const launch = bridgeLaunch(this.runtime, this.store.root, id, key);
    return launch.command === entry.command && isDeepStrictEqual(launch.args, entry.args) ? launch : null;
  }

  async status(spec) {
    const evidence = await this.evidence(spec);
    let launch;
    let problem = '';
    if (spec.connection && evidence.found) {
      try { launch = this.managed(spec, await readConnection(spec)); } catch (error) { problem = cleanError(error).message; }
    }
    const last = launch ? this.store.get('softwareTest', spec.id)?.time || '' : '';
    return { id: spec.id, name: spec.name, ...evidence, connected: Boolean(launch), testedAt: last,
      autoShare: this.shares.hosts.get(spec.id)?.automatic(), canConnect: Boolean(spec.connection && evidence.found), canInstall: Boolean(spec.skills && launch),
      clientId: launch ? clientIdFor(spec.id) : '', configPath: spec.connection?.path || spec.root,
      status: last ? verified : launch ? connected : evidence.found ? detected : '未发现', problem };
  }

  list() {
    return Promise.all([...this.context.specs.values()].map((spec) => this.status(spec)));
  }

  async sharedAssetFor(row) {
    if (row.type !== 'skill' || !row.path) return null;
    const normalized = process.platform === 'win32' ? row.path.toLowerCase() : row.path;
    const host = this.shares.hosts.get(row.host);
    const share = host && this.store.list(host.family).find((item) => item.enabled && item.status === 'shared' &&
      (process.platform === 'win32' ? item.destination.toLowerCase() : item.destination) === normalized);
    const asset = share && await isManagedSkillEntrance(this.store, row.host, share) && this.store.get('asset', share.id);
    return asset && !asset.archived ? asset : null;
  }

  async scan(id, project = '') {
    const spec = this.spec(id);
    await this.validateProject(project);
    const { rows, notices } = await scanInstalled(spec, this.context, project);
    return { notices, rows: await Promise.all(rows.map(async ({ payload, ...row }) => {
      const reference = this.store.get('nativeImport', row.id);
      const imported = await this.sharedAssetFor(row) || reference && this.store.get('asset', reference.assetId);
      return { ...row, assetId: imported && !imported.archived ? imported.id : '',
        payloadKind: payload?.text && payload.distinct ? 'metadata' : 'files' };
    })) };
  }

  async validateProject(project) {
    insist(!project || isAbsolute(project) && await readable(project, 'directory'), '请选择已存在的项目文件夹绝对路径');
  }

  async filesFor(row, project) {
    const data = row.payload;
    insist(data, '此条目的文件未存放在本机', 404);
    if (typeof data.text === 'string') return {
      ...toAssetFiles(row, [[data.file, Buffer.from(data.text)]]), mode: data.distinct ? 'metadata' : 'files',
    };
    const spec = this.spec(row.host);
    const path = await realpath(data.archive || data.path);
    const roots = [spec.root, this.context.sharedSkills];
    if (spec.id === 'devin') roots.push(join(this.context.home, '.devin'), join(this.context.home, '.config', 'devin'));
    const vault = this.context.specs.get('obsidian')?.root;
    if (vault) roots.push(vault);
    if (project && isAbsolute(project)) roots.push(project);
    const trusted = (await Promise.all(roots.map((root) => realpath(root).catch(() => ''))))
      .filter(Boolean).some((root) => inside(root, path));
    insist(trusted, '条目指向扫描范围外的链接，只能在原软件中查看', 403, 'native_outside_root');
    const info = await stat(path);
    let files;
    let large = false;
    if (data.archive) {
      insist(info.isFile() && info.size <= MAX_DOWNLOAD_BYTES, 'ZIP 已超过 96 MB', 413);
      const bytes = await readFile(path);
      const entries = unpackZip(bytes, { select: (key) => privateFile(key) ? '' : key });
      const skill = entries.find(([key]) => /(?:^|\/)SKILL\.md$/i.test(key));
      insist(skill, 'ZIP 中没有 SKILL.md');
      const prefix = skill[0].slice(0, -'SKILL.md'.length);
      files = entries.filter(([key]) => key.startsWith(prefix)).map(([key, content]) => [key.slice(prefix.length), Buffer.from(content)]);
    } else if (info.isDirectory()) {
      const entries = await directoryFiles(path, { ...NATIVE_SNAPSHOT_LIMITS, include: (key) => !privateFile(key) });
      large = entries.length > 1500 || entries.reduce((bytes, entry) => bytes + entry.size, 0) > 32 * 1024 * 1024;
      if (large) {
        files = [];
        for (const { path: key } of entries) {
          const source = await existingChild(path, key);
          const info = await stat(source);
          if (mcpFile(key)) {
            files.push([key, info.size <= MAX_TEXT_BYTES ? await readFile(source) : Buffer.from('{}')]);
          } else files.push([key, { path: source, size: info.size, mtimeMs: info.mtimeMs }]);
        }
      } else {
        files = await Promise.all(entries.map(async ({ path: key }) => [key, await readFile(await existingChild(path, key))]));
      }
    } else {
      const key = relativePath(basename(path));
      insist(info.isFile() && info.size <= MAX_PACKAGE_BYTES && !privateFile(key), '此文件不支持随工具导入', 413);
      files = [[key, await readFile(path)]];
    }
    files = files.map(([key, content]) => [key, mcpFile(key) ? safeMcpFile(content) : content]);
    insist(files.length, '没有可导入的本地文件', 404);
    return { ...toAssetFiles(row, files), mode: 'files', large };
  }

  async importOne(row, project, actor, index) {
    const { files, entry, mode, large } = await this.filesFor(row, project);
    const checksum = await fingerprint(row, files);
    let asset = index.get(checksum);
    const origin = provenance(row, mode);
    let reused;
    if (asset) {
      reused = true;
      const origins = [...(asset.origins || []).filter((value) => value.key !== origin.key), origin];
      if (!isDeepStrictEqual(asset.origins, origins)) {
        asset = { ...asset, origins };
        this.store.put('asset', asset.id, asset);
        index.set(checksum, asset);
      }
    } else {
      const source = { kind: row.host === 'obsidian' ? 'local' : 'harness', path: row.path };
      const pkg = this.catalog.createPackage(row.name, source, 'copy', { type: row.type, description: row.description });
      pkg.version = row.version;
      let snapshot;
      if (large) {
        pkg.largeNative = true;
        snapshot = newId('obj');
        await writeNativeSnapshot(this.catalog.objectPath(snapshot), files);
      }
      const personal = ['prompt', 'rule', 'agent', 'hook'].includes(row.type) || row.subtype === 'memory';
      const result = await this.catalog.savePackage(pkg, snapshot ? [] : files, [{
        name: row.name, type: row.type, description: row.description || '来自 ' + row.hostName + ' 的本机条目',
        file: entry, nativeFingerprint: checksum, origins: [origin], subtype: row.subtype || '',
        readonly: row.subtype === 'memory' || mode === 'metadata', private: personal,
      }], actor, { checksum, snapshot });
      asset = this.store.get('asset', result.assets[0].id);
      index.set(checksum, asset);
    }
    this.store.put('nativeImport', row.id, { assetId: asset.id, host: row.host, scope: row.scope });
    return { id: row.id, assetId: asset.id, name: row.name, origin: row.hostName, scope: row.scope, type: row.type,
      status: reused ? 'reused' : 'imported', mode };
  }

  importEntries(id, body, actor) {
    const spec = this.spec(id);
    return this.catalog.exclusive('native_import', async () => {
      const project = textValue(body.project, 1100);
      await this.validateProject(project);
      reportProgress({ stage: '读取已安装清单', subject: spec.name });
      const inventory = await scanInstalled(spec, this.context, project);
      const chosen = Array.isArray(body.ids) ? new Set(body.ids.filter((value) => typeof value === 'string')) : null;
      const rows = chosen ? inventory.rows.filter((row) => chosen.has(row.id)) : inventory.rows;
      insist(!chosen || rows.length === chosen.size, '清单有变化，请先刷新', 409);
      const index = this.fingerprintIndex();
      const results = [];
      for (const row of rows) {
        reportProgress({ stage: '导入工具', subject: row.name, overall: { done: results.length, total: rows.length, unit: 'items' } });
        try {
          const shared = await this.sharedAssetFor(row);
          if (shared) results.push({ id: row.id, assetId: shared.id, name: row.name, origin: row.hostName,
            scope: row.scope, type: row.type, status: 'reused', mode: 'shared' });
          else results.push(await this.importOne(row, project, actor, index));
        } catch (error) {
          results.push({ id: row.id, name: row.name, origin: row.hostName, scope: row.scope, type: row.type,
            status: 'failed', reason: cleanError(error).message });
        }
      }
      reportProgress({ overall: { done: results.length, total: rows.length, unit: 'items' } });
      return { results, notices: inventory.notices };
    });
  }

  fingerprintIndex() {
    return new Map(this.store.list('asset').filter((asset) => asset.nativeFingerprint && !asset.archived)
      .map((asset) => [asset.nativeFingerprint, asset]));
  }

  async remember(body, actor) {
    const row = await memoryRow(this.spec('obsidian'), textValue(body.path, 1100), textValue(body.scope, 100));
    insist(row, '请选择此 Obsidian 库中的 Markdown 文件', 404);
    return this.catalog.exclusive('native_import', () => this.importOne(row, '', actor, this.fingerprintIndex()));
  }

  connect(id, actor, { autoShare = false } = {}) {
    const spec = this.spec(id);
    return this.catalog.exclusive('connect_' + id, async () => {
      insist(spec.connection && (await this.evidence(spec)).found, '本机尚未发现该软件', 409);
      insist(this.runtime?.node && this.runtime?.bridge, '无法定位本机 AgentTB 接入程序', 409);
      const entry = await readConnection(spec);
      if (this.managed(spec, entry)) {
        if (autoShare) await this.shares.hosts.get(id)?.setAutomatic(true);
        return this.status(spec);
      }
      insist(entry === undefined, '软件中已有同名 agenttb 接入，请在原软件内确认', 409, 'native_conflict');
      const clientId = clientIdFor(id);
      this.harnesses.save({ name: spec.name, kind: id, enabled: true }, actor, clientId);
      const key = this.harnesses.issueKey(clientId).key;
      await addConnection(spec, bridgeLaunch(this.runtime, this.store.root, clientId, key));
      this.store.put('softwareTest', id, { time: '' });
      const sharing = this.shares.hosts.get(id);
      if (sharing && autoShare) await sharing.setAutomatic(true);
      return this.status(spec);
    });
  }

  test(id, actor) {
    const spec = this.spec(id);
    return this.catalog.exclusive('connect_' + id, async () => {
      insist(spec.connection, '该来源无需接入', 409);
      const launch = this.managed(spec, await readConnection(spec));
      insist(launch, '请先为当前工具库接入软件', 409);
      const reply = await this.probe(launch.command, launch.args, { env: { ...process.env, ...launch.env } },
        'agenttb_search_assets', { q: '离线分镜', type: 'workflow' }, 12_000);
      insist(!reply?.isError && Array.isArray(reply?.structuredContent?.result), '接入配置已写入，MCP 尚未成功调用', 502, 'native_probe_failed');
      this.store.put('softwareTest', id, { time: now() });
      this.store.log('call', { action: 'mcp_test', subject: spec.name, actor: actor.name, status: 'success' });
      return this.status(spec);
    });
  }

  async download(assetId, actor) {
    const asset = this.catalog.asset(assetId, actor);
    insist(!asset.archived, '工具关联在回收区。请先恢复关联。', 409, 'asset_archived');
    reportProgress({ stage: '定位下载来源', subject: asset.name });
    const pkg = this.catalog.packageFor(asset);
    if (!pkg.snapshot && pkg.source.kind === 'github') await this.catalog.applyPackage(pkg.id, actor, { restore: true });
    const fresh = this.catalog.asset(assetId, actor);
    const view = this.catalog.assetView(fresh, undefined, actor);
    insist(view.available, '此工具的文件暂不可用', 404);
    return { asset: view, files: await this.catalog.files(fresh, { actor }) };
  }

  install(id, assetId, actor) {
    const spec = this.spec(id);
    return this.catalog.exclusive('install_' + id, async () => {
      reportProgress({ stage: '核对软件接入和安装位置', subject: spec.name });
      insist(spec.skills && spec.connection && this.managed(spec, await readConnection(spec)),
        '请先接入该软件，再安装原生 Skill', 409);
      const client = { role: 'agent', id: clientIdFor(id), name: spec.name };
      insist(actor.role === 'owner' || actor.id === client.id, '客户端可安装自己的授权 Skill', 403);
      const asset = this.catalog.asset(assetId, actor);
      insist(this.catalog.usage.effective(asset, this.catalog.usage.index()).mode !== 'dependent', '依附项请经 AgentTB 的提供方入口使用', 409, 'provider_required');
      insist(visibleTo(asset, client) && asset.type === 'skill', '请选择已授权给此软件的 Skill', 403);
      const reference = await this.catalog.referenceFile(asset, asset.file);
      const text = await smallText(reference.path);
      const front = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text || '');
      let metadata;
      try { if (front) metadata = parseConfig(front[1], 'yaml'); } catch {}
      const name = typeof metadata?.name === 'string' ? metadata.name.trim() : '';
      insist(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64 &&
        typeof metadata.description === 'string' && metadata.description.trim(),
        '原生安装需要 Skill 的标准 name 和 description。可以先在文件详情中补齐。', 409);
      const files = await this.catalog.files(asset, { includeCover: false, actor: client });
      const items = files.map(({ path }) => ({ path,
        key: path === asset.file ? 'SKILL.md' : asset.scope ? path.slice(asset.scope.length + 1) : path }));
      const names = new Set(items.map(({ key }) => key.toLowerCase()));
      insist(names.size === items.length && names.has('skill.md'), '文件结构不能转换为原生 Skill', 409);
      const share = this.shares.hosts.get(id);
      const primary = share ? share.root('', id === 'codex') : spec.skills;
      await mkdir(primary, { recursive: true });
      const root = await realpath(primary);
      insist(isDeepStrictEqual(root.toLowerCase(), primary.toLowerCase()), '软件 Skill 目录含外部链接', 409);
      const probe = (path) => lstat(path).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));
      let target = lexicalChild(root, name);
      let current = await probe(target);
      if (!current && spec.id === 'codex') {
        const legacy = lexicalChild(spec.skills, name);
        const previous = await probe(legacy);
        if (previous) { target = legacy; current = previous; }
      }
      if (current?.isDirectory() && !current.isSymbolicLink()) {
        const existing = await directoryFiles(target, NATIVE_SNAPSHOT_LIMITS);
        const identical = existing.length === items.length && (await Promise.all(items.map(async ({ path, key }) => {
          const local = await existingChild(target, key).catch(() => '');
          return local && await fileDigest(local) === await fileDigest((await this.catalog.referenceFile(asset, path)).path);
        }))).every(Boolean);
        if (identical) return { status: 'existing', destination: target, name };
      }
      if (share && (!current || current.isSymbolicLink())) {
        const before = await share.status(assetId);
        const row = await share.publish(assetId, {}, actor);
        insist(row.status === 'shared', row.error || '同名文件夹或共享位置发生变化', 409, 'native_conflict');
        if (before.status !== 'shared') this.store.log('call', { action: 'native_install', subject: asset.name,
          assetId, actor: actor.name, clientId: client.id, status: 'success' });
        return { status: before.status === 'shared' ? 'existing' : 'installed', shared: true, destination: row.destination, name };
      }
      insist(!current, '软件中已有同名文件夹，已保留本机文件', 409, 'native_conflict');
      const staged = join(root, '.' + newId('agenttb_install'));
      await mkdir(staged);
      for (const { path, key } of items) {
        const destination = lexicalChild(staged, key);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile((await this.catalog.referenceFile(asset, path)).path, destination, constants.COPYFILE_EXCL);
      }
      await rename(staged, target);
      this.store.log('call', { action: 'native_install', subject: asset.name, assetId, actor: actor.name,
        clientId: client.id, status: 'success' });
      return { status: 'installed', destination: target, name };
    });
  }
}
