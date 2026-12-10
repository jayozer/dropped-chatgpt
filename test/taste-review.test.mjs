import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { coreTools } from '../src/tools.mjs';
import { workerTools } from '../src/worker.mjs';
import { decide, getDecision } from '../src/store.mjs';
import { initRuns } from '../src/run-store.mjs';
import { captureChunkBytes } from '../src/local-capture.mjs';
import { initTaste, getTasteReview, getBlindPending, isBlindPending, importTastePair, readTasteClip,
  voteTastePair, skipTastePair, rateTaste, tasteTools } from '../src/taste-review.mjs';

const headSha = '1'.repeat(40), baseSha = '2'.repeat(40);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function box(name, ...parts) {
  const content = Buffer.concat(parts.map(part => Buffer.from(part)));
  const header = Buffer.alloc(8);
  header.writeUInt32BE(content.length+8); header.write(name,4);
  return Buffer.concat([header,content]);
}
function video(number) {
  return Buffer.concat([box('ftyp','isom',Buffer.alloc(4)),box('mdat',Buffer.alloc(captureChunkBytes+10,number)),
    box('moov',box('trak',box('mdia',box('hdlr',Buffer.alloc(8),'vide'))))]);
}

function fixture(t,{base=baseSha,durable=false}={}) {
  const dir = mkdtempSync(join(tmpdir(),'taste-review-test-'));
  const dbPath = durable ? join(dir,'test.sqlite') : ':memory:';
  const db = new DatabaseSync(dbPath);
  t.after(() => {db.close();rmSync(dir,{recursive:true,force:true});});
  initRuns(db); initTaste(db);
  const ctx = {db,owner:'owner',local:true}, runId='run-1', head=headSha;
  const originalCapture={status:'ready',revision:head,source:'owner_attached',url:'https://example.com/capture'};
  const originalBenchmark={kind:base?'comparison':'acceptance',headSha:head,baseSha:base,outcome:'win'};
  db.prepare(`INSERT INTO experiment_runs(id,owner,idea_id,base_sha,brief_version,brief,occurrence,mode,kind,branch,status,
    plan_signature,head_sha,results,capture,created_at,updated_at) VALUES(?,?,?,?,1,'{}','manual:1','manual',?,
    'branch','review','plan',?,?,?,'now','now')`).run(runId,ctx.owner,'idea',base,base?'existing':'poc',head,
      JSON.stringify(originalBenchmark),JSON.stringify(originalCapture));
  const args = {runId,baseline:join(dir,'first.mp4'),candidate:join(dir,'second.mp4'),receipt:join(dir,'pair.json')};
  const first=video(33),second=video(75);
  writeFileSync(args.baseline,first);writeFileSync(args.candidate,second);
  const proof={runId,baseSha:base,headSha:head,task:'Process the same saved task',
    baseline:{kind:base?'baseline':'workaround',sha256:hash(first)},candidate:{sha256:hash(second)}};
  const save = (patch = {}) => writeFileSync(args.receipt,JSON.stringify({...proof,...patch}));
  save();
  return {ctx,db,dbPath,dir,runId,args,proof,save,first,second,originalCapture,originalBenchmark};
}

test('stable local replay keeps the mapping private until the first vote, then identifies the preferred version', t => {
  const {ctx,args,runId,proof,first,second}=fixture(t);
  const receipt=importTastePair(ctx,args), pairId=receipt.pairId;
  const before=getTasteReview(ctx,{runId});
  assert.ok(before.eligible); assert.equal(before.rating,null); assert.equal(before.pair.vote,null);
  assert.deepEqual(Object.keys(before.pair).sort(),['clips','id','task','vote']);
  assert.deepEqual(Object.keys(before.pair.clips.A).sort(),['byteLength','mimeType']);
  assert.ok(!JSON.stringify(before).includes(hash(second)));
  assert.ok(!JSON.stringify(before).includes('outcome'));
  assert.deepEqual(getBlindPending(ctx,[runId]).get(runId),proof.task);
  assert.equal(isBlindPending(ctx,runId,baseSha,headSha),true);
  assert.equal(importTastePair(ctx,args).pairId,pairId);
  const read = side => Buffer.concat([0,captureChunkBytes].map(offset => {
    const result=readTasteClip(ctx,{runId,pairId,side,offset});
    assert.deepEqual(result.content,[]); assert.equal(result.structuredContent,undefined);
    return Buffer.from(result._meta.droppedVideoChunk,'base64');
  }));
  const a=read('A'), b=read('B');
  assert.deepEqual(new Set([hash(a),hash(b)]),new Set([hash(first),hash(second)]));
  const candidate=hash(a)===hash(second)?'A':'B';
  assert.throws(()=>rateTaste(ctx,{runId,headSha,score:5}),/Vote or skip/);
  const {pair:{vote}}=voteTastePair(ctx,{runId,pairId,choice:candidate});
  assert.equal(vote.choice,candidate); assert.equal(vote.preferred,'candidate');
  assert.equal(vote.sides[candidate],'candidate');
  assert.deepEqual(voteTastePair(ctx,{runId,pairId,choice:'neither'}).pair.vote,vote);
  assert.deepEqual(skipTastePair(ctx,{runId,pairId}).pair.vote,vote);
  assert.equal(getBlindPending(ctx,[runId]).size,0);
});

