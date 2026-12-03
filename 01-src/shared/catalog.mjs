import metadata from '../package.json' with { type: 'json' };
import { subtypeTags } from './asset-subtypes.mjs';

export const VERSION = metadata.version;

export const TYPES = {
  resource: { label: '通用文件', icon: 'file', tone: 'blue', purpose: 'uncategorized' },
  skill: { label: 'Skills', icon: 'sparkles', tone: 'lime', purpose: 'uncategorized' },
  mcp: { label: 'MCP', icon: 'plug', tone: 'teal', purpose: 'uncategorized' },
  plugin: { label: '插件', icon: 'puzzle', tone: 'blue', purpose: 'uncategorized' },
  script: { label: '脚本与 CLI', icon: 'terminal', tone: 'blue', purpose: 'uncategorized' },
  command: { label: '宿主命令', icon: 'terminal', tone: 'blue', purpose: 'uncategorized' },
  api: { label: 'API 工具', icon: 'route', tone: 'teal', purpose: 'uncategorized' },
  automation: { label: '自动化', icon: 'mouse', tone: 'sand', purpose: 'uncategorized' },
  workflow: { label: 'Tools Flow', icon: 'workflow', tone: 'lime', purpose: 'development' },
  hook: { label: 'Hooks', icon: 'zap', tone: 'sand', purpose: 'development' },
  prompt: { label: '提示词', icon: 'message', tone: 'rose', purpose: 'knowledge' },
  agent: { label: 'Subagents', icon: 'bot', tone: 'teal', purpose: 'development' },
  rule: { label: '规则与命令', icon: 'list', tone: 'blue', purpose: 'development' },
  shot: { label: '镜头库', icon: 'clapper', tone: 'sand', purpose: 'video' },
  motion: { label: '动效与转场', icon: 'wand', tone: 'teal', purpose: 'video' },
  audio: { label: '音乐与音效', icon: 'audio', tone: 'rose', purpose: 'audio' },
  media: { label: '图片与视频', icon: 'image', tone: 'sand', purpose: 'visual' },
  font: { label: '字体与图标', icon: 'type', tone: 'blue', purpose: 'visual' },
  model3d: { label: '三维模型与材质', icon: 'box', tone: 'teal', purpose: 'modeling' },
  template: { label: '模板', icon: 'layout', tone: 'sand', purpose: 'office' },
  knowledge: { label: '知识与参考', icon: 'book', tone: 'sand', purpose: 'knowledge' },
  dataset: { label: '数据集', icon: 'database', tone: 'blue', purpose: 'data' },
  evaluation: { label: '测试与评测', icon: 'flask', tone: 'rose', purpose: 'data' },
  library: { label: '代码库与 SDK', icon: 'package', tone: 'teal', purpose: 'uncategorized' },
  engine: { label: '引擎与运行时', icon: 'settings', tone: 'blue', purpose: 'uncategorized' },
  model: { label: '模型与权重', icon: 'layers', tone: 'lime', purpose: 'uncategorized' },
  connection: { label: '连接与环境', icon: 'link', tone: 'teal', purpose: 'uncategorized' },
};

// A shelf is a catalog view. Its storage type or editor may be shared with another shelf.
const shelf = (id, label, type = id, subtype = '', entity = '') => ({ id, label, type, subtype, entity });
const group = (id, label, icon, shelves, preferred) => ({ id, label, icon, shelves, preferred: preferred || shelves[0].id,
  types: [...new Set(shelves.filter((s) => !s.entity).map((s) => s.type))] });
