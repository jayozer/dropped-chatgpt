import { randomInt, randomUUID } from 'node:crypto';
import { rowFor } from './run-store.mjs';
import { captureChunkBytes, readCaptureReceipt, readVerifiedVideo } from './local-capture.mjs';

export function initTaste(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS taste_pairs (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES experiment_runs(id) ON DELETE CASCADE,
    owner TEXT NOT NULL, base_sha TEXT NOT NULL, head_sha TEXT NOT NULL, task TEXT NOT NULL,
    baseline_kind TEXT NOT NULL CHECK(baseline_kind IN ('baseline','workaround')),
    baseline_digest TEXT NOT NULL, candidate_digest TEXT NOT NULL,
    baseline_bytes BLOB NOT NULL, candidate_bytes BLOB NOT NULL,
    candidate_side TEXT NOT NULL CHECK(candidate_side IN ('A','B')),
    active INTEGER NOT NULL CHECK(active IN (0,1)), created_at TEXT NOT NULL,
    choice TEXT CHECK(choice IN ('A','B','neither','skipped')), voted_at TEXT,
    UNIQUE(owner,run_id,base_sha,head_sha,task,baseline_kind,baseline_digest,candidate_digest));
    CREATE UNIQUE INDEX IF NOT EXISTS active_taste_pair ON taste_pairs(owner,run_id) WHERE active=1;
    CREATE TABLE IF NOT EXISTS taste_ratings (
    owner TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES experiment_runs(id) ON DELETE CASCADE,
    base_sha TEXT NOT NULL, head_sha TEXT NOT NULL, score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5),
    reason TEXT NOT NULL, rated_at TEXT NOT NULL, PRIMARY KEY(owner,run_id,base_sha,head_sha));`);
}

const measured = run => {
  const result = JSON.parse(run.results || 'null');
  return run.status === 'review' && /^[a-f0-9]{40}$/.test(run.head_sha || '') &&
    result?.headSha === run.head_sha && (result.baseSha ?? null) === run.base_sha;
};

function reviewed(ctx, runId) {
  const run = rowFor(ctx, runId);
  if (!measured(run)) throw new Error('Taste review requires a completed run at the exact measured revisions.');
  return run;
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const revisions = run => [run.owner, run.id, run.base_sha ?? '', run.head_sha];

function currentPair(ctx, run) {
  // length(BLOB) reads SQLite's stored size without materializing the clip.
  return ctx.db.prepare(`SELECT id,task,baseline_kind,candidate_side,choice,voted_at,
    length(baseline_bytes) AS baseline_length,length(candidate_bytes) AS candidate_length
    FROM taste_pairs WHERE owner=? AND run_id=? AND base_sha=? AND head_sha=? AND active=1`)
    .get(...revisions(run));
}

function publicPair(pair) {
  const sides = pair.candidate_side === 'A'
    ? { A:'candidate', B:pair.baseline_kind } : { A:pair.baseline_kind, B:'candidate' };
  const clip = side => ({
    byteLength:side === pair.candidate_side ? pair.candidate_length : pair.baseline_length,
    mimeType:'video/mp4',
  });
  const choice = pair.choice;
  const vote = choice ? {
    choice, preferred:choice === 'skipped' ? null : choice === 'neither' ? 'neither' : sides[choice],
    sides, votedAt:pair.voted_at,
  } : null;
  return { id:pair.id, task:pair.task, clips:{ A:clip('A'), B:clip('B') }, vote };
}

export function getTasteReview(ctx, {runId}) {
  const run = rowFor(ctx, runId);
  const eligible = measured(run);
  const pair = eligible ? currentPair(ctx, run) : null;
  const rating = eligible && (!pair || pair.choice) ? ctx.db.prepare(`SELECT score,reason,rated_at AS ratedAt
    FROM taste_ratings WHERE owner=? AND run_id=? AND base_sha=? AND head_sha=?`).get(...revisions(run)) : null;
  return {
    runId, baseSha:run.base_sha, headSha:run.head_sha, eligible,
    pair:pair ? publicPair(pair) : null,
    rating:rating ? { ...rating, suggestKeep:rating.score >= 4 } : null,
  };
}

export function getBlindPending(ctx, runIds) {
  if (!runIds.length) return new Map();
  const rows = ctx.db.prepare(`SELECT p.run_id,p.task FROM taste_pairs p
    JOIN experiment_runs r ON p.owner=r.owner AND p.run_id=r.id
    WHERE p.owner=? AND p.run_id IN (SELECT value FROM json_each(?)) AND p.active=1 AND p.choice IS NULL
    AND r.status='review' AND p.base_sha=coalesce(r.base_sha,'') AND p.head_sha=r.head_sha
    AND json_extract(r.results,'$.headSha')=r.head_sha AND json_extract(r.results,'$.baseSha') IS r.base_sha`)
    .all(ctx.owner, JSON.stringify(runIds));
  return new Map(rows.map(row => [row.run_id,row.task]));
}

export function publicReviewRuns(ctx, runs) {
  const pending = getBlindPending(ctx, runs.filter(run => run.status === 'review').map(run => run.id));
  return runs.map(run => pending.has(run.id) ? {
    id:run.id, ideaId:run.ideaId, repo:run.repo, status:run.status, blindPending:true, blindTask:pending.get(run.id),
  } : run);
}

export function isBlindPending(ctx, runId, baseSha, headSha) {
  const run = rowFor(ctx, runId);
  if (run.base_sha !== baseSha || run.head_sha !== headSha || !measured(run)) return false;
  const pair = currentPair(ctx, run);
  return !!pair && !pair.choice;
}

// Local operator-only entry point. Neither filenames nor the mapping reach the blind panel.
export function importTastePair(ctx, {runId,baseline,candidate,receipt}) {
  if (ctx.local !== true) throw new Error('Import paired videos through the local desktop CLI.');
  const run = reviewed(ctx, runId);
  const proof = readCaptureReceipt(receipt);
  const task = typeof proof?.task === 'string' ? proof.task.trim() : '';
  const kind = proof?.baseline?.kind;
  const baseDigest = proof?.baseline?.sha256, headDigest = proof?.candidate?.sha256;
  if (proof?.runId !== runId || proof.headSha !== run.head_sha || proof.baseSha !== run.base_sha ||
      !['baseline','workaround'].includes(kind) || (kind === 'baseline' && !run.base_sha) ||
      !task || task.length > 240 || /[\u0000-\u001f\u007f]/.test(task))
    throw new Error('The pair receipt must identify the run, exact revisions and shared task, plus baseline or workaround.');
  if (baseDigest === headDigest) throw new Error('Supply two distinct recordings of the same task.');
  const baselineBytes = readVerifiedVideo(baseline,baseDigest);
  const candidateBytes = readVerifiedVideo(candidate,headDigest);
  return transaction(ctx.db, () => {
    const current = reviewed(ctx,runId);
    if (run.base_sha !== current.base_sha || run.head_sha !== current.head_sha) throw new Error('The measured revisions changed during import.');
    const key = [...revisions(current), task, kind, baseDigest, headDigest];
    const existing = ctx.db.prepare(`SELECT id FROM taste_pairs WHERE owner=? AND run_id=? AND base_sha=? AND head_sha=?
      AND task=? AND baseline_kind=? AND baseline_digest=? AND candidate_digest=?`).get(...key);
    ctx.db.prepare('UPDATE taste_pairs SET active=0 WHERE run_id=? AND owner=? AND active=1').run(runId,ctx.owner);
    const id = existing?.id ?? randomUUID();
    if (existing) {
      ctx.db.prepare('UPDATE taste_pairs SET active=1 WHERE id=?').run(id);
    } else {
      ctx.db.prepare(`INSERT INTO taste_pairs (id,owner,run_id,base_sha,head_sha,task,baseline_kind,baseline_digest,
        candidate_digest,baseline_bytes,candidate_bytes,candidate_side,active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)`)
        .run(id,...key,baselineBytes,candidateBytes,randomInt(2) ? 'A' : 'B',new Date().toISOString());
    }
    return {runId,pairId:id,task,headSha:run.head_sha,baseSha:run.base_sha};
  });
}

function matchingPair(ctx, runId, pairId) {
  const run = reviewed(ctx,runId);
  const pair = currentPair(ctx,run);
  if (!pair || pair.id !== pairId) throw new Error('These recordings changed. Reopen the experiment.');
  return pair;
}

export function readTasteClip(ctx, {runId,pairId,side,offset}) {
  if (ctx.local !== true) throw new Error('Open paired recordings in the local desktop plugin.');
  if (!['A','B'].includes(side) || !Number.isSafeInteger(offset) || offset < 0 || offset % captureChunkBytes)
    throw new Error('Invalid recording side or offset.');
  const row = ctx.db.prepare(`SELECT CASE WHEN p.candidate_side=? THEN length(p.candidate_bytes)
      ELSE length(p.baseline_bytes) END AS size, CASE WHEN p.candidate_side=? THEN substr(p.candidate_bytes,?,?)
      ELSE substr(p.baseline_bytes,?,?) END AS part FROM taste_pairs p
      JOIN experiment_runs r ON p.owner=r.owner AND p.run_id=r.id
      WHERE p.id=? AND p.owner=? AND p.run_id=? AND p.active=1 AND r.status='review'
        AND r.head_sha=p.head_sha AND coalesce(r.base_sha,'')=p.base_sha
        AND json_extract(r.results,'$.headSha')=r.head_sha AND json_extract(r.results,'$.baseSha') IS r.base_sha`)
    .get(side,side,offset+1,captureChunkBytes,offset+1,captureChunkBytes,pairId,ctx.owner,runId);
  if (!row) throw new Error('These recordings changed or are unavailable. Reopen the experiment.');
  if (offset >= row.size) throw new Error('Recording offset is outside the clip.');
  if (row.part?.length !== Math.min(captureChunkBytes,row.size-offset)) throw new Error('Recording unavailable.');
  return {content:[],_meta:{droppedVideoChunk:Buffer.from(row.part).toString('base64')}};
}

export function voteTastePair(ctx, {runId,pairId,choice}) {
  if (!['A','B','neither'].includes(choice)) throw new Error('Choose A, B or neither.');
  return closeBlindVote(ctx,runId,pairId,choice);
}

export function skipTastePair(ctx, {runId,pairId}) {
  return closeBlindVote(ctx,runId,pairId,'skipped');
}

function closeBlindVote(ctx,runId,pairId,choice) {
  return transaction(ctx.db, () => {
    matchingPair(ctx,runId,pairId);
    ctx.db.prepare('UPDATE taste_pairs SET choice=?,voted_at=? WHERE id=? AND run_id=? AND owner=? AND choice IS NULL')
      .run(choice,new Date().toISOString(),pairId,runId,ctx.owner);
    return getTasteReview(ctx,{runId});
  });
}

export function rateTaste(ctx,{runId,headSha,score,reason=''}) {
  if (!Number.isInteger(score) || score < 1 || score > 5 || typeof reason !== 'string' || reason.trim().length > 2000)
    throw new Error('Choose a rating from 1 to 5 and a reason of at most 2000 characters.');
  return transaction(ctx.db, () => {
    const run = reviewed(ctx,runId);
    if (headSha !== run.head_sha) throw new Error('The candidate revision changed. Reopen the experiment.');
    const pair = currentPair(ctx,run);
    if (pair && !pair.choice) throw new Error('Vote or skip the blind replay before rating the named candidate.');
    ctx.db.prepare(`INSERT INTO taste_ratings(owner,run_id,base_sha,head_sha,score,reason,rated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(owner,run_id,base_sha,head_sha) DO UPDATE SET score=excluded.score,reason=excluded.reason,rated_at=excluded.rated_at
      WHERE score<>excluded.score OR reason<>excluded.reason`).run(...revisions(run),score,reason.trim(),new Date().toISOString());
    return getTasteReview(ctx,{runId});
  });
}

export function tasteTools(register) {
  const string = {type:'string',minLength:1,maxLength:256};
  const schema = (props,required = Object.keys(props)) => ({type:'object',properties:props,required,additionalProperties:false});
  const runId=string,pairId=string,side={type:'string',enum:['A','B']};
  register('get_taste_review','Read the current measured candidate’s human taste review and, when present, blind replay.',
    schema({runId}),getTasteReview,{annotations:{readOnlyHint:true}});
  register('read_taste_clip','Read one bounded part of anonymous recording A or B in the local review panel.',
    schema({runId,pairId,side,offset:{type:'integer',minimum:0}}),readTasteClip,{ownerOnly:true,raw:true,annotations:{readOnlyHint:true}});
  register('vote_taste_pair','Save the owner’s first blind choice and reveal the identities of recordings A and B.',
    schema({runId,pairId,choice:{type:'string',enum:['A','B','neither']}}),voteTastePair,{ownerOnly:true});
  register('skip_taste_pair','Reveal the pair without voting and close the blind vote for these recordings.',
    schema({runId,pairId}),skipTastePair,{ownerOnly:true});
  register('rate_taste','Save the owner’s 1–5 rating of this exact candidate with an optional reason.',
    schema({runId,headSha:{type:'string',pattern:'^[a-f0-9]{40}$'},score:{type:'integer',minimum:1,maximum:5},
      reason:{type:'string',maxLength:2000}},['runId','headSha','score']),rateTaste,{ownerOnly:true});
}
