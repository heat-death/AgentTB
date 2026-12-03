import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { downloadedFile, openDownloadedArchive, responseLength, writeResponseFile } from './github-archive.mjs';
import { AppError, connectionError, insist, textValue } from './errors.mjs';
import { reportProgress } from './progress.mjs';
import { digest, MAX_DOWNLOAD_BYTES, relativePath, unpackZip } from './files.mjs';

const GITHUB_HOSTS = new Set(['api.github.com', 'github.com', 'codeload.github.com',
  'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'raw.githubusercontent.com']);
const SHA = /^[a-f0-9]{40}$/i;
const MAX_TREE_RESPONSE_BYTES = 8 * 1024 * 1024;

export function parseGitHub(raw, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(raw ?? '').trim());
  } catch {
    throw new AppError('请粘贴 https://github.com/ 开头的仓库地址');
  }
  insist(parsed.protocol === 'https:' && parsed.hostname === 'github.com' && !parsed.port &&
    !parsed.username && !parsed.password, '请使用 HTTPS GitHub 仓库地址');
  let parts;
  try {
    parts = parsed.pathname.split('/').slice(1).filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new AppError('GitHub 地址编码无效');
  }
  const owner = parts[0] ?? '';
  const repo = (parts[1] ?? '').replace(/\.git$/i, '');
  insist(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner) && /^[a-zA-Z0-9_.-]{1,100}$/.test(repo) &&
    repo !== '.' && repo !== '..', 'GitHub 地址需包含用户或组织名以及仓库名');
  if (parts[2] === 'releases' && parts[3] === 'download' && parts.length === 6) {
    const releaseTag = textValue(parts[4], 250);
    const releaseFile = relativePath(parts[5]);
    insist(!releaseFile.includes('/') && releaseTag, 'GitHub Release 文件地址无效');
    return { kind: 'github', owner, repo, url: parsed.origin + parsed.pathname, ref: '', path: '', releaseTag, releaseFile };
  }
  insist(parts.length === 2 || (parts.length >= 4 && ['tree', 'blob'].includes(parts[2])),
    '支持仓库主页、文件、子目录和 Release 下载链接');
  const ref = textValue(options.ref, 250) || textValue(parts[3], 250);
  const path = relativePath(typeof options.path === 'string' ? options.path : parts.slice(4).join('/'), true);
  return { kind: 'github', owner, repo, url: parsed.origin + parsed.pathname, ref, path,
    pathKind: parts[2] || '', releaseTag: '', releaseFile: '' };
}

export function githubUpstream(pkg) {
  if (pkg.source.kind === 'github') return pkg.source;
  if (!pkg.source.url) return null;
  try { return parseGitHub(pkg.source.url); } catch { return null; }
}

function sizeLimit(capacity, measurement, details) {
  const limit = Math.ceil(capacity / (1024 * 1024));
  return new AppError('下载超过 ' + limit + ' MiB 上限', 413, 'download_limit', {
    ...details, limitBytes: capacity, ...measurement,
    cause: '当前仓库或文件的传输体积超过了工具库限制。',
    hint: '可改用较小的文件、子目录或 Release。完整仓库可以用本地目录引用。',
  });
}

