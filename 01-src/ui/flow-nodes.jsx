import React, { useEffect, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, Handle, Position, getSmoothStepPath, useUpdateNodeInternals } from '@xyflow/react';
import { CONDITION_BRANCH_LIMIT, CONDITION_RULES, NODE_TYPES, conditionCases, conditionPorts,
  isAutomationTrigger, typeLabel } from '../shared/catalog.mjs';
import { Button, Field, Icon, IconButton, Notice, Status, STATUS_TEXT } from './components.jsx';
import { nodeColor } from './flow-preview.jsx';
import { WorkflowReferenceText, WorkflowValueEditor, workflowReferences } from './workflow-values.jsx';
import './node-controls.css';

export function GraphEdge(props) {
  const { id, data, label, selected, markerEnd, markerStart, style, interactionWidth } = props;
  const [path, x, y] = getSmoothStepPath(props);
  return <>
    <BaseEdge {...{ id, path, label, markerEnd, markerStart, style, interactionWidth }} labelX={x} labelY={y} />
    {selected && <EdgeLabelRenderer>
      <div className="graph-edge-actions nodrag nopan" style={{ transform: 'translate(-50%, -100%) translate(' + x + 'px,' + y + 'px)' }}>
        <IconButton icon="trash" label="删除连线" onClick={(event) => {
          event.stopPropagation();
          data.onRemove(id);
        }} />
      </div>
    </EdgeLabelRenderer>}
  </>;
}

export function GraphNode({ id, data, selected }) {
  const spec = NODE_TYPES[data.kind];
  const trigger = isAutomationTrigger(data.kind, data.config);
  const hasInput = data.kind !== 'input' && !trigger;
  const hasOutput = data.kind !== 'output';
  const fork = data.kind === 'condition';
  const ports = fork ? conditionPorts(data.config) : [];
  const portIds = ports.map(({ id }) => id).join(',');
  const updateInternals = useUpdateNodeInternals();
  useEffect(() => { updateInternals(id); }, [id, hasInput, portIds, updateInternals]);
  return <div className={'graph-node' + (selected ? ' graph-selected' : '') + (data.status ? ' graph-' + data.status : '')}
    style={{ '--node-accent': nodeColor(data.kind) }}>
    {hasInput && <Handle id="in" type="target" position={Position.Left} className="graph-handle" aria-label="输入端口" />}
    {hasOutput && !fork && <Handle id="out" type="source" position={Position.Right} className="graph-handle" aria-label="输出端口" />}
    <div className="graph-node-head"><span><Icon name={trigger ? 'clock' : spec.icon} size={17} /></span><small>{trigger ? '定时触发' : data.label || spec.label}</small>
      {data.status && <span className="graph-state" title={STATUS_TEXT[data.status] || data.status}>
        <Icon name={data.status === 'success' ? 'check' : data.status === 'failed' ? 'error' : 'clock'} size={12} />
        <span className="visually-hidden">{STATUS_TEXT[data.status] || data.status}</span>
      </span>}
    </div>
    <div className="graph-node-title"><strong>{data.title}</strong>
      <div className="graph-node-actions nodrag nopan" role="group" aria-label={data.title + '的操作'}>
        <IconButton icon="pencil" label={'编辑节点 ' + data.title} onClick={(event) => {
          event.stopPropagation();
          data.onEdit(id);
        }} />
        <IconButton icon="trash" label={'删除节点 ' + data.title} onClick={(event) => {
          event.stopPropagation();
          data.onRemove(id);
        }} />
      </div>
    </div>
    <span className="graph-annotation">{trigger ? '流程入口' : data.annotation || spec.summary}</span>
    {fork && <div className="condition-ports">{ports.map(({ id: port, label }) =>
      <div className={'condition-port' + (port === 'false' ? ' otherwise' : '')} key={port}>
        <small title={label}>{label}</small>
        <Handle id={port} type="source" position={Position.Right}
          className={'graph-handle ' + (port === 'false' ? 'graph-false' : 'graph-true')} aria-label={label} />
      </div>)}</div>}
    {(data.parallel || data.joins) && <div className="graph-routing">
      {data.joins && <span><Icon name="route" size={12} />汇合</span>}
      {data.parallel && <span><Icon name="split" size={12} />并行</span>}
    </div>}
  </div>;
}

const unaryRules = new Set(['truthy', 'exists', 'empty']);

