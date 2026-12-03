import React, { useEffect, useState } from 'react';
import { Button, Field, Notice } from './components.jsx';
import { api, encoded } from './api.js';

const labels = { shared: '已共享', paused: '共享已暂停', conflict: '入口有冲突', pending: '正在建立共享', error: '共享刷新失败' };

const hostNames = { codex: 'Codex', claude: 'Claude Code', deepseek: 'DeepSeek Harness' };

export function NativeSkillShare({ asset }) {
  const [host, setHost] = useState('codex');
  const hostName = hostNames[host];
  const [open, setOpen] = useState(false);
  const [row, setRow] = useState(null);
  const [project, setProject] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const path = '/assets/' + encoded(asset.id) + '/' + host + '-share';
  useEffect(() => {
    if (!open) return;
    setRow(null);
    setError('');
    const controller = new AbortController();
    api(path, 'GET', undefined, { signal: controller.signal }).then(setRow)
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [open, path, asset.revision, asset.source.version]);

  async function action(method) {
    setBusy(method);
    setError('');
    try { setRow(await api(path, method, method === 'POST' ? { project } : undefined)); }
    catch (problem) { setError(problem.message + (problem.details?.path ? ' · ' + problem.details.path : '')); }
    finally { setBusy(''); }
  }

  return <details className="native-install" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>共享到原生 Skill 目录</summary>
    {open && <div className="form-stack">
      <div className="segments" role="group" aria-label="共享目标">
        {Object.entries(hostNames).map(([id,name]) => <button key={id} type="button" className={host === id ? 'selected' : ''}
          aria-pressed={id === host} disabled={Boolean(busy)} onClick={() => setHost(id)}>{name}</button>)}
      </div>
      <p className="muted-small">共享使用库里的文件。编辑、更新或回滚后，{hostName} 在下次加载时读取当前版本。</p>
      {row?.enabled ? <>
        <strong>{labels[row.status] ?? row.status}{row.version ? ' · ' + row.version : ''}</strong>
        <small className="monospace wrap-path">{row.destination}</small>
        {row.error && <Notice>{row.error}</Notice>}
        <div className="wrap-actions">
          {row.status !== 'shared' && <Button onClick={() => action('POST')} busy={busy === 'POST'} disabled={Boolean(busy)}>刷新共享入口</Button>}
          <Button onClick={() => action('DELETE')} busy={busy === 'DELETE'} disabled={Boolean(busy)}>取消共享</Button>
        </div>
      </> : <>
        <Field label="项目目录（可选）" hint={'留空使用 ' + hostName + ' 个人 Skill 目录。'}>
          <input value={project} onChange={event => setProject(event.target.value)} spellCheck="false" disabled={Boolean(busy)} />
        </Field>
        <Button icon="link" className="align-start" onClick={() => action('POST')} busy={busy === 'POST'}
          disabled={!row || Boolean(busy) || !asset.enabled || !asset.available}>建立共享</Button>
      </>}
      {error && <Notice variant="error">{error}</Notice>}
    </div>}
  </details>;
}