async function responseBytes(response, capacity, details, onBytes) {
  const coding = response.headers.get('content-encoding');
  const length = Number(response.headers.get('content-length'));
  const estimate = (!coding || coding.toLowerCase() === 'identity') && Number.isSafeInteger(length) && length > 0 ? length : 0;
  if (estimate > capacity) {
    await response.body?.cancel().catch(() => {});
    throw sizeLimit(capacity, { expectedBytes: estimate }, details);
  }
  onBytes?.(0, estimate || null);
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > capacity) throw sizeLimit(capacity, { receivedBytes: size }, details);
      chunks.push(value);
      onBytes?.(size, estimate || null);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function responseProblem(response, details) {
  const status = response.status;
  const retry = response.headers.get('retry-after');
  const remaining = response.headers.get('x-ratelimit-remaining');
  const reset = response.headers.get('x-ratelimit-reset');
  // A 403 alone can represent access denial. Only read a bounded message to detect secondary rate limits.
  let rateMessage = false;
  if (status === 403 && remaining !== '0' && !retry) {
    const reader = response.body?.getReader();
    try {
      const chunk = await reader?.read();
      rateMessage = /rate limit|abuse detection/i.test(new TextDecoder().decode(chunk?.value?.slice(0, 4096)));
    } catch {} finally { await reader?.cancel().catch(() => {}); }
  } else {
    await response.body?.cancel().catch(() => {});
  }
  const errorDetails = { ...details, status };
  if (status === 429 || status === 403 && (remaining === '0' || retry || rateMessage)) {
    const retryDelay = retry === null ? Number(reset) - Date.now() / 1000 :
      /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry) - Date.now()) / 1000;
    return new AppError('GitHub 请求频率已达到限额', 502, 'github_rate_limit', {
      ...errorDetails, ...(retryDelay > 0 && Number.isFinite(retryDelay) && { retryAfterSeconds: Math.ceil(retryDelay) }),
      cause: 'GitHub 对当前网络或账号限制了请求频率。',
      hint: '等待限额恢复后再试。也可检查 AgentTB 配置的 GitHub 令牌。',
    });
  }
  const common = {
    401: ['github_credentials', 'GitHub 身份验证失败', 'GitHub 未接受当前凭据。', '检查 GitHub 令牌是否过期，以及文件读取权限。'],
    403: ['github_access_denied', 'GitHub 拒绝访问', 'GitHub 未允许读取请求的内容。', '核对仓库可见性、账号权限和 GitHub 令牌。'],
    404: ['github_missing', 'GitHub 找不到请求的内容', '仓库、版本或文件不可见，或已被移动。', '在浏览器核对仓库、分支或锁定版本。私有仓库还需检查令牌权限。'],
    415: ['github_media_type', 'GitHub 拒绝此次下载格式', 'GitHub 未接受请求中的内容格式。', '可稍后重试，或选择发布文件和单文件地址。'],
  };
  const [code, title, cause, hint] = common[status] || (status >= 500 ?
    ['github_service', 'GitHub 服务暂时无法响应', 'GitHub 返回了服务器错误。', '等待一段时间后重试。'] :
    ['github_error', 'GitHub 未能处理请求', '服务器返回了未预期的响应。', '检查来源地址后重试。']);
  return new AppError(title + '（HTTP ' + status + '）', 502, code, { ...errorDetails, cause, hint });
}

function unpackDownload(bytes, options) {
  const stage = '检查并解压文件';
  reportProgress({ stage, done: null, total: null, unit: '' });
  try {
    return unpackZip(bytes, options);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const hint = error.code === 'package_limit' ? '选择较小的目录或发布文件。完整仓库可改用本地目录引用。' :
      '确认来源返回的是有效 ZIP，或改用单文件和其他发布版本。';
    throw new AppError(error.message, error.status, error.code, {
      ...error.details, stage, cause: error.message, hint,
    });
  }
}

export class GitHub {
  constructor(fetcher = fetch) {
    this.fetch = fetcher;
  }

