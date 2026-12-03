const sources = {
  check: '检查工具版本', compare: '比较工具版本', apply: '应用工具更新',
  latest: '下载最新版本', restore: '下载锁定版本', rollback: '切换工具版本',
};

export function operationLabel(path, method) {
  const [family, id, action] = Array.isArray(path) ? path : path.split('?')[0].split('/').filter(Boolean);
  if ((method==='POST'||method==='PATCH')&&family==='books'&&!action) return '整理资料库与文档索引';
  if (method === 'POST') {
    if (family === 'assets') {
      if (action === 'install-apply') return '安装或关联工具';
      if (action === 'download') return '下载工具';
      if (action === 'install') return '安装到软件';
      if (action === 'codex-share') return '共享 Skill 到 Codex';
      if (action === 'run') return '执行工具';
    }
    if (family === 'sources' && Object.hasOwn(sources, action)) return sources[action];
    if (family === 'import') {
      if (id === 'github') return '从 GitHub 导入';
      if (id === 'local' || id === 'upload') return '导入本地工具';
    }
    if (family === 'software' && action === 'import') return '从本机软件导入';
    if (family === 'software' && action === 'memory') return '导入本地记忆';
    if (family === 'harnesses' && action === 'sync') return '同步工具到软件';
    if (family === 'harnesses' && action === 'import') return '从本机软件导入';
    if (family === 'updates' && !id) return '处理 GitHub 更新';
    if (family === 'portable' && id === 'import') return '导入便携工具包';
  }
  if (method === 'GET' && family === 'sources' && action === 'package-info') return '查询上游包信息';
  if (method === 'GET' && family === 'portable' && id === 'export') return '导出便携工具包';
  if (method === 'GET' && family === 'software' && action === 'installed') return '扫描本机已安装工具';
  if (method === 'GET' && family === 'harnesses' && action === 'plan') return '扫描同步差异';
  if (method === 'DELETE' && family === 'assets' && action === 'codex-share') return '移除 Codex 共享';
  if (method === 'GET' && family === 'assets' && action === 'raw' &&
      typeof path === 'string' && /(?:[?&])download=true(?:&|$)/.test(path)) return '下载本地文件';
  return '';
}
