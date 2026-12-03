import React, { useEffect, useState } from 'react';
import { api, encoded, safeCopy } from './api.js';
import { Button, Field, Notice, Overlay, Switch } from './components.jsx';

const quote = (value) => "'" + value.replaceAll("'", "''") + "'";

function cliExample({ cli, key }) {
  const command = [cli.command, cli.args[0], 'workflow-design', ...cli.args.slice(1)].map(quote).join(' ');
  return [
    '& {', '  $agentTBPreviousKey = $env:AGENTTB_CLIENT_KEY', '  try {',
    '    $env:AGENTTB_CLIENT_KEY = ' + quote(key), '    & ' + command,
    '  } finally {', '    $env:AGENTTB_CLIENT_KEY = $agentTBPreviousKey', '  }', '}',
  ].join('\n');
}

export function AuthorConnection({ onClose, reload, toast, customShelfId }) {
  const [name, setName] = useState('');
  const [credentials, setCredentials] = useState(null);
  const [clients, setClients] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api('/harnesses', 'GET', undefined, { signal: controller.signal })
      .then((rows) => { if (!controller.signal.aborted) setClients(rows.filter((item) => item.kind === 'workflow-author')); })
      .catch((problem) => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, []);

  async function enroll(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result = await api('/harnesses/author', 'POST', { name, customShelfId });
      setCredentials(result);
      await reload();
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  async function toggle(client, enabled) {
    setError('');
    setBusy(true);
    try {
      const changed = await api('/harnesses/' + encoded(client.id), 'PATCH', { ...client, enabled });
      setClients((before) => before.map((item) => item.id === changed.id ? changed : item));
      await reload();
    } catch (problem) { setError(problem.message); }
    finally { setBusy(false); }
  }

  async function copy(value, label) {
    setError('');
    try { await safeCopy(value); toast(label + '已复制'); }
    catch { setError('剪贴板不可用，请在下方展开配置后手动复制。'); }
  }

  return <Overlay title="通用 Harness 接入" subtitle={credentials?.name} onClose={onClose} busy={busy}
    footer={<><Button onClick={onClose} disabled={busy}>{credentials ? '完成' : '关闭'}</Button>
      {!credentials && <Button variant="primary" icon="plug" type="submit" form="agent-author-enroll"
        disabled={!name.trim()} busy={busy}>生成接入配置</Button>}</>}>
    <div className="form-stack">
      {error && <Notice variant="error">{error}</Notice>}
      {credentials ? <>
        <Notice>把 MCP 配置合并到客户端，或在 PowerShell 运行 CLI 命令。配置包含此客户端的凭据，请保存在本机。</Notice>
        <div className="wrap-actions">
          <Button icon="copy" onClick={() => copy(credentials.json, 'MCP JSON')}>复制 MCP JSON</Button>
          <Button icon="copy" onClick={() => copy(credentials.toml, 'MCP TOML')}>复制 MCP TOML</Button>
          <Button icon="copy" onClick={() => copy(cliExample(credentials), 'CLI 命令')}>复制 CLI 命令</Button>
        </div>
        <details><summary>查看接入配置</summary>
          <pre className="code-block">{credentials.json}</pre>
          <pre className="code-block">{credentials.toml}</pre>
          <pre className="code-block">{cliExample(credentials)}</pre>
        </details>
      </> : <>
        <form id="agent-author-enroll" onSubmit={enroll}>
          <Field label="客户端名称" hint="为支持 MCP 或可运行 CLI 的 Harness 建立独立身份。">
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={140} required />
          </Field>
        </form>
        {!!clients?.length && <div className="form-stack">
          <strong>已有通用客户端</strong>
          {clients.map((client) => <div className="setting-row" key={client.id}>
            <span>{client.name}</span><Switch checked={client.enabled} disabled={busy}
              label={'启用 ' + client.name} onChange={(value) => toggle(client, value)} />
          </div>)}
        </div>}
      </>}
    </div>
  </Overlay>;
}