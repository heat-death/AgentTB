import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readFile, realpath, mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { memberships, taxonomyFor } from './custom-shelves.mjs';
import { assetShelves } from '../shared/catalog.mjs';
import { inside, safeFilename, lexicalChild } from './files.mjs';
import { insist } from './errors.mjs';
import { newId } from './store.mjs';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const digest = (value) => createHash('sha256').update(value).digest('hex');
const info = (p) => lstat(p).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
function href(from, target, root) {
  if (!inside(root, target)) return pathToFileURL(target).href;
  return relative(from, target).split(sep).map(encodeURIComponent).join('/');
}
function html(key, name, body) {
  return '<!-- AgentTB ' + key + ' -->\n<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escape(name) + '</title>' +
    '<style>body{font:16px/1.65 system-ui,sans-serif;color:#23272c;max-width:64rem;margin:3em auto;padding:0 1em}a{color:#075e78}h1{font-size:1.7em}p,pre{white-space:pre-wrap;overflow-wrap:anywhere}li{margin:.35em 0}</style><main><h1>' + escape(name) + '</h1>' + body + '</main></html>';
}
async function checkedDir(root, part) {
  const path = join(root, part); await mkdir(path, { recursive: false }).catch((e) => { if (e.code !== 'EEXIST') throw e; });
  const entry = await lstat(path);
  insist(entry.isDirectory() && !entry.isSymbolicLink() && inside(await realpath(root), await realpath(path)), '可读目录路径被其他文件或链接占用', 409);
  return path;
}
async function readOwned(path, key) {
  const st = await info(path);
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) return false;
  const text = await readFile(path, 'utf8');
  return text.startsWith('<!-- AgentTB ' + key + ' -->') ? text : false;
}
async function writeOwned(path, key, content) {
  const previous = await readOwned(path, key);
  insist(previous !== false, '可读目录里已有用户文件，请移开同名索引文件', 409);
  if (previous === content) return;
  if (previous === null) { await writeFile(path, content, { flag: 'wx' }); return; }
  const temp = join(dirname(path), '.' + newId('index') + '.tmp');
  await writeFile(temp, content, { flag: 'wx' }); await rename(temp, path);
}
async function shortcuts(jobs) {
  if (!jobs.length || process.platform !== 'win32') return;
  // IShellLinkW keeps the complete path even when the Windows system code page cannot encode it.
  const source = String.raw`$ErrorActionPreference = 'Stop'
try {
  $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
  $jobs = ConvertFrom-Json ($reader.ReadToEnd())
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[ComImport, Guid("00021401-0000-0000-C000-000000000046")]
class ShellLinkClass {}

[ComImport, Guid("000214F9-0000-0000-C000-000000000046")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, uint flags);
    void GetIDList(out IntPtr id);
    void SetIDList(IntPtr id);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int size);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out ushort key);
    void SetHotkey(ushort key);
    void GetShowCmd(out int command);
    void SetShowCmd(int command);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int size, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string file, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
    void Resolve(IntPtr window, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
}
public static class AgentTBShortcut {
    public static void Save(string output, string target, string working) {
        object instance = new ShellLinkClass();
        try {
            IShellLinkW link = (IShellLinkW)instance;
            link.SetPath(target);
            link.SetWorkingDirectory(working);
            ((IPersistFile)instance).Save(output, true);
        } finally {
            Marshal.FinalReleaseComObject(instance);
        }
    }
}
"@
  foreach ($j in $jobs) { [AgentTBShortcut]::Save($j.out, $j.target, $j.working) }
} catch {
  [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
  exit 1
}`;
  const shell = join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await new Promise((ok, fail) => {
    const encoded = Buffer.from(source, 'utf16le').toString('base64');
    const proc = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'],
    });
    let detail = '';
    proc.stderr.on('data', chunk => { detail = (detail + chunk).slice(-800); });
    proc.on('error', fail);
    proc.stdin.on('error', fail);
    proc.on('close', code => {
      if (code === 0) ok();
      else fail(new Error('Windows 文件夹快捷方式生成失败 (' + code + ') ' + detail.trim()));
    });
    proc.stdin.end(JSON.stringify(jobs), 'utf8');
  });
}

