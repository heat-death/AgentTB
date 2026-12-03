import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, delimiter, relative } from 'node:path';
import { AppError, insist, record, safeId, textValue } from './errors.mjs';
import { localReceipts, inspectReceipt, receiptOnly } from './installations.mjs';
import { validateDirectArguments } from './direct-tools.mjs';
import { canRun } from './catalog.mjs';
import { existingChild, lexicalChild, previewText, relativePath } from './files.mjs';
import { callHttpMcp, callStdioMcp, limitedBody } from './protocol.mjs';
import { newId } from './store.mjs';
import { reportProgress } from './progress.mjs';

const MAX_OUTPUT = 1024 * 1024;
const STAGED_VARIABLES = ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'ComSpec', 'LANG', 'TZ'];

export function look(value, path) {
  if (!path) return value;
  return path.split('.').reduce((part, key) => {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || part === null || part === undefined) return undefined;
    return Object.hasOwn(Object(part), key) ? part[key] : undefined;
  }, value);
}

export function render(value, context, depth = 0) {
  insist(depth <= 24, '节点配置嵌套过深');
  if (typeof value === 'string') {
    const whole = /^\{\{\s*([\p{L}\p{M}\p{N}_.-]+)\s*\}\}$/u.exec(value);
    if (whole) return look(context, whole[1]) ?? null;
    return value.replace(/\{\{\s*([\p{L}\p{M}\p{N}_.-]+)\s*\}\}/gu, (_, path) => {
      const found = look(context, path);
      return found === null || found === undefined ? '' : typeof found === 'object' ? JSON.stringify(found) : String(found);
    });
  }
  if (Array.isArray(value)) return value.map((entry) => render(entry, context, depth + 1));
  if (record(value)) return Object.fromEntries(Object.entries(value).filter(([key]) => !['__proto__', 'constructor', 'prototype'].includes(key))
    .map(([key, entry]) => [key, render(entry, context, depth + 1)]));
  return value;
}

function stringValue(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

function extractBody(value) {
  if (value === undefined || value === null) return '';
  if (record(value) && 'value' in value) return value.value;
  return value;
}

async function existsFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export async function findCommand(command) {
  if (!command) return '';
  if (['agenttb-node', 'node', 'node.exe'].includes(command.toLowerCase())) return process.execPath;
  if (isAbsolute(command)) return await existsFile(command) ? command : '';
  if (!/^[a-z0-9_.+-]+$/i.test(command)) return '';
  const candidates = process.platform !== 'win32' || extname(command) ? [command] : [command + '.exe', command + '.com'];
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory) continue;
    for (const filename of candidates) {
      const candidate = join(directory.replace(/^"|"$/g, ''), filename);
      if (await existsFile(candidate)) return candidate;
    }
  }
  return '';
}

function localUrl(value) {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(value.hostname.toLowerCase());
}

function configuredUrl(value, base) {
  let result;
  try {
    result = new URL(value, base);
  } catch {
    throw new AppError('执行地址不是有效的 HTTP 或 HTTPS URL');
  }
  insist(['http:', 'https:'].includes(result.protocol) && !result.username && !result.password, '执行地址无效');
  return result;
}

function tokenFrom(name) {
  if (!name) return '';
  insist(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name), '凭据环境变量名无效');
  const result = process.env[name];
  insist(result, '缺少凭据环境变量 ' + name, 409, 'missing_credential');
  return result;
}

function formatError(error) {
  return textValue(error?.message, 250)
    .replace(/(authorization\s*[:=]|bearer)\s+\S+/gi, '$1 [已隐藏]')
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]+/gi, '$1');
}

function runChild(command, parameters, options, input, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, parameters, { ...options, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let length = 0;
    let finished = false;
    const timer = setTimeout(() => finish(new AppError('本地工具执行超时', 504, 'timeout')), timeout);

    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) {
        if (child.exitCode === null) child.kill();
        reject(error);
      } else resolve(value);
    }

    function collect(target, data) {
      length += data.length;
      if (length > MAX_OUTPUT) finish(new AppError('本地工具输出超过 1 MB', 413, 'output_limit'));
      else target.push(data);
    }

    child.stdout.on('data', (data) => collect(stdout, data));
    child.stderr.on('data', (data) => collect(stderr, data));
    child.on('error', finish);
    child.stdin.on('error', (error) => { if (!['EPIPE', 'ERR_STREAM_DESTROYED'].includes(error.code)) finish(error); });
    child.on('close', (code) => {
      const result = Buffer.concat(stdout).toString('utf8').trimEnd();
      if (code !== 0) {
        finish(new AppError('本地工具退出码 ' + code +
          (stderr.length ? '。' + formatError({ message: Buffer.concat(stderr).toString('utf8') }) : ''), 422, 'process_exit'));
        return;
      }
      try {
        finish(null, JSON.parse(result));
      } catch {
        finish(null, result);
      }
    });
    child.stdin.end(input, 'utf8');
  });
}

