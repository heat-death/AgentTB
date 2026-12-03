export class AppError extends Error {
  constructor(message, status = 400, code = 'invalid_request', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function insist(condition, message, status = 400, code = 'invalid_request', details) {
  if (!condition) throw new AppError(message, status, code, details);
}

export function record(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function label(value, title, length = 140) {
  insist(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= length, title + '不能为空或超过 ' + length + ' 字符');
  return value.trim();
}

export function textValue(value, length = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, length) : '';
}

export function safeId(value, title = '标识') {
  insist(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value), title + '无效');
  return value;
}

export function known(object, key) {
  return typeof key === 'string' && Object.hasOwn(object, key);
}

const localFailures = {
  ENOENT: ['not_found', 404, '找不到目标文件或目录', '文件可能已移动，或当前目录不可访问。', '检查位置，再重新选择文件或目录。'],
  EACCES: ['permission_denied', 403, '系统拒绝访问文件或目录', '当前进程没有读取或写入该位置的权限。', '核对目录权限，或改用当前用户可访问的位置。'],
  EPERM: ['permission_denied', 403, '系统拒绝访问文件或目录', '文件可能被系统保护、被占用或无操作权限。', '检查权限和文件占用，再重试。'],
  ENOSPC: ['disk_full', 507, '磁盘没有足够空间', '系统报告目标磁盘空间不足。', '释放目标磁盘空间，或将工具库移到空间充足的磁盘。'],
  EDQUOT: ['disk_full', 507, '超出磁盘配额', '系统拒绝继续写入目标磁盘。', '检查磁盘配额，或改用其他可写磁盘。'],
  EBUSY: ['file_busy', 409, '文件或目录正在使用', '其他进程占用了目标位置。', '关闭占用此文件的应用，再重试。'],
  EEXIST: ['already_exists', 409, '目标位置已有同名项目', '操作会与已有文件或目录冲突。', '核对目标位置，或选择其他名称。'],
  ENAMETOOLONG: ['path_too_long', 422, '目标文件路径过长', '当前系统无法使用这个完整路径。', '选择更靠近盘符根目录的位置，或缩短目录名称。'],
  EIO: ['disk_io', 500, '磁盘读写失败', '系统在读取或写入时报告了设备错误。', '检查磁盘连接和状态，再重试。'],
  SQLITE_BUSY: ['file_busy', 409, '工具库正在被使用', '工具库数据库暂时被其他操作占用。', '等待当前操作结束后重试。'],
  SQLITE_FULL: ['disk_full', 507, '磁盘没有足够空间', '工具库数据库无法继续写入。', '检查工具库磁盘空间，再重试。'],
};

function networkCodes(error) {
  const candidates = [error, error?.cause];
  if (Array.isArray(error?.cause?.errors)) candidates.push(...error.cause.errors);
  return candidates.map((item) => item?.code || item?.name || '');
}

// Only curated diagnostics cross the boundary. Node exceptions may include private paths and URLs.
export function connectionError(error, context = {}) {
  const codes = networkCodes(error);
  const has = (...values) => codes.some((code) => values.includes(code));
  const detail = { ...(context.stage && { stage: context.stage }), ...(context.host && { host: context.host }) };
  const timeout = context.timedOut || has('TimeoutError', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT');
  if (timeout) return new AppError('连接或传输超时', 504, 'timeout', {
    ...detail, cause: '在等待连接、响应或下载数据时超过时限。', hint: '请重试，或检查网络和代理。较大的文件可改用较小下载入口。',
  });
  if (has('ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME')) return new AppError('域名解析失败', 502, 'network_dns', {
    ...detail, cause: '本机未能解析服务域名。', hint: '检查 DNS 和代理设置，确认浏览器可以访问该服务后重试。',
  });
  if (codes.some((code) => /^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|SELF_SIGNED_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT)/.test(code))) {
    return new AppError('无法验证 HTTPS 连接', 502, 'network_tls', {
      ...detail, cause: 'HTTPS 握手或证书验证失败。', hint: '检查系统日期、证书和网络代理设置。',
    });
  }
  if (has('ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH') ||
      error instanceof TypeError && error.message === 'terminated') {
    return new AppError('网络连接提前中断', 502, 'network_interrupted', {
      ...detail, cause: '下载连接在文件完整接收前关闭。', hint: '检查连接稳定性和代理设置，再重试。',
    });
  }
  if (has('ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN') ||
      error instanceof TypeError && error.message === 'fetch failed') {
    return new AppError('无法连接到远端服务', 502, 'network_unreachable', {
      ...detail, cause: '本机与远端服务之间未能建立或维持连接。', hint: '检查网络、代理和防火墙是否允许访问该服务。',
    });
  }
  return null;
}

export function cleanError(error) {
  if (error instanceof AppError) return error;
  if (Object.hasOwn(localFailures, error?.code)) {
    const [code, status, message, cause, hint] = localFailures[error.code];
    return new AppError(message, status, code, { stage: '访问本机文件', cause, hint });
  }
  const connection = connectionError(error);
  if (connection) return connection;
  if (error?.name === 'AbortError') return new AppError('操作已中断', 409, 'interrupted', {
    cause: '操作在完成前被终止。', hint: '确认目标仍可访问，再重试。',
  });
  return new AppError('操作失败', 500, 'internal_error', {
    cause: '程序遇到未能分类的异常。', hint: '可复制错误详情。再次发生时，请连同操作步骤提供给维护者。',
  });
}