export class LibraryDirectory {
  constructor(store, catalog) { this.store = store; this.catalog = catalog; this.root = join(store.root, '工具目录'); this.ready = false; this.stamp = -1; }
  rows() {
    const store = this.store, rows = [];
    const packages = new Map(store.list('package').map((p) => [p.id, p]));
    for (const a of store.list('asset')) {
      const pkg = packages.get(a.packageId); if (!pkg) continue;
      const base = pkg.snapshot || pkg.mode === 'link' ? this.catalog.libraryRoot(pkg) : '';
      const direct = a.file && a.overlays[a.file] ? join(store.root, 'edits', a.overlays[a.file].id + '.txt') : base && a.file ? lexicalChild(base, a.file) : '';
      const folder = base ? lexicalChild(base, a.scope || '', true) : '';
      rows.push({
        key: 'asset-' + a.id, id: a.id, shelf: assetShelves(a)[0], name: a.name, about: a.description, archived: a.archived,
        folder: folder && existsSync(folder) ? folder : '', file: direct && existsSync(direct) ? direct : '', url: pkg.source.url || '', version: pkg.version
      });
    }
    for (const p of store.list('profile')) rows.push({ key: 'profile-' + p.id, shelf: 'profile', name: p.name, about: p.description, archived: p.archived });
    for (const f of store.list('flow')) rows.push({ key: 'flow-' + f.id, shelf: f.kind === 'workflow' ? 'agent-flow' : 'tools-flow', name: f.name, about: f.description, archived: f.archived });
    for (const h of store.list('harness')) rows.push({ key: 'harness-' + h.id, shelf: 'harness', name: h.name, about: h.kind });
    const books = new Map(store.list('memoryBook').map((b) => [b.id, b]));
    for (const b of books.values()) rows.push({
      key: 'book-' + b.id, shelf: b.kind === 'memory' ? 'memory-book' : 'knowledge-book', name: b.name, about: b.description,
      folder: b.source.mode === 'copy' ? lexicalChild(store.root, b.source.folder) : b.source.path || '', archived: b.archived
    });
    for (const n of store.list('memoryEntry')) rows.push({
      key: 'entry-' + n.id, shelf: 'memory', name: n.title, about: [books.get(n.bookId)?.name, n.kind, n.author?.name, n.context].filter(Boolean).join(' · '),
      text: n.body, archived: n.archived || books.get(n.bookId)?.archived
    });
    return rows;
  }
  async build() {
    await checkedDir(this.store.root, '工具目录');
    const root = this.root, byGroup = new Map(), paths = {}, jobs = [], dirs = new Map();
    const sub = async (base, name) => {
      const k = join(base, name);
      if (!dirs.has(k)) dirs.set(k, await checkedDir(base, name));
      return k;
    };
    const taxonomy = taxonomyFor(this.store);
    const assigned = memberships(this.store);
    for (const row of this.rows()) {
      row.shelf = assigned[row.key] || row.shelf;
      const group = taxonomy.groups.find((g) => g.shelves.some((s) => s.id === row.shelf)); if (!group) continue;
      const prior = this.store.get('catalogFolder', row.key);
      if (row.archived && !prior) continue;
      const category = await sub(row.archived ? await sub(root, '已归档') : root, group.label);
      const descriptor = taxonomy.byId[row.shelf];
      const shelf = descriptor.label;
      const folderLabel = (label) => {
        const clean = safeFilename(label, '小类');
        return ['constructor','prototype','__proto__'].includes(clean.toLowerCase()) ? '小类-'+clean : clean;
      };
      const folderName = folderLabel(shelf);
      const collides = descriptor.custom && group.shelves.some((s) => s.id !== descriptor.id &&
        folderLabel(s.label).toLowerCase() === folderName.toLowerCase());
      const parent = await sub(category, collides ? folderName+' ('+descriptor.id.slice(-8)+')' : folderName);
      const clean = safeFilename(safeFilename(row.name, '未命名条目').slice(0, 76).toWellFormed(), '未命名条目');
      const base = ['constructor', 'prototype', '__proto__'].includes(clean.toLowerCase()) ? '工具-' + clean : clean;
      const prev = prior ? lexicalChild(root, prior.relative) : '';
      let folder;
      for (let n = 1; ; n++) {
        const next = join(parent, n === 1 ? base : base + ' (' + n + ')');
        const st = await info(next);
        if (!st) { folder = next; break; }
        if (st.isDirectory() && !st.isSymbolicLink() && await readOwned(join(next, '索引.html'), row.key)) { folder = next; break; }
      }
      if (!existsSync(folder)) {
        if (prev && await info(prev) && inside(await realpath(root), await realpath(prev)) && !(await lstat(prev)).isSymbolicLink() && await readOwned(join(prev, '索引.html'), row.key)) {
          await rename(prev, folder);
        } else await mkdir(folder);
      }
      const index = join(folder, '索引.html');
      const line = (caption, target) => '<li><a href="' + escape(href(folder, target, this.store.root)) + '">' + escape(caption) + '</a></li>';
      const about = '<p>' + escape(group.label + ' / ' + shelf) + '</p><p>' + escape(row.about) + '</p>';
      const links = [];
      if (!row.archived && row.file) links.push(line('打开当前主文件', row.file));
      if (!row.archived && row.folder) links.push(line('浏览实际文件目录', row.folder));
      if (!row.archived && /^https?:\/\//i.test(row.url || '')) links.push('<li><a href="' + escape(row.url) + '">打开上游网址</a></li>');
      await writeOwned(index, row.key, html(row.key, row.name, about + (row.archived ? '<p>已归档</p>' : '<ul>' + links.join('') + '</ul>' + (row.text ? '<pre>' + escape(row.text) + '</pre>' : ''))));
      const target = row.archived ? '' : row.folder;
      const shortcut = join(folder, '实际文件夹.lnk'), st = await info(shortcut);
      let sig = prior?.shortcutHash || '';
      if (process.platform === 'win32' && (prior?.target !== target || (!st && target))) {
        const ours = st && !st.isSymbolicLink() && st.isFile() && sig && digest(await readFile(shortcut)) === sig;
        if (target && (!st || ours)) jobs.push({ out: join(folder, newId('shortcut') + '.lnk'), into: shortcut, target, working: folder, key: row.key });
        if (!target && ours) { await rename(shortcut, join(folder, '已失效-' + newId('link') + '.bak')); sig = ''; }
      }
      const relativePath = relative(root, folder).split(sep).join('/');
      const value = { relative: relativePath, target, shortcutHash: sig };
      if (JSON.stringify(prior) !== JSON.stringify(value)) this.store.put('catalogFolder', row.key, value);
      if (!row.archived) {
        paths[row.key] = folder; const heading = group.label + ' / ' + shelf;
        if (!byGroup.has(heading)) byGroup.set(heading, []);
        byGroup.get(heading).push(lineFromRoot(row.name, index));
      }
    }
    function lineFromRoot(name, index) { return '<li><a href="' + escape(href(root, index, root)) + '">' + escape(name) + '</a></li>'; }
    await shortcuts(jobs);
    for (const j of jobs) {
      await rename(j.out, j.into);
      const data = this.store.get('catalogFolder', j.key);
      this.store.put('catalogFolder', j.key, { ...data, shortcutHash: digest(await readFile(j.into)) });
    }
    const body = [...byGroup].sort(([a], [b]) => a.localeCompare(b, 'zh-CN')).map(([name, items]) => '<h2>' + escape(name) + '</h2><ul>' + items.join('') + '</ul>').join('');
    await writeOwned(join(root, '索引.html'), 'root', html('root', 'AgentTB 工具目录', body));
    this.paths = paths; this.ready = true; return { root, count: Object.keys(paths).length };
  }

  sync() {
    if (this.pending) return this.pending;
    this.pending = (async () => {
      do {
        const start = this.store.catalogStamp;
        if (this.ready && this.stamp === start) break;
        await this.build(); this.stamp = start;
      } while (this.stamp !== this.store.catalogStamp);
      return { root: this.root, count: Object.keys(this.paths).length };
    })().finally(() => { this.pending = null; });
    return this.pending;
  }
}
