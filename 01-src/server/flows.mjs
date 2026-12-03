import { CONDITION_BRANCH_LIMIT, CONDITION_RULES, NODE_TYPES, conditionCases, conditionPorts,
  defaultNodeConfig, isAutomationTrigger } from '../shared/catalog.mjs';
import { AppError, insist, known, label, record, safeId, textValue } from './errors.mjs';
import { checkRevision, newId, now } from './store.mjs';
import { render } from './runtime.mjs';
import { canRun } from './catalog.mjs';
import { assignNew, reconcileMembership } from './custom-shelves.mjs';
import { ToolUsage } from './usage.mjs';

const AUTOMATION_ASSETS = ['automation', 'script', 'api'];
const WORKFLOW_CONCURRENCY = 4;
const WORKFLOW_CANCELLED = new AppError('已请求停止工作流', 409, 'flow_cancelled');

export function blankFlow() {
  return {
    name: '未命名工作流', description: '', purposes: ['development'],
    nodes: [
      { id: 'input', type: 'input', title: '输入', position: { x: 40, y: 110 }, config: { value: { text: '' } } },
      { id: 'output', type: 'output', title: '输出', position: { x: 440, y: 110 }, config: { value: '{{previous}}', file: '' } },
    ],
    edges: [{ id: 'main', source: 'input', target: 'output', sourceHandle: 'out', targetHandle: 'in' }],
  };
}

function normalizeBranches(config) {
  if (!Object.hasOwn(config, 'branches')) return;
  insist(Array.isArray(config.branches) && config.branches.length >= 1 && config.branches.length <= CONDITION_BRANCH_LIMIT,
    '条件节点需有 1 至 ' + CONDITION_BRANCH_LIMIT + ' 条条件规则', 422, 'condition_count');
  const handles = new Set(['false']);
  config.branches = config.branches.map((branch, index) => {
    insist(record(branch), '分支规则无效', 422, 'condition_rule');
    const id = safeId(branch.id, '分支标识');
    insist(!handles.has(id), '分支标识重复', 422, 'condition_handle');
    handles.add(id);
    insist(known(CONDITION_RULES, branch.operator), '未知条件运算符', 422, 'condition_operator');
    return { id, label: textValue(branch.label, 60) || '分支 ' + (index + 1), operator: branch.operator,
      compare: branch.compare ?? null, ...(Object.hasOwn(branch, 'value') ? { value: branch.value } : {}) };
  });
  config.fallbackLabel = textValue(config.fallbackLabel, 60) || '否则';
}