const builtins = {
  normalize(args) {
    return stringValue(extractBody(args)).split(/\r?\n/).map((line) => line.trimEnd()).join('\n').trim();
  },
  json(args) {
    const value = extractBody(args);
    if (typeof value !== 'string') return JSON.stringify(value, null, 2);
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      throw new AppError('输入不是有效的 JSON');
    }
  },
  brief(args) {
    const source = stringValue(extractBody(args)).trim();
    return { text: source, characters: [...source].length, lines: source ? source.split(/\r?\n/).length : 0 };
  },
};

export class Runtime {
  constructor(store, catalog, fetcher = fetch) {
    this.store = store;
    this.catalog = catalog;
    this.fetch = fetcher;
    this.activeAssets = new Map();
  }

  async commandFor(engine, actor) {
    if (engine.startsWith('asset:')) {
      const runtime = this.catalog.asset(engine.slice(6), actor);
      insist(runtime.type === 'engine' && canRun(runtime, actor), '该引擎不可用', 403, 'dependency_denied');
      insist(runtime.trusted, '此引擎尚未启用执行入口', 403, 'dependency_denied');
      const locations=localReceipts(this.store,runtime.id).filter(row=>row.mode==='external' && row.executable);
      if(locations.length){
        insist(locations.length===1,'此引擎登记了多个可执行文件，请确认实际使用的位置',409,'dependency_location');
        const found=await inspectReceipt(locations[0]);
        insist(found.valid,'引擎文件已移动或被替换，请重新核验',409,'missing_engine');
        return found.path;
      }
      insist(!receiptOnly(runtime,this.catalog.packageFor(runtime)),'此引擎只有资料卡，请先登记实际程序',409,'missing_engine');
      return (await this.catalog.referenceFile(runtime, runtime.runner?.entry || runtime.file)).path;
    }
    const command = await findCommand(engine);
    insist(command, '当前机器找不到 ' + engine, 409, 'missing_engine');
    return command;
  }

  async dependencyState(asset, actor, project='', visited=new Set([asset.id])) {
    return Promise.all((asset.dependencies||[]).map(async (id) => {
      if(visited.has(id)) return {id,name:id,ready:false};
      try {
        const dependency = this.catalog.asset(id, actor);
        const pkg = this.catalog.packageFor(dependency);
        let ready = canRun(dependency, actor) && Boolean(pkg.snapshot || pkg.mode === 'link');
        const locations=localReceipts(this.store,id);
        const projectBound=dependency.type==='library' && (dependency.installPolicy?.mode==='project' || locations.some(row=>row.mode==='project'));
        const external=dependency.type==='engine' && locations.some(row=>row.executable);
        if(external) {
          try{ await this.commandFor('asset:'+id,actor); ready=true; }catch{ ready=false; }
        }else if(projectBound){
          const match=typeof project==='string' && isAbsolute(project) && locations.find(r=>r.mode==='project' && !relative(r.target,project));
          ready=canRun(dependency,actor) && !!match && (await inspectReceipt(match)).valid;
          if(!ready && !project)return {id,name:dependency.name,ready:false,needsProject:true};
        }else if(locations.length && dependency.type!=='engine'){
          ready=canRun(dependency,actor) && (await Promise.all(locations.map(inspectReceipt))).some(r=>r.valid);
        }else if(receiptOnly(dependency,pkg)) ready=false;
        else if (ready && dependency.type === 'engine' && dependency.runner?.engine) {
          try { await this.commandFor(dependency.runner.engine, actor); } catch { ready = false; }
        } else if (ready && dependency.file) {
          await this.catalog.referenceFile(dependency, dependency.runner?.entry || dependency.file);
        }
        if(ready && dependency.dependencies?.length){
          const nested=await this.dependencyState(dependency,actor,project,new Set([...visited,id]));
          ready=nested.every(row=>row.ready);
          if(!ready && nested.some(row=>row.needsProject))return {id,name:dependency.name,ready:false,needsProject:true};
        }
        return { id, name: dependency.name, ready };
      } catch {
        return { id, name: id, ready: false };
      }
    }));
  }

