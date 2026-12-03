import React, { useEffect, useState } from 'react';
import { api, encoded, time } from './api.js';
import { Button, Field, Icon, Notice, Overlay, Switch } from './components.jsx';
import { WorkflowValueEditor } from './workflow-values.jsx';

export function WorkflowSchedulePanel({ flowId, nodeId = '', revision, toast, beforeEnable, onDone, children }) {
  const path = '/flows/' + encoded(flowId) + '/schedule' + (nodeId ? '/' + encoded(nodeId) : '');
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api(path, 'GET', undefined, { signal: controller.signal }).then((value) => {
      setSaved(value);
      setForm({ cadence: 'interval', dailyAt: '09:00', ...value });
    }).catch((problem) => {
      if (!controller.signal.aborted) setError(problem.message);
    });
    return () => controller.abort();
  }, [path]);

  function patch(key, value) {
    setForm((before) => ({ ...before, [key]: value }));
  }

  async function save() {
    setError('');
    setBusy(true);
    try {
      if (form.enabled) await beforeEnable?.();
      const value = await api(path, 'PATCH', {
        enabled: form.enabled, cadence: form.cadence,
        intervalMinutes: form.enabled && form.cadence === 'interval' ? Number(form.intervalMinutes) : saved.intervalMinutes,
        dailyAt: form.enabled && form.cadence === 'daily' ? form.dailyAt : saved.dailyAt ?? '09:00', inputs: form.inputs,
      });
      setSaved(value);
      setForm(value);
      toast(form.enabled ? '定时节点已启用' : '定时已关闭');
      onDone?.(value);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  const intervalValid = form?.cadence === 'daily' ? Boolean(form?.dailyAt) :
    Number.isInteger(Number(form?.intervalMinutes)) && Number(form?.intervalMinutes) >= 1 && Number(form?.intervalMinutes) <= 10080;
  return <div className="form-stack workflow-schedule-panel">
    {error && <Notice variant="error">{error}</Notice>}
    {!form && !error && <small role="status">正在读取定时设置…</small>}
    {form && <>
      <div className="setting-row"><strong>启用定时</strong>
        <Switch checked={form.enabled} onChange={(value) => patch('enabled', value)} label="启用定时" disabled={busy} />
      </div>
      {children}
      <Field label="重复方式"><select value={form.cadence} onChange={(event) => patch('cadence', event.target.value)}>
        <option value="interval">每隔一段时间</option><option value="daily">每天同一时间</option>
      </select></Field>
      {form.cadence === 'interval' ? <Field label="运行间隔（分钟）">
        <input type="number" min="1" max="10080" value={form.intervalMinutes}
          onChange={(event) => patch('intervalMinutes', event.target.value)} />
      </Field> : <Field label="本机时间">
        <input type="time" value={form.dailyAt} onChange={(event) => patch('dailyAt', event.target.value)} />
      </Field>}
      <details>
        <summary>传给下一步的数据</summary>
        <WorkflowValueEditor label="定时输入" kind="object" value={form.inputs} onChange={(value) => patch('inputs', value)} />
      </details>
      <small className="muted-small">AgentTB 打开时触发。定时使用确认的流程版本。</small>
      {saved.nextAt && <small>下次运行 {time(saved.nextAt)} · v{saved.revision}</small>}
      {saved.enabled && saved.revision !== revision &&
        <Notice>当前定时使用 v{saved.revision}。连接的步骤有修改时，请重新保存定时。</Notice>}
      {saved.lastError && <Notice variant="error">{saved.lastError}</Notice>}
      <Button icon="clock" busy={busy} disabled={form.enabled && !intervalValid} onClick={save}>保存定时</Button>
    </>}
  </div>;
}

export function LegacyWorkflowSchedule({ flow, toast, onClose, onSaved }) {
  return <Overlay title="原有流程定时" subtitle={flow.name} icon={<Icon name="clock" />} onClose={onClose}>
    <WorkflowSchedulePanel flowId={flow.id} revision={flow.revision} toast={toast} onDone={(value) => {
      onSaved(value);
      onClose();
    }} />
  </Overlay>;
}
