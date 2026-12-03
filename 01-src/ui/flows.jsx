import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, addEdge, reconnectEdge, useEdgesState, useNodesState, useReactFlow } from '@xyflow/react';
import { NODE_TYPES, conditionPorts, defaultNodeConfig, isAutomationTrigger, purposeLabel } from '../shared/catalog.mjs';
import { Blank, Button, Field, Icon, IconButton, Notice, Overlay, PurposeChooser, Status, Switch, TypeIcon } from './components.jsx';
import { AssetCard } from './library.jsx';
import { GraphEdge, GraphNode, NodeInspector } from './flow-nodes.jsx';
import { FlowPreview, nodeColor } from './flow-preview.jsx';
import { insertStep, removeFlowNode } from '../shared/steps.mjs';
import { ArchiveDrawer, DeleteItemDialog } from './archive.jsx';
import { Steps } from './steps.jsx';
import { LegacyWorkflowSchedule, WorkflowSchedulePanel } from './workflow-schedule.jsx';
import { WorkflowValueEditor } from './workflow-values.jsx';
import { WorkflowWorkerSetup } from './workflow-worker-setup.jsx';
import { api, encoded, parseJson, saveFile, time } from './api.js';
import './flow-crud.css';

const types = { toolbox: GraphNode };
const edgeTypes = { workflowEdge: GraphEdge };
const terminal = new Set(['success', 'failed', 'cancelled', 'interrupted']);
const orchestrationNodes = ['model', 'harness', 'automation', 'tool', 'flow', 'condition'];
const workflowFlowNode = { ...NODE_TYPES.flow, label: 'Tools Use Flow', summary: '调用已保存的工具流程' };

function idOf(prefix) {
  return prefix + '_' + crypto.randomUUID().slice(0, 12).replaceAll('-', '');
}

export function newGraph(name = '未命名工作流', kind = 'tools') {
  return {
    name, kind, description: '', purposes: ['development'],
    nodes: [
      { id: 'input', type: 'input', title: '输入', position: { x: 35, y: 120 }, config: { value: { text: '' } } },
      { id: 'output', type: 'output', title: '输出', position: { x: 430, y: 120 }, config: { value: '{{previous}}', file: '' } },
    ],
    edges: [{ id: 'main', source: 'input', target: 'output', sourceHandle: 'out', targetHandle: 'in' }],
  };
}

