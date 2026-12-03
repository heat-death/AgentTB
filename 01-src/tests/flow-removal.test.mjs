import assert from 'node:assert/strict';
import test from 'node:test';
import { removeFlowNode } from '../shared/steps.mjs';

const node = (id, type, config = {}) => ({ id, title: id, type, config });
const edge = (source, target, sourceHandle = 'out') => ({ id: source + '-' + target, source, target, sourceHandle, targetHandle: 'in' });

test('remove a middle node and keep the prior branch handle and simple output binding', () => {
  const graph = {
    nodes: [node('choose', 'condition'), node('step', 'template'), node('result', 'output', { value: '{{nodes.step}}' })],
    edges: [edge('choose', 'step', 'positive'), edge('step', 'result')],
  };
  const removed = removeFlowNode(graph, 'step', 'replacement');
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(removed.detached, []);
  assert.deepEqual(removed.graph.nodes.map(({ id }) => id), ['choose', 'result']);
  assert.equal(removed.graph.nodes.at(-1).config.value, '{{nodes.choose}}');
  assert.deepEqual(removed.graph.edges, [{ ...edge('choose', 'result', 'positive'), id: 'replacement' }]);
});

test('deleting a condition keeps unrelated edges and reports dependent nodes that now start alone', () => {
  const graph = {
    nodes: [node('input', 'input'), node('choose', 'condition'), node('first', 'tool'), node('second', 'tool')],
    edges: [edge('input', 'choose'), edge('choose', 'first', 'true'),
      edge('choose', 'second', 'false'), edge('input', 'second')],
  };
  const removed = removeFlowNode(graph, 'choose', 'unused');
  assert.deepEqual(removed.detached, ['first']);
  assert.deepEqual(removed.graph.edges, [edge('input', 'second')]);
  assert.deepEqual(removeFlowNode(graph, 'unknown', 'unused'), { graph, detached: [] });
});
