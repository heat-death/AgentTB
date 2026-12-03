import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { AppError, insist } from './errors.mjs';
import { reportProgress } from './progress.mjs';

export const MAX_FILES = 6000;
export const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
export const NATIVE_SNAPSHOT_LIMITS = { maxFiles: 12_000, maxBytes: 1024 * 1024 * 1024 };
export const MAX_DOWNLOAD_BYTES = 96 * 1024 * 1024;
export const MAX_TEXT_BYTES = 1 * 1024 * 1024;
const DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i;

export function relativePath(value, allowEmpty = false) {
  insist(typeof value === 'string' && value.length <= 520, '文件路径无效');
  if (!value && allowEmpty) return '';
  const name = value.replaceAll('\\', '/');
  const parts = name.split('/');
  insist(parts.every((part) => part && part !== '.' && part !== '..' && part.length <= 180 &&
    !/[<>:"|?*\u0000-\u001f]/.test(part) && !/[ .]$/.test(part) && !DEVICE.test(part) && !['__proto__', 'constructor', 'prototype'].includes(part.toLowerCase())), '包含无法使用的文件路径');
  return parts.join('/');
}

export function inside(root, candidate) {
  const difference = relative(resolve(root), resolve(candidate));
  return difference === '' || (!isAbsolute(difference) && difference !== '..' && !difference.startsWith('..' + sep));
}

export function lexicalChild(root, key, allowEmpty = false) {
  const normalized = relativePath(key, allowEmpty);
  return normalized ? join(root, ...normalized.split('/')) : root;
}

export async function existingChild(root, key, allowEmpty = false) {
  const rootReal = await realpath(root);
  const candidate = await realpath(lexicalChild(rootReal, key, allowEmpty));
  insist(inside(rootReal, candidate), '该文件指向库外位置', 403, 'outside_library');
  return candidate;
}

export async function requireLocalPath(value) {
  insist(typeof value === 'string' && value.length < 1200 && isAbsolute(value), '请使用文件或文件夹的绝对路径');
  const resolved = await realpath(value.trim());
  const information = await stat(resolved);
  insist(information.isFile() || information.isDirectory(), '请选择普通文件或文件夹');
  return { path: resolved, info: information };
}

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function fileDigest(filepath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filepath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function directoryFiles(root, { maxFiles = MAX_FILES, maxBytes = MAX_PACKAGE_BYTES, strict = false, include = () => true } = {}) {
  const output = [];
  let bytes = 0;
  const lowerNames = new Set();
  async function scan(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!strict && ['.git', 'node_modules', '__pycache__', '.DS_Store'].includes(entry.name)) continue;
      if (strict) insist(!entry.isSymbolicLink(), '同步目录含有额外链接');
      const key = relativePath(prefix + entry.name);
      if (!include(key)) continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory() && !(await lstat(absolute)).isSymbolicLink()) {
        await scan(absolute, key + '/');
      } else if (entry.isFile()) {
        const size = (await lstat(absolute)).size;
        bytes += size;
        insist(output.length < maxFiles && bytes <= maxBytes, '内容超过当前目录扫描上限（' + maxFiles.toLocaleString('en-US') +
          ' 个文件或 ' + Math.round(maxBytes / 1024 / 1024) + ' MB）', 413, 'package_limit');
        const folded = key.toLowerCase();
        insist(!lowerNames.has(folded), '包含 Windows 无法区分的同名文件');
        lowerNames.add(folded);
        output.push({ path: key, size });
      }
    }
  }
  await scan(root, '');
  return output.sort((a, b) => a.path.localeCompare(b.path));
}

export async function copyDirectoryFiles(from, to, files) {
  reportProgress({ stage: '复制本地文件', done: 0, total: files.length, unit: 'files' });
  let done = 0;
  await mkdir(to, { recursive: true });
  for (const { path: key } of files) {
    const source = await existingChild(from, key);
    insist((await lstat(source)).isFile(), '导入时源文件发生变化');
    const target = lexicalChild(to, key);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target, constants.COPYFILE_EXCL);
    reportProgress({ done: ++done });
  }
}

export async function snapshotDigest(value) {
  if (!value.open) return digest(value);
  if (value.checksum) return value.checksum;
  const hash = createHash('sha256');
  for await (const bytes of await value.open()) hash.update(bytes);
  value.checksum = hash.digest('hex');
  return value.checksum;
}

