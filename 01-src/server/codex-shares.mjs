import { link, lstat, mkdir, readlink, readdir, realpath, rename, symlink, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { compatibilityFor } from '../shared/compatibility.mjs';
import { visibleTo } from './catalog.mjs';
import { cleanError, insist, safeId } from './errors.mjs';
import { inside, lexicalChild } from './files.mjs';
import { parseConfig, smallText } from './native-sources.mjs';
import { newId, now } from './store.mjs';

const junction = process.platform === 'win32' ? 'junction' : 'dir';
const missing = error => error.code === 'ENOENT' ? null : Promise.reject(error);
const probe = path => lstat(path).catch(missing);
const samePath = (a, b) => {
  const clean = path => {
    const result = resolve(path.replace(/^\\\\\?\\/, ''));
    return process.platform === 'win32' ? result.toLowerCase() : result;
  };
  return clean(a) === clean(b);
};

function skillName(text) {
  const front = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text || '');
  try {
    const meta = front && parseConfig(front[1], 'yaml');
    if (typeof meta?.name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(meta.name) && meta.name.length <= 64 &&
        typeof meta.description === 'string' && meta.description.trim()) return meta.name;
  } catch {}
  return '';
}

async function directory(path, create = false) {
  const info = await probe(path);
  if (!info && create) {
    try { await mkdir(path); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    return directory(path);
  }
  insist(info?.isDirectory() && !info.isSymbolicLink() && samePath(await realpath(path), path),
    '共享目录或它的上级是已有链接或文件。请选择实际目录。', 409, 'share_path');
  return path;
}

async function pointsTo(path, target) {
  const info = await probe(path);
  return Boolean(info?.isSymbolicLink() && samePath(resolve(dirname(path), await readlink(path)), target));
}

export function isManagedSkillEntrance(store, host, row) {
  return pointsTo(row.destination, join(store.root,host + '-shared',safeId(row.id),'current')).catch(() => false);
}

export class NativeSkillShares {
  constructor(store, catalog, specs) {
    this.hosts = new Map(specs.map(spec => [spec.id, new SkillShare(store, catalog, spec)]));
  }

  async statuses(id) {
    const rows = await Promise.all([...this.hosts.values()].map(async host =>
      ({ id: host.spec.id, name: host.spec.name, status: (await host.status(id)).status })));
    return rows.filter(row => row.status !== 'none');
  }

  refresh(filter) {
    return Promise.all([...this.hosts.values()].map(host => host.refresh(filter)));
  }

  withAssetSuspended(id, work) {
    const suspend = [...this.hosts.values()].reduceRight((next, host) => () => host.withAssetSuspended(id, next), work);
    return suspend();
  }
}

class SkillShare {
  constructor(store, catalog, spec) {
    this.store = store;
    this.catalog = catalog;
    this.spec = spec;
    this.family = spec.id + 'Share';
    this.viewer = { role: 'agent', id: 'app_' + spec.id, name: spec.name };
    this.queue = Promise.resolve();
  }

  serial(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  base(id) {
    return join(this.store.root, this.spec.id + '-shared', safeId(id));
  }

  root(project, privateRoot = false) {
    if (project) return join(project, { codex: '.agents', claude: '.claude', deepseek: '.dsh' }[this.spec.id], 'skills');
    return privateRoot && this.spec.id === 'codex' ? join(this.spec.root, 'skills') : this.spec.skills;
  }

  async ensureRoot(project, create = false, privateRoot = false) {
    const root = this.root(project, privateRoot);
    await directory(dirname(dirname(root)));
    await directory(dirname(root), create);
    return directory(root, create);
  }

  async findCollision(project, name, own) {
    const roots = new Set([this.root(project), this.spec.skills]);
    if (this.spec.id === 'codex') {
      roots.add(join(this.spec.root, 'skills'));
      roots.add(join(this.spec.root, 'skills', '.system'));
    }
    if (project) {
      let parent = dirname(project);
      while (parent !== dirname(parent)) {
        roots.add(this.root(parent));
        parent = dirname(parent);
      }
    }
    for (const root of roots) {
      const entries = await readdir(root, { withFileTypes: true }).catch(error => ['ENOENT', 'ENOTDIR'].includes(error.code) ? [] : Promise.reject(error));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
        const path = join(root, entry.name);
        if (own && samePath(path, own)) continue;
        if (entry.name.toLowerCase() === name || skillName(await smallText(join(path, 'SKILL.md'))) === name) return path;
      }
    }
    return '';
  }

  async plan(asset) {
    insist(this.store.get('harness',this.viewer.id)?.enabled !== false, '此宿主接入已停用', 409, 'share_not_visible');
    insist(asset && asset.type === 'skill' && visibleTo(asset, this.viewer) && asset.file, '此 Skill 当前未对 ' + this.spec.name + ' 开放', 409, 'share_not_visible');
    insist(this.catalog.usage.effective(asset, this.catalog.usage.index()).mode !== 'dependent', '依附项请经 AgentTB 的提供方入口使用', 409, 'provider_required');
    const compatibility = compatibilityFor(asset);
    insist(compatibility.kind !== 'native' || !compatibility.hosts.length ||
      compatibility.hosts.some(host => [this.spec.id, this.spec.name.toLowerCase()].includes(host.toLowerCase())),
    '此 Skill 标注为其他宿主专用', 409, 'share_incompatible');
    const pkg = this.catalog.packageFor(asset);
    insist(pkg.snapshot && pkg.mode !== 'link', '请先将完整 Skill 保存到 AgentTB 库内', 409, 'share_needs_snapshot');
    const entry = await this.catalog.referenceFile(asset, asset.file);
    const name = skillName(await smallText(entry.path));
    insist(name, '共享需要带有标准 name 和 description 的 SKILL.md', 409, 'share_invalid_skill');
    return { name, version: pkg.version, fingerprint: JSON.stringify([pkg.snapshot, asset.file, asset.scope,
      Object.entries(asset.overlays).sort(([a],[b]) => a.localeCompare(b)).map(([path, value]) => [path,value.id])]) };
  }

  async status(id) {
    const row = this.store.get(this.family, safeId(id));
    if (!row?.enabled) return { status: 'none' };
    const owned = await pointsTo(row.destination, join(this.base(id), 'current')).catch(() => false);
    return { ...row, status: owned || !row.created ? row.status : 'conflict' };
  }

  async switchCurrent(base, target) {
    const current = join(base, 'current');
    if (await pointsTo(current, target)) return;
    const prior = await probe(current);
    if (prior) {
      insist(prior.isSymbolicLink(), '共享入口被外部文件占用', 409, 'share_conflict');
      const old = resolve(dirname(current), (await readlink(current)).replace(/^\\\\\?\\/, ''));
      insist(samePath(dirname(old), base) && /^(?:empty|view_[a-f0-9]+)$/.test(old.split(/[\\/]/).at(-1)),
        '共享入口已指向库外位置', 409, 'share_conflict');
    }
    const next = join(base, newId('switch'));
    const retired = join(base, newId('retired'));
    await symlink(target, next, junction);
    try {
      if (prior) await rename(current, retired);
      try {
        await rename(next, current);
      } catch (error) {
        if (prior && !await probe(current)) await rename(retired, current).catch(() => {});
        throw error;
      }
      if (prior) await unlink(retired).catch(() => {});
    } finally { if (await pointsTo(next, target).catch(() => false)) await unlink(next).catch(() => {}); }
  }

  async materialize(asset, base) {
    const stage = await directory(join(base, newId('view')), true);
    const entries = await this.catalog.files(asset, { includeCover: false });
    const keys = new Set();
    for (const item of entries) {
      const key = item.path === asset.file ? 'SKILL.md' : asset.scope ? item.path.slice(asset.scope.length + 1) : item.path;
      insist(key && !keys.has(key.toLowerCase()), '文件名冲突，无法建立共享目录', 409);
      keys.add(key.toLowerCase());
      const source = (await this.catalog.referenceFile(asset, item.path)).path;
      insist(inside(await realpath(this.store.root), source), '共享文件必须存放在工具库中', 409);
      const target = lexicalChild(stage, key);
      await mkdir(dirname(target), { recursive:true });
      await link(source, target);
    }
    insist(keys.has('skill.md'), '共享目录缺少 SKILL.md', 409);
    return stage;
  }

  publish(id, input, actor) {
    return this.serial(() => this.publishOne(id, input, actor));
  }

  async publishOne(id, input, actor, automatic = false) {
    const old = this.store.get(this.family, safeId(id));
    if (old?.enabled) {
      const row = old.automatic && !automatic ? { ...old, automatic: false } : old;
      if (row !== old) this.store.put(this.family, id, row);
      await this.refreshOne(row);
      return this.status(id);
    }
    const asset = this.catalog.asset(id, actor);
    const plan = await this.plan(asset);
    const project = typeof input.project === 'string' && input.project.trim() ? input.project.trim() : '';
    insist(!project || isAbsolute(project) && samePath(await realpath(project), project), '请使用真实项目目录的绝对路径', 400);
    const collision = await this.findCollision(project, plan.name);
    insist(!collision, this.spec.name + ' 已有同名 Skill，已保留原件', 409, 'share_conflict', { path: collision });
    const privateRoot = !project && this.spec.id === 'codex';
    insist(!project || this.spec.id !== 'codex' || asset.scopes === null, '有专属授权的 Codex Skill 请共享到个人目录', 409, 'share_not_visible');
    const root = await this.ensureRoot(project, true, privateRoot);
    const base = this.base(id);
    await directory(dirname(base), true);
    await directory(base, true);
    await directory(join(base,'empty'), true);
    const destination = lexicalChild(root, plan.name);
    const row = { id, name: plan.name, packageId: asset.packageId, destination, project, enabled: true,
      automatic, privateRoot, created: false, status: 'pending', version: '', fingerprint: '', error: '', updatedAt: now() };
    this.store.put(this.family,id,row);
    await this.refreshOne(row);
    return this.status(id);
  }

  detach(id) {
    return this.serial(async () => {
      const row = this.store.get(this.family,safeId(id));
      if (!row?.enabled) return { status:'none' };
      const base = this.base(id);
      if (await probe(row.destination)) {
        const root = await this.ensureRoot(row.project, false, row.privateRoot);
        insist(samePath(row.destination, lexicalChild(root,row.name)), '共享位置发生变化', 409);
        if (await pointsTo(row.destination,join(base,'current'))) await unlink(row.destination);
        else insist(!row.created, this.spec.name + ' 入口已被外部修改，请先检查入口位置', 409, 'share_conflict');
      }
      this.store.put(this.family,id,{ ...row, enabled:false, status:'none', updatedAt: now() });
      return { status:'none' };
    });
  }

  async withAssetSuspended(id, work) {
    return this.serial(async () => {
      const row = this.store.get(this.family, safeId(id));
      if (!row?.enabled) return work();
      const base = this.base(id);
      const target = await probe(row.destination);
      if (target || row.created) {
        const root = await this.ensureRoot(row.project, false, row.privateRoot);
        insist(samePath(row.destination, lexicalChild(root, row.name)) &&
          (!target || await pointsTo(row.destination, join(base, 'current'))),
        this.spec.name + ' 共享位置已有外部修改，请先检查该位置', 409, 'share_conflict');
      }
      if (target) {
        await directory(dirname(base));
        await directory(base);
        const empty = await directory(join(base, 'empty'), true);
        insist((await readdir(empty)).length === 0, '共享停用目录已有内容', 409, 'share_conflict');
        await this.switchCurrent(base, empty);
      }
      try {
        this.store.put(this.family, id, { ...row, status: 'paused', error: '', updatedAt: now() });
        return await work();
      } catch (error) {
        await this.refreshOne(row);
        throw error;
      }
    });
  }

  async refreshOne(row) {
    const base = this.base(row.id);
    try {
      const root = await this.ensureRoot(row.project, false, row.privateRoot);
      const current = join(base,'current');
      const owned = await pointsTo(row.destination,current);
      const canCreate = !row.created && !await probe(row.destination);
      insist(samePath(row.destination,lexicalChild(root,row.name)) && (owned || canCreate),
        this.spec.name + ' 入口已被外部修改，请先检查入口位置', 409, 'share_conflict');
      await directory(dirname(base));
      await directory(base);
      if (row.automatic && !this.automatic()) {
        if (row.status === 'paused' && await pointsTo(current, join(base, 'empty'))) return;
        insist(false, '此宿主已关闭自动共享', 409, 'share_auto_paused');
      }
      const asset = this.store.get('asset',row.id);
      if (this.spec.id === 'codex' && !row.privateRoot) insist(asset?.scopes === null, '此 Skill 设有专属授权，已暂停通用目录入口', 409, 'share_not_visible');
      const next = await this.plan(asset);
      insist(next.name === row.name, '上游更改了 Skill 的 name，请取消共享后重新关联', 409, 'share_renamed');
      if (row.status === 'shared' && row.fingerprint === next.fingerprint && await probe(join(base,'current','SKILL.md'))) return;
      const stage = await this.materialize(asset,base);
      await this.switchCurrent(base,stage);
      if (canCreate) {
        const collision = await this.findCollision(row.project,row.name);
        insist(!collision, this.spec.name + ' 已有同名 Skill，已保留原件', 409, 'share_conflict');
        await symlink(current,row.destination,junction);
      }
      this.store.put(this.family,row.id,{ ...row, created:true, status:'shared', version:next.version, fingerprint:next.fingerprint, error:'', updatedAt: now() });
    } catch (error) {
      let suspended = false;
      if (error.code !== 'share_conflict' && await directory(base).catch(() => null)) {
        const empty = await directory(join(base,'empty'),true).catch(() => null);
        if (empty) suspended = await this.switchCurrent(base,empty).then(() => true, () => false);
      }
      const detail = cleanError(error);
      this.store.put(this.family,row.id,{ ...row, status:error.code === 'share_conflict' ? 'conflict' : suspended ? 'paused' : 'error',
        error:detail.status === 500 ? '共享刷新失败，请检查库文件权限和文件系统' : detail.message, updatedAt: now() });
    }
  }

  automatic() {
    return this.store.get('nativeAutoShare', this.spec.id)?.enabled === true;
  }

  setAutomatic(enabled) {
    return this.serial(async () => {
      this.store.put('nativeAutoShare', this.spec.id, { enabled });
      return this.reconcile({});
    });
  }

  refresh(filter = {}) {
    return this.serial(() => this.reconcile(filter));
  }

  async reconcile({ assetId, packageId }) {
    const matches = row => (!assetId || row.id === assetId) && (!packageId || row.packageId === packageId);
    const automatic = this.automatic();
    const rows = new Map(this.store.list(this.family).filter(matches).map(row => [row.id, row]));
    let shared = 0;
    let skipped = 0;
    for (const row of rows.values()) {
      if (!row.enabled) continue;
      await this.refreshOne(row);
      if ((await this.status(row.id)).status === 'shared') shared++;
    }
    if (automatic) {
      const assets = assetId ? [this.store.get('asset', assetId)].filter(Boolean) : this.store.list('asset');
      for (const asset of assets) {
        if (!matches(asset) || rows.has(asset.id) || asset.type !== 'skill' ||
            !visibleTo(asset, this.viewer) || !asset.file || !this.catalog.packageFor(asset).snapshot) continue;
        try {
          const row = await this.publishOne(asset.id, {}, this.viewer, true);
          if (row.status === 'shared') shared++; else skipped++;
        } catch (error) {
          if (!['share_conflict','share_invalid_skill','share_not_visible','provider_required','share_needs_snapshot','share_incompatible'].includes(error.code)) throw error;
          skipped++;
        }
      }
    }
    return { enabled: automatic, shared, skipped };
  }
}
