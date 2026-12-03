import React, { useEffect, useState } from 'react';
import { Blank, Button, Field, Icon, Notice, Switch } from './components.jsx';
import { api, encoded, parseJson } from './api.js';
import { typeLabel } from '../shared/catalog.mjs';
import { RequestFailure } from './request-failure.jsx';

const empty = { kind: 'none', engine: '', entry: '', args: [], env: {}, url: '', method: 'GET', tool: '', tokenEnv: '', timeout: 30_000,
  network: false, connectionId: '' };

export function RunnerSettings({ asset, assets, onSave, onAddDependency, onExecuted, toast }) {
  const [form, setForm] = useState({ ...empty, ...(asset.runner ?? {}) });
  const [connection, setConnection] = useState(asset.connection || { baseUrl: '', tokenEnv: '' });
  const [trusted, setTrusted] = useState(asset.trusted);
  const [deps, setDeps] = useState(asset.dependencies ?? []);
  const [argumentsText, setArgumentsText] = useState(JSON.stringify(asset.runner?.args ?? [], null, 2));
  const [toolSchema, setToolSchema] = useState(asset.runner?.inputSchema ? JSON.stringify(asset.runner.inputSchema, null, 2) : '');
  const [envText, setEnvText] = useState(JSON.stringify(asset.runner?.env ?? {}, null, 2));
  const [input, setInput] = useState(() => JSON.stringify(asset.authoring?.exampleArgs ?? {}, null, 2));
  const [checks, setChecks] = useState(null);
  const [result, setResult] = useState(undefined);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const [explain, setExplain] = useState(false);
  const [dependency, chooseDependency] = useState('');
  const patch = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
  function runnerValue() {
    if (form.kind === 'none') return null;
    if (form.kind === 'builtin') return undefined;
    return {
      ...form, inputSchema: toolSchema.trim() ? parseJson(toolSchema, '工具参数说明应为 JSON 对象') : undefined, args: form.kind === 'http' ? [] : parseJson(argumentsText, '命令参数应为 JSON 字符串数组'),
      env: form.kind === 'http' ? {} : parseJson(envText, '环境引用应为 JSON 对象'),
    };
  }
  async function command(action) {
    setProblem('');
    setBusy(action);
    try {
      if (action === 'save') {
        const runner = runnerValue();
        await onSave({ ...(runner !== undefined ? { runner } : {}), trusted, dependencies: deps,
          ...(asset.type === 'connection' ? { connection } : {}) });
      } else if (action === 'check') {
        setChecks(await api('/assets/' + encoded(asset.id) + '/readiness'));
      } else {
        const result = await api('/assets/' + encoded(asset.id) + '/run', 'POST', { args: parseJson(input) });
        setResult(result.result);
      }
    } catch (error) { setProblem(error); }
    finally { setBusy(''); if (action === 'run') onExecuted?.(); }
  }
  const execution = form.kind !== 'none';
  const eligible = assets.filter((other) => other.id !== asset.id);
  const installed = asset.runner?.kind;
  return <div className="form-stack">
    <div className="pane-title"><h3>执行入口</h3><Button icon="check" onClick={() => command('check')} busy={busy === 'check'}>检查环境</Button></div>
    {asset.authoring && !asset.trusted && <Notice title="授权后可执行">
      此脚本使用本机账户的权限运行。请先检查代码。
    </Notice>}
    {asset.type === 'connection' && <div className="form-subgroup">
      <Field label="基础连接地址"><input value={connection.baseUrl} onChange={(event) => setConnection({ ...connection, baseUrl: event.target.value })} placeholder="https://api.example.com/" /></Field>
      <Field label="凭据环境变量" hint="保存变量名，实际密钥留在当前环境。"><input value={connection.tokenEnv}
        onChange={(event) => setConnection({ ...connection, tokenEnv: event.target.value })} placeholder="SERVICE_API_TOKEN" /></Field>
    </div>}
    <Field label="入口方式">
      <select value={form.kind} disabled={form.kind === 'builtin'} onChange={(event) => patch('kind', event.target.value)}>
        <option value="none">仅资产，可被引用</option><option value="builtin">内置工具</option>
        <option value="cli">本地脚本 / CLI</option><option value="mcp">MCP 工具</option><option value="http">HTTP API</option>
      </select>
    </Field>
    {form.kind === 'mcp' && <>
      <Field label="MCP 工具名称"><input value={form.tool} onChange={(event) => patch('tool', event.target.value)} placeholder="例如 summarize_lines" /></Field>
      <Field label="Streamable HTTP 地址" hint="使用本地 stdio 时留空。"><input value={form.url} onChange={(event) => patch('url', event.target.value)} /></Field>
    </>}
    {(form.kind === 'cli' || form.kind === 'mcp' && !form.url) && <>
      <div className="form-grid">
        <Field label="本地命令或引擎" hint="node、python、ffmpeg，或 asset:引擎标识。"><input value={form.engine}
          onChange={(event) => patch('engine', event.target.value)} placeholder="node" /></Field>
        <Field label="库内入口文件"><input value={form.entry} onChange={(event) => patch('entry', event.target.value)} placeholder={asset.file || '文件的相对路径'} /></Field>
      </div>
      <Field label="命令参数" hint={'JSON 数组。可以引用 {{args.value}} 或 {{entry}}。'}>
        <textarea rows={3} className="monospace" value={argumentsText} onChange={(event) => setArgumentsText(event.target.value)} />
      </Field>
      <button type="button" className="text-button align-start" onClick={() => setExplain(!explain)} aria-expanded={explain}>
        <Icon name={explain ? 'down' : 'chevron'} size={15} />环境变量与网络
      </button>
      {explain && <div className="form-subgroup">
        <Field label="子进程环境" hint={'用 env:变量名 引用当前环境中的密钥。'}><textarea className="monospace" rows={3}
          value={envText} onChange={(event) => setEnvText(event.target.value)} /></Field>
        <label className="check-row"><input type="checkbox" checked={Boolean(form.network)}
          onChange={(event) => patch('network', event.target.checked)} />标记为需要联网</label>
      </div>}
    </>}
    {form.kind === 'http' && <>
      <div className="form-grid">
        <Field label="请求方法"><select value={form.method} onChange={(event) => patch('method', event.target.value)}>
          {['GET', 'POST', 'PUT', 'PATCH'].map((method) => <option key={method}>{method}</option>)}
        </select></Field>
        <Field label="连接配置"><select value={form.connectionId} onChange={(event) => patch('connectionId', event.target.value)}>
          <option value="">直接填写地址</option>
          {assets.filter((item) => item.type === 'connection').map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></Field>
      </div>
      <Field label="请求地址" hint={'支持完整 URL、相对路径及 {{args.name}} 参数。'}>
        <input value={form.url} onChange={(event) => patch('url', event.target.value)} placeholder="https://api.example.com/path" />
      </Field>
    </>}
    {(form.kind === 'http' || form.kind === 'mcp' && form.url) && <Field label="Bearer 凭据变量" hint={form.kind === 'http' ? '使用凭据时请固定服务地址，路径和查询参数可以引用输入。' : '填写当前环境中的变量名。'}>
      <input value={form.tokenEnv} onChange={(event) => patch('tokenEnv', event.target.value)} placeholder="SERVICE_API_TOKEN" />
    </Field>}
    {execution && form.kind !== 'builtin' && <div className="form-grid">
      <Field label="超时（毫秒）"><input type="number" value={form.timeout} min="1000" max="120000"
        onChange={(event) => patch('timeout', Number(event.target.value))} /></Field>
      <div className="setting-row compact"><span>允许执行此入口</span>
        <Switch checked={trusted} label="允许执行此入口" onChange={setTrusted} />
      </div>
    </div>}
    {execution && form.kind !== 'builtin' && <details className="native-install">
      <summary>向 Agent 描述工具参数</summary>
      <label className="check-label"><input type="checkbox" checked={Boolean(form.readOnly)} onChange={event => patch('readOnly',event.target.checked)} />
        此工具只处理输入，不修改业务数据。向宿主声明为只读。</label>
      <Field label="输入参数定义" hint="可选。字段支持 type 和 description，必填字段放入 required。">
        <textarea className="monospace" rows={5} value={toolSchema} onChange={event => setToolSchema(event.target.value)}
          placeholder={'{"type":"object","properties":{"text":{"type":"string","description":"待处理的文本"}},"required":["text"]}'} />
      </Field>
    </details>}
    <div className="pane-title"><h3>配套依赖</h3>
      <Button icon="plus" onClick={() => onAddDependency({ type: 'engine' })}>导入引擎</Button></div>
    {deps.length > 0 && <div className="dependency-list">{deps.map((id) => {
      const dependency = assets.find((item) => item.id === id);
      const state = checks?.dependencies.find((entry) => entry.id === id);
      return <div key={id}><Icon name={state?.ready ? 'check' : 'package'} size={15} />
        <span>{dependency?.name || id}</span><button className="text-button" type="button"
          onClick={() => setDeps(deps.filter((entry) => entry !== id))}>移除关联</button></div>;
    })}</div>}
    <div className="inline-form">
      <select aria-label="选择配套依赖" value={dependency} onChange={(event) => chooseDependency(event.target.value)}>
        <option value="">从库里选择配套依赖</option>
        {eligible.filter((item) => !deps.includes(item.id)).map((item) => <option value={item.id} key={item.id}>
          {item.name} · {typeLabel(item.type)}</option>)}
      </select>
      <Button disabled={!dependency} onClick={() => { setDeps([...deps, dependency]); chooseDependency(''); }}>关联</Button>
    </div>
    {checks && <Notice title={checks.ready ? '文件和依赖已就绪' : '请检查以下项目'} variant={checks.ready ? 'success' : 'info'}>
      {checks.warnings.map((warning) => <div key={warning}>{warning}</div>)}
      {checks.dependencies.filter((dependency) => !dependency.ready).map((dependency) => <div key={dependency.id}>{dependency.name} 未就绪</div>)}
    </Notice>}
    <div className="align-end"><Button icon="save" variant="primary" onClick={() => command('save')} busy={busy === 'save'}>保存执行设置</Button></div>
    {installed && <div className="border-top form-stack">
      <div className="pane-title"><h3>试运行</h3><Button icon="play" onClick={() => command('run')} busy={busy === 'run'} disabled={Boolean(asset.authoring && !asset.trusted)}>测试调用</Button></div>
      <Field label="调用参数（JSON）"><textarea className="monospace" value={input} rows={3} onChange={(event) => setInput(event.target.value)} /></Field>
      {result !== undefined && <pre className="code-block">{typeof result === 'string' ? result : JSON.stringify(result, null, 2)}</pre>}
    </div>}
    {problem && <RequestFailure error={problem} />}
  </div>;
}
