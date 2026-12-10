import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attachCapture, claimRun, checkpoint, retryRun } from '../src/run-store.mjs';
import { compareOutputs } from '../src/run-benchmark.mjs';
import {
  enqueueRun,
  getBenchmarkPlan,
  getRun,
  initRuns,
  listRunsForIdea,
  workOnce,
} from '../src/worker.mjs';

const repo = 'owner/project',
  sha = 'a'.repeat(40),
  head = 'b'.repeat(40);
function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dropped-worker-test-'));
  const db = new DatabaseSync(':memory:');
  initRuns(db);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cases = [
    { id: 'a', input: 'a', expected: 'A' },
    { id: 'b', input: 'b', expected: 'B' },
  ];
  const plan = {
    id: 'approved-case',
    version: '1',
    adapter: 'adapter.mjs',
    cases,
    metrics: [
      { id: 'match', label: 'Exact match', unit: 'fraction', kind: 'exact_match', direction: 'higher' },
    ],
    primaryMetric: 'match',
    target: 0.5,
    criterion: 'Gain at least 0.5 exact match.',
  };
  const profile = { testImage: 'worker@sha256:' + 'd'.repeat(64), benchmark: plan };
  writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({ projects: { [repo]: profile, poc: profile } }),
  );
  writeFileSync(path.join(dir, 'adapter.mjs'), '// disposable adapter fixture\n');
  const env = { DROPPED_WORKER_CONFIG: path.join(dir, 'config.json'), DROPPED_RUN_DIR: dir };
  const ctx = { db, owner: 'owner', env };
  const brief = { title: 'Change', benchmarkId: plan.id, benchmarkPlan: getBenchmarkPlan(ctx, repo) };
  const input = {
    repo,
    baseSha: sha,
    ideaId: 'idea',
    occurrence: 'manual:idea:1',
    mode: 'manual',
    briefVersion: 1,
    brief,
  };
  return { ctx, db, dir, env, input, plan };
}

test('authorized queue deduplicates experiment and scheduled occurrence, scopes owner, fences stale workers', (t) => {
  const { ctx, db, input } = setup(t);
  const r = enqueueRun(ctx, input);
  assert.equal(enqueueRun(ctx, { ...input, mode: 'auto', occurrence: 'auto:day' }).id, r.id);
  const automatic = enqueueRun(ctx, { ...input, ideaId: 'other', mode: 'auto', occurrence: 'auto:day' });
  assert.equal(
    enqueueRun(ctx, { ...input, ideaId: 'third', mode: 'auto', occurrence: 'auto:day' }).id,
    automatic.id,
  );
  assert.throws(() => getRun({ ...ctx, owner: 'other' }, r.id), /not found/);
  assert.equal(listRunsForIdea(ctx, 'idea').length, 1);
  const claim = claimRun(db);
  assert.notEqual(claimRun(db).id, claim.id);
  assert.equal(claimRun(db), undefined);
  db.prepare('UPDATE experiment_runs SET lease_until=0 WHERE id=?').run(claim.id);
  assert.throws(() => checkpoint(db, claim, { error: 'late' }), /lease lost/);
  claimRun(db);
  assert.equal(retryRun(ctx, claim.id).status, 'queued');
  assert.equal(claimRun(db).attempt, 2);
});

test('fixed metrics distinguish ties, regressions, thresholds and POC acceptance; malformed output fails', (t) => {
  const { plan } = setup(t);
  const good = [
    { id: 'b', output: 'B' },
    { id: 'a', output: 'A' },
  ];
  const partial = [
    { id: 'a', output: 'x' },
    { id: 'b', output: 'B' },
  ];
  const r = compareOutputs(plan, partial, good);
  assert.equal(r.outcome, 'win');
  assert.equal(r.metrics[0].delta, 0.5);
  assert.equal(r.cases[0].candidate, 'A');
  assert.equal(compareOutputs(plan, good, partial).outcome, 'regression');
  assert.equal(compareOutputs(plan, good, good).outcome, 'tie');
  assert.equal(compareOutputs({ ...plan, target: 0.75 }, partial, good).outcome, 'inconclusive');
  assert.equal(compareOutputs({ ...plan, target: 1 }, null, partial).outcome, 'fail');
  assert.equal(compareOutputs(plan, null, good).outcome, 'pass');
  assert.throws(() => compareOutputs(plan, null, [good[0], good[0]]), /repeated/);
});

