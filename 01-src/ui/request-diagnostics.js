const listeners = new Set();
let recent = [];
let serial = 0;

const recovery = {
  offline: '切回本地运行后再请求远程来源。',
  authentication_required: '刷新工作台；外部客户端请核对接入身份。',
  permission_denied: '核对当前账号对文件或目录的访问权限。',
  not_found: '刷新列表，核对条目、版本和文件路径。',
  revision_conflict: '读取最新版本，再保留或合并当前修改。',
  flow_conflict: '从版本与草稿查看当前修改，与新版本比较。',
  update_conflict: '核对冲突文件并选择要保留的版本。',
  busy: '等待当前任务结束后再试。',
  timeout: '确认服务可达，稍后重试；持续超时请查看任务涉及的文件和服务。',
  body_limit: '缩小导入内容或拆分任务后再试。',
  archive_limit: '改用较小的归档、子目录或正式发布版本。',
  network_error: '检查 AgentTB 服务是否仍在运行，再重试。',
  server_unreachable: '确认 AgentTB 仍在运行，重新打开本地工作台后再试。',
};

function publicText(value, limit = 600) {
  if (typeof value !== 'string') return '';
  return value.replace(/(bearer\s+|(?:authorization|token|api[_-]?key|password)\s*[:=]\s*)[^\s,]+/gi, '$1[已隐藏]')
    .replace(/(https?:\/\/[^\s"<>?#]+)[?#][^\s"<>]*/gi, '$1')
    .replace(/https?:\/\/[^/\s@]+@/gi, 'https://[已隐藏]@')
    .trim().slice(0, limit);
}

function actionLabel(path, method) {
  if (/^\/sources\/[^/]+\/(?:latest|restore)$/.test(path) || /\/assets\/[^/]+\/download$/.test(path)) return '下载工具';
  if (path.startsWith('/sources/')) return '来源与版本';
  if (path.startsWith('/import/') || method === 'POST' && path === '/assets') return '导入工具';
  if (path.startsWith('/portable/')) return '便携工具包';
  if (path.startsWith('/software') || path.startsWith('/harnesses')) return '软件接入与同步';
  if (path.startsWith('/updates')) return '检查与更新';
  if (path.startsWith('/flows') || path.startsWith('/runs')) return '工作流';
  if (path.startsWith('/assets')) return '工具与文件';
  if (path.startsWith('/settings')) return '工作台设置';
  if (path.startsWith('/events')) return '读取调用记录';
  return '访问本地工作台';
}

export function diagnose(problem) {
  const error = typeof problem === 'string' ? { message: problem } : problem || {};
  const details = error.details ?? {};
  const code = publicText(error.code, 100);
  const status = Number.isInteger(details.status) ? details.status : Number.isInteger(error.status) && error.status > 0 ? error.status : undefined;
  const explicitHint = publicText(details.hint || details.action);
  return {
    message: publicText(error.message) || '请求未完成',
    ...(code && { code }),
    ...(status && { status }),
    ...Object.fromEntries(['retryAfterSeconds', 'limitBytes', 'receivedBytes', 'expectedBytes']
      .filter((field) => Number.isFinite(details[field])).map((field) => [field, details[field]])),
    stage: publicText(details.stage, 100),
    cause: publicText(details.cause),
    host: publicText(details.host, 100),
    repo: publicText(details.repo, 120),
    ...(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[a-f0-9]{40}\/[\w./-]+$/i.test(details.recoveryUrl || '') &&
      { recoveryUrl: details.recoveryUrl }),
    hint: explicitHint || recovery[code] || (status === 401 || status === 403
      ? '核对当前工作台或客户端的访问权限。'
      : status >= 500 ? '稍后重试；如重复出现，可复制诊断信息。' : ''),
  };
}

export function reportRequestError(error, path, method = 'GET') {
  if (error?.name === 'AbortError' || path.startsWith('/progress')) return;
  const action = actionLabel(path.split('?')[0], method);
  const entry = { ...diagnose(error), action, time: new Date().toISOString(), id: ++serial };
  recent = [entry, ...recent.filter((item) =>
    item.action !== action || item.code !== entry.code || item.message !== entry.message || item.stage !== entry.stage)].slice(0, 24);
  for (const listener of listeners) listener();
}

export function subscribeProblems(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getProblems() {
  return recent;
}
