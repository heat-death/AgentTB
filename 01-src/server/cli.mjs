import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { connect } from './client.mjs';
import { runWorker } from './worker.mjs';
import { VERSION } from '../shared/catalog.mjs';

const options = parseArgs({
  allowPositionals: true,
  options: {
    data: { type: 'string' }, client: { type: 'string' }, key: { type: 'string' }, json: { type: 'string' },
    group: { type: 'string' }, excerpts: { type: 'boolean' }, items: { type: 'boolean' }, type: { type: 'string' }, shelf: { type: 'string' }, purpose: { type: 'string' }, host: { type: 'string' }, usage: { type: 'string' }, limit: { type: 'string' },
    offset: { type: 'string' }, project: { type: 'string' }, 'no-start': { type: 'boolean' }, help: { type: 'boolean' },
    adapter: { type: 'string' }, command: { type: 'string' }, cwd: { type: 'string' }, once: { type: 'boolean' },
  },
});
const [command, ...params] = options.positionals;
const flags = options.values;
const urlId = (value) => encodeURIComponent(value);

async function body(text = flags.json) {
  if (!text) return {};
  return JSON.parse(text.startsWith('@') ? await readFile(text.slice(1), 'utf8') : text);
}

function usage() {
  console.log(`
AgentTB v${VERSION}
  catalog [任务] [--group 大类] [--shelf 小类] [--purpose 用途] [--items] [--limit 数量] [--offset 位置] | compare <ID> [更多ID]
  find [关键词] [--usage independent|dependent|unknown] [--type skill] [--shelf 小类ID] [--purpose video] [--host Codex] [--limit 16] [--offset 0]
  list [关键词] [--type skill] [--purpose video]
  assets <id> | read <id> [相对文件] | tool <id> [--json '{"value":"..."}']
  download <id> | install <id> <宿主>
  share-{codex,claude,deepseek} <id> [--project <目录>] | {codex,claude,deepseek}-share <id> | unshare-{codex,claude,deepseek} <id>
  direct-tools
  create-asset <JSON文件> | update-asset <id> --json @更新.json
  sources | link-upstream <来源ID> <URL> | check-source <来源ID> | scheduler
  import-github <URL> [--type skill]
  memory-books | memories <库ID> [关键词] [--limit 30] [--offset 0] | memory <库ID> <条目ID> | append-memory <库ID> --json @条目.json
  profiles | profile-context <角色ID> [记忆关键词] [--limit 16] [--offset 0]
  workflow-design | flows | flow <id> | validate-flow <JSON文件> | save-flow <JSON文件>
  propose-tool <JSON文件> | revise-tool <id> --json @修订.json （需客户端身份）
  run <id> [--json @inputs.json]
  run-status <id> | status | stop
  worker --client <id> --adapter <codex|claude|hermes|deepseek|custom> --cwd <绝对路径> [--command <本地程序>] [--once]
  Client token: AGENTTB_CLIENT_KEY
  api <METHOD> </api/路径> [--json @请求.json]
Optional flags: --data <Library目录> --client <id> --key <token> --no-start
`.trim());
}

