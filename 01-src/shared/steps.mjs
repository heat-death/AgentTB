export function orderedSteps(nodes, edges) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const remaining = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  for (const { source, target } of edges) {
    if (!byId.has(source) || !byId.has(target)) continue;
    remaining.set(target, remaining.get(target) + 1);
    outgoing.get(source).push(target);
  }

  const pending = nodes.filter((node) => remaining.get(node.id) === 0);
  const order = [];
  for (let index = 0; index < pending.length; index += 1) {
    const node = pending[index];
    order.push(node);
    for (const target of outgoing.get(node.id)) {
      const count = remaining.get(target) - 1;
      remaining.set(target, count);
      if (count === 0) pending.push(byId.get(target));
    }
  }
  return { order, valid: order.length === nodes.length };
}

const nodeLabels = { asset: '读一份资料', tool: '使用工具', template: '整理文字', flow: '运行子流程' };

export function canInsertStep(nodes, edges) {
  const outputs = nodes.filter((node) => node.type === 'output');
  return outputs.length === 1 && !nodes.some((node) => node.type === 'condition') &&
    !edges.some((edge) => edge.source === outputs[0].id) && orderedSteps(nodes, edges).valid;
}

export function removeFlowNode(graph, id, edgeId) {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node) return { graph, detached: [] };
  const inbound = graph.edges.filter((edge) => edge.target === id);
  const outbound = graph.edges.filter((edge) => edge.source === id);
  const edges = graph.edges.filter((edge) => edge.source !== id && edge.target !== id);
  const from = inbound[0];
  const to = outbound[0];
  const reconnect = node.type !== 'condition' && inbound.length === 1 && outbound.length === 1;
  if (reconnect && !edges.some((edge) => edge.source === from.source && edge.target === to.target &&
    edge.sourceHandle === from.sourceHandle)) {
    edges.push({ id: edgeId, source: from.source, target: to.target, sourceHandle: from.sourceHandle, targetHandle: to.targetHandle });
  }
  const nodes = graph.nodes.filter((item) => item.id !== id).map((item) =>
    item.type === 'output' && outbound.some((edge) => edge.target === item.id) && item.config.value === '{{nodes.' + id + '}}'
      ? { ...item, config: { ...item.config, value: reconnect ? '{{nodes.' + from.source + '}}' : '{{previous}}' } }
      : item);
  const detached = nodes.filter((item) => item.type !== 'output' && outbound.some((edge) => edge.target === item.id) &&
    !edges.some((edge) => edge.target === item.id)).map((item) => item.title);
  return { graph: { ...graph, nodes, edges }, detached };
}

export function insertStep(graph, { type, source, asset, flow, id }) {
  if (!canInsertStep(graph.nodes, graph.edges) || !Object.hasOwn(nodeLabels, type)) {
    throw new Error('这条流程的多个出口或分支需要在画布上编辑。');
  }
  const previous = graph.nodes.find((node) => node.id === source);
  if (source && (!previous || previous.type === 'output')) throw new Error('请选择一个有效的前置步骤。');
  if (graph.nodes.some((node) => node.id === id)) throw new Error('步骤标识重复。');

  const output = graph.nodes.find((node) => node.type === 'output');
  const right = graph.nodes.reduce((x, node) => Math.max(x, node.position.x), 0);
  const value = previous ? '{{nodes.' + previous.id + '}}' : '';
  if (type === 'flow' && (!flow?.id || flow.id === graph.id)) throw new Error('请选择可用的子流程。');
  const config = type === 'tool' ? { assetId: asset?.id || '', args: { value } } :
    type === 'asset' ? { assetId: asset?.id || '', path: '', format: 'text' } :
      type === 'flow' ? { flowId: flow.id, inputs: previous ? value : {} } : { text: value };
  const added = { id, type, title: asset?.name || flow?.name || nodeLabels[type], position: { x: right + 245, y: output.position.y }, config };
  const nodes = graph.nodes.map((node) => node.id === output.id ?
    { ...node, position: { ...node.position, x: right + 490 }, config: { ...node.config, value: '{{nodes.' + id + '}}' } } : node);
  const edges = [...graph.edges, { id: id + '_output', source: id, target: output.id, sourceHandle: 'out', targetHandle: 'in' }];
  if (previous) edges.push({ id: id + '_input', source: previous.id, target: id, sourceHandle: 'out', targetHandle: 'in' });
  return { ...graph, nodes: [...nodes, added], edges };
}
