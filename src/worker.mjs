import { DatabaseSync } from 'node:sqlite';
import { loadLocalEnv } from './config.mjs';
import { promises as fs } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCandidate, candidateChanges, measure } from './run-executor.mjs';
import { getBlindPending, publicReviewRuns } from './taste-review.mjs';
import { readLocalCapture } from './local-capture.mjs';
import { getBenchmarkPlan, loadProfile, recordedMetrics } from './run-benchmark.mjs';
import {
  attachCapture,
  checkpoint,
  claimRun,
  enqueueRun,
  getRun,
  initRuns,
  listRunsForIdea,
  retryRun,
  rowFor,
  toRun,
} from './run-store.mjs';
import { getRepoHead, openDraftPR, publishCandidate, readArchive } from './providers.mjs';

export { getBenchmarkPlan, enqueueRun, getRun, initRuns, listRunsForIdea };
const string = { type: 'string', minLength: 1 };
const schema = (fields) => ({
  type: 'object',
  properties: Object.fromEntries(fields.map((k) => [k, string])),
  required: fields,
  additionalProperties: false,
});
const currentPath = (env) =>
  path.resolve(
    env.DROPPED_RUN_DIR ||
      path.join(path.dirname(path.resolve(env.DROPPED_DB_PATH || 'data/dropped.sqlite')), 'runs'),
  );

export function workerTools(register) {
  register(
    'get_run',
    'Get the status, fixed brief, candidate revision, evidence, and failure details of one Dropped experiment.',
    schema(['runId']),
    (ctx, { runId }) => publicReviewRuns(ctx,[getRun(ctx, runId)])[0],
  );
  register(
    'list_idea_runs',
    'Find active and previous build experiments for a saved idea.',
    schema(['ideaId']),
    (ctx, { ideaId }) => ({ runs: publicReviewRuns(ctx,listRunsForIdea(ctx, ideaId)) }),
  );
  register(
    'get_benchmark',
    'Inspect measured base and candidate scores, units, cases and outputs. Use these values when explaining the experiment.',
    schema(['runId']),
    (ctx, { runId }) => {
      const row = rowFor(ctx, runId);
      const pending = getBlindPending(ctx, [runId]);
      if (pending.has(runId)) return {runId, status:row.status, blindPending:true, blindTask:pending.get(runId)};
      const { status, results, capture, pr, headSha, error, brief } = toRun(row);
      const measured = results && {
        ...results,
        metrics: recordedMetrics(ctx, { repository:row.repo, planSignature:row.plan_signature,
          pinnedPlan:brief.benchmarkPlan, resultSignature:results.signature, metrics:results.metrics }),
      };
      return { runId, status, results:measured, capture, pr, headSha, error };
    },
  );
  register(
    'get_candidate_changes',
    'Read changed file names or one UTF-8 candidate file from the saved local experiment, including standalone prototypes.',
    {
      type: 'object',
      properties: { runId: string, path: string },
      required: ['runId'],
      additionalProperties: false,
    },
    async (ctx, args) => {
      const row = rowFor(ctx, args.runId);
      if (getBlindPending(ctx,[args.runId]).has(args.runId)) throw new Error('Vote or skip the blind replay before inspecting the candidate.');
      if (row.status !== 'review' || !row.candidate_dir)
        throw new Error('Candidate source is not yet available.');
      const changes = await candidateChanges(row.candidate_dir);
      if (!args.path)
        return {
          runId: row.id,
          revision: row.head_sha,
          files: changes.map((c) => ({ path: c.path, deleted: c.content === null })),
        };
      const selected = changes.find((c) => c.path === args.path);
      if (!selected) throw new Error('File is outside the experiment changes.');
      return { runId: row.id, revision: row.head_sha, ...selected };
    },
  );
  register(
    'retry_run',
    'Retry a failed authorized experiment. Reuses its identity, completed build checkpoint, branch and PR.',
    schema(['runId']),
    (ctx, { runId }) => retryRun(ctx, runId),
    { ownerOnly: true },
  );
  register(
    'read_local_capture',
    'Read one bounded part of the reviewed local video into the owner’s open Benchmark panel.',
    {
      type:'object', additionalProperties:false, required:['runId','revision','digest','offset'],
      properties:{runId:string, revision:string, digest:{type:'string',pattern:'^[0-9a-f]{64}$'}, offset:{type:'integer',minimum:0}}
    },
    readLocalCapture,
    {ownerOnly:true, raw:true, annotations:{readOnlyHint:true}},
  );
  register(
    'attach_capture',
    'Attach a reviewed Capture recording to the exact measured revision.',
    schema(['runId', 'revision', 'url']),
    attachCapture,
    { ownerOnly: true },
  );
}

const defaults = {
  buildCandidate,
  measure,
  candidateChanges,
  readArchive,
  publishCandidate,
  openDraftPR,
  getRepoHead,
  validate: async (ctx, run) => (await import('./store.mjs')).validateQueuedRun(ctx, run),
};

