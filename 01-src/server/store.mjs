import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError, insist } from './errors.mjs';

export const DEFAULT_SETTINGS = {
  offline: false,
  updateMode: 'manual',
  updateScope: 'selected',
  updateInterval: 60,
  autoSync: false,
};

export const now = () => new Date().toISOString();
export const newId = (prefix) => prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20);

export class Store {
  constructor(root) {
    this.root = resolve(root);
    this.catalogStamp = 0;
    for (const folder of ['', 'objects', 'edits', 'outputs', 'targets']) {
      mkdirSync(join(this.root, folder), { recursive: true });
    }
    this.db = new DatabaseSync(join(this.root, 'agenttb.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS documents (
        family TEXT NOT NULL,
        id TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (family, id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY,
        time TEXT NOT NULL,
        category TEXT NOT NULL,
        value TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_category ON events(category, seq DESC);
      PRAGMA user_version = 1;
    `);
    this.statements = {
      get: this.db.prepare('SELECT value FROM documents WHERE family = ? AND id = ?'),
      list: this.db.prepare('SELECT value FROM documents WHERE family = ? ORDER BY id'),
      noteMetadata: this.db.prepare("SELECT json_remove(value,'$.body','$.requestId') AS value FROM documents WHERE family='memoryEntry'"),
      bookNotes: this.db.prepare("SELECT CASE WHEN ? THEN value ELSE json_remove(value,'$.body','$.requestId') END AS value FROM documents WHERE family='memoryEntry' AND json_extract(value,'$.bookId')=?"),
      put: this.db.prepare(`
        INSERT INTO documents(family, id, value) VALUES (?, ?, ?)
        ON CONFLICT(family, id) DO UPDATE SET value = excluded.value
      `),
      event: this.db.prepare('INSERT INTO events(time, category, value) VALUES (?, ?, ?)'),
      allEvents: this.db.prepare('SELECT seq, value FROM events WHERE seq < ? ORDER BY seq DESC LIMIT ?'),
      filteredEvents: this.db.prepare('SELECT seq, value FROM events WHERE category = ? AND seq < ? ORDER BY seq DESC LIMIT ?'),
      assetEvents: this.db.prepare("SELECT seq, value FROM events WHERE category = 'call' AND json_extract(value, '$.assetId') = ? AND seq < ? ORDER BY seq DESC LIMIT ?"),
    };
  }

  close() {
    this.db.close();
  }

  get(family, id) {
    const row = this.statements.get.get(family, id);
    return row ? JSON.parse(row.value) : null;
  }

  require(family, id, message = '找不到该项目') {
    const doc = this.get(family, id);
    if (!doc) throw new AppError(message, 404, 'not_found');
    return doc;
  }

  list(family) {
    return this.statements.list.all(family).map((row) => JSON.parse(row.value));
  }

  notes(bookId, withBody = false) {
    const rows = bookId ? this.statements.bookNotes.all(withBody ? 1 : 0, bookId) : this.statements.noteMetadata.all();
    return rows.map((row) => JSON.parse(row.value));
  }

  put(family, id, value) {
    this.statements.put.run(family, id, JSON.stringify(value));
    if (['asset','package','profile','flow','harness','memoryBook','memoryEntry','customShelf','shelfMember','installation'].includes(family)) this.catalogStamp++;
    return value;
  }

  tx(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  log(category, fields) {
    const time = now();
    const event = { time, category, ...fields };
    this.statements.event.run(time, category, JSON.stringify(event));
    return event;
  }

  events({ category = '', limit = 80, before = Number.MAX_SAFE_INTEGER, asset = '' } = {}) {
    const count = Math.min(200, Math.max(1, Number(limit) || 80));
    const cursor = Number(before) > 0 ? Math.min(Number(before), Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    const rows = asset ? this.statements.assetEvents.all(asset, cursor, count) : category ?
      this.statements.filteredEvents.all(category, cursor, count) : this.statements.allEvents.all(cursor, count);
    return rows.map(({ seq, value }) => ({ seq, ...JSON.parse(value) }));
  }

  settings() {
    return { ...DEFAULT_SETTINGS, ...(this.get('settings', 'main') ?? {}) };
  }
}

export function checkRevision(current, expected) {
  insist(Number.isInteger(expected), '请提交你打开时的版本号', 400, 'missing_revision');
  if (expected !== current.revision) {
    throw new AppError('此项已被更新，请比较后再保存', 409, 'revision_conflict', { currentRevision: current.revision });
  }
}
