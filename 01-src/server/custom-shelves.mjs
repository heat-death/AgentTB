import { COLLECTIONS, acceptsMember, catalogTaxonomy, shelfById } from '../shared/catalog.mjs';
import { insist, label, record, safeId } from './errors.mjs';
import { checkRevision, newId, now } from './store.mjs';

const kinds = { asset: 'asset', profile: 'profile', book: 'memoryBook', entry: 'memoryEntry', flow: 'flow', harness: 'harness' };
const normalized = (value) => value.normalize('NFKC').toLowerCase();
export const taxonomyFor = (store) => catalogTaxonomy(store?.list('customShelf') || []);
export const memberKey = (kind, id) => kind + '-' + id;

export function definitionFields(input) {
  const group = COLLECTIONS.find((g) => g.id === input.collection);
  insist(group, '请选择已有的大类', 422, 'collection_type');
  const baseId = input.baseId ?? (group.id === 'config' ? 'prompt' : 'generic');
  insist(baseId === 'generic' || group.shelves.some((s) => s.id === baseId), '编辑方式须属于当前大类', 422, 'shelf_base');
  const name = label(input.label, '小类名称', 64).normalize('NFKC').trim();
  insist(name && name.length <= 64 && !/[\u0000-\u001f\u007f]/u.test(name), '小类名称无效');
  insist(!group.shelves.some((s) => normalized(s.label) === normalized(name)), '此大类已有同名的标准小类', 409, 'shelf_duplicate');
  return { collection: group.id, baseId, label: name };
}

export function saveShelf(store, input, actor, id) {
  insist(actor.role === 'owner', '只有库所有者可以管理小类', 403, 'owner_required');
  return store.tx(() => {
    const old = id ? store.require('customShelf', safeId(id), '找不到自定义小类') : null;
    if (old) {
      checkRevision(old, input.revision);
      insist((!('collection' in input) || input.collection === old.collection) && (!('baseId' in input) || input.baseId === old.baseId),
        '已有小类保留其所属大类与编辑方式', 422, 'shelf_base');
    }
    const fields = definitionFields({ ...old, ...input });
    insist(!store.list('customShelf').some((s) => s.id !== old?.id && s.collection === fields.collection && normalized(s.label) === normalized(fields.label)),
      '此大类已有同名小类，可在管理列表查看或恢复', 409, 'shelf_duplicate');
    const archived = input.archived ?? old?.archived ?? false;
    insist(typeof archived === 'boolean', '小类状态无效');
    const date = now();
    const row = {
      ...fields, id: old?.id || newId('shelf'), archived, revision: (old?.revision || 0) + 1,
      createdAt: old?.createdAt || date, updatedAt: date
    };
    store.put('customShelf', row.id, row);
    store.log('library', { action: archived ? 'suspend_shelf' : 'save_shelf', subject: row.label, actor: actor.name, status: 'success' });
    return row;
  });
}

function itemFor(kind, row) {
  if (kind === 'asset') return row;
  const fixed = {
    book: row.kind === 'knowledge' ? 'knowledge-book' : 'memory-book', flow: row.kind === 'workflow' ? 'agent-flow' : 'tools-flow',
    entry: 'memory', profile: 'profile', harness: 'harness'
  };
  return { ...row, entity: kind, shelf: fixed[kind] };
}

// Called inside the same SQLite transaction as creation or a classification edit.
export function assignShelf(store, shelfId, kind, id, options = {}) {
  insist(Object.hasOwn(kinds, kind), '条目类别无效', 422);
  const key = memberKey(kind, safeId(id));
  const object = store.require(kinds[kind], id, '找不到要归类的条目');
  const previous = store.get('shelfMember', key)?.shelfId || '';
  if (options.expected !== undefined) insist(options.expected === previous, '该条目的归类已变化，请刷新', 409, 'revision_conflict');
  if (!shelfId) {
    insist(!object.archived && object.type !== 'resource', '通用文件需要保留一个所属小类，可改归其他自定义小类', 422);
    return store.put('shelfMember', key, { kind, id, shelfId: '' });
  }
  const taxonomy = options.taxonomy || taxonomyFor(store);
  const target = Object.hasOwn(taxonomy.byId, shelfId) && taxonomy.byId[shelfId];
  insist(target?.custom && (!target.archived || options.restoring || previous === shelfId), '小类已停用或不存在', 422, 'shelf_inactive');
  insist(!object.archived && acceptsMember(target, itemFor(kind, object), taxonomy.byId[previous]), '条目与这个小类的大类或编辑方式不匹配', 422, 'collection_type');
  return store.put('shelfMember', key, { kind, id, shelfId });
}

export function reconcileMembership(store, kind, row) {
  const key = memberKey(kind, row.id);
  const previous = store.get('shelfMember', key)?.shelfId;
  if (!previous) return;
  const target = taxonomyFor(store).byId[previous];
  if (!acceptsMember(target, itemFor(kind, row), target)) store.put('shelfMember', key, { kind, id: row.id, shelfId: '' });
}

export function assignNew(store, shelfId, kind, id) {
  if (shelfId) assignShelf(store, shelfId, kind, id);
}

export function memberships(store) {
  return Object.fromEntries(store.list('shelfMember').filter((m) => m.shelfId).map((m) => [memberKey(m.kind, m.id), m.shelfId]));
}

export function prepareShelfImport(store, raw = []) {
  insist(Array.isArray(raw), '自定义小类清单无效');
  const current = store.list('customShelf');
  const before = JSON.stringify(current);
  const planned = [...current], pending = [], ids = new Map();
  for (const input of raw) {
    insist(record(input) && /^shelf_[a-z0-9_-]+$/i.test(safeId(input.id)) && !ids.has(input.id) && !shelfById[input.id], '自定义小类标识无效或重复');
    const fields = definitionFields(input);
    const sameBase = (s) => s.collection === fields.collection && s.baseId === fields.baseId;
    const sameId = planned.find((s) => s.id === input.id);
    let reuse = sameId && sameBase(sameId) ? sameId : null;
    let name = fields.label;
    for (let n = 1; !reuse; n++) {
      const clash = planned.find((s) => s.collection === fields.collection && normalized(s.label) === normalized(name));
      if (!clash) break;
      if (sameBase(clash)) { reuse = clash; break; }
      name = fields.label.slice(0, 49) + (n === 1 ? '（导入）' : '（导入 ' + n + '）');
    }
    if (!reuse) {
      const date = now();
      reuse = { ...fields, id: sameId ? newId('shelf') : input.id, label: name, archived: input.archived === true, revision: 1, createdAt: date, updatedAt: date };
      planned.push(reuse); pending.push(reuse);
    }
    ids.set(input.id, reuse.id);
  }
  return {
    ids, taxonomy: catalogTaxonomy(planned), commit() {
      if (ids.size) insist(before === JSON.stringify(store.list('customShelf')), '导入期间小类已变化，请重试', 409, 'revision_conflict');
      for (const row of pending) store.put('customShelf', row.id, row);
    }
  };
}
