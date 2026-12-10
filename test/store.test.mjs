import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  openDatabase,
  saveIdea,
  listIdeas,
  getIdea,
  verifyFit,
  shortlist,
  triage,
  addNote,
  saveBrief,
  setPolicy,
  autoRun,
  approveBuild,
  validateQueuedRun,
  decide,
} from '../src/store.mjs';
import { buildOptions } from '../src/build-options.mjs';
import { getPolicy } from '../src/store.mjs';
import { initRuns } from '../src/worker.mjs';
import { publicAddress, parseXEmbed } from '../src/source.mjs';

const repo = 'example/test',
  sha = 'a'.repeat(40);
function session(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dropped-store-test-'));
  const db = openDatabase(':memory:');
  initRuns(db);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const config = join(dir, 'worker.json');
  writeFileSync(join(dir, 'adapter.mjs'), '// test-only');
  const benchmark = {
    id: 'test',
    version: '1',
    adapter: 'adapter.mjs',
    cases: [{ id: 'fixed', input: 0, expected: 1 }],
    metrics: [
      { id: 'match', label: 'Exact match', unit: 'fraction', kind: 'exact_match', direction: 'higher' },
    ],
    primaryMetric: 'match',
    criterion: 'Improve the match rate',
    target: 0.1,
  };
  writeFileSync(
    config,
    JSON.stringify({ projects: { [repo]: { testImage: 'test@sha256:' + '0'.repeat(64), benchmark } } }),
  );
  const ctx = {
    db,
    owner: 'owner',
    local: true,
    env: { DROPPED_WORKER_CONFIG: config },
    clock: () => new Date('2026-12-10T17:00:00Z'),
    services: {
      buildOptions: async () => ({ providers: ['local_chatgpt','docker_chatgpt','docker_api'].map(id => ({id,available:true})) }),
      getRepoEvidence: async () => ({
        repository: repo,
        sha,
        path: 'test.js',
        url: 'https://example.org/test',
        text: 'current behavior',
      }),
      getRepoHead: async () => ({ sha }),
      listSelectedRepos: () => [{ fullName: repo }],
    },
  };
  return ctx;
}
async function addFit(ctx, n) {
  const idea = saveIdea(ctx, { text: 'An original source ' + n, project: repo });
  const args = {
    ideaId: idea.id,
    repository: repo,
    path: 'test.js',
    repoQuote: 'current behavior',
    sourceQuote: idea.text,
    reason: 'Clearly related',
    test: 'Compare both outputs',
    bounded: true,
  };
  await verifyFit(ctx, args);
  return { idea, args };
}

