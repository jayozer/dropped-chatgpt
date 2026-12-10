import { randomUUID } from 'node:crypto';
import { checkProviderId } from './build-options.mjs';
import { initTaste } from './taste-review.mjs';
import { getBenchmarkPlan } from './run-benchmark.mjs';

export function initRuns(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS experiment_runs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, idea_id TEXT NOT NULL, repo TEXT,
    base_sha TEXT, brief_version INTEGER NOT NULL, brief TEXT NOT NULL, occurrence TEXT NOT NULL,
    mode TEXT NOT NULL, build_provider TEXT NOT NULL DEFAULT 'docker_api', kind TEXT NOT NULL, branch TEXT NOT NULL, status TEXT NOT NULL,
    plan_signature TEXT NOT NULL, head_sha TEXT, pr TEXT, results TEXT, capture TEXT NOT NULL,
    worker_ref TEXT, error TEXT, claim TEXT, lease_until INTEGER, candidate_dir TEXT, build_resume TEXT,
    attempt INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(owner,occurrence));
    CREATE TABLE IF NOT EXISTS run_local_capture (
      run_id TEXT PRIMARY KEY REFERENCES experiment_runs(id) ON DELETE CASCADE,
      owner TEXT NOT NULL, revision TEXT NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS experiment_identity ON experiment_runs
      (owner,idea_id,COALESCE(repo,''),brief_version);
    CREATE INDEX IF NOT EXISTS experiment_queue ON experiment_runs(status,created_at);`);
  // Serialize migrations when the plugin and background worker start together.
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(experiment_runs)').all().map(column => column.name);
    if (!columns.includes('build_resume')) db.exec('ALTER TABLE experiment_runs ADD COLUMN build_resume TEXT');
    if (!columns.includes('build_provider')) {
      db.exec("ALTER TABLE experiment_runs ADD COLUMN build_provider TEXT NOT NULL DEFAULT 'docker_api'");
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  initTaste(db);
}

const parse = (x) => (x == null ? null : JSON.parse(x));
const now = () => new Date().toISOString();

export function toRun(r) {
  return {
    id: r.id,
    ideaId: r.idea_id,
    repo: r.repo,
    baseSha: r.base_sha,
    briefVersion: r.brief_version,
    brief: parse(r.brief),
    occurrence: r.occurrence,
    mode: r.mode,
    buildProvider: r.build_provider,
    kind: r.kind,
    status: r.status,
    branch: r.branch,
    headSha: r.head_sha,
    pr: parse(r.pr),
    results: parse(r.results),
    capture: parse(r.capture),
    error: r.error,
    workerRef: r.worker_ref,
    attempt: r.attempt,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
export function rowFor(ctx, id) {
  const row = ctx.db.prepare('SELECT * FROM experiment_runs WHERE owner=? AND id=?').get(ctx.owner, id);
  if (!row) throw new Error('Run not found.');
  return row;
}
export function getRun(ctx, id) {
  return toRun(rowFor(ctx, id));
}
export function listRunsForIdea(ctx, ideaId) {
  return ctx.db
    .prepare('SELECT * FROM experiment_runs WHERE owner=? AND idea_id=? ORDER BY created_at DESC,id DESC')
    .all(ctx.owner, ideaId)
    .map(toRun);
}

// Only the approved-brief and authorized scheduler paths call this internal function.
export function enqueueRun(
  ctx,
  { ideaId, repo = null, baseSha = null, briefVersion, brief, occurrence, mode = 'manual', kind, buildProvider },
) {
  if (
    !ctx.owner ||
    !ideaId ||
    !occurrence ||
    !Number.isInteger(briefVersion) ||
    briefVersion <= 0 ||
    !brief ||
    typeof brief !== 'object' ||
    !['manual', 'auto'].includes(mode)
  )
    throw new Error('Invalid build authorization.');
  kind ??= repo ? 'existing' : 'poc';
  if (
    repo
      ? kind !== 'existing' ||
        !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo) ||
        !/^[a-f0-9]{40}$/.test(baseSha ?? '')
      : kind !== 'poc' || mode !== 'manual' || baseSha != null
  )
    throw new Error('A repository run needs its pinned commit. A POC needs manual authorization.');
  const prior = ctx.db.prepare(
    'SELECT * FROM experiment_runs WHERE owner=? AND (occurrence=? OR (idea_id=? AND repo IS ? AND brief_version=?)) ORDER BY created_at LIMIT 1',
  );
  const existing = prior.get(ctx.owner, occurrence, ideaId, repo, briefVersion);
  if (existing) {
    if (mode === 'manual' && buildProvider && existing.build_provider !== buildProvider) {
      throw new Error('This brief already has an authorized run with a different build method. Open the existing experiment.');
    }
    return toRun(existing);
  }
  const provider = checkProviderId(buildProvider ?? (mode === 'manual' ? 'local_chatgpt' : 'docker_api'));
  const plan = getBenchmarkPlan(ctx, repo);
  if (
    !plan ||
    brief.benchmarkId !== plan.id ||
    (brief.benchmarkPlan?.signature && brief.benchmarkPlan.signature !== plan.signature)
  )
    throw new Error('Approve a brief with the current configured benchmark.');
  const id = randomUUID(),
    date = now();
  ctx.db
    .prepare(
      `INSERT INTO experiment_runs
    (id,owner,idea_id,repo,base_sha,brief_version,brief,occurrence,mode,build_provider,kind,branch,status,plan_signature,capture,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?) ON CONFLICT DO NOTHING`,
    )
    .run(
      id,
      ctx.owner,
      ideaId,
      repo,
      baseSha,
      briefVersion,
      JSON.stringify(brief),
      occurrence,
      mode,
      provider,
      kind,
      'dropped/' + id,
      plan.signature,
      JSON.stringify({ status: 'awaiting_worker' }),
      date,
      date,
    );
  return toRun(prior.get(ctx.owner, occurrence, ideaId, repo, briefVersion));
}

export function claimRun(db, duration = 90_000) {
  const date = Date.now();
  db.prepare(
    `UPDATE experiment_runs SET status='failed',error='Worker lease expired. Retry this run to resume.',
    claim=NULL,lease_until=NULL,updated_at=? WHERE status='running' AND lease_until<=?`,
  ).run(now(), date);
  return db
    .prepare(
      `UPDATE experiment_runs SET status='running', claim=?,lease_until=?,attempt=attempt+1,error=NULL,updated_at=?
    WHERE id=(SELECT id FROM experiment_runs WHERE status='queued' ORDER BY created_at,id LIMIT 1) AND status='queued' RETURNING *`,
    )
    .get(randomUUID(), date + duration, now());
}

const mutable = new Set([
  'status',
  'claim',
  'lease_until',
  'head_sha',
  'pr',
  'results',
  'capture',
  'worker_ref',
  'candidate_dir',
  'build_resume',
  'error',
]);
export function checkpoint(db, row, values) {
  const fields = Object.keys(values);
  if (fields.some((k) => !mutable.has(k))) throw new Error('Invalid run checkpoint.');
  const write = db
    .prepare(
      'UPDATE experiment_runs SET ' +
        fields.map((k) => k + '=?').join(',') +
        ", updated_at=? WHERE id=? AND claim=? AND status='running' AND lease_until>?",
    )
    .run(...Object.values(values), now(), row.id, row.claim, Date.now());
  if (!write.changes) throw new Error('Worker lease lost.');
}

export function retryRun(ctx, id) {
  rowFor(ctx, id);
  ctx.db
    .prepare(
      `UPDATE experiment_runs SET status='queued',error=NULL,updated_at=? WHERE owner=? AND id=? AND status='failed'`,
    )
    .run(now(), ctx.owner, id);
  return getRun(ctx, id);
}

export function attachCapture(ctx, { runId, revision, url }) {
  const run = getRun(ctx, runId);
  let destination;
  try {
    destination = new URL(url);
  } catch {
    throw new Error('Provide an HTTPS link to the reviewed recording.');
  }
  if (
    destination.protocol !== 'https:' ||
    destination.username ||
    destination.password ||
    destination.href.length > 2048
  )
    throw new Error('Provide an HTTPS link to the reviewed recording.');
  if (run.status !== 'review' || !run.headSha || run.headSha !== revision)
    throw new Error('Capture must reference the revision used for the completed benchmark.');
  ctx.db
    .prepare('UPDATE experiment_runs SET capture=?,updated_at=? WHERE id=? AND owner=? AND head_sha=?')
    .run(
      JSON.stringify({
        status: 'ready',
        revision,
        url: destination.href,
        source: 'owner_attached',
        attachedAt: now(),
      }),
      now(),
      runId,
      ctx.owner,
      revision,
    );
  return getRun(ctx, runId);
}