function branchTargets(nodes, edges, nodeId) {
  const ancestors = new Set([nodeId]);
  for (const id of ancestors) {
    for (const edge of edges) if (edge.target === id) ancestors.add(edge.source);
  }
  return nodes.filter(({ id, data }) => !ancestors.has(id) && data.kind !== 'input' && !isAutomationTrigger(data.kind, data.config));
}

function BranchDestination({ handle, source, nodes, edges, destinations, onTarget }) {
  const connected = edges.filter((edge) => edge.source === source && edge.sourceHandle === handle);
  const nameFor = (id) => nodes.find((node) => node.id === id)?.data.title || id;
  if (connected.length > 1) {
    return <div className="condition-connected"><small>下一步</small>{connected.map(({ id, target }) =>
      <span key={id}>{nameFor(target)}</span>)}</div>;
  }
  const current = connected[0]?.target || '';
  return <Field label="下一步">
    <select value={current} onChange={(event) => onTarget(source, handle, event.target.value)}>
      <option value="">{current ? '断开连线' : '选择已有节点'}</option>
      {current && !destinations.some(({ id }) => id === current) && <option value={current}>{nameFor(current)}</option>}
      {destinations.map(({ id, data }) => <option key={id} value={id}>{data.title}</option>)}
    </select>
  </Field>;
}

