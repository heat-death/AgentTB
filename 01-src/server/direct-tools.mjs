import { createHash } from 'node:crypto';
import { canRun } from './catalog.mjs';
import { insist, record } from './errors.mjs';

const text = description => ({ type: 'string', description });
const schema = (properties, required = [], additionalProperties = false) =>
  ({ type: 'object', properties, required, additionalProperties });

export function toolName(id) {
  return id.length <= 42 ? 'use_' + id : 'usex_' + createHash('sha256').update(id).digest('hex').slice(0, 36);
}

export function toolParameters(asset, pkg) {
  const runner = asset.runner;
  if (runner.inputSchema) return runner.inputSchema;
  if (runner.kind === 'builtin') return schema({ value: { description: '需要处理的原始内容' } }, ['value']);
  if (pkg.source.kind === 'seed') {
    if (asset.id === 'story_cli' && runner.entry === 'storyboard.mjs') return schema({
      title: text('产品或项目名称'), value: text('镜头草案，每个镜头占一行，以「- 」开头。按用户要求提供相应数量的镜头。')
    }, ['value']);
    if (asset.id === 'builtin_text_mcp' && runner.tool === 'summarize_lines') return schema({ text: text('需要摘要的多行文本') }, ['text']);
    if (asset.id === 'builtin_runtime_node' && runner.args?.length === 1 && runner.args[0] === '--version') return schema({});
  }
  const fields = Object.entries(asset.authoring?.exampleArgs ?? {}).map(([name, example]) =>
    [name, example == null ? {} : { type: Array.isArray(example) ? 'array' : typeof example }]);
  return schema(Object.fromEntries(fields), [], true);
}

function matchesType(type, value) {
  if (!type) return true;
  if (type === 'integer') return Number.isInteger(value);
  return type === (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
}

function checkArguments(shape, args) {
  insist(record(args), '工具参数必须为对象');
  for (const key of shape.required ?? []) insist(Object.hasOwn(args, key), '缺少必填参数 ' + key);
  for (const [key, value] of Object.entries(args)) {
    const field = Object.hasOwn(shape.properties, key) && shape.properties[key];
    insist(field || shape.additionalProperties !== false, '未知参数 ' + key);
    insist(matchesType(field?.type, value), '参数类型不匹配 ' + key);
    if (Array.isArray(value) && field?.items?.type) {
      insist(value.every(item => matchesType(field.items.type, item)), '数组元素类型不匹配 ' + key);
    }
  }
}

export async function listDirectTools(runtime, actor) {
  const tools = [];
  const context = runtime.catalog.usage.index();
  for (const asset of context.byId.values()) {
    if (!asset.runner || !asset.trusted || !canRun(asset, actor)) continue;
    if (!runtime.catalog.usage.allowed(asset, actor, context, undefined, true)) continue;
    if (!(await runtime.readiness(asset.id, actor)).ready) continue;
    const pkg = runtime.catalog.packageFor(asset);
    tools.push({ name: toolName(asset.id), title: asset.name,
      description: [asset.name, asset.description].filter(Boolean).join('。').slice(0, 800),
      inputSchema: toolParameters(asset, pkg),
      ...(asset.runner.kind === 'builtin' || asset.runner.readOnly === true ? { annotations: { readOnlyHint: true } } : {}) });
  }
  return tools.sort((left, right) => left.name.localeCompare(right.name));
}

export function validateDirectArguments(asset, pkg, args) {
  checkArguments(toolParameters(asset, pkg), args);
}

export async function runDirectTool(runtime, name, args, actor) {
  const id = name.startsWith('use_') ? name.slice(4) : runtime.store.list('asset').find(asset => toolName(asset.id) === name)?.id;
  insist(id && toolName(id) === name, '找不到此工具', 404, 'not_found');
  return runtime.run(id, args, actor, { entryPoint: 'direct_tool' });
}