export function compileGraph(content) {
  insist(record(content) && Array.isArray(content.nodes) && Array.isArray(content.edges), '流程需包含节点与连线');
  insist(content.nodes.length <= 150 && content.edges.length <= 400, '流程超出节点或连线数量上限');
  const kind = content.kind ?? 'tools';
  insist(['tools', 'workflow'].includes(kind), '工作流类型无效');
  const nodes = new Map();
  const edges = [];
  const ids = new Set();
  const pairs = new Set();
  const incoming = new Map();
  const outgoing = new Map();
  for (const raw of content.nodes) {
    insist(record(raw), '无效的流程节点');
    const id = safeId(raw.id, '节点标识');
    insist(!nodes.has(id), '节点标识重复');
    insist(known(NODE_TYPES, raw.type), '未知节点类型 ' + raw.type);
    insist(kind === 'workflow' || !NODE_TYPES[raw.type].workflowOnly,
      NODE_TYPES[raw.type].label + '节点仅适用于 Agent Workflow', 422, 'workflow_node_required');
    const position = { x: Number(raw.position?.x ?? 0), y: Number(raw.position?.y ?? 0) };
    insist(Object.values(position).every((value) => Number.isFinite(value) && Math.abs(value) < 100_000), '节点位置无效');
    const config = { ...defaultNodeConfig(raw.type), ...(record(raw.config) ? raw.config : {}) };
    if (raw.type === 'condition') normalizeBranches(config);
    insist(JSON.stringify(config).length <= 100_000, '单个节点参数内容过长');
    nodes.set(id, { id, type: raw.type, title: label(raw.title || NODE_TYPES[raw.type].label, '节点名称', 100), position, config });
    incoming.set(id, []);
    outgoing.set(id, []);
  }
  for (const raw of content.edges) {
    insist(record(raw), '无效的流程连线');
    const id = safeId(raw.id, '连线标识');
    insist(!ids.has(id), '连线标识重复');
    ids.add(id);
    const source = nodes.get(raw.source);
    const target = nodes.get(raw.target);
    insist(source && target && source.id !== target.id, '连线引用了不存在的节点或自身');
    insist(target.type !== 'input' && source.type !== 'output', '输入节点只能发出连线，输出节点只能接收连线');
    insist(!isAutomationTrigger(target.type, target.config), '定时触发节点必须位于入口', 422, 'trigger_incoming');
    const validPorts = source.type === 'condition' ? conditionPorts(source.config).map(({ id }) => id) : ['out'];
    const sourceHandle = raw.sourceHandle || validPorts[0];
    insist(validPorts.includes(sourceHandle), '节点输出端无效', 422, 'branch_port');
    const pair = [source.id, target.id, sourceHandle].join('|');
    insist(!pairs.has(pair), '同一对节点的连线重复');
    pairs.add(pair);
    const edge = { id, source: source.id, target: target.id, sourceHandle, targetHandle: 'in' };
    edges.push(edge);
    incoming.get(target.id).push(edge);
    outgoing.get(source.id).push(edge);
  }
  const indegree = new Map([...incoming].map(([id, edges]) => [id, edges.length]));
  const queue = [...nodes.keys()].filter((id) => indegree.get(id) === 0);
  const order = [];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    order.push(id);
    for (const edge of outgoing.get(id)) {
      const remaining = indegree.get(edge.target) - 1;
      indegree.set(edge.target, remaining);
      if (remaining === 0) queue.push(edge.target);
    }
  }
  insist(order.length === nodes.size, '流程有循环，请重新连接节点', 422, 'flow_cycle');
  return { nodes, edges, order, incoming, outgoing };
}

function available(flow, actor) {
  return !flow.archived && (actor.role === 'owner' || (flow.enabled && (flow.scopes === null || flow.scopes.includes(actor.id))));
}

function branchMatches(operator, value, compare) {
  const exists = () => value !== null && value !== undefined && value !== '';
  const equal = () => typeof value === 'object' || typeof compare === 'object'
    ? JSON.stringify(value) === JSON.stringify(compare) : String(value) === String(compare);
  const contains = () => Array.isArray(value) ? value.includes(compare) : String(value ?? '').includes(String(compare ?? ''));
  switch (operator) {
    case 'truthy': return Boolean(value);
    case 'exists': return exists();
    case 'empty': return !exists();
    case 'equals': return equal();
    case 'not_equals': return !equal();
    case 'contains': return contains();
    case 'not_contains': return !contains();
    case 'greater': return Number(value) > Number(compare);
    case 'at_least': return Number(value) >= Number(compare);
    case 'less': return Number(value) < Number(compare);
    case 'at_most': return Number(value) <= Number(compare);
    default: throw new AppError('未知条件运算符');
  }
}

function fromTrigger(version, graph, triggerNodeId) {
  const id = safeId(triggerNodeId, '定时触发节点');
  const node = graph.nodes.get(id);
  insist(version.kind === 'workflow' && node && isAutomationTrigger(node.type, node.config),
    '请选择 Agent Workflow 中的定时触发节点', 422, 'workflow_trigger');
  const reachable = new Set([id]);
  for (const source of reachable) {
    for (const { target } of graph.outgoing.get(source)) reachable.add(target);
  }
  return compileGraph({ ...version, nodes: version.nodes.filter((node) => reachable.has(node.id)),
    edges: graph.edges.filter(({ source, target }) => reachable.has(source) && reachable.has(target)) });
}

