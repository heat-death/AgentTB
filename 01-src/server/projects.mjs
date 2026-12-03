import { checkCollection } from './collection-scope.mjs';
import { assignNew, taxonomyFor } from './custom-shelves.mjs';
import { acceptsMember, TYPES } from '../shared/catalog.mjs';
import { insist, label, record, safeId, textValue } from './errors.mjs';
import { parseGitHub } from './github.mjs';
import { checkRevision, newId, now } from './store.mjs';

export function projectUrl(value) {
  const raw = label(value, '项目网址', 3000);
  let url;
  try { url = new URL(raw); } catch {}
  insist(url && ['https:', 'http:'].includes(url.protocol) && url.hostname && !url.username && !url.password, '请输入完整的 HTTP 或 HTTPS 项目网址');
  return url.href;
}

export function projectKey(value) {
  const url = new URL(value);
  if (url.hostname === 'github.com' && /^\/[^/]+\/[^/]+\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase();
  } else if (['huggingface.co', 'gitlab.com'].includes(url.hostname)) url.pathname = url.pathname.replace(/\/$/, '');
  return url.href;
}

export function platformOf(value) {
  const host = new URL(value).hostname.toLowerCase().replace(/^www\./, '');
  return ({ 'github.com': 'GitHub', 'huggingface.co': 'Hugging Face', 'hf.co': 'Hugging Face', 'gitlab.com': 'GitLab' })[host] || host;
}

function words(items, title, max, length) {
  insist(Array.isArray(items) && items.length <= max, title + '数量过多或格式无效');
  return [...new Set(items.map((v) => label(v, title, length)))];
}

export function projectFields(raw) {
  insist(record(raw), '精选项目资料无效');
  const url = projectUrl(raw.url);
  const address = new URL(url);
  const links = words(raw.links || [], '补充链接', 32, 3000).map(projectUrl);
  const name = textValue(raw.name, 140) || address.pathname.split('/').filter(Boolean).at(-1) || address.hostname;
  return { name, url, platform: platformOf(url), links: [...new Set(links)].filter((u) => u !== url),
    kind: textValue(raw.kind, 60), description: textValue(raw.description), notes: textValue(raw.notes, 10000),
    tags: words(raw.tags || [], '用途标签', 32, 36) };
}

export class Projects {
  constructor(store, catalog) { this.store = store; this.catalog = catalog; }

  list() {
    return this.store.list('project').sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  save(input, actor, id) {
    return this.store.tx(() => {
      const old = id ? this.store.require('project', safeId(id), '找不到收藏项目') : null;
      if (old) checkRevision(old, input.revision);
      const fields = projectFields({ ...old, ...input });
      const archived = input.archived ?? old?.archived ?? false;
      insist(typeof archived === 'boolean', '收藏状态无效');
      if (!archived) {
        const addresses = new Set([fields.url, ...fields.links].map(projectKey));
        const other = this.store.list('project').find((p) => !p.archived && p.id !== id && [p.url, ...p.links].some((u) => addresses.has(projectKey(u))));
        insist(!other, '这个网址已经收藏在「' + (other?.name || '') + '」中', 409, 'project_duplicate');
      }
      const assetIds = input.assetIds === undefined ? old?.assetIds ?? [] : words(input.assetIds, '关联工具', 500, 96).map((v) => safeId(v));
      for (const assetId of assetIds) {
        if (!old?.assetIds.includes(assetId)) {
          const asset = this.store.get('asset', assetId);
          insist(asset && !asset.archived, '选中的关联工具已移除，请刷新');
        }
      }
      const time = now();
      const project = { ...fields, assetIds, id: old?.id || newId('project'), archived, revision: (old?.revision || 0) + 1,
        createdAt: old?.createdAt || time, updatedAt: time };
      this.store.put('project', project.id, project);
      this.store.log('library', { action: archived ? 'archive_project' : 'save_project', subject: project.name, actor: actor.name, status: 'success' });
      return project;
    });
  }

  register(id, input, actor) {
    return this.store.tx(() => {
      const project = this.store.require('project', safeId(id));
      checkRevision(project, input.revision);
      insist(!project.archived, '请先恢复收藏', 409);
      const url = projectUrl(input.url || project.url);
      insist([project.url, ...project.links].includes(url), '请选择此项目已保存的网址');
      const scope = checkCollection(input,this.store);
      const shelf = scope?.shelf?.custom ? scope.shelf : null;
      const type = input.type || shelf?.type;
      insist(Object.hasOwn(TYPES, type), '请选择工具类型');
      let source = { kind: 'web', url };
      if (new URL(url).origin === 'https://github.com') {
        source = parseGitHub(url);
        source.key = [source.owner.toLowerCase(), source.repo.toLowerCase(), source.ref, source.path, source.releaseTag, source.releaseFile].join('|');
      }
      const deliveries = this.store.list('package').filter((p) => (source.key && p.source.key === source.key) || p.source.url === source.url);
      let asset;
      if (deliveries.length) {
        const ids = new Set(deliveries.map((p) => p.id));
        const members = this.store.list('asset').filter((a) => ids.has(a.packageId));
        const taxonomy = taxonomyFor(this.store);
        const matches = members.filter((a) => {
          const assigned = this.store.get('shelfMember','asset-'+a.id)?.shelfId;
          return !a.archived && (shelf ? (!assigned || assigned === shelf.id) && acceptsMember(shelf,a,taxonomy.byId[assigned]) : a.type === type);
        });
        insist(matches.length === 1, '这个来源已在库中，请在「关联已有工具」选定成员，或先恢复已回收的工具', 409, 'choose_existing_asset');
        asset = matches[0];
      } else {
        const pkg = this.catalog.createPackage(project.name, source, 'reference', { type, collection:scope?.group.id, shelf:shelf?.id, description: project.description });
        this.store.put('package', pkg.id, pkg);
        asset = this.catalog.newAsset(pkg, { name: project.name, type, subtype:shelf?.subtype, description: project.description, purposes: project.tags, discoveryKey: 'reference' });
        this.store.put('asset', asset.id, asset);
      }
      if (shelf) assignNew(this.store,shelf.id,'asset',asset.id);
      if (!project.assetIds.includes(asset.id)) {
        project.assetIds.push(asset.id);
        project.revision++;
        project.updatedAt = now();
        this.store.put('project', id, project);
      }
      this.store.log('library', { action: 'link_project_asset', subject: project.name, assetId: asset.id, actor: actor.name, status: 'success' });
      return { project, assetId: asset.id };
    });
  }
}
