import { assetSubtype, subtypeTags } from '../shared/asset-subtypes.mjs';
import { visibleTo } from './catalog.mjs';
import { AppError, insist, label, safeId, textValue } from './errors.mjs';
import { assignNew } from './custom-shelves.mjs';
import { checkRevision, newId, now } from './store.mjs';

const family = 'profile';
const toolKinds = new Set(['skill', 'mcp', 'plugin', 'script', 'api', 'automation', 'command']);
const categories = {
  soulId: (asset) => subtypeTags(asset).includes('identity'),
  ruleIds: (asset) => subtypeTags(asset).some((tag) => ['rule', 'global'].includes(tag)),
  promptIds: (asset) => subtypeTags(asset).some((tag) => ['prompt', 'playbook'].includes(tag)),
  toolIds: (asset) => toolKinds.has(asset.type),
  memoryIds: (asset) => subtypeTags(asset).includes('memory'),
};
const lists = ['ruleIds', 'promptIds', 'toolIds', 'memoryIds', 'bookIds', 'harnessIds'];

function canSee(profile, actor) {
  return actor.role === 'owner' || (!profile.archived && profile.harnessIds.includes(actor.id));
}

function summary(profile) {
  const { id, name, description, revision } = profile;
  return { id, name, description, revision };
}

function searchText(value) {
  return value.normalize('NFKC').toLowerCase();
}

