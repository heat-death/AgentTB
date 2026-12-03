import React, { useEffect, useRef, useState } from 'react';
import { Button, Field, IconButton } from './components.jsx';
import './workflow-values.css';

const types = {
  text: '文本', number: '数字', boolean: '开关', object: '对象', array: '列表', empty: '空值', reference: '引用数据',
};
const defaults = { text: '', number: 0, boolean: false, object: {}, array: [], empty: null };
const referencePattern = /^\{\{\s*([\p{L}\p{M}\p{N}_.-]+)\s*\}\}$/u;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPathPart = (key) => /^[\p{L}\p{M}\p{N}_-]+$/u.test(key) && !reserved.has(key);
const keyLabels = { title: '标题', text: '文本', value: '值', prompt: '任务', topic: '主题', description: '说明' };

function typeOf(value) {
  if (value === null) return 'empty';
  if (Array.isArray(value)) return 'array';
  if (isObject(value)) return 'object';
  if (typeof value === 'number' || typeof value === 'boolean') return typeof value;
  return typeof value === 'string' && referencePattern.test(value) ? 'reference' : 'text';
}

function choices(references) {
  if (!references) return [];
  const options = [
    { value: '{{input}}', label: '本次运行的输入' },
    { value: '{{previous}}', label: '上一节点的结果' },
    ...references,
  ];
  return [...new Map(options.map((item) => [item.value, item])).values()];
}

export function workflowReferences(nodes, edges, nodeId) {
  const previous = new Map();
  for (const { source, target } of edges) {
    if (!previous.has(target)) previous.set(target, []);
    previous.get(target).push(source);
  }
  const upstream = new Set();
  const pending = [...(previous.get(nodeId) ?? [])];
  while (pending.length) {
    const id = pending.pop();
    if (id === nodeId || upstream.has(id)) continue;
    upstream.add(id);
    pending.push(...(previous.get(id) ?? []));
  }
  const result = [];
  function ref(path, label) {
    result.push({ value: '{{' + path + '}}', label });
  }
  function fields(path, label, value, depth = 0) {
    if (!isObject(value) || depth >= 3) return;
    for (const [key, item] of Object.entries(value)) {
      if (!isPathPart(key)) continue;
      const title = label + ' · ' + (Object.hasOwn(keyLabels, key) ? keyLabels[key] : key);
      ref(path + '.' + key, title);
      fields(path + '.' + key, title, item, depth + 1);
    }
  }
  for (const node of nodes) {
    const { id } = node;
    const type = node.data?.kind ?? node.type;
    const config = node.data?.config ?? node.config ?? {};
    const label = node.data?.title ?? node.title ?? id;
    if (type === 'input') fields('input', '本次运行的输入', config.value);
    if (!upstream.has(id)) continue;
    const path = 'nodes.' + id;
    ref(path, label + ' · 完整结果');
    if (type === 'input') fields(path, label, config.value);
    if (type === 'model' || type === 'harness') ref(path + '.text', label + ' · 回复文字');
    if (type === 'model') fields(path, label, { model: '', usage: { total_tokens: 0 } });
  }
  return result;
}

export function WorkflowReferenceText({ label, value, onChange, rows = 4, hint, references }) {
  const input = useRef(null);
  const text = String(value ?? '');
  const options = choices(references);
  function insert(reference) {
    if (!reference) return;
    const { selectionStart: start, selectionEnd: end } = input.current;
    onChange(text.slice(0, start) + reference + text.slice(end));
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start + reference.length, start + reference.length);
    });
  }
  return <div className="workflow-value-fields">
    <Field label={label} hint={hint}>
      <textarea ref={input} rows={rows} value={text} onChange={(event) => onChange(event.target.value)} />
    </Field>
    {options.length > 0 && <select aria-label="将数据插入文字" className="workflow-value-insert" value="" onChange={(event) => insert(event.target.value)}>
      <option value="">插入工作流数据…</option>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>}
  </div>;
}

