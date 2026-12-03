import React, { useEffect, useState } from 'react';
import { api, encoded, safeCopy } from './api.js';
import { Button, Field, Icon, Notice, Overlay } from './components.jsx';

const adapters = {
  codex: 'Codex', claude: 'Claude Code', hermes: 'Hermes', deepseek: 'DeepSeek Harness', custom: '自定义 Harness',
};

const quote = (value) => "'" + value.replaceAll("'", "''") + "'";

function launchText({ key, launch }) {
  const command = '& ' + [launch.node, ...launch.args].map(quote).join(' ');
  return [
    '& {', '  $agentTBPreviousKey = $env:AGENTTB_CLIENT_KEY',
    '  try {', '    $env:AGENTTB_CLIENT_KEY = ' + quote(key),
    '    ' + command, '  } finally {', '    $env:AGENTTB_CLIENT_KEY = $agentTBPreviousKey', '  }', '}',
  ].join('\n');
}

export function WorkflowWorkerSetup({ host, toast, onClose, onCreated }) {
  const [adapter, setAdapter] = useState(Object.hasOwn(adapters, host?.kind) ? host.kind : 'codex');
  const [cwd, setCwd] = useState('');
  const [command, setCommand] = useState('');
  const [manual, setManual] = useState(false);
  const [created, setCreated] = useState(null);
  const [connection, setConnection] = useState(null);
  const [loading, setLoading] = useState(Boolean(host));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = host ? '/workers/' + encoded(host.id) + '/connection' : '';

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, 'GET', undefined, { signal: controller.signal }).then(setConnection)
      .catch((problem) => { if (!controller.signal.aborted) setError(problem.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path]);

  async function enroll() {
    setBusy(true);
    setError('');
    try {
      const result = await api('/workers/enroll', 'POST', { managed: !manual, adapter, cwd: cwd.trim(), command: command.trim() });
      await onCreated(result.profile);
      if (manual) setCreated(result);
      else {
        toast(result.profile.name + ' 已接入');
        onClose();
      }
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggle() {
    setBusy(true);
    setError('');
    try {
      const state = await api(path, 'PATCH', { enabled: !connection.ready });
      setConnection(state);
      toast(state.ready ? '已恢复接入' : '已暂停接入');
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await safeCopy(launchText(created));
      toast('已复制启动命令');
    } catch {
      setError('无法访问剪贴板，请从命令框中复制。');
    }
  }

  return <Overlay title={connection ? '管理本机 Harness' : '接入本机 Harness'} icon={<Icon name="plug" />} onClose={onClose} busy={busy}
    footer={<>
      <Button onClick={onClose} disabled={busy}>{created || connection ? '完成' : '取消'}</Button>
      {created ? <Button icon="copy" variant="primary" onClick={copy}>复制启动命令</Button> :
        connection ? <Button variant={connection.ready ? 'default' : 'primary'} busy={busy} onClick={toggle}>
          {connection.ready ? '暂停接入' : '恢复接入'}
        </Button> : <Button icon="plug" variant="primary" busy={busy}
          disabled={loading || (manual && !cwd.trim()) || (adapter === 'custom' && !command.trim())}
          onClick={enroll}>{manual ? '生成启动命令' : '一键接入'}</Button>}
    </>}>
    <div className="form-stack">
      {error && <Notice variant="error">{error}</Notice>}
      {loading && <small role="status">正在读取连接状态…</small>}
      {connection ? <>
        <Notice title={host.name + (connection.ready ? ' · 正在等待任务' : ' · 未运行')}>
          已启用的连接会随 AgentTB 启动，使用本机 CLI 的登录配置。
        </Notice>
        <Field label="工作目录"><input readOnly value={connection.cwd} /></Field>
        {connection.error && <Notice variant="error">{connection.error}</Notice>}
      </> : created ? <>
        <Notice title={created.profile.name + ' 已登记'}>
          在 PowerShell 运行下方命令。命令含该 Worker 的凭据，请在本机保存。
        </Notice>
        <Field label="PowerShell 启动命令">
          <textarea rows={10} spellCheck={false} readOnly value={launchText(created)} />
        </Field>
      </> : !loading && <>
        <Field label="Harness" hint="使用本机已安装的 CLI 和它当前的登录配置。"><select value={adapter} onChange={(event) => setAdapter(event.target.value)}>
          {Object.entries(adapters).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></Field>
        <Field label="项目目录" hint="留空时使用 AgentTB 的输出目录。">
          <input value={cwd} placeholder="D:\\projects\\my-project" onChange={(event) => setCwd(event.target.value)} />
        </Field>
        <details open={adapter === 'custom' || undefined}>
          <summary>高级接入选项</summary>
          <div className="form-stack">
            <Field label="CLI 或脚本入口" hint={adapter === 'custom' ? '程序从标准输入读取任务，通过标准输出返回 JSON。' : '留空时从 PATH 查找。'}>
              <input value={command} placeholder="绝对路径" onChange={(event) => setCommand(event.target.value)} />
            </Field>
            <label className="check-row"><input type="checkbox" checked={manual} onChange={(event) => setManual(event.target.checked)} />
              复制命令，自行启动
            </label>
          </div>
        </details>
      </>}
    </div>
  </Overlay>;
}