test('candidate checkpoint survives measurement failure; revision verified again and only an owner-provided capture is ready', async (t) => {
  const { ctx, db, env, input, plan } = setup(t);
  const queued = enqueueRun(ctx, input);
  let builds = 0,
    measurements = 0,
    validations = 0;
  const adapters = {
    async validate() {
      validations++;
    },
    async buildCandidate({ dir, saveWorkerRef }) {
      builds++;
      const record = { localHead: 'c'.repeat(40), localBase: 'd'.repeat(40) };
      writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(record));
      saveWorkerRef('codex-thread');
      return record;
    },
    async candidateChanges() {
      return [{ path: 'a', content: 'A' }];
    },
    async getRepoHead() {
      return { sha, branch: 'main' };
    },
    async publishCandidate() {
      return { sha: head };
    },
    async measure({ remoteHead, archiveAt, loaded }) {
      assert.equal(remoteHead, head);
      assert.equal(typeof archiveAt, 'function');
      measurements++;
      if (measurements === 1) throw new Error('adapter stopped');
      const a = [
        { id: 'a', output: 'A' },
        { id: 'b', output: 'B' },
      ];
      return { ...compareOutputs(plan, a, a), signature: loaded.signature };
    },
    async openDraftPR() {
      return {
        headSha: head,
        number: 3,
        base: 'main',
        draft: true,
        url: 'https://github.com/owner/project/pull/3',
      };
    },
  };
  const failed = await workOnce({ db, env, adapters });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.results.outcome, 'inconclusive');
  retryRun(ctx, queued.id);
  const done = await workOnce({ db, env, adapters });
  assert.equal(done.status, 'review');
  assert.equal(builds, 1);
  assert.equal(measurements, 2);
  assert.ok(validations >= 4);
  assert.equal(done.headSha, head);
  assert.equal(done.results.headSha, head);
  assert.equal(done.pr.number, 3);
  assert.equal(done.capture.status, 'handoff_required');
  assert.equal(done.workerRef, 'codex-thread');
  assert.equal(done.id, queued.id);
  assert.equal(done.branch, queued.branch);
  assert.throws(
    () => attachCapture(ctx, { runId: done.id, revision: sha, url: 'https://example.org/recording' }),
    /revision/,
  );
  assert.equal(
    attachCapture(ctx, { runId: done.id, revision: head, url: 'https://example.org/recording' }).capture
      .status,
    'ready',
  );
});

test('missing, changed or unauthorized benchmark inputs fail before building', async (t) => {
  const { ctx, db, dir, env, input } = setup(t);
  assert.throws(() => enqueueRun(ctx, { ...input, baseSha: 'latest' }), /pinned/);
  assert.throws(() => enqueueRun(ctx, { ...input, mode: 'auto', repo: null, baseSha: null }), /manual/);
  enqueueRun(ctx, input);
  writeFileSync(path.join(dir, 'adapter.mjs'), '// replaced');
  const failed = await workOnce({
    db,
    env,
    adapters: {
      async validate() {},
      async buildCandidate() {
        assert.fail('unexpected dispatch');
      },
    },
  });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /configuration changed/);
});