function RenameKey({ name, keys, onRename }) {
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState('');
  function commit() {
    const next = draft.trim();
    if (next === name) return setError('');
    if (!next || reserved.has(next) || keys.includes(next)) {
      setError('请输入未使用的参数名。');
      return;
    }
    onRename(next);
  }
  return <div className="workflow-value-key">
    <input aria-label={'参数名 ' + name} placeholder="参数名" value={draft}
      aria-invalid={Boolean(error)} onChange={(event) => { setDraft(event.target.value); setError(''); }} onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
    {error && <span className="danger-text" role="status">{error}</span>}
  </div>;
}

function ReferenceField({ value, onChange, options }) {
  const path = referencePattern.exec(value)?.[1] ?? '';
  const isKnown = options.some((option) => option.value === value);
  const [custom, setCustom] = useState(!isKnown);
  const [draft, setDraft] = useState(path);
  useEffect(() => { setDraft((current) => current.trim() === path ? current : path); }, [path]);
  return <>
    <select aria-label="引用的数据" value={custom || !isKnown ? 'custom' : value} onChange={(event) => {
      const next = event.target.value;
      setCustom(next === 'custom');
      if (next !== 'custom') {
        setDraft(referencePattern.exec(next)?.[1] ?? '');
        onChange(next);
      }
    }}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      <option value="custom">指定数据路径</option>
    </select>
    {custom && <Field label="数据路径" hint="例如 nodes.review.text。可引用结果中的任意字段。">
      <input value={draft} onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (/^[\p{L}\p{M}\p{N}_.-]+$/u.test(next.trim())) onChange('{{' + next.trim() + '}}');
      }} />
    </Field>}
  </>;
}

function NumberField({ label, value, onChange }) {
  const [draft, setDraft] = useState(String(value));
  const valid = (text) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text) && Number.isFinite(Number(text));
  useEffect(() => {
    setDraft((current) => valid(current) && Number(current) === value ? current : String(value));
  }, [value]);
  return <input inputMode="decimal" aria-label={label} value={draft} onChange={(event) => {
    const next = event.target.value;
    setDraft(next);
    if (valid(next)) onChange(Number(next));
  }} onBlur={() => { if (!valid(draft)) setDraft(String(value)); }} />;
}

function AddValue({ label, onClick }) {
  return <Button icon="plus" className="workflow-value-add" onClick={onClick}>{label}</Button>;
}

function ValueContainer({ value, onChange, options, depth, label }) {
  const list = Array.isArray(value);
  const entries = list ? value.map((item, index) => [index, item]) : Object.entries(value);
  const keys = list ? [] : Object.keys(value);
  const rowIds = useRef(new Map());
  const nextId = useRef(0);
  function rowId(key) {
    if (!rowIds.current.has(key)) rowIds.current.set(key, ++nextId.current);
    return rowIds.current.get(key);
  }
  function rename(key, next) {
    const id = rowId(key);
    rowIds.current.delete(key);
    rowIds.current.set(next, id);
    onChange(Object.fromEntries(entries.map(([name, item]) => [name === key ? next : name, item])));
  }
  function update(key, next) {
    if (!list) return onChange({ ...value, [key]: next });
    onChange(value.map((item, index) => index === key ? next : item));
  }
  function add() {
    if (list) return onChange([...value, '']);
    let key = 'field';
    for (let index = 2; Object.hasOwn(value, key); index++) key = 'field' + index;
    onChange({ ...value, [key]: '' });
  }
  function remove(key) {
    if (list) return onChange(value.filter((_, index) => index !== key));
    rowIds.current.delete(key);
    onChange(Object.fromEntries(entries.filter(([name]) => name !== key)));
  }
  return <div className="workflow-value-fields">
    {entries.map(([key, item]) => {
      const title = list ? '第 ' + (key + 1) + ' 项' : Object.hasOwn(keyLabels, key) ? keyLabels[key] : key;
      const heading = list ? <small>{title}</small> :
        <RenameKey name={key} keys={keys} onRename={(next) => rename(key, next)} />;
      return <div className="workflow-value-item" key={rowId(key)}>
        <ValueInput label={label + ' · ' + title} value={item} onChange={(next) => update(key, next)}
          options={options} depth={depth + 1} compact heading={heading}
          removeLabel={'删除' + (list ? title : '参数 ' + key)} onRemove={() => remove(key)} />
      </div>;
    })}
    <AddValue label={list ? '添加一项' : '添加参数'} onClick={add} />
  </div>;
}

