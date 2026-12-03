import React, { useState } from 'react';
import { isAutomationTrigger, NODE_TYPES } from '../shared/catalog.mjs';
import { canInsertStep, orderedSteps } from '../shared/steps.mjs';
import { Button, Field, Icon, IconButton, Notice, Status } from './components.jsx';
import { encoded } from './api.js';
import { WorkflowValueEditor } from './workflow-values.jsx';

const names = {
  title: '产品名称', text: '输入内容', value: '处理内容', prompt: '需求', topic: '主题', description: '说明',
};
const showName = (key) => names[key] || key;
const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value);
const startKinds = new Set(['input', 'asset']);
const textKinds = new Set(['skill', 'shot', 'prompt', 'rule', 'knowledge', 'template', 'script', 'dataset', 'hook', 'agent']);
const labelOfSource = (node) => node.type === 'input' ? node.title : node.title + '的结果';

function ValueField({ label, value, onChange, multiline = false }) {
  if (typeof value === 'boolean') {
    return <label className="check-row"><input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />{label}</label>;
  }
  if (typeof value === 'number') {
    return <Field label={label}><input type="number" value={value} onChange={(event) => {
      if (event.target.value !== '') onChange(Number(event.target.value));
    }} /></Field>;
  }
  if (typeof value === 'object' && value !== null) return <WorkflowValueEditor {...{ label, value, onChange }} compact />;
  if (multiline) return <Field label={label}><textarea rows={3} value={value ?? ''} onChange={(event) => onChange(event.target.value)} /></Field>;
  return <Field label={label}><input value={value ?? ''} onChange={(event) => onChange(event.target.value)} /></Field>;
}

function sourceChoices(parents) {
  const options = parents.map((node) => ['{{nodes.' + node.id + '}}', labelOfSource(node)]);
  for (const node of parents) if (node.type === 'input' && isRecord(node.config.value)) {
    for (const name of Object.keys(node.config.value)) {
      if (!/^[\p{L}\p{M}\p{N}_-]+$/u.test(name)) continue;
      options.push(['{{nodes.' + node.id + '.' + name + '}}', node.title + ' · ' + showName(name)]);
    }
  }
  if (parents.length) options.push(['{{previous}}', '最近一个上游步骤的结果']);
  return options;
}

function BoundField({ label, value, parents, onChange, multiline = false }) {
  const options = sourceChoices(parents);
  const field = typeof value === 'string' ? /^\{\{nodes\.([A-Za-z0-9_-]+)\.([\p{L}\p{M}\p{N}_.-]+)\}\}$/u.exec(value) : null;
  const parent = field && parents.find((node) => node.id === field[1]);
  if (parent && !options.some(([key]) => key === value)) {
    const title = field[2] === 'markdown' ? 'Markdown 清单' : '指定结果';
    options.push([value, parent.title + ' · ' + title]);
  }
  if (!options.length) return <ValueField label={label} value={value} onChange={onChange} multiline={multiline} />;
  const linked = options.some(([key]) => key === value);
  const custom = typeof value === 'string' && !linked && value.includes('{{');
  return <div className="bound-field">
    <Field label={label + '用什么'}>
      <select aria-label={label + '用什么'} value={linked ? value : custom ? 'custom' : 'manual'}
        onChange={(event) => onChange(event.target.value === 'manual' ? '' : event.target.value)}>
        <option value="manual">手动填入</option>
        {custom && <option value="custom" disabled>使用流程中的设置</option>}
        {options.map(([key, title]) => <option value={key} key={key}>{title}</option>)}
      </select>
    </Field>
    {!linked && !custom && <ValueField label={label} value={value} onChange={onChange} multiline={multiline} />}
    {custom && <small className="muted-small">可以在画布里编辑这一项。</small>}
  </div>;
}

function resourceChoices(node, assets) {
  const available = assets.filter((item) => item.enabled && item.available);
  if (node.type === 'tool') return available.filter((item) => item.runner && item.trusted);
  const current = assets.find((item) => item.id === node.config.assetId);
  if (current) return available.filter((item) => item.type === current.type);
  return available.filter((item) => (node.config.format || 'text') === 'text' ? textKinds.has(item.type) : true);
}