  async request(url, token = '', { binary = false, plain = false, notFound = false, apiAccept = '', onBytes,
    maxBytes = binary ? MAX_DOWNLOAD_BYTES : 2 * 1024 * 1024, destination, expectedBytes, method = 'GET',
    timeout = method === 'HEAD' ? 8_000 : binary ? 120_000 : 35_000, archiveHead = false } = {}) {
    const direct = destination ? new AbortController() : null;
    const signal = direct?.signal ?? AbortSignal.timeout(timeout);
    const stage = binary ? '下载 GitHub 文件' : '读取 GitHub 来源信息';
    const publish = onBytes ?? (binary ? (done, total) => reportProgress({ stage, done, total, unit: 'bytes' }) : undefined);
    const idle = direct && setTimeout(() => direct.abort(new DOMException('Download stalled', 'TimeoutError')), 120_000).unref();
    const publishStreamed = (done, total) => {
      if (done > 0) idle?.refresh();
      publish(done, total);
    };
    try {
      let current = new URL(url);
      for (let hop = 0; hop < 6; hop += 1) {
        insist(current.protocol === 'https:' && GITHUB_HOSTS.has(current.hostname) && !current.port &&
          !current.username && !current.password, 'GitHub 返回了无法验证的下载地址', 502, 'github_redirect', {
          stage, cause: '重定向目标不在 GitHub 已知下载域名中。', hint: '核对来源地址或换用 GitHub 官方下载入口。',
        });
        const accept = current.hostname === 'api.github.com' && apiAccept ? apiAccept :
          binary ? 'application/octet-stream' : plain ? '*/*' : 'application/vnd.github+json';
        const headers = { 'User-Agent': 'AgentTB/0.2', Accept: accept };
        if (token && current.hostname === 'api.github.com') headers.Authorization = 'Bearer ' + token;
        let details = { stage: '连接 GitHub', host: current.hostname };
        try {
          const response = await this.fetch(current, { ...(method === 'HEAD' && { method }), headers, redirect: 'manual', signal });
          const location = response.headers.get('location');
          if ([301, 302, 303, 307, 308].includes(response.status) && location) {
            await response.body?.cancel().catch(() => {});
            try { current = new URL(location, current); }
            catch { throw new AppError('GitHub 返回了无效的下载地址', 502, 'github_redirect', { stage, host: current.hostname }); }
            continue;
          }
          details = { stage, host: current.hostname };
          if (response.status === 404 && notFound) {
            await response.body?.cancel().catch(() => {});
            return null;
          }
          if (!response.ok) throw await responseProblem(response, details);
          if (destination) return await writeResponseFile(response, destination, publishStreamed, signal, expectedBytes);
          if (method === 'HEAD') {
            await response.body?.cancel().catch(() => {});
            return !archiveHead || /(?:zip|octet-stream)/i.test(response.headers.get('content-type') || '')
              ? responseLength(response) : null;
          }
          const body = await responseBytes(response, maxBytes, details, publish);
          if (binary) return body;
          if (plain) return body.toString('utf8');
          try { return JSON.parse(body.toString('utf8')); }
          catch { throw new AppError('GitHub 返回了无法识别的数据', 502, 'github_format', {
            ...details, cause: '预期收到来源信息，但响应不是有效的 JSON。', hint: '检查代理是否替换了服务响应，再重试。',
          }); }
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw connectionError(error, { ...details, timedOut: signal.aborted }) ?? error;
        }
      }
      throw new AppError('GitHub 下载重定向过多', 502, 'github_redirect', {
        stage, cause: '请求经过多次跳转后仍未到达下载文件。', hint: '核对仓库或 Release 地址，再重试。',
      });
    } finally {
      clearTimeout(idle);
    }
  }

  async resolve(source, token = '', { latest = false } = {}) {
    if (source.releaseTag) {
      if (!latest) return { version: source.releaseTag, resolvedRef: source.releaseTag };
      const release = await this.request('https://api.github.com/repos/' + source.owner + '/' + source.repo + '/releases/latest', token);
      insist(typeof release?.tag_name === 'string' && release.assets?.some((asset) => asset.name === source.releaseFile),
        '最新正式发布没有同名下载文件，请从仓库选择合适的发布文件', 404, 'missing_release_asset');
      return { version: release.tag_name, resolvedRef: release.tag_name };
    }
    if (SHA.test(source.ref)) return { version: source.ref, resolvedRef: source.ref };
    const path = '/' + source.owner + '/' + source.repo;
    let version;
    try {
      const api = 'https://api.github.com/repos' + path;
      if (source.ref) version = (await this.request(api + '/commits/' + encodeURIComponent(source.ref), token))?.sha;
      else version = (await this.request(api + '/commits?per_page=1', token))?.[0]?.sha;
    } catch (error) {
      if (error.code !== 'github_rate_limit' && (token || error.code !== 'github_access_denied')) throw error;
      const root = 'https://github.com' + path;
      const feed = root + '/commits' + (source.ref ? '/' + encodeURIComponent(source.ref) : '') + '.atom';
      const xml = await this.request(feed, '', { plain: true, notFound: true });
      version = /Grit::Commit\/([a-f0-9]{40})<\/id>/i.exec(xml ?? '')?.[1];
      if (!version && source.ref) {
        const patch = await this.request(root + '/commit/' + encodeURIComponent(source.ref) + '.patch', '', { plain: true, notFound: true });
        version = /^From ([a-f0-9]{40}) /i.exec(patch ?? '')?.[1];
      }
      if (!version) throw error;
    }
    insist(SHA.test(version ?? ''), 'GitHub 未返回有效的提交号');
    return { version, resolvedRef: source.ref };
  }

