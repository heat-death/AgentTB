import { placementPolicy } from './installations.mjs';
import { checkComponentGraph } from './components.mjs';
import { basename } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { TYPES, shelfById } from '../shared/catalog.mjs';
import { assetSubtypeOptions } from '../shared/asset-subtypes.mjs';
import { compatibilityFor } from '../shared/compatibility.mjs';
import { insist, known, label, record, safeId, textValue } from './errors.mjs';
import { directoryFiles, existingChild, MAX_PACKAGE_BYTES, packZip, relativePath, unpackZip, writeSnapshot } from './files.mjs';
import { acquisitionHosts, cleanRunner } from './catalog.mjs';
import { exampleArguments } from './authoring.mjs';
import { githubUpstream, parseGitHub } from './github.mjs';
import { compileGraph } from './flows.mjs';
import { newId, now } from './store.mjs';
import { reportProgress } from './progress.mjs';
import { assignShelf, memberKey, prepareShelfImport } from './custom-shelves.mjs';
import { projectFields, projectKey, projectUrl } from './projects.mjs';
import { exportBooks, prepareBooks, writeBookFiles } from './book-portable.mjs';
import { providerKey, usageSignature } from './usage.mjs';

const SCHEMA = 'agenttb-library-v1';

function bytesOf(input) {
  return Buffer.from(typeof input === 'string' ? input : JSON.stringify(input, null, 2), 'utf8');
}

function portableRunner(runner) {
  if (!runner) return null;
  if (runner.kind === 'builtin') return runner;
  const result = { ...runner };
  if (/[\\/]/.test(result.engine ?? '')) result.engine = '';
  if (result.env) {
    result.env = Object.fromEntries(Object.entries(result.env).filter(([, value]) => value.startsWith('env:')));
  }
  return result;
}

