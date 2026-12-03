import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { AppError, insist, label, record, safeId, textValue } from './errors.mjs';
import { existingChild, inside, MAX_TEXT_BYTES, relativePath, safeFilename } from './files.mjs';
import { assignNew, reconcileMembership } from './custom-shelves.mjs';
import { checkRevision, newId, now } from './store.mjs';
import { reportProgress } from './progress.mjs';

const textExt = new Set(['.md', '.mdx', '.markdown', '.txt', '.rst', '.csv', '.tsv', '.json', '.yaml', '.yml']);
const formats = new Set([...textExt, '.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.odt', '.ods', '.epub']);
export const memoryKinds = ['事实', '决策', '偏好', '交接', '笔记'];
export const documentId = (bookId, path) => 'doc_' + createHash('sha256').update(bookId + '\0' + path).digest('hex').slice(0, 28);
const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();
const owner = (actor) => actor?.role === 'owner';
const permit = (book, actor, write = false) => owner(actor) || (!book.archived &&
  (book.writers.includes(actor.id) || !write && book.readers.includes(actor.id)));
function dataTags(value) {
  insist(Array.isArray(value) && value.length <= 40, '请使用标签列表');
  return [...new Set(value.map((s) => label(s, '标签', 80)))];
}
function entrySummary(entry) {
  const { body, requestId, ...summary } = entry;
  return summary;
}
function present(book, actor, count) {
  const { documents, source, readers, writers, ...details } = book;
  return {
    ...details, entryCount: count + documents.length, noteCount: count, documentCount: documents.length,
    source: owner(actor) ? source : { mode: source.mode }, canWrite: !book.archived && permit(book, actor, true),
    ...(owner(actor) && { readers, writers })
  };
}
function documentSummary(book, doc) {
  return {
    id: documentId(book.id, doc.path), bookId: book.id, title: basename(doc.path), path: doc.path, bytes: doc.bytes,
    kind: '文档', origin: book.source.mode === 'copy' ? 'import' : 'link', tags: [], updatedAt: doc.modified, text: textExt.has(extname(doc.path).toLowerCase())
  };
}