  async packageInfo(source, version, token = '') {
    const root = 'https://api.github.com/repos/' + source.owner + '/' + source.repo;
    const repoInfo = this.request(root, token, { timeout: 6_000 }).then((repo) => ({
      description: textValue(repo?.description, 600),
      language: textValue(repo?.language, 50),
    })).catch(() => ({}));
    if (source.releaseTag) {
      const [release, repository] = await Promise.all([
        this.request(root + '/releases/tags/' + encodeURIComponent(version), token), repoInfo,
      ]);
      const asset = release.assets?.find(({ name }) => name === source.releaseFile);
      insist(asset, '该发布版本没有此下载文件', 404, 'missing_release_asset');
      const size = Number.isSafeInteger(asset.size) && asset.size >= 0 ? asset.size : null;
      return {
        kind: 'release', scope: source.releaseFile, logicalBytes: null, transferBytes: size, fileCount: 1,
        sizeStatus: size === null ? 'unavailable' : 'known', sizeSource: size === null ? null : 'release_asset',
        publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
        ...repository,
      };
    }
    insist(SHA.test(version), 'GitHub 未返回有效的提交号');

    // A ZIP transport denominator can only come from that archive's actual response headers.
    const path = source.path;
    const canHeadRaw = path && source.pathKind === 'blob' && !token;
    const rawPath = canHeadRaw ? path.split('/').map(encodeURIComponent).join('/') : '';
    const headUrl = canHeadRaw
      ? 'https://raw.githubusercontent.com/' + source.owner + '/' + source.repo + '/' + version + '/' + rawPath
      : !path ? root + '/zipball/' + version : '';
    const [treeResult, header, repository] = await Promise.allSettled([
      this.request(root + '/git/trees/' + version + '?recursive=1', token, { maxBytes: MAX_TREE_RESPONSE_BYTES }),
      headUrl ? this.request(headUrl, token, { method: 'HEAD', binary: true,
        apiAccept: 'application/vnd.github+json', archiveHead: !path }) : null,
      repoInfo,
    ]);
    const tree = treeResult.status === 'fulfilled' ? treeResult.value : null;
    const transferBytes = header.status === 'fulfilled' ? header.value : null;
    const complete = tree?.truncated === false && Array.isArray(tree.tree);
    const entry = Array.isArray(tree?.tree) && path ? tree.tree.find((item) => item.path === path) : null;
    if (complete && path) insist(entry, '此版本没有该文件或目录', 404, 'missing_upstream_path');
    if (treeResult.status === 'rejected' && transferBytes === null &&
      ['github_missing', 'github_credentials', 'github_access_denied'].includes(treeResult.reason?.code)) throw treeResult.reason;
    const kind = !path ? 'repository' : entry?.type === 'blob' || (!entry && source.pathKind === 'blob') ? 'file' : 'directory';
    const files = complete ? tree.tree.filter((item) => item.type === 'blob' && ['100644', '100755'].includes(item.mode) &&
      (!path || (kind === 'file' ? item.path === path : item.path.startsWith(path + '/')))) : null;
    const count = files && (kind !== 'file' || files.length) ? files.length : null;
    const sum = count !== null && files.every(({ size }) => Number.isSafeInteger(size) && size >= 0)
      ? files.reduce((total, { size }) => total + size, 0) : null;
    const logicalBytes = Number.isSafeInteger(sum) ? sum : null;
    const fileCount = count ?? (kind === 'file' && transferBytes !== null ? 1 : null);
    return {
      kind, scope: path, logicalBytes, transferBytes, fileCount, ...repository.value,
      sizeStatus: logicalBytes !== null ? 'known' : transferBytes !== null || tree?.truncated || count !== null ? 'partial' : 'unavailable',
      sizeSource: logicalBytes !== null ? 'git_tree' : transferBytes !== null ? 'response_header' : null,
      ...(tree?.truncated && { sizeMessage: 'GitHub 截断了文件清单，未能核实目录总量。' }),
      ...(treeResult.status === 'rejected' && treeResult.reason instanceof AppError &&
        { sizeMessage: treeResult.reason.code === 'download_limit'
          ? 'GitHub 的文件清单过大，本次未能核实目录总量。' : treeResult.reason.message }),
    };
  }