function ValueInput({ label, value, onChange, options, depth = 0, objectOnly = false, compact = false, heading, removeLabel, onRemove }) {
  const type = typeOf(value);
  const nested = type === 'object' || type === 'array';
  const modes = Object.entries(types).filter(([id]) => id !== 'reference' || options.length > 0 || type === 'reference');
  const control = nested && depth >= 24 ? <small className="muted-small">此值达到嵌套上限，可在高级 JSON 中查看。</small> :
    nested ? <ValueContainer {...{ label, value, onChange, options, depth }} /> :
    type === 'reference' ? <ReferenceField value={value} onChange={onChange} options={options} /> :
    type === 'boolean' ? <label className="check-row">
      <input aria-label={label} type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />
      {value ? '开启' : '关闭'}
    </label> :
    type === 'number' ? <NumberField {...{ label, value, onChange }} /> :
    type === 'empty' ? <small className="muted-small">空值</small> :
    <textarea aria-label={label} rows={compact ? 1 : 3} value={value ?? ''} placeholder="填入内容"
      onChange={(event) => onChange(event.target.value)} />;
  const typeSelect = !objectOnly && <select aria-label={label + '的数据类型'} className="workflow-value-type" value={type} onChange={(event) => {
    const next = event.target.value;
    onChange(next === 'reference' ? options[0].value : defaults[next]);
  }}>
    {modes.map(([mode, title]) => <option key={mode} value={mode}>{title}</option>)}
  </select>;
  return <div className="workflow-value-fields">
    {heading ? <div className="workflow-value-item-heading">
      {heading}
      {typeSelect}
      <IconButton icon="trash" label={removeLabel} onClick={onRemove} />
    </div> : typeSelect}
    {control}
  </div>;
}

export function WorkflowValueEditor({ label, value, onChange, kind = 'any', rows = 6, hint, references, compact = false }) {
  const actual = value === undefined ? kind === 'object' ? {} : '' : value;
  const [advanced, setAdvanced] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const objectOnly = kind === 'object' && isObject(actual);
  function toggle() {
    setError('');
    setAdvanced(!advanced);
    if (!advanced) setDraft(JSON.stringify(actual, null, 2));
  }
  function apply() {
    try {
      const next = JSON.parse(draft);
      if (kind === 'object' && !isObject(next)) throw new Error();
      onChange(next);
      setAdvanced(false);
      setError('');
    } catch {
      setError(kind === 'object' ? '请输入 JSON 对象。' : '请输入有效的 JSON。');
    }
  }
  return <div className="workflow-value-editor">
    <div className="workflow-value-header">
      <strong>{label}</strong>
      <button type="button" className="text-button" aria-expanded={advanced} onClick={toggle}>
        {advanced ? '返回表单' : '高级 JSON'}
      </button>
    </div>
    {advanced ? <>
      <textarea aria-label={label + '（JSON）'} className={'monospace' + (error ? ' invalid' : '')}
        rows={rows} spellCheck={false} value={draft} aria-invalid={Boolean(error)}
        onChange={(event) => { setDraft(event.target.value); setError(''); }} />
      {error && <small className="danger-text" role="alert">{error}</small>}
      <Button onClick={apply}>应用 JSON</Button>
    </> : <>
      <ValueInput {...{ label, value: actual, onChange, options: choices(references), objectOnly, compact }} />
      {hint && <small className="muted-small">{hint}</small>}
    </>}
  </div>;
}
