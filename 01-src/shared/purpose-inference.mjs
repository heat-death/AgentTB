const SOLIDWORKS_AUTOMATION = new Set([
  'solidworks-automation', 'solidworks-codex-skills', 'solidworks-github-automation-skills', 'solidworks-codex-skill.zip',
]);
const OFFICE_LARK = new Set([
  'lark-approval', 'lark-attendance', 'lark-calendar', 'lark-contact', 'lark-doc', 'lark-drive', 'lark-im', 'lark-mail',
  'lark-markdown', 'lark-minutes', 'lark-note', 'lark-okr', 'lark-slides', 'lark-task', 'lark-vc', 'lark-vc-agent',
  'lark-whiteboard', 'lark-wiki', 'lark-workflow-meeting-summary', 'lark-workflow-standup-report',
]);
const DEVELOPMENT_LARK = new Set(['lark-apps', 'lark-event', 'lark-openapi-explorer', 'lark-shared', 'lark-skill-maker']);

export function inferPurposes({ name = '', type = '', file = '', url = '' } = {}) {
  const normalized = String(name).normalize('NFKC').trim().toLowerCase();
  const repository = String(url).match(/^https:\/\/github\.com\/([^/]+\/[^/?#]+)/i)?.[1].toLowerCase().replace(/\.git$/, '');
  if (repository === 'mrdoob/three.js') return ['visual', 'web', 'video', 'modeling', 'development'];
  if (repository === 'blender/blender') return ['visual', 'video', 'modeling'];
  if (['remotion-dev/skills', 'remotion-dev/remotion', 'heygen-com/hyperframes', 'techdou/remotion-video'].includes(repository)) {
    return ['video', 'development'];
  }
  if (['greensock/gsap-skills', 'greensock/gsap'].includes(repository)) return ['web', 'development'];
  if (repository === 'larksuite/cli') {
    if (['lark-base', 'lark-sheets'].includes(normalized)) return ['office', 'data'];
    if (OFFICE_LARK.has(normalized)) return ['office'];
    if (DEVELOPMENT_LARK.has(normalized)) return ['development'];
  }
  if (type === 'model3d' || /\.(?:glb|gltf|blend|sldprt|sldasm|fcstd)$/i.test(file)) return ['modeling'];
  if (type === 'skill') {
    if (SOLIDWORKS_AUTOMATION.has(normalized)) return ['modeling', 'development'];
    if (['cad设计-skills', '工程建模-skills', 'solidworks'].includes(normalized)) return ['modeling'];
    if (normalized === 'ziwei-doushu') return ['culture'];
  }
  return [];
}