function offsetValue(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export class AgentProfiles {
  constructor(store, catalog, books) {
    this.books = books;
    this.store = store;
    this.catalog = catalog;
  }

  list(actor, archived = false) {
    return this.store.list(family)
      .filter((profile) => profile.archived === archived && canSee(profile, actor))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map((profile) => actor.role === 'owner' ? profile : summary(profile));
  }

  read(id, actor) {
    const profile = this.store.get(family, safeId(id, '角色 ID'));
    if (!profile || !canSee(profile, actor)) throw new AppError('找不到该角色配置', 404, 'profile_not_found');
    return profile;
  }

  get(id, actor) {
    const profile = this.read(id, actor);
    if (actor.role === 'owner') return profile;
    const entries = this.links(profile, actor);
    return {
      ...summary(profile), soulId: entries.soul?.id ?? null,
      ruleIds: entries.rules.map((asset) => asset.id),
      promptIds: entries.prompts.map((asset) => asset.id),
      toolIds: entries.tools.map((asset) => asset.id),
      memoryIds: entries.memory.map((asset) => asset.id), bookIds: this.bookRefs(profile,actor).map((b) => b.id),
    };
  }

  bookRefs(profile, actor) {
    return this.books?.list(actor).filter((book) => profile.bookIds?.includes(book.id)).map(({id,name,kind,canWrite}) => ({id,name,kind,canWrite})) || [];
  }

  checkLink(id, field) {
    if (field === 'bookIds') { const book=this.store.get('memoryBook',id); insist(book && !book.archived, '所选资料库不可用',422); return; }
    if (field === 'harnessIds') {
      insist(this.store.get('harness', id), '找不到所选 Harness', 422, 'profile_harness_invalid', { field, id });
      return;
    }
    const asset = this.store.get('asset', id);
    insist(asset && !asset.archived && categories[field](asset),
      '所选条目不可用或类型与角色配置不匹配', 422, 'profile_reference_invalid', { field, id });
  }

  save(input, actor, id = '') {
    insist(actor.role === 'owner', '只有库所有者可以修改角色配置', 403, 'owner_required');
    return this.store.tx(() => {
      const prior = id ? this.read(id, actor) : null;
      if (prior) checkRevision(prior, input.revision);
      const stamp = now();
      const profile = prior ? { ...prior } : {
        id: newId('profile'), name: '', description: '', soulId: null,
        ruleIds: [], promptIds: [], toolIds: [], memoryIds: [], harnessIds: [],
        archived: false, revision: 0, createdAt: stamp,
      };
      profile.bookIds ??= [];
      if (Object.hasOwn(input,'purposes')) { insist(Array.isArray(input.purposes),'用途分类无效'); profile.purposes=[...new Set(input.purposes.map((p) => label(p,'用途',36)))]; }
      if (!prior || Object.hasOwn(input, 'name')) profile.name = label(input.name, '角色名称');
      if (Object.hasOwn(input, 'description')) profile.description = textValue(input.description);
      if (Object.hasOwn(input, 'archived')) {
        insist(typeof input.archived === 'boolean', '归档状态无效');
        profile.archived = input.archived;
      }
      if (Object.hasOwn(input, 'soulId')) {
        const next = input.soulId === null || input.soulId === '' ? null : safeId(input.soulId, 'Soul ID');
        if (next && next !== profile.soulId) this.checkLink(next, 'soulId');
        profile.soulId = next;
      }
      for (const field of lists) {
        if (!Object.hasOwn(input, field)) continue;
        const supplied = input[field];
        insist(Array.isArray(supplied) && supplied.length <= 100, '引用清单须为数组，且不得超过 100 项');
        const ids = [...new Set(supplied.map((ref) => safeId(ref, '引用 ID')))];
        const existing = new Set(profile[field]);
        for (const ref of ids) {
          // Existing missing references remain editable without silently stripping the saved association.
          if (!existing.has(ref)) this.checkLink(ref, field);
        }
        profile[field] = ids;
      }
      profile.revision += 1;
      profile.updatedAt = stamp;
      this.store.put(family, profile.id, profile);
      if (!prior) assignNew(this.store,input.customShelfId,'profile',profile.id);
      this.store.log('library', {
        action: !prior || prior.archived === profile.archived ? 'save_profile' :
          profile.archived ? 'archive_profile' : 'restore_profile',
        actor: actor.name, subject: profile.name, profileId: profile.id, status: 'success',
      });
      return profile;
    });
  }

  links(profile, actor) {
    const context = this.catalog.usage.index();
    const resolve = (ids, field) => ids.map((id) => this.store.get('asset', id)).filter((asset) =>
      asset?.enabled && visibleTo(asset, actor) && this.catalog.usage.allowed(asset, actor, context) && categories[field](asset));
    return {
      soul: profile.soulId ? resolve([profile.soulId], 'soulId')[0] ?? null : null,
      rules: resolve(profile.ruleIds, 'ruleIds'),
      prompts: resolve(profile.promptIds, 'promptIds'),
      tools: resolve(profile.toolIds, 'toolIds'),
      memory: resolve(profile.memoryIds, 'memoryIds'),
    };
  }

  context(id, actor, search) {
    const profile = this.read(id, actor);
    insist(!profile.archived, '角色配置已归档，请先恢复', 409, 'profile_archived');
    const entries = this.links(profile, actor);
    const terms = searchText(textValue(search.get('q'), 160)).split(/\s+/).filter(Boolean);
    const matched = terms.length ? entries.memory.filter((asset) => {
      const text = searchText([asset.name, asset.description, ...asset.purposes].filter(Boolean).join(' '));
      return terms.every((term) => text.includes(term));
    }) : entries.memory;
    const offset = offsetValue(search.get('offset'));
    const limit = Math.min(64, offsetValue(search.get('limit')) || 20);
    const describe = (asset) => {
      const packageDoc = this.store.get('package', asset.packageId);
      const view = packageDoc ? this.catalog.assetView(asset, packageDoc, actor) : null;
      return {
        id: asset.id, name: asset.name, type: asset.type, subtype: assetSubtype(asset),
        description: asset.description, revision: asset.revision, available: Boolean(view?.available),
        ...(view?.execution && { execution: view.execution }),
      };
    };
    return {
      ...summary(profile),
      soul: entries.soul ? describe(entries.soul) : null,
      rules: entries.rules.map(describe),
      prompts: entries.prompts.map(describe),
      tools: entries.tools.map(describe), libraries: this.bookRefs(profile,actor),
      memory: {
        items: matched.slice(offset, offset + limit).map(describe), total: matched.length,
        nextOffset: offset + limit < matched.length ? offset + limit : null,
      },
    };
  }
}