export function FlowDetailsDialog({ item, kind, purpose, onSave, onClose }) {
  const creating = !item;
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [purposes, setPurposes] = useState(item?.purposes ?? [purpose || 'development']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = kind === 'workflow' ? 'Agent Workflow' : 'Tools Use Flow';

  async function submit(event) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try { await onSave({ name: name.trim(), description, purposes }); }
    catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  return <Overlay title={creating ? '新建 ' + label : '编辑流程详情'} subtitle={item?.name}
    onClose={onClose} busy={busy} footer={<><Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" icon={creating ? 'plus' : 'save'} busy={busy} disabled={!name.trim()}
        type="submit" form="flow-metadata">{creating ? '创建流程' : '保存详情'}</Button></>}>
    <form id="flow-metadata" className="form-stack" onSubmit={submit}>
      <Field label="流程名称"><input autoFocus required maxLength={140} value={name}
        onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="说明（可选）"><textarea maxLength={4000} rows={3} value={description}
        onChange={(event) => setDescription(event.target.value)} /></Field>
      <details className="flow-detail-purposes"><summary>用途</summary>
        <PurposeChooser values={purposes} onChange={setPurposes} />
      </details>
      {error && <Notice variant="error">{error}</Notice>}
    </form>
  </Overlay>;
}

export function FlowGallery({ data, onOpen, onNew, onImportFlow, onAsset, onFavorite, onRunDetail, reload, toast }) {
  const choose = useRef(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [deleteItem, setDeleteItem] = useState(null);
  const [details, setDetails] = useState(null);
  const [query, setQuery] = useState('');
  const [showArchive, setShowArchive] = useState(false);
  const [recent, setRecent] = useState(data.runs);
  useEffect(() => {
    const controller = new AbortController();
    api('/runs', 'GET', undefined, { signal: controller.signal }).then(setRecent).catch(() => {});
    return () => controller.abort();
  }, []);
  async function load(file) {
    if (!file) return;
    setError('');
    setLoading(true);
    try { await onImportFlow(parseJson(await file.text(), '请选择 AgentTB 流程 JSON')); }
    catch (error) { setError(error.message); }
    finally {
      setLoading(false);
      if (choose.current) choose.current.value = '';
    }
  }
  const term = query.trim().toLowerCase();
  const matched = data.flows.filter((flow) => [flow.name, flow.description,
    ...flow.purposes.map(purposeLabel)].some((value) => value?.toLowerCase().includes(term)));
  const workflows = matched.filter((flow) => flow.kind === 'workflow');
  const toolFlows = matched.filter((flow) => flow.kind !== 'workflow');
  function cards(flows) {
    return <div className="flow-gallery">{flows.map((flow) => {
      const last = recent.find((run) => run.flowId === flow.id && !run.parentId);
      return <article className="flow-card-entry" key={flow.id} data-flow-id={flow.id}>
        <button type="button" className="flow-card" aria-label={'打开流程 ' + flow.name} onClick={() => onOpen(flow.id)}>
          <div className="flow-card-visual"><FlowPreview flow={flow} /></div>
          <div className="flow-card-details">
            <div><h3>{flow.name}</h3><p>{flow.description || purposeLabel(flow.purposes[0] ?? 'development')}</p></div>
            <Icon name="arrow" size={18} />
          </div>
          <div className="flow-card-meta"><span>{flow.nodeCount} 个节点</span><span>v{flow.revision}</span><span>{time(flow.updatedAt)}</span></div>
        </button>
        <div className="flow-card-actions" role="group" aria-label={flow.name + '的操作'}>
          <Button variant="quiet" icon="eye" aria-label={'查看流程 ' + flow.name} onClick={() => onOpen(flow.id)}>查看</Button>
          <Button variant="quiet" icon="pencil" aria-label={'编辑流程 ' + flow.name}
            onClick={() => setDetails({ item: flow, kind: flow.kind })}>编辑详情</Button>
          {last && flow.kind === 'workflow' && <Button variant="quiet" icon="history" onClick={() => onRunDetail(last.id)}>最近运行</Button>}
          <Button variant="quiet" className="flow-card-remove" icon="trash" aria-label={'删除工作流 ' + flow.name}
            onClick={() => setDeleteItem({ item: flow, flow: true, dirty: Boolean(remember(flow.id)) })}>删除</Button>
        </div>
      </article>;
    })}</div>;
  }
  return <div className="workspace agents-workflow" data-enter>
    <div className="page-heading">
      <div><h1>Agents Workflow</h1></div>
      <div className="heading-actions">
        <input ref={choose} type="file" accept=".json" hidden onChange={(event) => load(event.target.files[0])} />
        <Button icon="upload" onClick={() => choose.current?.click()} busy={loading}>导入流程</Button>
        <Button icon="layout" onClick={() => setTemplates(true)}>从模板开始</Button>
        <Button icon="archive" onClick={() => setShowArchive(true)}>回收区</Button>
      </div>
    </div>
    {(data.flows.length > 1 || query) && <div className="flow-gallery-search">
      <label className="search"><Icon name="search" size={17} /><input type="search" aria-label="查找流程"
        placeholder="查找流程" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    </div>}
    {error && <Notice variant="error">{error}</Notice>}
    <section className="flow-workspace-section" aria-label="Agent Workflow">
      <div className="section-heading">
        <div className="flow-section-heading-text"><h2>Agent Workflow</h2><p>编排模型 API、多个 Harness 和自动化任务。</p></div>
        <Button variant="primary" icon="plus" onClick={() => setDetails({ kind: 'workflow' })}>新建 Agent Workflow</Button>
      </div>
      {workflows.length > 0 ? cards(workflows) : <div className="workflow-empty">{term ? '未找到匹配的流程' : '暂无 Agent Workflow'}</div>}
    </section>
    <section className="flow-workspace-section" aria-label="Tools Use Flow">
      <div className="section-heading">
        <div className="flow-section-heading-text"><h2>Tools Use Flow</h2><p>把工具、资料和结果连成可复用的执行步骤。</p></div>
        <Button icon="plus" onClick={() => setDetails({ kind: 'tools' })}>新建 Tools Use Flow</Button>
      </div>
      {toolFlows.length > 0 ? cards(toolFlows) : <div className="workflow-empty">{term ? '未找到匹配的流程' : '暂无 Tools Use Flow'}</div>}
    </section>
    {data.assets.some((asset) => asset.type === 'workflow') && <section className="purpose-section">
      <div className="section-heading"><h2>库里的流程文件</h2></div>
      <div className="asset-grid">{data.assets.filter((asset) => asset.type === 'workflow').map((asset) =>
        <AssetCard key={asset.id} asset={asset} open={onAsset} onFavorite={onFavorite}
          onEdit={(item) => onAsset(item.id, 'edit')} onDelete={(item) => setDeleteItem({ item, flow: false })} />)}</div>
    </section>}
    {details && <FlowDetailsDialog key={details.item?.id || details.kind} {...details}
      onClose={() => setDetails(null)} onSave={async (fields) => {
        const item = details.item;
        if (!item) {
          await onImportFlow({ ...newGraph(fields.name, details.kind), ...fields });
        } else {
          const path = '/flows/' + encoded(item.id);
          const saved = await api(path);
          if (saved.revision !== item.revision) throw new Error('流程已更新，请关闭后打开最新版本编辑。');
          await api(path, 'PUT', { ...saved, ...fields });
          await reload();
          toast('已保存流程详情');
        }
        setDetails(null);
      }} />}
    {deleteItem && <DeleteItemDialog {...deleteItem} provided={deleteItem.flow ? data.assets.filter((a) => a.usage?.providers.some((p) => p.id === 'flow:' + deleteItem.item.id)) : []} onClose={() => setDeleteItem(null)} onDeleted={async (result) => {
      await reload();
      setDeleteItem(null);
      toast(result?.mode === 'files' ? '本地文件已移到回收区' : '已移到回收区');
    }} />}
    {showArchive && <ArchiveDrawer reload={reload} toast={toast} onClose={() => setShowArchive(false)} />}
    {templates && <Overlay title="从模板开始" onClose={() => setTemplates(false)} busy={loading}>
      <div className="form-stack">
        {data.flows.filter((flow) => flow.id === 'storyboard_demo').map((flow) => <button key={flow.id} type="button" className="source-list-row"
          disabled={loading} onClick={async () => {
            setLoading(true);
            setError('');
            try {
              const saved = await api('/flows/' + encoded(flow.id));
              await onImportFlow({ ...saved, name: saved.name + ' · 副本' });
              setTemplates(false);
            } catch (problem) { setError(problem.message); }
            finally { setLoading(false); }
          }}><TypeIcon type="workflow" size={38} /><span><strong>{flow.name}</strong><small>填写资料，生成一份分镜文件</small></span><Icon name="right" size={16} /></button>)}
        {data.assets.filter((asset) => asset.type === 'skill' && asset.subtype === 'playbook' && asset.enabled && asset.available).map((asset) =>
          <button key={asset.id} type="button" className="source-list-row" onClick={() => { setTemplates(false); onNew(asset); }}>
            <TypeIcon type="skill" size={38} /><span><strong>{asset.name}</strong><small>使用操作模板作为资料</small></span><Icon name="right" size={16} />
          </button>)}
        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}
  </div>;
}

function rfNodes(graph) {
  return graph.nodes.map((node) => ({
    id: node.id, type: 'toolbox', position: node.position,
    data: { title: node.title, kind: node.type, config: node.config },
  }));
}

function rfEdges(graph) {
  return graph.edges.map((edge) => ({
    ...edge, type: 'smoothstep', ...(edge.sourceHandle === 'true' ? { label: '满足' } : edge.sourceHandle === 'false' ? { label: '否则' } : {}),
  }));
}

function remember(flowId) {
  try { return JSON.parse(sessionStorage.getItem('agenttb_draft_' + flowId)) ?? null; }
  catch { return null; }
}

function stash(flowId, value) {
  try {
    if (value) sessionStorage.setItem('agenttb_draft_' + flowId, JSON.stringify(value));
    else sessionStorage.removeItem('agenttb_draft_' + flowId);
  } catch {}
}

function summarizeChanges(current, other) {
  const old = new Map(other.nodes.map((node) => [node.id, node]));
  const changes = { added: [], changed: [], removed: [], edgeCount: current.edges.length - other.edges.length };
  for (const node of current.nodes) {
    const entry = old.get(node.id);
    if (!entry) changes.added.push(node.title);
    else if (node.title !== entry.title || node.type !== entry.type || JSON.stringify(node.config) !== JSON.stringify(entry.config) ||
        node.position.x !== entry.position.x || node.position.y !== entry.position.y) changes.changed.push(node.title);
    old.delete(node.id);
  }
  changes.removed = Array.from(old.values(), (node) => node.title);
  return changes;
}

export function FlowEditor(props) {
  return <ReactFlowProvider><LoadFlow {...props} /></ReactFlowProvider>;
}

function LoadFlow({ id, ...props }) {
  const [flow, setFlow] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const active = new AbortController();
    api('/flows/' + encoded(id), 'GET', undefined, { signal: active.signal }).then(setFlow)
      .catch((error) => { if (error.name !== 'AbortError') setError(error.message); });
    return () => active.abort();
  }, [id]);
  if (error) return <div className="workspace"><Notice variant="error">{error}</Notice></div>;
  if (!flow) return <div className="workspace loading-inline"><Icon name="loading" className="spin" />正在加载画布</div>;
  return <Editor key={id} initial={flow} {...props} />;
}