try {
  if (!command || command === 'help' || flags.help) usage();
  else {
    const api = await connect({ ...flags, start: command !== 'worker' && !flags['no-start'], key: flags.key || process.env.AGENTTB_CLIENT_KEY });
    const [id, extra] = params;
    let result;
    switch (command) {
      case 'status': result = await api('GET', '/api/health'); break;
      case 'worker': result = await runWorker(api, flags); break;
      case 'catalog': result = await api('POST','/api/catalog',{q:params.join(' '), group:flags.group,shelf:flags.shelf,purpose:flags.purpose,
        items:flags.items,limit:Number(flags.limit)||undefined,offset:Number(flags.offset)||undefined}); break;
      case 'compare': result = await api('POST','/api/catalog',{ids:params,excerpts:flags.excerpts,project:flags.project}); break;
      case 'find': result = await api('GET', '/api/discover?' + new URLSearchParams({
        q: params.join(' '), type: flags.type ?? '', purpose: flags.purpose ?? '',
        shelf: flags.shelf ?? '', usage: flags.usage ?? '', host: flags.host ?? '', limit: flags.limit ?? '', offset: flags.offset ?? '',
      })); break;
      case 'download': result = await api('POST', '/api/assets/' + urlId(id) + '/download', {}); break;
      case 'install': result = await api('POST', '/api/assets/' + urlId(id) + '/install', { host: extra }); break;
      case 'direct-tools': result = (await api('GET', '/api/direct-tools')).tools; break;
      case 'share-codex': case 'share-claude': case 'share-deepseek':
        result = await api('POST', '/api/assets/' + urlId(id) + '/' + command.slice(6) + '-share', { project: flags.project }); break;
      case 'codex-share': case 'claude-share': case 'deepseek-share':
        result = await api('GET', '/api/assets/' + urlId(id) + '/' + command); break;
      case 'unshare-codex': case 'unshare-claude': case 'unshare-deepseek':
        result = await api('DELETE', '/api/assets/' + urlId(id) + '/' + command.slice(8) + '-share'); break;
      case 'list': result = await api('GET', '/api/assets?' + new URLSearchParams({
        q: params.join(' '), type: flags.type ?? '', purpose: flags.purpose ?? '', shelf: flags.shelf ?? '', usage: flags.usage ?? '',
      })); break;
      case 'assets': result = await api('GET', '/api/assets/' + urlId(id)); break;
      case 'create-asset': result = await api('POST', '/api/assets', await body('@' + id)); break;
      case 'update-asset': result = await api('PATCH', '/api/assets/' + urlId(id), await body()); break;
      case 'sources': result = await api('GET', '/api/sources'); break;
      case 'link-upstream': result = await api('POST', '/api/sources/' + urlId(id) + '/upstream', { url: extra ?? '' }); break;
      case 'check-source': result = await api('POST', '/api/sources/' + urlId(id) + '/check', {}); break;
      case 'scheduler': result = await api('GET', '/api/updates'); break;
      case 'read': result = await api('POST', '/api/assets/' + urlId(id) + '/read', { path: extra }); break;
      case 'tool': result = await api('POST', '/api/assets/' + urlId(id) + '/run', { args: await body(),project:flags.project }); break;
      case 'import-github': result = await api('POST', '/api/import/github', { url: id, type: flags.type }); break;
      case 'workflow-design': result = await api('GET', '/api/authoring'); break;
      case 'validate-flow': result = await api('POST', '/api/flows/validate', await body('@' + id)); break;
      case 'propose-tool': result = await api('POST', '/api/assets/proposals', await body('@' + id)); break;
      case 'revise-tool': result = await api('PUT', '/api/assets/' + urlId(id) + '/proposal', await body()); break;
      case 'memory-books': result=await api('GET','/api/books'); break;
      case 'memories': result=await api('GET','/api/books/'+urlId(id)+'/entries?'+new URLSearchParams({q:params.slice(1).join(' '),limit:flags.limit || '',offset:flags.offset || ''})); break;
      case 'memory': result=await api('GET','/api/books/'+urlId(id)+'/entries/'+urlId(extra)+'?'+new URLSearchParams({offset:flags.offset||'',limit:flags.limit||''})); break;
      case 'append-memory': result=await api('POST','/api/books/'+urlId(id)+'/entries',await body()); break;
      case 'profiles': result = await api('GET', '/api/profiles'); break;
      case 'profile-context': {
        const filters = new URLSearchParams({ q: params.slice(1).join(' ') });
        if (flags.limit !== undefined) filters.set('limit', flags.limit);
        if (flags.offset !== undefined) filters.set('offset', flags.offset);
        result = await api('GET', '/api/profiles/' + urlId(id) + '/context?' + filters);
        break;
      }
      case 'flows': result = await api('GET', '/api/flows'); break;
      case 'flow': result = await api('GET', '/api/flows/' + urlId(id)); break;
      case 'save-flow': {
        const graph = await body('@' + id);
        result = graph.id ? await api('PUT', '/api/flows/' + urlId(graph.id), graph) : await api('POST', '/api/flows', graph);
        break;
      }
      case 'run': result = await api('POST', '/api/flows/' + urlId(id) + '/run', { inputs: await body() }); break;
      case 'run-status': result = await api('GET', '/api/runs/' + urlId(id)); break;
      case 'stop': result = await api('POST', '/api/shutdown', {}); break;
      case 'api': result = await api(id.toUpperCase(), extra, flags.json ? await body() : undefined); break;
      default: throw new Error('未知命令，运行 help 查看帮助。');
    }
    console.log(command === 'find' ? JSON.stringify(result) : JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.message, code: error.code, details: error.details }));
  process.exitCode = 1;
}
