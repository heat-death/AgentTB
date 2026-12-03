import { posix } from 'node:path';

const SOFTWARE_FILES = new Set(['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml']);
const ext = (key) => posix.extname(key).toLowerCase();
const rootOf = (key) => posix.dirname(key) === '.' ? '' : posix.dirname(key);
const stem = (name) => posix.basename(name, posix.extname(name));
const readable = (key) => stem(key).replace(/[_-]+/g, ' ').trim();

export function guessedType(path) {
  const name = posix.basename(path).toLowerCase();
  if (name === 'skill.md') return 'skill';
  if (['mcp.json', '.mcp.json', 'mcp_config.json', 'claude_desktop_config.json'].includes(name)) return 'mcp';
  if (name === 'plugin.json') return 'plugin';
  if (name === 'hooks.json') return 'hook';
  if (/(?:^|\/)commands\/[^/]+\.md$/i.test(path)) return 'command';
  if (['agents.md', 'claude.md', 'gemini.md', '.cursorrules'].includes(name)) return 'rule';
  if (/\.flow\.json$/u.test(name)) return 'workflow';
  if (/openapi|swagger/.test(name) && ['.json', '.yaml', '.yml'].includes(ext(name))) return 'api';
  if (SOFTWARE_FILES.has(name)) return 'library';
  if (['.wav', '.mp3', '.ogg', '.flac', '.m4a'].includes(ext(name))) return 'audio';
  if (['.png', '.jpeg', '.jpg', '.webp', '.mp4', '.mov', '.webm', '.gif', '.svg'].includes(ext(name))) return 'media';
  if (['.ttf', '.otf', '.woff', '.woff2', '.ico'].includes(ext(name))) return 'font';
  if (['.blend', '.obj', '.fbx', '.glb', '.gltf', '.stl', '.usd'].includes(ext(name))) return 'model3d';
  if (['.safetensors', '.gguf', '.onnx', '.ckpt'].includes(ext(name))) return 'model';
  if (['.exe', '.msi'].includes(ext(name))) return 'engine';
  if (['.ps1', '.py', '.js', '.mjs', '.cjs', '.sh', '.cmd', '.bat'].includes(ext(name))) return 'script';
  if (['.csv', '.tsv', '.parquet', '.jsonl'].includes(ext(name))) return 'dataset';
  if (['.docx', '.pptx', '.xlsx', '.ott', '.dotx'].includes(ext(name))) return 'template';
  return 'knowledge';
}

function galleryPosters(paths) {
  const result = new Map();
  for (const key of paths) {
    if (/\/(?:poster|posters|thumbnails)\//i.test(key) && ['.jpg', '.png', '.webp', '.jpeg'].includes(ext(key))) {
      result.set(stem(key).toLowerCase(), key);
    }
  }
  return result;
}

function metadataFromText(value) {
  const first = value.replace(/^\uFEFF/, '').split(/\r?\n/, 125);
  const fields = {};
  if (first[0] === '---') {
    for (const line of first.slice(1)) {
      if (line === '---') break;
      const match = /^([^:\s][^:]{0,30}):\s*(.*)$/.exec(line);
      if (match) fields[match[1]] = match[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  return {
    name: fields.title || fields.name || first.find((line) => /^# [^#]/.test(line))?.slice(2).trim() || '',
    description: fields.description || fields['一句话'] || fields['适用'] || '',
  };
}

export async function discover(fileList, context) {
  const { name, type = '', keepOnly = false, readText, defaultDescription = '' } = context;
  const paths = fileList.map((entry) => typeof entry === 'string' ? entry : entry.path);
  const found = [];
  const poster = galleryPosters(paths);
  const add = (kind, file, options = {}) => found.push({ type: kind, file, scope: rootOf(file), ...options });
  if (!keepOnly && !type) {
    for (const key of paths) {
      const lower = key.toLowerCase();
      if (/(?:^|\/)(?:tests?|fixtures?|examples?|references)\//.test(lower)) continue;
      const name = posix.basename(lower);
      if (name === 'skill.md') add('skill', key);
      else if (name === 'plugin.json') {
        const folder = rootOf(key);
        const scope = /(?:^|\/)\.(claude|codex|cursor)-plugin$/i.test(folder) ? rootOf(folder) : folder;
        add('plugin', key, { scope });
      } else if (guessedType(name) === 'mcp' && !/(?:example|docs|test|fixture)/i.test(lower)) add('mcp', key);
      else if (name === 'hooks.json') add('hook', key);
      else if (guessedType(key) === 'command') add('command', key);
      else if (/(?:^|\/)gallery\/source\/[^/]+\.md$/i.test(lower) || /(?:^|\/)(?:shot-cards|shots)\/[^/]+\.md$/i.test(lower)) {
        add('shot', key, { cover: poster.get(stem(key).toLowerCase()) ?? '' });
      } else if (/\.flow\.json$/.test(lower)) add('workflow', key);
      else if (/^openapi\.(json|yaml|yml)$/i.test(name)) add('api', key);
    }
  }
  if (!found.length || context.selection) {
    const main = context.selection ||
      paths.find((key) => key.toLowerCase() === 'skill.md') ||
      paths.find((key) => /^readme\./i.test(key)) ||
      paths.find((key) => /^readme\./i.test(posix.basename(key))) || paths[0] || '';
    if (!found.length) {
      let kind = type || guessedType(main);
      if (!type && kind === 'knowledge' && paths.some((key) => SOFTWARE_FILES.has(key.toLowerCase()))) kind = 'library';
      add(kind, main, { scope: '', name });
    }
  }
  return Promise.all(found.slice(0, 600).map(async (entry) => {
    let info = {};
    if (entry.file && ext(entry.file) === '.md') {
      info = metadataFromText(await readText(entry.file).catch(() => ''));
    } else if (entry.file && ext(entry.file) === '.json' && entry.type === 'mcp') {
      try {
        const manifest = JSON.parse(await readText(entry.file));
        const services = Object.keys(manifest.mcpServers || manifest.mcp_servers || {});
        if (services.length) info.name = services.length === 1 ? services[0] : name + ' MCP';
      } catch { /* An incomplete manifest can still be inspected as a library item. */ }
    }
    const displayName = entry.name || info.name || (entry.type === 'skill' && entry.scope ?
      posix.basename(entry.scope).replaceAll('-', ' ') : readable(entry.file)) || name;
    return {
      ...entry,
      name: displayName,
      description: info.description || defaultDescription,
      discoveryKey: entry.type + ':' + entry.file,
    };
  }));
}
