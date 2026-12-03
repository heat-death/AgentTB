import { execFile } from 'node:child_process';
import { CONDITION_BRANCH_LIMIT, CONDITION_RULES, NODE_TYPES, defaultNodeConfig } from '../shared/catalog.mjs';
import { AppError, insist, record } from './errors.mjs';

export const SCRIPT_FILE = 'tool.mjs';
export const MAX_SCRIPT_BYTES = 64 * 1024;

export const AUTHORING_HINT = '需要本地工具或资料时可直接使用合适的已授权工具。选型不明确或用户点名 @AgentTB 时用 agenttb_catalog，q 找候选，ids 比较，空参浏览。设计 AgentTB 工作流时先调用 agenttb_workflow_design，按需查询工具和子流程，再校验与保存。缺少处理能力时可提交 Node.js 脚本，库所有者授权后方可执行。接续角色工作时可用 agenttb_list_profiles 和 agenttb_profile_context 查询授权范围内的规则和记忆。通过 agenttb_list_memory_books 查找资料库，agenttb_find_memories 查阅条目，向可写库用 agenttb_append_memory 沉淀工作决策。';

const nodeUsage = {
  input: 'value 是默认输入。运行时传入的同名属性会覆盖默认值。',
  template: 'text 支持引用上游数据。',
  asset: '选择可读的 assetId。format 为 text、json 或 path，path 可省略。',
  tool: '选择有执行入口的 assetId。args 可引用上游结果。',
  condition: '单条件使用 value、operator、compare，端口为 true 和 false。多条件使用 branches，按顺序匹配，未匹配走 false。',
  flow: 'flowId 指向 Tools Use Flow。inputs 是传入值，version 可以锁定子流程修订。',
  output: 'value 收集结果。file 可填运行产物的相对文件名。',
  model: '选择库内已授权的 Chat Completions API assetId，并填写 model 和 prompt。',
  harness: '填写已登记的 hostId 和 prompt。普通客户端只可向自己的 Harness 派发。',
  automation: '填写可执行的自动化、脚本或 API assetId。mode 为 trigger 时作为定时入口，定时由所有者配置。',
};

export function authoringGuide(actor) {
  return {
    version: 1,
    client: { id: actor.id, role: actor.role },
    workflowKinds: { tools: '复用一组工具步骤', workflow: '编排模型、Harness、自动化和 Tools Use Flow' },
    graph: {
      fields: ['name', 'kind', 'description', 'purposes', 'nodes', 'edges'],
      edit: '先读取已有图，使用其 id 和 revision 保存全图。保存不触发运行。',
      node: { id: 'step', type: 'template', title: '整理', position: { x: 310, y: 120 }, config: { text: '{{previous.text}}' } },
      edge: { id: 'next', source: 'step', target: 'output', sourceHandle: 'out', targetHandle: 'in' },
      rules: '节点与边的 ID 使用英文字母、数字、下划线或短横线并保持唯一。流程是有向无环图。输入和定时入口没有入边，输出没有出边。',
      references: {
        '{{input.text}}': '本次运行传入的字段',
        '{{previous.text}}': '最后一条有效入边上的节点输出',
        '{{nodes.step.text}}': '指定节点的结果字段，Agent Workflow 只访问连通的上游',
        '{{incoming.step.text}}': '直属前驱结果，可用于分支汇合',
      },
      condition: {
        operators: Object.keys(CONDITION_RULES), limit: CONDITION_BRANCH_LIMIT,
        example: { value: '{{previous.count}}', branches: [{ id: 'large', label: '批量', operator: 'at_least', compare: 10 }] },
        ports: ['large', 'false'],
      },
      nodes: Object.entries(NODE_TYPES).map(([type, node]) => ({
        type, label: node.label, ...(node.workflowOnly ? { workflowOnly: true } : {}),
        config: defaultNodeConfig(type), use: nodeUsage[type],
      })),
    },
    starter: {
      name: '整理输入', kind: 'tools',
      nodes: [
        { id: 'input', type: 'input', title: '输入', position: { x: 40, y: 120 }, config: { value: { text: '' } } },
        { id: 'output', type: 'output', title: '结果', position: { x: 330, y: 120 }, config: { value: '{{previous.text}}' } },
      ],
      edges: [{ id: 'finish', source: 'input', target: 'output', sourceHandle: 'out', targetHandle: 'in' }],
    },
    tools: {
      discover: ['agenttb_find_assets', 'agenttb_get_asset', 'agenttb_list_flows', 'agenttb_get_flow'],
      propose: 'agenttb_propose_tool',
      revise: 'agenttb_revise_tool',
      validate: 'agenttb_validate_flow', save: 'agenttb_save_flow', test: ['agenttb_run_flow', 'agenttb_get_run'],
      script: {
        entry: SCRIPT_FILE, maxBytes: MAX_SCRIPT_BYTES,
        input: '从 stdin 读一个 JSON 对象，stdout 写一个 JSON 结果。',
        review: '提案只做语法检查。作者可修订尚未授权的版本，库所有者在工具详情看代码并授权。',
        example: {
          name: '去除首尾空格', description: '接收 text，返回去除首尾空格的 text。',
          exampleArgs: { text: ' 样例 ' },
          code: "let input = '';\nfor await (const chunk of process.stdin) input += chunk;\nconst { text } = JSON.parse(input);\nprocess.stdout.write(JSON.stringify({ text: String(text ?? '').trim() }));",
        },
      },
    },
  };
}

export function exampleArguments(value) {
  insist(record(value) && Buffer.byteLength(JSON.stringify(value)) <= 8192,
    '调用示例须为不超过 8 KB 的 JSON 对象', 422, 'tool_example');
  return value;
}

export async function checkedScript(code) {
  insist(typeof code === 'string' && code.trim(), '请提交 Node.js 源码', 422, 'script_required');
  insist(Buffer.byteLength(code) <= MAX_SCRIPT_BYTES, '工具源码不能超过 64 KB', 413, 'script_limit');

  await new Promise((resolve, reject) => {
    const env = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const child = execFile(process.execPath, ['--input-type=module', '--check'], {
      timeout: 5000, maxBuffer: 128 * 1024, windowsHide: true, env,
    }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const syntax = /^SyntaxError: (.+)$/m.exec(stderr);
      if (!syntax) return reject(new AppError('本机 Node.js 语法检查失败', 503, 'script_check'));
      const line = /^\[stdin\]:(\d+)/m.exec(stderr);
      return reject(new AppError('脚本存在语法错误', 422, 'script_syntax', {
        ...(line && { line: Number(line[1]) }), message: syntax[1].slice(0, 180),
      }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(code, 'utf8');
  });
  return code;
}