  async readiness(id, actor, project='') {
    const asset = this.catalog.asset(id, actor);
    const runner = asset.runner;
    const dependencies = await this.dependencyState(asset, actor, project);
    const pkg = this.catalog.packageFor(asset);
    const warnings = [];
    if (!this.catalog.usage.allowed(asset, actor, this.catalog.usage.index(), undefined, Boolean(runner))) warnings.push('此条目的提供方不可用或未授权');
    if (!asset.enabled) warnings.push('工具当前已停用');
    if (!pkg.snapshot && pkg.mode !== 'link') warnings.push(pkg.filesRemoved ? '本地工具文件在回收区' : '文件尚未下载');
    if (runner && runner.kind !== 'builtin' && !asset.trusted) warnings.push('执行入口尚未启用');
    if (runner?.engine && ['mcp', 'cli'].includes(runner.kind)) {
      try {
        await this.commandFor(runner.engine, actor);
      } catch (error) {
        warnings.push(error.message);
      }
    }
    if (runner?.entry || asset.file && (pkg.snapshot || pkg.mode === 'link')) {
      try {
        await this.catalog.referenceFile(asset, runner?.entry || asset.file);
      } catch {
        warnings.push(runner?.entry ? '执行入口文件缺失' : '主文件已不存在');
      }
    }
    if (runner?.connectionId || runner?.url && this.store.settings().offline) {
      try {
        const connection = runner.connectionId ? this.catalog.asset(runner.connectionId, actor)?.connection : undefined;
        if (runner.connectionId && !connection) warnings.push('关联的 API 连接未配置');
        if (this.store.settings().offline && !localUrl(configuredUrl(runner.url, connection?.baseUrl))) warnings.push('此执行入口需要联网');
      } catch { warnings.push('关联的服务地址或授权不可用'); }
    } else if (this.store.settings().offline && runner?.network) warnings.push('此执行入口需要联网');
    return { ready: warnings.length === 0 && dependencies.every((entry) => entry.ready), warnings, dependencies };
  }

  requiredClosure(asset,context,seen=new Set()) {
    if(!asset || seen.has(asset.id))return seen;
    seen.add(asset.id);
    const refs=[...(asset.dependencies||[]),...this.catalog.usage.effective(asset,context).providers];
    if(asset.runner?.engine?.startsWith('asset:'))refs.push(asset.runner.engine.slice(6));
    if(asset.runner?.connectionId)refs.push(asset.runner.connectionId);
    for(const key of refs)this.requiredClosure(context.byId.get(key),context,seen);
    return seen;
  }

  isUsingAsset(id) {
    if(this.activeAssets.has(id))return true;
    if(!this.activeAssets.size)return false;
    const context=this.catalog.usage.index();
    return [...this.activeAssets.keys()].some(key=>this.requiredClosure(context.byId.get(key),context).has(id));
  }

  async track(actor, identity, context, operation) {
    const started = Date.now();
    const id = identity.assetId;
    this.activeAssets.set(id, (this.activeAssets.get(id) ?? 0) + 1);
    try {
      const result = await operation();
      this.store.log('call', {
        ...identity, status: 'success', duration: Date.now() - started,
        actor: actor.name, clientId: actor.id, ...(context ?? {}),
      });
      return result;
    } catch (error) {
      this.store.log('call', {
        ...identity, status: error?.status === 403 || error?.code === 'offline' ? 'denied' : 'failed',
        duration: Date.now() - started, error: formatError(error), actor: actor.name, clientId: actor.id, ...(context ?? {}),
      });
      throw error;
    } finally {
      const remaining = this.activeAssets.get(id) - 1;
      if (remaining) this.activeAssets.set(id, remaining);
      else this.activeAssets.delete(id);
    }
  }

