export const COMPATIBILITY_LABELS = {
  native: '原生集成',
  standard: '标准格式',
  dependency: '有前置依赖',
  unknown: '待核实',
};

export function compatibilityFor(asset) {
  const value = asset.compatibility;
  if (!value || !Object.hasOwn(COMPATIBILITY_LABELS, value.kind)) return { kind: 'unknown', hosts: [], detail: '', evidence: '' };
  return {
    kind: value.kind,
    hosts: Array.isArray(value.hosts) ? value.hosts.filter((host) => typeof host === 'string' && host.trim()) : [],
    detail: typeof value.detail === 'string' ? value.detail : '',
    evidence: typeof value.evidence === 'string' && /^https:\/\/[A-Za-z0-9.-]+\//.test(value.evidence) ? value.evidence : '',
  };
}