test('snapshot and receipt checks preserve existing evidence and reject stale or cross-owner actions', t => {
  const {ctx,db,runId,args,proof,save}=fixture(t);
  const {pairId}=importTastePair(ctx,args);
  const read={runId,pairId,side:'A',offset:0};
  const other={...ctx,owner:'someone-else'};
  assert.throws(()=>getTasteReview(other,{runId}),/not found/);
  assert.throws(()=>readTasteClip(other,read),/unavailable/);
  assert.throws(()=>voteTastePair(other,{runId,pairId,choice:'A'}),/not found/);
  assert.throws(()=>readTasteClip({...ctx,local:false},read),/local desktop/);
  assert.throws(()=>importTastePair({...ctx,local:false},args),/local desktop/);
  assert.throws(()=>readTasteClip(ctx,{...read,offset:1}),/offset/);
  assert.deepEqual([...getBlindPending(other,[runId])],[]);
  for(const patch of [{baseSha:headSha},{headSha:baseSha},{task:''},{runId:'another'}]){
    save(patch);assert.throws(()=>importTastePair(ctx,args),/receipt/);
  }
  save({candidate:{sha256:hash('mismatch')}});assert.throws(()=>importTastePair(ctx,args),/MP4/);
  save({candidate:{sha256:proof.baseline.sha256}});assert.throws(()=>importTastePair(ctx,args),/distinct/);
  assert.equal(getTasteReview(ctx,{runId}).pair.id,pairId);
  const newBase='3'.repeat(40);
  db.prepare('UPDATE experiment_runs SET base_sha=? WHERE id=?').run(newBase,runId);
  assert.equal(getTasteReview(ctx,{runId}).eligible,false);
  assert.throws(()=>readTasteClip(ctx,read),/changed/);
  assert.throws(()=>rateTaste(ctx,{runId,headSha,score:1}),/exact measured/);
  assert.equal(getBlindPending(ctx,[runId]).size,0);
  db.prepare('UPDATE experiment_runs SET results=? WHERE id=?').run(JSON.stringify({headSha,baseSha:newBase}),runId);
  assert.equal(getTasteReview(ctx,{runId}).pair,null);
  assert.throws(()=>voteTastePair(ctx,{runId,pairId,choice:'A'}),/changed/);
});

test('a different recording gets a new blind pair, while vote history and independent candidate rating remain bound', t => {
  const {ctx,db,runId,args,save,originalCapture,originalBenchmark}=fixture(t);
  const score={runId,headSha,score:4,reason:'  Easier to follow  '};
  const {rating}=rateTaste(ctx,score);
  assert.equal(rating.score,4); assert.equal(rating.reason,'Easier to follow'); assert.equal(rating.suggestKeep,true);
  assert.deepEqual(rateTaste(ctx,score).rating,rating);
  assert.deepEqual(rateTaste(ctx,{...score,score:3}).rating.suggestKeep,false);
  assert.throws(()=>rateTaste(ctx,{...score,headSha:baseSha}),/changed/);
  assert.throws(()=>rateTaste(ctx,{...score,score:4.5}),/1 to 5/);
  const {pairId:oldId}=importTastePair(ctx,args);
  assert.equal(getTasteReview(ctx,{runId}).rating,null);
  const unpicked=voteTastePair(ctx,{runId,pairId:oldId,choice:'neither'});
  assert.equal(unpicked.pair.vote.preferred,'neither'); assert.equal(unpicked.rating.score,3);
  const third=video(91);writeFileSync(args.candidate,third);save({candidate:{sha256:hash(third)}});
  const {pairId}=importTastePair(ctx,args);
  assert.notEqual(oldId,pairId);
  assert.equal(getTasteReview(ctx,{runId}).pair.vote,null);
  assert.equal(getTasteReview(ctx,{runId}).rating,null);
  assert.throws(()=>readTasteClip(ctx,{runId,pairId:oldId,side:'B',offset:0}),/changed/);
  assert.throws(()=>skipTastePair(ctx,{runId,pairId:oldId}),/changed/);
  const skipped=skipTastePair(ctx,{runId,pairId});
  assert.equal(skipped.pair.vote.choice,'skipped');assert.equal(skipped.pair.vote.preferred,null);
  assert.equal(voteTastePair(ctx,{runId,pairId,choice:'A'}).pair.vote.choice,'skipped');
  assert.equal(getTasteReview(ctx,{runId}).rating.score,3);
  const run=db.prepare('SELECT results,capture,status FROM experiment_runs WHERE id=?').get(runId);
  assert.deepEqual(JSON.parse(run.results),originalBenchmark);assert.deepEqual(JSON.parse(run.capture),originalCapture);
  assert.equal(run.status,'review');
});

