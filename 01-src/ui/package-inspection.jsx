import React, { useEffect, useRef, useState } from 'react';
import { api, encoded, time } from './api.js';
import { Button, Field } from './components.jsx';
import { RequestFailure } from './request-failure.jsx';

const packageStyles = { repository: '完整仓库', directory: '子目录', file: '单文件', release: '发布附件' };
const count = new Intl.NumberFormat('zh-CN');
const size = (value) => !Number.isFinite(value) ? '上游未提供' : value >= 1_048_576
  ? (value / 1_048_576).toFixed(2) + ' MiB' : value >= 1024 ? (value / 1024).toFixed(1) + ' KiB' : count.format(value) + ' 字节';
const exact = (value) => Number.isFinite(value) ? count.format(value) + ' 字节' : undefined;

export function PackageInspection({ source, offline, disabled }) {
  const latest = source.canDownloadLatest || !source.lockedVersion;
  const [version, setVersion] = useState(latest ? 'latest' : 'locked');
  const [info, setInfo] = useState(null);
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  async function lookup() {
    const current = new AbortController();
    request.current?.abort();
    request.current = current;
    setBusy(true);
    setProblem(null);
    try {
      const result = await api('/sources/' + encoded(source.id) + '/package-info?version=' + version,
        'GET', undefined, { signal: current.signal });
      if (!current.signal.aborted) setInfo(result);
    } catch (error) {
      if (!current.signal.aborted) setProblem(error);
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }

  return <div className="form-stack package-inspection">
    <div className="package-inspection-actions">
      {latest && source.lockedVersion && <Field label="查询目标">
        <select value={version} disabled={busy || disabled} onChange={(event) => {
          setVersion(event.target.value);
          setInfo(null);
          setProblem(null);
        }}>
          <option value="latest">上游最新版本</option>
          <option value="locked">已锁定的上游版本</option>
        </select>
      </Field>}
      <Button icon="search" busy={busy} disabled={offline || disabled} onClick={lookup}>
        {busy ? '正在查询…' : '查询版本与包信息'}
      </Button>
    </div>
    {problem && <RequestFailure error={problem} title="包信息查询失败" onRetry={!offline && !busy && !disabled ? lookup : undefined} />}
    {info && <div className="package-inspection-result" aria-label="上游包信息">
      <div className="pane-title"><h4>上游包信息</h4><small>{time(info.checkedAt)}</small></div>
      <dl className="meta-list">
        <div><dt>{info.requested === 'locked' ? '锁定的上游版本' : info.fixed ? '指定的上游提交' : '上游最新版本'}</dt>
          <dd className="monospace" title={info.version}>{info.version}</dd></div>
        <div><dt>下载范围</dt><dd>{[packageStyles[info.kind], info.scope].filter(Boolean).join(' · ')}</dd></div>
        <div><dt>上游文件总量</dt><dd title={exact(info.logicalBytes)}>{size(info.logicalBytes)}{Number.isInteger(info.fileCount) && ' · ' + count.format(info.fileCount) + ' 个文件'}</dd></div>
        <div><dt>下载包大小</dt><dd title={exact(info.transferBytes)}>{size(info.transferBytes)}</dd></div>
        {info.language && <div><dt>主要语言</dt><dd>{info.language}</dd></div>}
      </dl>
      {info.description && <p className="package-upstream-description">{info.description}</p>}
      {info.sizeMessage && <p className="muted-small">{info.sizeMessage}</p>}
      {info.transferBytes == null && info.logicalBytes != null && <p className="muted-small">上游文件总量按源文件清单统计，压缩包的实际传输大小由 GitHub 响应决定。</p>}
    </div>}
  </div>;
}