export async function exportLibrary(store, catalog, mode, actor) {
  const assets = store.list('asset').filter((entry) => !entry.archived);
  const flows = store.list('flow').filter((entry) => !entry.archived);
  const profiles = store.list('profile').filter((entry) => !entry.archived)
    .map(({ id, name, description, soulId, ruleIds, promptIds, toolIds, memoryIds, bookIds, purposes }) =>
      ({ id, name, description, soulId, ruleIds, promptIds, toolIds, memoryIds, bookIds, purposes }));
  const projects = store.list('project').filter((entry) => !entry.archived);
  const ids = new Set(assets.map((asset) => asset.packageId));
  const output = [];
  const packages = [];
  let length = 0;
  const add = (path, bytes) => {
    length += bytes.byteLength;
    insist(length <= MAX_PACKAGE_BYTES, '便携包超过 256 MB。较大的库可关闭软件后随程序移动整个 Library 目录。', 413, 'package_limit');
    output.push([path, bytes]);
  };
  const selected = store.list('package').filter((pkg) => ids.has(pkg.id));
  for (const pkg of selected) {
    reportProgress({ stage: '收集包内工具', subject: pkg.name, overall: { done: packages.length, total: selected.length, unit: 'items' } });
    const include = (pkg.snapshot || pkg.mode === 'link') && !(mode === 'references' && pkg.source.kind === 'github');
    const source = safeOrigin(pkg.source);
    const origins = assets.filter((asset) => asset.packageId === pkg.id).flatMap((asset) => asset.origins ?? []);
    const hosts = acquisitionHosts(pkg.source, origins);
    if (hosts.length) source.hosts = hosts;
    const snapshot = pkg.versions.find((entry) => entry.id === pkg.snapshot);
    if (include) {
      const folder = catalog.libraryRoot(pkg);
      const selection = pkg.source.selection;
      const files = selection ? [{ path: selection }] : await directoryFiles(folder);
      for (const file of files) {
        const filepath = await existingChild(folder, file.path);
        insist((await stat(filepath)).size + length <= MAX_PACKAGE_BYTES, '便携包超过 256 MB', 413, 'package_limit');
        add('content/' + pkg.id + '/' + file.path, await readFile(filepath));
      }
    }
    packages.push({
      id: pkg.id, name: pkg.name, source, ...(pkg.collection && {collection:pkg.collection,shelf:pkg.shelf,additionalShelves:pkg.additionalShelves}), version: pkg.version, linkedVersion: pkg.linkedVersion, type: pkg.type, description: pkg.description,
      ...(source.kind === 'github' ? { lockedVersion: catalog.packageView(pkg).lockedVersion, trackLatestRelease: pkg.trackLatestRelease === true } : {}),
      checksum: snapshot?.checksum ?? '',
      ...(include && snapshot?.upstreamUrl && { acquiredFrom: snapshot.upstreamUrl }),
      available: Boolean(include), mode: include ? 'copy' : 'reference',
    });
  }
  reportProgress({ stage: '收集本地修改和流程', subject: '', overall: null });
  const entries = [];
  const usageContext = catalog.usage.index();
  for (const item of assets) {
    const overlays = [];
    for (const [key, value] of Object.entries(item.overlays)) {
      const content = await readFile(await existingChild(store.root, 'edits/' + safeId(value.id) + '.txt'));
      add('edits/' + item.id + '/' + safeId(value.id) + '.txt', content);
      overlays.push({ path: key, id: value.id, size: content.byteLength, baseHash: value.baseHash });
    }
    entries.push({
      id: item.id, packageId: item.packageId, discoveryKey: item.discoveryKey, name: item.name, description: item.description,
      type: item.type, purposes: item.purposes, file: item.file, scope: item.scope, cover: item.cover,
      enabled: item.enabled, favorite: item.favorite, scopes: item.scopes, overlays, dependencies: item.dependencies,
      ...(item.optionalComponents?.length && {optionalComponents:item.optionalComponents}),
      ...(item.installPolicy && {installPolicy:item.installPolicy}),
      usageEvidence: catalog.usage.suggest(item, usageContext),
      ...(item.usageChoice && { usageChoice: item.usageChoice }), ...(item.usagePinned && { usagePinned: true }),
      runner: portableRunner(item.runner), connection: item.connection,
      subtype: item.subtype, subtypeTags: item.subtypeTags, readonly: item.readonly, compatibility: item.compatibility,
      ...(item.origins?.some((origin) => origin.host === 'feishu' && origin.mode === 'record') && { leads: discoveryLeads(item.origins) }),
      ...(item.authoring && { authoring: { by: item.authoring.by, exampleArgs: item.authoring.exampleArgs } }),
    });
  }
  const memory = await exportBooks(store,mode,add);
  const customShelves = store.list('customShelf').map(({id,collection,baseId,label,archived}) => ({id,collection,baseId,label,archived}));
  const portableIds = new Set(Object.entries({asset:assets,flow:flows,profile:profiles,book:memory.libraries||[],entry:memory.notes||[]})
    .flatMap(([kind, rows]) => rows.map((row) => memberKey(kind,row.id))));
  const shelfMembers = store.list('shelfMember').filter((m) => m.shelfId && portableIds.has(memberKey(m.kind,m.id)));
  add('manifest.json', bytesOf({ ...memory, ...(customShelves.length && { customShelves, shelfMembers }), format: SCHEMA, createdAt: now(), mode, packages, assets: entries,
    ...(profiles.length && { profiles }), ...(projects.length && { projects }),
    flows: flows.map(({ id, name, kind, description, purposes, nodes, edges, enabled, scopes }) => ({ id, name, kind, description, purposes, nodes, edges, enabled, scopes })) }));
  store.log('library', { action: 'export_library', subject: '便携工具包', actor: actor.name, status: 'success', count: entries.length });
  reportProgress({ stage: '压缩工具包' });
  return packZip(output);
}

function discoveryLeads(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((origin) => origin?.host === 'feishu' && origin.mode === 'record').slice(0, 100)
    .map((origin, index) => ({
      key: 'lead_' + index, host: 'feishu', hostName: '飞书 · Agent Workflow', scope: textValue(origin.scope, 500),
      path: '', installed: false, system: false, components: [], mode: 'record',
    }));
}

function safeOrigin(source) {
  if (source?.kind === 'web') return { kind: 'web', url: projectUrl(source.url) };
  if (source?.kind === 'github') {
    const next = parseGitHub(source.url, { path: source.path, ref: source.ref });
    next.key = [next.owner.toLowerCase(), next.repo.toLowerCase(), next.ref, next.path, next.releaseTag, next.releaseFile].join('|');
    return next;
  }
  const upstream = githubUpstream({ source: source || {} });
  const kind = ['seed', 'local', 'custom', 'harness', 'feishu'].includes(source?.kind) ? source.kind : 'custom';
  const hosts = kind === 'harness' && Array.isArray(source?.hosts) ? acquisitionHosts(source) : [];
  return { kind, ...(upstream ? { url: upstream.url } : {}), ...(hosts.length ? { hosts } : {}) };
}