test('standalone candidates support independent ratings and a pinned workaround pair; mutation and video tools are owner-only', t => {
  const {ctx,runId,args,proof,save}=fixture(t,{base:null});
  assert.equal(rateTaste(ctx,{runId,headSha,score:5}).rating.suggestKeep,true);
  save({baseline:{...proof.baseline,kind:'baseline'}});
  assert.throws(()=>importTastePair(ctx,args),/workaround/);save();
  const {pairId}=importTastePair(ctx,args);
  const sides=skipTastePair(ctx,{runId,pairId}).pair.vote.sides;
  assert.deepEqual(new Set(Object.values(sides)),new Set(['workaround','candidate']));
  const tools=new Map();
  tasteTools((name,desc,schema,fn,options)=>tools.set(name,{schema,options}));
  for(const name of ['rate_taste','skip_taste_pair','vote_taste_pair','read_taste_clip'])
    assert.equal(tools.get(name).options.ownerOnly,true);
  assert.equal(tools.get('read_taste_clip').options.raw,true);
  assert.equal(tools.get('get_taste_review').options.annotations.readOnlyHint,true);
});

test('the operator CLI imports receipts into the selected database and preserves the shuffled pair on repeated imports', t => {
  const {ctx,dbPath,dir,runId,args} = fixture(t,{durable:true});
  const settings = join(dir,'isolated.env');
  writeFileSync(settings,'',{mode:0o600});
  const script = fileURLToPath(new URL('../scripts/import-capture.mjs',import.meta.url));
  const command = [script,'--run',runId,'--baseline',args.baseline,'--candidate',args.candidate,'--receipt',args.receipt];
  const invoke = () => {
    const proc = spawnSync(process.execPath,command,{encoding:'utf8',env:{
      DROPPED_ENV_FILE:settings,DROPPED_DB_PATH:dbPath,DROPPED_OWNER_ID:ctx.owner,
    }});
    assert.equal(proc.status,0,proc.stderr);
    return JSON.parse(proc.stdout);
  };
  const first = invoke();
  assert.equal(first.headSha,headSha); assert.equal(first.baseSha,baseSha);
  assert.equal(invoke().pairId,first.pairId);
  const current = getTasteReview(ctx,{runId});
  assert.equal(current.pair.id,first.pairId); assert.equal(current.pair.vote,null);
});

test('chat and panel protect blind results and store a revision-bound decision only after owner review',async t=>{
  const {ctx,db,runId,args}=fixture(t);
  db.exec('CREATE TABLE decisions(owner TEXT, runId TEXT, payload TEXT, PRIMARY KEY(owner,runId))');
  const handlers=new Map();
  const register=(name,description,schema,fn)=>handlers.set(name,fn);
  coreTools(register); workerTools(register);
  const {pairId}=importTastePair(ctx,args);
  assert.equal(handlers.get('get_run')(ctx,{runId}).blindPending,true);
  assert.equal(handlers.get('get_benchmark')(ctx,{runId}).results,undefined);
  assert.equal(handlers.get('list_idea_runs')(ctx,{ideaId:'idea'}).runs[0].capture,undefined);
  await assert.rejects(handlers.get('get_candidate_changes')(ctx,{runId}),/blind replay/);
  const approval={runId,decision:'keep',reason:'Would use it',expectedHead:headSha};
  assert.throws(()=>decide(ctx,approval),/blind replay/);
  assert.equal(getDecision(ctx,runId),null);
  voteTastePair(ctx,{runId,pairId,choice:'neither'});
  rateTaste(ctx,{runId,headSha,score:5});
  assert.equal(getDecision(ctx,runId),null);
  assert.throws(()=>decide(ctx,{...approval,expectedHead:baseSha}),/revision changed/);
  assert.equal(decide(ctx,approval).taste.rating.score,5);
  assert.equal(getDecision(ctx,runId).taste.pair.vote.preferred,'neither');
});
