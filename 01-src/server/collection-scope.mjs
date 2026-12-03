import { acceptsMember, assetShelves } from '../shared/catalog.mjs';
import { taxonomyFor } from './custom-shelves.mjs';
import { insist } from './errors.mjs';

export function checkCollection(input, store, existing = false) {
  if (!input.collection) {
    insist(!input.shelf && input.type !== 'resource', '自定义文件需要选择所属大类与小类', 422, 'collection_type');
    return null;
  }
  const group = taxonomyFor(store).groups.find((g) => g.id === input.collection);
  insist(group, '工具大类无效', 422, 'collection_type');
  const choices = group.shelves.filter((s) => (!s.archived || existing) &&
    (!s.entity || s.id === 'tools-flow' && input.type === 'workflow'));
  const shelf = input.shelf ? choices.find((s) => s.id === input.shelf) : null;
  insist(!input.shelf || shelf, '此小类已停用、属于其他大类或需要专用编辑器', 422, 'collection_type');
  insist(input.type !== 'resource' || shelf?.baseId === 'generic', '请选择自定义文件小类', 422, 'collection_type');
  insist(!input.type || choices.some((s) => s.type === input.type) && (!shelf || shelf.type === input.type), '所选类型超出当前大类', 422, 'collection_type');
  return { group, shelf };
}

export function scopedDefinitions(definitions, input, applySubtype = true, store, { existing = false, allowEmpty = false } = {}) {
  const scope = checkCollection(input, store, existing);
  if (!scope) return definitions;
  const { group, shelf } = scope;
  const options = shelf ? [shelf.id] : group.shelves.map((s) => s.id);
  const rows = [];
  for (const item of definitions) {
    const definition = applySubtype && shelf?.subtype && item.type === shelf.type ? { ...item, subtype: shelf.subtype } : item;
    if (shelf?.custom) {
      if (definition.id) {
        if (definition.customShelfId === shelf.id) rows.push(definition);
      } else if (acceptsMember(shelf, definition)) rows.push({ ...definition, customShelfId: shelf.id });
    } else if (assetShelves(definition).some((key) => options.includes(key))) rows.push(definition);
  }
  insist(rows.length || allowEmpty, '此来源中没有当前大类和小类的条目', 422, 'collection_type');
  return rows;
}