function ConditionEditor({ node, nodes, edges, references, changed, onTarget }) {
  const config = node.data.config;
  const cases = conditionCases(config);
  const [open, setOpen] = useState(cases[0].id);
  const [confirm, setConfirm] = useState('');
  const destinations = branchTargets(nodes, edges, node.id);

  function updateCase(id, patch) {
    changed('branches', cases.map((branch) => branch.id === id ? { ...branch, ...patch } : branch));
  }

  function moveCase(index, offset) {
    const reordered = [...cases];
    [reordered[index], reordered[index + offset]] = [reordered[index + offset], reordered[index]];
    changed('branches', reordered);
  }

  function addCase() {
    const id = 'branch_' + crypto.randomUUID().slice(0, 8);
    const used = new Set(cases.map(({ label }) => label));
    let position = cases.length + 1;
    while (used.has('分支 ' + position)) position++;
    changed('branches', [...cases, { id, label: '分支 ' + position, operator: 'equals', compare: '' }]);
    setOpen(id);
  }

  function removeCase(id) {
    const remaining = cases.filter((branch) => branch.id !== id);
    if (open === id) setOpen(remaining[0].id);
    changed('branches', remaining);
    setConfirm('');
  }

  function resetSource(id) {
    changed('branches', cases.map((branch) => {
      if (branch.id !== id) return branch;
      const { value, ...withSharedSource } = branch;
      return withSharedSource;
    }));
  }

  const destinationProps = { source: node.id, nodes, edges, destinations, onTarget };
  return <section className="condition-editor form-stack" aria-label="分支设置">
    <WorkflowValueEditor label="判断依据" value={config.value} onChange={(value) => changed('value', value)} compact
      references={references} hint="选择流程输入、上一步结果，或填写固定值。" />
    <div className="condition-heading"><strong>分支</strong><small>从上到下，执行第一个满足的分支</small></div>
    <div className="condition-cases">
      {cases.map((branch, index) => {
        const override = Object.hasOwn(branch, 'value');
        return <section key={branch.id} className="condition-case">
          <div className="condition-case-heading">
            <button type="button" className="condition-case-toggle" aria-expanded={open === branch.id}
              onClick={() => setOpen(open === branch.id ? '' : branch.id)}>
              <Icon name={open === branch.id ? 'down' : 'chevron'} size={14} />
              <span><strong>{branch.label || '分支 ' + (index + 1)}</strong><small>{CONDITION_RULES[branch.operator]}</small></span>
            </button>
            <div className="condition-case-actions">
              <IconButton icon="arrow-out" label="上移分支" disabled={index === 0} onClick={() => moveCase(index, -1)} />
              <IconButton icon="lower" label="下移分支" disabled={index === cases.length - 1} onClick={() => moveCase(index, 1)} />
              <IconButton icon="trash" label="删除分支" disabled={cases.length <= 1} onClick={() => {
                if (edges.some((edge) => edge.source === node.id && edge.sourceHandle === branch.id)) setConfirm(branch.id);
                else removeCase(branch.id);
              }} />
            </div>
          </div>
          {confirm === branch.id && <div className="condition-case-body">
            <small>删除会同时断开这个分支的连线。</small>
            <div className="wrap-actions"><Button onClick={() => setConfirm('')}>取消</Button>
              <Button className="danger-text" onClick={() => removeCase(branch.id)}>删除该分支</Button></div>
          </div>}
          {open === branch.id && <div className="condition-case-body">
            <Field label="分支名称"><input maxLength={60} value={branch.label} onChange={(event) => updateCase(branch.id, { label: event.target.value })} /></Field>
            <Field label="满足条件"><select value={branch.operator}
              onChange={(event) => updateCase(branch.id, { operator: event.target.value })}>
              {Object.entries(CONDITION_RULES).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
            </select></Field>
            {!unaryRules.has(branch.operator) && <WorkflowValueEditor label="比较值" value={branch.compare ?? null}
              onChange={(compare) => updateCase(branch.id, { compare })} references={references} compact />}
            <BranchDestination handle={branch.id} {...destinationProps} />
            <label className="check-row condition-override">
              <input type="checkbox" checked={override} onChange={(event) => event.target.checked ?
                updateCase(branch.id, { value: config.value }) : resetSource(branch.id)} />使用单独的判断依据
            </label>
            {override && <WorkflowValueEditor label="本分支判断依据" value={branch.value} references={references} compact
              onChange={(value) => updateCase(branch.id, { value })} />}
          </div>}
        </section>;
      })}
    </div>
    <Button icon="plus" onClick={addCase} disabled={cases.length >= CONDITION_BRANCH_LIMIT}>添加分支</Button>
    <div className="condition-fallback form-stack">
      <div className="condition-heading"><strong>否则</strong><small>以上条件都不满足</small></div>
      <Field label="兜底分支名称"><input maxLength={60} value={config.fallbackLabel ?? '否则'}
        onChange={(event) => changed('fallbackLabel', event.target.value)} /></Field>
      <BranchDestination handle="false" {...destinationProps} />
    </div>
  </section>;
}

function endpointLocation(url, baseUrl) {
  try {
    const host = new URL(url, baseUrl || undefined).hostname;
    return host === 'localhost' || host === '[::1]' || host.startsWith('127.') ? '本机' : '远程';
  } catch {
    return 'API';
  }
}

function ExecutionTarget({ kind, current, assets, harnesses, changed, onWorkerSetup }) {
  if (kind === 'harness') {
    const host = harnesses.find((item) => item.id === current.hostId);
    return <>
      <Field label="目标 Harness">
        <select value={current.hostId || ''} onChange={(event) => changed('hostId', event.target.value)}>
          <option value="">选择接入目标</option>
          {current.hostId && !host && <option value={current.hostId}>未找到 · {current.hostId}</option>}
          {harnesses.map((item) => <option disabled={!item.enabled && item.id !== current.hostId}
            key={item.id} value={item.id}>{item.name}{!item.enabled ? '（停用）' : ''}</option>)}
        </select>
      </Field>
      <div className="workflow-target-note">
        <Icon name="plug" size={15} />
        <div>
          <strong>{host?.enabled ? '通过 Worker 领取任务' : '登记一个执行当前任务的 Worker'}</strong>
          {host?.enabled && <small>请在目标环境启动 AgentTB 工作进程，客户端 ID 为 <code>{host.id}</code>。</small>}
          <Button icon="plug" className="workflow-worker-button" onClick={onWorkerSetup}>一键接入</Button>
        </div>
      </div>
    </>;
  }
  const model = kind === 'model';
  const choices = assets.filter((asset) => model ? asset.type === 'api' && asset.runner?.kind === 'http' && asset.runner.method === 'POST' && !asset.runner.url.includes('{{') :
    ['automation', 'script', 'api'].includes(asset.type) && asset.runner);
  return <>
    <Field label={model ? '模型 API' : '自动化工具'}>
      <select value={current.assetId || ''} onChange={(event) => changed('assetId', event.target.value)}>
        <option value="">从工具库选择</option>
        {current.assetId && !choices.some((asset) => asset.id === current.assetId) &&
          <option value={current.assetId}>引用暂不可用 · {current.assetId}</option>}
        {choices.map((asset) => <option key={asset.id} value={asset.id} disabled={!asset.enabled && asset.id !== current.assetId}>
          {asset.name} · {model ? endpointLocation(asset.runner.url, assets.find((item) => item.id === asset.runner.connectionId)?.connection?.baseUrl) : typeLabel(asset.type)}
          {!asset.enabled ? '（停用）' : !asset.trusted ? '（待授权）' : ''}
        </option>)}
      </select>
    </Field>
    {choices.length === 0 && <div className="workflow-target-note">
      <Icon name={model ? 'bot' : 'zap'} size={15} />
      <div>
        <strong>{model ? '先配置一个模型 API' : '先配置一个可执行工具'}</strong>
        <small>{model ? '在 API 条目的执行入口配置 HTTP POST 和固定的 Chat Completions 地址，再启用执行权限。' : '支持库中设有执行方式的脚本、API 和自动化工具。'}</small>
        <a href={model ? '#library/api' : '#library'}>打开工具库</a>
      </div>
    </div>}
  </>;
}

export function NodeInspector({ node, nodes, edges = [], onPick, assets, flows, activeFlow, harnesses, isWorkflow, onChange,
  nodeLog, onWorkerSetup, onBranchTarget, schedulePanel }) {
  const [query, setQuery] = useState('');
  const filtered = nodes.filter((entry) => entry.data.title.toLowerCase().includes(query.trim().toLowerCase()) ||
    NODE_TYPES[entry.data.kind].label.toLowerCase().includes(query.trim().toLowerCase()));
  if (!node) return <div className="node-outline">
    <div className="outline-title"><h3>流程节点</h3><span>{nodes.length}</span></div>
    {nodes.length > 0 && <label className="search node-search"><Icon name="search" size={15} />
      <input type="search" aria-label="查找节点" placeholder="查找节点" value={query} onChange={(event) => setQuery(event.target.value)} />
    </label>}
    {filtered.length ? filtered.map((entry) => {
      const spec = NODE_TYPES[entry.data.kind];
      return <button key={entry.id} type="button" onClick={() => onPick(entry.id)} className="outline-item">
        <span className={'node-label tone-' + spec.tone}><Icon name={spec.icon} size={16} /></span>
        <span><strong>{entry.data.title}</strong><small>{spec.label}</small></span><Icon name="chevron" size={14} />
      </button>;
    }) : <p className="muted-small">{query ? '未找到匹配的节点' : '添加第一个节点即可开始编辑。'}</p>}
  </div>;
  const current = node.data.config;
  const kind = node.data.kind;
  const spec = NODE_TYPES[kind];
  const changed = (key, value) => onChange(node.id, { config: { ...current, [key]: value } });
  const references = workflowReferences(nodes, edges, node.id);
  const trigger = isAutomationTrigger(kind, current);
  const child = kind === 'flow' ? flows.find((entry) => entry.id === current.flowId) : null;
  return <div className="form-stack node-settings">
    <div className="inspector-part-title"><span className={'node-label tone-' + spec.tone}>
      <Icon name={spec.icon} size={15} />{isWorkflow && kind === 'flow' ? 'Tools Use Flow' : spec.label}</span></div>
    <Field label="节点名称"><input value={node.data.title} onChange={(event) => onChange(node.id, { title: event.target.value })} /></Field>
    {kind === 'input' && <WorkflowValueEditor label="默认输入" value={current.value}
      onChange={(value) => changed('value', value)} hint="运行时输入可覆盖同名字段。" />}
    {kind === 'template' && <WorkflowReferenceText label="模板文本" value={current.text} rows={7}
      onChange={(value) => changed('text', value)} references={references} />}
    {['asset', 'tool'].includes(node.data.kind) && <>
      <Field label={node.data.kind === 'asset' ? '选择库内资产' : '选择可执行工具'}>
        <select value={current.assetId} onChange={(event) => changed('assetId', event.target.value)}>
          <option value="">请选择</option>
          {current.assetId && !assets.some((asset) => asset.id === current.assetId) && <option value={current.assetId}>资源待导入 · {current.assetId}</option>}
          {assets.filter((asset) => node.data.kind === 'asset' || asset.runner || asset.id === current.assetId).map((asset) =>
            <option key={asset.id} value={asset.id}>{asset.name} · {typeLabel(asset.type)}{!asset.enabled ? '（停用）' : ''}</option>)}
        </select>
      </Field>
      {node.data.kind === 'asset' ? <>
        <Field label="相对文件路径" hint="留空会读取工具的主文件。"><input value={current.path || ''} onChange={(event) => changed('path', event.target.value)} /></Field>
        <Field label="读取结果"><select value={current.format} onChange={(event) => changed('format', event.target.value)}>
          <option value="text">文本内容</option><option value="json">JSON 对象</option><option value="path">文件路径与元数据</option>
        </select></Field>
      </> : <WorkflowValueEditor label="工具输入" value={current.args}
        onChange={(value) => changed('args', value)} references={references} />}
    </>}
    {kind === 'automation' && <Field label="自动化方式">
      <select value={trigger ? 'trigger' : 'action'} onChange={(event) => changed('mode', event.target.value)}>
        <option value="action">执行工具</option><option value="trigger">定时触发</option>
      </select>
    </Field>}
    {trigger && schedulePanel}
    {spec.workflowOnly && !trigger && <>
      <ExecutionTarget kind={kind} assets={assets} harnesses={harnesses} current={current} changed={changed} onWorkerSetup={onWorkerSetup} />
      {kind === 'model' && <Field label="模型名称" hint="填写该 API 提供的模型 ID。">
        <input value={current.model || ''} placeholder="例如 qwen3" onChange={(event) => changed('model', event.target.value)} />
      </Field>}
      {kind === 'automation' ?
        <WorkflowValueEditor label="自动化参数" value={current.args} references={references}
          onChange={(value) => changed('args', value)} /> : <>
        <WorkflowReferenceText label="任务指令" hint="说明要执行的任务和期望的输出。" value={current.prompt}
          references={references} onChange={(value) => changed('prompt', value)} />
        <WorkflowValueEditor label="任务数据" value={current.input} references={references}
          onChange={(value) => changed('input', value)} />
      </>}
      {kind === 'harness' && <Field label="超时（秒）" hint="包含等待工作进程领取任务的时间。">
        <input type="number" min="1" max="1800" value={current.timeoutSeconds ?? 300}
          onChange={(event) => changed('timeoutSeconds', event.target.value === '' ? '' : Number(event.target.value))} />
      </Field>}
    </>}
    {kind === 'condition' && <ConditionEditor node={node} nodes={nodes} edges={edges}
      references={references} changed={changed} onTarget={onBranchTarget} />}
    {node.data.kind === 'flow' && <>
      <Field label={isWorkflow ? '选择 Tools Use Flow' : '已保存的子流程'}><select value={current.flowId || ''} onChange={(event) => changed('flowId', event.target.value)}>
        <option value="">{isWorkflow ? '选择工具流程' : '选择子流程'}</option>
        {current.flowId && !flows.some((item) => item.id === current.flowId) && <option value={current.flowId}>引用暂不可用 · {current.flowId}</option>}
        {flows.filter((flow) => flow.id === current.flowId || (flow.id !== activeFlow && flow.kind !== 'workflow' && flow.enabled))
          .map((flow) => <option key={flow.id} value={flow.id}>{flow.name}{flow.kind === 'workflow' ? '（请更换为 Tools Use Flow）' : !flow.enabled ? '（停用）' : ''}</option>)}
      </select></Field>
      <Field label="锁定版本（可选）"><input value={current.version ?? ''} type="number" min="1"
        onChange={(event) => changed('version', event.target.value)} /></Field>
      {child && Number(current.version) !== child.revision && <Button icon="lock" onClick={() => changed('version', child.revision)}>锁定当前 v{child.revision}</Button>}
      <WorkflowValueEditor label="子流程输入" value={current.inputs} references={references} onChange={(value) => changed('inputs', value)} />
    </>}
    {node.data.kind === 'output' && <>
      <WorkflowValueEditor label="输出内容" value={current.value} references={references} onChange={(value) => changed('value', value)} />
      <Field label="输出文件（可选）" hint="文件保存在当前运行目录。"><input value={current.file || ''} placeholder="result.md"
        onChange={(event) => changed('file', event.target.value)} /></Field>
    </>}
    {nodeLog && <div className="border-top form-stack">
      <div className="pane-title"><h3>本次节点结果</h3><Status status={nodeLog.status} /></div>
      {nodeLog.error && <Notice variant="error">{nodeLog.error}</Notice>}
      {kind === 'condition' && nodeLog.branch !== undefined && <small>选中分支 {conditionPorts(current).find(({ id }) => id === nodeLog.branch)?.label ?? nodeLog.branch}</small>}
      {nodeLog.result !== undefined && <pre className="code-block node-result">{typeof nodeLog.result === 'string' ?
        nodeLog.result : JSON.stringify(nodeLog.result, null, 2)}</pre>}
    </div>}
  </div>;
}