export async function importLibrary(store, catalog, bytes, actor) {
  reportProgress({ stage: '检查并解压工具包' });
  const unpacked = new Map(unpackZip(bytes));
  const manifest = unpacked.get('manifest.json');
  insist(manifest && manifest.byteLength < 6 * 1024 * 1024, '文件缺少有效的 AgentTB 清单');
  let data;
  try {
    data = JSON.parse(Buffer.from(manifest).toString('utf8'));
  } catch {
    insist(false, '便携包清单不是有效 JSON');
  }
  insist(data?.format === SCHEMA && ['packages', 'assets', 'flows'].every((key) => Array.isArray(data[key]) && data[key].length <= 3000),
    '不支持该便携包版本或内容过多');

  function aliases(list, family, prefix) {
    const table = new Map();
    for (const item of list) {
      const id = safeId(item?.id);
      insist(!table.has(id), '便携包有重复标识');
      table.set(id, store.get(family, id) ? newId(prefix) : id);
    }
    return table;
  }
  const shelfPlan = prepareShelfImport(store,data.customShelves);
  const memory = prepareBooks(data,unpacked,aliases);
  const projectEntries = data.projects ?? [];
  insist(Array.isArray(projectEntries) && projectEntries.length <= 3000, '精选项目清单无效或内容过多');
  const projectIds = aliases(projectEntries, 'project', 'project');
  const profileEntries = data.profiles ?? [];
  insist(Array.isArray(profileEntries) && profileEntries.length <= 3000, '角色配置清单无效或内容过多');
  const profileIds = aliases(profileEntries, 'profile', 'profile');
  const packageIds = aliases(data.packages, 'package', 'pkg');
  const assetIds = aliases(data.assets, 'asset', 'tool');
  const flowIds = aliases(data.flows, 'flow', 'flow');
  const packageDocs = [];
  const assetDocs = [];
  const flowDocs = [];
  const snapshots = [];
  const pendingEdits = [];
  const date = now();

  for (const entry of data.packages) {
    const source = safeOrigin(entry.source);
    const name = label(entry.name, '来源名称');
    const pkg = catalog.createPackage(name, source, entry.available ? 'copy' : 'reference', {
      type: known(TYPES, entry.type) ? entry.type : '', description: textValue(entry.description),
    });
    if(entry.collection){
      const group=shelfPlan.taxonomy.groups.find(g=>g.id===entry.collection);
      const shelf=entry.shelf && (shelfPlan.ids.get(entry.shelf) || (Object.hasOwn(shelfById,entry.shelf) ? entry.shelf : ''));
      insist(group&&(!entry.shelf||group.shelves.some(s=>s.id===shelf)),'便携包的工具分类无效');
      pkg.collection=group.id;pkg.shelf=shelf||'';
      if(Array.isArray(entry.additionalShelves))pkg.additionalShelves=entry.additionalShelves.map(k=>shelfPlan.ids.get(k) || (Object.hasOwn(shelfById,k)?k:null)).filter(Boolean);
    }
    pkg.id = packageIds.get(entry.id);
    pkg.version = textValue(entry.version, 250);
    if (source.kind === 'github' && typeof entry.lockedVersion === 'string') {
      const locked = textValue(entry.lockedVersion, 250);
      pkg.lockedVersion = source.releaseTag || /^[a-f0-9]{40}$/i.test(locked) ? locked : '';
      pkg.trackLatestRelease = Boolean(source.releaseTag && entry.trackLatestRelease);
    }
    if (entry.available) {
      const prefix = 'content/' + entry.id + '/';
      const files = [...unpacked.entries()].filter(([name]) => name.startsWith(prefix))
        .map(([name, value]) => [name.slice(prefix.length), value]);
      insist(files.length, '便携包缺少 ' + name + ' 的文件');
      pkg.snapshot = newId('obj');
      const link = textValue(entry.linkedVersion, 250);
      if (source.kind !== 'github' && source.url && link && link === pkg.version) pkg.linkedVersion = link;
      const acquiredFrom = githubUpstream({ source: { url: textValue(entry.acquiredFrom, 2000) } })?.url;
      const upstreamUrl = acquiredFrom || (pkg.linkedVersion ? source.url : '');
      pkg.versions.push({ id: pkg.snapshot, version: pkg.version, time: date, checksum: textValue(entry.checksum, 80),
        ...(upstreamUrl && { upstreamUrl }) });
      snapshots.push([pkg.snapshot, files]);
    }
    packageDocs.push(pkg);
  }

  const pkgs = new Map(packageDocs.map((pkg) => [pkg.id, pkg]));
  for (const entry of data.assets) {
    const pkg = pkgs.get(packageIds.get(entry.packageId));
    insist(pkg && known(TYPES, entry.type), '工具的来源或类型无效');
    const asset = catalog.newAsset(pkg, {
      name: entry.name, type: entry.type, description: entry.description, purposes: entry.purposes,
      file: entry.file, scope: entry.scope, cover: entry.cover, discoveryKey: textValue(entry.discoveryKey, 560),
    }, { id: assetIds.get(entry.id), favorite: entry.favorite });
    asset.enabled = entry.enabled !== false;
    if (assetSubtypeOptions(entry.type).some((item) => item.value === entry.subtype) || entry.type === 'skill' && entry.subtype === 'playbook') asset.subtype = entry.subtype;
    if (Array.isArray(entry.subtypeTags)) asset.subtypeTags = [...new Set(entry.subtypeTags.filter((tag) =>
      assetSubtypeOptions(asset.type).some((row) => row.value === tag)))];
    if (entry.readonly === true) asset.readonly = true;
    const leads = discoveryLeads(entry.leads);
    if (leads.length) asset.origins = leads;
    if (record(entry.authoring) && entry.type === 'script') {
      const by = textValue(entry.authoring.by, 140);
      if (by) asset.authoring = { by,
        exampleArgs: entry.authoring.exampleArgs === undefined ? undefined : exampleArguments(entry.authoring.exampleArgs) };
    }
    if (record(entry.compatibility)) asset.compatibility = compatibilityFor(entry);
    asset.scopes = Array.isArray(entry.scopes) ? [...new Set(entry.scopes.map((id) => safeId(id)))].slice(0, 100) : (asset.subtype === 'memory' || asset.subtypeTags?.includes('memory')) ? [] : null;
    asset.dependencies = Array.isArray(entry.dependencies) ? entry.dependencies.map((id) => assetIds.get(id)).filter(Boolean).slice(0, 20) : [];
    if (entry.installPolicy) asset.installPolicy=placementPolicy(entry.installPolicy);
    if (Array.isArray(entry.optionalComponents)) asset.optionalComponents = [...new Set(entry.optionalComponents.map(id=>assetIds.get(id)).filter(id=>id && !asset.dependencies.includes(id)))].slice(0,128);
    if (record(entry.connection) && entry.type === 'connection') {
      asset.connection = { baseUrl: textValue(entry.connection.baseUrl, 2000), tokenEnv: textValue(entry.connection.tokenEnv, 100) };
    }
    if (record(entry.runner)) {
      const runner = { ...entry.runner };
      if (runner.connectionId) runner.connectionId = assetIds.get(runner.connectionId) ?? '';
      if (String(runner.engine ?? '').startsWith('asset:')) {
        const dependency = assetIds.get(runner.engine.slice(6));
        runner.engine = dependency ? 'asset:' + dependency : '';
      }
      try {
        asset.runner = runner.kind === 'builtin' && ['normalize', 'json', 'brief'].includes(runner.name)
          ? { kind: 'builtin', name: runner.name } : cleanRunner(runner);
        asset.trusted = asset.runner?.kind === 'builtin';
      } catch {
        asset.runner = null;
      }
    }
    const remap = (key) => key.startsWith('flow:') ? flowIds.has(key.slice(5)) && 'flow:' + flowIds.get(key.slice(5)) : assetIds.get(key);
    if (entry.usageEvidence !== undefined) {
      const evidence = entry.usageEvidence;
      insist(record(evidence) && ['independent','dependent','unknown'].includes(evidence.mode) &&
        Array.isArray(evidence.providers) && evidence.providers.length <= 100, '使用方式依据无效');
      const mapped = [...new Set(evidence.providers.map(providerKey).map(remap).filter(Boolean))];
      asset.usageEvidence = { mode: evidence.mode, reason: textValue(evidence.reason, 400), providers: mapped,
        ...(/^[a-f0-9]{64}$/.test(evidence.declaration || '') && { declaration: evidence.declaration }),
        requireAll: evidence.requireAll === true, missingRequired: evidence.missingRequired === true ||
          evidence.mode === 'dependent' && mapped.length < evidence.providers.length && (evidence.requireAll === true || !mapped.length) };
    }
    if (entry.usageChoice !== undefined) {
      const choice = entry.usageChoice;
      insist(record(choice) && ['independent','dependent','unknown'].includes(choice.mode) &&
        Array.isArray(choice.providers) && choice.providers.length <= 100, '条目的独立性记录无效');
      let basis = '';
      try {
        const [mode, keys] = JSON.parse(choice.basis);
        if (Array.isArray(keys)) basis = usageSignature({ mode, providers: keys.map(providerKey).map(remap).filter(Boolean) });
      } catch { /* Early packets can lack the original automatic judgement. */ }
      asset.usageChoice = { mode: choice.mode, reason: textValue(choice.reason, 400), basis,
        providers: [...new Set(choice.providers.map(providerKey).map(remap).filter(Boolean))] };
    }
    if (entry.usagePinned === true) asset.usagePinned = true;
    if (Array.isArray(entry.overlays)) {
      for (const overlay of entry.overlays) {
        const key = relativePath(overlay.path);
        const from = unpacked.get('edits/' + entry.id + '/' + safeId(overlay.id) + '.txt');
        insist(from && from.byteLength <= 1024 * 1024, '便携包中的本地编辑文件缺失或过大');
        const id = newId('edit');
        asset.overlays[key] = { id, size: from.byteLength, baseHash: textValue(overlay.baseHash, 90) };
        pendingEdits.push([id + '.txt', from]);
      }
    }
    assetDocs.push(asset);
  }

  for (const entry of data.flows) {
    const compiled = compileGraph(entry);
    const nodes = [...compiled.nodes.values()];
    for (const node of nodes) {
      if (node.config.assetId) node.config.assetId = assetIds.get(node.config.assetId) ?? node.config.assetId;
      if (node.config.flowId) {
        node.config.flowId = flowIds.get(node.config.flowId) ?? node.config.flowId;
        node.config.version = '';
      }
    }
    flowDocs.push({
      id: flowIds.get(entry.id), name: label(entry.name, '流程名称'), description: textValue(entry.description),
      kind: entry.kind === 'workflow' ? 'workflow' : 'tools',
      purposes: Array.isArray(entry.purposes) ? entry.purposes.filter((tag) => typeof tag === 'string').slice(0, 12) : ['development'],
      nodes, edges: compiled.edges, revision: 1, createdAt: date, updatedAt: date, updatedBy: actor.name,
      enabled: entry.enabled !== false, scopes: Array.isArray(entry.scopes) ? entry.scopes.map((id) => safeId(id)).slice(0, 100) : null,
      archived: false, source: 'bundle',
    });
  }
  // Restore references using this import's IDs. Device-specific Harness grants are assigned in the destination library.
  const mapped = (value) => Array.isArray(value)
    ? [...new Set(value.slice(0, 100).map((id) => assetIds.get(safeId(id))).filter(Boolean))] : [];
  const profileDocs = profileEntries.map((entry) => ({
    id: profileIds.get(entry.id), name: label(entry.name, '角色名称'), description: textValue(entry.description),
    soulId: entry.soulId ? assetIds.get(safeId(entry.soulId)) ?? null : null,
    ruleIds: mapped(entry.ruleIds), promptIds: mapped(entry.promptIds), toolIds: mapped(entry.toolIds),
    memoryIds: mapped(entry.memoryIds), bookIds: Array.isArray(entry.bookIds) ? entry.bookIds.map((id) => memory.ids.get(id)).filter(Boolean) : [],
    purposes: Array.isArray(entry.purposes) ? entry.purposes.map((p) => label(p,'用途',36)) : [], harnessIds: [], archived: false, revision: 1, createdAt: date, updatedAt: date,
  }));
  const projectDocs = projectEntries.map((entry) => ({
    ...projectFields(entry), id: projectIds.get(entry.id), archived: false, revision: 1, createdAt: date, updatedAt: date,
    assetIds: Array.isArray(entry.assetIds) ? [...new Set(entry.assetIds.map((id) => assetIds.get(safeId(id))).filter(Boolean))] : [],
  }));
  const references = { asset:assetIds, flow:flowIds, profile:profileIds, book:memory.ids, entry:memory.entryIds };
  insist(Array.isArray(data.shelfMembers ?? []),'小类成员清单无效');
  const seenMembers = new Set();
  const assignments = (data.shelfMembers || []).map((m) => {
    insist(record(m) && Object.hasOwn(references,m.kind),'未知的小类成员类型');
    const id = references[m.kind].get(safeId(m.id));
    const shelfId = shelfPlan.ids.get(safeId(m.shelfId));
    const key = memberKey(m.kind,id);
    insist(id && shelfId && !seenMembers.has(key),'小类成员重复或缺少对应的条目和小类');
    seenMembers.add(key);
    return {kind:m.kind,id,shelfId};
  });
  insist(assetDocs.every((asset) => asset.type !== 'resource' || seenMembers.has(memberKey('asset',asset.id))), '通用文件缺少小类归属');
  let written = 0;
  const componentMap = new Map(assetDocs.map(asset=>[asset.id,asset]));
  for (const asset of assetDocs) if (asset.optionalComponents?.length) checkComponentGraph(asset,componentMap);
  await writeBookFiles(store,memory);
  const total = snapshots.length + pendingEdits.length;
  reportProgress({ overall: { done: 0, total, unit: 'items' } });
  for (const [id, files] of snapshots) {
    await writeSnapshot(catalog.objectPath(id), files);
    reportProgress({ overall: { done: ++written, total, unit: 'items' } });
  }
  for (const [key, value] of pendingEdits) {
    await writeSnapshot(store.root, [['edits/' + key, value]]);
    reportProgress({ overall: { done: ++written, total, unit: 'items' } });
  }
  reportProgress({ stage: '登记已导入的工具和流程' });
  return store.tx(() => {
    shelfPlan.commit();
    for (const pkg of packageDocs) {
      insist(!store.get('package', pkg.id), '库在导入时发生了变动，请重试', 409, 'revision_conflict');
      store.put('package', pkg.id, pkg);
    }
    for (const asset of assetDocs) store.put('asset', asset.id, asset);
    for (const flow of flowDocs) {
      store.put('flow', flow.id, flow);
      store.put('flowRevision', flow.id + ':1', flow);
    }
    for (const book of memory.books) { insist(!store.get('memoryBook',book.id),'导入的资料库已存在',409); store.put('memoryBook',book.id,book); }
    for (const entry of memory.entries) { insist(!store.get('memoryEntry',entry.id),'导入的记忆已存在',409); store.put('memoryEntry',entry.id,entry); }
    for (const profile of profileDocs) {
      insist(!store.get('profile', profile.id), '库在导入角色时发生变动，请重试', 409, 'revision_conflict');
      store.put('profile', profile.id, profile);
    }
    for (const m of assignments) assignShelf(store,m.shelfId,m.kind,m.id,{restoring:true,taxonomy:shelfPlan.taxonomy});
    // Reimporting the same bookmark retains the destination's edited metadata and adds new asset links.
    for (const project of projectDocs) {
      const keys = new Set([project.url, ...project.links].map(projectKey));
      const matches = store.list('project').filter((p) => !p.archived && [p.url, ...p.links].some((u) => keys.has(projectKey(u))));
      insist(matches.length <= 1, '同一收藏的不同网址已分别关联到多个本机项目，请先核对链接', 409, 'project_duplicate');
      const prior = matches[0];
      if (prior) store.put('project', prior.id, { ...prior, revision: prior.revision + 1, updatedAt: date,
        links: [...new Set([...prior.links, project.url, ...project.links])].filter((u) => projectKey(u) !== projectKey(prior.url)),
        assetIds: [...new Set([...prior.assetIds, ...project.assetIds])] });
      else store.put('project', project.id, project);
    }
    store.log('library', { action: 'import_library', subject: '便携工具包', actor: actor.name, status: 'success', count: assetDocs.length });
    return { assets: assetDocs.length, flows: flowDocs.length, packages: packageDocs.length,
      ...(profileDocs.length && { profiles: profileDocs.length }), ...(projectDocs.length && { projects: projectDocs.length }), ...(memory.books.length && { books: memory.books.length, entries: memory.entries.length }) };
  });
}

export async function readLocalBundle(path) {
  insist(typeof path === 'string' && basename(path).toLowerCase().endsWith('.zip'), '请选择 AgentTB 导出的 ZIP 文件');
  const info = await stat(path);
  insist(info.isFile() && info.size <= MAX_PACKAGE_BYTES, '便携包文件过大', 413, 'package_limit');
  return readFile(path);
}