export async function writeSnapshot(root, content) {
  const streamed = content.some(([, value]) => value.open);
  const total = streamed ? content.reduce((sum, [, value]) => sum + (value.size ?? value.byteLength), 0) : content.length;
  reportProgress({ stage: '写入库文件', done: 0, total, unit: streamed ? 'bytes' : 'files' });
  let done = 0;
  await mkdir(root, { recursive: true });
  for (const [key, value] of content) {
    const target = lexicalChild(root, key);
    await mkdir(dirname(target), { recursive: true });
    if (value.open) {
      let crc = 0;
      const hash = createHash('sha256');
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          crc = crc32(chunk, crc);
          hash.update(chunk);
          done += chunk.length;
          reportProgress({ done });
          callback(null, chunk);
        },
      });
      await pipeline(await value.open(), meter, createWriteStream(target, { flags: 'wx' }));
      insist(value.crc === undefined || value.crc === crc, '归档文件校验不一致', 422, 'archive_integrity', {
        stage: '写入库文件', cause: '解压内容与归档文件的 CRC 校验值不一致。', hint: '重新下载该版本后再试。',
      });
      value.checksum = hash.digest('hex');
    } else {
      await writeFile(target, value, { flag: 'wx' });
      done += streamed ? value.byteLength : 1;
      reportProgress({ done });
    }
  }
}

export function unpackZip(bytes, options = {}) {
  const { select = (name) => name, maxBytes = MAX_PACKAGE_BYTES } = options;
  let accumulated = 0;
  let count = 0;
  const selected = new Map();
  let entries;
  try {
    entries = unzipSync(new Uint8Array(bytes), {
      filter(info) {
        if (info.name.endsWith('/')) return false;
        const archivePath = relativePath(info.name);
        const result = select(archivePath);
        if (!result) return false;
        const key = relativePath(result);
        const lowerKey = key.toLowerCase();
        insist(!selected.has(lowerKey), '压缩包包含重复文件名');
        count += 1;
        accumulated += info.originalSize;
        insist(count <= MAX_FILES && accumulated <= maxBytes, '压缩包解压内容超出上限', 413, 'package_limit');
        selected.set(lowerKey, { key, archivePath: info.name });
        return true;
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('无法读取 ZIP 文件', 400, 'bad_archive');
  }
  return [...selected.values()].map(({ key, archivePath }) => [key, entries[archivePath]]);
}

export function packZip(entries) {
  let total = 0;
  insist(entries.length <= MAX_FILES, '导出文件数超过单次上限', 413, 'package_limit');
  const archive = Object.create(null);
  for (const [key, bytes] of entries) {
    total += bytes.byteLength;
    insist(total <= MAX_PACKAGE_BYTES, '导出包超过 256 MB，可关闭程序后直接移动 Library 目录', 413, 'package_limit');
    archive[relativePath(key)] = bytes;
  }
  return zipSync(archive, { level: 3 });
}

const TEXT_EXT = new Set(['.md', '.mdx', '.txt', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.conf',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.ps1', '.cmd', '.bat', '.sh', '.html', '.css',
  '.xml', '.csv', '.tsv', '.sql', '.go', '.rs', '.c', '.cpp', '.java', '.svg', '.srt', '.vtt', '.log']);
const MEDIA_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.pdf': 'application/pdf',
};

export function displayKind(key) {
  const ext = extname(key).toLowerCase();
  if (TEXT_EXT.has(ext) || (!ext && /^(readme|license|notice|dockerfile|makefile)/i.test(basename(key)))) return 'text';
  const mime = MEDIA_TYPES[ext];
  return mime ? mime.split('/')[0] === 'application' ? 'pdf' : mime.split('/')[0] : 'binary';
}

export function mediaType(key) {
  return MEDIA_TYPES[extname(key).toLowerCase()] ?? 'application/octet-stream';
}

export async function previewText(file, key) {
  insist(displayKind(key) === 'text', '该文件可通过系统应用打开');
  const details = await stat(file);
  insist(details.size <= MAX_TEXT_BYTES, '文件超过 1 MB，请用系统编辑器打开', 413, 'preview_limit');
  return readFile(file, 'utf8');
}

export function safeFilename(input, fallback = 'asset') {
  const name = String(input ?? '').normalize('NFKC').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '-').replace(/^[ .]+|[ .]+$/g, '').slice(0, 120);
  return name && !DEVICE.test(name) ? name : fallback;
}
