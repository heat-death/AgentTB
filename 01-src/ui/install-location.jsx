import React, { useEffect, useState } from 'react';
import { api, encoded } from './api.js';
import { Button, Field, Notice } from './components.jsx';

const modes = { managed: 'AgentTB 工具库', project: '项目依赖', external: '关联已有安装', directory: '独立目录' };
const actions = {
  use: '使用库内文件',
  download: '下载到工具库',
  associate: '登记现有安装',
  install: '安装到项目',
  copy: '部署到新目录',
  downloadDirectory: '下载到独立目录',
  resume: '继续部署',
  vendor: '由厂商安装后核验',
};
const sources = {
  record: '已收录资料卡',
  files: '已收录源文件',
  linked: '已链接源文件',
  reference: '已收录上游地址',
};

export function InstallationPanel({ asset, onRefresh, onSave, initialOpen = false }) {
  const [open, toggle] = useState(initialOpen),
    [state, setState] = useState(null),
    [form, setForm] = useState({});
  const [plan, setPlan] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [rules, editRules] = useState(false);
  const base = '/assets/' + encoded(asset.id);
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    api(base + '/placement', 'GET', undefined, { signal: ctl.signal })
      .then((value) => {
        if (ctl.signal.aborted) return;
        setState(value);
        const sameMode = value.locations.filter((row) => row.mode === value.policy.mode);
        setForm((f) => ({
          ...value.policy,
          target: f.target || (sameMode.length === 1 ? sameMode[0].target : ''),
          version: f.version || '',
        }));
        setPlan(null);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e.message);
      });
    return () => ctl.abort();
  }, [base, open, asset.revision, asset.source.version]);
  function patch(key, value) {
    setForm((f) => ({ ...f, [key]: value }));
    setPlan(null);
    setError('');
  }
  async function act(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function saveRules() {
    await onSave({
      installPolicy: {
        mode: form.mode,
        packageName: form.packageName,
        drive: form.drive,
        asciiOnly: form.asciiOnly,
        noSpaces: form.noSpaces,
      },
    });
    editRules(false);
  }
  return (
    <details
      className="asset-detail-section install-panel"
      open={open}
      onToggle={(e) => {
        if (e.target === e.currentTarget) toggle(e.currentTarget.open);
      }}
    >
      <summary>安装位置</summary>
      {open && state && (
        <div className="form-stack">
          <p className="muted-small">
            {sources[state.source]}
            {state.sourceVersion && ' · 源码 ' + state.sourceVersion} ·{' '}
            {state.locations.length ? '已登记 ' + state.locations.length + ' 个位置' : '尚未登记外部安装'}
          </p>
          {state.locations.map((row) => (
            <div className="location-record" key={row.id}>
              <div>
                <strong>
                  {modes[row.mode]} · {row.valid ? '已核验' : row.actualVersion ? '版本已变更' : '需要重新核验'}
                </strong>
                <small>
                  {row.packageName} {row.actualVersion || row.version}
                </small>
                <code>{row.path}</code>
              </div>
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    setState(await api(base + '/forget-location', 'POST', { id: row.id }));
                    await onRefresh();
                  })
                }
              >
                解除位置关联
              </Button>
            </div>
          ))}
          {asset.type === 'engine' && state.locations.some((row) => row.executable && row.valid) && onSave && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={!!asset.trusted}
                disabled={busy}
                onChange={(e) => act(() => onSave({ trusted: e.target.checked }))}
              />
              允许将核验过的程序作为运行引擎
            </label>
          )}
          <Field label="使用方式">
            <select value={form.mode} disabled={busy} onChange={(e) => patch('mode', e.target.value)}>
              {Object.entries(modes).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
          {form.mode !== 'managed' && (
            <Field
              label={
                form.mode === 'project' ? '项目目录' : form.mode === 'external' ? '已有程序或目录' : '新安装目录'
              }
            >
              <input
                value={form.target || ''}
                onChange={(e) => patch('target', e.target.value)}
                placeholder="绝对路径"
                spellCheck={false}
              />
            </Field>
          )}
          {form.mode === 'project' && (
            <div className="form-grid">
              <Field label="包名">
                <input value={form.packageName || ''} onChange={(e) => patch('packageName', e.target.value)} />
              </Field>
              <Field label="精确版本（可选）">
                <input
                  value={form.version || ''}
                  placeholder="沿用项目或包管理器默认版本"
                  onChange={(e) => patch('version', e.target.value)}
                />
              </Field>
            </div>
          )}
          {onSave && (
            <div>
              <button type="button" className="text-button" onClick={() => editRules(!rules)}>
                安装规则
              </button>
              {rules && (
                <div className="form-stack">
                  <Field label="限定盘符（可选）">
                    <input
                      value={form.drive || ''}
                      maxLength={2}
                      onChange={(e) => patch('drive', e.target.value)}
                    />
                  </Field>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!form.asciiOnly}
                      onChange={(e) => patch('asciiOnly', e.target.checked)}
                    />{' '}
                    路径仅限 ASCII
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!form.noSpaces}
                      onChange={(e) => patch('noSpaces', e.target.checked)}
                    />{' '}
                    路径不含空格
                  </label>
                  <Button disabled={busy} onClick={() => act(saveRules)}>
                    保存此工具的默认方式与规则
                  </Button>
                </div>
              )}
            </div>
          )}
          <div className="wrap-actions">
            <Button
              icon="search"
              disabled={
                busy ||
                form.drive !== state.policy.drive ||
                form.asciiOnly !== state.policy.asciiOnly ||
                form.noSpaces !== state.policy.noSpaces
              }
              onClick={() =>
                act(async () => {
                  setPlan(null);
                  setPlan(await api(base + '/install-plan', 'POST', form));
                })
              }
            >
              预览安装
            </Button>
            {plan && plan.action !== 'vendor' && (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const value = await api(base + '/install-apply', 'POST', { ...form, ticket: plan.ticket });
                    setState(value);
                    setPlan(null);
                    await onRefresh();
                  })
                }
              >
                {actions[plan.action]}
              </Button>
            )}
          </div>
          {plan && (
            <div className="install-preview">
              <strong>{actions[plan.action]}</strong>
              {plan.action === 'vendor' && (
                <small>
                  路径规则已通过。安装完成后重新预览，即可登记。
                  {plan.sourceUrl && (
                    <a href={plan.sourceUrl} target="_blank" rel="noreferrer">
                      {' '}
                      打开上游项目 ↗
                    </a>
                  )}
                </small>
              )}
              <code>{plan.target}</code>
              <small>
                {[plan.manager, plan.packageName, plan.version, plan.actualVersion && '当前 ' + plan.actualVersion]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
          )}
        </div>
      )}
      {open && error && <Notice variant="error">{error}</Notice>}
    </details>
  );
}
