import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, statfs, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { AppError, insist } from './errors.mjs';
import { relativePath } from './files.mjs';
import { reportProgress } from './progress.mjs';

export function responseLength(response) {
  const coding = response.headers.get('content-encoding');
  const length = Number(response.headers.get('content-length'));
  return (!coding || coding.toLowerCase() === 'identity') && Number.isSafeInteger(length) && length > 0 ? length : null;
}

async function checkDisk(destination, expected) {
  if (!expected) return;
  const disk = await statfs(destination);
  const freeBytes = disk.bsize * disk.bavail;
  insist(expected <= freeBytes, '可用磁盘空间不足', 507, 'disk_space', {
    expectedBytes: expected, freeBytes, cause: '当前磁盘可用空间小于所需空间。', hint: '腾出空间后再试，或选择仓库子目录。',
  });
}

export async function writeResponseFile(response, destination, onBytes, signal, expected = null) {
  await mkdir(dirname(destination), { recursive: true });
  const total = expected ?? responseLength(response);
  try { await checkDisk(dirname(destination), total); }
  catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
  const hash = createHash('sha256');
  let size = 0;
  onBytes(0, total);
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      hash.update(chunk);
      onBytes(size, total);
      callback(null, chunk);
    },
  });
  const source = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
  await pipeline(source, meter, createWriteStream(destination, { flags: 'wx' }), { signal });
  insist(total === null || total === size, '下载内容大小和版本清单不一致', 502, 'download_incomplete');
  return { size, checksum: hash.digest('hex') };
}

export function downloadedFile(path, size, checksum, name) {
  return {
    files: [[name, { size, checksum, open: () => createReadStream(path) }]],
    checksum,
    dispose: () => unlink(path),
  };
}

export async function openDownloadedArchive(path, checksum, select = (name) => name) {
  reportProgress({ stage: '读取归档目录' });
  let zip;
  try {
    zip = await yauzl.openPromise(path, { lazyEntries: true, autoClose: false });
    const selected = new Set();
    const files = [];
    let total = 0;
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith('/')) continue;
      const name = select(relativePath(entry.fileName));
      if (!name) continue;
      const key = relativePath(name);
      const folded = key.toLowerCase();
      insist(!selected.has(folded), '压缩包包含重复文件名');
      selected.add(folded);
      total += entry.uncompressedSize;
      insist(Number.isSafeInteger(total), '归档的文件大小超出可表示范围', 413, 'archive_size');
      files.push([key, {
        size: entry.uncompressedSize,
        crc: entry.crc32,
        open: () => zip.openReadStreamPromise(entry),
      }]);
    }
    insist(files.length, '锁定版本中没有可导入的文件', 404, 'missing_upstream_path');
    await checkDisk(dirname(path), total);
    return {
      files, checksum,
      async dispose() {
        await new Promise((resolve) => { zip.once('close', resolve); zip.close(); });
        await unlink(path);
      },
    };
  } catch (error) {
    if (zip?.isOpen) await new Promise((resolve) => { zip.once('close', resolve); zip.close(); });
    if (error instanceof AppError || error.code?.startsWith('E')) throw error;
    throw new AppError('无法读取 ZIP 文件', 400, 'bad_archive', { stage: '读取归档目录' });
  }
}
