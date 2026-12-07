/**
 * JSON Schema normalization for the tools this bridge publishes.
 *
 * `{ enum: [...] }` is valid JSON Schema, and harnesses pass a tool schema
 * through unchanged, but some gateways validate it strictly: Moonshot's
 * endpoint rejects the whole request when an `enum` property declares no
 * `type` ("tools.function.parameters is not a valid moonshot flavored json
 * schema, details: <At path 'properties.kind': type is not defined>").
 * Declaring the type the values already imply keeps those endpoints usable
 * without changing what a caller may send.
 */

const JSON_TYPE_BY_VALUE = (value) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
};

/**
 * Add the missing `type` to an untyped `enum`, recursing into nested shapes.
 * A type the author wrote is never replaced, and an enum that mixes value
 * kinds is left alone: guessing one type there would reject valid input.
 */
export function normalizeSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const normalized = { ...schema };
  if (normalized.type === undefined && Array.isArray(normalized.enum) && normalized.enum.length > 0) {
    const kinds = [...new Set(normalized.enum.map(JSON_TYPE_BY_VALUE))];
    const [kind] = kinds;
    if (kinds.length === 1 && !['null', 'object', 'array'].includes(kind)) normalized.type = kind;
  }
  if (normalized.properties && typeof normalized.properties === 'object' && !Array.isArray(normalized.properties)) {
    normalized.properties = Object.fromEntries(Object.entries(normalized.properties)
      .map(([name, rule]) => [name, normalizeSchema(rule)]));
  }
  if (normalized.items) normalized.items = normalizeSchema(normalized.items);
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(normalized[key])) normalized[key] = normalized[key].map(normalizeSchema);
  }
  return normalized;
}

/** Normalize every tool a `tools/list` answer publishes, leaving the rest untouched. */
export function normalizeTools(tools) {
  if (!Array.isArray(tools)) return tools;
  return tools.map((tool) => (tool?.inputSchema
    ? { ...tool, inputSchema: normalizeSchema(tool.inputSchema) }
    : tool));
}