  async read(id, options, actor, context = {}) {
    const known = this.store.get('asset', safeId(id));
    const identity = { action: 'read_asset', assetId: id, subject: known?.name ?? id, version: known ? this.catalog.packageFor(known).version : '' };
    return this.track(actor, identity, context, async () => {
      const asset = this.catalog.asset(id, actor);
      insist(this.catalog.usage.allowed(asset, actor, this.catalog.usage.index()), '此条目的提供方不可用或未授权', 403, 'provider_unavailable');
      insist(canRun(asset, actor), '该资产对当前客户端已停用', 403, 'asset_denied');
      const file = await this.catalog.referenceFile(asset, options.path, actor);
      if (options.format === 'path') return { name: file.name, path: file.path, size: file.size, kind: file.kind };
      const content = await previewText(file.path, file.name);
      if (options.format === 'json') {
        try {
          return JSON.parse(content);
        } catch {
          throw new AppError('选定文件不是有效 JSON');
        }
      }
      return content;
    });
  }

  async run(id, args, actor, { signal, ...context } = {}) {
    const item = this.store.get('asset', safeId(id));
    const identity = { action: 'run_tool', assetId: id, subject: item?.name ?? id, version: item ? this.catalog.packageFor(item).version : '' };
    return this.track(actor, identity, context, async () => {
      const asset = this.catalog.asset(id, actor);
      insist(this.catalog.usage.allowed(asset, actor, this.catalog.usage.index(), undefined, true), '此条目的提供方不可用或未授权', 403, 'provider_unavailable');
      insist(canRun(asset, actor), '本工具在回收区、已停用或未开放给当前客户端', 403, 'asset_denied');
      const pkg = this.catalog.packageFor(asset);
      insist(!pkg.filesRemoved || pkg.snapshot, '本地工具文件在回收区。请恢复文件后再执行。', 409, 'files_removed');
      const runner = asset.runner;
      insist(runner, '该资源没有执行入口，可在流程中用「读取资产」引用它', 409, 'no_runner');
      insist(asset.trusted, '请在工具详情启用已核对的执行入口', 403, 'untrusted_runner');
      if (context.entryPoint === 'direct_tool') {
        insist(pkg.snapshot || pkg.mode === 'link', '工具还没有安装到本地', 409, 'not_installed');
        validateDirectArguments(asset, pkg, args);
      }
      reportProgress({ stage: '核对工具依赖', subject: asset.name });
      if (context.project && actor.role!=='owner') {
        const index=this.catalog.usage.index();
        const matches=[...this.requiredClosure(asset,index)].some(key=>{
          const dep=index.byId.get(key);
          return dep && canRun(dep,actor) && this.catalog.usage.allowed(dep,actor,index) &&
            localReceipts(this.store,key).some(r=>r.mode==='project' && !relative(r.target,context.project));
        });
        insist(matches,'此项目未与当前工具获准使用的依赖关联',403,'project_denied');
      }
      const deps = await this.dependencyState(asset, actor, context.project);
      signal?.throwIfAborted();
      insist(deps.every((entry) => entry.ready), '当前机器缺少工具依赖', 409, 'missing_dependency', { dependencies: deps });
      const payload = record(args) ? args : { value: args };
      const state = this.store.settings();
      if (runner.kind === 'builtin') {
        insist(Object.hasOwn(builtins, runner.name), '内置工具不可用');
        return builtins[runner.name](payload);
      }
      reportProgress({ stage: '等待工具返回结果' });
      if (runner.kind === 'http') return this.http(runner, payload, actor, state.offline, signal);
      if (runner.kind === 'mcp' && runner.url) {
        const target = configuredUrl(runner.url);
        insist(!state.offline || localUrl(target), '离线模式阻止了远程 MCP 请求', 409, 'offline');
        return this.unpackMcp(await callHttpMcp(this.fetch, target, runner.tool, payload, tokenFrom(runner.tokenEnv), runner.timeout));
      }
      insist(!state.offline || !runner.network, '该入口要求联网，当前处于离线模式', 409, 'offline');
      const processConfig = await this.stage(asset, runner, payload, actor, context.runId, context.project);
      if (asset.authoring) {
        insist(this.store.require('asset', id).revision === asset.revision,
          '脚本在准备执行时已更新，请确认当前版本后重试', 409, 'script_changed');
      }
      if (runner.kind === 'mcp') {
        return this.unpackMcp(await callStdioMcp(processConfig.exe, processConfig.args, processConfig.options,
          runner.tool, payload, runner.timeout));
      }
      return runChild(processConfig.exe, processConfig.args, processConfig.options, JSON.stringify(payload), runner.timeout);
    });
  }

