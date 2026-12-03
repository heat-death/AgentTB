import React, { useLayoutEffect, useRef } from 'react';
import { NODE_TYPES } from '../shared/catalog.mjs';

const COLORS = {
  teal: '#d6d6dd', blue: '#a7a8b3', lime: '#f1f1f5', sand: '#bfc0c8', rose: '#b1b2bb',
  model: '#7dd7ee', harness: '#a9c5f1', automation: '#d1dbee',
};

export function nodeColor(kind) {
  return COLORS[NODE_TYPES[kind]?.tone] ?? '#b2b2bc';
}

function paint(canvas, graph) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height || !graph?.nodes.length) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  const nodeWidth = 188;
  const nodeHeight = 98;
  const left = Math.min(...graph.nodes.map((node) => node.x));
  const top = Math.min(...graph.nodes.map((node) => node.y));
  const spanX = Math.max(...graph.nodes.map((node) => node.x)) + nodeWidth - left;
  const spanY = Math.max(...graph.nodes.map((node) => node.y)) + nodeHeight - top;
  const inset = Math.min(18, width / 10, height / 10);
  const scale = Math.min(0.5, (width - 2 * inset) / spanX, (height - 2 * inset) / spanY);
  const originX = (width - scale * spanX) / 2;
  const originY = (height - scale * spanY) / 2;
  const w = nodeWidth * scale;
  const h = nodeHeight * scale;
  const byId = new Map(graph.nodes.map((node) => [node.id, {
    x: originX + (node.x - left) * scale, y: originY + (node.y - top) * scale, type: node.type,
  }]));

  ctx.lineWidth = Math.max(0.75, scale * 3.1);
  for (const edge of graph.edges) {
    const from = byId.get(edge.source);
    const to = byId.get(edge.target);
    if (!from || !to) continue;
    const x = from.x + w;
    const y = from.y + h * (edge.sourceHandle === 'false' ? 0.72 : edge.sourceHandle === 'true' ? 0.36 : 0.52);
    const endY = to.y + h * 0.52;
    const reach = Math.max(w * 0.25, Math.abs(to.x - x) * 0.45);
    ctx.strokeStyle = edge.sourceHandle === 'false' ? '#858691' : '#b4b4bd';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + reach, y, to.x - reach, endY, to.x, endY);
    ctx.stroke();
  }
  for (const node of byId.values()) {
    const tint = nodeColor(node.type);
    ctx.fillStyle = '#2f3036';
    ctx.strokeStyle = '#626470';
    ctx.beginPath();
    ctx.roundRect(node.x, node.y, w, h, Math.min(5, h / 5));
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = tint;
    ctx.fillRect(node.x + w * 0.12, node.y + h * 0.22, w * 0.16, h * 0.23);
    ctx.fillStyle = '#dedee4';
    ctx.fillRect(node.x + w * 0.34, node.y + h * 0.27, w * 0.46, Math.max(1, h * 0.08));
    ctx.fillStyle = '#93949f';
    ctx.fillRect(node.x + w * 0.13, node.y + h * 0.66, w * 0.47, Math.max(1, h * 0.06));
  }
}

export function FlowPreview({ flow }) {
  const canvas = useRef(null);
  const preview = flow.preview;
  useLayoutEffect(() => {
    if (!canvas.current || !preview?.nodes.length) return;
    const element = canvas.current;
    const update = () => paint(element, preview);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [preview]);
  if (!preview?.nodes.length) return <span className="empty-graph-preview">尚无节点</span>;
  return <canvas ref={canvas} className="flow-preview" role="img"
    aria-label={flow.name + '，' + flow.nodeCount + ' 个节点，' + flow.edgeCount + ' 条连线'} />;
}
