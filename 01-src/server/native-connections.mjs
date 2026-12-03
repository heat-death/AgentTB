import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { applyEdits, modify } from 'jsonc-parser';
import { isSeq, parseDocument, stringify } from 'yaml';
import { AppError, insist, record } from './errors.mjs';
import { MAX_TEXT_BYTES } from './files.mjs';
import { cordisEntries, parseConfig } from './native-sources.mjs';
import { newId } from './store.mjs';

export const clientIdFor = (id) => 'app_' + id;
const serverName = 'agenttb';
const cordisId = 'mcp-agenttb';
const deepSeekClient = '@deepseek-ai/dsh-mcp-client';

async function readConfig(path) {
  const info = await lstat(path).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (!info) return null;
  insist(info.isFile() && info.size <= MAX_TEXT_BYTES, '配置不是可安全编辑的普通文件，或已超过 1 MB', 409);
  return await readFile(path, 'utf8');
}

function parse(text, format) {
  const trimmed = (text || '').replace(/^\uFEFF/, '');
  if (!trimmed.trim()) return format === 'cordis' ? [] : {};
  try {
    const result = parseConfig(trimmed, format === 'cordis' ? 'yaml' : format);
    if (format === 'cordis') {
      insist(Array.isArray(result), 'DeepSeek Desktop 配置需要 YAML 列表', 409);
      return result;
    }
    return result ?? {};
  } catch {
    throw new AppError('此软件的配置无法解析，请先在原软件检查配置', 409, 'invalid_native_config');
  }
}

function entryFor(spec, config) {
  const { format, key } = spec.connection;
  if (format !== 'cordis') return config?.[key]?.[serverName];
  return cordisEntries(config).find((row) => row?.id === cordisId ||
    row?.name === deepSeekClient && row?.config?.serverName === serverName)?.config;
}

function withoutEntry(spec, config) {
  const { format, key } = spec.connection;
  if (format === 'cordis') {
    const other = row => row?.id !== cordisId && !(row?.name === deepSeekClient && row?.config?.serverName === serverName);
    return config.filter(other).flatMap(row => {
      if (!Array.isArray(row?.insert) || row.insert.every(other)) return [row];
      const insert = row.insert.filter(other);
      return insert.length ? [{ ...row, insert }] : [];
    });
  }
  const { [key]: servers, ...root } = config;
  const { [serverName]: _, ...rest } = servers ?? {};
  return Object.keys(rest).length ? { ...root, [key]: rest } : root;
}

export function bridgeLaunch(locations, library, clientId, key) {
  return {
    command: locations.node, args: [locations.bridge, '--data', library, '--client', clientId],
    env: { AGENTTB_CLIENT_KEY: key },
  };
}

export async function readConnection(spec) {
  const text = await readConfig(spec.connection.path);
  return entryFor(spec, parse(text, spec.connection.format));
}

function configWith(spec, text, launch) {
  const { format, key } = spec.connection;
  const newline = text?.includes('\r\n') ? '\r\n' : '\n';
  const source = (text || '').replace(/^\uFEFF/, '');
  let next;
  if (format === 'toml') {
    const fragment = [
      '[mcp_servers.agenttb]',
      'command = ' + JSON.stringify(launch.command),
      'args = ' + JSON.stringify(launch.args),
      '[mcp_servers.agenttb.env]',
      'AGENTTB_CLIENT_KEY = ' + JSON.stringify(launch.env.AGENTTB_CLIENT_KEY),
      '',
    ].join(newline);
    next = source.length ? source + (source.endsWith(newline) ? newline : newline + newline) + fragment : fragment;
  } else if (format === 'json') {
    const insertion = modify(source || '{}', [key, serverName], launch, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol: newline },
    });
    next = applyEdits(source || '{}', insertion);
    if (!next.endsWith(newline)) next += newline;
  } else if (format === 'cordis') {
    const row = { insert: [{ id: cordisId, name: deepSeekClient, config: { serverName, transport: 'stdio', ...launch } }] };
    const doc = parseDocument(source, { strict: false });
    if (isSeq(doc.contents) && !doc.contents.flow && !/(?:^|\n)\.\.\.\s*(?:\n|$)/.test(source)) {
      next = source + (source.endsWith(newline) ? '' : newline) + stringify([row], { lineWidth: 0 }).replaceAll('\n', newline);
    } else {
      if (!doc.contents) doc.contents = doc.createNode([]);
      insist(isSeq(doc.contents), 'DeepSeek Desktop 配置需要 YAML 列表', 409);
      doc.add(row);
      next = doc.toString({ lineWidth: 0 }).replaceAll('\n', newline);
    }
  } else {
    const doc = parseDocument(source);
    if (!doc.contents) doc.contents = doc.createNode({});
    doc.setIn([key, serverName], launch);
    next = doc.toString({ lineWidth: 0 }).replaceAll('\n', newline);
  }
  return text?.startsWith('\uFEFF') ? '\uFEFF' + next : next;
}

export async function addConnection(spec, launch) {
  const { path, format, key } = spec.connection;
  const text = await readConfig(path);
  const before = parse(text, format);
  if (format !== 'cordis') {
    insist(record(before) && (before[key] === undefined || record(before[key])), 'MCP 配置结构无法安全更新', 409);
  }
  const conflict = entryFor(spec, before) !== undefined ||
    format === 'cordis' && cordisEntries(before).some((row) => row?.id === cordisId);
  insist(!conflict, '软件中已存在同名 agenttb 接入，请在原软件确认或移除该项后再接入', 409, 'native_conflict');
  let next;
  try { next = configWith(spec, text, launch); } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('软件配置的格式无法安全更新', 409, 'invalid_native_config');
  }
  const after = parse(next, format);
  const added = entryFor(spec, after);
  insist(isDeepStrictEqual(withoutEntry(spec, before), withoutEntry(spec, after)) &&
    added?.command === launch.command && isDeepStrictEqual(added.args, launch.args) &&
    isDeepStrictEqual({ ...added.env }, launch.env), '无法在保留已有配置的同时写入 AgentTB', 409);
  await mkdir(dirname(path), { recursive: true });
  const temp = path + '.' + newId('agenttb_tmp');
  await writeFile(temp, next, { flag: 'wx', mode: 0o600 });
  try {
    insist(await readConfig(path) === text, '软件配置刚刚发生变化，请刷新后重试', 409);
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}