  unpackMcp(result) {
    insist(result && typeof result === 'object', 'MCP 工具响应为空', 502, 'mcp_error');
    const texts = Array.isArray(result.content) ? result.content.filter((part) => part.type === 'text').map((part) => part.text) : [];
    if (result.isError) throw new AppError(texts.join('\n').slice(0, 250) || 'MCP 工具报错', 422, 'mcp_tool_error');
    return result.structuredContent ?? (texts.length ? texts.join('\n') : result.content ?? result);
  }

  async stage(asset, runner, payload, actor, runId, project) {
    const parent = join(this.store.root, 'outputs', runId ? safeId(runId) : newId('call'));
    const scratch = join(parent, newId('work'));
    await mkdir(scratch, { recursive: true });
    let entry = '';
    if (runner.entry) {
      const file = await this.catalog.referenceFile(asset, runner.entry, actor);
      const files = await this.catalog.files(asset, { includeCover: false, actor });
      for (const component of files) {
        const actual = await this.catalog.referenceFile(asset, component.path, actor);
        const copied = lexicalChild(scratch, component.path);
        await mkdir(dirname(copied), { recursive: true });
        await copyFile(actual.path, copied);
      }
      entry = lexicalChild(scratch, file.name);
    }
    const exe = runner.engine ? await this.commandFor(runner.engine, actor) : entry;
    insist(exe, '未提供执行入口');
    const rendered = runner.args.map((parameter) => stringValue(render(parameter, { args: payload, entry, work: scratch, project: project || '' })));
    let args = rendered;
    if (entry && runner.engine && !runner.args.some((parameter) => parameter.includes('{{entry}}'))) {
      args = /^(powershell|pwsh)(\.exe)?$/i.test(basename(exe))
        ? ['-NoLogo', '-NoProfile', '-File', entry, ...rendered] : [entry, ...rendered];
    }
    const env = Object.fromEntries(STAGED_VARIABLES.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
    for (const [key, value] of Object.entries(runner.env ?? {})) {
      env[key] = value.startsWith('env:') ? tokenFrom(value.slice(4)) : value;
    }
    env.TEMP = scratch;
    env.TMP = scratch;
    return { exe, args, options: { cwd: scratch, env } };
  }

  async http(runner, args, actor, offline, cancellation) {
    const resolved = render(runner.url, { args });
    let connection;
    if (runner.connectionId) {
      const asset = this.catalog.asset(runner.connectionId, actor);
      insist(asset.type === 'connection' && canRun(asset, actor), '此连接对当前客户端不可用', 403, 'dependency_denied');
      connection = asset.connection;
      insist(connection, '请先配置 API 的连接条目');
    }
    const base = connection ? configuredUrl(connection.baseUrl) : undefined;
    const target = configuredUrl(resolved, base);
    const credential = runner.tokenEnv || connection?.tokenEnv;
    if (credential) {
      const allowedOrigin = base?.origin ?? configuredUrl(runner.url).origin;
      insist(target.origin === allowedOrigin, '该凭据只可用于配置的服务地址', 403, 'connection_origin');
    }
    insist(!offline || localUrl(target), '离线模式阻止了远程 API 请求', 409, 'offline');
    const headers = { Accept: 'application/json, text/plain, */*' };
    const token = tokenFrom(credential);
    if (token) headers.Authorization = 'Bearer ' + token;
    let body;
    if (!['GET', 'HEAD'].includes(runner.method)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(args);
    }
    const timeout = AbortSignal.timeout(runner.timeout);
    const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
    const response = await this.fetch(target, { method: runner.method, headers, body, redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new AppError('API 返回 HTTP ' + response.status, 502, 'api_error');
    }
    const text = await limitedBody(response);
    if (response.headers.get('content-type')?.includes('json')) {
      try {
        return JSON.parse(text);
      } catch {
        throw new AppError('API 返回了无效的 JSON', 502, 'api_format');
      }
    }
    return text;
  }

  async saveOutput(runId, file, value) {
    const folder = join(this.store.root, 'outputs', safeId(runId));
    const filename = relativePath(file);
    const target = lexicalChild(folder, filename);
    await mkdir(dirname(target), { recursive: true });
    const parent = await existingChild(folder, relativePath(filename.split('/').slice(0, -1).join('/'), true), true);
    await writeFile(join(parent, basename(target)), stringValue(value), { encoding: 'utf8', flag: 'wx' });
    return { file: filename, path: target };
  }
}