function Editor({ initial, data, onBack, reload, toast, pendingAsset, clearPending, onRunDetail, onAsset }) {
  const isWorkflow = initial.kind === 'workflow';
  const [viewMode, setViewMode] = useState(isWorkflow ? 'canvas' : 'steps');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [legacySchedule, setLegacySchedule] = useState(null);
  const [workerNodeId, setWorkerNodeId] = useState('');
  const restored = useMemo(() => remember(initial.id), [initial.id]);
  const source = restored ?? initial;
  const [remote, setRemote] = useState(initial);
  const [revision, setRevision] = useState(source.revision);
  const [draft, setDraft] = useState({ name: source.name, description: source.description, purposes: source.purposes });
  const [nodes, setNodes, changeNodes] = useNodesState(rfNodes(source));
  const [edges, setEdges, changeEdges] = useEdgesState(rfEdges(source));
  const [selection, select] = useState('');
  const [edgeId, selectEdge] = useState('');
  const [adding, toggleAdding] = useState(false);
  const [dirty, setDirty] = useState(Boolean(restored));

  const [modal, setModal] = useState('');
  const [history, setHistory] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [inspection, showInspector] = useState(() => innerWidth > 760);
  const [warning, setWarning] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState(null);
  const [inputs, setInputs] = useState({});
  const [scope, setScope] = useState({ enabled: initial.enabled, scopes: initial.scopes });

  const [nodeToDelete, setNodeToDelete] = useState(null);
  const [removed, setRemoved] = useState(null);
  const reactflow = useReactFlow();
  const root = '/flows/' + encoded(initial.id);

  const chosen = nodes.find((node) => node.id === selection);
  const workerNode = nodes.find((node) => node.id === workerNodeId);
  const timerRoutes = edges.filter((edge) => edge.source === chosen?.id);
  const pickedEdge = edges.find((edge) => edge.id === edgeId);
  const canvasEdges = edges.map((edge) => {
    const source = nodes.find((node) => node.id === edge.source);
    const label = source?.data.kind === 'condition' ?
      conditionPorts(source.data.config).find(({ id }) => id === edge.sourceHandle)?.label : edge.label;
    return { ...edge, type: 'workflowEdge', selected: edge.id === edgeId || edge.selected, label, data: { onRemove: removeEdge } };
  });
  const narration = nodes.map((node) => {
    const ref = data.assets.find((asset) => asset.id === node.data.config.assetId);
    const child = data.flows.find((item) => item.id === node.data.config.flowId);
    const host = data.harnesses.find((item) => item.id === node.data.config.hostId);
    const step = run?.nodes.find(({ id }) => id === node.id);
    const destinations = isWorkflow ? edges.filter((edge) => edge.source === node.id && edge.sourceHandle === 'out').length : 0;
    const origins = isWorkflow ? edges.filter((edge) => edge.target === node.id).length : 0;
    return { ...node, data: { ...node.data,
      label: isWorkflow && node.data.kind === 'flow' && child?.kind !== 'workflow' ? workflowFlowNode.label : undefined,
      annotation: ref?.name ?? child?.name ?? host?.name ?? (node.data.kind === 'output' && node.data.config.file) ?? '',
      parallel: destinations > 1,
      joins: origins > 1,
      status: step?.status, onEdit: pickNode, onRemove: removeNode,
    } };
  });

  function graph() {
    return {
      ...draft, id: initial.id, kind: initial.kind ?? 'tools', revision,
      nodes: nodes.map(({ id, position, data }) => ({ id, position, type: data.kind, title: data.title, config: data.config })),
      edges: edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({ id, source, target, sourceHandle, targetHandle })),
    };
  }

  useEffect(() => {
    if (!isWorkflow) return;
    const controller = new AbortController();
    api(root + '/schedule', 'GET', undefined, { signal: controller.signal }).then(setLegacySchedule).catch(() => {});
    return () => controller.abort();
  }, [root, isWorkflow]);

  useEffect(() => {
    if (dirty) stash(initial.id, graph());
  }, [dirty, draft, nodes, edges, revision]);

  useEffect(() => {
    if (!runId) return;
    let stop = false;
    let timer;
    async function poll() {
      try {
        const current = await api('/runs/' + encoded(runId));
        if (stop) return;
        setRun(current);
        if (!terminal.has(current.status)) timer = setTimeout(poll, 350);
        else void reload();
      } catch (error) {
        if (!stop) setError(error.message);
      }
    }
    void poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [runId]);

  useEffect(() => {
    if (pendingAsset && pendingAsset.flowId === initial.id) {
      const kind = pendingAsset.runner ? 'tool' : 'asset';
      const output = nodes.find((node) => node.data.kind === 'output');
      const source = edges.filter((edge) => edge.target === output?.id).at(-1)?.source || '';
      try { appendInSteps({ type: kind, source, asset: pendingAsset }); }
      catch { append(kind, pendingAsset); setViewMode('canvas'); }
      clearPending();
    }
  }, [pendingAsset?.serial]);

  function localChanges(changes) {
    if (changes.getByType('position').some((change) => change.position)) setDirty(true);
    changeNodes(changes);
  }

  function localEdges(changes) {
    if (changes.toArray().some((change) => change.type !== 'select')) setDirty(true);
    changeEdges(changes);
  }

  function connect(connection, targetIsNew = false) {
    if (connection.source === connection.target) return;
    const target = nodes.find((node) => node.id === connection.target);
    if (!targetIsNew && (!target || target.data.kind === 'input' || isAutomationTrigger(target.data.kind, target.data.config))) return;
    const edge = { ...connection, id: idOf('edge'), type: 'smoothstep' };
    setEdges((previous) => addEdge(edge, previous));
    setDirty(true);
  }

  function reconnect(old, connection) {
    const target = nodes.find(({ id }) => id === connection.target);
    if (!target || connection.source === connection.target || target.data.kind === 'input' ||
        isAutomationTrigger(target.data.kind, target.data.config)) return;
    if (edges.some((edge) => edge.id !== old.id && edge.source === connection.source &&
        edge.target === connection.target && edge.sourceHandle === connection.sourceHandle)) return;
    setEdges((before) => reconnectEdge(old, connection, before, { shouldReplaceId: false }));
    selectEdge(old.id);
    setDirty(true);
  }

  function setBranchTarget(source, sourceHandle, target) {
    const next = { id: idOf('edge'), source, target, sourceHandle, targetHandle: 'in', type: 'smoothstep' };
    setEdges((before) => {
      const remaining = before.filter((edge) => edge.source !== source || (edge.sourceHandle || 'true') !== sourceHandle);
      return target ? addEdge(next, remaining) : remaining;
    });
    setDirty(true);
  }

  function append(kind, asset, timer = false) {
    const right = nodes.length ? nodes.reduce((found, node) => node.position.x >= found.position.x ? node : found, nodes[0]) : null;
    const output = nodes.find((node) => node.data.kind === 'output');
    const target = (chosen?.data.kind === 'output' || !chosen) ? output : null;
    const adjacent = isWorkflow && !timer && !['input', 'output'].includes(kind) ? edges.filter((edge) =>
      target ? edge.target === target.id : edge.source === chosen?.id && edge.sourceHandle === 'out') : [];
    const insertion = adjacent.length === 1 ? adjacent[0] : null;
    const anchor = insertion && nodes.find((node) => node.id === insertion.source);
    const timerY = timer ? nodes.filter((node) => isAutomationTrigger(node.data.kind, node.data.config))
      .reduce((y, node) => Math.max(y, node.position.y + 155), (output?.position.y ?? 80) + 168) : 0;
    const position = timer ? { x: (output?.position.x ?? 325) - 255, y: timerY } :
      anchor ? { x: anchor.position.x + 244, y: anchor.position.y } :
      right ? { x: right.position.x + 244, y: chosen?.position.y ?? right.position.y } : { x: 50, y: 80 };
    const spec = isWorkflow && kind === 'flow' ? workflowFlowNode : NODE_TYPES[kind];
    const next = {
      id: idOf('node'), type: 'toolbox', position,
      data: { kind, title: timer ? '定时触发' : asset?.name || spec.label,
        config: { ...defaultNodeConfig(kind), ...(asset ? { assetId: asset.id } : {}), ...(timer ? { mode: 'trigger' } : {}) } },
    };
    setNodes((before) => [...before.map((node) => {
      const shift = anchor && node.position.x >= position.x && Math.abs(node.position.y - position.y) < 112;
      return { ...node, selected: false, ...(shift ? { position: { ...node.position, x: node.position.x + 244 } } : {}) };
    }), { ...next, selected: true }]);
    if (insertion) {
      const after = { id: idOf('edge'), source: next.id, target: insertion.target,
        sourceHandle: kind === 'condition' ? 'true' : 'out', targetHandle: insertion.targetHandle, type: 'smoothstep' };
      setEdges((before) => before.flatMap((edge) => edge.id === insertion.id ?
        [{ ...edge, target: next.id, targetHandle: 'in', selected: false }, after] : [edge]));
    }
    select(next.id);
    selectEdge('');
    showInspector(true);
    toggleAdding(false);
    setDirty(true);
    setTimeout(() => {
      if (isWorkflow) {
        reactflow.setCenter(position.x + 94, position.y + 49, { zoom: Math.max(reactflow.getZoom(), 0.75), duration: 180 });
      } else {
        reactflow.fitView({ padding: '7%', minZoom: 0.2, maxZoom: 1.12, duration: 180 });
      }
    }, 45);
  }

  function addStepEndpoint(kind, source) {
    const prior = nodes.find((node) => node.id === source && !['condition', 'output'].includes(node.data.kind));
    const x = kind === 'input' ? Math.min(275, ...nodes.map((node) => node.position.x)) - 240 :
      Math.max(35, ...nodes.map((node) => node.position.x)) + 240;
    const id = idOf('node');
    setNodes((before) => [...before, {
      id, type: 'toolbox', position: { x, y: prior?.position.y ?? 120 },
      data: { kind, title: NODE_TYPES[kind].label, config: defaultNodeConfig(kind) },
    }]);
    if (prior) connect({ source: prior.id, target: id, sourceHandle: 'out', targetHandle: 'in' }, true);
    setDirty(true);
  }

  function appendInSteps(choice) {
    const value = insertStep(graph(), { ...choice, id: idOf('step') });
    setNodes(rfNodes(value));
    setEdges(rfEdges(value));
    setDirty(true);
  }

  function changeNode(id, patch) {
    const active = nodes.find((node) => node.id === id);
    if (patch.config && active?.data.kind === 'condition') {
      const ports = new Set(conditionPorts(patch.config).map((port) => port.id));
      setEdges((before) => before.filter((edge) => edge.source !== id || ports.has(edge.sourceHandle || 'true')));
    }
    if (patch.config && active && isAutomationTrigger(active.data.kind, patch.config) &&
        !isAutomationTrigger(active.data.kind, active.data.config)) {
      if (edges.some((edge) => edge.target === id)) toast('定时触发从本节点开始，已断开上游连线');
      setEdges((before) => before.filter((edge) => edge.target !== id));
    }
    setNodes((before) => before.map((node) => node.id === id ? { ...node, data: { ...node.data, ...patch } } : node));
    setDirty(true);
  }

  function pickNode(id) {
    select(id);
    selectEdge('');
    showInspector(true);
    setEdges((before) => before.map((edge) => edge.selected ? { ...edge, selected: false } : edge));
    setNodes((before) => before.map((node) => ({ ...node, selected: node.id === id })));
  }

  function findNode(id) {
    pickNode(id);
    const node = nodes.find((entry) => entry.id === id);
    if (node) reactflow.setCenter(node.position.x + 94, node.position.y + 45,
      { zoom: Math.max(reactflow.getZoom(), 0.8), duration: 160 });
  }

  function removeEdge(id) {
    const before = graph();
    const edge = before.edges.find((item) => item.id === id);
    if (!edge) return;
    const after = { ...before, edges: before.edges.filter((item) => item.id !== id) };
    const name = (nodeId) => before.nodes.find((node) => node.id === nodeId)?.title || nodeId;
    setRemoved({ before, after, title: name(edge.source) + ' → ' + name(edge.target) });
    setEdges(rfEdges(after));
    selectEdge('');
    setDirty(true);
  }

  function removeNode(id, confirmed = false) {
    const before = graph();
    const node = before.nodes.find((item) => item.id === id);
    if (!node) return;
    const { graph: after, detached } = removeFlowNode(before, id, idOf('edge'));
    if (detached.length && !confirmed) {
      setNodeToDelete({ id, title: node.title, detached });
      return;
    }
    setNodeToDelete(null);
    setRemoved({ before, after, title: node.title });
    const configs = new Map(after.nodes.map((item) => [item.id, item.config]));
    setNodes((items) => items.filter((item) => item.id !== id).map((item) =>
      item.data.config === configs.get(item.id) ? item : { ...item, data: { ...item.data, config: configs.get(item.id) } }));
    setEdges(rfEdges(after));
    select('');
    selectEdge('');

    setDirty(true);
  }

  function undoRemoval() {
    const current = graph();
    if (JSON.stringify([current.nodes, current.edges]) !== JSON.stringify([removed.after.nodes, removed.after.edges])) {
      toast('流程已有后续修改。可在版本记录中找回已保存的内容。', 'error');
    } else {
      setNodes(rfNodes(removed.before));
      setEdges(rfEdges(removed.before));
      setDirty(true);
      toast('已撤销删除');
    }
    setRemoved(null);
  }

  function loadSaved(value) {
    setRemote(value);
    setRevision(value.revision);
    setDraft({ name: value.name, description: value.description, purposes: value.purposes });
    setNodes(rfNodes(value));
    setEdges(rfEdges(value));
    setScope({ enabled: value.enabled, scopes: value.scopes });
    select('');
    setDirty(false);
    stash(initial.id, null);
    setRemoved(null);
  }

  async function save() {

    const value = await api(root, 'PUT', graph());
    setRemote(value);
    setRevision(value.revision);
    setDirty(false);
    stash(initial.id, null);
    await reload();
    return value;
  }

  async function action(kind, value) {
    setError('');
    setWarning('');
    setWorking(kind);
    try {
      if (kind === 'save') {
        const saved = await save();
        toast('已保存工作流 v' + saved.revision);
      } else if (kind === 'validate') {
        const check = await api('/flows/validate', 'POST', graph());
        if (check.warnings.length) setWarning(check.warnings.map((item) => item.message).join('；'));
        else toast('节点与连线验证通过');
      } else if (kind === 'run') {
        if (viewMode === 'steps') {
          const validation = await api('/flows/validate', 'POST', graph());
          if (validation.warnings.length) {
            setWarning(validation.warnings.map((item) => item.message).join('；'));
            if (validation.warnings.some((item) => item.code !== 'untrusted_runner')) return;
          }
        }
        if (dirty) await save();
        setRun(null);
        const started = await api(root + '/run', 'POST', { inputs: value ?? inputs });
        setRunId(started.id);
        setModal('');
        toast('已启动工作流');
      } else if (kind === 'history') {
        setHistory(await api(root + '/history'));
        setComparison(null);
        setModal('history');
      } else if (kind === 'restore') {
        const latest = await api(root);
        const next = await api(root + '/restore', 'POST', { ...value, revision: latest.revision });
        loadSaved(next);
        setModal('');
        await reload();
        toast('已保存为新版本');
      } else if (kind === 'compare') {
        const older = await api(root + '/revision?version=' + value);
        setComparison({ label: '与 v' + value + ' 相比', ...summarizeChanges(graph(), older) });
      } else if (kind === 'scope') {
        const saved = dirty ? await save() : await api(root);
        const next = await api(root + '/permissions', 'PATCH', { revision: saved.revision, ...scope });
        loadSaved(next);
        await reload();
        setModal('');
        toast('已保存流程权限');
      } else if (kind === 'stop') {
        await api('/runs/' + encoded(runId) + '/stop', 'POST', {});
        toast('当前节点结束后会停止');
      }
    } catch (problem) {
      setError(problem.message);
      if (problem.code === 'flow_conflict') {
        setHistory(await api(root + '/history').catch(() => null));
        setModal('history');
      }
    } finally {
      setWorking('');
    }
  }

  const inProgress = runId && (!run || !terminal.has(run.status));
  const nodeTypes = isWorkflow ? orchestrationNodes : Object.keys(NODE_TYPES).filter((id) => !NODE_TYPES[id].workflowOnly);
  const otherNodes = isWorkflow ? Object.keys(NODE_TYPES).filter((id) => !orchestrationNodes.includes(id)) : [];
  const provided = data.assets.filter((asset) => asset.usage?.providers.some((p) => p.id === 'flow:' + initial.id));
  function nodeMenu(ids) {
    return ids.map((id) => {
      const item = isWorkflow && id === 'flow' ? workflowFlowNode : NODE_TYPES[id];
      return <button key={id} type="button" onClick={() => append(id)}>
        <span className={'node-label tone-' + item.tone}><Icon name={item.icon} size={17} /></span>
        <span><strong>{item.label}</strong><small>{item.summary}</small></span>
      </button>;
    });
  }
  return <div className={'flow-editor' + (viewMode === 'steps' ? ' simple-editor' : '') + (isWorkflow ? ' orchestration-editor' : '')} data-enter>
    <div className="flow-editor-title">
      <div className="flow-name-group"><IconButton icon="left" label="返回工作流列表" onClick={onBack} />
        <div><h1>{draft.name}</h1><p>{isWorkflow && <span className="orchestration-label">Agent Workflow</span>}{dirty ? '有未保存修改' : 'v' + revision + ' · ' + remote.updatedBy}</p></div></div>
      <div className="flow-actions">
        <div className="mode-tabs" aria-label="编辑方式">
          <Button aria-pressed={viewMode === 'steps'} onClick={() => setViewMode('steps')}>步骤</Button>
          <Button aria-pressed={viewMode === 'canvas'} onClick={() => setViewMode('canvas')}>画布</Button>
        </div>

        <IconButton icon="settings" label="流程设置" onClick={() => setModal('settings')} />

        <IconButton icon="history" label="版本与草稿" onClick={() => action('history')} />
        <IconButton icon="download" label="导出流程 JSON" onClick={() => saveFile(draft.name + '.flow.json', JSON.stringify(graph(), null, 2))} />
        <Button icon="save" onClick={() => action('save')} busy={working === 'save'} disabled={Boolean(working)}>保存流程</Button>
        {viewMode === 'canvas' && <Button icon="play" variant="primary" onClick={() => {
          const defaults = nodes.filter((node) => node.data.kind === 'input').map((node) => node.data.config.value)
            .filter((value) => value && typeof value === 'object' && !Array.isArray(value));
          setInputs(Object.assign({}, ...defaults));
          setModal('run');
        }} disabled={Boolean(inProgress) || Boolean(working)}>
          运行流程</Button>}
      </div>
    </div>
    {provided.length > 0 && <details className="flow-provided"><summary>此流程提供的条目 · {provided.length}</summary>
      <div className="wrap-actions">{provided.map((asset) => <Button key={asset.id} onClick={() => onAsset(asset.id)}>{asset.name}</Button>)}</div>
    </details>}
    {(error || warning) && <div className="flow-alert"><Notice variant={error ? 'error' : 'info'}>{error || warning}</Notice></div>}
    {removed && <div className="workflow-node-undo" role="status"><span>已删除「{removed.title}」</span>
      <Button onClick={undoRemoval}>撤销删除</Button>
    </div>}
    {viewMode === 'steps' ? <Steps graph={graph()} assets={data.assets} flows={data.flows.filter((item) => item.id !== initial.id && item.enabled)}
      onUpdate={(id, config) => changeNode(id, { config })} onRename={(id, title) => changeNode(id, { title })}
      onInsert={appendInSteps} onAddEndpoint={addStepEndpoint} onRemove={removeNode}
      harnesses={data.harnesses} onCanvas={(nodeId) => {
        setViewMode('canvas');
        if (typeof nodeId === 'string') { select(nodeId); selectEdge(''); showInspector(true); }
      }} onRun={() => action('run', {})}
      running={working === 'run' || inProgress} run={run} runId={runId} onRunDetail={onRunDetail} /> : <>
    <div className={'board-layout' + (inspection ? '' : ' inspector-hidden')}>
      <div className="graph-board">
        <ReactFlow nodes={narration} edges={canvasEdges} nodeTypes={types} edgeTypes={edgeTypes} onNodesChange={localChanges} onEdgesChange={localEdges}
          onConnect={connect} onReconnect={reconnect} onNodeClick={(_, node) => pickNode(node.id)}
          onEdgeClick={(_, edge) => { selectEdge(edge.id); select(''); }}
          onPaneClick={() => { select(''); selectEdge(''); }} fitView fitViewOptions={{ padding: '7%', minZoom: 0.22, maxZoom: 1.1 }}
          minZoom={0.15} maxZoom={2} snapToGrid snapGrid={[12, 12]} deleteKeyCode={null} proOptions={{ hideAttribution: true }}
          ariaLabelConfig={{ 'node.a11yDescription.default': '拖动节点调整位置，使用方向键可移动。' }}>
          <Background color="#53545b" gap={22} size={1} />
          <MiniMap pannable zoomable position="bottom-right" style={{ width: 146, height: 86 }}
            ariaLabel="工作流导航图" nodeColor={(node) => nodeColor(node.data.kind)}
            bgColor="#2e2f35" maskColor="rgba(17,17,21,.62)" maskStrokeColor="#8d8e98" maskStrokeWidth={1.5} />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
        <div className="canvas-tools">
          <Button icon="plus" variant="primary" onClick={() => toggleAdding(!adding)} aria-expanded={adding}>添加节点</Button>
          <Button icon="check" onClick={() => action('validate')} busy={working === 'validate'}>检查流程</Button>
          <IconButton icon="search" label="查找节点" onClick={() => { select(''); selectEdge(''); showInspector(true); }} />
          <IconButton icon="panel" label="切换节点检查器" onClick={() => showInspector(!inspection)} aria-pressed={inspection} />
          {adding && <div className="node-menu" aria-label="可添加节点">
            {nodeMenu(nodeTypes)}
            {isWorkflow && <button type="button" onClick={() => append('automation', null, true)}>
              <span className="node-label tone-automation"><Icon name="clock" size={17} /></span>
              <span><strong>定时触发</strong><small>按间隔或每天固定时间启动分支</small></span>
            </button>}
            {otherNodes.length > 0 && <><div className="node-menu-divider" /><span className="node-menu-heading">数据与文本</span>{nodeMenu(otherNodes)}</>}
          </div>}
        </div>
      </div>
      {inspection && <aside className="node-inspector" aria-label="节点检查器">
        <div className="inspector-title"><span><Icon name="sliders" size={17} />节点检查器</span>
          <IconButton icon="close" label="关闭节点检查器" onClick={() => showInspector(false)} /></div>
        {pickedEdge ? <div className="form-stack node-settings">
          <h3>流程连线</h3>
          <p>{nodes.find(({ id }) => id === pickedEdge.source)?.data.title} → {nodes.find(({ id }) => id === pickedEdge.target)?.data.title}</p>
        </div> : <NodeInspector key={chosen?.id || 'none'} node={chosen} nodes={nodes} onPick={findNode} assets={data.assets}
          flows={data.flows} activeFlow={initial.id} harnesses={data.harnesses} isWorkflow={isWorkflow}
          onChange={changeNode}
          edges={edges} onBranchTarget={setBranchTarget}
          schedulePanel={chosen && isAutomationTrigger(chosen.data.kind, chosen.data.config) ?
            <WorkflowSchedulePanel key={chosen.id} flowId={initial.id} nodeId={chosen.id} revision={revision}
              toast={toast} beforeEnable={() => dirty ? save() : undefined}>
              {timerRoutes.length <= 1 && <Field label="定时后执行">
                <select value={timerRoutes[0]?.target || ''} onChange={(event) => setBranchTarget(chosen.id, 'out', event.target.value)}>
                  <option value="">选择下一步</option>
                  {nodes.filter((node) => node.id !== chosen.id && node.data.kind !== 'input' &&
                      !isAutomationTrigger(node.data.kind, node.data.config)).map((node) =>
                    <option key={node.id} value={node.id}>{node.data.title}</option>)}
                </select>
              </Field>}
            </WorkflowSchedulePanel> : null}
          onWorkerSetup={() => setWorkerNodeId(chosen.id)}
          nodeLog={run?.nodes.find((node) => node.id === chosen?.id)} />}
      </aside>}
    </div>
    <div className="flow-footer">
      <span>{nodes.length} 个节点 <i /> {edges.length} 条连线</span>
      {runId ? <div><Status status={run?.status || 'queued'} />
        {inProgress && <Button icon="stop" onClick={() => action('stop')}>停止后续节点</Button>}
        <button type="button" className="text-button" onClick={() => onRunDetail(runId)}>查看运行结果<Icon name="right" size={15} /></button>
      </div> : <span>{isWorkflow ? '把同一输出连到多个节点可并行执行' : '拖动端口连线 · 选中节点修改参数'}</span>}
    </div>
    </>}
    {scheduleOpen && <LegacyWorkflowSchedule flow={remote} toast={toast} onSaved={setLegacySchedule} onClose={() => setScheduleOpen(false)} />}
    {workerNode && <WorkflowWorkerSetup host={data.harnesses.find(({ id }) => id === workerNode.data.config.hostId)}
      toast={toast} onClose={() => setWorkerNodeId('')} onCreated={async (profile) => {
      await reload();
      const target = nodes.find((node) => node.id === workerNodeId);
      if (target) changeNode(target.id, { config: { ...target.data.config, hostId: profile.id } });
    }} />}
    {modal === 'run' && <Overlay title="运行工作流" subtitle={draft.name} onClose={() => setModal('')} busy={working === 'run'}
      footer={<><Button onClick={() => setModal('')}>取消</Button><Button icon="play" variant="primary"
        busy={working === 'run'} onClick={() => action('run')}>开始运行</Button></>}>
      <WorkflowValueEditor label="运行输入" kind="object" value={inputs} onChange={setInputs}
        hint="可以直接填写或添加参数。" />
      {error && <Notice variant="error">{error}</Notice>}
    </Overlay>}
    {modal === 'settings' && <Overlay title="流程设置" drawer onClose={() => setModal('')}
      footer={<Button icon="save" variant="primary" onClick={() => action('scope')} busy={working === 'scope'}>保存流程设置</Button>}>
      <div className="form-stack">
        <Field label="流程名称"><input value={draft.name} onChange={(event) => { setDraft({ ...draft, name: event.target.value }); setDirty(true); }} /></Field>
        <Field label="用途简介"><textarea rows={3} value={draft.description} onChange={(event) => { setDraft({ ...draft, description: event.target.value }); setDirty(true); }} /></Field>
        <div className="field"><span>用途</span><PurposeChooser values={draft.purposes} onChange={(purposes) => { setDraft({ ...draft, purposes }); setDirty(true); }} /></div>
        <div className="setting-row"><strong>启用工作流</strong><Switch checked={scope.enabled} label="启用工作流" onChange={(enabled) => setScope({ ...scope, enabled })} /></div>
        {legacySchedule?.revision && <Button icon="clock" onClick={() => { setModal(''); setScheduleOpen(true); }}>
          查看原有流程定时
        </Button>}
        <label className="check-row"><input type="checkbox" checked={scope.scopes === null}
          onChange={(event) => setScope({ ...scope, scopes: event.target.checked ? null : [] })} />所有 Harness 都可调用</label>
        {scope.scopes !== null && data.harnesses.map((item) =>
          <label key={item.id} className="check-row"><input type="checkbox" checked={scope.scopes.includes(item.id)}
            onChange={(event) => setScope({ ...scope, scopes: event.target.checked ? [...scope.scopes, item.id] : scope.scopes.filter((id) => id !== item.id) })} />{item.name}</label>)}

        {error && <Notice variant="error">{error}</Notice>}
      </div>
    </Overlay>}

    {nodeToDelete && <Overlay title="删除节点" subtitle={nodeToDelete.title} icon={<Icon name="trash" />} onClose={() => setNodeToDelete(null)}
      footer={<><Button onClick={() => setNodeToDelete(null)}>取消</Button>
        <Button icon="trash" className="danger-text" onClick={() => removeNode(nodeToDelete.id, true)}>删除节点</Button></>}>
      <p>连线将一同移除。{nodeToDelete.detached.join('、')}将成为独立的执行起点。</p>
    </Overlay>}
    {modal === 'history' && <Overlay drawer title="版本与草稿" subtitle={draft.name} onClose={() => setModal('')}>
      <div className="form-stack">
        {error && <Notice variant="error">{error}</Notice>}
        {restored?.revision !== undefined && restored.revision < remote.revision &&
          <Notice>这个窗口有一份较早的本地草稿，保存时会生成冲突草稿。</Notice>}
        {!!history?.drafts.length && <div>
          <h3>冲突草稿</h3>
          {history.drafts.map((item) => <div className="version-row" key={item.id}>
            <span><strong>{item.actor}</strong><small>{time(item.createdAt)} · 基于 v{item.baseRevision}</small></span>
            <div className="wrap-actions">
              <Button onClick={() => setComparison({ label: '与此草稿相比', ...summarizeChanges(graph(), item) })}>比较</Button>
              <Button variant="primary" onClick={() => action('restore', { draftId: item.id })} busy={working === 'restore'}>应用草稿</Button>
            </div>
          </div>)}
        </div>}
        <div><h3>已保存版本</h3>
          {history?.versions.map((version) => <div className="version-row" key={version.revision}>
            <span><strong>v{version.revision} · {version.updatedBy}</strong><small>{time(version.updatedAt)} · {version.nodeCount} 个节点</small></span>
            <div className="wrap-actions">
              <Button onClick={() => action('compare', version.revision)} busy={working === 'compare'}>比较</Button>
              <Button disabled={version.revision === history.versions[0].revision} onClick={() => action('restore', { from: version.revision })}
                busy={working === 'restore'}>恢复此版本</Button>
            </div>
          </div>)}
        </div>
        {comparison && <div className="diff-summary"><h3>{comparison.label}</h3>
          <p>新增 {comparison.added.length} · 修改 {comparison.changed.length} · 移除 {comparison.removed.length}</p>
          <p>{[...comparison.added, ...comparison.changed, ...comparison.removed].join('、') || '节点内容一致'}</p>
          <p>连线数差异 {comparison.edgeCount}</p></div>}
      </div>
    </Overlay>}
  </div>;
}
