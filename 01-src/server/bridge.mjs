import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { VERSION } from '../shared/catalog.mjs';
import { connect } from './client.mjs';
import { AUTHORING_HINT } from './authoring.mjs';

import { definitions } from './tool-definitions.mjs';
import { normalizeTools } from './tool-schema.mjs';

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
        result = { tools: normalizeTools([...catalog.tools, ...definitions]) };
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