// Injectable adapters are used only by internal tests; the MCP protocol exposes no adapter selection.
export async function workOnce({ db, env = process.env, adapters = {} }) {
  const row = claimRun(db);
  if (!row) return null;
  const ctx = { db, owner: row.owner, env },
    run = toRun(row),
    ops = { ...defaults, ...adapters };
  const abort = new AbortController();
  const write = (values) => checkpoint(db, row, values);
  const renew = () => write({ lease_until: Date.now() + 90000 });
  const heartbeat = setInterval(() => {
    try {
      renew();
    } catch {
      abort.abort();
    }
  }, 25000);
  const signal = abort.signal;
  let scratch,
    stage = 'authorization';
  try {
    await ops.validate(ctx, run);
    const loaded = loadProfile(ctx, row.repo);
    if (!loaded || loaded.signature !== row.plan_signature)
      throw new Error('Benchmark configuration changed. Approve a new brief.');
    const root = path.join(currentPath(env), row.id);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    let dir = row.candidate_dir;
    let localHead;
    if (!dir) {
      stage = 'build';
      dir = await fs.mkdtemp(path.join(root, 'source-'));
      const snapshot = await ops.buildCandidate({
        ctx,
        row,
        loaded,
        dir,
        readArchive: ops.readArchive,
        saveWorkerRef: (ref) => write({ worker_ref: ref }),
        saveResume: (data) => write({ build_resume: JSON.stringify(data) }),
        resume: row.build_resume ? JSON.parse(row.build_resume) : null,
        signal,
      });
      localHead = snapshot.localHead;
      write({ candidate_dir: dir, head_sha: localHead });
    } else {
      localHead = JSON.parse(await fs.readFile(path.join(dir, 'snapshot.json'), 'utf8')).localHead;
    }
    let revision = localHead,
      remote = false,
      createPR = false,
      baseBranch;
    const publish = row.repo && loaded.profile.publish !== false;
    if (publish) {
      stage = 'publish';
      await ops.validate(ctx, run);
      const base = await ops.getRepoHead(ctx, { repository: row.repo });
      if (base.sha !== row.base_sha) throw new Error('Base revision changed. Recheck the brief.');
      baseBranch = base.branch;
      const changes = await ops.candidateChanges(dir, signal);
      renew();
      if (changes.length) {
        const result = await ops.publishCandidate(ctx, {
          repository: row.repo,
          baseSha: row.base_sha,
          head: row.branch,
          changes,
        });
        revision = result.sha;
        createPR = true;
      } else revision = row.base_sha;
      remote = true;
      write({ head_sha: revision });
    }
    stage = 'benchmark';
    let results = row.results ? JSON.parse(row.results) : null;
    if (!results?.caseCount || results.headSha !== revision || results.signature !== loaded.signature) {
      scratch = await fs.mkdtemp(path.join(root, 'benchmark-'));
      const archiveAt = remote ? (ref) => ops.readArchive(ctx, { repository: row.repo, ref }) : null;
      results = await ops.measure({ row, loaded, dir, scratch, signal, archiveAt, remoteHead: revision });
      results = { ...results, headSha: revision };
      write({ results: JSON.stringify(results) });
    }
    let pr = null;
    if (createPR) {
      stage = 'draft PR';
      await ops.validate(ctx, run);
      renew();
      pr = await ops.openDraftPR(ctx, {
        repository: row.repo,
        head: row.branch,
        base: baseBranch,
        title: 'Dropped experiment · ' + (run.brief.title || run.ideaId).slice(0, 140),
        body: [
          'Dropped experiment ' + row.id,
          'Brief version ' + row.brief_version,
          'Tested base ' + row.base_sha,
          'Tested candidate ' + revision,
          'Benchmark ' +
            results.benchmarkId +
            ': ' +
            results.outcome +
            ' (' +
            results.caseCount +
            ' cases).',
        ].join('\n\n'),
      });
      if (pr.headSha !== revision || pr.base !== baseBranch)
        throw new Error('PR revision or target changed after measurement. Recheck the experiment.');
    }
    const instructions =
      'Open the tested revision ' +
      revision +
      (pr ? ' from ' + pr.url : ' in the worker checkout') +
      ' in a Codex session with Capture. Ask @Capture to record the fixed benchmark ' +
      loaded.plan.id +
      ' and its observable behavior. Review the recording, then import the MP4 and its receipt with the local capture importer or attach its HTTPS link to this run. For blind replay, record both versions of the same task without labels and import the pair with its revision receipt.';
    write({
      status: 'review',
      pr: pr ? JSON.stringify(pr) : null,
      head_sha: revision,
      capture: JSON.stringify({ status: 'handoff_required', revision, instructions }),
      claim: null,
      lease_until: null,
      error: null,
    });
  } catch (error) {
    const reason = String(error.message || 'Experiment failed.').slice(0, 500);
    try {
      const update = { status: 'failed', claim: null, lease_until: null, error: stage + ': ' + reason };
      if (stage === 'benchmark')
        update.results = JSON.stringify({
          kind: row.repo ? 'comparison' : 'acceptance',
          caseCount: 0,
          cases: [],
          metrics: [],
          primaryMetric: run.brief.benchmarkPlan?.primaryMetric ?? null,
          criterion: run.brief.benchmarkPlan?.criterion ?? null,
          outcome: 'inconclusive',
          error: reason,
        });
      write(update);
    } catch {
      /* An expired/reclaimed lease is authoritative. */
    }
  } finally {
    clearInterval(heartbeat);
    if (scratch) await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
  return getRun(ctx, row.id);
}

async function main() {
  const env = loadLocalEnv();
  if (!env.DROPPED_DB_PATH || !env.DROPPED_WORKER_CONFIG)
    throw new Error('Set DROPPED_DB_PATH and DROPPED_WORKER_CONFIG before starting the worker.');
  if (env.DROPPED_DB_PATH !== ':memory:')
    await fs.mkdir(path.dirname(env.DROPPED_DB_PATH), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(env.DROPPED_DB_PATH);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  initRuns(db);
  let stopping = false;
  process.once('SIGINT', () => {
    stopping = true;
  });
  process.once('SIGTERM', () => {
    stopping = true;
  });
  try {
    do {
      const run = await workOnce({ db, env });
      if (run) console.log(JSON.stringify({ id: run.id, status: run.status }));
      if (process.argv.includes('--once')) break;
      if (!run && !stopping) await pause(2000);
    } while (!stopping);
  } finally {
    db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