  async download(source, version, token = '', { directory } = {}) {
    const root = 'https://api.github.com/repos/' + source.owner + '/' + source.repo;
    if (source.releaseTag) {
      const url = 'https://github.com/' + source.owner + '/' + source.repo + '/releases/download/' +
        encodeURIComponent(version) + '/' + encodeURIComponent(source.releaseFile);
      if (directory) return this.stagedDownload(directory, [url], token, source.releaseFile);
      const bytes = await this.request(url, token, { binary: true });
      const files = /\.zip$/i.test(source.releaseFile) ? unpackDownload(bytes) : [[source.releaseFile, bytes]];
      return { files, checksum: digest(bytes) };
    }
    insist(SHA.test(version), '该项目没有可恢复的锁定提交');
    if (source.path) {
      const encodedPath = source.path.split('/').map(encodeURIComponent).join('/');
      const rawUrl = 'https://raw.githubusercontent.com/' + source.owner + '/' + source.repo + '/' + version + '/' + encodedPath;
      if (source.pathKind === 'blob' && !token) {
        if (directory) {
          const direct = await this.stagedDownload(directory, [rawUrl], '', basename(source.path), { notFound: true, raw: true });
          if (direct) return direct;
        } else {
          const direct = await this.request(rawUrl, '', { binary: true, notFound: true });
          if (direct) return { files: [[basename(source.path), direct]], checksum: digest(direct) };
        }
      }
      try {
        const metadata = await this.request(root + '/contents/' + encodedPath + '?ref=' + version, token, { notFound: true });
        insist(metadata !== null, '锁定版本中找不到指定的 GitHub 子路径', 404, 'missing_upstream_path');
        if (!Array.isArray(metadata) && metadata.type === 'file') {
          if (directory && metadata.encoding !== 'base64') {
            const expectedBytes = Number.isSafeInteger(metadata.size) && metadata.size >= 0 ? metadata.size : undefined;
            const raw = token ? root + '/contents/' + encodedPath + '?ref=' + version : rawUrl;
            return this.stagedDownload(directory, [raw], token, basename(source.path),
              { expectedBytes, raw: true, apiAccept: 'application/vnd.github.raw+json' });
          }
          const direct = typeof metadata.content === 'string' && metadata.encoding === 'base64'
            ? Buffer.from(metadata.content, 'base64')
            : await this.request(rawUrl, '', { binary: true });
          return { files: [[basename(source.path), direct]], checksum: digest(direct) };
        }
        insist(Array.isArray(metadata), '只支持下载普通仓库目录和文件');
        const files = !token && metadata.some((entry) => entry?.type === 'dir')
          ? (await this.treeDirectory(root, source.path, version, token)) ?? metadata : metadata;
        const selected = !token && await this.smallDirectory(source, version, files);
        if (selected) return selected;
      } catch (error) {
        if (error.code !== 'github_rate_limit' && (token || error.code !== 'github_access_denied')) throw error;
      }
    }
    const urls = [root + '/zipball/' + version, 'https://codeload.github.com/' + source.owner + '/' + source.repo + '/zip/' + version];
    const select = (key) => {
      const slash = key.indexOf('/');
      if (slash < 0) return '';
      const within = key.slice(slash + 1);
      if (within.startsWith('.git/') || within.includes('/node_modules/')) return '';
      if (!source.path) return within;
      if (within === source.path) return basename(within);
      return within.startsWith(source.path + '/') ? within.slice(source.path.length + 1) : '';
    };
    if (directory) return this.stagedDownload(directory, urls, token, '', { select, apiAccept: 'application/vnd.github+json' });
    let bytes;
    try {
      bytes = await this.archiveRequest(urls, token);
    } catch (error) {
      this.wholeArchiveError(error, source, version);
    }
    const files = unpackDownload(bytes, { select });
    insist(files.length, '锁定版本中没有可导入的文件', 404, 'missing_upstream_path', {
      stage: '检查并解压文件', hint: '检查此版本是否包含所选文件或目录。',
    });
    return { files, checksum: digest(bytes) };
  }

