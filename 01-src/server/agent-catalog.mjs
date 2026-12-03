import { catalogItems, catalogTaxonomy, itemShelves, purposeLabel, typeLabel } from '../shared/catalog.mjs';
import { compatibilityFor } from '../shared/compatibility.mjs';
import { memberships } from './custom-shelves.mjs';
import { insist, record } from './errors.mjs';
import { toolName, toolParameters } from './direct-tools.mjs';
import { localReceipts, inspectReceipt } from './installations.mjs';
import { open } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stop = new Set('将 需要 一份 一个 这个 这些 这段 如何 进行 帮我 请 把 做成 可以 然后 以及'.split(' '));
const concepts = [
  [/(?:分镜|storyboard|拆成.{0,5}镜头|镜头清单|镜头脚本)/iu, ['分镜', 'storyboard']],
  [/(?:三维建模|3d.model|建模|cad)/iu, ['建模', '模型', 'cad']],
  [/three[\s.-]*js/iu, ['three.js', 'threejs']],
  [/(?:表格|spreadsheet|excel)/iu, ['表格', 'spreadsheet', 'excel']],
  [/(?:演示文稿|幻灯片|pptx?|slides)/iu, ['幻灯片', '演示文稿', 'slides']],
  [/(?:格式化|format)/iu, ['格式化', 'format']],
];
export function searchWords(q) {
  const words = q.split(/\s+/).filter((w) => w && !stop.has(w));
  if (/\p{Script=Han}/u.test(q)) {
    for (const part of segmenter.segment(q))
      if (part.isWordLike && part.segment.length > 1 && !stop.has(part.segment)) words.push(part.segment);
  }
  return [
    ...new Set([...words, ...concepts.filter(([pattern]) => pattern.test(q)).flatMap(([, aliases]) => aliases)]),
  ];
}
const norm = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
const cache = new WeakMap();
function index(services, actor) {
  const { catalog, profiles, books, flows } = services,
    store = catalog.store;
  let state = cache.get(catalog);
  if (!state || state.stamp !== store.catalogStamp) {
    state = { stamp: store.catalogStamp, clients: new Map() };
    cache.set(catalog, state);
  }
  const key = actor.role + '/' + actor.id;
  if (state.clients.has(key)) return state.clients.get(key);
  const tax = catalogTaxonomy(store.list('customShelf'));
  const groupFor = new Map(tax.groups.flatMap((g) => g.shelves.map((s) => [s.id, g.id])));
  groupFor.set('other', 'tools');
  const items = catalogItems({
    assets: catalog.list({}, actor),
    profiles: profiles.list(actor),
    flows: flows.list(actor),
    books: books.list(actor),
    entries: [],
    harnesses: [],
    shelfMembers: memberships(store),
  })
    .filter((a) => a.enabled !== false)
    .map((a) => {
      const shelves = itemShelves(a);
      if (!shelves.length) shelves.push('other');
      const id = a.entity ? a.entity + ':' + a.id : a.id;
      return {
        id,
        rawId: a.id,
        entity: a.entity || 'asset',
        name: a.name,
        description: a.description || '',
        type: a.type || a.entity,
        shelves,
        purposes: a.purposes?.length ? a.purposes : ['uncategorized'],
        groups: [...new Set(shelves.map((s) => groupFor.get(s) || 'tools'))],
        tags: norm(
          [a.type, typeLabel(a.type), ...(a.purposes || []).map(purposeLabel), a.customShelfLabel, a.source?.url]
            .filter(Boolean)
            .join(' ')
        ),
      };
    });
  const result = { tax, groupFor, items, byId: new Map(items.map((a) => [a.id, a])) };
  state.clients.set(key, result);
  return result;
}
function rank(items, q) {
  if (!q) return items;
  const terms = searchWords(q);
  const intent = concepts.filter(([pattern]) => pattern.test(q)).flatMap(([, words]) => words);
  return items
    .map((a) => {
      const name = norm(a.name),
        about = norm(a.description);
      const score =
        (norm(a.id) === q || name === q ? 3000 : 0) +
        (name.includes(q) ? 100 : 0) +
        (intent.some((w) => name.includes(w)) ? 26 : 0) +
        terms.reduce(
          (n, t) => n + (name.includes(t) ? 14 : 0) + (about.includes(t) ? 5 : 0) + (a.tags.includes(t) ? 2 : 0),
          0
        );
      return { a, score };
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score || a.a.name.localeCompare(b.a.name, 'zh') || a.a.id.localeCompare(b.a.id))
    .map((x) => x.a);
}
function counts(items, keys, label) {
  const map = new Map();
  for (const a of items) for (const id of new Set(keys(a))) map.set(id, (map.get(id) || 0) + 1);
  return [...map]
    .map(([id, n]) => ({ id, name: label(id), n }))
    .sort((a, b) => b.n - a.n || a.id.localeCompare(b.id));
}
const brief = (a, length) => ({
  id: a.id,
  name: a.name,
  ...(a.description && { about: a.description.replace(/\s+/g, ' ').slice(0, length) }),
});
const entityActions = {
  flow: 'agenttb_get_flow',
  profile: 'agenttb_profile_context',
  book: 'agenttb_find_memories',
};
export async function browseCatalog(services, input, actor) {
  insist(record(input), '目录查询必须是对象');
  const { catalog, runtime } = services,
    { tax, groupFor, items, byId } = index(services, actor);
  if (input.ids !== undefined) {
    insist(
      Array.isArray(input.ids) &&
        input.ids.length >= 1 &&
        input.ids.length <= 5 &&
        input.ids.every((id) => typeof id === 'string'),
      '一次比较 1 至 5 项'
    );
    const rows = [];
    for (const id of new Set(input.ids)) {
      const a = byId.get(id);
      if (!a) continue;
      const row = { ...brief(a, 320), type: a.type, purposes: a.purposes };
      if (a.entity !== 'asset') Object.assign(row, { open: entityActions[a.entity], target: a.rawId });
      else {
        const raw = catalog.asset(id, actor),
          view = catalog.assetView(raw, undefined, actor),
          c = compatibilityFor(view);
        row.content = view.sourceRecord ? 'record' : view.available ? 'files' : 'reference';
        const locations = localReceipts(catalog.store, id).filter(
          (r) =>
            !input.project ||
            r.mode !== 'project' ||
            (typeof input.project === 'string' && isAbsolute(input.project) && !relative(r.target, input.project))
        );
        if (locations.length)
          row.installed = (await Promise.all(locations.map(inspectReceipt))).some((r) => r.valid);
        if (c.hosts.length) row.hosts = c.hosts;
        if (raw.runner && view.execution?.authorized) {
          const state = await runtime.readiness(id, actor, input.project);
          row.ready = state.ready;
          if (state.dependencies.some((d) => d.needsProject)) row.needsProject = true;
          if (state.ready) {
            if (input.project) {
              row.tool = 'agenttb_run_tool';
              row.target = id;
            } else row.tool = toolName(id);
          }
        }
        if (view.available && raw.file) row.file = raw.file;
        if (row.ready) row.inputs = Object.keys(toolParameters(raw, catalog.packageFor(raw)).properties);
        if (input.excerpts === true && view.available && raw.file) {
          const file = await catalog.referenceFile(raw, raw.file, actor);
          if (file.kind === 'text') {
            row.excerpt = await runtime.track(
              actor,
              { action: 'read_asset', assetId: id, subject: a.name, version: view.source.version },
              { entryPoint: 'catalog_excerpt' },
              async () => {
                const fd = await open(file.path, 'r');
                try {
                  const buffer = Buffer.alloc(1600);
                  const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
                  return buffer.subarray(0, bytesRead).toString('utf8').slice(0, 400);
                } finally {
                  await fd.close();
                }
              }
            );
          }
        }
        for (const [field, ids] of [
          ['requires', raw.dependencies],
          ['optional', raw.optionalComponents],
        ]) {
          const visible = (ids || []).filter((k) => byId.has(k));
          if (visible.length) row[field] = visible;
        }
      }
      rows.push(row);
    }
    return { level: 'compare', items: rows };
  }
  const { group = '', shelf = '', purpose = '' } = input;
  insist(!group || tax.groups.some((g) => g.id === group), '未知大类');
  insist(!shelf || groupFor.has(shelf), '未知小类');
  insist(!group || !shelf || groupFor.get(shelf) === group, '此小类不属于所选大类');
  const scope = items.filter(
    (a) =>
      (!group || a.groups.includes(group)) &&
      (!shelf || a.shelves.includes(shelf)) &&
      (!purpose || a.purposes.includes(purpose))
  );
  const q = norm(input.q).slice(0, 240);
  if (q || purpose || input.items === true) {
    const results = rank(scope, q),
      limit = Math.max(1, Math.min(32, Math.trunc(Number(input.limit) || 5))),
      offset = Math.max(0, Math.trunc(Number(input.offset) || 0));
    return {
      level: 'items',
      total: results.length,
      items: results.slice(offset, offset + limit).map((a) => brief(a, 72)),
      ...(offset + limit < results.length && { nextOffset: offset + limit }),
    };
  }
  if (shelf)
    return { level: 'purposes', total: scope.length, items: counts(scope, (a) => a.purposes, purposeLabel) };
  if (group)
    return {
      level: 'shelves',
      total: scope.length,
      items: counts(
        scope,
        (a) => a.shelves.filter((s) => groupFor.get(s) === group),
        (s) => tax.byId[s]?.label || '通用文件'
      ),
    };
  return {
    level: 'groups',
    total: scope.length,
    items: counts(
      scope,
      (a) => a.groups,
      (g) => tax.groups.find((t) => t.id === g)?.label || g
    ),
  };
}