test('real isolated Git snapshot and fixed scorer produce an inspectable standalone candidate', async (t) => {
  const { dir, ctx, plan, env } = setup(t);
  const { buildCandidate, measure, candidateChanges } = await import('../src/run-executor.mjs');
  const { loadProfile } = await import('../src/run-benchmark.mjs');
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs/promises');
  const loaded = loadProfile({ env }, null);
  loaded.config = {
    builderNetwork: 'dropped-build',
    modelBaseUrl: 'http://gateway:8780/v1',
    model: 'test-model',
    builderImage: loaded.profile.testImage,
  };
  loaded.source =
    "import fs from 'node:fs'; let raw='';for await(const c of process.stdin)raw+=c; console.log(JSON.stringify(JSON.parse(raw).map(x=>({id:x.id,output:fs.readFileSync('answer.txt','utf8').trim()}))));";
  const work = path.join(dir, 'isolated'),
    scratch = path.join(dir, 'score');
  const row = {
    id: 'standalone',
    repo: null,
    base_sha: null,
    branch: 'dropped/standalone',
    brief: JSON.stringify({ title: 'Standalone' }),
  };
  let thread;
  // The fixture supplies the container boundary without contacting Docker, a model, or a real project.
  async function runtime({ entrypoint, mounts, args, input }) {
    const cwd = mounts[0][0];
    if (entrypoint === 'codex') {
      await fs.writeFile(path.join(cwd, 'answer.txt'), 'A\n');
      return Buffer.from('{"type":"thread.started","thread_id":"fixture-thread"}\n');
    }
    if (entrypoint === 'tar') return execFileSync('tar', ['-xf', '-', '-C', cwd], { input });
    if (entrypoint === 'node') return execFileSync(process.execPath, [mounts[1][0]], { input, cwd });
    assert.fail('Unexpected fixture operation ' + entrypoint + ' ' + args.join(' '));
  }
  const snapshot = await buildCandidate({
    ctx,
    row,
    loaded,
    dir: work,
    saveWorkerRef: (r) => {
      thread = r;
    },
    checkNetwork: async () => true,
    runtime,
  });
  assert.match(snapshot.localHead, /^[0-9a-f]{40}$/);
  assert.equal(thread, 'fixture-thread');
  assert.deepEqual(await candidateChanges(work), [{ path: 'answer.txt', content: 'A\n', mode: '100644' }]);
  await fs.mkdir(scratch);
  const results = await measure({ row, loaded, dir: work, scratch, runtime });
  assert.equal(results.kind, 'acceptance');
  assert.equal(results.caseCount, 2);
  assert.equal(results.primaryMetric, plan.primaryMetric);
  assert.equal(results.metrics[0].candidate, 0.5);
  assert.equal(results.cases[0].base, null);
});

test('interrupted Codex build restores its checkout and resumes its saved thread', async (t) => {
  const { ctx, dir, env } = setup(t);
  const fs = await import('node:fs/promises');
  const { buildCandidate, candidateChanges } = await import('../src/run-executor.mjs');
  const { loadProfile } = await import('../src/run-benchmark.mjs');
  const loaded = loadProfile({ env }, null);
  loaded.config = {
    builderNetwork: 'dropped-build',
    modelBaseUrl: 'http://gateway:8780/v1',
    model: 'test-model',
    builderImage: loaded.profile.testImage,
  };
  const row = {
    id: 'resume-test',
    repo: null,
    base_sha: null,
    branch: 'dropped/resume-test',
    attempt: 1,
    brief: '{}',
  };
  let resume, ref, stopped;
  const options = {
    ctx,
    row,
    loaded,
    checkNetwork: async () => true,
    saveResume: (r) => {
      resume = r;
    },
    saveWorkerRef: (s) => {
      ref = s;
    },
  };
  await assert.rejects(
    buildCandidate({
      ...options,
      dir: path.join(dir, 'first'),
      async runtime({ mounts, onLine }) {
        onLine('{"type":"thread.started","thread_id":"thread-fixture"}');
        await fs.writeFile(path.join(mounts[0][0], 'progress.txt'), 'partial');
        throw new Error('worker interrupted');
      },
    }),
    /interrupted/,
  );
  const second = path.join(dir, 'second');
  await buildCandidate({
    ...options,
    row: { ...row, attempt: 2, worker_ref: ref },
    dir: second,
    resume,
    stopOld: async (n) => {
      stopped = n;
    },
    async runtime({ args, mounts }) {
      assert.ok(args.includes('resume'));
      assert.ok(args.includes(ref));
      assert.equal(await fs.readFile(path.join(mounts[0][0], 'progress.txt'), 'utf8'), 'partial');
      await fs.writeFile(path.join(mounts[0][0], 'progress.txt'), 'finished');
      return Buffer.from('');
    },
  });
  assert.equal(stopped, 'dropped-builder-resume-test-1');
  assert.equal((await candidateChanges(second))[0].content, 'finished');
});