function StepFields({ node, assets, parents, flows, onUpdate }) {
  const config = node.config;
  const update = (key, value) => onUpdate(node.id, { ...config, [key]: value });
  const refs = sourceChoices(parents).map(([value, label]) => ({ value, label }));
  if (node.type === 'input') {
    const value = config.value;
    if (!isRecord(value)) return <ValueField label="输入内容" multiline value={value} onChange={(text) => update('value', text)} />;
    const fields = Object.keys(value);
    return <div className="step-fields">
      {(fields.length ? fields : ['text']).map((key) => <ValueField key={key}
        label={showName(key)} value={value[key]} multiline={key === 'text' || key === 'prompt'}
        onChange={(field) => update('value', { ...value, [key]: field })} />)}
      <details className="step-options">
        <summary>管理输入字段</summary>
        <WorkflowValueEditor label="默认输入" value={value} kind="object" compact onChange={(value) => update('value', value)} />
      </details>
    </div>;
  }
  if (node.type === 'asset' || node.type === 'tool') {
    const choices = resourceChoices(node, assets);
    const target = assets.find((item) => item.id === config.assetId);
    const available = choices.some((item) => item.id === config.assetId);
    return <div className="step-fields">
      <Field label={node.type === 'asset' ? (target?.type === 'shot' ? '参考镜头' : '要读取的资料') : '使用的工具'}>
        <select value={config.assetId || ''} onChange={(event) => {
          const assetId = event.target.value;
          onUpdate(node.id, { ...config, assetId, ...(node.type === 'asset' && config.assetId !== assetId ? { path: '' } : {}) });
        }}>
          <option value="">请选择</option>
          {config.assetId && !available && <option value={config.assetId}>{target?.name || '原引用'} · 暂不可用</option>}
          {choices.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
        </select>
      </Field>
      {node.type === 'tool' && <details className="step-options">
        <summary>输入设置</summary>
        <WorkflowValueEditor label="工具参数" value={config.args ?? {}} references={refs} compact
          onChange={(value) => update('args', value)} />
      </details>}
      {node.type === 'asset' && config.path && <small className="muted-small">读取 {config.path}</small>}
    </div>;
  }
  if (node.type === 'template') return <BoundField label="要整理的文字" value={config.text} parents={parents}
    multiline onChange={(value) => update('text', value)} />;
  if (node.type === 'output') return <div className="step-fields">
    <ValueField label="输出文件名" value={config.file || ''} onChange={(value) => update('file', value)} />
    <details className="step-options">
      <summary>输出设置</summary>
      <BoundField label="最终结果" value={config.value} parents={parents} multiline onChange={(value) => update('value', value)} />
    </details>
  </div>;
  if (node.type === 'flow') return <div className="step-fields">
    <Field label="子流程"><select value={config.flowId || ''} onChange={(event) => update('flowId', event.target.value)}>
      <option value="">请选择</option>{config.flowId && !flows.some((item) => item.id === config.flowId) && <option value={config.flowId}>引用暂不可用</option>}
      {flows.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
    </select></Field>
    <details className="step-options">
      <summary>输入设置</summary>
      <WorkflowValueEditor label="子流程输入" value={config.inputs ?? {}} references={refs} compact
        onChange={(value) => update('inputs', value)} />
    </details>
  </div>;
  return <small className="muted-small">{node.type === 'condition' ? '条件满足时和不满足时会走不同的步骤。' : '调用另一条已保存的流程。'} 在画布中查看详细设置。</small>;
}

function StepCard({ node, group, index, parents, run, assets, flows, harnesses, onUpdate, onRename, onCanvas, onRemove }) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState(node.title);
  const result = run?.nodes.find((entry) => entry.id === node.id);
  const spec = NODE_TYPES[node.type];
  return <article className="step-card">
    <header className="step-card-heading">
      <span className="step-index" aria-hidden="true">{group === 'actions' ? index + 1 : <Icon name={spec.icon} size={19} />}</span>
      <div className="step-title">
        {editingTitle ? <form className="step-title-form" onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim()) return;
          onRename(node.id, title.trim());
          setEditingTitle(false);
        }}>
          <input autoFocus required aria-label="步骤名称" maxLength={100} value={title}
            onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => {
              if (event.key === 'Escape') setEditingTitle(false);
            }} />
          <IconButton icon="check" type="submit" label="保存步骤名称" disabled={!title.trim()} />
          <IconButton icon="close" label="取消重命名" onClick={() => setEditingTitle(false)} />
        </form> : <h3>{node.title}</h3>}
        {!!parents.length && <p>用到 {parents.map((parent) => parent.title).join('、')}</p>}
      </div>
      {result && <Status status={result.status} />}
      <div className="step-card-actions" role="group" aria-label={node.title + '的操作'}>
        {!editingTitle && <IconButton icon="pencil" label={'重命名节点 ' + node.title}
          onClick={() => { setTitle(node.title); setEditingTitle(true); }} />}
        <IconButton className="step-delete" icon="trash" label={'删除节点 ' + node.title} onClick={() => onRemove(node.id)} />
      </div>
    </header>
    {spec.workflowOnly ? <div className="setting-row">
      <span>{(node.type === 'harness' ? harnesses.find((item) => item.id === node.config.hostId) :
        assets.find((item) => item.id === node.config.assetId))?.name || spec.label}</span>
      <Button onClick={() => onCanvas(node.id)}>在画布中设置</Button>
    </div> : <StepFields node={node} assets={assets} parents={parents} flows={flows} onUpdate={onUpdate} />}
    {result?.error && <Notice variant="error">{result.error}</Notice>}
  </article>;
}

