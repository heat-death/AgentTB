import { searchWords } from './agent-catalog.mjs';
import { purposeLabel, typeLabel } from '../shared/catalog.mjs';
import { compatibilityFor, COMPATIBILITY_LABELS } from '../shared/compatibility.mjs';
import { configurationSubtype, subtypeLabel } from '../shared/asset-subtypes.mjs';

function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().trim();
}

function number(value, fallback, max) {
  const parsed = value === null || value === undefined || value === '' ? NaN : Number(value);
  return Number.isSafeInteger(parsed) ? Math.min(max, Math.max(0, parsed)) : fallback;
}

export function compactDiscovery(catalog, search, actor) {
  const query = normalize(search.get('q')).slice(0, 240);
  const terms = query ? searchWords(query) : [];
  const type = search.get('type') || '';
  const purpose = search.get('purpose') || '';
  const host = normalize(search.get('host'));
  const offset = number(search.get('offset'), 0, 500000);
  const limit = Math.max(1, number(search.get('limit'), 16, 64));
  const ranked = [];
  for (const asset of catalog.list({ type, purpose, shelf:search.get('shelf'), usage: search.get('usage') }, actor)) {
    if (!asset.enabled) continue;
    const compatible = compatibilityFor(asset);
    if (host && !compatible.hosts.some((name) => normalize(name) === host)) continue;
    const name = normalize(asset.name);
    const upstream = asset.source?.url?.match(/^https:\/\/github\.com\/([^/]+\/[^/?#]+)/i)?.[1] || '';
    const subtype = configurationSubtype(asset);
    const overview = [asset.id, asset.name, asset.customShelfLabel, upstream, asset.description, typeLabel(asset.type), asset.type, subtype,
      subtypeLabel(subtype), ...asset.purposes, ...asset.purposes.map(purposeLabel), ...compatible.hosts,
      COMPATIBILITY_LABELS[compatible.kind], ...(asset.origins || []).map((origin) => origin.hostName)].join(' ');
    const full = normalize(overview);
    const matches = terms.filter((part) => full.includes(part));
    if (terms.length && !matches.length) continue;
    const priority = (query && normalize(asset.id) === query ? 1000 : 0) +
      (query && name === query ? 300 : 0) + (query && name.startsWith(query) ? 40 : 0) +
      (terms.length && matches.length === terms.length ? 30 : 0) + matches.length * 6 +
      terms.filter((part) => name.includes(part)).length * 8;
    ranked.push({ priority, item: { id: asset.id, name: asset.name, type: asset.type,
      purposes: asset.purposes,
      ...(asset.customShelfId && { shelf:asset.customShelfId, shelfName:asset.customShelfLabel }),
      ...(asset.usage?.mode === 'dependent' && { via: asset.usage.providers.filter((row) => row.ready).map((row) => row.id) }),
      ...(asset.execution && { execution: asset.execution.kind, ...(!asset.execution.authorized && { review: true }) }),
      ...(upstream ? { upstream } : {}),
      ...(compatible.hosts.length ? { hosts: compatible.hosts } : {}),
      ...(asset.description ? { about: asset.description.replace(/\s+/g, ' ').slice(0, 110) } : {}),
      ...(asset.available ? {} : { download: Boolean(asset.source?.githubLinked) }),
      ...(asset.source?.filesRemoved && { filesRemoved: true }),
    } });
  }
  ranked.sort((a, b) => b.priority - a.priority || a.item.name.localeCompare(b.item.name) || a.item.id.localeCompare(b.item.id));
  return {
    total: ranked.length,
    nextOffset: offset + limit < ranked.length ? offset + limit : null,
    items: ranked.slice(offset, offset + limit).map(({ item }) => item),
  };
}
