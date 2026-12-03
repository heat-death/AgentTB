import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { VERSION } from '../shared/catalog.mjs';
import { connect } from './client.mjs';
import { AUTHORING_HINT } from './authoring.mjs';

const string = (description) => ({ type: 'string', description });
const id = string('AgentTB 条目标识');
function tool(name, description, properties = {}, required = []) {
  return { name: 'agenttb_' + name, description, ...(name==='catalog' && {annotations:{readOnlyHint:true,openWorldHint:false}}), inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}
const definitions = [
  tool('catalog', '本地工具箱目录。空参浏览大类，按 group、shelf、purpose 逐层缩小范围。有明确任务用 q 直接找候选，ids 比较最多五项，再读或调用选中的工具。', {
    group:string('大类 ID'), shelf:string('小类 ID'), purpose:string('用途 ID'), q:string('任务或关键词'),
    ids:{type:'array',items:{type:'string'},minItems:1,maxItems:5}, excerpts:{type:'boolean',description:'比较时读取每项最多 400 字符正文'}, project:string('可选的项目绝对路径，核对此项目已登记的安装'), items:{type:'boolean'},
    limit:{type:'integer',minimum:1,maximum:32}, offset:{type:'integer',minimum:0},
  }),
  tool('find_assets', '紧凑分页查找获授权的工具。execution 表示有执行入口，review 表示待授权。按需用 get_asset 或 read_asset。', {
    q: string('工具名、用途、源码仓库或关键词'), type: string('工具类型'), shelf: string('标准或自定义小类标识'), purpose: string('用途标识'), host: string('已核实的宿主名称'), usage: { enum: ['independent', 'dependent', 'unknown'] },
    limit: { type: 'integer', minimum: 1, maximum: 64 }, offset: { type: 'integer', minimum: 0 },
  }),
  tool('search_assets', '按关键词、类型或用途搜索本地 AgentTB 工具与资产。', { q: string('关键词'), type: string('类型，例如 skill、shot、script 或 mcp'), shelf: string('小类标识'), purpose: string('用途，例如 video 或 office'), usage: { enum: ['independent', 'dependent', 'unknown'] } }),
  tool('get_asset', '查看一个本地资产的元数据与可读取文件。', { id }, ['id']),
  tool('download_asset', '将授权的 GitHub 引用下载到 AgentTB，并返回可读取的文件列表。', { id }, ['id']),
  tool('install_asset', '将经授权的标准 Skill 安装到当前接入软件的原生 Skill 目录。', { id }, ['id']),
  tool('read_asset', '读取一个授权资产的文本、JSON 或文件路径。', { id, path: string('相对文件路径，可省略'), format: { enum: ['text', 'json', 'path'] } }, ['id']),
  tool('import_github', '从公开 GitHub 导入到所属客户端的库，或保存按需下载的版本引用。', {
    url: string('GitHub 仓库、文件、子目录或 Release 下载地址'),
    type: string('可选资产类型'), mode: { enum: ['download', 'reference'] }, ref: string('分支、标签或提交'),
  }, ['url']),
  tool('workflow_design', '读取当前版本的工作流编写规则、节点、端口、数据引用和可保存示例。自然语言设计工作流时先调用。'),
  tool('propose_tool', '把缺少的能力提交为独立 Node.js 脚本。仅检查语法，库所有者授权后才执行。返回可接入流程的工具 ID。', {
    name: string('工具名称'), description: string('具体用途、接收字段和返回字段'),
    code: string('tool.mjs 源码，标准输入读取 JSON 对象，标准输出写一个结果'),
    purposes: { type: 'array', items: { type: 'string' }, maxItems: 12 },
    exampleArgs: { type: 'object', description: '用于人工检查和试跑的非敏感示例' },
  }, ['name', 'description', 'code']),
  tool('revise_tool', '修订本客户端尚未获执行授权的脚本，保留工具 ID。先读取当前修订号。', {
    id, revision: { type: 'integer', minimum: 1 }, code: string('完整 tool.mjs 源码'),
    description: string('更新后的参数与产出说明'), exampleArgs: { type: 'object' },
  }, ['id', 'revision', 'code']),
  tool('list_memory_books','列出当前客户端有权访问的结构化记忆库和知识库，canWrite 表示可沉淀新条目。'),
  tool('find_memories','在指定库查询记忆和文档，按需分页读取正文。',{id,q:string('关键词'),kind:string('类别'),author:string('作者标识'),offset:{type:'integer'},limit:{type:'integer'}},['id']),
  tool('read_memory','按库和条目标识取得获授权的正文，nextOffset 用于分页读取长文。',{id,entryId:string('条目标识'),offset:{type:'integer'},limit:{type:'integer'}},['id','entryId']),
  tool('append_memory','在获准写入的库记录工作记忆。作者来自当前身份，requestId 用于重试去重。',{id,title:string('标题'),body:string('正文'),kind:{enum:['事实','决策','偏好','交接','笔记']},context:string('项目或任务'),tags:{type:'array',items:{type:'string'}},requestId:string('可选请求标识')},['id','title','body']),
  tool('list_profiles', '列出当前客户端可访问的 Agent 角色配置。'),
  tool('profile_context', '读取角色引用的 Soul、规则、提示词和工具，按关键词分页查询授权记忆。按 ID 单独读取需要的正文。', {
    id, q: string('记忆关键词'), limit: { type: 'integer', minimum: 1, maximum: 64 },
    offset: { type: 'integer', minimum: 0 },
  }, ['id']),
  tool('list_flows', '列出当前客户端可编辑和调用的工作流。'),
  tool('get_flow', '读取工作流图及当前版本。', { id }, ['id']),
  tool('save_flow', '新建工作流或保存全图。编辑已有流程时提交 get_flow 返回的 revision。', {
    graph: { type: 'object', description: 'name、description、purposes、nodes、edges；更新时另含 id 和 revision' },
  }, ['graph']),
  tool('validate_flow', '验证节点和连线是否有效，并列出资产引用缺口。', { graph: { type: 'object' } }, ['graph']),
  tool('run_flow', '立即排队执行已保存的流程，获得 run ID。使用 get_run 获取进度。', {
    id, inputs: { type: 'object' },
  }, ['id']),
  tool('get_run', '查询流程执行状态、节点结果和产出。', { id }, ['id']),
  tool('run_tool', '执行库内已启用且受授权的本地工具、MCP 或 API。', { id, project:string('有项目依赖时传已登记的项目绝对路径'), args: { type: 'object' } }, ['id']),
];

function shortResult(value, compact = false) {
  const representation = compact ? JSON.stringify(value) : JSON.stringify(value, null, 2);
  if (representation.length > 350_000) {
    return { content: [{ type: 'text', text: '结果过大，请缩小查询范围或指定一个文件。' }], isError: true };
  }
  return compact ? { content: [{ type: 'text', text: representation }] } :
    { content: [{ type: 'text', text: representation }], structuredContent: { result: value } };
}

const flags = parseArgs({
  options: { data: { type: 'string' }, client: { type: 'string' }, key: { type: 'string' } },
}).values;
let apiPromise;
function api(...args) {
  if (!flags.client) return Promise.reject(new Error('请使用 AgentTB 为此 Harness 生成的接入配置。'));
  apiPromise ??= connect({ ...flags, key: flags.key || process.env.AGENTTB_CLIENT_KEY });
  return apiPromise.then((request) => request(...args)).catch((error) => {
    if (error instanceof TypeError || ['not_running', 'authentication_required'].includes(error.code)) apiPromise = undefined;
    throw error;
  });
}
const encoded = (value) => encodeURIComponent(value);

function filesPreview(value) {
  if (value.files.length <= 120) return value;
  return { ...value, files: value.files.slice(0, 120), fileCount: value.files.length };
}

async function call(name, params) {
  if (name.startsWith('use_') || name.startsWith('usex_')) return api('POST', '/api/direct-tools/' + encoded(name), params);
  const key = name.replace(/^agenttb_/, '');
  const asset = '/api/assets/' + encoded(params.id);
  const flow = '/api/flows/' + encoded(params.id);
  switch (key) {
    case 'catalog': return api('POST','/api/catalog',params);
    case 'find_assets': return api('GET', '/api/discover?' + new URLSearchParams(Object.entries(params)
      .filter(([, value]) => ['string', 'number'].includes(typeof value))));
    case 'search_assets': return api('GET', '/api/assets?' + new URLSearchParams(Object.entries(params).filter(([, v]) => typeof v === 'string')));
    case 'get_asset': return filesPreview({ asset: await api('GET', asset), files: await api('GET', asset + '/files') });
    case 'download_asset': return filesPreview(await api('POST', asset + '/download', {}));
    case 'install_asset': return api('POST', asset + '/install', {});
    case 'read_asset': return api('POST', asset + '/read', { path: params.path, format: params.format });
    case 'import_github': return api('POST', '/api/import/github', params);
    case 'workflow_design': return api('GET', '/api/authoring');
    case 'propose_tool': return api('POST', '/api/assets/proposals', params);
    case 'revise_tool': return api('PUT', asset + '/proposal', params);
    case 'list_memory_books': return api('GET','/api/books');
    case 'find_memories': return api('GET','/api/books/'+encoded(params.id)+'/entries?'+new URLSearchParams(Object.entries(params).filter(([key])=>['q','kind','author','offset','limit'].includes(key))));
    case 'read_memory': return api('GET','/api/books/'+encoded(params.id)+'/entries/'+encoded(params.entryId)+'?'+new URLSearchParams(Object.entries(params).filter(([key])=>['offset','limit'].includes(key))));
    case 'append_memory': return api('POST','/api/books/'+encoded(params.id)+'/entries',params);
    case 'list_profiles': return api('GET', '/api/profiles');
    case 'profile_context': {
      const filters = new URLSearchParams(Object.entries(params).filter(([name, value]) =>
        ['q', 'limit', 'offset'].includes(name) && ['string', 'number'].includes(typeof value)));
      return api('GET', '/api/profiles/' + encoded(params.id) + '/context?' + filters);
    }
    case 'list_flows': return api('GET', '/api/flows');
    case 'get_flow': return api('GET', flow);
    case 'save_flow': return params.graph.id ?
      api('PUT', '/api/flows/' + encoded(params.graph.id), params.graph) : api('POST', '/api/flows', params.graph);
    case 'validate_flow': return api('POST', '/api/flows/validate', params.graph);
    case 'run_flow': return api('POST', flow + '/run', { inputs: params.inputs ?? {} });
    case 'get_run': return api('GET', '/api/runs/' + encoded(params.id));
    case 'run_tool': return api('POST', asset + '/run', { args: params.args ?? {},project:params.project });
    default: throw new Error('Unknown tool');
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

let catalogStamp;
let published = '';
let timer;
let checking = false;
async function watchCatalog() {
  if (checking || !catalogStamp) return;
  checking = true;
  try {
    const catalog = await api('GET', '/api/direct-tools?since=' + encoded(catalogStamp));
    catalogStamp = catalog.stamp;
    if (catalog.tools && JSON.stringify(catalog.tools) !== published) {
      published = JSON.stringify(catalog.tools);
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
  } catch { /* A later poll or call reconnects to the local library. */ }
  finally { checking = false; }
}
lines.on('close', () => clearInterval(timer));

async function respond(request) {
  if (request.id === undefined) return;
  let result;
  try {
    switch (request.method) {
      case 'initialize': {
        const desired = request.params?.protocolVersion;
        const protocolVersion = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(desired) ? desired : '2025-11-25';
        result = { protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'AgentTB', version: VERSION }, instructions: AUTHORING_HINT };
        break;
      }
      case 'ping': result = {}; break;
      case 'tools/list': {
        const catalog = await api('GET', '/api/direct-tools');
        catalogStamp = catalog.stamp;
        published = JSON.stringify(catalog.tools);
        timer ??= setInterval(watchCatalog, 4000).unref();
        result = { tools: [...catalog.tools, ...definitions] };
        break;
      }
      case 'tools/call': {
        try {
          const name = request.params?.name ?? '';
          result = shortResult(await call(name, request.params?.arguments ?? {}),
            name === 'agenttb_catalog' || name === 'agenttb_find_assets' || name === 'agenttb_workflow_design');
        } catch (error) {
          result = { isError: true, content: [{ type: 'text', text: JSON.stringify({
            error: error.message, code: error.code, details: error.details,
          }) }] };
        }
        break;
      }
      default: send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }); return;
    }
    send({ jsonrpc: '2.0', id: request.id, result });
  } catch (error) {
    send({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: error.code ? error.message : '无法读取本地工具清单', data: { code: error.code || 'bridge_error' } } });
  }
}

lines.on('line', (line) => {
  try {
    const request = JSON.parse(line);
    if (request && request.jsonrpc === '2.0') void respond(request);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
});