function AddStep({ assets, prior, flows, onAdd, onClose }) {
  const [kind, setKind] = useState('tool');
  const [chosen, setChosen] = useState('');
  const [source, setSource] = useState(prior.at(-1)?.id || '');
  const eligible = kind === 'flow' ? flows : assets.filter((item) => item.enabled && item.available &&
    (kind === 'tool' ? item.runner && item.trusted : textKinds.has(item.type)));
  return <form className="step-add-panel" onSubmit={(event) => {
    event.preventDefault();
    const selected = eligible.find((item) => item.id === chosen);
    onAdd({ type: kind, source, ...(kind === 'flow' ? { flow: selected } : { asset: selected }) });
  }}>
    <div className="form-grid">
      <Field label="这一步做什么"><select value={kind} onChange={(event) => { setKind(event.target.value); setChosen(''); }}>
        <option value="tool">使用工具</option><option value="asset">读一份资料</option><option value="template">整理文字</option>
        {flows.length > 0 && <option value="flow">运行 Tools Use Flow</option>}
      </select></Field>
      {kind !== 'template' && <Field label={kind === 'tool' ? '选择工具' : kind === 'flow' ? '选择子流程' : '选择资料'}><select value={chosen} onChange={(event) => setChosen(event.target.value)}>
        <option value="">请选择</option>{eligible.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></Field>}
      <Field label="接在哪一步后面"><select value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="">独立执行</option>{prior.map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}
      </select></Field>
    </div>
    <div className="button-row"><small className="muted-small">新步骤的结果会作为最终输出。</small>
      <Button onClick={onClose}>取消</Button><Button variant="primary" type="submit" disabled={kind !== 'template' && !chosen}>添加并连接</Button></div>
  </form>;
}

export function Steps({ graph, assets, flows = [], harnesses = [], onUpdate, onRename, onInsert, onAddEndpoint, onRemove, onCanvas, onRun, running, run, runId, onRunDetail }) {
  const [adding, setAdding] = useState(false);
  const [outputSource, setOutputSource] = useState(null);
  const [error, setError] = useState('');
  const { order, valid } = orderedSteps(graph.nodes, graph.edges);
  const insertion = canInsertStep(graph.nodes, graph.edges);
  const outputChoices = order.filter((node) => !['output', 'condition'].includes(node.type));
  const needs = order.filter((node) => {
    if (isAutomationTrigger(node.type, node.config)) return false;
    if (node.type === 'flow') return !flows.some((item) => item.id === node.config.flowId && item.kind !== 'workflow');
    if (node.type === 'harness') return !harnesses.some((item) => item.id === node.config.hostId && item.enabled);
    if (NODE_TYPES[node.type]?.workflowOnly) return !assets.some((asset) => asset.id === node.config.assetId && asset.enabled);
    return ['asset', 'tool'].includes(node.type) && !resourceChoices(node, assets).some((asset) => asset.id === node.config.assetId);
  });
  const groups = [
    ['准备资料', 'inputs', order.filter((node) => startKinds.has(node.type) && !graph.edges.some((edge) => edge.target === node.id))],
    ['执行步骤', 'actions', order.filter((node) => node.type !== 'output' && (!startKinds.has(node.type) || graph.edges.some((edge) => edge.target === node.id)))],
    ['保存结果', 'outputs', order.filter((node) => node.type === 'output')],
  ];
  if (!valid) return <div className="steps-surface"><Notice variant="error">步骤中有循环连线，请在画布中修正。</Notice><Button onClick={onCanvas}>打开画布</Button></div>;
  return <div className="steps-surface">
    {error && <Notice variant="error">{error}</Notice>}
    {groups.map(([heading, group, nodes]) => <section className="step-group" key={group}>
      <div className="step-group-heading"><h2>{heading}</h2>
        {group === 'inputs' && <Button icon="plus" onClick={() => onAddEndpoint('input')}>添加输入</Button>}
        {group === 'actions' && insertion && <Button icon="plus" onClick={() => setAdding(!adding)}>添加一步</Button>}
        {group === 'outputs' && <Button icon="plus" aria-expanded={outputSource !== null} onClick={() =>
          setOutputSource(outputSource === null ? outputChoices.at(-1)?.id || '' : null)}>添加输出</Button>}
      </div>
      {group === 'outputs' && outputSource !== null && <form className="step-output-add" onSubmit={(event) => {
        event.preventDefault();
        onAddEndpoint('output', outputSource);
        setOutputSource(null);
      }}>
        <Field label="使用哪一步的结果"><select value={outputSource} onChange={(event) => setOutputSource(event.target.value)}>
          <option value="">独立输出</option>
          {outputChoices.map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}
        </select></Field>
        <Button variant="primary" type="submit">确认添加输出</Button>
      </form>}
      {nodes.map((node, index) => <StepCard key={node.id} node={node} group={group} index={index} run={run} assets={assets}
        flows={flows.filter((item) => item.kind !== 'workflow')} harnesses={harnesses}
        parents={graph.edges.filter((edge) => edge.target === node.id).map((edge) => graph.nodes.find(({ id }) => id === edge.source)).filter(Boolean)}
        onUpdate={onUpdate} onRename={onRename} onCanvas={onCanvas} onRemove={onRemove} />)}
      {group === 'actions' && adding && <AddStep assets={assets} flows={graph.kind === 'workflow' ? flows.filter((item) => item.kind !== 'workflow') : []} prior={order.filter((node) => node.type !== 'output')}
        onClose={() => setAdding(false)} onAdd={(choice) => {
          try { onInsert(choice); setAdding(false); setError(''); } catch (problem) { setError(problem.message); }
        }} />}
      {group === 'actions' && !insertion && <Button icon="workflow" onClick={onCanvas}>在画布中调整连线</Button>}
    </section>)}
    <footer className="steps-actions">
      {needs.length ? <p role="status">先补齐「{needs.map((node) => node.title).join('」「')}」所需的工具、资料或子流程。</p> :
        <p>{running ? '流程运行中' : '填写好资料后即可运行。'}</p>}
      {run && <Status status={run.status} />}
      {run?.nodes.filter((node) => node.file).map((node) => <a className="button" key={node.id}
        href={'/api/runs/' + encoded(run.id) + '/download?file=' + encoded(node.file)} download>
        <Icon name="download" size={16} />{node.file}</a>)}
      {runId && <Button onClick={() => onRunDetail(runId)}>查看运行结果</Button>}
      <Button icon="play" variant="primary" onClick={onRun} busy={Boolean(running)} disabled={Boolean(needs.length || !order.length)}>运行流程</Button>
    </footer>
  </div>;
}