export async function ownedDocumentFolder(store, name) {
  const parent = join(store.root, '资料库文件');
  await mkdir(parent, { recursive: true });
  insist(inside(await realpath(store.root), await realpath(parent)), '资料库存储目录指向库外');
  const base = safeFilename(safeFilename(name, '资料库').slice(0, 80).toWellFormed(), '资料库');
  for (let n = 1; ; n++) {
    const folder = join(parent, n === 1 ? base : base + ' (' + n + ')');
    try { await mkdir(folder); return relative(store.root, folder).replaceAll('\\', '/'); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

export class MemoryBooks {
  constructor(store) { this.store = store; this.saving = new Set(); }

  list(actor, archived = false) {
    const counts = new Map();
    for (const note of this.store.notes()) if (!note.archived) counts.set(note.bookId, (counts.get(note.bookId) || 0) + 1);
    return this.store.list('memoryBook').filter((b) => b.archived === archived && permit(b, actor))
      .map((b) => present(b, actor, counts.get(b.id) || 0)).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  get(id, actor, write = false) {
    const book = this.store.get('memoryBook', safeId(id));
    if (!book || !permit(book, actor)) throw new AppError('找不到可访问的资料库', 404, 'book_not_found');
    if (write) insist(!book.archived && permit(book, actor, true), '当前身份没有向此库写入的权限', 403, 'book_write_denied');
    return book;
  }

  detail(id, actor) {
    const book = this.get(id, actor);
    return present(book, actor, this.store.notes(id).filter((e) => !e.archived).length);
  }

  async sourceRoot(book) {
    const source = book.source;
    insist(source.mode !== 'native' && !source.detached, '请重新链接本地文档目录', 409, 'book_source_unavailable');
    if (source.mode === 'copy') return existingChild(this.store.root, source.folder);
    const resolved = await realpath(source.path).catch(() => '');
    insist(resolved && resolved === source.path, '链接的文档库已移动或不可访问，请重新链接', 409, 'book_source_unavailable');
    return resolved;
  }

  async inventory(root) {
    const files = [];
    async function walk(dir, prefix) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || ['node_modules', '__pycache__'].includes(entry.name) || entry.isSymbolicLink()) continue;
        const key = relativePath(prefix + entry.name);
        if (entry.isDirectory()) {
          const path = await existingChild(root, key);
          if (!(await lstat(join(dir, entry.name))).isSymbolicLink()) await walk(path, key + '/');
        } else if (entry.isFile() && formats.has(extname(entry.name).toLowerCase())) {
          const info = await stat(await existingChild(root, key));
          files.push({ path: key, bytes: info.size, modified: info.mtime.toISOString() });
        }
      }
    }
    await walk(root, '');
    return files.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
  }

  async save(input, actor, id) {
    insist(owner(actor), '仅工作台可管理资料库', 403, 'owner_required');
    if (!id) return this.saveSource(input, actor);
    insist(!this.saving.has(id), '此资料库正在保存，请稍后重试', 409, 'busy');
    this.saving.add(id);
    try { return await this.saveSource(input, actor, id); }
    finally { this.saving.delete(id); }
  }

  async saveSource(input, actor, id) {
    const prior = id ? this.get(id, actor) : null;
    if (prior) checkRevision(prior, input.revision);
    const stamp = now();
    const next = prior ? { ...prior } : {
      id: newId('book'), kind: 'memory', description: '', purposes: [], readers: [], writers: [],
      source: { mode: 'native' }, documents: [], archived: false, revision: 0, createdAt: stamp
    };
    if (!prior || 'name' in input) next.name = label(input.name, '库名称');
    if ('kind' in input) { insist(['memory', 'knowledge'].includes(input.kind), '资料库类型无效'); next.kind = input.kind; }
    if ('description' in input) next.description = textValue(input.description);
    if ('purposes' in input) next.purposes = dataTags(input.purposes);
    for (const field of ['readers', 'writers']) if (field in input) {
      insist(Array.isArray(input[field]), '访问范围无效');
      next[field] = [...new Set(input[field].map((v) => safeId(v)))];
      for (const key of next[field]) insist(prior?.[field].includes(key) || this.store.get('harness', key), '找不到所选的 Harness');
    }
    if ('archived' in input) { insist(typeof input.archived === 'boolean', '归档状态无效'); next.archived = input.archived; }
    if (input.source || input.refresh) {
      insist(!next.archived, '请先恢复资料库', 409);
      let root;
      if (input.source) {
        const source = input.source;
        insist(record(source) && ['copy', 'link'].includes(source.mode) && typeof source.path === 'string' && isAbsolute(source.path), '请选择本地目录的绝对路径');
        root = await realpath(source.path);
        const library = await realpath(this.store.root);
        insist((await stat(root)).isDirectory() && !inside(root, library) && !inside(library, root), '请选择 Library 以外的文档目录');
        next.source = { mode: source.mode, ...(source.mode === 'link' && { path: root }) };
      } else root = await this.sourceRoot(next);
      reportProgress({ stage: '索引文档目录', subject: next.name });
      next.documents = await this.inventory(root);
      if (input.source?.mode === 'copy') {
        next.source.folder = await ownedDocumentFolder(this.store, next.name);
        const folder = await existingChild(this.store.root, next.source.folder);
        let done = 0;
        try {
          for (const file of next.documents) {
            const target = join(folder, file.path);
            await mkdir(dirname(target), { recursive: true });
            await copyFile(await existingChild(root, file.path), target, constants.COPYFILE_EXCL);
            reportProgress({ stage: '导入文档', done: ++done, total: next.documents.length, unit: 'files' });
          }
        } catch (error) {
          // Only the fresh staging directory is moved. Existing books and source documents stay independently owned.
          await rename(folder, join(dirname(folder), '.导入未完成-' + newId('part')));
          throw error;
        }
      }
    }
    return this.store.tx(() => {
      if (id) checkRevision(this.get(id, actor), input.revision);
      next.revision++; next.updatedAt = now();
      this.store.put('memoryBook', next.id, next);
      if (!prior) assignNew(this.store,input.customShelfId,'book',next.id);
      else if (next.kind !== prior.kind) reconcileMembership(this.store,'book',next);
      this.store.log('library', { action: next.archived ? 'archive_memory_book' : 'save_memory_book', subject: next.name, actor: actor.name, status: 'success' });
      return this.detail(next.id, actor);
    });
  }

  summaries(actor) {
    const visible = new Set(this.list(actor).map((b) => b.id));
    return this.store.notes().filter((e) => !e.archived && visible.has(e.bookId)).map(entrySummary);
  }

  entries(id, actor, params) {
    const book = this.get(id, actor);
    const q = fold(params.get('q')).split(/\s+/).filter(Boolean), archived = owner(actor) && params.get('archived') === 'true';
    const filter = (e) => (!params.get('author') || e.author?.id === params.get('author')) && (!params.get('kind') || e.kind === params.get('kind')) &&
      q.every((s) => fold([e.title, e.context, ...e.tags, e.author?.name, e.body, e.path].join(' ')).includes(s));
    const inBook = this.store.notes(id, q.length > 0).filter((e) => !!e.archived === archived);
    const authors = [...new Map(inBook.map((e) => [e.author.id, e.author])).values()];
    const notes = inBook.filter(filter).map(entrySummary);
    const docs = archived ? [] : book.documents.map((d) => documentSummary(book, d)).filter(filter);
    const rows = [...notes, ...docs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const offset = Math.max(0, Number.parseInt(params.get('offset'), 10) || 0), limit = Math.min(100, Math.max(1, Number.parseInt(params.get('limit'), 10) || 30));
    return { authors, items: rows.slice(offset, offset + limit), total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null };
  }

  record(id, actor, input, entryId) {
    return this.store.tx(() => {
      const book = this.get(id, actor, true);
      if (entryId) insist(owner(actor), '仅工作台可修订或归档已有条目', 403);
      const prior = entryId ? this.store.require('memoryEntry', safeId(entryId)) : null;
      if (prior) {
        insist(prior.bookId === id, '找不到该库中的条目', 404);
        checkRevision(prior, input.revision);
      }
      const key = input.requestId ? safeId(input.requestId, '请求标识') : '';
      const title = label(input.title ?? prior?.title, '记忆标题');
      const body = input.body ?? prior?.body;
      insist(typeof body === 'string' && body.trim() && Buffer.byteLength(body, 'utf8') <= MAX_TEXT_BYTES, '请填写有效的条目正文（单条最多 1 MiB）');
      const kind = input.kind ?? prior?.kind ?? '笔记';
      insist(memoryKinds.includes(kind), '记忆类别无效');
      const tags = dataTags(input.tags ?? prior?.tags ?? []), context = textValue(input.context ?? prior?.context, 1000);
      if (!prior && key) {
        const existing = this.store.notes(id, true).find((e) => e.author.id === actor.id && e.requestId === key);
        if (existing) {
          insist(existing.title === title && existing.body === body && existing.kind === kind && existing.context === context && JSON.stringify(existing.tags) === JSON.stringify(tags),
            '请求标识已用于另一条记忆', 409, 'request_conflict');
          return entrySummary(existing);
        }
      }
      if ('archived' in input) insist(owner(actor) && typeof input.archived === 'boolean', '只有工作台可归档条目', 403);
      const stamp = now();
      const next = {
        id: prior?.id || newId('memory'), bookId: book.id, title, body, kind, context, tags, origin: prior?.origin || (owner(actor) ? 'human' : 'agent'),
        author: prior?.author || { id: actor.id, name: actor.name }, createdAt: prior?.createdAt || stamp, updatedAt: stamp, archived: input.archived ?? prior?.archived ?? false,
        revision: (prior?.revision || 0) + 1, ...((prior?.requestId || key) && { requestId: prior?.requestId || key })
      };
      this.store.put('memoryEntry', next.id, next);
      if (!prior) assignNew(this.store,input.customShelfId,'entry',next.id);
      this.store.log('library', { action: prior ? 'revise_memory' : 'append_memory', subject: title, bookId: id, actor: actor.name, status: 'success' });
      return entrySummary(next);
    });
  }

  async read(id, entryId, actor, file = false, params = new URLSearchParams()) {
    const bodyView = (text) => {
      if (owner(actor) && !params.has('limit') && !params.has('offset')) return { body: text };
      const offset = Math.max(0, Number.parseInt(params.get('offset'), 10) || 0);
      const limit = Math.min(32000, Math.max(1, Number.parseInt(params.get('limit'), 10) || 12000));
      return { body: text.slice(offset, offset + limit), totalChars: text.length, nextOffset: offset + limit < text.length ? offset + limit : null };
    };
    const book = this.get(id, actor);
    const note = this.store.get('memoryEntry', safeId(entryId));
    if (note && note.bookId === id && (!note.archived || owner(actor))) {
      insist(!file, '此记忆保存为结构化正文', 404);
      return { ...entrySummary(note), ...bodyView(note.body) };
    }
    const doc = book.documents.find((d) => documentId(id, d.path) === entryId);
    insist(doc, '找不到该库中的条目', 404);
    const summary = documentSummary(book, doc);
    const path = await existingChild(await this.sourceRoot(book), doc.path).catch(() => { throw new AppError('源文档已移动，请刷新文件夹索引', 409, 'document_missing'); });
    const info = await stat(path); insist(info.isFile(), '源文档不可用', 409);
    if (file) return { path, name: basename(doc.path), bytes: info.size };
    const preview = summary.text && info.size <= MAX_TEXT_BYTES;
    return { ...summary, bytes: info.size, ...(preview ? bodyView(await readFile(path, 'utf8')) : { body: null }), download: true };
  }
}
