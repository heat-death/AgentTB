export const CONFIG_SUBTYPES = {
  hook: 'Hooks',
  rule: '规则提示词',
  global: '全局提示词',
  identity: '人格与身份',
  prompt: '任务提示词',
  cli: 'CLI', script: '脚本', api: 'API 工具', 'model-endpoint': '模型服务',
  playbook: '操作手册',
  memory: '本地记忆',
  agent: 'Subagents',
  knowledge: '知识与参考',
  workflow: '流程文件',
};

const allowed = {
  script: ['script','cli'], api: ['api','model-endpoint'],
  prompt: ['prompt', 'rule', 'global', 'identity', 'playbook'],
  rule: ['rule', 'global', 'identity'],
  knowledge: ['knowledge', 'memory'],
};

export function assetSubtypeOptions(type) {
  return (allowed[type] || []).map((value) => ({ value, label: CONFIG_SUBTYPES[value] }));
}

export function subtypeLabel(value) {
  return CONFIG_SUBTYPES[value] || '';
}

export function assetSubtype(asset) {
  if (!asset || !allowed[asset.type]) return '';
  if (allowed[asset.type].includes(asset.subtype)) return asset.subtype;
  if (['prompt', 'rule'].includes(asset.type)) {
    const name = (asset.file || asset.name || '').split('/').at(-1);
    if (/^(?:soul|identity)\.md$/i.test(name)) return 'identity';
    const global = asset.origins?.some((origin) => origin.scope === '个人' || origin.scope === '用户');
    if (global && /^(?:agents(?:\.override)?|claude|gemini)\.md$/i.test(name)) return 'global';
  }
  return allowed[asset.type][0];
}

export function subtypeTags(asset) {
  const primary = asset.type === 'skill' && asset.subtype === 'playbook' ? 'playbook' : configurationSubtype(asset) || asset.type;
  const allowedTags = assetSubtypeOptions(asset.type).map((option) => option.value);
  return [...new Set([primary, ...(asset.subtypeTags || []).filter((tag) => allowedTags.includes(tag))])];
}

export function configurationSubtype(asset) {
  return assetSubtype(asset) || (Object.hasOwn(CONFIG_SUBTYPES, asset.type) ? asset.type : '');
}
