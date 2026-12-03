import { lstatSync, mkdirSync, realpathSync, renameSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { AppError, insist, safeId } from './errors.mjs';
import { inside } from './files.mjs';
import { checkRevision, newId, now } from './store.mjs';

const journal = 'assetRemovalJournal';
const receipt = 'assetRemovalReceipt';
const selection = new Set(['files', 'association', 'both']);
const items = (values) => values.map(({ id, name }) => ({ id, name }));
const getEntry = (path) => lstatSync(path, { throwIfNoEntry: false });

function directory(path, create = false) {
  let entry = getEntry(path);
  if (!entry && create) {
    directory(dirname(path));
    mkdirSync(path);
    entry = getEntry(path);
  }
  insist(entry?.isDirectory() && !entry.isSymbolicLink() && !relative(realpathSync(path), path),
    '回收操作仅支持受管的真实文件夹', 409, 'removal_unsafe_path');
  return path;
}

function childMove(root, from, to, type, owner = '') {
  insist(from !== root && to !== root && inside(root, from) && inside(root, to),
    '回收路径超出受管目录', 409, 'removal_unsafe_path');
  return { root, from, to, type, ...(owner && { owner }) };
}

function checkedEntry(path, type) {
  const item = getEntry(path);
  if (!item) return null;
  insist(!item.isSymbolicLink() && (type === 'directory' ? item.isDirectory() : item.isFile()),
    '受管内容已被修改为其他类型', 409, 'removal_unsafe_path');
  return item;
}

function prepareMove(move, reverse) {
  const { root, type } = move;
  const from = reverse ? move.to : move.from;
  const to = reverse ? move.from : move.to;
  childMove(root, from, to, type);
  for (const current of [root, dirname(from), dirname(to)]) directory(current);
  const source = checkedEntry(from, type);
  const target = checkedEntry(to, type);
  if (reverse && !source && target) return null;
  insist(source && !target, '回收位置发生变化，请检查原文件与回收文件', 409, 'removal_file_conflict');
  return [from, to];
}

function moveFile(move, reverse = false) {
  const location = prepareMove(move, reverse);
  if (location) renameSync(...location);
}

function compactAssociation(asset, changes) {
  return { ...asset, ...changes, updatedAt: now(), revision: asset.revision + 1 };
}

export class AssetRemovals {
  constructor(store, catalog, harnesses, shares, runtime) {
    this.store = store;
    this.catalog = catalog;
    this.harnesses = harnesses;
    this.shares = shares;
    this.runtime = runtime;
  }

  recoverInterrupted() {
    for (const record of this.store.list(journal)) {
      if (record.state !== 'pending') continue;
      const library = realpathSync(this.store.root);
      for (const move of record.moves) {
        const authorizedRoot = move.owner ? this.store.get('binding', move.owner)?.base : library;
        insist(authorizedRoot === move.root, '待恢复的回收操作不再属于已授权目录', 409, 'removal_unsafe_path');
      }
      for (const move of record.moves.toReversed()) moveFile(move, true);
      this.store.put(journal, record.id, { id: record.id, state: 'reverted' });
    }
  }

  async plan(id, actor) {
    const asset = this.catalog.asset(id, actor);
    const pkg = this.catalog.packageFor(asset);
    const others = this.store.list('asset').filter((item) => item.id !== id);
    const sharedWith = items(others.filter((item) => item.packageId === pkg.id));
    const context = this.catalog.usage.index();
    const dependents = items(others.filter((item) => !item.archived && (
      this.catalog.usage.effective(item, context).providers.includes(id) || item.dependencies?.includes(id) || item.optionalComponents?.includes(id) || item.runner?.connectionId === id || item.runner?.engine === 'asset:' + id
    )));
    const workflows = items(this.store.list('flow').filter((flow) => !flow.archived && flow.nodes.some((node) => node.config?.assetId === id)));
    const profiles = items(this.store.list('profile').filter((profile) => !profile.archived && (profile.soulId === id ||
      [profile.ruleIds, profile.promptIds, profile.toolIds, profile.memoryIds].some((ids) => ids?.includes(id)))));
    const managedTargets = this.store.list('binding').filter((row) => row.assetId === id && row.active)
      .map((row) => this.store.get('harness', row.targetId)?.name ?? row.targetId);
    const shares = await this.shares.statuses(id);
    const codexStatus = shares.find(row => row.id === 'codex')?.status ?? 'none';
    let reason = '';
    if (pkg.mode === 'link') reason = '此条目仅引用外部原件。可移除 AgentTB 关联。';
    else if (sharedWith.length) reason = '同一份库内文件仍与交付包中的其他条目共享。';
    else if (asset.localRemoval) reason = '已有可恢复的回收文件，请先恢复。';
    else if (!pkg.snapshot && !pkg.versions.length && !Object.keys(asset.overlays).length) reason = '目前没有可移除的库内文件。';
    return {
      revision: asset.revision, files: { allowed: !reason, reason },
      association: { allowed: !asset.archived, reason: asset.archived ? '关联已在回收区。' : '' },
      workflows, dependents, profiles, sharedWith, managedTargets, codexStatus, shares,
      projects: items(this.store.list('project').filter((p) => !p.archived && p.assetIds.includes(id))),
    };
  }

  moveAndCommit(moves, callback) {
    for (const move of moves) prepareMove(move, false);
    const id = newId('removal');
    this.store.put(journal, id, { id, state: 'pending', moves });
    const changed = [];
    try {
      for (const move of moves) {
        moveFile(move);
        changed.push(move);
      }
      const result = this.store.tx(() => {
        const value = callback();
        this.store.put(journal, id, { id, state: 'completed' });
        return value;
      });
      return result;
    } catch (error) {
      try {
        for (const move of changed.toReversed()) moveFile(move, true);
        this.store.put(journal, id, { id, state: 'reverted' });
      } catch {
        throw new AppError('文件回收未能完成恢复，已保留回收记录。请重新打开 AgentTB 以恢复。', 409, 'removal_recovery');
      }
      throw error;
    }
  }

  cacheReceipt(asset, pkg) {
    const root = realpathSync(this.store.root);
    const id = newId('recycled');
    const recycle = directory(join(root, 'recycle'), true);
    const base = directory(join(recycle, id), true);
    const objects = directory(join(base, 'objects'), true);
    const edits = directory(join(base, 'edits'), true);
    const snapshots = [...new Set([pkg.snapshot, ...pkg.versions.map((version) => version.id)].filter(Boolean))];
    const overlayIds = [...new Set(Object.values(asset.overlays).map((item) => item.id))];
    const referencedElsewhere = new Set(this.store.list('package').filter((item) => item.id !== pkg.id)
      .flatMap((item) => [item.snapshot, ...item.versions.map((version) => version.id)]));
    const editsUsedElsewhere = new Set(this.store.list('asset').filter((item) => item.id !== asset.id)
      .flatMap((item) => Object.values(item.overlays).map((overlay) => overlay.id)));
    insist(!snapshots.some((key) => referencedElsewhere.has(key)) && !overlayIds.some((key) => editsUsedElsewhere.has(key)),
      '库内文件仍被其他条目使用', 409, 'removal_shared');
    const moves = snapshots.map((key) => childMove(root, join(root, 'objects', safeId(key)), join(objects, safeId(key)), 'directory'));
    for (const key of overlayIds) {
      const filename = safeId(key) + '.txt';
      moves.push(childMove(root, join(root, 'edits', filename), join(edits, filename), 'file'));
    }
    return { id, assetId: asset.id, packageId: pkg.id, snapshots: snapshots.length, edits: overlayIds.length, moves,
      overlays: asset.overlays, snapshot: pkg.snapshot, version: pkg.version, versions: pkg.versions, linkedVersion: pkg.linkedVersion };
  }

  async remove(id, input, actor) {
    insist(selection.has(input.mode), '请选择要移除的内容', 400, 'removal_mode');
    const initial = this.catalog.asset(id, actor);
    return this.catalog.exclusive(initial.packageId, async () => {
      const removeFiles = input.mode !== 'association';
      const removeAssociation = input.mode !== 'files';
      const plan = await this.plan(id, actor);
      if (removeFiles) insist(plan.files.allowed, plan.files.reason, 409, 'file_removal_unavailable');
      if (removeAssociation) insist(plan.association.allowed, plan.association.reason, 409, 'association_removal_unavailable');
      checkRevision(this.catalog.asset(id, actor), input.revision);
      return this.harnesses.withAssetDetach(id, (targets, bindings) =>
        this.shares.withAssetSuspended(id, () => {
          const asset = this.catalog.asset(id, actor);
          checkRevision(asset, input.revision);
          const pkg = this.catalog.packageFor(asset);
          insist(!this.runtime.isUsingAsset(id), '该工具正在调用中，完成后可移除', 409, 'busy');
          const before = removeFiles ? this.cacheReceipt(asset, pkg) : null;
          const localRemoval = before ? { recoverable: true, snapshots: before.snapshots, edits: before.edits } : undefined;
          const updated = compactAssociation(asset, {
            ...(removeAssociation && { archived: true }),
            ...(before && { overlays: {}, localRemoval, trusted: asset.runner?.kind === 'builtin' && asset.trusted }),
          });
          return this.moveAndCommit([...(before?.moves ?? []), ...targets], () => {
            if (before) {
              this.store.put(receipt, id, before);
              this.store.put('package', pkg.id, { ...pkg, snapshot: '', versions: [], filesRemoved: true,
                linkedVersion: '', pendingVersion: '', updatedAt: now() });
            }
            for (const [key, binding] of bindings) this.store.put('binding', key, { ...binding, active: false });
            this.store.put('asset', id, updated);
            this.store.log('library', { action: 'remove_asset', assetId: id, subject: asset.name,
              actor: actor.name, mode: input.mode, filesMoved: before?.moves.length ?? 0, status: 'success' });
            return { ...this.catalog.assetView(updated), filesMoved: before?.moves.length ?? 0 };
          });
        }));
    });
  }

  async restore(id, input, actor) {
    const initial = this.catalog.asset(id, actor);
    const restored = await this.catalog.exclusive(initial.packageId, () => {
      const asset = this.catalog.asset(id, actor);
      checkRevision(asset, input.revision);
      const saved = this.store.get(receipt, id);
      insist(asset.localRemoval?.recoverable && saved?.packageId === asset.packageId && !saved.restoredAt,
        '该条目没有待恢复的库内文件', 409, 'removal_nothing_to_restore');
      insist(!this.runtime.isUsingAsset(id), '该工具正在调用中，完成后可恢复', 409, 'busy');
      insist(!Object.keys(asset.overlays).length, '新下载的文件已有本地修改，请先备份这些修改', 409, 'restore_edits_conflict');
      const pkg = this.catalog.packageFor(asset);
      const { localRemoval: _previous, ...restoredAsset } = compactAssociation(asset, { overlays: saved.overlays });
      const versions = [...new Map([...saved.versions, ...pkg.versions].map((item) => [item.id, item])).values()];
      return this.moveAndCommit(saved.moves.toReversed().map((move) => ({ ...move, from: move.to, to: move.from })), () => {
        this.store.put('package', pkg.id, { ...pkg, versions, snapshot: saved.snapshot, version: saved.version,
          linkedVersion: saved.linkedVersion, filesRemoved: false, updatedAt: now() });
        this.store.put('asset', id, restoredAsset);
        this.store.put(receipt, id, { id: saved.id, restoredAt: now() });
        this.store.log('library', { action: 'restore_asset_files', assetId: id, subject: asset.name, actor: actor.name, status: 'success' });
        return this.catalog.assetView(restoredAsset);
      });
    });
    await this.shares.refresh({ assetId: id });
    return restored;
  }
}
