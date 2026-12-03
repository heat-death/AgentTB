import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { MemoryBooks, memoryKinds, ownedDocumentFolder } from './memory-books.mjs';
import { existingChild, MAX_PACKAGE_BYTES, MAX_TEXT_BYTES, relativePath } from './files.mjs';
import { insist, label, record, safeId, textValue } from './errors.mjs';
import { now } from './store.mjs';

export async function exportBooks(store, mode, add) {
  const books = new MemoryBooks(store);
  const catalog = store.list('memoryBook').filter((book) => !book.archived);
  const ids = new Set(catalog.map((b) => b.id));
  const libraries = [];
  for (const book of catalog) {
    const { id, kind, name, description, purposes, documents } = book;
    const include = book.source.mode === 'copy' || book.source.mode === 'link' && mode === 'full' && !book.source.detached;
    if (include) {
      const root = await books.sourceRoot(book);
      for (const doc of documents) {
        const path = await existingChild(root, doc.path);
        insist((await stat(path)).size <= MAX_PACKAGE_BYTES, '资料文件过大，请使用整库迁移', 413, 'package_limit');
        add('book-files/' + id + '/' + doc.path, await readFile(path));
      }
    }
    libraries.push({ id, kind, name, description, purposes, documents, sourceMode: include ? 'copy' : book.source.mode });
  }
  const notes = [];
  for (const entry of store.list('memoryEntry').filter((e) => !e.archived && ids.has(e.bookId))) {
    const { body, requestId, ...metadata } = entry;
    add('memory/' + entry.id + '.md', Buffer.from(body, 'utf8'));
    notes.push(metadata);
  }
  return libraries.length ? { libraries, notes } : {};
}

export function prepareBooks(data, unpacked, aliases) {
  const libraries = data.libraries ?? [], notes = data.notes ?? [];
  insist(Array.isArray(libraries) && Array.isArray(notes), '资料库清单无效');
  const ids = aliases(libraries, 'memoryBook', 'book'), entryIds = aliases(notes, 'memoryEntry', 'memory');
  const date = now(), files = [];
  const books = libraries.map((item) => {
    insist(record(item) && ['memory', 'knowledge'].includes(item.kind) && ['native', 'copy', 'link'].includes(item.sourceMode) && Array.isArray(item.documents), '资料库清单无效');
    const seen = new Set();
    const docs = item.documents.map((d) => {
      const path = relativePath(d.path);
      insist(!seen.has(path.toLowerCase()), '资料库含重复的文档路径'); seen.add(path.toLowerCase());
      if (item.sourceMode === 'copy') {
        const bytes = unpacked.get('book-files/' + item.id + '/' + path);
        insist(bytes, '便携包缺少资料文件 ' + path);
        files.push({ id: ids.get(item.id), path, bytes });
      }
      return { path, bytes: Number(d.bytes) || 0, modified: textValue(d.modified, 60) || date };
    });
    return {
      id: ids.get(item.id), name: label(item.name, '库名称'), kind: item.kind, description: textValue(item.description), purposes: Array.isArray(item.purposes) ? item.purposes.map((t) => label(t, '用途', 80)) : [],
      readers: [], writers: [], revision: 1, archived: false, documents: docs, source: { mode: item.sourceMode, ...(item.sourceMode === 'link' && { detached: true }) }, createdAt: date, updatedAt: date
    };
  });
  const entries = notes.map((e) => {
    const body = unpacked.get('memory/' + safeId(e.id) + '.md');
    insist(body && body.byteLength <= MAX_TEXT_BYTES && ids.has(e.bookId) && memoryKinds.includes(e.kind), '结构化记忆清单无效');
    return {
      id: entryIds.get(e.id), bookId: ids.get(e.bookId), title: label(e.title, '记忆标题'), kind: e.kind, body: Buffer.from(body).toString('utf8'),
      tags: Array.isArray(e.tags) ? e.tags.map((t) => label(t, '标签', 80)) : [], context: textValue(e.context, 1000), author: { id: safeId(e.author?.id), name: label(e.author?.name, '作者') },
      origin: e.origin === 'agent' ? 'agent' : 'human', createdAt: textValue(e.createdAt, 60) || date, updatedAt: textValue(e.updatedAt, 60) || date, revision: 1, archived: false
    };
  });
  return { ids, entryIds, books, entries, files };
}
export async function writeBookFiles(store, packet) {
  for (const book of packet.books) if (book.source.mode === 'copy') {
    book.source.folder = await ownedDocumentFolder(store, book.name);
    for (const file of packet.files.filter((f) => f.id === book.id)) {
      const path = join(store.root, book.source.folder, file.path);
      await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.bytes, { flag: 'wx' });
    }
  }
}
