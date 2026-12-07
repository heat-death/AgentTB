import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSchema, normalizeTools } from '../server/tool-schema.mjs';
import { definitions } from '../server/tool-definitions.mjs';

const untypedEnums = (schema, path = '', found = []) => {
  if (!schema || typeof schema !== 'object') return found;
  if (Array.isArray(schema)) {
    schema.forEach((entry, index) => untypedEnums(entry, `${path}[${index}]`, found));
    return found;
  }
  if (Array.isArray(schema.enum) && schema.type === undefined) found.push(path || '(root)');
  for (const [key, value] of Object.entries(schema)) untypedEnums(value, path ? `${path}.${key}` : key, found);
  return found;
};

test('every published tool declares a type for each enum parameter', () => {
  for (const tool of normalizeTools(definitions)) {
    assert.deepEqual(untypedEnums(tool.inputSchema), [], `${tool.name} publishes an untyped enum`);
  }
});

test('a memory kind keeps its choices and gains the string type the values imply', () => {
  const memory = normalizeTools(definitions).find((tool) => tool.name === 'agenttb_append_memory');
  assert.deepEqual(memory.inputSchema.properties.kind, { type: 'string', enum: ['事实', '决策', '偏好', '交接', '笔记'] });
});

test('an enum of integers or fractions receives integer or number', () => {
  assert.deepEqual(normalizeSchema({ enum: [1, 2] }), { type: 'integer', enum: [1, 2] });
  assert.deepEqual(normalizeSchema({ enum: [0.5, 1.5] }), { type: 'number', enum: [0.5, 1.5] });
  assert.deepEqual(normalizeSchema({ enum: [true, false] }), { type: 'boolean', enum: [true, false] });
});

test('an enum mixing value kinds keeps no type instead of rejecting valid input', () => {
  assert.deepEqual(normalizeSchema({ enum: ['one', 2] }), { enum: ['one', 2] });
  assert.deepEqual(normalizeSchema({ enum: [null] }), { enum: [null] });
});

test('a declared type is never replaced', () => {
  assert.deepEqual(normalizeSchema({ type: 'string', enum: [1, 2] }), { type: 'string', enum: [1, 2] });
});

test('nested properties, array items and combinators are normalized too', () => {
  const normalized = normalizeSchema({
    type: 'object',
    properties: {
      target: { type: 'object', properties: { level: { enum: ['low', 'high'] } } },
      rows: { type: 'array', items: { type: 'object', properties: { unit: { enum: ['mm'] } } } },
      either: { anyOf: [{ enum: ['left'] }, { type: 'object', properties: { side: { enum: ['right'] } } }] },
    },
  });
  assert.equal(normalized.properties.target.properties.level.type, 'string');
  assert.equal(normalized.properties.rows.items.properties.unit.type, 'string');
  assert.equal(normalized.properties.either.anyOf[0].type, 'string');
  assert.equal(normalized.properties.either.anyOf[1].properties.side.type, 'string');
});

test('normalizing twice changes nothing more', () => {
  const once = normalizeTools(definitions);
  assert.deepEqual(normalizeTools(once), once);
});

test('the source definitions are left untouched and non-schema tools pass through', () => {
  const before = JSON.stringify(definitions);
  const marker = { name: 'agenttb_ping', description: 'no arguments' };
  const published = normalizeTools([...definitions, marker]);
  assert.equal(JSON.stringify(definitions), before);
  assert.equal(published.at(-1), marker);
});
