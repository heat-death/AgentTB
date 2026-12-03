import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const OWNER = { role: 'owner', id: 'local', name: '本地工作台' };

const script = `
import { readFileSync } from 'node:fs';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const title = String(input.title || '未命名项目').trim();
const source = String(input.value || '').split(/\\r?\\n/).map((line) => line.trim());
const shots = source.filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
const markdown = '# ' + title + ' · 分镜清单\\n\\n' + (shots.length ? shots.map((shot, i) => (i + 1) + '. ' + shot).join('\\n') : '1. 选择一个建立场景的镜头。') + '\\n';
console.log(JSON.stringify({ title, count: shots.length || 1, markdown }));
`;

const sampleMcp = `
import { createInterface } from 'node:readline';
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
input.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  if (req.method === 'initialize') {
    send(req.id, { protocolVersion: req.params?.protocolVersion || '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'agenttb-text', version: '0.1.0' } });
  } else if (req.method === 'tools/list') {
    send(req.id, { tools: [{ name: 'summarize_lines', description: 'Count lines and show the first three', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] });
  } else if (req.method === 'tools/call' && req.params?.name === 'summarize_lines') {
    const lines = String(req.params.arguments?.text || '').split(/\\r?\\n/).map((line) => line.trim()).filter(Boolean);
    send(req.id, { content: [{ type: 'text', text: lines.slice(0, 3).join('\\n') }], structuredContent: { lines: lines.length, excerpt: lines.slice(0, 3) } });
  } else {
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,error:{code:-32601,message:'Unknown method'}}) + '\\n');
  }
});
`;

const SAMPLE_ITEMS = [
  {
    id: 'builtin_runtime_node', name: 'Node.js 引擎', type: 'engine',
    description: '使用 AgentTB 随附的 Node.js 执行本地脚本。',
    file: 'README.md', content: '# Node.js 引擎\n\n使用随程序提供的 Node.js 运行时。在工具详情测试可看到实际版本。',
    runner: { kind: 'cli', engine: 'node', timeout: 5000, args: ['--version'] },
  },
  {
    id: 'builtin_json', name: 'JSON 格式化', type: 'script', purposes: ['development', 'data'],
    description: '在本机检查 JSON 并统一缩进，可放进工作流。',
    file: 'README.md', content: '# JSON 格式化\n\n输入 `value` 接收 JSON 文本或结构化对象，输出两空格缩进的 JSON 文本。',
    runner: { kind: 'builtin', name: 'json' },
  },
  {
    id: 'builtin_clean', name: '文本清理', type: 'script', purposes: ['office', 'development'],
    description: '修整行尾空白和首尾换行，统一为 UTF-8 文本。',
    file: 'README.md', content: '# 文本清理\n\n输入 `value`，输出规范化的文本。',
    runner: { kind: 'builtin', name: 'normalize' },
  },
  {
    id: 'builtin_text_mcp', name: '文本摘要 MCP', type: 'mcp', purposes: ['office', 'development'],
    description: '启动一个本地 MCP 服务，统计行数并返回开头三行。',
    file: 'summary-mcp.mjs', content: sampleMcp,
    runner: { kind: 'mcp', engine: 'node', entry: 'summary-mcp.mjs', args: [], tool: 'summarize_lines', timeout: 10_000 },
  },
  {
    id: 'notes_prompt', name: '会议记录提炼', type: 'prompt',
    description: '从原始记录中提取决定、行动项、负责人和截止日期。',
    purposes: ['office', 'knowledge'], file: '会议记录提炼.md',
    content: '# 会议记录提炼\n\n从输入的会议记录中整理 **决定**、**行动项** 和 **待核对事项**。逐项标明发言人或依据。将未明确的负责人和日期写为待补充。\n\n## 输入\n\n{{input.transcript}}',
  },
  {
    id: 'office_template', name: '周报模板', type: 'template', purposes: ['office', 'business'],
    description: '一份包含进展、证据、风险与下周安排的工作周报。',
    file: '周报.md', content: '# 工作周报\n\n## 本周进展\n\n- 事项、结果和证据\n\n## 风险与依赖\n\n- 问题、影响、下一步\n\n## 下周安排\n\n- 目标、负责人、日期',
  },
  {
    id: 'story_motion', name: '字幕节拍预设', type: 'motion', purposes: ['video'],
    description: '保留淡入、停留和淡出时间，用于整理字幕动画参数。',
    file: 'captions.json', content: JSON.stringify({ label: '字幕节拍', fps: 30, fadeInFrames: 6, minimumHoldFrames: 24, fadeOutFrames: 4 }, null, 2),
  },
  {
    id: 'story_cli', name: '分镜清单生成器', type: 'script',
    description: '读取镜头建议，运行本地脚本生成编号 Markdown 清单。',
    purposes: ['video'], file: 'storyboard.mjs', content: script, dependencies: ['builtin_runtime_node'],
    runner: { kind: 'cli', engine: 'node', entry: 'storyboard.mjs', args: [], timeout: 10_000 },
  },
  {
    id: 'story_shot', name: '工作台开场镜头', type: 'shot',
    description: '从环境全景推进到主体特写，适合产品演示开场。',
    purposes: ['video'], file: '工作台开场.md', cover: 'preview.webp',
    content: '# 工作台开场镜头\n\n用途：产品演示开场。画幅：16:9。建议时长：5 秒。\n\n- 远景 · 交代工作台、环境与主体的位置。\n- 推进 · 沿主体方向缓慢接近，保持重心。\n- 特写 · 停在一个突出材质或功能的细节上。\n\n参数可以按镜头节奏和配音时长调整。\n',
  },
  {
    id: 'story_skill', name: '分镜策划', type: 'skill',
    description: '把产品演示的目标拆成可拍摄、可核对的镜头列表。',
    purposes: ['video'], file: 'SKILL.md',
    content: '---\nname: storyboard-planning\ndescription: 为产品演示拟定可执行的分镜。\n---\n\n# 分镜策划\n\n1. 确认观众需要在每段看到的具体功能。\n2. 选择景别、运镜、画幅与建议时长。\n3. 将选定镜头和素材来源写入清单。\n4. 核对画面与叙述是否同步。\n',
  },
];

