import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, existsSync } from 'node:fs';
import { access, lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, parse, resolve, relative } from 'node:path';
import { promisify } from 'node:util';
import { AppError, insist, record, safeId } from './errors.mjs';
import { fileDigest, inside, lexicalChild, snapshotDigest, writeSnapshot } from './files.mjs';
import { githubUpstream } from './github.mjs';
import { reportProgress } from './progress.mjs';

const execute = promisify(execFile);
const machine = hostname().toLowerCase() + '/' + process.platform;
const modes = new Set(['managed', 'project', 'external', 'directory']);
const packagePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const miss = (e) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e));
const info = (path) => stat(path).catch(miss);
const locator = (path) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

export function placementPolicy(raw) {
  if (raw === null) return null;
  insist(record(raw) && modes.has(raw.mode), '请选择有效的安装方式');
  const name = String(raw.packageName || '').trim();
  insist(!name || (name.length <= 214 && packagePattern.test(name)), 'npm 包名无效');
  const drive = String(raw.drive || '')
    .trim()
    .toUpperCase()
    .replace(/:$/, '');
  insist(!drive || /^[A-Z]$/.test(drive), '盘符应为单个字母');
  return {
    mode: raw.mode,
    packageName: name,
    drive,
    asciiOnly: raw.asciiOnly === true,
    noSpaces: raw.noSpaces === true,
  };
}
export function validatePlacementPath(path, policy) {
  insist(
    typeof path === 'string' && path.length > 0 && path.length <= 1400 && isAbsolute(path),
    '请选择绝对路径',
    422,
    'install_path'
  );
  if (policy.drive)
    insist(
      new RegExp('^' + policy.drive + ':[/\\\\]', 'i').test(path),
      '此组件要求安装在 ' + policy.drive + ' 盘',
      422,
      'install_drive'
    );
  if (policy.asciiOnly) insist(/^[\x20-\x7e]+$/.test(path), '此组件要求路径只含 ASCII 字符', 422, 'install_ascii');
  if (policy.noSpaces) insist(!/\s/u.test(path), '此组件要求路径不含空格', 422, 'install_spaces');
}
export function receiptOnly(asset, pkg) {
  return (
    !!pkg.snapshot &&
    !asset.runner &&
    !pkg.versions?.find((v) => v.id === pkg.snapshot)?.upstreamUrl &&
    (pkg.source.kind === 'feishu' || pkg.source.kind === 'web') &&
    /\.(?:md|txt|url|json)$/i.test(asset.file || '')
  );
}
export function placementIndex(store) {
  const byAsset = new Map();
  for (const row of store.list('installation'))
    if (row.machine === machine && row.active) {
      if (!byAsset.has(row.assetId)) byAsset.set(row.assetId, []);
      byAsset.get(row.assetId).push(row);
    }
  return byAsset;
}
export function localReceipts(store, assetId) {
  return placementIndex(store).get(assetId) || [];
}
async function jsonFile(path) {
  const file = await info(path);
  if (!file) return null;
  insist(file.isFile() && file.size <= 4 * 1024 * 1024, '项目清单不是可读取的 JSON 文件', 422);
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    throw new AppError('项目清单 JSON 无法解析：' + basename(path), 422, 'invalid_manifest');
  }
}
async function destinationPath(selected) {
  const input = resolve(selected);
  let parent = input;
  while (!(await lstat(parent).catch(miss))) {
    const next = dirname(parent);
    insist(next !== parent, '目标盘符或卷不存在', 422, 'install_path');
    parent = next;
  }
  return resolve(await realpath(parent), relative(parent, input));
}
async function installedPackage(project, name) {
  const file = join(project, 'node_modules', ...name.split('/'), 'package.json');
  const pkg = await jsonFile(file);
  return pkg?.name === name && typeof pkg.version === 'string'
    ? { version: pkg.version, path: await realpath(dirname(file)) }
    : null;
}
function draftKey(asset, target) {
  return 'stage_' + hash([machine, asset.id, locator(target)].join('\0')).slice(0, 32);
}
export async function inspectReceipt(row) {
  if (row.mode === 'project') {
    const installed = await installedPackage(row.target, row.packageName);
    return {
      ...row,
      valid: !!installed && installed.version === row.version,
      actualVersion: installed?.version || '',
    };
  }
  const file = await info(row.path);
  const actual = file ? await realpath(row.path).catch(() => null) : null;
  let valid = !!actual && locator(actual) === locator(row.path) && (row.executable ? file.isFile() : true);
  if (valid && row.executable && row.fileHash) valid = (await fileDigest(row.path)) === row.fileHash;
  if (valid && row.mode === 'directory' && row.entryKey) {
    const main = lexicalChild(row.path, row.entryKey),
      resolved = await realpath(main).catch(miss);
    valid = !!resolved && inside(row.path, resolved) && (await fileDigest(resolved)) === row.entryHash;
  }
  return { ...row, valid };
}
async function nativeManager(project, manifest, readOnly = false) {
  const locks = [
    ['npm', 'npm-shrinkwrap.json'],
    ['npm', 'package-lock.json'],
    ['pnpm', 'pnpm-lock.yaml'],
    ['yarn', 'yarn.lock'],
    ['bun', 'bun.lock'],
    ['bun', 'bun.lockb'],
  ];
  const found = locks.filter(([, file]) => existsSync(join(project, file)));
  const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : '';
  const names = new Set([...found.map(([n]) => n), ...(declared ? [declared] : [])]);
  if (readOnly) return { name: declared || [...names][0] || 'npm', locks: found.map(([, f]) => f) };
  insist(names.size <= 1, '包管理器声明和锁文件冲突，请在项目中确认', 409, 'manager_conflict');
  let parent = dirname(project);
  while (parent !== dirname(parent)) {
    const outer = await jsonFile(join(parent, 'package.json'));
    if (outer?.workspaces || existsSync(join(parent, 'pnpm-workspace.yaml'))) {
      throw new AppError(
        '所选目录属于上级工作区。请在项目原包管理器安装后，在这里核验关联。',
        409,
        'workspace_manager'
      );
    }
    parent = dirname(parent);
  }
  return { name: [...names][0] || 'npm', locks: found.map(([, f]) => f) };
}
async function managerCommand(name) {
  const bins = {
    npm: ['npm/bin/npm-cli.js'],
    pnpm: ['pnpm/bin/pnpm.cjs', 'corepack/dist/pnpm.js'],
    yarn: ['yarn/bin/yarn.js', 'corepack/dist/yarn.js'],
  };
  for (const directory of [dirname(process.execPath), ...(process.env.PATH || '').split(delimiter)]) {
    const base = directory.replace(/^"|"$/g, '');
    if (!isAbsolute(base)) continue;
    for (const rel of bins[name] || []) {
      for (const root of [join(base, 'node_modules'), join(dirname(base), 'lib', 'node_modules')]) {
        const path = join(root, rel);
        if ((await info(path))?.isFile()) return [process.execPath, path];
      }
    }
    const native = join(base, process.platform === 'win32' ? name + '.exe' : name);
    if ((await info(native))?.isFile()) return [native];
  }
  throw new AppError('本机未找到 ' + name + '。可以关联项目中已有的安装。', 409, 'package_manager_missing');
}
async function runManager(command, args, project, offline) {
  try {
    const r = await execute(command[0], [...command.slice(1), ...args], {
      cwd: project,
      windowsHide: true,
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        CI: 'true',
        YARN_ENABLE_SCRIPTS: 'false',
        npm_config_ignore_scripts: 'true',
        ...(offline && { COREPACK_ENABLE_NETWORK: '0', YARN_ENABLE_NETWORK: 'false' }),
      },
    });
    return r.stdout;
  } catch (e) {
    const reason = String(e.stderr || e.message)
      .replace(/https?:\/\/\S+/g, '[软件源]')
      .replace(/(?:Bearer\s+|(?:token|password)=)\S+/gi, '[凭据]')
      .slice(-420);
    throw new AppError(
      (offline ? '离线安装未完成。' : '包管理器未完成安装。') + reason,
      409,
      'package_install_failed'
    );
  }
}
export class Installations {
  constructor(store, catalog, software) {
    this.store = store;
    this.catalog = catalog;
    this.software = software;
  }
  async describe(asset) {
    const pkg = this.catalog.packageFor(asset);
    const source = receiptOnly(asset, pkg)
      ? 'record'
      : pkg.mode === 'link'
        ? 'linked'
        : pkg.snapshot
          ? 'files'
          : 'reference';
    let name = '',
      version = '';
    if (asset.type === 'library') {
      const file = asset.scope ? asset.scope + '/package.json' : 'package.json';
      const item = await this.catalog.referenceFile(asset, file).catch(() => null);
      const manifest = item ? await jsonFile(item.path).catch(() => null) : null;
      if (manifest && !manifest.private && packagePattern.test(manifest.name || '')) {
        name = manifest.name;
        version = manifest.version || '';
      }
      if (!name && /^https:\/\/github\.com\/mrdoob\/three\.js(?:[\/#?]|$)/i.test(pkg.source.url || ''))
        name = 'three';
    }
    const defaults = {
      mode: name ? 'project' : asset.type === 'engine' && !asset.runner ? 'external' : 'managed',
      packageName: name,
      drive: '',
      asciiOnly: false,
      noSpaces: false,
    };
    const policy = { ...defaults, ...asset.installPolicy };
    const locations = await Promise.all(localReceipts(this.store, asset.id).map(inspectReceipt));
    return {
      source,
      policy,
      sourceVersion: version,
      locations: locations.map(({ machine, fileHash, entryHash, ...row }) => row),
    };
  }
  async plan(asset, input) {
    const state = await this.describe(asset);
    const policy = state.policy,
      mode = input.mode || policy.mode;
    insist(modes.has(mode), '未知安装方式');
    const pkg = this.catalog.packageFor(asset);
    let plan = { mode, target: '', action: '', version: '', packageName: '', manager: '', source: state.source };
    let evidence = [];
    if (mode === 'managed') {
      plan.target = this.store.root;
      validatePlacementPath(plan.target, policy);
      insist(
        state.source !== 'record',
        '库内是资料卡。请关联实际安装，或先关联可下载的上游。',
        409,
        'metadata_only'
      );
      plan.action = state.source === 'reference' ? 'download' : 'use';
      if (plan.action === 'download')
        insist(this.catalog.packageView(pkg).githubLinked, '请先登记可下载的上游来源', 409);
    } else {
      const selected = String(input.target || '').trim();
      validatePlacementPath(selected, policy);
      const target = mode === 'project' ? await realpath(selected) : await destinationPath(selected);
      validatePlacementPath(target, policy);
      insist(!inside(this.store.root, target), '请选择工具库之外的实际安装位置', 409, 'install_path');
      plan.target = target;
      if (mode === 'project') {
        const name = String(input.packageName || policy.packageName || '').trim(),
          version = String(input.version || '').trim();
        insist(
          packagePattern.test(name) && name.length <= 214 && (!version || versionPattern.test(version)),
          '请输入有效包名和可选的精确版本'
        );
        const manifest = await jsonFile(join(target, 'package.json'));
        insist(manifest, '所选项目缺少 package.json', 422, 'project_manifest');
        const current = await installedPackage(target, name);
        const declared =
          Object.hasOwn(manifest.dependencies || {}, name) ||
          Object.hasOwn(manifest.devDependencies || {}, name) ||
          Object.hasOwn(manifest.optionalDependencies || {}, name);
        const reuse = current && declared && (!version || version === current.version);
        const manager = await nativeManager(target, manifest, !!reuse);
        plan = {
          ...plan,
          manager: manager.name,
          packageName: name,
          version: version || '',
          actualVersion: current?.version || '',
          action: reuse ? 'associate' : 'install',
        };
        evidence = [
          await fileDigest(join(target, 'package.json')),
          ...(await Promise.all(manager.locks.map((f) => fileDigest(join(target, f))))),
        ];
        if (!reuse) {
          insist(
            ['npm', 'pnpm', 'yarn'].includes(manager.name),
            '此包管理器暂支持关联已有安装',
            409,
            'manager_unsupported'
          );
          insist(
            !current || !version || version === current.version,
            '项目已使用另一个版本，请在该项目中决定升级后核验',
            409,
            'installed_version'
          );
        }
      } else if (mode === 'external') {
        const fs = await info(target);
        if (!fs) {
          const url = this.catalog.packageView(pkg).url || '';
          plan.action = 'vendor';
          plan.sourceUrl = /^https:\/\//i.test(url) ? url : '';
          plan.ticket = hash(JSON.stringify([asset.id, asset.revision, policy, plan]));
          return plan;
        }
        insist(fs.isFile() || fs.isDirectory(), '请选择已有文件或文件夹');
        plan.executable =
          asset.type === 'engine' &&
          fs.isFile() &&
          (process.platform === 'win32'
            ? /\.(?:exe|com)$/i.test(target)
            : await access(target, constants.X_OK).then(
                () => true,
                () => false
              ));
        plan.action = 'associate';
        evidence = [fs.isDirectory() ? 'dir' : 'file', fs.size, fs.mtimeMs];
      } else {
        insist(target !== parse(target).root, '请选择单独的目标文件夹', 409, 'install_path');
        const remote = state.source === 'reference' || state.source === 'record';
        if (remote) {
          const upstream = githubUpstream(pkg);
          insist(upstream, '此条目没有可下载的载荷，可关联厂商安装的位置', 409, 'no_payload');
          const prior = state.locations.find(
            (r) => r.mode === 'directory' && locator(r.target) === locator(target) && r.valid
          );
          const pinned =
            [pkg.lockedVersion, pkg.linkedVersion, pkg.version, upstream.ref].find((v) =>
              /^[a-f0-9]{40}$/i.test(v || '')
            ) || upstream.releaseTag;
          plan.version =
            pinned ||
            (this.store.settings().offline && prior?.version) ||
            (await this.catalog.github.resolve(upstream, this.catalog.network())).version;
          plan.sourceUrl = upstream.url;
          plan.remote = true;
        } else {
          insist(
            !inside(await realpath(this.catalog.libraryRoot(pkg)), target),
            '安装目录不能位于源文件目录内',
            409,
            'install_path'
          );
        }
        const dest = await lstat(target, { bigint: true }).catch(miss);
        const draft = this.store.get('installDraft', draftKey(asset, target));
        const same = state.locations.find(
          (r) =>
            r.mode === 'directory' &&
            locator(r.target) === locator(target) &&
            r.valid &&
            r.snapshot === pkg.snapshot &&
            r.assetRevision === asset.revision &&
            (!plan.remote || r.version === plan.version)
        );
        const resume =
          dest?.isDirectory() &&
          !dest.isSymbolicLink() &&
          draft?.active &&
          draft.snapshot === pkg.snapshot &&
          draft.revision === asset.revision &&
          (!plan.remote || draft.version === plan.version) &&
          draft.dev === String(dest.dev) &&
          draft.ino === String(dest.ino);
        insist(!dest || same || resume, '目标目录已有其他内容或版本，请选择新的目录', 409, 'destination_exists');
        plan.action = same ? 'use' : resume ? 'resume' : plan.remote ? 'downloadDirectory' : 'copy';
        if (plan.remote && !same) this.catalog.network();
      }
    }
    plan.ticket = hash(JSON.stringify([asset.id, asset.revision, pkg.snapshot, policy, plan, evidence]));
    return plan;
  }
  async apply(id, input, actor) {
    const target = input.target ? locator(input.target) : id;
    return this.catalog.exclusive('install_' + hash(target), async () => {
      const asset = this.catalog.asset(id, actor);
      insist(!asset.archived, '工具已在回收区', 409);
      const plan = await this.plan(asset, input);
      const snapshot = this.catalog.packageFor(asset).snapshot;
      insist(plan.ticket === input.ticket, '位置、工具或项目已变化，请重新预览', 409, 'install_plan_changed');
      if (plan.mode === 'managed') {
        if (plan.action === 'download') await this.software.download(id, actor);
        return this.describe(this.catalog.asset(id, actor));
      }
      insist(
        plan.action !== 'vendor',
        '尚未检测到安装，请先在所选位置完成厂商安装，再核验关联',
        409,
        'external_not_installed'
      );
      if (plan.mode === 'directory' && plan.action === 'use') return this.describe(asset);
      let path = plan.target,
        version = '',
        fileHash = '',
        entryKey = '',
        entryHash = '';
      if (plan.mode === 'project') {
        if (plan.action === 'install') {
          const manager = plan.manager,
            command = await managerCommand(manager),
            offline = this.store.settings().offline;
          const spec = plan.packageName + (plan.version ? '@' + plan.version : '');
          reportProgress({ stage: '核对项目依赖', subject: plan.packageName });
          if (manager === 'npm') {
            const args = [
              'install',
              spec,
              '--save-exact',
              '--ignore-scripts',
              '--no-audit',
              '--no-fund',
              '--workspaces=false',
              ...(offline ? ['--offline'] : []),
            ];
            const output = await runManager(command, [...args, '--dry-run', '--json'], path, offline);
            const json = output.match(/(?:^|\n)(\{[\s\S]*\})\s*$/);
            let preview;
            try {
              preview = json && JSON.parse(json[1]);
            } catch {}
            insist(
              preview && Number.isInteger(preview.removed) && Number.isInteger(preview.changed),
              '无法核对 npm 的变更清单，项目未执行安装',
              409,
              'manager_preview'
            );
            insist(
              preview.removed === 0 && preview.changed === 0,
              '包管理器预计会移除或替换现有包，请在项目中核对后关联',
              409,
              'project_changes'
            );
            reportProgress({ stage: '安装到项目', subject: spec });
            await runManager(command, args, path, offline);
          } else {
            const modules = await info(join(path, 'node_modules'));
            insist(!modules, '已有依赖树请使用该项目的包管理器安装后核验，以保留既有依赖', 409, 'project_changes');
            if (manager === 'pnpm')
              await runManager(
                command,
                [
                  'add',
                  '--save-exact',
                  '--ignore-scripts',
                  '--ignore-pnpmfile',
                  ...(offline ? ['--offline'] : []),
                  spec,
                ],
                path,
                offline
              );
            else {
              const major = parseInt(await runManager(command, ['--version'], path, offline), 10);
              insist(
                major === 1 ||
                  /nodeLinker:\s*node-modules/.test(
                    await readFile(join(path, '.yarnrc.yml'), 'utf8').catch(() => '')
                  ),
                '当前 Yarn 项目使用 PnP，请选择外部位置关联其产物',
                409,
                'project_linker'
              );
              await runManager(
                command,
                [
                  'add',
                  spec,
                  '--exact',
                  ...(major === 1
                    ? ['--ignore-scripts', ...(offline ? ['--offline'] : [])]
                    : ['--mode=skip-build']),
                ],
                path,
                offline
              );
            }
          }
        }
        const installed = await installedPackage(plan.target, plan.packageName);
        insist(
          installed && (!plan.version || installed.version === plan.version),
          '项目中尚未验证到指定包版本',
          409,
          'install_unverified'
        );
        path = installed.path;
        version = installed.version;
      } else if (plan.mode === 'directory') {
        const pkg = this.catalog.packageFor(asset);
        const publish = async (entries) => {
          insist(entries.length, '没有可部署的文件', 409, 'no_payload');
          if (plan.action !== 'resume') {
            await mkdir(dirname(path), { recursive: true });
            insist(
              locator(await realpath(dirname(path))) === locator(dirname(path)),
              '上级目录位置已变化，请重新预览',
              409,
              'install_path'
            );
            await mkdir(path);
            const dest = await stat(path, { bigint: true }),
              key = draftKey(asset, path);
            this.store.put('installDraft', key, {
              id: key,
              active: true,
              snapshot,
              revision: asset.revision,
              version: plan.version,
              dev: String(dest.dev),
              ino: String(dest.ino),
            });
          }
          const pending = [];
          for (const [key, payload] of entries) {
            const out = lexicalChild(path, key);
            let parent = path;
            for (const part of key.split('/').slice(0, -1)) {
              parent = join(parent, part);
              try {
                await mkdir(parent);
              } catch (error) {
                if (error.code !== 'EEXIST') throw error;
              }
              const folder = await lstat(parent);
              insist(
                folder.isDirectory() && !folder.isSymbolicLink() && inside(path, await realpath(parent)),
                '安装路径中存在外部链接',
                409,
                'install_path'
              );
            }
            const existing = await lstat(out).catch(miss);
            if (existing)
              insist(
                existing.isFile() &&
                  !existing.isSymbolicLink() &&
                  (await fileDigest(out)) === (await snapshotDigest(payload)),
                '目标内已有不同文件，已保留原件',
                409,
                'destination_exists'
              );
            else pending.push([key, payload]);
          }
          if (pending.length) await writeSnapshot(path, pending);
          const main = asset.scope ? asset.file?.slice(asset.scope.length + 1) : asset.file;
          entryKey = entries.some(([key]) => key === main) ? main : entries[0][0];
          entryHash = await fileDigest(lexicalChild(path, entryKey));
        };
        if (plan.remote) {
          await this.catalog.withDownload(pkg, plan.version, this.catalog.network(), (download) =>
            publish(download.files)
          );
          version = plan.version;
        } else {
          const entries = [];
          for (const file of await this.catalog.files(asset, { includeCover: false, actor })) {
            const source = await this.catalog.referenceFile(asset, file.path, actor);
            entries.push([
              asset.scope ? file.path.slice(asset.scope.length + 1) : file.path,
              { size: file.size, open: () => createReadStream(source.path) },
            ]);
          }
          await publish(entries);
          version = pkg.version;
        }
      } else if (plan.executable) fileHash = await fileDigest(path);
      const rowId = 'loc_' + hash([machine, id, plan.mode, locator(plan.target)].join('\0')).slice(0, 32);
      insist(
        this.catalog.asset(id, actor).revision === asset.revision &&
          this.catalog.packageFor(asset).snapshot === snapshot,
        '工具在安装期间变化，请重新核验',
        409,
        'install_plan_changed'
      );
      const old = this.store.get('installation', rowId);
      this.store.tx(() => {
        this.store.put('installation', rowId, {
          id: rowId,
          assetId: id,
          machine,
          active: true,
          mode: plan.mode,
          target: plan.target,
          path,
          version,
          snapshot,
          assetRevision: asset.revision,
          entryKey,
          entryHash,
          packageName: plan.packageName,
          executable: !!plan.executable,
          fileHash,
        });
        if (plan.mode === 'directory') {
          const key = draftKey(asset, path);
          this.store.put('installDraft', key, { id: key, active: false });
        }
        if (plan.executable && asset.trusted && (!old?.active || old.fileHash !== fileHash)) {
          this.store.put('asset', id, {
            ...asset,
            trusted: false,
            revision: asset.revision + 1,
            updatedAt: new Date().toISOString(),
          });
        }
      });
      this.store.log('library', {
        action: 'install_location',
        assetId: id,
        subject: asset.name,
        actor: actor.name,
        status: 'success',
        mode: plan.mode,
      });
      return this.describe(asset);
    });
  }
  forget(asset, id) {
    const row = this.store.get('installation', safeId(id));
    insist(row?.assetId === asset.id && row.machine === machine, '找不到该安装位置', 404);
    this.store.put('installation', id, { ...row, active: false });
    return this.describe(asset);
  }
}