export const COLLECTIONS = [
  group('tools', '工具与扩展', 'puzzle', [
    shelf('skill','Skill'), shelf('mcp','MCP 服务'), shelf('plugin','插件'), shelf('cli','CLI','script','cli'),
    shelf('script','脚本','script','script'), shelf('api','API 工具'), shelf('command','宿主命令')]),
  group('config', '指令与身份', 'message', [
    shelf('prompt','任务提示词与提示模板','prompt','prompt'), shelf('global','全局提示词','prompt','global'),
    shelf('rule','规则提示词','rule','rule'), shelf('playbook','操作手册','prompt','playbook'), shelf('identity','Soul 人格文档','prompt','identity'),
    shelf('profile','角色配置','agent','','profile'), shelf('agent','Subagent 定义')]),
  group('docs', '知识、记忆与验证', 'book', [
    shelf('knowledge','知识与参考资料'), shelf('memory-book','记忆库','knowledge','','book'),
    shelf('knowledge-book','知识库','knowledge','','book'), shelf('memory','可独立引用的记忆条目','knowledge','memory','entry'),
    shelf('dataset','数据集'), shelf('evaluation','评测方案')], 'memory-book'),
  group('creative','创作资产','clapper', [
    shelf('shot','镜头库'), shelf('motion','动效与转场'), shelf('audio','音乐与音效'), shelf('media','图片与视频'),
    shelf('font','字体与图标'), shelf('model3d','三维模型与材质'), shelf('template','创作与办公模板')]),
  group('automations','工作流与自动化','workflow', [
    shelf('tools-flow','Tools Use Flow','workflow','','flow'), shelf('agent-flow','Agent Workflow','workflow','','flow'),
    shelf('hook','Hook'), shelf('automation','可复用自动化动作')]),
  group('runtime','代码与运行依赖','settings', [
    shelf('library','代码库与 SDK'), shelf('engine','引擎与运行时'), shelf('model','模型权重')]),
  group('services','软件与服务接入','plug', [
    shelf('harness','Harness 接入','agent','','harness'), shelf('model-endpoint','本地与云端模型服务','api','model-endpoint'),
    shelf('connection','普通 API 连接')]),
];

