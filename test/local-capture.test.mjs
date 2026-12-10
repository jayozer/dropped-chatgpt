import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { importLocalCapture, readLocalCapture } from '../src/local-capture.mjs';
import { attachCapture, getRun, initRuns } from '../src/run-store.mjs';
import { workerTools } from '../src/worker.mjs';

const runId = 'recorded-run';
const revision = 'a'.repeat(40);
const digest = data => createHash('sha256').update(data).digest('hex');
function box(type, ...children) {
  const content = Buffer.concat(children.map(v => Buffer.from(v)));
  const header = Buffer.alloc(8);
  header.writeUInt32BE(content.length + 8);
  header.write(type, 4);
  return Buffer.concat([header, content]);
}

test('operator verifies the file receipt, exact measured head and owner; only local owner UI receives bounded video parts', t => {
  const db = new DatabaseSync(':memory:');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dropped-capture-'));
  t.after(() => { db.close(); rmSync(dir, { recursive:true, force:true }); });
  initRuns(db);
  const ctx = {db, owner:'owner', local:true};
  db.prepare(`INSERT INTO experiment_runs (id,owner,idea_id,brief_version,brief,occurrence,mode,kind,branch,
      status,plan_signature,capture,head_sha,results,created_at,updated_at)
      VALUES(?,?,'idea',1,'{}','experiment','manual','existing','branch','review','plan','{}',?,?,'now','now')`)
    .run(runId,ctx.owner,revision,JSON.stringify({headSha:revision}));
  const video = path.join(dir,'test.mp4'), receipt=path.join(dir,'evidence.json');
  const media=Buffer.concat([box('ftyp','isom',Buffer.alloc(4)), box('mdat',Buffer.alloc(200_000,12)),
    box('moov',box('trak',box('mdia',box('hdlr',Buffer.alloc(8),'vide'))))]);
  const args={runId,revision,video,receipt};
  const proof={runId,head:revision,sha256:digest(media)};
  writeFileSync(video,media);
  const record = details => writeFileSync(receipt,JSON.stringify({...proof,...details}));
  record({head:'b'.repeat(40)});assert.throws(()=>importLocalCapture(ctx,args),/Receipt/);
  record({runId:'another'});assert.throws(()=>importLocalCapture(ctx,args),/Receipt/);
  record({sha256:digest('other')});assert.throws(()=>importLocalCapture(ctx,args),/MP4/);
  record({});assert.throws(()=>importLocalCapture({...ctx,owner:'other'},args),/not found/);
  assert.throws(()=>importLocalCapture(ctx,{...args,revision:'b'.repeat(40)}),/exact measured/);
  const link=path.join(dir,'linked.mp4');symlinkSync(video,link);
  assert.throws(()=>importLocalCapture(ctx,{...args,video:link}),/ELOOP|symbolic link/i);
  writeFileSync(video,'arbitrary bytes');record({sha256:digest('arbitrary bytes')});
  assert.throws(()=>importLocalCapture(ctx,args),/MP4/);
  writeFileSync(video,media);record({});
  const capture = importLocalCapture(ctx,args);
  assert.equal(capture.source,'local_capture');
  assert.equal(getRun(ctx,runId).capture.sha256,proof.sha256);
  const read = {runId,revision,digest:proof.sha256,offset:0};
  assert.throws(()=>readLocalCapture({...ctx,owner:'other'},read),/not found/);
  assert.throws(()=>readLocalCapture({...ctx,local:false},read),/local desktop/);
  assert.throws(()=>readLocalCapture(ctx,{...read,revision:'c'.repeat(40)}),/exact measured/);
  assert.throws(()=>readLocalCapture(ctx,{...read,digest:digest('other')}),/unavailable/);
  assert.throws(()=>readLocalCapture(ctx,{...read,offset:1}),/unavailable/);
  const first=readLocalCapture(ctx,read), last=readLocalCapture(ctx,{...read,offset:192*1024});
  assert.deepEqual(first.content,[]);assert.equal(first.structuredContent,undefined);
  assert.deepEqual(Buffer.concat([first,last].map(r=>Buffer.from(r._meta.droppedVideoChunk,'base64'))),media);
  const registry=new Map();
  workerTools((n,d,s,h,o)=>registry.set(n,o));
  assert.equal(registry.get('read_local_capture').ownerOnly,true);
  assert.equal(registry.get('read_local_capture').raw,true);
  attachCapture(ctx,{runId,revision,url:'https://example.org/review'});
  assert.throws(()=>readLocalCapture(ctx,read),/unavailable/);
});
