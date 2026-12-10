import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, saveIdea, triage } from '../src/store.mjs';
import { initRuns, workerTools } from '../src/worker.mjs';
import { compareOutputs, getBenchmarkPlan } from '../src/run-benchmark.mjs';
import { workspaceHome } from '../src/workspace-home.mjs';
import { viewTools } from '../src/views.mjs';

const repo = 'Case/Project';
const secondRepo = 'Blue/Search';
const revision = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const match = { id: 'match', label: 'Route', unit: 'fraction', kind: 'exact_match', direction: 'higher' };
const mean = { id: 'f1', label: 'F1', unit: 'fraction', kind: 'mean', direction: 'higher' };
const benchmark = {
  id: 'qa',
  version: '1',
  adapter: 'adapter.js',
  cases: [{ id: 'a', input: 'sample', expected: 1 }],
  primaryMetric: 'match',
  metrics: [match, mean],
  criterion: 'Reach the agreed target',
  target: 0.1,
};
function fixture(t) {
  const db = openDatabase(':memory:');
  initRuns(db);
  const dir = mkdtempSync(path.join(tmpdir(), 'dropped-home-'));
  const env = { DROPPED_WORKER_CONFIG: path.join(dir, 'config.json') };
  writeFileSync(path.join(dir, 'adapter.js'), '// fixture');
  writeFileSync(
    env.DROPPED_WORKER_CONFIG,
    JSON.stringify({ projects: { [repo]: { testImage: 'sha256:' + revision + 'a'.repeat(24), benchmark } } }),
  );
  const ctx = {
    owner: 'primary',
    db,
    env,
    services: { listSelectedRepos: () => [{ fullName: repo }, { fullName: secondRepo }] },
  };
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return ctx;
}
function idea(ctx, title) {
  return saveIdea(ctx, { text: title, title, project: repo });
}
function fit(ctx, i, project, points, digest = i.digest) {
  const data = { ideaId: i.id, title: i.title, repository: project, score: points };
  ctx.db
    .prepare('INSERT INTO fits VALUES(?,?,?,?,?,?,?,?)')
    .run(ctx.owner, i.id, project, revision, digest, JSON.stringify(data), points, '2026-01-01');
}
function addRun(
  ctx,
  i,
  id,
  {
    status = 'review',
    project = repo,
    results = null,
    signature = 'saved',
    pinnedPlan = null,
    capture = { status: 'awaiting_worker' },
  } = {},
) {
  ctx.db
    .prepare(
      `INSERT INTO experiment_runs (id,owner,idea_id,repo,base_sha,brief_version,brief,occurrence,mode,kind,branch,status,plan_signature,head_sha,results,capture,created_at,updated_at)
    VALUES(?,?,?,?,?,1,?,?,'manual','existing','branch',?,?,?,?,?,'2026-01-01','2026-01-02')`,
    )
    .run(
      id,
      ctx.owner,
      i.id,
      project,
      baseSha,
      JSON.stringify({ change: 'Approved ' + id, benchmarkPlan: pinnedPlan }),
      id,
      status,
      signature,
      revision,
      results && JSON.stringify(results),
      JSON.stringify(capture),
    );
}
function recorded(signature) {
  return {
    kind: 'comparison',
    signature,
    headSha: revision,
    caseCount: 2,
    primaryMetric: 'match',
    metrics: [
      {
        id: 'match',
        label: 'Route',
        unit: 'fraction',
        direction: 'higher',
        base: 0.5,
        candidate: 1,
        delta: 0.5,
      },
    ],
    cases: [{ id: 'cutoff', input: { score: 0.65 }, base: false, candidate: true }],
    outcome: 'win',
  };
}
function registry(register) {
  const map = new Map();
  register((name, description, schema, handler) => map.set(name, handler));
  return map;
}
test('workspace joins owner, measured run, saved decisions and eligible distinct fits across projects', (t) => {
  const ctx = fixture(t),
    other = { ...ctx, owner: 'other' };
  const signature = getBenchmarkPlan(ctx, repo).signature;
  const measured = idea(ctx, 'Measured'),
    active = idea(ctx, 'Running');
  addRun(ctx, measured, 'visible', {
    results: recorded(signature),
    signature,
    capture: {
      status: 'ready',
      source: 'local_capture',
      revision,
      sha256: '6'.repeat(64),
      byteLength: 12345,
      mimeType: 'video/mp4',
      internalPath: '/private/never-expose',
    },
  });
  addRun(ctx, active, 'active', { status: 'running', project: secondRepo, results: recorded(signature) });
  const decided = idea(ctx, 'Decided');
  addRun(ctx, decided, 'decided', { results: recorded(signature), signature });
  ctx.db
    .prepare('INSERT INTO decisions VALUES(?,?,?)')
    .run(ctx.owner, 'decided', JSON.stringify({ testedHead: revision, decision: 'keep' }));
  const stranger = idea(other, 'Private run');
  addRun(other, stranger, 'private-other', { project: 'Other/Hidden', results: recorded(signature) });
  const unmeasured = idea(ctx, 'Incomplete');
  addRun(ctx, unmeasured, 'empty', { results: { caseCount: 0 } });
  const mismatched = idea(ctx, 'Wrong revision');
  addRun(ctx, mismatched, 'wrong', { results: { ...recorded(signature), headSha: baseSha } });
  fit(ctx, measured, repo.toUpperCase(), 100);
  fit(ctx, active, secondRepo, 100);
  const deferred = idea(ctx, 'Deferred');
  fit(ctx, deferred, repo, 99);
  triage(ctx, { ideaId: deferred.id, action: 'later', until: '2099-01-01' });
  const stale = idea(ctx, 'Stale source');
  fit(ctx, stale, repo, 99, 'stale');
  const outside = idea(ctx, 'Outside selection');
  fit(ctx, outside, 'Outside/Project', 99);
  const fresh = idea(ctx, 'One idea with two matches');
  fit(ctx, fresh, repo, 90);
  fit(ctx, fresh, secondRepo, 89);
  for (const [name, score] of [
    ['Second idea', 88],
    ['Third idea', 86],
    ['Fourth idea', 80],
  ])
    fit(ctx, idea(ctx, name), repo, score);
  const data = workspaceHome(ctx);
  assert.equal(data.pendingCount, 1);
  assert.equal(data.activeCount, 1);
  assert.deepEqual(data.projects, [secondRepo, repo]);
  assert.equal(data.pendingReviews[0].title, measured.title);
  assert.equal(data.pendingReviews[0].briefSummary, 'Approved visible');
  assert.equal(data.pendingReviews[0].briefVersion, 1);
  assert.equal(data.pendingReviews[0].metric.kind, 'exact_match');
  assert.equal(data.pendingReviews[0].metric.base, 0.5);
  assert.equal(data.pendingReviews[0].capture.internalPath, undefined);
  assert.equal(data.activeRuns[0].metric, null);
  assert.equal(data.activeRuns[0].caseCount, null);
  assert.deepEqual(
    data.fits.map((f) => f.title),
    [fresh.title, 'Second idea', 'Third idea'],
  );
  const filtered = workspaceHome(ctx, { project: '   blue/search  ' });
  assert.equal(filtered.pendingCount, 0);
  assert.equal(filtered.activeCount, 1);
  assert.deepEqual(
    filtered.fits.map((f) => f.ideaId),
    [fresh.id],
  );
  assert.equal(workspaceHome(ctx, { project: 'other/hidden' }).pendingCount, 0);
  assert.equal(workspaceHome(ctx, { offset: 99 }).pendingCount, 1);
  assert.equal(workspaceHome(ctx, { offset: 99 }).nextOffset, null);
});
test('legacy measured precision survives missing or changed profiles without inferring meaning from fraction units', (t) => {
  const ctx = fixture(t);
  const config = getBenchmarkPlan(ctx, repo);
  const results = recorded(config.signature);
  results.metrics.push({ id: 'f1', label: 'F1', unit: 'fraction', base: 0.5, candidate: 1, delta: 0.5 });
  addRun(ctx, idea(ctx, 'Old'), 'old', {
    results,
    signature: config.signature,
    pinnedPlan: { signature: config.signature, metrics: [] },
  });
  const get = registry(workerTools).get('get_benchmark');
  assert.deepEqual(
    get(ctx, { runId: 'old' }).results.metrics.map((m) => m.kind),
    ['exact_match', 'mean'],
  );
  const newResult = compareOutputs(benchmark, [{ id: 'a', output: 0 }], [{ id: 'a', output: 1 }]);
  assert.deepEqual(
    newResult.metrics.map((m) => m.kind),
    ['exact_match', 'mean'],
  );
  const ctxOffline = { ...ctx, env: { DROPPED_WORKER_CONFIG: '/missing/fixture.json' } };
  assert.ok(get(ctxOffline, { runId: 'old' }).results.metrics.every((m) => m.kind === undefined));
  addRun(ctx, idea(ctx, 'Pinned benchmark'), 'pinned', {
    results,
    signature: config.signature,
    pinnedPlan: config,
  });
  assert.deepEqual(
    get(ctxOffline, { runId: 'pinned' }).results.metrics.map((m) => m.kind),
    ['exact_match', 'mean'],
  );
  addRun(ctx, idea(ctx, 'Other config'), 'other-config', {
    results: { ...results, signature: 'another' },
    signature: 'another',
  });
  assert.ok(get(ctx, { runId: 'other-config' }).results.metrics.every((m) => m.kind === undefined));
  assert.deepEqual(
    JSON.parse(ctx.db.prepare('SELECT results FROM experiment_runs WHERE id=?').get('old').results),
    results,
  );
});
test('experiment route round-trips the exact case and measure, rejects wrong owner and retains legacy chooser', (t) => {
  const ctx = fixture(t),
    i = idea(ctx, 'Experiment');
  addRun(ctx, i, 'target', { results: recorded('saved') });
  const route = registry(viewTools).get('dropped_workspace');
  const args = { runId: 'target', caseId: 'cutoff', metricId: 'match' };
  assert.deepEqual(route(ctx, args), {
    ...args,
    view: 'experiment',
    project: undefined,
    ideaId: i.id,
    local: false,
  });
  assert.equal(route(ctx, { ...args, view: 'benchmark' }).view, 'experiment');
  assert.equal(route(ctx, { view: 'benchmark', ideaId: i.id }).view, 'benchmark');
  assert.equal(route(ctx, {}).view, 'workspace');
  assert.equal(route(ctx, {}).explicitView, undefined);
  assert.equal(route(ctx, {view:'workspace'}).explicitView, true);
  assert.throws(() => route({ ...ctx, owner: 'other' }, args), /not found/);
  assert.throws(() => route(ctx, { ...args, caseId: 'unknown' }), /case is unavailable/);
  assert.throws(() => route(ctx, { ...args, metricId: 'unknown' }), /metric is unavailable/);
  assert.throws(() => route(ctx, { caseId: 'cutoff' }), /Select an experiment/);
});