  async archiveRequest([url, fallback], token, options = {}) {
    try {
      return await this.request(url, token, { binary: true, apiAccept: 'application/vnd.github+json', ...options });
    } catch (error) {
      const interrupted = !token && options.destination && ['timeout', 'network_interrupted'].includes(error.code);
      if (!fallback || !(['github_rate_limit', 'github_media_type'].includes(error.code) ||
        !token && error.code === 'github_access_denied' || interrupted)) throw error;
      if (interrupted) {
        await unlink(options.destination).catch((problem) => {
          if (problem.code !== 'ENOENT') throw problem;
        });
        reportProgress({ stage: '切换到 GitHub 备用下载地址' });
      }
      return this.request(fallback, '', { binary: true, ...options });
    }
  }

  async stagedDownload(directory, urls, token, name, { select, raw, ...options } = {}) {
    const destination = join(directory, 'github-' + randomUUID() + '.part');
    try {
      const downloaded = await this.archiveRequest(urls, token, { ...options, destination });
      if (!downloaded) return null;
      if (raw || name && !/\.zip$/i.test(name)) return downloadedFile(destination, downloaded.size, downloaded.checksum, name);
      return await openDownloadedArchive(destination, downloaded.checksum, select);
    } catch (error) {
      await unlink(destination).catch(() => {});
      throw error;
    }
  }

  async treeDirectory(root, path, version, token) {
    try {
      const result = await this.request(root + '/git/trees/' + version + '?recursive=1', token);
      if (result?.truncated || !Array.isArray(result?.tree)) return null;
      return result.tree.filter((entry) => entry.type === 'blob' && ['100644', '100755'].includes(entry.mode) &&
        entry.path.startsWith(path + '/')).map((entry) => ({
        ...entry, type: 'file', name: entry.path.slice(path.length + 1),
      }));
    } catch {
      return null;
    }
  }

  wholeArchiveError(error, source, version) {
    if (error.code === 'download_limit' && !source.path && source.owner.toLowerCase() === 'mrdoob' &&
        source.repo.toLowerCase() === 'three.js') {
      error.details = {
        ...error.details,
        recoveryUrl: 'https://github.com/mrdoob/three.js/tree/' + version + '/build',
        hint: '可下载同一提交的 build 目录，里面是 Three.js 构建产物。完整仓库包含文档和示例，可用本地目录引用。',
      };
    }
    throw error;
  }

  async smallDirectory(source, version, items) {
    // Download bounded manifests directly. Other selections use the disk-backed ZIP path.
    if (!items.length || items.length > 128 || !items.every((item) => item?.type === 'file' &&
      typeof item.name === 'string' && item.path === source.path + '/' + item.name &&
      Number.isSafeInteger(item.size) && item.size >= 0)) return null;
    const total = items.reduce((sum, { size }) => sum + size, 0);
    if (total > MAX_DOWNLOAD_BYTES) return null;
    const names = new Set();
    const files = [];
    let received = 0;
    for (const item of items.toSorted((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const key = relativePath(item.name);
      const folded = key.toLowerCase();
      insist(!names.has(folded), '来源包含无法区分的同名文件', 422, 'github_path_conflict');
      names.add(folded);
      const rawPath = item.path.split('/').map(encodeURIComponent).join('/');
      const rawUrl = 'https://raw.githubusercontent.com/' + source.owner + '/' + source.repo + '/' + version + '/' + rawPath;
      const bytes = await this.request(rawUrl, '', {
        binary: true, notFound: true, maxBytes: MAX_DOWNLOAD_BYTES - received,
        onBytes: (done) => reportProgress({ stage: '下载 GitHub 目录文件', done: received + done, total: total || null, unit: 'bytes' }),
      });
      if (!bytes || bytes.length !== item.size) return null;
      received += bytes.length;
      files.push([key, bytes]);
    }
    return { files, checksum: digest(JSON.stringify(files.map(([key, bytes]) => [key, digest(bytes)]))) };
  }
}
