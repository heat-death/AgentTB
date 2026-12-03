import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { assignShelf, memberships, saveShelf } from './custom-shelves.mjs';
import { LibraryDirectory } from './library-directory.mjs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { Store, newId, now } from './store.mjs';
import { Catalog } from './catalog.mjs';
import { githubUpstream } from './github.mjs';
import { listDirectTools, runDirectTool } from './direct-tools.mjs';
import { componentDeclarations } from './components.mjs';
import { Installations } from './installations.mjs';
import { codexEntryStatus, enableCodexEntry } from './codex-entry.mjs';
import { browseCatalog } from './agent-catalog.mjs';
import { compactDiscovery } from './discovery.mjs';
import { authoringGuide } from './authoring.mjs';
import { Runtime } from './runtime.mjs';
import { Flows } from './flows.mjs';
import { AgentProfiles } from './profiles.mjs';
import { MemoryBooks } from './memory-books.mjs';
import { Projects } from './projects.mjs';
import { WorkflowWorkers } from './workers.mjs';
import { WorkerConnections } from './workflow-worker-connections.mjs';
import { runWorkflowModel } from './workflow-model.mjs';
import { WorkflowSchedules } from './workflow-schedule.mjs';
import { Harnesses } from './harness.mjs';
import { NativeSoftware } from './software.mjs';
import { AssetRemovals } from './asset-removal.mjs';
import { assetRelations } from './asset-relations.mjs';
import { OWNER, seedLibrary } from './seed.mjs';
import { exportLibrary, importLibrary, readLocalBundle } from './bundle.mjs';
import { AppError, cleanError, insist, record, safeId } from './errors.mjs';
import { existingChild, MAX_PACKAGE_BYTES, mediaType, previewText } from './files.mjs';
import { VERSION } from '../shared/catalog.mjs';
import { operationLabel } from '../shared/operations.mjs';
import { SOURCE_BATCH_ACTIONS, sourceBatchBlock } from '../shared/source-batch.mjs';
import { Operations, reportProgress } from './progress.mjs';