function cleanValues(raw, previous) {
  const kind = raw.kind ?? previous?.kind ?? 'tools';
  insist(['tools', 'workflow'].includes(kind), '工作流类型无效');
  return {
    kind,
    name: label(raw.name, '流程名称'),
    description: textValue(raw.description),
    purposes: Array.isArray(raw.purposes) && raw.purposes.length ?
      [...new Set(raw.purposes.map((item) => label(item, '用途', 36)))].slice(0, 12) : previous?.purposes ?? ['development'],
    enabled: previous?.enabled ?? true,
    scopes: previous?.scopes ?? null,
    archived: previous?.archived ?? false,
  };
}

function displayError(error) {
  return textValue(error?.message ?? error, 300).replace(/(authorization\s*[:=]|bearer)\s+\S+/gi, '$1 [已隐藏]');
}

export class Flows {
  constructor(store, runtime, coordinator) {
    this.store = store;
    this.runtime = runtime;
    this.usage = runtime.catalog?.usage ?? new ToolUsage(store);
    this.coordinator = coordinator;
    this.jobs = new Map();
    this.controllers = new Map();
    for (const run of store.list('run')) {
      if (['queued', 'running'].includes(run.status)) {
        run.status = 'interrupted';
        run.finishedAt = now();
        for (const node of run.nodes ?? []) {
          if (node.status === 'running') {
            node.status = 'interrupted';
            node.finishedAt = run.finishedAt;
          }
        }
        store.put('run', run.id, run);
      }
    }
  }