export async function seedLibrary(store, catalog, flows, publicRoot) {
  if (store.get('settings', 'initialized')) return;
  for (const item of SAMPLE_ITEMS) {
    if (store.get('asset', item.id)) continue;
    const pkg = catalog.createPackage(item.name, { kind: 'seed' }, 'copy', { type: item.type });
    const files = [[item.file, Buffer.from(item.content, 'utf8')]];
    let cover = '';
    if (item.cover) {
      try {
        files.push([item.cover, await readFile(join(publicRoot, 'assets', 'workbench.webp'))]);
        cover = item.cover;
      } catch {}
    }
    await catalog.savePackage(pkg, files, [{ ...item, cover }], OWNER, { id: item.id, runner: item.runner, trusted: Boolean(item.runner), quiet: true });
    if (item.dependencies) {
      const asset = store.get('asset', item.id);
      asset.dependencies = item.dependencies;
      store.put('asset', item.id, asset);
    }
  }

  if (!store.get('flow', 'storyboard_demo')) {
    flows.save({
      name: '离线分镜清单', description: '读取镜头配方，调用本地脚本，保存一份可直接修改的分镜清单。',
      purposes: ['video'], source: 'seed',
      nodes: [
        { id: 'project', type: 'input', title: '项目资料', position: { x: 20, y: 90 }, config: { value: { title: '产品演示' } } },
        { id: 'shot', type: 'asset', title: '读取开场镜头', position: { x: 20, y: 280 }, config: { assetId: 'story_shot', format: 'text' } },
        { id: 'generate', type: 'tool', title: '生成分镜清单', position: { x: 300, y: 165 }, config: {
          assetId: 'story_cli', args: { title: '{{nodes.project.title}}', value: '{{nodes.shot}}' },
        } },
        { id: 'save', type: 'output', title: '保存 Markdown', position: { x: 585, y: 165 }, config: {
          value: '{{nodes.generate.markdown}}', file: '分镜清单.md',
        } },
      ],
      edges: [
        { id: 'project_generate', source: 'project', target: 'generate' },
        { id: 'shot_generate', source: 'shot', target: 'generate' },
        { id: 'generate_save', source: 'generate', target: 'save' },
      ],
    }, OWNER, { quiet: true, id: 'storyboard_demo' });
  }
  store.put('settings', 'initialized', { version: 1 });
}