const COOKIE = 'agenttb_session';
const JSON_LIMIT = 2 * 1024 * 1024;
// Browsers and Node fetch reject these TCP ports, including on loopback (Fetch Standard, port blocking).
const blockedPorts=new Set([1,7,9,11,13,15,17,19,20,21,22,23,25,37,42,43,53,69,77,79,87,95,101,102,103,104,109,110,111,113,115,117,119,123,135,137,139,143,161,179,389,427,465,512,513,514,515,526,530,531,532,540,548,554,556,563,587,601,636,989,990,993,995,1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080]);
const STATUS_HEADERS = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "font-src 'self'; connect-src 'self'; media-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function sameKey(left, right) {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function respondJson(response, value, status = 200) {
  const body = JSON.stringify(value ?? null);
  response.writeHead(status, { ...STATUS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  response.end(body);
}

async function streamBytes(request, maximum) {
  insist(Number(request.headers['content-length'] ?? 0) <= maximum, '请求数据过大', 413, 'body_limit');
  const chunks = [];
  let total = 0;
  const declared = Number(request.headers['content-length']) || null;
  reportProgress({ stage: '接收请求', done: 0, total: declared, unit: 'bytes' });
  for await (const chunk of request) {
    total += chunk.length;
    reportProgress({ done: total });
    insist(total <= maximum, '请求数据过大', 413, 'body_limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function jsonBody(request, limit = JSON_LIMIT) {
  insist(request.headers['content-type']?.split(';')[0] === 'application/json', '请提交 JSON 内容', 415);
  const body = await streamBytes(request, limit);
  let value;
  try {
    value = JSON.parse(body.toString('utf8') || '{}');
  } catch {
    throw new AppError('请求内容不是有效 JSON');
  }
  insist(record(value), '请提交 JSON 对象');
  return value;
}

function fileDisposition(filename) {
  return "attachment; filename*=UTF-8''" + encodeURIComponent(basename(filename)).replaceAll("'", '%27');
}

async function sendFile(request, response, path, mime, headers = {}) {
  const details = await stat(path);
  insist(details.isFile(), '文件不可用', 404);
  const full = details.size;
  let start = 0;
  let end = full - 1;
  let status = 200;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || !full || (!match[1] && !match[2])) {
      response.writeHead(416, { 'Content-Range': 'bytes */' + full });
      response.end();
      return;
    }
    if (!match[1]) start = Math.max(0, full - Number(match[2]));
    else {
      start = Number(match[1]);
      end = match[2] ? Math.min(end, Number(match[2])) : end;
    }
    if (start > end || start >= full) {
      response.writeHead(416, { 'Content-Range': 'bytes */' + full });
      response.end();
      return;
    }
    status = 206;
  }
  response.writeHead(status, {
    ...STATUS_HEADERS, ...headers, 'Content-Type': mime, 'Accept-Ranges': 'bytes',
    'Content-Length': status === 206 ? end - start + 1 : full,
    ...(status === 206 ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + full } : {}),
  });
  if (request.method === 'HEAD' || !full) {
    response.end();
    return;
  }
  const stream = createReadStream(path, status === 206 ? { start, end } : {});
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

function authCookie(key) {
  return COOKIE + '=' + key + '; HttpOnly; SameSite=Strict; Path=/';
}

function allowOwner(actor) {
  insist(actor.role === 'owner', '该操作需要本地所有者', 403, 'owner_required');
}

export async function createApp(options) {
  const store = new Store(options.data);
  const catalog = new Catalog(store, options.github);
  const directory = new LibraryDirectory(store,catalog);
  let directoryTimer;
  const updateDirectory = () => {
    if (shuttingDown || !options.catalogDirectory && !directory.ready) return;
    clearTimeout(directoryTimer);
    directoryTimer = setTimeout(() => directory.sync().catch((e) => console.error('工具目录', e.message)), 250).unref();
  };
  const books = new MemoryBooks(store);
  const profiles = new AgentProfiles(store, catalog, books);
  const projects = new Projects(store, catalog);
  const operations = new Operations();
  const runtime = new Runtime(store, catalog, options.fetcher);
  const workers = new WorkflowWorkers(store);
  const flows = new Flows(store, runtime, {
    model: (config, actor, context) => runWorkflowModel(catalog, runtime, config, actor, context),
    harness: (config, actor, context) => {
      const connection = (actor.role === 'owner' || actor.id === config.hostId) && workerConnections.status(config.hostId);
      insist(!connection || connection.ready, connection?.error || '此 Harness 已暂停，请先恢复接入', 409, 'worker_paused');
      return workers.dispatch(config, actor, context);
    }
  });
  const schedules = new WorkflowSchedules(store, flows);
  const harnesses = new Harnesses(store, catalog);
  const workerConnections = new WorkerConnections(store, harnesses, workers);
  const software = new NativeSoftware(store, catalog, harnesses, options.locations, options);
  const skillShares = software.shares;
  const installations=new Installations(store,catalog,software);
  const removals = new AssetRemovals(store, catalog, harnesses, skillShares, runtime);
  removals.recoverInterrupted();
  catalog.onPackageChanged = async (packageId) => { await skillShares.refresh({ packageId }); updateDirectory(); };
  const key = options.key || randomBytes(32).toString('base64url');
  const publicRoot = resolve(options.publicRoot);
  let shuttingDown = false;
  let pollInProgress = false;
  let syncInProgress = false;
  let timer;

  if (options.seed !== false) await seedLibrary(store, catalog, flows, publicRoot);
  catalog.usage.remember();
  await skillShares.refresh();
  await workerConnections.restore();

  function authenticate(request) {
    const auth = /^Bearer ([A-Za-z0-9_=-]{10,140})$/.exec(request.headers.authorization ?? '');
    if (auth) {
      const id = request.headers['x-agenttb-client'];
      if (!id && sameKey(auth[1], key)) return OWNER;
      if (typeof id === 'string') {
        const actor = harnesses.actor(id, auth[1]);
        if (actor) return actor;
      }
    }
    const cookie = String(request.headers.cookie ?? '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith(COOKIE + '='));
    if (cookie && sameKey(cookie.slice(COOKIE.length + 1), key)) return OWNER;
    throw new AppError('请启动 AgentTB 或检查客户端接入配置', 401, 'authentication_required');
  }

  function originOf() {
    return 'http://127.0.0.1:' + server.address()?.port;
  }

  function authorization(request) {
    const host = request.headers.host;
    const port = server.address()?.port;
    insist(host === '127.0.0.1:' + port || host === 'localhost:' + port, '仅接受本机回环地址', 403, 'invalid_host');
    const origin = request.headers.origin;
    const validOrigin = origin === originOf() || origin === 'http://localhost:' + port;
    insist((!origin || validOrigin) && request.headers['sec-fetch-site'] !== 'cross-site',
      '请从 AgentTB 本地页面发起请求', 403, 'invalid_origin');
  }

  async function updateAll(action, actor, onlyAuto = false, selectedIds) {
    catalog.network();
    const results = [];
    const resolutions = new Map();
    const active = () => new Set(store.list('asset').filter((item) => !item.archived).map((item) => item.packageId));
    const activeSources = active();
    const packages = selectedIds ? selectedIds.map((id) => store.get('package', id) ?? { id, name: id }) :
      store.list('package').filter((entry) => activeSources.has(entry.id) &&
        (!entry.filesRemoved || entry.snapshot) && githubUpstream(entry) && (!onlyAuto || entry.autoUpdate));
    const overall = () => ({ done: results.length, total: packages.length, unit: 'items' });
    function blockReason(id) {
      if (!selectedIds) return '';
      const pkg = store.get('package', id);
      return pkg && active().has(id) ? sourceBatchBlock(catalog.packageView(pkg), action) : '来源已归档或无法访问。';
    }
    for (const { id, name } of packages) {
      reportProgress({ stage: action === 'download' ? '准备下载锁定版本' : '检查版本', subject: name, overall: overall() });
      try {
        const reason = blockReason(id);
        if (reason) {
          results.push({ id, name, status: 'skipped', reason });
        } else if (action === 'download') {
          const applied = await catalog.applyPackage(id, actor, { restore: true });
          results.push({ id, name, status: applied.reused ? 'current' : 'downloaded', source: applied.source });
        } else {
          const latest = await catalog.checkPackage(id, actor, resolutions);
          const canApply = latest.pendingVersion && latest.canApplyUpstream && !latest.needsUpstreamAdoption && !latest.pinned;
          const blocked = action === 'apply' && blockReason(id);
          if (blocked) {
            results.push({ id, name, status: 'skipped', reason: blocked, source: latest });
          } else if (action === 'apply' && canApply) {
            const applied = await catalog.applyPackage(id, actor);
            results.push({ id, name, status: 'updated', source: applied.source });
          } else {
            results.push({ id, name, status: latest.pendingVersion ? 'available' : 'current', source: latest });
          }
        }
      } catch (error) {
        const problem = cleanError(error);
        results.push({ id, name, status: 'failed', error: problem.message, code: problem.code, details: problem.details });
      }
      reportProgress({ overall: overall() });
    }
    return results;
  }

  function githubSchedule() {
    const cfg = store.settings();
    const run = store.get('settings', 'background') || {};
    const scheduled = options.background !== false && !cfg.offline && cfg.updateMode !== 'manual';
    const deadline = Date.parse(run.lastRun || '') + cfg.updateInterval * 60_000;
    const due = scheduled && !pollInProgress ? Math.max(Date.now(), deadline || 0) : 0;
    return { scheduled, running: pollInProgress, offline: cfg.offline, mode: cfg.updateMode, scope: cfg.updateScope,
      nextAt: due ? new Date(due).toISOString() : '', ...run };
  }

  async function background() {
    if (shuttingDown) return;
    if (directory.ready && directory.stamp !== store.catalogStamp) updateDirectory();
    schedules.tick();
    const cfg = store.settings();
    if (!pollInProgress && !cfg.offline && cfg.updateMode !== 'manual') {
      const latest = store.get('settings', 'background')?.lastRun || '';
      if (!latest || Date.now() - Date.parse(latest) >= cfg.updateInterval * 60_000) {
        pollInProgress = true;
        const lastRun = now();
        store.put('settings', 'background', { lastRun });
        const actor = { ...OWNER, name: '自动检查' };
        operations.run({ actor, label: '定时 GitHub 更新' }, () =>
          updateAll(cfg.updateMode === 'apply' ? 'apply' : 'check', actor, cfg.updateScope !== 'all'))
          .then((results) => {
            store.put('settings', 'background', {
              lastRun, finishedAt: now(), checked: results.length,
              updated: results.filter(({ status }) => status === 'updated').length,
              available: results.filter(({ status }) => status === 'available').length,
              failed: results.filter(({ status }) => status === 'failed').length,
            });
          })
          .catch((error) => store.put('settings', 'background', { lastRun, finishedAt: now(), error: cleanError(error).message }))
          .finally(() => { pollInProgress = false; });
      }
    }
    if (!syncInProgress && cfg.autoSync) {
      syncInProgress = true;
      try {
        for (const profile of harnesses.list().filter((profile) => profile.autoSync)) {
          const plan = await harnesses.plan(profile.id).catch(() => null);
          if (plan?.actions.some((item) => ['add', 'update', 'detach'].includes(item.action))) {
            const actor = { ...OWNER, name: '本地自动同步' };
            await operations.run({ actor, label: '自动同步工具' }, () => harnesses.publish(profile.id, actor)).catch(() => {});
          }
        }
      } finally {
        syncInProgress = false;
      }
    }
  }

  async function handleAsset(request, response, route, search, actor) {
    const [id, action] = route;
    const { method } = request;
    if (!id && method === 'GET') return catalog.list({
      q: search.get('q'), type: search.get('type'), shelf:search.get('shelf'), purpose: search.get('purpose'), usage: search.get('usage'), archived: search.get('archived') === 'true',
      filesRemoved: search.get('filesRemoved') === 'true',
    }, actor);
    if (!id && method === 'POST') {
      allowOwner(actor);
      return catalog.create(await jsonBody(request), actor);
    }
    if (id === 'proposals' && !action && method === 'POST') return catalog.proposeScript(await jsonBody(request), actor);
    if (action === 'proposal' && method === 'PUT') return catalog.reviseScript(id, await jsonBody(request), actor);
    if (!action && method === 'GET') return catalog.assetView(catalog.asset(id, actor), undefined, actor);
    if (!action && method === 'PATCH') {
      allowOwner(actor);
      const updated = catalog.update(id, await jsonBody(request), actor);
      await skillShares.refresh({ assetId: id });
      return updated;
    }
    if (action === 'placement' || action === 'install-plan' || action === 'install-apply' || action === 'forget-location') {
      allowOwner(actor);
      const asset=catalog.asset(id,actor);
      if(action==='placement' && method==='GET') return installations.describe(asset);
      if(method==='POST'){
        const body=await jsonBody(request);
        if(action==='install-plan') return installations.plan(asset,body);
        if(action==='install-apply') return installations.apply(id,body,actor);
        if(action==='forget-location') return installations.forget(asset,body.id);
      }
      throw new AppError('安装位置操作不存在',404,'not_found');
    }
    if(action==='component-declarations' && method==='POST'){
      allowOwner(actor);return componentDeclarations(catalog,catalog.asset(id,actor));
    }
    if (action === 'relations' && method === 'GET') {
      allowOwner(actor);
      return assetRelations(store, catalog, skillShares, catalog.asset(id, actor));
    }
    if (action === 'removal' || action === 'restore-files') {
      allowOwner(actor);
      if (action === 'removal' && method === 'GET') return removals.plan(id, actor);
      if (action === 'removal' && method === 'POST') return removals.remove(id, await jsonBody(request), actor);
      if (action === 'restore-files' && method === 'POST') return removals.restore(id, await jsonBody(request), actor);
    }
    if (['codex-share', 'claude-share', 'deepseek-share'].includes(action)) {
      const share = skillShares.hosts.get(action.split('-')[0]);
      allowOwner(actor);
      if (method === 'GET') return share.status(id);
      if (method === 'POST') return share.publish(id, await jsonBody(request), actor);
      if (method === 'DELETE') return share.detach(id);
    }
    if (action === 'download' && method === 'POST') return software.download(id, actor);
    if (action === 'install' && method === 'POST') {
      const body = await jsonBody(request);
      const host = actor.role === 'owner' ? body.host : actor.id.startsWith('app_') ? actor.id.slice(4) : '';
      return software.install(host, id, actor);
    }
    if (action === 'run' && method === 'POST') {
      const input=await jsonBody(request);
      if(input.project!==undefined)insist(typeof input.project==='string' && input.project.length<=1400 && isAbsolute(input.project),'项目需要绝对路径');
      return {result:await runtime.run(id,input.args,actor,input.project?{project:input.project}:{})};
    }
    if (action === 'read' && method === 'POST') return { result: await runtime.read(id, await jsonBody(request), actor) };
    const asset = catalog.asset(id, actor);
    if (action === 'readiness' && method === 'GET') return runtime.readiness(id, actor, search.get('project')||'');
    if (action === 'files' && method === 'GET') return catalog.files(asset, { actor });
    if (action === 'text' && method === 'GET') {
      const file = await catalog.referenceFile(asset, search.get('path'), actor);
      return { name: file.name, content: await previewText(file.path, file.name), edited: file.edited };
    }
    if (action === 'text' && method === 'PUT') {
      allowOwner(actor);
      const edited = await catalog.editFile(id, await jsonBody(request), actor);
      catalog.usage.remember();
      await skillShares.refresh({ assetId: id });
      return edited;
    }
    if (action === 'raw' && ['GET', 'HEAD'].includes(method)) {
      const file = await catalog.referenceFile(asset, search.get('path'), actor);
      const type = mediaType(file.name);
      if (search.get('view') === 'card' && (file.kind !== 'image' || file.size > 4 * 1024 * 1024)) {
        response.writeHead(204, STATUS_HEADERS);
        response.end();
        return;
      }
      const download = type === 'application/octet-stream' || search.get('download') === 'true';
      await sendFile(request, response, file.path, type, download ? { 'Content-Disposition': fileDisposition(file.name) } : {});
      return;
    }
    if (action === 'open' && method === 'POST') {
      allowOwner(actor);
      const body = await jsonBody(request);
      return catalog.openLocal(id, body.path, body.folder, actor);
    }
    throw new AppError('资源操作不存在', 404, 'not_found');
  }

  async function handleSource(request, route, actor, search) {
    allowOwner(actor);
    const [id, action] = route;
    if (!id && request.method === 'GET') return catalog.listSources();
    if (id && action === 'package-info' && request.method === 'GET') {
      return catalog.packageInfo(id, search.get('version') || 'latest');
    }
    if (id && !action && request.method === 'PATCH') {
      return catalog.setPackageAuto(id, (await jsonBody(request)).autoUpdate);
    }
    if (id && request.method === 'POST') {
      if (action === 'upstream') return catalog.setPackageUpstream(id, await jsonBody(request), actor);
      if (action === 'check') return catalog.checkPackage(id, actor);
      if (action === 'compare') return catalog.comparePackage(id);
      if (action === 'apply') return catalog.applyPackage(id, actor, await jsonBody(request));
      if (action === 'pin') return catalog.setPackagePin(id, (await jsonBody(request)).pinned);
      if (action === 'latest') return catalog.applyPackage(id, actor, { conflict: (await jsonBody(request)).conflict, latest: true });
      if (action === 'restore') {
        const options = request.headers['content-type'] ? await jsonBody(request) : {};
        return catalog.applyPackage(id, actor, { conflict: options.conflict, restore: true });
      }
      if (action === 'rollback') {
        const result = catalog.rollback(id, (await jsonBody(request)).snapshot, actor);
        await skillShares.refresh({ packageId: id });
        return result;
      }
    }
    throw new AppError('来源操作不存在', 404, 'not_found');
  }

  async function handleFlow(request, route, search, actor) {
    const [id, action, nodeId] = route;
    if (!id && request.method === 'GET') return flows.list(actor, search.get('archived') === 'true');
    if (!id && request.method === 'POST') return flows.save(await jsonBody(request), actor);
    if (id === 'validate' && request.method === 'POST') return flows.validate(await jsonBody(request), actor);
    if (!action && request.method === 'GET') return flows.get(id, actor);
    if (!action && request.method === 'PUT') return flows.save(await jsonBody(request), actor, { id });
    if (action === 'permissions' && request.method === 'PATCH') {
      const flow = flows.permissions(id, await jsonBody(request), actor);
      if (flow.archived) schedules.pauseArchived(id);
      return flow;
    }
    if (action === 'history' && request.method === 'GET') return flows.history(id, actor);
    if (action === 'revision' && request.method === 'GET') {
      flows.get(id, actor);
      const revision = Number(search.get('version'));
      insist(Number.isInteger(revision) && revision > 0, '请选择有效的流程版本');
      return store.require('flowRevision', id + ':' + revision, '找不到该历史版本');
    }
    if (action === 'restore' && request.method === 'POST') return flows.restore(id, await jsonBody(request), actor);
    if (action === 'run' && request.method === 'POST') return flows.start(id, (await jsonBody(request)).inputs ?? {}, actor);
    if (action === 'schedule' && request.method === 'GET') return schedules.get(id, actor, nodeId);
    if (action === 'schedule' && request.method === 'PATCH') return schedules.save(id, await jsonBody(request), actor, undefined, nodeId);
    throw new AppError('流程操作不存在', 404, 'not_found');
  }

  async function handleProfile(request, route, search, actor) {
    const [id, action] = route;
    if (request.method === 'GET' && route.length <= 2) {
      if (!id) return profiles.list(actor, search.get('archived') === 'true');
      if (!action) return profiles.get(id, actor);
      if (action === 'context') return profiles.context(id, actor, search);
    }
    if ((!id && request.method === 'POST') || (id && !action && request.method === 'PATCH')) {
      allowOwner(actor);
      return profiles.save(await jsonBody(request), actor, id);
    }
    throw new AppError('角色配置操作不存在', 404, 'not_found');
  }

  async function handleHarness(request, route, actor) {
    allowOwner(actor);
    const [id, action] = route;
    if (id === 'detect' && request.method === 'GET') return harnesses.detect();
    if (id === 'author' && !action && request.method === 'POST') {
      const { name, customShelfId } = await jsonBody(request);
      insist(options.locations?.node && options.locations?.bridge, '无法定位本机接入程序', 409);
      const profile = harnesses.save({ name, kind: 'workflow-author', customShelfId }, actor);
      const token = harnesses.issueKey(profile.id);
      return { ...token, ...harnesses.snippets(token, options.locations, true) };
    }
    if (!id && request.method === 'GET') return harnesses.list();
    if (!id && request.method === 'POST') return harnesses.save(await jsonBody(request), actor);
    if (id && !action && request.method === 'PATCH') {
      const input = await jsonBody(request);
      const updated = harnesses.save(input, actor, id);
      if (Object.hasOwn(input,'enabled')) await skillShares.hosts.get(id.replace(/^app_/,''))?.refresh();
      return updated;
    }
    if (action === 'inventory' && request.method === 'GET') return harnesses.inventory(id);
    if (action === 'import' && request.method === 'POST') return harnesses.importFrom(id, (await jsonBody(request)).inventoryId, actor);
    if (action === 'plan' && request.method === 'GET') return harnesses.plan(id);
    if (action === 'sync' && request.method === 'POST') return harnesses.publish(id, actor);
    if (action === 'credential' && request.method === 'POST') {
      const token = harnesses.issueKey(id);
      return { ...token, ...harnesses.snippets(token, options.locations) };
    }
    throw new AppError('Harness 操作不存在', 404, 'not_found');
  }

  async function handleSoftware(request, route, search, actor) {
    allowOwner(actor);
    const [id, action] = route;
    if (id === 'codex' && action === 'entry') {
      if (request.method === 'GET') return codexEntryStatus(software.spec(id));
      if (request.method === 'POST') return catalog.exclusive('codex_entry',()=>enableCodexEntry(software));
    }
    if (request.method === 'GET') {
      if (!id) return software.list();
      if (action === 'installed') return software.scan(id, search.get('project') ?? '');
    }
    if (request.method === 'POST' && id) {
      if (action === 'import') return software.importEntries(id, await jsonBody(request), actor);
      if (action === 'memory' && id === 'obsidian') return software.remember(await jsonBody(request), actor);
      if (action === 'auto-share') {
        const share = skillShares.hosts.get(id);
        const { enabled } = await jsonBody(request);
        insist(share && typeof enabled === 'boolean', '请选择支持共享的软件与开关状态');
        insist(!enabled || (await software.status(software.spec(id))).connected, '请先接入此软件', 409);
        return share.setAutomatic(enabled);
      }
      if (action === 'connect') {
        const body=await jsonBody(request);
        const host=await software.connect(id,actor,{autoShare:body.autoShare===true});
        if(id==='codex' && body.entry===true){
          try{host.entry=await catalog.exclusive('codex_entry',()=>enableCodexEntry(software));}
          catch(error){host.entryError=cleanError(error).message;}
        }
        return host;
      }
      if (action === 'test') return software.test(id, actor);
    }
    throw new AppError('软件接入操作不存在', 404, 'not_found');
  }

  async function handleRun(request, response, route, search, actor) {
    const [id, action] = route;
    if (!id && request.method === 'GET') return flows.listRuns(actor);
    if (!action && request.method === 'GET') return flows.getRun(id, actor);
    if (action === 'stop' && request.method === 'POST') return flows.stop(id, actor);
    if (action === 'download' && request.method === 'GET') {
      const run = flows.getRun(id, actor);
      const file = search.get('file');
      insist(run.nodes.some((node) => node.file === file), '运行记录没有该产出', 404);
      await sendFile(request, response, await existingChild(join(store.root, 'outputs', id), file),
        'application/octet-stream', { 'Content-Disposition': fileDisposition(file) });
      return;
    }
    throw new AppError('运行操作不存在', 404, 'not_found');
  }

  async function api(request, response, route, search, actor) {
    const [family, ...rest] = route;
    const method = request.method;
    if (family === 'health' && method === 'GET') return { version: VERSION, library: store.root, status: 'ready' };
    if (family === 'progress' && method === 'GET' && !rest.length) return operations.list(actor);
    if (family === 'bootstrap' && method === 'GET') {
      allowOwner(actor);
      return {
        version: VERSION, root: store.root, customShelves:store.list('customShelf'), shelfMembers:memberships(store), browseRoot: directory.root, settings: store.settings(), assets: catalog.list(), profiles: profiles.list(actor),
        books: books.list(actor), entries: books.summaries(actor), flows: flows.list(actor, false, true),
        harnesses: harnesses.list(), sources: catalog.listSources(), runs: flows.listRuns(actor).slice(0, 6),
      };
    }
    if (family === 'direct-tools') {
      if (!rest.length && method === 'GET') {
        const stamp = store.catalogStamp + ':' + store.settings().offline;
        return search.get('since') === stamp ? { stamp } : { stamp, tools: await listDirectTools(runtime, actor) };
      }
      if (rest.length === 1 && method === 'POST') return { result: await runDirectTool(runtime, rest[0], await jsonBody(request), actor) };
    }
    if (family === 'catalog' && method === 'POST' && !rest.length) {
      const started=Date.now();
      try{
        const result=await browseCatalog({catalog,runtime,profiles,books,flows},await jsonBody(request),actor);
        store.log('call',{action:'browse_catalog',subject:'工具目录',level:result.level,items:result.items.length,
          actor:actor.name,clientId:actor.id,status:'success',duration:Date.now()-started});
        return result;
      }catch(error){
        store.log('call',{action:'browse_catalog',subject:'工具目录',actor:actor.name,clientId:actor.id,status:'failed',duration:Date.now()-started});
        throw error;
      }
    }
    if (family === 'discover' && method === 'GET' && !rest.length) return compactDiscovery(catalog, search, actor);
    if (family === 'authoring' && method === 'GET' && !rest.length) return authoringGuide(actor);
    if (family === 'assets') return handleAsset(request, response, rest, search, actor);
    if (family === 'sources') return handleSource(request, rest, actor, search);
    if (family === 'flows') return handleFlow(request, rest, search, actor);
    if (family === 'shelves') {
      allowOwner(actor);
      if (!rest.length && method === 'GET') return store.list('customShelf');
      if (!rest.length && method === 'POST') return saveShelf(store, await jsonBody(request), actor);
      if (rest.length === 1 && method === 'PATCH') return saveShelf(store, await jsonBody(request), actor, rest[0]);
      if (rest.length === 2 && rest[1] === 'members' && method === 'POST') {
        const body = await jsonBody(request);
        const shelf = store.require('customShelf',safeId(rest[0]),'找不到自定义小类');
        return store.tx(() => assignShelf(store, body.detach ? '' : shelf.id, body.kind, body.id,
          {expected: body.detach ? shelf.id : body.previousShelfId ?? ''}));
      }
      throw new AppError('找不到小类操作',404,'not_found');
    }
    if (family === 'directory' && !rest.length && ['GET','POST'].includes(method)) {
      allowOwner(actor);
      const result=await directory.sync();
      const item=search.get('item'), path=item?directory.paths[item]:result.root;
      insist(path,'条目没有可用的分类目录',404);
      if(method==='POST'){
        const child=spawn(join(process.env.WINDIR||'C:\\Windows','explorer.exe'),[path],{windowsHide:true,detached:true,stdio:'ignore'});
        await new Promise((ok,fail)=>{child.once('spawn',ok);child.once('error',fail);}); child.unref();
      }
      return {...result,path};
    }
    if (family === 'books') {
      const [id, part, entry] = rest;
      if (!id && method === 'GET') return books.list(actor, search.get('archived') === 'true');
      if (!id && method === 'POST') return books.save(await jsonBody(request), actor);
      if (id && !part && method === 'GET') return books.detail(id, actor);
      if (id && !part && method === 'PATCH') return books.save(await jsonBody(request), actor, id);
      if (part === 'entries' && !entry && method === 'GET') return books.entries(id, actor, search);
      if (part === 'entries' && !entry && method === 'POST') return books.record(id, actor, await jsonBody(request));
      if (part === 'entries' && entry && method === 'GET') return books.read(id, entry, actor, false, search);
      if (part === 'entries' && entry && method === 'PATCH') return books.record(id, actor, await jsonBody(request), entry);
      if (part === 'file' && entry && ['GET','HEAD'].includes(method)) {
        const file = await books.read(id, entry, actor, true);
        await sendFile(request,response,file.path,'application/octet-stream',{'Content-Disposition':fileDisposition(file.name)});
        return;
      }
      throw new AppError('找不到资料库操作',404,'not_found');
    }
    if (family === 'projects') {
      allowOwner(actor);
      if (method === 'GET' && !rest.length) return projects.list();
      if (method === 'POST' && !rest.length || method === 'PATCH' && rest.length === 1) {
        return projects.save(await jsonBody(request), actor, rest[0]);
      }
      if (method === 'POST' && rest.length === 2 && rest[1] === 'register') {
        return projects.register(rest[0], await jsonBody(request), actor);
      }
      throw new AppError('找不到精选项目操作', 404, 'not_found');
    }
    if (family === 'profiles') return handleProfile(request, rest, search, actor);
    if (family === 'harnesses') return handleHarness(request, rest, actor);
    if (family === 'software') return handleSoftware(request, rest, search, actor);
    if (family === 'runs') return handleRun(request, response, rest, search, actor);
    if (family === 'workers' && rest[1] === 'connection' && rest.length === 2) {
      allowOwner(actor);
      if (method === 'GET') return workerConnections.status(rest[0]);
      if (method === 'PATCH') return workerConnections.setEnabled(rest[0], (await jsonBody(request)).enabled);
    }
    if (family === 'workers' && method === 'POST') {
      const [id, action] = rest;
      if (id === 'enroll' && !action) {
        allowOwner(actor);
        const value = await jsonBody(request);
        if (value.managed === true) return workerConnections.enroll(value, actor);
        const { adapter, cwd, command } = value;
        const kinds = { codex: 'codex', claude: 'claude', hermes: 'hermes', deepseek: 'deepseek', custom: 'custom' };
        insist(typeof adapter === 'string' && Object.hasOwn(kinds, adapter), '请选择 Harness 适配器');
        insist(typeof cwd === 'string' && isAbsolute(cwd) && (await stat(cwd).catch(() => null))?.isDirectory(),
          '请输入已存在的本机工作目录绝对路径');
        insist(!command || typeof command === 'string' && isAbsolute(command) && (await stat(command).catch(() => null))?.isFile(),
          '请输入已存在的入口文件绝对路径');
        insist(adapter !== 'custom' || command, '自定义适配器需要本地入口文件');
        const { node, bridge } = options.locations ?? {};
        insist(node && bridge, '无法定位 AgentTB 命令行入口', 409);
        const tools = { codex: 'Codex', claude: 'Claude Code', hermes: 'Hermes', deepseek: 'DeepSeek Harness', custom: '自定义 Harness' };
        const profile = harnesses.save({ id: newId('worker'), name: tools[adapter] + ' Worker', kind: kinds[adapter] }, actor);
        const { key } = harnesses.issueKey(profile.id);
        const args = [join(dirname(bridge), 'cli.mjs'), 'worker', '--data', store.root, '--client', profile.id, '--adapter', adapter, '--cwd', cwd];
        if (command) args.push('--command', command);
        return { profile, key, launch: { node, args } };
      }
      if (id === 'claim' && !action) return workers.claim(actor);
      if (rest.length === 2 && action === 'complete') return workers.complete(actor, id, await jsonBody(request));
      if (rest.length === 2 && action === 'status') return workers.status(actor, id, await jsonBody(request));
    }
    if (family === 'events' && method === 'GET') {
      allowOwner(actor);
      const asset = search.get('asset') || '';
      return store.events({ category: search.get('category'), limit: search.get('limit'), before: search.get('before'),
        asset: asset ? safeId(asset) : '' });
    }
    if (family === 'settings') {
      allowOwner(actor);
      if (method === 'GET') return store.settings();
      if (method === 'PATCH') {
        const change = await jsonBody(request);
        const next = store.settings();
        for (const field of ['offline', 'autoSync']) if (Object.hasOwn(change, field)) next[field] = Boolean(change[field]);
        if (Object.hasOwn(change, 'updateMode')) {
          insist(['manual', 'check', 'apply'].includes(change.updateMode), '更新模式无效');
          next.updateMode = change.updateMode;
        }
        if (Object.hasOwn(change, 'updateScope')) {
          insist(['all', 'selected'].includes(change.updateScope), '更新范围无效');
          next.updateScope = change.updateScope;
        }
        if (Object.hasOwn(change, 'updateInterval')) {
          insist(Number.isInteger(change.updateInterval) && change.updateInterval >= 5 && change.updateInterval <= 1440, '更新间隔需为 5 至 1440 分钟');
          next.updateInterval = change.updateInterval;
        }
        return store.put('settings', 'main', next);
      }
    }
    if (family === 'import' && method === 'POST') {
      if (rest[0] === 'github') {
        const data = await jsonBody(request);
        return catalog.importGitHub({ ...data, autoUpdate: actor.role === 'owner' && data.autoUpdate }, actor);
      }
      allowOwner(actor);
      if (rest[0] === 'local') return catalog.importLocal(await jsonBody(request), actor);
      if (rest[0] === 'upload') return catalog.importUpload(await jsonBody(request, 33 * 1024 * 1024), actor);
    }
    if (family === 'updates' && method === 'GET') {
      allowOwner(actor);
      return githubSchedule();
    }
    if (family === 'updates' && method === 'POST') {
      allowOwner(actor);
      const { action = 'check', ids } = await jsonBody(request);
      insist(typeof action === 'string' && Object.hasOwn(SOURCE_BATCH_ACTIONS, action), '批量操作无效');
      insist(ids === undefined || Array.isArray(ids) && ids.length > 0, '请先选择来源');
      insist(action !== 'download' || ids !== undefined, '请先选择要下载的来源');
      const targets = ids && [...new Set(ids.map((id) => safeId(id)))];
      return updateAll(action, actor, false, targets);
    }
    if (family === 'portable') {
      allowOwner(actor);
      if (rest[0] === 'export' && method === 'GET') {
        const data = await exportLibrary(store, catalog, search.get('mode') === 'references' ? 'references' : 'full', actor);
        response.writeHead(200, { ...STATUS_HEADERS, 'Content-Type': 'application/zip',
          'Content-Disposition': fileDisposition('AgentTB-工具包.zip'), 'Content-Length': data.byteLength });
        response.end(data);
        return;
      }
      if (rest[0] === 'import' && method === 'POST') {
        const content = request.headers['content-type']?.includes('application/json')
          ? await readLocalBundle((await jsonBody(request)).path) : await streamBytes(request, MAX_PACKAGE_BYTES);
        const result = await importLibrary(store, catalog, content, actor);
        await skillShares.refresh();
        return result;
      }
    }
    if (family === 'shutdown' && method === 'POST') {
      allowOwner(actor);
      setTimeout(() => options.onShutdown?.(), 120).unref();
      return { stopping: true };
    }
    throw new AppError('请求地址不存在', 404, 'not_found');
  }

  const server = createServer(async (request, response) => {
    try {
      authorization(request);
      const url = new URL(request.url, originOf());
      if (url.pathname.startsWith('/api/')) {
        const actor = authenticate(request);
        const segments = url.pathname.slice(5).split('/').filter(Boolean).map(decodeURIComponent);
        insist(segments.length <= 4, '请求地址不存在', 404);
        const detail = segments[0] === 'assets' && segments[2] === 'raw' && url.searchParams.get('download') === 'true';
        const label = operationLabel(detail ? url.pathname.slice(4) + url.search : segments, request.method);
        const operation = request.headers['x-agenttb-operation'];
        const respond = () => api(request, response, segments, url.searchParams, actor);
        const stamp = store.catalogStamp;
        const output = label ? await operations.run({ id: operation, actor, label }, respond) : await respond();
        if (stamp !== store.catalogStamp) updateDirectory();
        if (!response.headersSent) respondJson(response, output);
        return;
      }
      insist(['GET', 'HEAD'].includes(request.method), '不支持此操作', 405);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        await sendFile(request, response, await existingChild(publicRoot, 'index.html'), STATIC_TYPES['.html'], {
          'Set-Cookie': authCookie(key), 'Content-Security-Policy': CSP,
        });
      } else {
        const relative = decodeURIComponent(url.pathname.slice(1));
        const type = STATIC_TYPES[extname(relative)];
        insist(type, '文件不存在', 404);
        await sendFile(request, response, await existingChild(publicRoot, relative), type, {
          'Content-Security-Policy': CSP, 'Cache-Control': 'private, max-age=0',
        });
      }
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const problem = cleanError(error);
      if (problem.status === 500) console.error(error.stack || error);
      respondJson(response, { error: problem.message, code: problem.code, details: problem.details }, problem.status);
    }
  });

  return {
    store, catalog, runtime, flows, harnesses, software, workers, schedules, server, key,
    async listen(port = 0) {
      insist(!blockedPorts.has(port),'此端口被浏览器禁止用于 HTTP，请选择其他端口',400,'browser_port');
      for(let attempt=0; ;attempt++){
        await new Promise((resolve,reject)=>{
          server.once('error',reject);
          server.listen(port,'127.0.0.1',()=>{server.off('error',reject);resolve();});
        });
        if(!blockedPorts.has(server.address().port))break;
        await new Promise(done=>server.close(done));
        insist(attempt<15,'未取得可供浏览器访问的本地端口',503,'browser_port');
      }
      updateDirectory();
      if (options.background !== false) {
        timer = setInterval(() => background().catch((error) => console.error(error.message)), 12_000);
        timer.unref();
      }
      return originOf();
    },
    async close() {
      shuttingDown = true;
      clearInterval(timer);
      clearTimeout(directoryTimer);
      if (directory.pending) await directory.pending.catch(() => {});
      flows.stopWorkflows();
      await workerConnections.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
      await Promise.allSettled(flows.jobs.values());
      while (pollInProgress || syncInProgress) await new Promise((resolve) => setTimeout(resolve, 50));
      await catalog.closeDownloads();
      store.close();
    },
  };
}