test('pagination preserves every pending review and the shortlist honors the injected run history', (t) => {
  const ctx = fixture(t);
  for (let n = 0; n < 23; n++) {
    const id = 'page-' + String(n).padStart(2, '0');
    addRun(ctx, idea(ctx, id), id, { results: recorded('saved') });
  }
  const id = idea(ctx, 'Existing run from history service');
  fit(ctx, id, repo, 98);
  const projected = {
    ...ctx,
    services: { ...ctx.services, listRunsForIdea: () => [{ repo: repo.toUpperCase() }] },
  };
  const first = workspaceHome(projected);
  const next = workspaceHome(projected, { offset: first.nextOffset });
  assert.equal(first.pendingCount, 23);
  assert.equal(first.nextOffset, 20);
  assert.equal(next.nextOffset, null);
  assert.equal(new Set([...first.pendingReviews, ...next.pendingReviews].map((row) => row.runId)).size, 23);
  assert.deepEqual(first.fits, []);
  assert.equal(workspaceHome(ctx).fits[0].ideaId, id.id);
});

test('short project names open the canonical Workspace and filter both runs and new ideas', (t) => {
  const ctx = fixture(t);
  const canonical = 'jayozer/jevzero';
  ctx.services.listSelectedRepos = () => [{fullName:canonical}];
  const measured = idea(ctx, 'Tried on JevZero');
  addRun(ctx, measured, 'review-jevzero', {project:canonical, results:recorded('saved')});
  const fresh = idea(ctx, 'Try this next');
  fit(ctx, fresh, canonical, 90);
  const home = workspaceHome(ctx, {project:'Jev_zero'});
  assert.deepEqual(home.pendingReviews.map(r => r.runId), ['review-jevzero']);
  assert.deepEqual(home.fits.map(f => f.ideaId), [fresh.id]);
  const route = registry(viewTools).get('dropped_workspace');
  assert.equal(route(ctx, {project:'Jev_zero'}).project, canonical);
  ctx.services.listSelectedRepos = () => [{fullName:canonical}, {fullName:'other/jevzero'}];
  assert.throws(() => route(ctx, {project:'Jev_zero'}), /Choose the full repository name/);
  assert.throws(() => workspaceHome(ctx, {project:'Jev_zero'}), /Choose the full repository name/);
});
