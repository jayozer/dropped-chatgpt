import { createHash } from 'node:crypto';
import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { rowFor } from './run-store.mjs';

const maxVideoBytes = 64 * 1024 * 1024;
export const captureChunkBytes = 192 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// Only the operator's CLI has a file input. A panel never supplies a filesystem path.
function readBoundedFile(file, extension, limit) {
  if (!file || extname(file).toLowerCase() !== extension) throw new Error('Expected a ' + extension + ' file.');
  const fd = openSync(resolve(file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size < 1 || before.size > limit) throw new Error('File is empty or exceeds the size limit.');
    const data = Buffer.alloc(before.size);
    let pos = 0;
    while (pos < data.length) {
      const count = readSync(fd, data, pos, data.length - pos, pos);
      if (!count) throw new Error('File changed during import.');
      pos += count;
    }
    const after = fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('File changed during import.');
    return data;
  } finally { closeSync(fd); }
}

function isMp4Video(bytes) {
  let format = false, video = false, media = false, count = 0;
  function visit(start, end, parent) {
    for (let pos = start; pos < end;) {
      if (++count > 100000 || end - pos < 8) return false;
      const type = bytes.toString('ascii', pos + 4, pos + 8);
      let size = bytes.readUInt32BE(pos), header = 8;
      if (size === 1) {
        if (end - pos < 16) return false;
        const long = bytes.readBigUInt64BE(pos + 8);
        if (long > BigInt(end - pos)) return false;
        size = Number(long); header = 16;
      } else if (!size) size = end - pos;
      if (size < header || size > end - pos) return false;
      const body = pos + header;
      if (parent === '' && type === 'ftyp' && size >= header + 8 && size <= 4096) {
        const brands = [bytes.toString('ascii', body, body + 4)];
        for (let p = body + 8; p + 4 <= pos + size; p += 4) brands.push(bytes.toString('ascii', p, p + 4));
        format ||= brands.some(b => /^(iso[2-9m]|mp4[12]|avc1|M4V )$/.test(b));
      }
      if (parent === '' && type === 'mdat' && size > header) media = true;
      if (parent === 'mdia' && type === 'hdlr' && size >= header + 12 &&
          bytes.toString('ascii', body + 8, body + 12) === 'vide') video = true;
      if ((parent === '' && type === 'moov') || (parent === 'moov' && type === 'trak') || (parent === 'trak' && type === 'mdia')) {
        if (!visit(body, pos + size, type)) return false;
      }
      pos += size;
    }
    return true;
  }
  return visit(0, bytes.length, '') && format && video && media;
}

export function readCaptureReceipt(file) {
  return JSON.parse(readBoundedFile(file, '.json', 64 * 1024));
}

export function readVerifiedVideo(file, digest) {
  const bytes = readBoundedFile(file, '.mp4', maxVideoBytes);
  if (!/^[a-f0-9]{64}$/.test(digest || '') || sha256(bytes) !== digest || !isMp4Video(bytes))
    throw new Error('Supply the MP4 video that matches the reviewed receipt.');
  return bytes;
}

function measured(ctx, runId, revision) {
  if (ctx.local !== true) throw new Error('Open this recording in the local desktop plugin.');
  const run = rowFor(ctx, runId);
  if (!/^[0-9a-f]{40}$/.test(revision) || run.status !== 'review' || run.head_sha !== revision ||
      JSON.parse(run.results || 'null')?.headSha !== revision) {
    throw new Error('The recording must match the exact measured run and revision.');
  }
  return run;
}

export function importLocalCapture(ctx, { runId, revision, video, receipt }) {
  measured(ctx, runId, revision);
  const proof = readCaptureReceipt(receipt);
  if (proof.runId !== runId || proof.head !== revision || !/^[0-9a-f]{64}$/.test(proof.sha256 || '')) {
    throw new Error('Receipt run, reviewed head, or SHA-256 is invalid.');
  }
  const bytes = readVerifiedVideo(video, proof.sha256);
  const capture = { status:'ready', source:'local_capture', revision, sha256:proof.sha256,
    byteLength:bytes.length, mimeType:'video/mp4', attachedAt:new Date().toISOString() };
  const db = ctx.db;
  db.exec('BEGIN IMMEDIATE');
  try {
    measured(ctx, runId, revision);
    db.prepare('INSERT OR REPLACE INTO run_local_capture (run_id,owner,revision,sha256,bytes) VALUES(?,?,?,?,?)')
      .run(runId, ctx.owner, revision, proof.sha256, bytes);
    db.prepare('UPDATE experiment_runs SET capture=?,updated_at=? WHERE owner=? AND id=? AND head_sha=?')
      .run(JSON.stringify(capture), capture.attachedAt, ctx.owner, runId, revision);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return capture;
}

export function readLocalCapture(ctx, { runId, revision, digest, offset }) {
  const run = measured(ctx, runId, revision);
  const capture = JSON.parse(run.capture);
  if (capture.source !== 'local_capture' || capture.revision !== revision || capture.sha256 !== digest ||
      !Number.isSafeInteger(offset) || offset < 0 || offset >= capture.byteLength || offset % captureChunkBytes !== 0) {
    throw new Error('The recording changed or is unavailable. Reopen the benchmark.');
  }
  const row = ctx.db.prepare('SELECT substr(bytes,?,?) AS part FROM run_local_capture WHERE run_id=? AND owner=? AND revision=? AND sha256=?')
    .get(offset + 1, captureChunkBytes, runId, ctx.owner, revision, digest);
  if (row?.part?.length !== Math.min(captureChunkBytes, capture.byteLength - offset)) throw new Error('Recording unavailable.');
  return { content:[], _meta:{ droppedVideoChunk:Buffer.from(row.part).toString('base64') } };
}