  list(actor, archived = false, includePreview = false) {
    return this.store.list('flow').filter((flow) => (actor.role === 'owner' ? flow.archived === archived : available(flow, actor)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ nodes, edges, ...flow }) => ({
        ...flow, kind: flow.kind ?? 'tools', nodeCount: nodes.length, edgeCount: edges.length,
        ...(includePreview ? { preview: {
          nodes: nodes.map(({ id, type, position }) => ({ id, type, x: position.x, y: position.y })),
          edges: edges.map(({ source, target, sourceHandle }) => ({ source, target, sourceHandle })),
        } } : {}),
      }));
  }

  get(id, actor) {
    const flow = this.store.require('flow', safeId(id), '找不到该工作流');
    insist(actor.role === 'owner' || available(flow, actor), '此流程对当前客户端不可用', 403, 'flow_denied');
    return flow;
  }

  validate(graph, actor) {
    const current = typeof graph?.id === 'string' && this.store.get('flow', graph.id);
    const visibleKind = current && (!actor || actor.role === 'owner' || available(current, actor)) ? current.kind : undefined;
    const compiled = compileGraph({ ...graph, kind: graph?.kind ?? visibleKind });
    const warnings = [];
    const usage = this.usage.index();
    if (!compiled.nodes.size) warnings.push({ message: '流程没有节点' });
    if (![...compiled.nodes.values()].some((node) => node.type === 'output')) warnings.push({ message: '流程尚无输出节点' });
    for (const node of compiled.nodes.values()) {
      let message = '';
      let code;
      if (['tool', 'asset', 'automation'].includes(node.type) && !isAutomationTrigger(node.type, node.config)) {
        const asset = typeof node.config.assetId === 'string' && this.store.get('asset', node.config.assetId);
        if (asset?.archived && (!actor || actor.role === 'owner')) message = '工具关联已移入回收区。请恢复关联或改用其他工具。';
        else if (!asset || (actor && actor.role !== 'owner' && !canRun(asset, actor))) message = '请选择库内资产';
        else if (asset.localRemoval && !this.store.get('package', asset.packageId)?.snapshot) message = '工具文件在回收区。请恢复文件或改用其他工具。';
        else if (!asset.enabled) message = '所选资产已停用';
        else if (actor && !this.usage.allowed(asset, actor, usage, undefined, node.type !== 'asset')) message = '所选资产的提供方不可用或未授权';
        else if (node.type === 'automation' && !AUTOMATION_ASSETS.includes(asset.type)) message = '请选择自动化、脚本或 API 资产';
        else if (node.type !== 'asset' && !asset.runner) message = '所选资产暂无执行入口';
        else if (node.type !== 'asset' && !asset.trusted) {
          message = '所选工具需要库所有者授权执行';
          code = 'untrusted_runner';
        }
      } else if (node.type === 'flow') {
        const child = typeof node.config.flowId === 'string' && this.store.get('flow', node.config.flowId);
        const revision = Number(node.config.version);
        const version = child && revision && revision !== child.revision
          ? this.store.get('flowRevision', child.id + ':' + revision) : child;
        if (!child || child.archived || !child.enabled || (actor && !available(child, actor))) message = '请选择可用的子流程';
        else if (!version) message = '锁定的子流程版本不存在';
        else if (version.kind === 'workflow') message = '子流程节点仅支持 Tools Use Flow';
      } else if (node.type === 'model') {
        const asset = typeof node.config.assetId === 'string' && this.store.get('asset', node.config.assetId);
        if (!node.config.assetId || !node.config.model || !node.config.prompt) message = '请选择模型端点并填写模型和提示词';
        else if (!asset || (actor && (!canRun(asset, actor) || !this.usage.allowed(asset, actor, usage, undefined, true))) || asset.archived || !asset.enabled ||
          asset.type !== 'api' || !asset.trusted || asset.runner?.kind !== 'http' || asset.runner.method !== 'POST' || asset.runner.url.includes('{{')) {
          message = '请选择已授权并启用的模型 API 执行入口';
        }
      } else if (node.type === 'harness') {
        const profile = typeof node.config.hostId === 'string' && this.store.get('harness', node.config.hostId);
        if (!node.config.hostId || !node.config.prompt) message = '请选择 Harness 并填写任务提示词';
        else if (actor?.role === 'agent' && actor.id !== profile?.id) message = '跨 Harness 调用需要由工作台运行';
        else if (!profile?.enabled) message = 'Harness 尚未启用';
      }
      if (message) warnings.push({ nodeId: node.id, message, ...(code && { code }) });
    }
    return { valid: true, warnings, order: compiled.order };
  }

  save(raw, actor, { quiet = false, id = '' } = {}) {
    const key = safeId(id || raw?.id || newId('flow'));
    const previous = this.store.get('flow', key);
    if (previous) this.get(key, actor);
    const compiled = compileGraph({ ...raw, kind: raw?.kind ?? previous?.kind });
    if (previous) {
      if (raw.revision !== previous.revision) {
        insist(Number.isInteger(raw.revision), '请先读取当前流程版本号', 400, 'missing_revision');
        const draft = {
          id: newId('draft'), flowId: key, baseRevision: raw.revision, actor: actor.name, createdAt: now(),
          name: label(raw.name, '流程名称'), description: textValue(raw.description), purposes: raw.purposes,
          kind: raw.kind ?? previous.kind ?? 'tools',
          nodes: [...compiled.nodes.values()], edges: compiled.edges,
        };
        this.store.put('draft', draft.id, draft);
        throw new AppError('流程有新版本，当前改动已保留为冲突草稿', 409, 'flow_conflict', {
          currentRevision: previous.revision, draftId: draft.id,
        });
      }
    }
    const date = now();
    const flow = {
      id: key, ...cleanValues(raw, previous), nodes: [...compiled.nodes.values()], edges: compiled.edges,
      revision: (previous?.revision ?? 0) + 1, updatedAt: date, createdAt: previous?.createdAt ?? date,
      updatedBy: actor.name, source: raw.source ?? previous?.source ?? 'local',
    };
    if (actor.role !== 'owner' && !previous) flow.scopes = [actor.id];
    return this.store.tx(() => {
      this.store.put('flow', flow.id, flow);
      this.store.put('flowRevision', flow.id + ':' + flow.revision, flow);
      if (!previous) assignNew(this.store, raw.customShelfId, 'flow', flow.id);
      else if (previous.kind !== flow.kind) reconcileMembership(this.store,'flow',flow);
      if (!quiet) this.store.log('library', { action: 'save_flow', flowId: flow.id, subject: flow.name, version: flow.revision, actor: actor.name, status: 'success' });
      return flow;
    });
  }

  permissions(id, raw, actor) {
    insist(actor.role === 'owner', '仅库的所有者可以调整流程权限', 403);
    const flow = this.get(id, actor);
    checkRevision(flow, raw.revision);
    for (const field of ['enabled', 'archived']) {
      if (Object.hasOwn(raw, field)) flow[field] = Boolean(raw[field]);
    }
    if (Object.hasOwn(raw, 'scopes')) {
      insist(raw.scopes === null || Array.isArray(raw.scopes), '授权范围无效');
      flow.scopes = raw.scopes === null ? null : [...new Set(raw.scopes.map((value) => safeId(value)))].slice(0, 100);
    }
    flow.revision += 1;
    flow.updatedAt = now();
    flow.updatedBy = actor.name;
    return this.store.tx(() => {
      this.store.put('flow', flow.id, flow);
      this.store.put('flowRevision', flow.id + ':' + flow.revision, flow);
      this.store.log('library', { action: 'flow_permissions', subject: flow.name, flowId: flow.id, actor: actor.name, status: 'success' });
      return flow;
    });
  }

  history(id, actor) {
    this.get(id, actor);
    const versions = this.store.list('flowRevision').filter((value) => value.id === id)
      .map(({ nodes, edges, ...value }) => ({ ...value, nodeCount: nodes.length, edgeCount: edges.length }))
      .sort((a, b) => b.revision - a.revision);
    const drafts = this.store.list('draft').filter((draft) => draft.flowId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { versions, drafts };
  }

  restore(id, input, actor) {
    const current = this.get(id, actor);
    checkRevision(current, input.revision);
    let chosen;
    if (input.draftId) {
      chosen = this.store.require('draft', safeId(input.draftId), '找不到该草稿');
      insist(chosen.flowId === id, '草稿与流程不匹配');
    } else {
      insist(Number.isInteger(input.from), '请选择历史版本');
      chosen = this.store.require('flowRevision', id + ':' + input.from, '找不到该历史版本');
    }
    return this.save({ ...chosen, id, revision: current.revision }, actor);
  }

  start(id, inputs, actor, parent = {}) {
    const existing = this.store.get('flow', safeId(id));
    try {
      const flow = this.get(id, actor);
      insist(flow.enabled && !flow.archived, '此工作流已停用', 403, 'flow_denied');
      const lineage = parent.lineage ?? [];
      insist(lineage.length < 6 && !lineage.includes(id), '子流程存在循环或超过嵌套上限', 422, 'flow_recursion');
      const version = parent.version && parent.version !== flow.revision
        ? this.store.require('flowRevision', flow.id + ':' + parent.version, '锁定的流程版本不存在') : flow;
      insist(!parent.runId || (version.kind ?? 'tools') === 'tools',
        '子流程节点仅支持 Tools Use Flow', 422, 'subflow_kind');
      const compiled = compileGraph(version);
      const graph = parent.triggerNodeId === undefined ? compiled : fromTrigger(version, compiled, parent.triggerNodeId);
      insist(graph.nodes.size > 0, '请先添加流程节点', 422, 'flow_empty');
      const run = {
        id: newId('run'), flowId: flow.id, flowName: flow.name, version: version.revision, actor: actor.name, actorId: actor.id,
        status: 'queued', createdAt: now(), finishedAt: '', nodes: [], outputs: {}, parentId: parent.runId ?? '', kind: version.kind ?? 'tools',
        ...(parent.triggerNodeId === undefined ? {} : { triggerNodeId: parent.triggerNodeId }),
      };
      this.store.put('run', run.id, run);
      const controller = new AbortController();
      this.controllers.set(run.id, controller);
      const task = this.execute(run, graph, record(inputs) ? inputs : { value: inputs }, actor, [...lineage, id], controller);
      this.jobs.set(run.id, task);
      task.then(() => this.jobs.delete(run.id), () => this.jobs.delete(run.id));
      return { id: run.id, status: 'queued', version: run.version };
    } catch (error) {
      this.store.log('call', {
        action: 'run_flow', flowId: id, subject: existing?.name ?? id, actor: actor.name, clientId: actor.id,
        status: error?.status === 403 ? 'denied' : 'failed', duration: 0, error: displayError(error),
      });
      throw error;
    }
  }

  async wait(id, actor) {
    this.getRun(id, actor);
    const active = this.jobs.get(id);
    if (active) await active;
    return this.getRun(id, actor);
  }

  getRun(id, actor) {
    const run = this.store.require('run', safeId(id), '找不到该运行记录');
    insist(actor.role === 'owner' || run.actorId === actor.id, '该运行记录属于其他客户端', 403, 'run_denied');
    return run;
  }

  listRuns(actor) {
    return this.store.list('run').filter((run) => actor.role === 'owner' || run.actorId === actor.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100)
      .map(({ nodes, outputs, ...run }) => ({ ...run, count: nodes.length }));
  }

  stop(id, actor) {
    this.getRun(id, actor);
    const controller = this.controllers.get(id);
    controller?.abort(WORKFLOW_CANCELLED);
    return { stopping: Boolean(controller) };
  }

  stopWorkflows() {
    for (const [id, controller] of this.controllers) {
      if (this.store.get('run', id)?.kind === 'workflow') controller.abort(WORKFLOW_CANCELLED);
    }
  }

  async execute(run, graph, inputs, actor, lineage, controller) {
    await Promise.resolve();
    const began = Date.now();
    const { signal } = controller;
    const parallel = run.kind === 'workflow';
    const states = new Map();
    const results = Object.create(null);
    const persist = () => this.store.put('run', run.id, run);

    const executeOne = async (id) => {
      const node = graph.nodes.get(id);
      const parents = graph.incoming.get(id);
      const active = parents.filter((edge) => {
        const state = states.get(edge.source);
        return state?.status === 'success' && (state.branch === undefined || state.branch === edge.sourceHandle);
      });
      if (parents.length && !active.length) {
        states.set(id, { status: 'skipped' });
        run.nodes.push({ id, type: node.type, title: node.title, status: 'skipped', duration: 0 });
        persist();
        return;
      }
      const row = { id, type: node.type, title: node.title, status: 'running', startedAt: now(), duration: 0 };
      const beginNode = Date.now();
      run.nodes.push(row);
      persist();
      const previous = active.length ? results[active.at(-1).source] : null;
      const incoming = Object.fromEntries(active.map((edge) => [edge.source, results[edge.source]]));
      // A parallel branch can see only results carried by its active predecessors.
      const upstream = parallel
        ? Object.assign(Object.create(null), ...active.map(({ source }) => states.get(source).upstream), incoming)
        : results;
      const context = { input: inputs, previous, incoming, nodes: upstream };
      try {
        signal.throwIfAborted();
        const outcome = await this.executeNode(node, run, context, actor, lineage, signal);
        signal.throwIfAborted();
        const signed = encodeResult(outcome.value);
        row.status = 'success';
        row.result = signed;
        if (outcome.branch !== undefined) row.branch = outcome.branch;
        if (outcome.file) row.file = outcome.file;
        results[id] = outcome.value;
        states.set(id, { status: 'success', branch: outcome.branch, upstream });
        if (node.type === 'output') run.outputs[id] = signed;
      } catch (error) {
        row.status = signal.aborted ? 'cancelled' : 'failed';
        if (row.status === 'failed') {
          row.error = displayError(error);
          row.errorCode = error?.code;
        }
        throw error;
      } finally {
        row.duration = Date.now() - beginNode;
        row.finishedAt = now();
        persist();
      }
    };

    try {
      run.status = 'running';
      run.startedAt = now();
      persist();
      if (parallel) {
        await this.scheduleWorkflow(graph, states, executeOne, controller);
      } else {
        for (const id of graph.order) {
          if (signal.aborted) break;
          await executeOne(id);
        }
      }
      run.status = signal.aborted ? 'cancelled' : 'success';
    } catch (error) {
      run.status = signal.reason?.code === 'flow_cancelled' ? 'cancelled' : 'failed';
      if (run.status === 'failed') {
        run.error = displayError(error);
        run.errorCode = error?.code;
      }
    } finally {
      this.controllers.delete(run.id);
      run.finishedAt = now();
      run.duration = Date.now() - began;
      this.store.tx(() => {
        persist();
        this.store.log('call', {
          action: 'run_flow', subject: run.flowName, flowId: run.flowId, runId: run.id, status: run.status,
          version: run.version, actor: actor.name, clientId: actor.id, duration: run.duration, error: run.error,
        });
      });
    }
  }

  async scheduleWorkflow(graph, states, executeOne, controller) {
    const pending = new Set(graph.order);
    const running = new Map();
    let failed = false;
    let failure;
    while (!controller.signal.aborted && (pending.size || running.size)) {
      for (const id of pending) {
        if (running.size >= WORKFLOW_CONCURRENCY) break;
        if (!graph.incoming.get(id).every(({ source }) => states.has(source))) continue;
        pending.delete(id);
        const task = executeOne(id).catch((error) => {
          if (controller.signal.aborted) return;
          failed = true;
          failure = error;
          controller.abort(error);
        }).finally(() => running.delete(id));
        running.set(id, task);
      }
      await Promise.race(running.values());
    }
    await Promise.all(running.values());
    if (failed) throw failure;
  }

  async executeNode(node, run, context, actor, lineage, signal) {
    const config = node.config;
    const branchInput = (value) => {
      const rendered = render(value, context);
      return run.kind === 'workflow' ? structuredClone(rendered) : rendered;
    };
    const meta = { flowId: run.flowId, runId: run.id, nodeId: node.id };
    switch (node.type) {
      case 'input': {
        const defaults = render(config.value, context);
        return { value: record(defaults) ? { ...defaults, ...context.input } :
          Object.keys(context.input).length ? context.input : defaults };
      }
      case 'template':
        return { value: render(config.text, context) };
      case 'condition': {
        const value = render(config.value, context);
        for (const branch of conditionCases(config)) {
          const checked = Object.hasOwn(branch, 'value') ? render(branch.value, context) : value;
          if (branchMatches(branch.operator, checked, render(branch.compare, context))) return { value: checked, branch: branch.id };
        }
        return { value, branch: 'false' };
      }
      case 'asset':
        return { value: await this.runtime.read(config.assetId, { path: config.path, format: config.format }, actor, meta) };
      case 'tool':
        return { value: await this.runtime.run(config.assetId, branchInput(config.args), actor, meta) };
      case 'automation': {
        if (isAutomationTrigger(node.type, config)) return { value: context.input };
        const { assetId, args } = branchInput(config);
        const asset = this.store.get('asset', safeId(assetId, '自动化资产'));
        insist(asset && canRun(asset, actor), '自动化资产对当前客户端不可用', 403, 'asset_denied');
        insist(AUTOMATION_ASSETS.includes(asset.type), '请选择自动化、脚本或 API 资产', 422, 'automation_asset_type');
        return { value: await this.runtime.run(assetId, args, actor, meta) };
      }
      case 'model':
      case 'harness': {
        const method = node.type;
        insist(typeof this.coordinator?.[method] === 'function', '尚未连接' + NODE_TYPES[method].label + '执行器', 409, 'no_coordinator');
        return { value: await this.coordinator[method](branchInput(config), actor, { ...meta, signal }) };
      }
      case 'flow': {
        const child = this.start(config.flowId, branchInput(config.inputs), actor,
          { lineage, runId: run.id, version: Number(config.version) || undefined });
        const stopChild = () => this.stop(child.id, actor);
        signal.addEventListener('abort', stopChild, { once: true });
        try {
          const result = await this.wait(child.id, actor);
          signal.throwIfAborted();
          insist(result.status === 'success', result.error || '子流程执行失败', 422, 'subflow_failed');
          return { value: result.outputs };
        } finally {
          signal.removeEventListener('abort', stopChild);
        }
      }
      case 'output': {
        const value = render(config.value, context);
        const file = config.file ? String(render(config.file, context) ?? '') : '';
        const saved = file ? await this.runtime.saveOutput(run.id, file, value) : null;
        return { value, file: saved?.file };
      }
      default:
        throw new AppError('未知节点类型');
    }
  }
}

function encodeResult(value) {
  if (value === undefined) return null;
  const encoded = JSON.stringify(value);
  if (encoded.length <= 20_000) return value;
  return { truncated: true, preview: encoded.slice(0, 18_000) };
}