export const shelfById = Object.fromEntries(COLLECTIONS.flatMap((g) => g.shelves.map((s) => [s.id, s])));
export const TYPE_GROUPS = COLLECTIONS.map((g) => ({ title:g.label, ids:g.shelves.map((s)=>s.id) }));
const aliases = { scripts: 'tools', workflow: 'automations' };
export function catalogTaxonomy(definitions = []) {
  if (!definitions.length) return { groups: COLLECTIONS, byId: shelfById };
  const groups = COLLECTIONS.map((group) => {
    const custom = definitions.filter((d) => d.collection === group.id).map((d) => {
      const template = d.baseId === 'generic' ? shelf('generic', '通用文件', 'resource') : shelfById[d.baseId];
      return { ...template, ...d, custom: true };
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN') || a.id.localeCompare(b.id));
    return { ...group, shelves: [...group.shelves, ...custom], types: [...new Set([...group.types, ...custom.filter((s) => !s.entity).map((s) => s.type)])] };
  });
  return { groups, byId: Object.fromEntries(groups.flatMap((g) => g.shelves.map((s) => [s.id, s]))) };
}

export function collectionFor(key, groups = COLLECTIONS) {
  return groups.find((g) => g.id === (aliases[key] || key) || g.shelves.some((s) => s.id === key));
}
export function importTypeFor(key) {
  return shelfById[key]?.type || (Object.hasOwn(TYPES, key) ? key : '');
}
export function assetShelves(asset) {
  return asset.customShelfId ? [asset.customShelfId] : standardAssetShelves(asset);
}
export function standardAssetShelves(asset) {
  const type = asset.type;
  if (type === 'resource') return [];
  if (type === 'skill' && asset.subtype === 'playbook') return ['skill','playbook'];
  if (type === 'workflow') return ['tools-flow'];
  if (type === 'script') return [asset.subtype === 'cli' || !asset.subtype && /(?:\bCLI\b|命令行)/i.test(asset.name) ? 'cli' : 'script'];
  if (type === 'api' && (asset.subtype === 'model-endpoint' || /\/chat\/completions\/?(?:\?|$)/i.test(asset.runner?.url || ''))) return ['model-endpoint'];
  if (['rule','prompt','knowledge'].includes(type)) return subtypeTags(asset).filter((key) => shelfById[key]);
  return [type];
}
export function catalogItems(data) {
  const entries = (rows, entity, kind) => (rows || []).map((row) => ({ ...row, name:row.name||row.title, entity, shelf: typeof kind === 'function' ? kind(row) : kind,
    purposes: row.purposes?.length ? row.purposes : ['uncategorized'], usage: { mode: 'independent' }, enabled: row.enabled !== false }));
  const items = [...data.assets, ...entries(data.profiles,'profile','profile'), ...entries(data.books,'book',(b) => b.kind === 'memory' ? 'memory-book' : 'knowledge-book'),
    ...entries(data.entries,'entry','memory'), ...entries(data.flows,'flow',(f) => f.kind === 'workflow' ? 'agent-flow' : 'tools-flow'),
    ...entries(data.harnesses,'harness','harness')];
  const assignments = data.shelfMembers || {};
  return items.map((item) => {
    const assigned = assignments[(item.entity || 'asset') + '-' + item.id];
    return assigned ? { ...item, customShelfId: assigned } : item;
  });
}
export function itemShelves(item) {
  if (item.customShelfId) return [item.customShelfId];
  return item.entity ? [item.shelf] : standardAssetShelves(item);
}

export function acceptsMember(shelf, item, currentShelf) {
  if (!shelf?.custom) return false;
  if (item.entity && item.entity !== 'asset') return shelf.entity === item.entity && shelf.baseId === item.shelf;
  if (shelf.entity) return false;
  if (item.type === 'resource') return shelf.baseId === 'generic' && (!currentShelf || currentShelf.collection === shelf.collection);
  const keys = standardAssetShelves(item);
  if (shelf.baseId !== 'generic') return keys.includes(shelf.baseId);
  return COLLECTIONS.find((g) => g.id === shelf.collection)?.shelves.some((s) => keys.includes(s.id)) || false;
}

export const PURPOSES = {
  video: { label: '视频制作', icon: 'clapper' },
  office: { label: '办公文档', icon: 'files' },
  development: { label: '开发与运维', icon: 'terminal' },
  audio: { label: '音乐与音效', icon: 'audio' },
  visual: { label: '影像与 3D', icon: 'image' },
  modeling: { label: '建模与 CAD', icon: 'box' },
  data: { label: '数据分析', icon: 'chart' },
  knowledge: { label: '调研与知识', icon: 'book' },
  web: { label: '网页与设计', icon: 'layout' },
  business: { label: '商务与营销', icon: 'briefcase' },
  publishing: { label: '内容发布', icon: 'send' },
  culture: { label: '文化与生活', icon: 'book' },
  uncategorized: { label: '待分类', icon: 'layers' },
};

export const NODE_TYPES = {
  input: { label: '输入', icon: 'arrow-in', tone: 'teal', summary: '定义流程输入' },
  template: { label: '文本模板', icon: 'type', tone: 'sand', summary: '插入变量形成文本' },
  asset: { label: '读取资产', icon: 'files', tone: 'blue', summary: '引用库内文件或素材' },
  tool: { label: '调用工具', icon: 'terminal', tone: 'lime', summary: '执行脚本、API 或 MCP' },
  condition: { label: '条件分支', icon: 'split', tone: 'rose', summary: '按规则选择路径' },
  flow: { label: '子流程', icon: 'workflow', tone: 'teal', summary: '执行另一条已保存的流程' },
  output: { label: '输出', icon: 'arrow-out', tone: 'teal', summary: '收集内容或保存为文件' },
  model: { label: '模型 API', icon: 'bot', tone: 'model', summary: '调用本机或远程模型', workflowOnly: true },
  harness: { label: 'Harness', icon: 'plug', tone: 'harness', summary: '交给 Codex、Claude Code 等执行', workflowOnly: true },
  automation: { label: '自动化', icon: 'zap', tone: 'automation', summary: '运行脚本、API 或自动化工具', workflowOnly: true },
};

export const CONDITION_RULES = {
  equals: '等于', not_equals: '不等于', contains: '包含', not_contains: '不包含',
  greater: '大于', at_least: '大于或等于', less: '小于', at_most: '小于或等于',
  truthy: '为真', exists: '有值', empty: '为空或不存在',
};

export const CONDITION_BRANCH_LIMIT = 12;

export function conditionCases(config) {
  return config.branches ?? [{
    id: 'true', label: '满足条件', operator: config.operator === undefined ? 'truthy' : config.operator, compare: config.compare,
  }];
}

export function conditionPorts(config) {
  return [
    ...conditionCases(config).map(({ id, label }, index) => ({ id, label: label || '分支 ' + (index + 1) })),
    { id: 'false', label: config.fallbackLabel || '否则' },
  ];
}

export function isAutomationTrigger(nodeType, config) {
  return nodeType === 'automation' && config?.mode === 'trigger';
}

export function typeLabel(type) {
  return TYPES[type]?.label ?? type;
}

export function purposeLabel(purpose) {
  return PURPOSES[purpose]?.label ?? purpose;
}

export function defaultNodeConfig(type) {
  return {
    input: { value: {} },
    template: { text: '{{previous}}' },
    asset: { assetId: '', path: '', format: 'text' },
    tool: { assetId: '', args: { value: '{{previous}}' } },
    condition: { value: '{{previous}}', operator: 'truthy', compare: '' },
    flow: { flowId: '', inputs: {} },
    output: { value: '{{previous}}', file: '' },
    model: { assetId: '', model: '', prompt: '', input: '{{previous}}' },
    harness: { hostId: '', prompt: '', input: '{{previous}}', timeoutSeconds: 300 },
    automation: { assetId: '', args: { value: '{{previous}}' } },
  }[type] ?? {};
}
