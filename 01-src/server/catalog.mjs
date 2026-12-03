import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, posix } from 'node:path';
import { spawn } from 'node:child_process';
import { TYPES, acceptsMember, assetShelves } from '../shared/catalog.mjs';
import { assetSubtypeOptions, subtypeTags } from '../shared/asset-subtypes.mjs';
import { inferPurposes } from '../shared/purpose-inference.mjs';
import { AppError, cleanError, insist, known, label, record, safeId, textValue } from './errors.mjs';
import { checkRevision, newId, now } from './store.mjs';
import {
  copyDirectoryFiles, digest, directoryFiles, displayKind, existingChild, fileDigest, lexicalChild,
  MAX_PACKAGE_BYTES, MAX_TEXT_BYTES, NATIVE_SNAPSHOT_LIMITS, previewText, relativePath, requireLocalPath, safeFilename, snapshotDigest, writeSnapshot,
} from './files.mjs';
import { GitHub, githubUpstream, parseGitHub } from './github.mjs';
import { placementPolicy, receiptOnly, placementIndex } from './installations.mjs';
import { checkComponentGraph } from './components.mjs';
import { discover, guessedType } from './discover.mjs';
import { SCRIPT_FILE, checkedScript, exampleArguments } from './authoring.mjs';
import { reportProgress } from './progress.mjs';
import { assignNew, memberships, taxonomyFor } from './custom-shelves.mjs';
import { checkCollection, scopedDefinitions } from './collection-scope.mjs';
import { ToolUsage } from './usage.mjs';

export function visibleTo(asset, actor) {
  if (asset.archived) return false;
  if (actor?.role === 'owner') return true;
  return asset.enabled && (asset.scopes === null || asset.scopes.includes(actor?.id));
}

export function canRun(asset, actor) {
  return asset.enabled && visibleTo(asset, actor);
}

export function acquisitionHosts(source, origins = []) {
  if (source.kind !== 'harness') return [];
  const rows = [...(source.hosts ?? []), ...origins
    .filter(({ host, mode }) => host !== 'feishu' && ['files', 'metadata'].includes(mode))
    .map(({ host, hostName }) => ({ id: host, name: hostName }))];
  return [...new Map(rows.filter((row) => typeof row?.id === 'string' && /^[a-z0-9_-]{1,96}$/i.test(row.id))
    .map(({ id, name }) => [id, { id, name: textValue(name, 140) || id }])).values()];
}

function acquisitionFor(pkg, origins) {
  const href = pkg.versions.find(({ id }) => id === pkg.snapshot)?.upstreamUrl;
  if (pkg.source.kind === 'github' || href) {
    return { kind: 'github', status: pkg.snapshot ? 'acquired' : 'reference', url: href || pkg.source.url };
  }
  const kind = pkg.source.kind;
  if (kind === 'web') return { kind, status: 'reference', url: pkg.source.url };
  if (!['local', 'harness', 'seed', 'custom'].includes(kind) || !pkg.snapshot && pkg.mode !== 'link') {
    return { kind: 'unknown', status: 'unknown' };
  }
  const hosts = acquisitionHosts(pkg.source, origins);
  return { kind, status: 'acquired', ...(hosts.length ? { hosts } : {}) };
}

function packageFailure(error) {
  const { code, message, details } = cleanError(error);
  const report = { code };
  for (const key of ['stage', 'cause', 'hint', 'host', 'recoveryUrl']) {
    if (typeof details?.[key] === 'string') report[key] = details[key];
  }
  for (const key of ['status', 'retryAfterSeconds', 'limitBytes', 'receivedBytes']) {
    if (Number.isFinite(details?.[key])) report[key] = details[key];
  }
  return { lastError: message, lastErrorDetails: report };
}

function tags(values, fallback) {
  return Array.isArray(values) && values.length ?
    [...new Set(values.map((value) => label(value, '用途', 36)))].slice(0, 12) : [fallback];
}

function scopes(values) {
  if (values === null) return null;
  insist(Array.isArray(values) && values.length <= 100, '授权范围无效');
  return [...new Set(values.map((value) => safeId(value, 'Harness 标识')))];
}

function objectValues(items) {
  return Object.entries(items ?? {}).filter(([key]) => !['__proto__', 'prototype', 'constructor'].includes(key));
}

const parameterTypes = new Set(['string','number','integer','boolean','object','array','null']);

function cleanToolSchema(input) {
  if (input == null) return undefined;
  insist(record(input) && input.type === 'object' && record(input.properties) &&
    Object.keys(input).every(key => ['type','properties','required','additionalProperties'].includes(key)) &&
    (input.additionalProperties === undefined || typeof input.additionalProperties === 'boolean'), '请提供包含 properties 的对象参数定义');
  const fields = Object.entries(input.properties);
  insist(fields.length <= 64, '工具参数最多 64 项');
  for (const [key, field] of fields) {
    insist(/^[A-Za-z_][\w.-]{0,63}$/.test(key) && !['__proto__','prototype','constructor'].includes(key) &&
      record(field) && Object.keys(field).every(k => ['type','description','items'].includes(k)) &&
      (field.items === undefined || field.type === 'array' && record(field.items) && Object.keys(field.items).every(k => k === 'type') &&
        (field.items.type === undefined || parameterTypes.has(field.items.type))) &&
      (field.type === undefined || parameterTypes.has(field.type)) &&
      (field.description === undefined || typeof field.description === 'string' && field.description.length <= 600),
    '请检查工具参数的 type、description 或数组 items：' + key);
  }
  const required = input.required ?? [];
  insist(Array.isArray(required) && required.every(key => typeof key === 'string' && Object.hasOwn(input.properties, key)), '必填参数必须在 properties 中声明');
  return { type: 'object', properties: Object.fromEntries(fields), required: [...new Set(required)], additionalProperties: input.additionalProperties ?? true };
}

export function cleanRunner(raw) {
  if (!raw || raw.kind === 'none') return null;
  insist(record(raw), '执行入口无效');
  const inputSchema = cleanToolSchema(raw.inputSchema);
  const contract = { ...(inputSchema && { inputSchema }), ...(raw.readOnly === true && { readOnly: true }) };
  const timeout = Math.min(120_000, Math.max(1000, Number(raw.timeout) || 30_000));
  if (raw.kind === 'cli' || raw.kind === 'mcp') {
    const base = {
      kind: raw.kind, ...contract, engine: textValue(raw.engine, 520),
      entry: relativePath(textValue(raw.entry, 520), true),
      args: Array.isArray(raw.args) ? raw.args.slice(0, 50).map((arg) => String(arg).slice(0, 2600)) : [],
      env: Object.fromEntries(objectValues(raw.env).filter(([name, value]) =>
        /^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(name) && typeof value === 'string').map(([name, value]) => [name, value.slice(0, 300)])),
      timeout,
      network: Boolean(raw.network),
    };
    if (raw.kind === 'cli') {
      insist(base.engine || base.entry, '请指定命令或相对执行入口');
      return base;
    }
    const url = textValue(raw.url, 2000);
    const serverTool = label(raw.tool, 'MCP 工具名称', 200);
    insist(url || base.engine, '请设置 MCP 服务器地址或启动命令');
    return { ...base, url, tool: serverTool, tokenEnv: textValue(raw.tokenEnv, 100) };
  }
  if (raw.kind === 'http') {
    const method = String(raw.method ?? 'GET').toUpperCase();
    insist(['GET', 'POST', 'PUT', 'PATCH'].includes(method), '不支持该 HTTP 方法');
    const url = label(raw.url, 'API 地址', 2000);
    return { kind: 'http', ...contract, url, method, tokenEnv: textValue(raw.tokenEnv, 100), connectionId: textValue(raw.connectionId, 96), timeout };
  }
  throw new AppError('未知的执行入口');
}

