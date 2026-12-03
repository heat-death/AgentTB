import { readFile, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { githubUpstream } from './github.mjs';
import { insist } from './errors.mjs';

export function componentEdges(asset) {
  const edges = new Map();
  for (const id of asset.optionalComponents ?? []) edges.set(id, 'optional');
  for (const id of asset.dependencies ?? []) edges.set(id, 'required');
  if (asset.runner?.engine?.startsWith('asset:')) edges.set(asset.runner.engine.slice(6), 'engine');
  return edges;
}

export function checkComponentGraph(root, byId) {
  const visited = new Set();
  const visiting = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    insist(!visiting.has(id), '组件不能引用自己或形成循环', 409, 'component_cycle');
    const asset = byId.get(id);
    if (!asset) return;
    visiting.add(id);
    for (const child of componentEdges(asset).keys()) visit(child);
    visiting.delete(id);
    visited.add(id);
  }
  visit(root.id);
}

function manifestBasis(catalog, asset) {
  const pkg = catalog.packageFor(asset);
  return JSON.stringify([
    pkg.id,
    pkg.snapshot,
    pkg.source.url,
    asset.scope,
    asset.overlays?.[asset.scope ? asset.scope + '/package.json' : 'package.json']?.id,
  ]);
}
export async function componentDeclarations(catalog, asset) {
  const pkg = catalog.packageFor(asset),
    basis = manifestBasis(catalog, asset);
  const key = asset.scope ? asset.scope + '/package.json' : 'package.json';
  let data,
    source = '',
    version = '',
    manifest;
  if (pkg.snapshot || pkg.mode === 'link') {
    const file = await catalog.referenceFile(asset, key).catch(() => null);
    if (file && (await stat(file.path)).size <= 256 * 1024) {
      data = await readFile(file.path, 'utf8');
      source = '库内 ' + key;
      version = pkg.version;
    }
  }
  if (!data) {
    const repo = githubUpstream(pkg),
      cached = catalog.store.get('componentManifest', asset.id);
    if (catalog.store.settings().offline) {
      if (cached?.basis === basis) return { ...cached, cached: true };
      insist(false, '离线时尚无缓存的组件声明', 409, 'offline');
    }
    insist(
      repo && !repo.releaseFile,
      '没有可读取 package.json 的仓库来源，可手动关联组件',
      409,
      'no_component_manifest'
    );
    const token = catalog.network();
    const pinned = [pkg.lockedVersion, pkg.linkedVersion, pkg.version].find((v) =>
      /^[a-f0-9]{40}$/i.test(v || '')
    );
    version = pinned || (await catalog.github.resolve(repo, token)).version;
    const base = repo.path ? (repo.pathKind === 'blob' ? posix.dirname(repo.path) : repo.path) : '';
    const path = posix.join(base, key);
    const origin =
      'https://api.github.com/repos/' +
      repo.owner +
      '/' +
      repo.repo +
      '/contents/' +
      path.split('/').map(encodeURIComponent).join('/');
    const options = { plain: true, maxBytes: 256 * 1024, notFound: true };
    const rawUrl =
      'https://raw.githubusercontent.com/' +
      repo.owner +
      '/' +
      repo.repo +
      '/' +
      encodeURIComponent(version) +
      '/' +
      path.split('/').map(encodeURIComponent).join('/');
    if (!token) data = await catalog.github.request(rawUrl, '', options);
    else {
      try {
        data = await catalog.github.request(origin + '?ref=' + encodeURIComponent(version), token, {
          ...options,
          apiAccept: 'application/vnd.github.raw+json',
        });
      } catch (error) {
        if (error.code !== 'github_rate_limit') throw error;
        data = await catalog.github.request(rawUrl, '', options);
      }
    }
    source = 'https://github.com/' + repo.owner + '/' + repo.repo + '/blob/' + version + '/' + path;
  }
  if (data) {
    try {
      manifest = JSON.parse(data.replace(/^\uFEFF/, ''));
    } catch {
      insist(false, '组件来源中的 package.json 无法解析', 422, 'invalid_manifest');
    }
  }
  const items = [];
  for (const [kind, map] of [
    ['required', manifest?.engines],
    ['optional', manifest?.optionalDependencies],
  ]) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const [name, range] of Object.entries(map)) {
      if (name.length <= 214 && typeof range === 'string' && range.length <= 160)
        items.push({ name, range, kind });
    }
  }
  insist(
    manifestBasis(catalog, catalog.asset(asset.id)) === basis,
    '来源刚刚发生变化，请重新查询',
    409,
    'changed_source'
  );
  const result = { id: asset.id, basis, source, version, items };
  catalog.store.put('componentManifest', asset.id, result);
  return result;
}
function upstream(pkg) {
  const url = pkg?.source?.url || pkg?.upstream?.url || pkg?.linkedSource?.url;
  const match = typeof url === 'string' && /^https:\/\/github\.com\/([^/]+)\/([^/?#]+)(?:[/?#]|$)/i.exec(url);
  return match ? (match[1] + '/' + match[2]).replace(/\.git$/i, '').toLowerCase() : '';
}

export function componentOverview(catalog, asset, context) {
  const repo = upstream(context.packages.get(asset.packageId));
  const edges = componentEdges(asset);
  const children = [...edges].map(([id, kind]) => {
    const child = context.byId.get(id);
    if (!child) return { id, kind, missing: true };
    const view = catalog.assetView(child, undefined, { role: 'owner' }, context);
    return {
      id,
      kind,
      name: child.name,
      type: child.type,
      archived: child.archived,
      enabled: child.enabled,
      available: view.available,
      sourceOnly: !!view.sourceRecord,
      canDownload: !!view.source.githubLinked,
      locationCount: view.locationCount || 0,
      children: componentEdges(child).size,
    };
  });
  const candidates = repo
    ? [...context.byId.values()]
        .filter(
          (x) =>
            x.id !== asset.id &&
            !x.archived &&
            !edges.has(x.id) &&
            upstream(context.packages.get(x.packageId)) === repo
        )
        .map(({ id, name, type }) => ({ id, name, type }))
    : [];
  const cached = catalog.store.get('componentManifest', asset.id);
  return { children, candidates, declarations: cached?.basis === manifestBasis(catalog, asset) ? cached : null };
}
