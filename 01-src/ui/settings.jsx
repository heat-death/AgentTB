import React, { useEffect, useRef, useState } from 'react';
import { Button, Field, Icon, Notice, Switch } from './components.jsx';
import { api, safeCopy, saveFile } from './api.js';
import { ArchiveDrawer } from './archive.jsx';

export function SettingsScreen({ data, reload, toast, onSettings }) {
  const [mode, setMode] = useState(data.settings.updateMode);
  const [scope, setScope] = useState(data.settings.updateScope || 'selected');
  const [interval, setInterval] = useState(data.settings.updateInterval);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [archive, setArchive] = useState(false);
  const [bundleMode, setBundleMode] = useState('full');
  const upload = useRef(null);
  useEffect(() => { setMode(data.settings.updateMode); setScope(data.settings.updateScope || 'selected'); setInterval(data.settings.updateInterval); },
    [data.settings.updateMode, data.settings.updateScope, data.settings.updateInterval]);
  async function action(key, file) {
    setBusy(key);
    setError('');
    try {
      if (key === 'download') {
        const payload = await api('/portable/export?mode=' + bundleMode, 'GET', undefined, { download: true });
        saveFile('AgentTB-工具包.zip', payload, 'application/zip');
        toast('便携包已生成');
      } else if (key === 'upload' && file) {
        const result = await api('/portable/import', 'POST', file);
        await reload();
        toast('已恢复 ' + result.assets + ' 项资源和 ' + result.flows + ' 条工作流' +
          (result.profiles ? '、' + result.profiles + ' 项角色配置' : '') + (result.projects ? '、' + result.projects + ' 项精选项目' : '') + (result.books ? '、'+result.books+' 个资料库' : ''));
      } else if (key === 'scheduler') {
        await onSettings({ updateMode: mode, updateScope: scope, updateInterval: Number(interval) });
        toast('已保存更新设置');
      } else if (key === 'copy') {
        await safeCopy(data.root);
        toast('已复制工具库路径');
      } else if (key === 'shutdown') {
        await api('/shutdown', 'POST', {});
        toast('AgentTB 正在退出');
      }
    } catch (problem) { setError(problem.message); }
    finally {
      setBusy('');
      if (upload.current) upload.current.value = '';
    }
  }


  return <div className="workspace" data-enter>
    <div className="page-heading"><div><h1>设置与迁移</h1><p>管理本地库、离线访问和可携带的工具包。</p></div></div>
    {error && <Notice variant="error">{error}</Notice>}
    <div className="settings-layout">
      <section className="settings-panel"><h2><Icon name="disk" />本地工具库</h2>
        <div className="setting-row"><div><strong>按名称浏览</strong><p className="monospace wrap-path">{data.browseRoot}</p></div><Button icon="folder" onClick={async()=>{try {await api('/directory','POST',{});} catch(e){setError(e.message);}}}>打开工具目录</Button></div>
        <div className="setting-row"><div><strong>库目录</strong><p className="monospace wrap-path">{data.root}</p></div><Button icon="copy" onClick={() => action('copy')}>复制路径</Button></div>
        <div className="setting-row"><div><strong>离线模式</strong><p>允许本地调用、预览和同步，暂停外部 GitHub 与远程 API 请求。</p></div>
          <Switch checked={data.settings.offline} label="离线模式" onChange={(offline) => { void onSettings({ offline }).catch(() => {}); }} /></div>
        <div className="setting-row"><div><strong>本地自动同步</strong><p>适用于已登记并启用自动同步的目标。</p></div>
          <Switch checked={data.settings.autoSync} label="本地自动同步" onChange={(autoSync) => { void onSettings({ autoSync }).catch(() => {}); }} /></div>
      </section>
      <section className="settings-panel"><h2><Icon name="refresh" />GitHub 更新</h2>
        <div className="form-grid">
          <Field label="调度方式"><select value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="manual">手动更新</option><option value="check">定期检查</option><option value="apply">自动应用更新</option></select></Field>
          <Field label="间隔（分钟）"><input type="number" min="5" max="1440" value={interval} onChange={(event) => setInterval(event.target.value)} /></Field>
        </div>
        <Field label="定时范围"><select value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="selected">已选来源</option><option value="all">全部 GitHub 关联</option>
        </select></Field>
        <p className="muted-small">首次采用本机工具的上游版本时，先在来源页查看差异。文件冲突也在来源页处理。</p>
        <div className="align-end"><Button icon="save" onClick={() => action('scheduler')} busy={busy === 'scheduler'}>保存更新设置</Button></div>
      </section>
      <section className="settings-panel"><h2><Icon name="package" />便携工具包</h2>
        <Field label="导出方式"><select value={bundleMode} onChange={(event) => setBundleMode(event.target.value)}>
          <option value="full">完整工具包</option><option value="references">GitHub 只保留锁定引用</option></select></Field>
        <p className="muted-small">包含工具、使用关系、工作流、角色与精选项目。认证令牌在新环境重新绑定。整库离线迁移时，可退出程序并带走 Library 文件夹。</p>
        <div className="wrap-actions">
          <input ref={upload} type="file" hidden accept=".zip" onChange={(event) => action('upload', event.target.files[0])} />
          <Button variant="primary" icon="download" onClick={() => action('download')} busy={busy === 'download'}>导出工具包</Button>
          <Button icon="upload" onClick={() => upload.current?.click()} busy={busy === 'upload'}>导入工具包</Button>
        </div>
      </section>
      <section className="settings-panel"><h2><Icon name="archive" />回收区</h2>
        <p>恢复已删除的工具或工作流。</p><Button icon="archive" onClick={() => setArchive(true)}>打开回收区</Button>
      </section>
    </div>
    <div className="section-footer"><span>AgentTB v{data.version}</span><Button onClick={() => action('shutdown')}>退出本地服务</Button></div>
    {archive && <ArchiveDrawer reload={reload} toast={toast} onClose={() => setArchive(false)} />}
  </div>;
}