function lockedGitHubVersion(pkg) {
  if (pkg.source.kind !== 'github') return '';
  return pkg.lockedVersion ?? (pkg.mode === 'reference' ? pkg.version : '');
}

function writerFor(files) {
  const bufferByPath = new Map(files);
  return async (path) => {
    const value = bufferByPath.get(path);
    if (!value || (value.size ?? value.byteLength) > MAX_TEXT_BYTES) return '';
    if (!value.open) return Buffer.from(value).toString('utf8');
    const chunks = [];
    for await (const chunk of await value.open()) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  };
}

export class Catalog {
  constructor(store, github = new GitHub()) {
    this.store = store;
    this.github = github;
    this.usage = new ToolUsage(store);
    this.locks = new Map();
    this.downloads = new Map();
  }

  async exclusive(key, work) {
    if (this.locks.has(key)) {
      throw new AppError('此来源正在执行另一项操作，请稍后重试', 409, 'busy');
    }
    this.locks.set(key, true);
    try {
      return await work();
    } finally {
      this.locks.delete(key);
    }
  }

  packageFor(asset) {
    return this.store.require('package', asset.packageId, '该资源的来源已失效');
  }

  objectPath(id) {
    return join(this.store.root, 'objects', safeId(id, '资源目录'));
  }

  packageView(pkg, origins) {
    const upstream = githubUpstream(pkg);
    const local = pkg.source.kind !== 'github';
    const lockedVersion = lockedGitHubVersion(pkg);
    return {
      id: pkg.id, name: pkg.name, kind: pkg.source.kind, url: pkg.source.url ?? '',
      acquisition: acquisitionFor(pkg, origins),
      localPath: pkg.source.kind === 'local' || pkg.source.kind === 'harness' ? pkg.source.path : '',
      path: upstream?.path || '', ref: upstream?.ref || '',
      githubLinked: Boolean(upstream), canApplyUpstream: Boolean(upstream && (!local || pkg.mode === 'copy' && pkg.snapshot)),
      needsUpstreamAdoption: Boolean(upstream && local && !pkg.linkedVersion),
      version: pkg.version, pendingVersion: pkg.pendingVersion, available: Boolean(pkg.snapshot || pkg.mode === 'link'),
      ...(pkg.filesRemoved && !pkg.snapshot && { filesRemoved: true }),
      lockedVersion, pinned: Boolean(lockedVersion && pkg.version === lockedVersion),
      canDownloadLatest: Boolean(!local && !/^[a-f0-9]{40}$/i.test(upstream.ref)),
      mode: pkg.mode, lastChecked: pkg.lastChecked ?? '', lastError: pkg.lastError ?? '',
      ...(pkg.lastError && pkg.lastErrorDetails && { lastErrorDetails: pkg.lastErrorDetails }),
      autoUpdate: Boolean(pkg.autoUpdate), updatedAt: pkg.updatedAt,
      versions: pkg.versions.map(({ version, id, time }) => ({ version, id, time })),
    };
  }

  assetView(asset, pkg = this.packageFor(asset), actor = { role: 'owner' }, context = this.usage.index()) {
    const { overlays, authoring, usageChoice, usageEvidence, usagePinned, ...entry } = asset;
    const usage = this.usage.view(asset, actor, context);
    const hasSource = Boolean(pkg.snapshot || pkg.mode === 'link');
    const missing = Boolean(hasSource && asset.file && !overlays[asset.file] &&
      !existsSync(lexicalChild(this.libraryRoot(pkg), asset.file)));
    const assigned = context.memberships ? context.memberships['asset-'+asset.id] : this.store.get('shelfMember','asset-'+asset.id)?.shelfId;
    const custom = assigned && (context.taxonomy || taxonomyFor(this.store)).byId[assigned];
    const view = {
      ...entry, ...(custom && {customShelfId:custom.id, customShelfLabel:custom.label, customCollection:custom.collection}), usage, localEdits: Object.keys(overlays).length,
      available: hasSource && !missing, missing,
      source: this.packageView(pkg, asset.origins), cover: asset.cover,
      ...(asset.runner && { execution: { kind: asset.runner.kind, authorized: Boolean(asset.trusted && asset.enabled && !asset.archived && this.usage.allowed(asset, actor, context, undefined, true)) } }),
      ...(authoring && { authoring: { by: authoring.by, exampleArgs: authoring.exampleArgs,
        canRevise: actor.role === 'agent' && authoring.clientId === actor.id && !asset.trusted && asset.enabled && !asset.archived } }),
    };
    if (receiptOnly(asset,pkg)) view.sourceRecord=true;
    if (actor.role==='owner') {
      context.placements??=placementIndex(this.store);
      const locations=context.placements.get(asset.id);
      if(locations?.length){view.locationCount=locations.length;view.externalLocation=locations[0].path;}
      const folder=this.store.get('catalogFolder','asset-'+asset.id);
      if (folder) view.browsePath=lexicalChild(join(this.store.root,'工具目录'),folder.relative);
    }
    if (actor.role === 'owner' && view.available) {
      const overlay = asset.file && overlays[asset.file];
      const path = overlay ? join(this.store.root, 'edits', safeId(overlay.id) + '.txt') :
        lexicalChild(this.libraryRoot(pkg), asset.file || asset.scope || '', true);
      if (existsSync(path)) view.installationPath = path;
    }
    if (actor.role !== 'owner') {
      const visibleKey=id=>{const child=context.byId.get(id);return child&&visibleTo(child,actor)&&this.usage.allowed(child,actor,context);};
      view.dependencies=(view.dependencies||[]).filter(visibleKey);
      if(view.optionalComponents) view.optionalComponents=view.optionalComponents.filter(visibleKey);
      delete view.installPolicy;
      delete view.runner;
      delete view.trusted;
      delete view.scopes;
      delete view.connection;
      delete view.source.localPath;
      delete view.nativeFingerprint;
      delete view.localRemoval;
      if (view.origins) view.origins = view.origins.map(({ path, key, ...origin }) => origin);
    }
    return view;
  }

