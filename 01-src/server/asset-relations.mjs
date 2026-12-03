import { componentOverview } from './components.mjs';
import { isAutomationTrigger } from '../shared/catalog.mjs';

const assetNodes = new Set(['asset', 'tool', 'model', 'automation']);
const profileFields = [
  ['rule', 'ruleIds'], ['prompt', 'promptIds'], ['tool', 'toolIds'], ['memory', 'memoryIds'],
];

function toolRef({ id, name, type, archived }) {
  return { id, name, type, archived: Boolean(archived) };
}

function dependencyKinds(tool, id) {
  const kinds = [];
  if (tool.optionalComponents?.includes(id)) kinds.push('optional');
  if (tool.dependencies?.includes(id)) kinds.push('dependency');
  if (tool.runner?.engine === 'asset:' + id) kinds.push('engine');
  if (tool.runner?.connectionId === id) kinds.push('connection');
  return kinds;
}

function flowsUsing(store, id) {
  return store.list('flow').filter((flow) => !flow.archived).flatMap((flow) => {
    const nodes = flow.nodes.filter((node) => assetNodes.has(node.type) &&
      !isAutomationTrigger(node.type, node.config) && node.config?.assetId === id)
      .map(({ id, title, type }) => ({ id, title, type }));
    return nodes.length ? [{ id: flow.id, name: flow.name, kind: flow.kind ?? 'tools', enabled: flow.enabled !== false, nodes }] : [];
  });
}

function profilesUsing(store, id) {
  return store.list('profile').filter((profile) => !profile.archived).flatMap((profile) => {
    const roles = profileFields.filter(([, field]) => profile[field]?.includes(id)).map(([kind]) => kind);
    if (profile.soulId === id) roles.unshift('soul');
    return roles.length ? [{ id: profile.id, name: profile.name, roles }] : [];
  });
}

export async function assetRelations(store, catalog, skillShares, asset) {
  const { id, runner } = asset;
  const pkg = catalog.packageFor(asset);
  const context = catalog.usage.index();
  const tools = [...context.byId.values()];
  const toolsById = new Map(tools.map((tool) => [tool.id, tool]));
  const dependencyIds = new Set(asset.dependencies ?? []);
  if (runner?.engine?.startsWith('asset:')) dependencyIds.add(runner.engine.slice(6));
  if (runner?.connectionId) dependencyIds.add(runner.connectionId);
  const dependencies = [...dependencyIds].map((id) => {
    const tool = toolsById.get(id);
    return { ...(tool ? toolRef(tool) : { id, missing: true }), kinds: dependencyKinds(asset, id) };
  });
  const dependents = tools.filter((tool) => tool.id !== id && !tool.archived).flatMap((tool) => {
    const kinds = dependencyKinds(tool, id);
    return kinds.length ? [{ ...toolRef(tool), kinds }] : [];
  });
  const bindings = store.list('binding').filter((row) => row.assetId === id && row.active).map((row) => {
    const target = store.get('harness', row.targetId);
    return { id: row.targetId, name: target?.name ?? row.targetId, kind: 'sync', status: 'recorded' };
  });
  const workflows = flowsUsing(store, id);
  const profiles = profilesUsing(store, id);
  for (const share of await skillShares.statuses(id)) bindings.push({ ...share, kind: 'share' });
  const state = pkg.snapshot ? 'snapshot' : pkg.mode === 'link' ? 'link' : pkg.filesRemoved ? 'removed' : 'reference';
  return {
    package: {
      id: pkg.id, name: pkg.name, state, version: pkg.snapshot ? pkg.version : null,
      members: tools.filter((tool) => tool.packageId === pkg.id).map((tool) => {
        const { available, missing } = catalog.assetView(tool, pkg);
        return { ...toolRef(tool), available, missing };
      }),
    },
    components: componentOverview(catalog,asset,context),
    provided: tools.filter((tool) => !tool.archived && catalog.usage.effective(tool, context).providers.includes(id)).map(toolRef),
    projects: store.list('project').filter((project) => !project.archived && project.assetIds.includes(id)).map(({ id, name }) => ({ id, name })),
    dependencies, dependents, workflows, profiles, bindings,
  };
}