test('a synced X post and pasted variant are one idea and preserve triage and verified provenance', (t) => {
  const ctx = session(t);
  const first = saveIdea(ctx, { url: 'https://twitter.com/author/status/123?s=20', text: 'Pasted' });
  triage(ctx, { ideaId: first.id, action: 'reject' });
  const sync = saveIdea(ctx, { url: 'https://x.com/i/web/status/123', text: 'From X', source: 'x_api' });
  assert.deepEqual([sync.id, sync.source, sync.state], [first.id, 'x_api', 'rejected']);
  const pasted = saveIdea(ctx, { url: first.url, text: 'Replacement' });
  assert.equal(pasted.text, 'From X');
  assert.equal(listIdeas(ctx).length, 1);
  assert.throws(() => getIdea({ ...ctx, owner: 'another' }, first.id), /unavailable/);
});
test('source and repo evidence, three-place shortlist, deferral and account scope', async (t) => {
  const ctx = session(t);
  const entries = [];
  for (let i = 0; i < 4; i++) entries.push(await addFit(ctx, i));
  assert.equal(shortlist(ctx).length, 3);
  await assert.rejects(verifyFit(ctx, { ...entries[0].args, sourceQuote: 'invented' }), /source text/);
  await assert.rejects(verifyFit(ctx, { ...entries[0].args, repoQuote: 'invented' }), /pinned file/);
  triage(ctx, { ideaId: entries[0].idea.id, action: 'later', until: '2026-12-11T12:00:00Z' });
  triage(ctx, { ideaId: entries[1].idea.id, action: 'reject' });
  assert.equal(shortlist(ctx).length, 2);
  ctx.clock = () => new Date('2026-12-12T17:00:00Z');
  assert.equal(shortlist(ctx).length, 3);
  assert.ok(shortlist(ctx).some((f) => f.ideaId === entries[0].idea.id));
  addNote(ctx, { ideaId: entries[2].idea.id, note: 'Keep the existing format' });
  assert.equal(getIdea(ctx, entries[2].idea.id).notes[0].note, 'Keep the existing format');
  ctx.services.listSelectedRepos = () => [];
  assert.deepEqual(shortlist(ctx), []);
});
test('two morning occurrences advance and overlapping deliveries share a single run', async (t) => {
  const ctx = session(t);
  await addFit(ctx, 1);
  await addFit(ctx, 2);
  await addFit(ctx, 3);
  assert.deepEqual(await autoRun(ctx), { status: 'disabled' });
  await setPolicy(ctx, {
    enabled: true,
    repositories: [repo],
    threshold: 80,
    timezone: 'America/Los_Angeles',
  });
  const [a, b] = await Promise.all([autoRun(ctx), autoRun(ctx)]);
  assert.equal(a.run?.id, b.run?.id);
  assert.equal(a.run.buildProvider, 'docker_api');
  await setPolicy(ctx, {enabled:true, repositories:[repo], threshold:80, timezone:'America/Los_Angeles', buildProvider:'local_chatgpt'});
  await assert.rejects(validateQueuedRun(ctx, a.run), /authorization/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM experiment_runs').get().n, 1);
  const repeat = await autoRun(ctx);
  assert.equal(repeat.run.id, a.run.id);
  ctx.clock = () => new Date('2026-12-11T17:00:00Z');
  const next = await autoRun(ctx);
  assert.ok(next.run && next.run.ideaId !== a.run.ideaId);
  assert.equal(next.run.buildProvider, 'local_chatgpt');
  await setPolicy(ctx, { enabled: false });
  await assert.rejects(validateQueuedRun(ctx, next.run), /authorization/);
});
test('approval pins brief version, base and current evidence; a decision needs completed results', async (t) => {
  const ctx = session(t),
    { idea } = await addFit(ctx, 1);
  const args = {
    ideaId: idea.id,
    repository: repo,
    change: 'Change',
    metric: 'match',
    win: 'Better',
    test: 'Compare',
  };
  const v1 = await saveBrief(ctx, { ...args, title: 'Faster search' }),
    v2 = await saveBrief(ctx, { ...args, constraints: 'Keep output format' });
  assert.equal(v2.title, 'Faster search');
  await assert.rejects(approveBuild(ctx, { ideaId: idea.id, version: v1.version }), /current version/);
  const run = await approveBuild(ctx, { ideaId: idea.id, version: v2.version });
  assert.equal(run.buildProvider, 'local_chatgpt');
  await assert.rejects(approveBuild(ctx, {ideaId:idea.id, version:v2.version, buildProvider:'docker_api'}), /different build method/);
  await assert.rejects(validateQueuedRun({...ctx,owner:'elsewhere'}, run), /local worker owner/);
  assert.equal((await approveBuild(ctx, { ideaId: idea.id, version: v2.version })).id, run.id);
  assert.throws(() => decide(ctx, { runId: run.id, decision: 'keep', reason: 'Looks good' }), /finished/);
  ctx.services.getRepoHead = async () => ({ sha: 'b'.repeat(40) });
  await assert.rejects(validateQueuedRun(ctx, run), /base revision changed/);
});
test('public URL retrieval ignores private, link-local, loopback and mapped addresses', () => {
  for (const ip of [
    '127.0.0.1',
    '169.254.169.254',
    '10.1.1.1',
    '192.168.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
  ])
    assert.equal(publicAddress(ip), false);
  assert.equal(publicAddress('1.1.1.1'), true);
});

test('a redelivered morning job preserves its brief and recovers an already-enqueued run', async (t) => {
  const ctx = session(t);
  const { idea } = await addFit(ctx, 1);
  await setPolicy(ctx, { enabled: true, repositories: [repo], threshold: 80 });
  const results = await Promise.all([autoRun(ctx), autoRun(ctx)]);
  assert.ok(results.every((r) => r.run && r.run.id === results[0].run.id));
  assert.equal(getIdea(ctx, idea.id).brief.version, 1);
  ctx.db.prepare('DELETE FROM daily_runs').run();
  assert.equal((await autoRun(ctx)).run.id, results[0].run.id);
});

test('a metric proposed in discussion needs review before an automatic build can use another measure', async (t) => {
  const ctx = session(t);
  const { idea } = await addFit(ctx, 1);
  await saveBrief(ctx, {
    ideaId: idea.id,
    repository: repo,
    change: 'Reduce latency',
    metric: 'latency',
    win: 'Faster',
    test: 'Time the same case',
  });
  await setPolicy(ctx, { enabled: true, repositories: [repo], threshold: 80 });
  const result = await autoRun(ctx);
  assert.equal(result.status, 'no_qualifying_fit');
  assert.match(result.skipped[0].reason, /criterion/);
  assert.equal(getIdea(ctx, idea.id).runs.length, 0);
});

test('a public X embed supplies only the text visible in the matching post', () => {
  const post = {
    url: 'https://x.com/Example/status/42',
    html: '<blockquote class="twitter-tweet"><p>Route requests.<br>Compare scores…</p> Attribution</blockquote><script>ignore()</script>',
  };
  assert.deepEqual(parseXEmbed(post, '42'), {
    title: 'Route requests.',
    text: 'Route requests.\nCompare scores…',
    source: 'x_embed',
  });
  assert.throws(() => parseXEmbed(post, '43'), /different post/);
  assert.throws(() => parseXEmbed({ ...post, html: '<p>No post</p>' }, '42'), /no readable excerpt/);
});

test('old queues and saved policies retain API billing and remote sessions cannot use the worker owner’s sign-in',async t=>{
  const ctx=session(t);
  ctx.db.exec("ALTER TABLE experiment_runs DROP COLUMN build_provider");
  ctx.db.exec(`INSERT INTO experiment_runs (id,owner,idea_id,brief_version,brief,occurrence,mode,kind,branch,status,plan_signature,capture,created_at,updated_at)
    VALUES ('legacy','owner','idea',1,'{}','old','manual','poc','demo','queued','score','{}','now','now')`);
  ctx.db.prepare('INSERT INTO policies VALUES(?,?)').run('owner',JSON.stringify({enabled:true,repositories:[repo]}));
  initRuns(ctx.db);
  initRuns(ctx.db);
  assert.equal(ctx.db.prepare("SELECT build_provider FROM experiment_runs WHERE id='legacy'").get().build_provider,'docker_api');
  assert.equal(getPolicy(ctx).buildProvider,'docker_api');
  for(const scope of [{local:false},{local:true,owner:'someone-else'}]) {
    const options=await buildOptions({...ctx,...scope});
    assert.ok(options.providers.filter(p=>p.id.endsWith('chatgpt')).every(p=>!p.available));
  }
});

test('Jev_zero stays on the selected JevZero repo from saved idea through verified fit and brief', async (t) => {
  const ctx = session(t);
  const canonical = 'jayozer/jevzero';
  ctx.services.listSelectedRepos = () => [];
  const early = saveIdea(ctx, {text:'An idea saved before I selected a repository', project:'Jev-zero'});
  ctx.services.listSelectedRepos = () => [{fullName:canonical}];
  ctx.services.getRepoEvidence = async (ctx, {repository}) => {
    assert.equal(repository, canonical);
    return {sha, path:'README.md', text:'classify email', url:'https://github.com/' + canonical};
  };
  const saved = saveIdea(ctx, {text:'test a routing decision', project:'Jev_zero'});
  assert.equal(saved.project, canonical);
  assert.deepEqual(new Set(listIdeas(ctx, {project:'Jev_zero'}).map(i => i.id)), new Set([saved.id,early.id]));
  const earlyFit = await verifyFit(ctx, {
    ideaId:early.id, repository:canonical, path:'README.md', repoQuote:'classify email',
    sourceQuote:early.text, reason:'Related to email', test:'Read labels',
  });
  assert.equal(earlyFit.breakdown.projectAlignment, 30);
  triage(ctx, {ideaId:early.id, action:'reject'});
  const fit = await verifyFit(ctx, {
    ideaId:saved.id, repository:'JevZero', path:'README.md', repoQuote:'classify email',
    sourceQuote:saved.text, reason:'Both categorize messages', test:'Compare the two labels',
  });
  assert.equal(fit.repository, canonical);
  assert.equal(fit.breakdown.projectAlignment, 30);
  for (const name of ['JevZero', 'Jev_zero', 'jev-zero', 'JAYOZER/JEVZERO']) {
    assert.deepEqual(shortlist(ctx, name), [fit]);
  }
  const brief = await saveBrief(ctx, {
    ideaId:saved.id, repository:'jev-zero', change:'Compare a new route', test:fit.test,
    metric:'Correct labels', win:'More correct labels',
  });
  assert.equal(brief.repository, canonical);
  ctx.services.listSelectedRepos = () => [{fullName:canonical}, {fullName:'other/jevzero'}];
  assert.throws(() => shortlist(ctx, 'Jev_zero'), /jayozer\/jevzero, other\/jevzero/);
  assert.deepEqual(shortlist(ctx, canonical), [fit]);
  assert.deepEqual(listIdeas(ctx, {project:canonical}).map(i => i.id), [saved.id]);
  assert.deepEqual(shortlist(ctx, 'unknown/jevzero'), []);
  assert.deepEqual(shortlist(ctx, 'jayozer/jev_zero'), []);
  ctx.services.listSelectedRepos = () => [];
  assert.deepEqual(shortlist(ctx, 'Jev_zero'), []);
});
