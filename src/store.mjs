import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { checkProviderId, requireBuildProvider } from './build-options.mjs';
import { getTasteReview, publicReviewRuns } from './taste-review.mjs';
import { readPublicSource } from './source.mjs';
import { projectLabelMatches, resolveRepositoryName } from './repository-name.mjs';
import { DatabaseSync } from 'node:sqlite';
import { getRepoEvidence, getRepoHead, listSelectedRepos, getXPost } from './providers.mjs';
import { enqueueRun, getBenchmarkPlan, listRunsForIdea, getRun } from './worker.mjs';

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS ideas (
      owner TEXT NOT NULL, id TEXT NOT NULL, dedup TEXT NOT NULL, title TEXT NOT NULL,
      url TEXT, text TEXT NOT NULL DEFAULT '', source TEXT NOT NULL, digest TEXT NOT NULL,
      project TEXT, state TEXT NOT NULL DEFAULT 'outstanding', until TEXT,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      PRIMARY KEY(owner,id), UNIQUE(owner,dedup)
    );
    CREATE TABLE IF NOT EXISTS idea_notes (owner TEXT NOT NULL, ideaId TEXT NOT NULL, id TEXT NOT NULL, note TEXT NOT NULL, createdAt TEXT NOT NULL, PRIMARY KEY(owner,id), FOREIGN KEY(owner,ideaId) REFERENCES ideas(owner,id));
    CREATE TABLE IF NOT EXISTS fits (
      owner TEXT NOT NULL, ideaId TEXT NOT NULL, repository TEXT NOT NULL, baseSha TEXT NOT NULL,
      sourceDigest TEXT NOT NULL, payload TEXT NOT NULL, score INTEGER NOT NULL, updatedAt TEXT NOT NULL,
      PRIMARY KEY(owner,ideaId,repository), FOREIGN KEY(owner,ideaId) REFERENCES ideas(owner,id)
    );
    CREATE TABLE IF NOT EXISTS briefs (
      owner TEXT NOT NULL, ideaId TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(owner,ideaId,version), FOREIGN KEY(owner,ideaId) REFERENCES ideas(owner,id)
    );
    CREATE TABLE IF NOT EXISTS policies (owner TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS decisions (owner TEXT NOT NULL, runId TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(owner,runId));
    CREATE TABLE IF NOT EXISTS daily_runs (owner TEXT NOT NULL, day TEXT NOT NULL, runId TEXT NOT NULL, PRIMARY KEY(owner,day));
  `);
  return db;
}

const digest = (text) => createHash('sha256').update(text).digest('hex');
const now = (ctx) => (ctx.clock?.() ?? new Date()).toISOString();
const required = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + ' is required.');
  return value.trim();
};
const dependencies = (ctx) => ({
  getRepoEvidence,
  getRepoHead,
  listSelectedRepos,
  getXPost,
  readPublicSource,
  getBenchmarkPlan,
  listRunsForIdea,
  getRun,
  enqueueRun,
  ...ctx.services,
});
function selectedProjectNames(ctx) {
  return dependencies(ctx).listSelectedRepos(ctx).map(repo => repo.fullName);
}

export function projectName(ctx, input) {
  if (!input?.trim()) return input;
  return resolveRepositoryName(input, selectedProjectNames(ctx)) ?? input.trim();
}

export function normalizedUrl(input) {
  const u = new URL(input);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
    throw new Error('Use an HTTP or HTTPS source link without credentials.');
  if (
    ['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com', 'mobile.x.com'].includes(
      u.hostname.toLowerCase(),
    )
  ) {
    const post = /^\/(?:i\/web|[A-Za-z0-9_]+)\/status\/(\d+)\/?$/.exec(u.pathname);
    if (post) return 'https://x.com/i/web/status/' + post[1];
  }
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key)) u.searchParams.delete(key);
  return u.href;
}

export function saveIdea(ctx, { url, text = '', title, source, project }) {
  const link = url ? normalizedUrl(url) : null;
  const body = String(text ?? '')
    .trim()
    .slice(0, 200000);
  if (!body && !link) throw new Error('Paste a link or source text to save.');
  const key = link || 'text:' + digest(body);
  const provenance = source || (body ? 'user_text' : 'link');
  const { db, owner } = ctx;
  const existing = db.prepare('SELECT * FROM ideas WHERE owner=? AND dedup=?').get(owner, key);
  if (existing) {
    // A sync refreshes its own source. Manually pasting a URL cannot silently replace verified publisher text.
    if (body && (provenance === existing.source || existing.source === 'link' || provenance === 'x_api')) {
      db.prepare('UPDATE ideas SET text=?,source=?,digest=?,updatedAt=? WHERE owner=? AND id=?').run(
        body,
        provenance,
        digest(body),
        now(ctx),
        owner,
        existing.id,
      );
    }
    return readIdea(ctx, existing.id);
  }
  const id = randomUUID();
  const label = (title || (body ? body.split('\n')[0] : new URL(link).hostname)).slice(0, 240);
  db.prepare(
    'INSERT INTO ideas(owner,id,dedup,title,url,text,source,digest,project,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  ).run(owner, id, key, label, link, body, provenance, digest(body), projectName(ctx, project) || null, now(ctx), now(ctx));
  return readIdea(ctx, id);
}

function readIdea(ctx, id) {
  const idea = ctx.db
    .prepare(
      'SELECT id,title,url,text,source,digest,project,state,until,createdAt,updatedAt FROM ideas WHERE owner=? AND id=?',
    )
    .get(ctx.owner, id);
  if (!idea) throw new Error('Idea unavailable in this workspace.');
  return { ...idea };
}
export function listIdeas(ctx, options = {}) {
  const ideas = ctx.db
    .prepare(
      'SELECT id,title,url,source,project,state,until,createdAt,updatedAt FROM ideas WHERE owner=? ORDER BY updatedAt DESC,id',
    )
    .all(ctx.owner);
  const selected = options.project ? selectedProjectNames(ctx) : [];
  const project = resolveRepositoryName(options.project, selected) ?? options.project;
  return ideas.filter(
    (i) =>
      (!project || projectLabelMatches(i.project, project, selected)) &&
      (!options.query || i.title.toLowerCase().includes(options.query.toLowerCase())),
  );
}
function latestBrief(ctx, id) {
  const row = ctx.db
    .prepare('SELECT payload FROM briefs WHERE owner=? AND ideaId=? ORDER BY version DESC LIMIT 1')
    .get(ctx.owner, id);
  return row ? JSON.parse(row.payload) : null;
}
export function getIdea(ctx, id) {
  const idea = readIdea(ctx, id);
  const fits = ctx.db
    .prepare('SELECT payload FROM fits WHERE owner=? AND ideaId=? AND sourceDigest=? ORDER BY score DESC')
    .all(ctx.owner, id, idea.digest)
    .map((r) => JSON.parse(r.payload));
  const runs = publicReviewRuns(ctx, dependencies(ctx).listRunsForIdea(ctx, id))
    .map(run => run.blindPending ? run : { ...run, decision: getDecision(ctx, run.id) });
  const notes = ctx.db
    .prepare('SELECT id,note,createdAt FROM idea_notes WHERE owner=? AND ideaId=? ORDER BY createdAt,id')
    .all(ctx.owner, id);
  return { idea, fits, brief: latestBrief(ctx, id), runs, notes };
}
export function replaceSource(ctx, id, snapshot) {
  const before = readIdea(ctx, id);
  if (before.url !== snapshot.url) throw new Error('This source changed. Open the idea again.');
  const text = required(snapshot.text, 'Readable source').slice(0, 200000);
  ctx.db
    .prepare('UPDATE ideas SET text=?,title=?,source=?,digest=?,updatedAt=? WHERE owner=? AND id=?')
    .run(
      text,
      snapshot.title || before.title,
      snapshot.source === 'x_embed' ? 'x_embed' : 'retrieved',
      digest(text),
      now(ctx),
      ctx.owner,
      id,
    );
  return readIdea(ctx, id);
}
export function triage(ctx, { ideaId, action, until }) {
  const idea = readIdea(ctx, ideaId);
  if (idea.state === 'rejected' && !['restore', 'reject'].includes(action))
    throw new Error('Restore this idea first.');
  const state = { try: 'discussing', later: 'deferred', reject: 'rejected', restore: 'outstanding' }[action];
  if (!state) throw new Error('Choose Try this, Revisit later, Reject, or Restore.');
  const due = action === 'later' ? new Date(until) : null;
  if (due && (!Number.isFinite(due.valueOf()) || due <= new Date(now(ctx))))
    throw new Error('Choose a future revisit time.');
  ctx.db
    .prepare('UPDATE ideas SET state=?,until=?,updatedAt=? WHERE owner=? AND id=?')
    .run(state, due?.toISOString() || null, now(ctx), ctx.owner, ideaId);
  return readIdea(ctx, ideaId);
}
export function addNote(ctx, { ideaId, note }) {
  readIdea(ctx, ideaId);
  const id = randomUUID(),
    text = required(note, 'Discussion note'),
    createdAt = now(ctx);
  ctx.db.prepare('INSERT INTO idea_notes VALUES(?,?,?,?,?)').run(ctx.owner, ideaId, id, text, createdAt);
  return { id, ideaId, note: text, createdAt };
}
export function assignProject(ctx, { ideaId, project }) {
  const existing = readIdea(ctx, ideaId);
  project = projectName(ctx, project);
  if (existing.project === (project || null)) return existing;
  ctx.db
    .prepare('UPDATE ideas SET project=?,updatedAt=? WHERE owner=? AND id=?')
    .run(project || null, now(ctx), ctx.owner, ideaId);
  ctx.db.prepare('DELETE FROM fits WHERE owner=? AND ideaId=?').run(ctx.owner, ideaId);
  return readIdea(ctx, ideaId);
}
function available(ctx, idea) {
  return idea.state === 'outstanding' || (idea.state === 'deferred' && idea.until <= now(ctx));
}
function selectedFit(ctx, ideaId, repository) {
  const row = ctx.db
    .prepare(
      'SELECT f.payload FROM fits f JOIN ideas i ON i.owner=f.owner AND i.id=f.ideaId WHERE f.owner=? AND f.ideaId=? AND f.repository=? COLLATE NOCASE AND f.sourceDigest=i.digest ORDER BY f.updatedAt DESC LIMIT 1',
    )
    .get(ctx.owner, ideaId, repository);
  if (!row) throw new Error('Verify a source quote and repo reference for this idea first.');
  return JSON.parse(row.payload);
}
export async function verifyFit(ctx, args) {
  const { ideaId, path, reason, test } = args;
  const selected = selectedProjectNames(ctx);
  const repository = resolveRepositoryName(args.repository, selected) ?? args.repository;
  const idea = readIdea(ctx, ideaId);
  const sourceQuote = required(args.sourceQuote, 'Source quote');
  const repoQuote = required(args.repoQuote, 'Repository quote');
  if (!idea.text.includes(sourceQuote)) throw new Error('The quote does not occur in the saved source text.');
  const deps = dependencies(ctx);
  const evidence = await deps.getRepoEvidence(ctx, { repository, path });
  if (!evidence.text.includes(repoQuote))
    throw new Error('The repo quote does not occur in the pinned file.');
  const plan = await deps.getBenchmarkPlan(ctx, repository);
  const breakdown = {
    verifiedEvidence: 40,
    projectAlignment: projectLabelMatches(idea.project, repository, selected) ? 30 : 15,
    testability: plan ? 20 : 10,
    boundedChange: args.bounded ? 10 : 0,
  };
  // Retain the exact original text and revision behind every score, even after the source changes.
  const fit = {
    ideaId,
    title: idea.title,
    source: idea.source,
    url: idea.url,
    repository,
    baseSha: evidence.sha,
    path: evidence.path,
    repoUrl: evidence.url,
    repoQuote,
    sourceQuote,
    reason: required(reason, 'Fit reason'),
    test: required(test, 'Smallest test'),
    score: Object.values(breakdown).reduce((a, b) => a + b, 0),
    breakdown,
    benchmarkId: plan?.id ?? null,
  };
  const current = readIdea(ctx, ideaId);
  if (current.digest !== idea.digest || current.project !== idea.project)
    throw new Error('Source updated during verification. Verify the new text.');
  ctx.db
    .prepare(
      `INSERT INTO fits VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner,ideaId,repository) DO UPDATE SET baseSha=excluded.baseSha,sourceDigest=excluded.sourceDigest,payload=excluded.payload,score=excluded.score,updatedAt=excluded.updatedAt`,
    )
    .run(ctx.owner, ideaId, repository, evidence.sha, idea.digest, JSON.stringify(fit), fit.score, now(ctx));
  return fit;
}
function ranked(ctx, project) {
  const selected = selectedProjectNames(ctx);
  const filter = resolveRepositoryName(project, selected);
  if (!selected.length || (project?.trim() && !filter)) return [];
  const repos = filter ? [filter] : selected;
  const injectedRuns = ctx.services?.listRunsForIdea;
  const skipRecorded = injectedRuns ? '' : `AND NOT EXISTS (
    SELECT 1 FROM experiment_runs r WHERE r.owner=f.owner AND r.idea_id=f.ideaId AND r.repo=f.repository COLLATE NOCASE)`;
  const values = ctx.db.prepare(
    `SELECT f.payload FROM fits f JOIN ideas i ON i.owner=f.owner AND i.id=f.ideaId
     WHERE f.owner=? AND i.digest=f.sourceDigest AND (i.state='outstanding' OR (i.state='deferred' AND i.until<=?))
       AND f.repository COLLATE NOCASE IN (${repos.map(() => '?').join(',')}) ${skipRecorded}
     ORDER BY f.score DESC,f.updatedAt DESC,f.ideaId,f.repository`,
  ).all(ctx.owner, now(ctx), ...repos).map(row => JSON.parse(row.payload));
  if (!injectedRuns) return values;
  const histories = new Map();
  return values.filter(fit => {
    if (!histories.has(fit.ideaId)) histories.set(fit.ideaId, injectedRuns(ctx, fit.ideaId));
    return !histories.get(fit.ideaId).some(run => run.repo?.toLowerCase() === fit.repository.toLowerCase());
  });
}
export function shortlist(ctx, project) {
  const chosen = [];
  for (const fit of ranked(ctx, project)) {
    if (!chosen.some((item) => item.ideaId === fit.ideaId)) chosen.push(fit);
    if (chosen.length === 3) break;
  }
  return chosen;
}

export async function saveBrief(ctx, args, { onlyIfMissing = false } = {}) {
  const { ideaId } = args;
  const repository = projectName(ctx, args.repository) ?? null;
  const idea = readIdea(ctx, ideaId);
  if (idea.state === 'rejected') throw new Error('Restore this idea first.');
  const fit = repository ? selectedFit(ctx, ideaId, repository) : null;
  const plan = await dependencies(ctx).getBenchmarkPlan(ctx, repository);
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const existing = latestBrief(ctx, ideaId);
    if (onlyIfMissing && existing) {
      ctx.db.exec('COMMIT');
      return existing;
    }
    const current = readIdea(ctx, ideaId);
    if (
      current.digest !== idea.digest ||
      current.state === 'rejected' ||
      (repository && JSON.stringify(selectedFit(ctx, ideaId, repository)) !== JSON.stringify(fit))
    ) {
      throw new Error('The idea or fit changed while preparing the brief. Review the current evidence.');
    }
    const title = args.title === undefined ? existing?.title : required(args.title, 'Experiment title');
    if (title && title.length > 120) throw new Error('Use an experiment title of at most 120 characters.');
    const brief = {
      ideaId,
      repository,
      ...(title ? { title } : {}),
      baseSha: fit?.baseSha ?? null,
      sourceDigest: idea.digest,
      change: required(args.change, 'Proposed change'),
      constraints: args.constraints || '',
      test: required(args.test, 'Test'),
      metric: required(args.metric, 'Proposed metric'),
      win: required(args.win, 'Proposed success criterion'),
      benchmarkId: plan?.id ?? null,
      benchmarkPlan: plan ?? null,
      evidence: fit,
      version: (existing?.version ?? 0) + 1,
    };
    ctx.db
      .prepare('INSERT INTO briefs VALUES(?,?,?,?)')
      .run(ctx.owner, ideaId, brief.version, JSON.stringify(brief));
    ctx.db.exec('COMMIT');
    return brief;
  } catch (error) {
    ctx.db.exec('ROLLBACK');
    throw error;
  }
}
export function getPolicy(ctx) {
  const row = ctx.db.prepare('SELECT payload FROM policies WHERE owner=?').get(ctx.owner);
  const policy = row ? JSON.parse(row.payload) : { enabled: false, threshold: 80, repositories: [], timezone: 'UTC' };
  return { buildProvider: 'docker_api', ...policy };
}
export async function setPolicy(ctx, { enabled, threshold = 80, repositories = [], timezone = 'UTC', buildProvider = getPolicy(ctx).buildProvider }) {
  checkProviderId(buildProvider);
  new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100)
    throw new Error('Threshold must be between 0 and 100.');
  const unique = [...new Set(repositories)];
  if (unique.length > 50 || (enabled && !unique.length))
    throw new Error('Pick 1–50 repositories to enable automatic builds.');
  if (enabled) {
    await requireBuildProvider(ctx, buildProvider);
    const selected = await dependencies(ctx).listSelectedRepos(ctx);
    if (!unique.every((r) => selected.some((item) => item.fullName === r)))
      throw new Error('Automatic builds require explicitly selected repositories.');
  }
  const value = { enabled: Boolean(enabled), threshold, repositories: unique, timezone, buildProvider };
  ctx.db
    .prepare('INSERT INTO policies VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload')
    .run(ctx.owner, JSON.stringify(value));
  return value;
}
function checkCurrent(ctx, brief, auto, provider) {
  const idea = readIdea(ctx, brief.ideaId);
  if (idea.digest !== brief.sourceDigest || latestBrief(ctx, idea.id)?.version !== brief.version)
    throw new Error('Brief or source changed. Review the current version.');
  if (idea.state === 'rejected' || (idea.state === 'deferred' && idea.until > now(ctx)))
    throw new Error('This idea is rejected or deferred.');
  const fit = brief.repository ? selectedFit(ctx, idea.id, brief.repository) : null;
  if (
    fit &&
    (fit.baseSha !== brief.baseSha ||
      fit.path !== brief.evidence.path ||
      fit.repoQuote !== brief.evidence.repoQuote ||
      fit.sourceQuote !== brief.evidence.sourceQuote)
  )
    throw new Error('The verified fit has changed. Save a fresh brief.');
  if (auto) {
    const policy = getPolicy(ctx);
    if (
      !available(ctx, idea) ||
      !policy.enabled ||
      policy.buildProvider !== provider ||
      !policy.repositories.includes(brief.repository) ||
      fit.score < policy.threshold
    )
      throw new Error('Automatic build authorization is no longer valid.');
  }
}
export async function validateQueuedRun(ctx, run) {
  const { brief } = run;
  if (run.buildProvider && run.buildProvider !== 'docker_api' && ctx.owner !== (ctx.env?.DROPPED_OWNER_ID || 'owner')) {
    throw new Error('A subscription build requires the local worker owner.');
  }
  checkCurrent(ctx, brief, run.mode === 'auto', run.buildProvider ?? 'docker_api');
  const deps = dependencies(ctx);
  if (brief.repository) {
    const head = await deps.getRepoHead(ctx, { repository: brief.repository });
    if (run.mode === 'auto') {
      const idea = readIdea(ctx, brief.ideaId);
      const source =
        idea.source === 'x_api'
          ? await deps.getXPost(ctx, { url: idea.url })
          : ['retrieved', 'x_embed'].includes(idea.source)
            ? await deps.readPublicSource(idea.url)
            : idea;
      if (!source.text?.includes(brief.evidence.sourceQuote))
        throw new Error('Source no longer supports this quote. Recheck the idea.');
    }
    if (head.sha !== brief.baseSha)
      throw new Error('The base revision changed. Recheck fit and create a new brief.');
  }
  const plan = await deps.getBenchmarkPlan(ctx, brief.repository);
  if (
    !plan ||
    !brief.benchmarkId ||
    plan.id !== brief.benchmarkId ||
    (brief.benchmarkPlan && (brief.benchmarkPlan.signature ? plan.signature !== brief.benchmarkPlan.signature : JSON.stringify(plan) !== JSON.stringify(brief.benchmarkPlan)))
  )
    throw new Error(
      'A current benchmark adapter is required. Configure the project test and save a fresh brief.',
    );
  checkCurrent(ctx, brief, run.mode === 'auto', run.buildProvider ?? 'docker_api');
}
export async function approveBuild(ctx, { ideaId, version, buildProvider = 'local_chatgpt' }) {
  const brief = latestBrief(ctx, ideaId);
  if (!brief || brief.version !== version) throw new Error('Approve the current version of the brief.');
  await requireBuildProvider(ctx, buildProvider);
  await validateQueuedRun(ctx, { brief, mode: 'manual', buildProvider });
  return dependencies(ctx).enqueueRun(ctx, {
    ideaId,
    repo: brief.repository,
    baseSha: brief.baseSha,
    briefVersion: version,
    brief,
    mode: 'manual',
    buildProvider,
    occurrence: 'manual:' + ideaId + ':' + version,
  });
}

export async function autoRun(ctx) {
  const policy = getPolicy(ctx);
  if (!policy.enabled) return { status: 'disabled' };
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: policy.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now(ctx)));
  const day = ['year', 'month', 'day'].map((k) => parts.find((p) => p.type === k).value).join('-');
  const occurrence = 'auto:' + day;
  const findPrior = () =>
    ctx.db
      .prepare(
        'SELECT runId FROM daily_runs WHERE owner=? AND day=? UNION ALL SELECT id AS runId FROM experiment_runs WHERE owner=? AND occurrence=? LIMIT 1',
      )
      .get(ctx.owner, day, ctx.owner, occurrence);
  const alreadyStarted = () => {
    const prior = findPrior();
    return prior ? { status: 'already_started', run: dependencies(ctx).getRun(ctx, prior.runId) } : null;
  };
  const prior = alreadyStarted();
  if (prior) return prior;
  const skipped = [];
  for (const fit of ranked(ctx).filter(
    (f) => policy.repositories.includes(f.repository) && f.score >= policy.threshold,
  )) {
    const deps = dependencies(ctx);
    const plan = await deps.getBenchmarkPlan(ctx, fit.repository);
    if (!plan) {
      skipped.push({ ideaId: fit.ideaId, reason: 'No runnable benchmark configured.' });
      continue;
    }
    let brief = latestBrief(ctx, fit.ideaId);
    // Never replace a user's existing brief with an automatically generated one.
    if (!brief)
      brief = await saveBrief(
        ctx,
        {
          ideaId: fit.ideaId,
          repository: fit.repository,
          change: fit.reason,
          test: fit.test,
          metric: plan.primaryMetric,
          win: plan.criterion,
        },
        { onlyIfMissing: true },
      );
    if (brief.repository !== fit.repository || brief.baseSha !== fit.baseSha) {
      skipped.push({ ideaId: fit.ideaId, reason: 'Brief needs review.' });
      continue;
    }
    // Automatic builds cannot assume that free-text goals mean the same thing as a registered measurement.
    if (brief.metric !== plan.primaryMetric || brief.win !== plan.criterion) {
      skipped.push({
        ideaId: fit.ideaId,
        reason: 'The proposed success criterion needs owner review against the configured benchmark.',
      });
      continue;
    }
    try {
      await validateQueuedRun(ctx, { brief, mode: 'auto', buildProvider: policy.buildProvider });
    } catch (error) {
      skipped.push({ ideaId: fit.ideaId, reason: error.message });
      continue;
    }
    // enqueueRun also makes the occurrence unique, including across a crash before daily_runs is written.
    const run = await deps.enqueueRun(ctx, {
      ideaId: fit.ideaId,
      repo: fit.repository,
      baseSha: fit.baseSha,
      briefVersion: brief.version,
      brief,
      mode: 'auto',
      buildProvider: policy.buildProvider,
      occurrence,
    });
    ctx.db.prepare('INSERT OR IGNORE INTO daily_runs VALUES(?,?,?)').run(ctx.owner, day, run.id);
    return { status: 'started', run, skipped };
  }
  return alreadyStarted() ?? { status: 'no_qualifying_fit', skipped };
}
export function getDecision(ctx, runId) {
  const row = ctx.db.prepare('SELECT payload FROM decisions WHERE owner=? AND runId=?').get(ctx.owner, runId);
  return row ? JSON.parse(row.payload) : null;
}
export function decide(ctx, args) {
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const record = saveDecision(ctx, args);
    ctx.db.exec('COMMIT');
    return record;
  } catch (error) {
    ctx.db.exec('ROLLBACK');
    throw error;
  }
}

function saveDecision(ctx, { runId, decision, reason, expectedHead }) {
  const run = dependencies(ctx).getRun(ctx, runId);
  if (!run || run.status !== 'review' || !run.results)
    throw new Error('Review a finished benchmark before deciding.');
  if ((expectedHead && expectedHead !== run.headSha) ||
      (run.results.headSha && run.results.headSha !== run.headSha) ||
      (Object.hasOwn(run.results, 'baseSha') && run.results.baseSha !== run.baseSha)) {
    throw new Error('The tested revision changed. Reopen the experiment.');
  }
  if (!['keep', 'drop'].includes(decision)) throw new Error('Choose Keep or Drop.');
  const taste = getTasteReview(ctx, { runId });
  if (taste.pair && !taste.pair.vote) {
    throw new Error('Finish or skip the blind replay before saving a decision.');
  }
  const record = {
    runId,
    ...(taste.rating || taste.pair ? { taste } : {}),
    decision,
    reason: required(reason, 'Decision reason'),
    testedHead: run.headSha,
    baseSha: run.baseSha,
    briefVersion: run.briefVersion,
    results: run.results,
    capture: run.capture,
    createdAt: now(ctx),
  };
  ctx.db
    .prepare(
      'INSERT INTO decisions VALUES(?,?,?) ON CONFLICT(owner,runId) DO UPDATE SET payload=excluded.payload',
    )
    .run(ctx.owner, runId, JSON.stringify(record));
  return record;
}