  list(query = {}, actor = { role: 'owner' }) {
    const term = textValue(query.q, 360).toLowerCase();
    const context = this.usage.index();
    const packages = context.packages;
    context.memberships = memberships(this.store);
    context.taxonomy = taxonomyFor(this.store);
    return [...context.byId.values()]
      .filter((asset) => actor.role === 'owner' ? query.filesRemoved === true ? asset.localRemoval?.recoverable :
        query.archived === true ? asset.archived : !asset.archived : visibleTo(asset, actor) && this.usage.allowed(asset, actor, context))
      .filter((asset) => !query.shelf || (context.memberships['asset-'+asset.id] ?
        context.memberships['asset-'+asset.id] === query.shelf : assetShelves(asset).includes(query.shelf)))
      .filter((asset) => !query.usage || this.usage.effective(asset, context).mode === query.usage)
      .filter((asset) => (!query.type || asset.type === query.type) &&
        (!query.purpose || asset.purposes.includes(query.purpose)))
      .filter((asset) => !term || [asset.name, asset.description, asset.type, context.taxonomy.byId[context.memberships['asset-'+asset.id]]?.label, ...asset.purposes,
        packages.get(asset.packageId)?.source.url, packages.get(asset.packageId)?.name, ...(asset.origins || []).map((origin) => origin.hostName)]
        .join(' ').toLowerCase().includes(term))
      .sort((a, b) => (b.favorite - a.favorite) || b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name))
      .map((asset) => this.assetView(asset, packages.get(asset.packageId), actor, context));
  }

  asset(id, actor = { role: 'owner' }) {
    const asset = this.store.require('asset', safeId(id), '找不到该工具');
    insist(actor.role === 'owner' || visibleTo(asset, actor) && this.usage.allowed(asset, actor, this.usage.index()), '此工具对该客户端不可见', 403, 'asset_denied');
    return asset;
  }

  listSources() {
    const origins = new Map();
    for (const asset of this.store.list('asset')) {
      if (!asset.archived) origins.set(asset.packageId, [...(origins.get(asset.packageId) ?? []), ...(asset.origins ?? [])]);
    }
    return this.store.list('package').filter((pkg) => origins.has(pkg.id)).map((pkg) => this.packageView(pkg, origins.get(pkg.id)));
  }

  createPackage(name, source, mode, options = {}) {
    return {
      id: newId('pkg'), name, source, mode, snapshot: '', version: '',
      versions: [], pendingVersion: '', autoUpdate: Boolean(options.autoUpdate),
      ...(options.collection && {collection:options.collection,shelf:options.shelf||''}),
      type: options.type ? label(options.type, '类型', 30) : '', description: textValue(options.description),
      updatedAt: now(), lastChecked: '', lastError: '',
    };
  }

  newAsset(pkg, definition, options = {}) {
    const type = definition.type;
    const date = now();
    insist(known(TYPES, type), '未知的工具类型');
    const id = options.id ? safeId(options.id) : newId('tool');
    return {
      id, packageId: pkg.id, discoveryKey: definition.discoveryKey ?? type + ':' + (definition.file ?? ''),
      name: label(textValue(definition.name, 140) || pkg.name, '名称'),
      type, description: textValue(definition.description),
      purposes: tags(Array.isArray(definition.purposes) && definition.purposes.length ? definition.purposes :
        inferPurposes({ name: definition.name || pkg.name, type, file: definition.file, url: pkg.source.url }), TYPES[type].purpose),
      file: relativePath(definition.file ?? '', true), scope: relativePath(definition.scope ?? '', true),
      cover: relativePath(definition.cover ?? '', true),
      enabled: true, archived: false, favorite: Boolean(options.favorite), scopes: definition.private ? [] : null,
      ...(definition.origins ? { origins: definition.origins, nativeFingerprint: definition.nativeFingerprint } : {}),
      ...(definition.subtype ? { subtype: definition.subtype } : {}),
      ...(definition.readonly ? { readonly: true } : {}),
      overlays: {}, dependencies: [], runner: options.runner ?? null,
      trusted: Boolean(options.trusted), connection: null, revision: 1,
      ...(options.authoring && { authoring: options.authoring }),
      createdAt: date, updatedAt: date,
    };
  }

  async savePackage(pkg, files, definitions, actor, options = {}) {
    const hasFiles = files?.length > 0 || options.snapshot;
    if (hasFiles) {
      const snapshot = options.snapshot ?? newId('obj');
      if (files?.length) await writeSnapshot(this.objectPath(snapshot), files);
      pkg.snapshot = snapshot;
      pkg.version ||= 'local.1';
      pkg.versions.push({ id: snapshot, version: pkg.version, time: now(), checksum: options.checksum ?? '' });
    }
    const assets = definitions.map((definition, index) => this.newAsset(pkg, definition, index === 0 ? options : {}));
    if (actor.role !== 'owner') for (const asset of assets) asset.scopes = [actor.id];
    this.store.tx(() => {
      this.store.put('package', pkg.id, pkg);
      for (const [index, asset] of assets.entries()) {
        this.store.put('asset', asset.id, asset);
        assignNew(this.store, definitions[index].customShelfId, 'asset', asset.id);
      }
      if (!options.quiet) this.store.log('library', {
        action: 'import', subject: pkg.name, packageId: pkg.id, actor: actor.name, status: 'success', count: assets.length,
      });
    });
    const context = this.usage.index();
    this.usage.remember(context);
    if (this.onPackageChanged && assets.some(asset => asset.type === 'skill')) await this.onPackageChanged(pkg.id);
    return { source: this.packageView(pkg), assets: assets.map((asset) => this.assetView(asset, pkg, actor, context)) };
  }

  async create(input, actor, options = {}) {
    const scope = checkCollection(input, this.store);
    const type = label(input.type || scope?.shelf?.type, '类型', 25);
    insist(known(TYPES, type), '未知的工具类型');
    const title = label(input.name, '名称');
    const subtype = input.subtype || scope?.shelf?.subtype || '';
    const [classification] = scopedDefinitions([{type,subtype,name:title}],input,false,this.store);
    insist(!subtype || assetSubtypeOptions(type).some((item) => item.value === subtype), '工具子类型无效');
    const file = relativePath(input.file || (type === 'skill' ? 'SKILL.md' : '内容.md'));
    const content = typeof input.content === 'string' ? Buffer.from(input.content, 'utf8') : Buffer.from('# ' + title + '\n');
    insist(content.length <= MAX_TEXT_BYTES, '单个新建文件不能超过 1 MB');
    const pkg = this.createPackage(title, options.source ?? { kind: options.seed ? 'seed' : 'custom' }, 'copy', { type });
    return this.savePackage(pkg, [[file, content]], [{
      ...classification, name: title, type, subtype, private: subtype === 'memory', description: textValue(input.description), purposes: input.purposes, file,
    }], actor, options);
  }

  async proposeScript(input, actor) {
    insist(actor.role === 'agent', '请使用已接入的 Harness 客户端身份提交工具', 403, 'agent_required');
    const name = label(input.name, '名称');
    const description = label(input.description, '工具接收的参数与产出的说明', 4000);
    const exampleArgs = input.exampleArgs === undefined ? undefined : exampleArguments(input.exampleArgs);
    const purposes = tags(input.purposes, 'development');
    const code = await checkedScript(input.code);
    const created = await this.create({ name, description, type: 'script', purposes, file: SCRIPT_FILE, content: code }, actor, {
      runner: cleanRunner({ kind: 'cli', engine: 'agenttb-node', entry: SCRIPT_FILE, timeout: 30_000 }),
      authoring: { clientId: actor.id, by: actor.name, exampleArgs },
    });
    return created.assets[0];
  }

  async reviseScript(id, input, actor) {
    const asset = this.asset(id, actor);
    insist(actor.role === 'agent' && asset.authoring?.clientId === actor.id, '只可修订本客户端提交的脚本', 403, 'tool_author_required');
    insist(!asset.trusted && asset.type === 'script' && asset.runner?.kind === 'cli' && asset.runner.entry === SCRIPT_FILE,
      '此脚本已授权执行或已改变用途。可提交独立提案供所有者审核', 409, 'tool_revision_locked');
    checkRevision(asset, input.revision);
    const exampleArgs = input.exampleArgs === undefined ? asset.authoring.exampleArgs : exampleArguments(input.exampleArgs);
    const description = input.description === undefined ? asset.description :
      label(input.description, '工具接收的参数与产出的说明', 4000);
    const code = await checkedScript(input.code);
    return this.editFile(id, { revision: input.revision, path: SCRIPT_FILE, content: code }, actor, {
      authoring: { ...asset.authoring, exampleArgs }, description,
    });
  }

  async reuseScope(pkg,input,actor) {
    const members=()=>this.list({},actor).filter((a)=>a.packageId===pkg.id);
    const scope=checkCollection(input,this.store);
    if (scope?.shelf?.custom && actor.role==='owner') {
      const existing = members();
      const current = existing.filter((a) => a.customShelfId === scope.shelf.id);
      if (current.length) return {source:this.packageView(pkg),assets:current,reused:true};
      const compatible = existing.filter((a) => !a.customShelfId && acceptsMember(scope.shelf, a));
      if (compatible.length) {
        this.store.tx(() => { for (const a of compatible) assignNew(this.store,scope.shelf.id,'asset',a.id); });
        return {source:this.packageView(pkg),assets:members().filter((a)=>a.customShelfId===scope.shelf.id),reused:true};
      }
    }
    if (!scope || actor.role!=='owner' || !pkg.snapshot && pkg.mode!=='link') {
      return {source:this.packageView(pkg),assets:scopedDefinitions(members(),input,false,this.store),reused:true};
    }
    const groupKeys=scope.shelf?[scope.shelf.id]:scope.group.shelves.map(s=>s.id);
    const present=members().filter(a=>assetShelves(a).some(k=>groupKeys.includes(k)));
    if(present.length)return {source:this.packageView(pkg),assets:present,reused:true};
    const folder=this.libraryRoot(pkg);
    const files=pkg.source.selection?[pkg.source.selection]:await directoryFiles(folder,this.scanLimits(pkg));
    const found=scopedDefinitions(await discover(files,{name:pkg.name,selection:pkg.source.selection,
      readText:async key=>previewText(await existingChild(folder,key),key)}),input,false,this.store);
    const saved=this.store.tx(()=>{
      const current=this.store.require('package',pkg.id);
      insist(current.snapshot===pkg.snapshot,'来源已更新，请重新导入',409,'revision_conflict');
      const recorded=new Map(this.store.list('asset').filter(a=>a.packageId===pkg.id).map(a=>[a.discoveryKey,a]));
      const result=[];
      for(const definition of found){
        let asset=recorded.get(definition.discoveryKey);
        if (!asset) {
          asset=this.newAsset(pkg,definition);
          this.store.put('asset',asset.id,asset);
          assignNew(this.store,definition.customShelfId,'asset',asset.id);
        }
        const assigned=this.store.get('shelfMember','asset-'+asset.id)?.shelfId;
        if(!asset.archived && assetShelves({...asset,customShelfId:assigned}).some(k=>groupKeys.includes(k)))result.push(asset.id);
      }
      insist(result.length,'同一来源的成员已回收或已调整类型，请在原条目中恢复或修改',409);
      if(current.collection){
        const keys=new Set([...(current.additionalShelves||[]),...groupKeys]);
        current.additionalShelves=[...keys];this.store.put('package',pkg.id,current);
      }
      return new Set(result);
    });
    return {source:this.packageView(pkg),assets:members().filter(a=>saved.has(a.id)),reused:true};
  }

  async importLocal(input, actor, originKind = 'local', hosts) {
    checkCollection(input, this.store);
    const original = await requireLocalPath(input.path);
    const mode = input.mode === 'link' ? 'link' : 'copy';
    const title = textValue(input.name, 140) || basename(original.path, original.info.isFile() ? extname(original.path) : undefined);
    const root = original.info.isDirectory() ? original.path : dirname(original.path);
    const selection = original.info.isFile() ? basename(original.path) : '';
    const existing = this.store.list('package').find((pkg) => pkg.mode === mode &&
      pkg.source.kind === originKind && pkg.source.path === original.path && pkg.type === (input.type ?? ''));
    if (existing && !input.duplicate) {
      return this.reuseScope(existing,input,actor);
    }
    return this.exclusive('local:' + original.path.toLowerCase(), async () => {
      reportProgress({ stage: '扫描本地文件', subject: title });
      const list = selection ? [{ path: relativePath(selection), size: original.info.size }] : await directoryFiles(root);
      insist(list.length, '该目录没有可导入文件');
      insist(mode === 'link' || list.every((item) => item.size <= MAX_PACKAGE_BYTES), '大文件可使用本地引用方式导入', 413);
      const pkg = this.createPackage(title, { kind: originKind, path: original.path, root, selection, ...(hosts && { hosts }) }, mode, input);
      if (pkg.type) insist(known(TYPES, pkg.type), '未知的工具类型');
      pkg.version = mode === 'link' ? 'linked' : 'local.1';
      const found = scopedDefinitions(await discover(list, {
        name: title, type: pkg.type, selection, defaultDescription: pkg.description, keepOnly: Boolean(selection),
        readText: async (key) => previewText(await existingChild(root, key), key),
      }), input,true,this.store);
      if (input.name && found.length === 1) found[0].name = title;
      let snapshot;
      if (mode === 'copy') {
        snapshot = newId('obj');
        await copyDirectoryFiles(root, this.objectPath(snapshot), list);
      }
      return this.savePackage(pkg, [], found, actor, { snapshot });
    });
  }

  async importUpload(input, actor) {
    checkCollection(input, this.store);
    const filename = relativePath(input.filename);
    insist(!filename.includes('/'), '上传文件名称无效');
    const data = Buffer.from(String(input.data ?? ''), 'base64');
    insist(data.length > 0 && data.length <= 24 * 1024 * 1024, '上传文件大小需在 24 MB 以内，较大文件可填写本地路径', 413);
    const title = textValue(input.name, 140) || basename(filename, extname(filename));
    const type = textValue(input.type, 30) || guessedType(filename);
    insist(known(TYPES, type), '未知的工具类型');
    const pkg = this.createPackage(title, { kind: 'custom' }, 'copy', { type });
    const found = scopedDefinitions(await discover([filename], {
      name: title, type, selection: filename, readText: writerFor([[filename, data]]), keepOnly: true,
      defaultDescription: textValue(input.description),
    }),input,true,this.store);
    if (input.name) found[0].name = title;
    return this.savePackage(pkg, [[filename, data]], found, actor);
  }

  network() {
    insist(!this.store.settings().offline, '离线模式已开启', 409, 'offline');
    return process.env.AGENTTB_GITHUB_TOKEN || '';
  }

  async importGitHub(input, actor) {
    checkCollection(input, this.store);
    const source = parseGitHub(input.url, input);
    reportProgress({ stage: '查找 GitHub 版本', subject: source.repo });
    const initialMode = input.mode === 'reference' ? 'reference' : 'download';
    const key = [source.owner.toLowerCase(), source.repo.toLowerCase(), source.ref, source.path, source.releaseTag, source.releaseFile].join('|');
    return this.exclusive('github:' + key, async () => {
      const old = this.store.list('package').find((pkg) => pkg.source.key === key);
      if (old) {
        if (!old.snapshot && initialMode === 'download') {
          await this.reuseScope(old,input,actor);
          const updated=await this.applyPackage(old.id,actor,{restore:true});
          return {...updated,assets:scopedDefinitions(updated.assets,input,false,this.store)};
        }
        return this.reuseScope(old,input,actor);
      }
      source.key = key;
      const title = textValue(input.name, 140) || (source.path ? posix.basename(source.path) : source.releaseFile || source.repo);
      const pkg = this.createPackage(title, source, initialMode, input);
      if (pkg.type) insist(known(TYPES, pkg.type), '未知的工具类型');
      if (!this.store.settings().offline) {
        const current = await this.github.resolve(source, this.network());
        pkg.version = current.version;
        pkg.lastChecked = now();
      } else if (initialMode === 'reference') {
        pkg.version = source.releaseTag || (/^[a-f0-9]{40}$/i.test(source.ref) ? source.ref : '');
      } else {
        this.network();
      }
      if (initialMode === 'reference') {
        const type = pkg.type || guessedType(source.path || source.releaseFile || '');
        return this.savePackage(pkg, [], scopedDefinitions([{ name: title, type, description: pkg.description, discoveryKey: 'reference' }],input,true,this.store), actor);
      }
      reportProgress({ stage: '请求 GitHub 下载' });
      const downloaded = await this.github.download(source, pkg.version, this.network(), { directory: join(this.store.root, 'downloads') });
      try {
        reportProgress({ stage: '识别工具与资源文件' });
        const found = await this.describeDownload(pkg, downloaded.files);
        return await this.savePackage(pkg, downloaded.files, found, actor, { checksum: downloaded.checksum });
      } finally {
        await downloaded.dispose?.().catch(() => {});
      }
    });
  }

  async withDownload(pkg, version, token, work) {
    reportProgress({ stage: '请求 GitHub 下载', subject: pkg.name });
    const upstream = githubUpstream(pkg);
    let entry = this.downloads.get(pkg.id);
    if (!entry || entry.version !== version || entry.url !== upstream.url) {
      entry?.retire();
      if (this.downloads.size >= 2) this.downloads.values().next().value.retire();
      const promise = this.github.download(upstream, version, token, { directory: join(this.store.root, 'downloads') });
      const next = { version, url: upstream.url, promise, users: 0, retired: false };
      function dispose() {
        if (next.users === 0 && next.retired) {
          next.cleanup ??= promise.then((download) => download.dispose?.()).catch(() => {});
        }
        return next.cleanup;
      }
      next.retire = () => {
        if (next.retired) return;
        next.retired = true;
        clearTimeout(next.timer);
        if (this.downloads.get(pkg.id) === next) this.downloads.delete(pkg.id);
        return dispose();
      };
      next.dispose = dispose;
      this.downloads.set(pkg.id, next);
      next.timer = setTimeout(next.retire, 60_000).unref();
      entry = next;
    }
    entry.users += 1;
    try {
      const result = await entry.promise.catch((error) => {
        entry.retire();
        throw error;
      });
      return await work(result);
    } finally {
      entry.users -= 1;
      entry.dispose();
    }
  }

  async closeDownloads() {
    await Promise.all([...this.downloads.values()].map((entry) => entry.retire()));
  }

  scanLimits(pkg) {
    if (pkg.source.kind === 'github' || pkg.versions?.some(({ upstreamUrl }) => upstreamUrl)) {
      return { maxFiles: Infinity, maxBytes: Infinity };
    }
    return pkg.largeNative ? NATIVE_SNAPSHOT_LIMITS : undefined;
  }

  async upstreamFiles(pkg, download) {
    const files = new Map(download.files);
    if (pkg.source.kind === 'feishu' && pkg.snapshot && !files.has('工具记录.md')) {
      const recordPath = await existingChild(this.objectPath(pkg.snapshot), '工具记录.md');
      files.set('工具记录.md', await readFile(recordPath));
    }
    return files;
  }

  async describeDownload(pkg, files) {
    const definitions=await discover(files.map(([key]) => key), {
      name:pkg.name,type:pkg.type,defaultDescription:pkg.description,readText:writerFor(files),
    });
    if(pkg.additionalShelves?.length) {
      const taxonomy=taxonomyFor(this.store);
      const group=checkCollection(pkg,this.store,true);
      const allowed=new Set([...(group.shelf?[group.shelf.id]:group.group.shelves.map(s=>s.id)),...pkg.additionalShelves]);
      const found=new Map();
      for(const key of allowed) {
        const shelf=taxonomy.byId[key], parent=taxonomy.groups.find(g=>g.shelves.includes(shelf));
        if(!parent || shelf.entity && shelf.id!=='tools-flow') continue;
        for(const d of scopedDefinitions(definitions,{collection:parent.id,shelf:key,type:shelf.type},false,this.store,{existing:true,allowEmpty:true})) {
          if(!found.has(d.discoveryKey))found.set(d.discoveryKey,d);
        }
      }
      insist(found.size,'上游不再包含已登记的分类',409);return [...found.values()];
    }
    return scopedDefinitions(definitions,pkg,true,this.store,{existing:true});
  }

  setPackageUpstream(id, input, actor) {
    insist(typeof input.url === 'string' && input.url.length <= 2000, '请输入 GitHub 地址');
    const url = input.url.trim() ? parseGitHub(input.url).url : '';
    return this.exclusive(safeId(id), async () => {
      const pkg = this.store.require('package', id, '找不到该来源');
      insist(!['github','web'].includes(pkg.source.kind), '此条目已经有独立的上游来源');
      if ((pkg.source.url || '') === url) return this.packageView(pkg);
      pkg.source.url = url;
      pkg.linkedVersion = '';
      pkg.pendingVersion = '';
      pkg.lastChecked = '';
      pkg.lastError = '';
      pkg.autoUpdate = false;
      pkg.updatedAt = now();
      this.downloads.get(id)?.retire();
      return this.store.tx(() => {
        this.store.put('package', id, pkg);
        this.store.log('library', { action: 'link_upstream', subject: pkg.name, packageId: id, actor: actor.name, status: 'success' });
        return this.packageView(pkg);
      });
    });
  }

  setPackagePin(id, pinned) {
    insist(typeof pinned === 'boolean', '请选择是否锁定当前版本');
    return this.exclusive(safeId(id), async () => {
      const pkg = this.store.require('package', id, '找不到该来源');
      insist(pkg.source.kind === 'github' && (!pinned || pkg.version), '请先下载或确定 GitHub 版本');
      pkg.lockedVersion = pinned ? pkg.version : '';
      this.store.put('package', id, pkg);
      return this.packageView(pkg);
    });
  }

  async packageInfo(id, requested = 'latest') {
    insist(['latest', 'locked'].includes(requested), '只能查询最新版本或锁定版本');
    const pkg = this.store.require('package', safeId(id), '找不到该来源');
    const upstream = githubUpstream(pkg);
    insist(upstream, '请先填写 GitHub 上游地址');
    const token = this.network();
    const lockedVersion = lockedGitHubVersion(pkg) || null;
    const currentVersion = pkg.snapshot ? (pkg.source.kind === 'github' ? pkg.version : pkg.linkedVersion) || null : null;
    reportProgress({ stage: '查找 GitHub 版本', subject: pkg.name });
    const version = requested === 'locked' && (lockedVersion || currentVersion) ||
      (await this.github.resolve(upstream, token, { latest: requested === 'latest' && Boolean(upstream.releaseTag) })).version;
    reportProgress({ stage: '查询包的文件清单和大小', subject: pkg.name });
    const size = await this.github.packageInfo(upstream, version, token);
    return {
      ...size, requested, version, currentVersion, lockedVersion, checkedAt: now(),
      fixed: /^[a-f0-9]{40}$/i.test(upstream.ref),
    };
  }

  async checkPackage(id, actor, resolutions = new Map()) {
    return this.exclusive(safeId(id), async () => {
      const pkg = this.store.require('package', id, '找不到该来源');
      reportProgress({ stage: '查找 GitHub 版本', subject: pkg.name });
      const upstream = githubUpstream(pkg);
      insist(upstream, '请先填写 GitHub 上游地址');
      const token = this.network();
      const trackRelease = Boolean(upstream.releaseTag && pkg.trackLatestRelease);
      const key = [upstream.owner.toLowerCase(), upstream.repo.toLowerCase(), upstream.ref, upstream.releaseTag,
        trackRelease ? upstream.releaseFile : ''].join('|');
      let latest;
      try {
        if (!resolutions.has(key)) resolutions.set(key, this.github.resolve(upstream, token, { latest: trackRelease }));
        latest = await resolutions.get(key);
      } catch (error) {
        Object.assign(pkg, packageFailure(error));
        pkg.lastChecked = now();
        this.store.put('package', id, pkg);
        throw error;
      }
      const current = pkg.source.kind === 'github' ? pkg.version : pkg.linkedVersion;
      pkg.pendingVersion = latest.version === current ? '' : latest.version;
      pkg.lastError = '';
      pkg.lastChecked = now();
      this.store.put('package', id, pkg);
      if (pkg.pendingVersion) this.store.log('library', {
        action: 'update_found', subject: pkg.name, packageId: id, actor: actor.name, status: 'success',
      });
      return this.packageView(pkg);
    });
  }

  async comparePackage(id) {
    const pkg = this.store.require('package', safeId(id), '找不到该来源');
    insist(githubUpstream(pkg) && pkg.pendingVersion, '请先检查更新');
    return this.withDownload(pkg, pkg.pendingVersion, this.network(), async (download) => {
    reportProgress({ stage: '比较本地与远程文件' });
    const upstream = await this.upstreamFiles(pkg, download);
    const base = pkg.snapshot ? await directoryFiles(this.objectPath(pkg.snapshot), this.scanLimits(pkg)) : [];
    const oldNames = new Set(base.map((entry) => entry.path));
    const diff = { added: [], changed: [], removed: [], conflicts: [], version: pkg.pendingVersion };
    const edited = new Set(this.store.list('asset').filter((asset) => asset.packageId === id)
      .flatMap((asset) => Object.keys(asset.overlays)));
    for (const [key, bytes] of upstream) {
      if (!oldNames.has(key)) diff.added.push(key);
      else if (await fileDigest(await existingChild(this.objectPath(pkg.snapshot), key)) !== await snapshotDigest(bytes)) diff.changed.push(key);
    }
    for (const key of oldNames) if (!upstream.has(key)) diff.removed.push(key);
    diff.conflicts = [...diff.changed, ...diff.removed].filter((key) => edited.has(key));
    return diff;
    });
  }

  async applyPackage(id, actor, options = {}) {
    safeId(id);
    return this.exclusive(id, async () => {
      const pkg = this.store.require('package', id, '找不到该来源');
      const upstream = githubUpstream(pkg);
      insist(upstream, '请先填写 GitHub 上游地址');
      const local = pkg.source.kind !== 'github';
      if (local) {
        insist(pkg.mode === 'copy' && pkg.snapshot, '请先将文件复制进工具库，再采用上游版本', 409, 'readonly');
        insist(!options.restore, '请先检查本地副本的 GitHub 上游', 409);
        if (!pkg.linkedVersion) {
          insist(pkg.pendingVersion && pkg.pendingVersion === options.adoptVersion,
            '首次采用 GitHub 版本前，请查看该版本的差异', 409, 'upstream_adoption_required');
        }
      }
      if (options.latest) insist(!local && !/^[a-f0-9]{40}$/i.test(upstream.ref),
        '本来源指向固定提交。可在 GitHub 导入中选择仓库或分支来下载最新版本', 409, 'fixed_commit');
      const token = this.network();
      const current = local ? pkg.linkedVersion : pkg.version;
      const locked = lockedGitHubVersion(pkg);
      const trackLatestRelease = Boolean(upstream.releaseTag && (options.latest || pkg.trackLatestRelease));
      reportProgress({ stage: '确定要下载的版本', subject: pkg.name });
      const next = options.restore ? locked || current || (await this.github.resolve(upstream, token)).version
        : (!options.latest && pkg.pendingVersion) ||
          (await this.github.resolve(upstream, token, { latest: trackLatestRelease })).version;
      if (!local) {
        pkg.lockedVersion = options.restore ? next : locked;
        pkg.trackLatestRelease = trackLatestRelease;
      }
      if (pkg.snapshot && next === current) {
        if (!local) this.store.put('package', id, pkg);
        return { source: this.packageView(pkg), assets: this.list({}, actor).filter((asset) => asset.packageId === id), reused: true };
      }
      return this.withDownload(pkg, next, token, async (download) => {
      reportProgress({ stage: '检查目录和本地版本' });
      const names = await this.upstreamFiles(pkg, download);
      const verifyLayout = (items) => {
        if (!local) return;
        const missing = [...new Set(items.filter((item) => !item.archived)
          .flatMap((item) => [item.file, item.runner?.entry].filter((key) => key && !names.has(key))))];
        insist(!missing.length, '上游目录缺少此工具需要的文件，请核对 GitHub 地址或子目录', 409,
          'upstream_layout_mismatch', { files: missing });
      };
      verifyLayout(this.store.list('asset').filter((asset) => asset.packageId === id));
      const getConflicts = async (items) => {
        const conflicts = new Set();
        for (const item of items) for (const [key, overlay] of Object.entries(item.overlays)) {
          if (!names.has(key) || await snapshotDigest(names.get(key)) !== overlay.baseHash) conflicts.add(key);
        }
        return [...conflicts];
      };
      const acceptConflicts = (files) => insist(!files.length || ['keep', 'upstream'].includes(options.conflict),
        '上游与本地修改有冲突，请选择保留本地或采用上游', 409, 'update_conflict', { files });
      acceptConflicts(await getConflicts(this.store.list('asset').filter((asset) => asset.packageId === id)));
      const descriptors = local ? [] : await this.describeDownload(pkg, download.files);
      const saved = pkg.versions.find((version) => version.version === next && (!upstream.releaseTag || options.restore) &&
        (!local || version.upstreamUrl === upstream.url));
      const target = saved?.id ?? newId('obj');
      if (!saved) {
        await writeSnapshot(this.objectPath(target), [...names]);
      }
      const previous = this.store.list('asset').filter((asset) => asset.packageId === id);
      verifyLayout(previous);
      const conflicts = await getConflicts(previous);
      insist(previous.every((asset) => this.store.get('asset', asset.id)?.revision === asset.revision),
        '工具在下载期间已变更，请重新检查后重试', 409, 'revision_conflict');
      acceptConflicts(conflicts);
      const found = new Map(previous.map((asset) => [asset.discoveryKey, asset]));
      const ref = found.get('reference');
      this.store.tx(() => {
        if (!saved) pkg.versions.push({ id: target, version: next, checksum: download.checksum, time: now(),
          ...(local ? { upstreamUrl: upstream.url } : {}) });
        pkg.snapshot = target;
        pkg.version = next;
        if (local) pkg.linkedVersion = next;
        if (!options.restore || pkg.pendingVersion === next) pkg.pendingVersion = '';
        pkg.lastChecked = now();
        pkg.updatedAt = now();
        pkg.lastError = '';
        this.store.put('package', id, pkg);
        for (const [index, spec] of descriptors.entries()) {
          const prior = found.get(spec.discoveryKey) ?? (index === 0 ? ref : undefined);
          if (!prior) {
            if (spec.customShelfId && this.store.get('customShelf',spec.customShelfId)?.archived) continue;
            const asset = this.newAsset(pkg, spec);
            if (actor.role !== 'owner') asset.scopes = [actor.id];
            this.store.put('asset', asset.id, asset);
            assignNew(this.store,spec.customShelfId,'asset',asset.id);
          } else {
            if (prior.discoveryKey === 'reference') {
              prior.discoveryKey = spec.discoveryKey;
              prior.type = spec.type;
              prior.file = spec.file;
              prior.scope = spec.scope;
              prior.cover = spec.cover;
            }
            if (options.conflict === 'upstream') {
              prior.overlays = Object.fromEntries(Object.entries(prior.overlays).filter(([key]) => !conflicts.includes(key)));
            }
            if (prior.runner && ['cli', 'mcp'].includes(prior.runner.kind) && prior.runner.entry && pkg.versions.length > 1) prior.trusted = false;
            prior.updatedAt = now();
            prior.revision += 1;
            this.store.put('asset', prior.id, prior);
          }
        }
        if (local) for (const asset of previous) {
          if (options.conflict === 'upstream') {
            asset.overlays = Object.fromEntries(Object.entries(asset.overlays).filter(([key]) => !conflicts.includes(key)));
          }
          if (asset.runner && ['cli', 'mcp'].includes(asset.runner.kind) && asset.runner.entry) asset.trusted = false;
          asset.updatedAt = now();
          asset.revision += 1;
          this.store.put('asset', asset.id, asset);
        }
        this.store.log('library', {
          action: options.restore ? 'restore_download' : 'update', subject: pkg.name, packageId: id,
          actor: actor.name, status: 'success', version: next,
        });
      });
      this.usage.remember();
      if (this.onPackageChanged) await this.onPackageChanged(id);
      return { source: this.packageView(pkg), assets: this.list({}, actor).filter((asset) => asset.packageId === id) };
      });
    }).catch((error) => {
      const pkg = this.store.get('package', id);
      if (pkg && githubUpstream(pkg) && !['busy', 'update_conflict', 'upstream_adoption_required'].includes(error?.code)) {
        Object.assign(pkg, packageFailure(error), { lastChecked: now() });
        this.store.put('package', id, pkg);
      }
      throw error;
    });
  }

  rollback(id, snapshot, actor) {
    return this.store.tx(() => {
      insist(!this.locks.has(id), '此来源正在更新', 409, 'busy');
      const pkg = this.store.require('package', safeId(id), '找不到该来源');
      const previous = pkg.versions.find((entry) => entry.id === snapshot);
      insist(previous, '找不到该版本', 404);
      pkg.snapshot = previous.id;
      pkg.version = previous.version;
      if (pkg.source.kind !== 'github') pkg.linkedVersion = previous.upstreamUrl === pkg.source.url ? previous.version : '';
      pkg.pendingVersion = '';
      pkg.updatedAt = now();
      this.store.put('package', pkg.id, pkg);
      for (const asset of this.store.list('asset').filter((item) => item.packageId === id)) {
        if (asset.authoring) asset.trusted = false;
        asset.revision += 1;
        this.store.put('asset', asset.id, asset);
      }
      this.usage.remember();
      this.store.log('library', { action: 'rollback', subject: pkg.name, packageId: id, actor: actor.name, status: 'success', version: pkg.version });
      return this.packageView(pkg);
    });
  }

  setPackageAuto(id, value) {
    insist(!this.locks.has(id), '此来源正在更新', 409, 'busy');
    const pkg = this.store.require('package', safeId(id));
    pkg.autoUpdate = Boolean(value);
    return this.packageView(this.store.put('package', id, pkg));
  }

  update(id, input, actor) {
    return this.store.tx(() => {
      const asset = this.asset(id, actor);
      const oldType = asset.type;
      const wasMemory = subtypeTags(asset).includes('memory');
      checkRevision(asset, input.revision);
      if (Object.hasOwn(input, 'name')) asset.name = label(input.name, '名称');
      if (Object.hasOwn(input, 'type')) {
        insist(known(TYPES, input.type), '未知的工具类型');
        asset.type = input.type;
      }
      const subtypes = assetSubtypeOptions(asset.type);
      if (asset.type !== oldType && !subtypes.some((item) => item.value === asset.subtype)) delete asset.subtype;
      if (Object.hasOwn(input, 'subtypeTags')) {
        insist(Array.isArray(input.subtypeTags) && input.subtypeTags.length <= 20 &&
          input.subtypeTags.every((tag) => subtypes.some((row) => row.value === tag)), '文档分类标签无效');
        asset.subtypeTags = [...new Set(input.subtypeTags)];
      } else if (asset.type !== oldType) delete asset.subtypeTags;
      if (input.subtype) {
        insist(subtypes.some((item) => item.value === input.subtype), '工具子类型无效');
        asset.subtype = input.subtype;
      }
      if (Object.hasOwn(input, 'type') || Object.hasOwn(input, 'subtype') || Object.hasOwn(input, 'subtypeTags')) {
        const saved = this.store.get('shelfMember','asset-'+asset.id)?.shelfId;
        const shelf = saved && taxonomyFor(this.store).byId[saved];
        if (shelf && !acceptsMember(shelf,asset,shelf)) this.store.put('shelfMember','asset-'+asset.id,{kind:'asset',id:asset.id,shelfId:''});
        insist(asset.type !== 'resource' || shelf?.baseId === 'generic','通用文件需要自定义小类',422);
      }
      if (Object.hasOwn(input, 'description')) asset.description = textValue(input.description);
      const pkg = this.packageFor(asset);
      for (const field of ['file', 'cover']) {
        if (!Object.hasOwn(input, field)) continue;
        const key = relativePath(input[field], field === 'cover');
        insist(!key || this.permitsFile(asset, pkg, key), '选定文件属于另一项资产');
        if (field === 'cover') insist(!key || displayKind(key) === 'image', '封面需使用可预览的图片');
        asset[field] = key;
      }
      if (Object.hasOwn(input, 'purposes')) asset.purposes = tags(input.purposes, TYPES[asset.type].purpose);
      for (const field of ['enabled', 'favorite', 'archived', 'trusted']) {
        if (Object.hasOwn(input, field)) asset[field] = Boolean(input[field]);
      }
      if (Object.hasOwn(input, 'runner')) {
        insist(asset.runner?.kind !== 'builtin', '内置工具的执行入口随程序提供');
        const previous = JSON.stringify(asset.runner);
        asset.runner = cleanRunner(input.runner);
        if (JSON.stringify(asset.runner) !== previous && !Object.hasOwn(input, 'trusted')) asset.trusted = false;
      }
      if (Object.hasOwn(input, 'connection')) {
        insist(asset.type === 'connection' && record(input.connection), '请选择连接配置条目');
        asset.connection = {
          baseUrl: textValue(input.connection.baseUrl, 2000),
          tokenEnv: textValue(input.connection.tokenEnv, 100),
        };
      }
      if (Object.hasOwn(input, 'dependencies')) {
        insist(Array.isArray(input.dependencies) && input.dependencies.length <= 20, '依赖列表无效');
        insist(!input.dependencies.includes(id),'组件不能引用自己',409,'component_cycle');
        asset.dependencies = [...new Set(input.dependencies.map((entry) => safeId(entry)))];
      }
      if (Object.hasOwn(input,'installPolicy')) asset.installPolicy=placementPolicy(input.installPolicy);
      if (Object.hasOwn(input,'optionalComponents')) {
        insist(Array.isArray(input.optionalComponents) && input.optionalComponents.length <= 128,'可选组件列表无效');
        asset.optionalComponents = [...new Set(input.optionalComponents.map(key=>safeId(key)))];
        insist(asset.optionalComponents.every(key=>this.store.get('asset',key) || this.store.get('asset',id)?.optionalComponents?.includes(key)),'可选组件须先收录到工具库');
      }
      if ('dependencies' in input || 'optionalComponents' in input || 'runner' in input) {
        insist(!asset.optionalComponents?.some(key=>asset.dependencies.includes(key) || asset.runner?.engine==='asset:'+key),'同一组件不能同时是必需和可选',409,'component_duplicate');
        const byId=new Map(this.store.list('asset').map(item=>[item.id,item]));
        byId.set(id,asset);
        checkComponentGraph(asset,byId);
      }
      if (Object.hasOwn(input, 'usageChoice')) this.usage.setChoice(asset, input.usageChoice, this.usage.index());
      if (Object.hasOwn(input, 'usagePinned')) {
        insist(typeof input.usagePinned === 'boolean', '固定显示设置无效');
        asset.usagePinned = input.usagePinned;
      }
      if (Object.hasOwn(input, 'scopes')) asset.scopes = scopes(input.scopes);
      if (subtypeTags(asset).includes('memory') && !wasMemory) asset.scopes = [];
      asset.revision += 1;
      asset.updatedAt = now();
      this.store.put('asset', id, asset);
      this.store.log('library', {
        action: input.archived === true ? 'archive' : input.archived === false ? 'restore_asset' :
          Object.hasOwn(input, 'enabled') ? 'availability' : 'edit',
        subject: asset.name, assetId: id, actor: actor.name, status: 'success',
      });
      return this.assetView(asset);
    });
  }

  libraryRoot(pkg) {
    if (pkg.mode === 'link') return pkg.source.root;
    insist(pkg.snapshot, pkg.filesRemoved ? '本地文件在回收区。请恢复文件后查看。' : '此工具仅有来源，下载后可预览内容',
      409, pkg.filesRemoved ? 'files_removed' : 'reference_only');
    return this.objectPath(pkg.snapshot);
  }

  permitsFile(asset, pkg, key) {
    if (key === asset.cover) return true;
    if (pkg.mode === 'link' && pkg.source.selection && key !== pkg.source.selection) return false;
    return !asset.scope || key.startsWith(asset.scope + '/') || key === asset.file;
  }

  memberFileAllowed(asset, requested, actor, context) {
    if (!actor || actor.role === 'owner') return true;
    const peers = context.peers.get(asset.packageId) || [];
    return peers.every((other) => {
      if (other.id === asset.id) return true;
      const nested = other.scope && other.scope !== asset.scope && (!asset.scope || other.scope.startsWith(asset.scope + '/'));
      if (other.file !== requested && !(nested && requested.startsWith(other.scope + '/'))) return true;
      return visibleTo(other, actor) && this.usage.allowed(other, actor, context);
    });
  }

  async files(asset, options = {}) {
    const pkg = this.packageFor(asset);
    if (!pkg.snapshot && pkg.mode !== 'link') return [];
    const root = this.libraryRoot(pkg);
    const selection = pkg.source.selection;
    let files;
    if (selection) {
      files = [{ path: selection, size: (await stat(await existingChild(root, selection))).size }];
    } else {
      const scoped = asset.scope ? await existingChild(root, asset.scope) : root;
      files = (await directoryFiles(scoped, this.scanLimits(pkg))).map((item) =>
        asset.scope ? { ...item, path: asset.scope + '/' + item.path } : item);
    }
    const paired = new Map(files.map((file) => [file.path, file]));
    for (const [key, overlay] of Object.entries(asset.overlays)) {
      paired.set(key, { path: key, size: overlay.size, edited: true });
    }
    if (asset.cover && !paired.has(asset.cover) && options.includeCover !== false) {
      try {
        paired.set(asset.cover, { path: asset.cover, size: (await stat(await existingChild(root, asset.cover))).size });
      } catch {}
    }
    const context = options.actor && options.actor.role !== 'owner' ? this.usage.index() : null;
    return [...paired.values()].filter((file) => this.memberFileAllowed(asset, file.path, options.actor, context))
      .map((file) => ({ ...file, kind: displayKind(file.path) }));
  }

  async referenceFile(asset, key, actor) {
    const pkg = this.packageFor(asset);
    const requested = relativePath(key || asset.file);
    insist(this.permitsFile(asset, pkg, requested), '文件属于另一项资源', 403);
    if (actor && actor.role !== 'owner') insist(this.memberFileAllowed(asset, requested, actor, this.usage.index()),
      '当前客户端无权读取此包成员', 403, 'asset_denied');
    const overlay = asset.overlays[requested];
    const filepath = overlay
      ? await existingChild(join(this.store.root, 'edits'), safeId(overlay.id) + '.txt')
      : await existingChild(this.libraryRoot(pkg), requested);
    const details = await stat(filepath);
    insist(details.isFile(), '请选择文件');
    return { path: filepath, name: requested, size: details.size, kind: displayKind(requested), edited: Boolean(overlay) };
  }

  async editFile(id, input, actor, proposal) {
    const asset = this.asset(id, actor);
    checkRevision(asset, input.revision);
    const pkg = this.packageFor(asset);
    insist(pkg.mode !== 'link' && !asset.readonly, '该内容使用只读预览。', 409, 'read_only');
    const target = await this.referenceFile(asset, input.path);
    insist(target.kind === 'text' && typeof input.content === 'string', '只支持编辑文本文件');
    const bytes = Buffer.from(input.content, 'utf8');
    insist(bytes.byteLength <= MAX_TEXT_BYTES, '文件内容不能超过 1 MB', 413);
    const baseHash = asset.overlays[target.name]?.baseHash ?? await fileDigest(target.path);
    const key = newId('edit');
    await writeFile(join(this.store.root, 'edits', key + '.txt'), bytes, { flag: 'wx' });
    return this.store.tx(() => {
      const latest = this.asset(id, actor);
      checkRevision(latest, input.revision);
      latest.overlays[target.name] = { id: key, baseHash, size: bytes.byteLength };
      if (latest.authoring) latest.trusted = false;
      if (proposal) {
        latest.authoring = proposal.authoring;
        latest.description = proposal.description;
      }
      latest.updatedAt = now();
      latest.revision += 1;
      this.store.put('asset', id, latest);
      this.store.log('library', { action: 'file_edit', subject: latest.name, assetId: id, actor: actor.name, status: 'success' });
      return this.assetView(latest, pkg, actor);
    });
  }

  async openLocal(id, file, folder, actor) {
    const asset = this.asset(id, actor);
    const pkg = this.packageFor(asset);
    const reference = file || asset.file ? await this.referenceFile(asset, file || asset.file) : null;
    const directory = reference ? dirname(reference.path) : this.libraryRoot(pkg);
    if (process.platform !== 'win32') throw new AppError('系统打开操作需要 Windows');
    const windows = process.env.WINDIR || 'C:\\Windows';
    let executable = join(windows, 'explorer.exe');
    let argumentsList = [directory];
    if (!folder && reference) {
      if (reference.kind === 'text') {
        executable = join(windows, 'System32', 'notepad.exe');
        const viewer = join(this.store.root, 'previews', newId('view'));
        await mkdir(viewer, { recursive: true });
        const viewFile = join(viewer, safeFilename(posix.basename(reference.name), 'preview.txt'));
        await copyFile(reference.path, viewFile);
        argumentsList = [viewFile];
      } else {
        argumentsList = ['/select,' + reference.path];
      }
    }
    await new Promise((resolve, reject) => {
      const processHandle = spawn(executable, argumentsList, { detached: true, stdio: 'ignore', shell: false });
      processHandle.once('error', reject);
      processHandle.once('spawn', () => {
        processHandle.unref();
        resolve();
      });
    });
    return { opened: folder ? directory : reference?.path ?? directory };
  }
}
