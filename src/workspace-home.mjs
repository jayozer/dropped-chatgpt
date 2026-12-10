import { listSelectedRepos } from './providers.mjs';
import { recordedMetrics } from './run-benchmark.mjs';
import { getBlindPending } from './taste-review.mjs';
import { shortlist } from './store.mjs';
import { resolveRepositoryName } from './repository-name.mjs';

const reviewPageSize = 20;
const parse = (value) => (value == null ? null : JSON.parse(value));

function captureSummary(raw, revision) {
  const capture = parse(raw);
  if (!capture) return null;
  const { status, source, mimeType, byteLength, sha256, url } = capture;
  if (source === 'local_capture' && capture.revision === revision) {
    return { status, source, revision, mimeType, byteLength, sha256 };
  }
  return {
    status,
    ...(source ? { source } : {}),
    ...(capture.revision ? { revision: capture.revision } : {}),
    ...(url ? { url } : {}),
  };
}

const runProjection = `
    SELECT r.id AS runId,r.idea_id AS ideaId,i.title,r.repo AS repository,r.status,r.base_sha AS baseSha,
      r.head_sha AS headSha,r.brief_version AS briefVersion,json_extract(r.brief,'$.change') AS briefSummary,
      json_extract(r.brief,'$.title') AS experimentTitle,json_extract(r.brief,'$.benchmarkId') AS benchmarkId,
      json_extract(r.brief,'$.benchmarkPlan') AS pinnedPlan,r.plan_signature AS planSignature,
      json_extract(r.results,'$.signature') AS resultSignature,json_extract(r.results,'$.headSha') AS measuredHead,
      json_extract(r.results,'$.kind') AS kind,json_extract(r.results,'$.caseCount') AS caseCount,
      json_extract(r.results,'$.primaryMetric') AS primaryMetric,json_extract(r.results,'$.metrics') AS metrics,
      json_extract(r.results,'$.outcome') AS outcome,r.pr,r.capture,r.updated_at AS updatedAt,
      count(*) OVER () AS total`;
const runJoins = `
    FROM experiment_runs r LEFT JOIN ideas i ON i.owner=r.owner AND i.id=r.idea_id
    WHERE r.owner=? AND (?='' OR r.repo=? COLLATE NOCASE)`;
const pending = ` AND r.status='review' AND r.head_sha IS NOT NULL AND json_extract(r.results,'$.caseCount')>0
    AND (json_extract(r.results,'$.headSha') IS NULL OR json_extract(r.results,'$.headSha')=r.head_sha)
    AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.owner=r.owner AND d.runId=r.id
      AND (json_extract(d.payload,'$.testedHead') IS NULL OR json_extract(d.payload,'$.testedHead')=r.head_sha))`;
const sort = ' ORDER BY r.updated_at DESC,r.id LIMIT ? OFFSET ?';

function summarize(ctx, row, cache) {
  const { total, pinnedPlan, planSignature, resultSignature, measuredHead, metrics, pr, capture, ...item } =
    row;
  const recorded = item.status === 'review';
  const values = recorded
    ? recordedMetrics(
        ctx,
        {
          repository: item.repository,
          planSignature,
          pinnedPlan: parse(pinnedPlan),
          resultSignature,
          metrics: parse(metrics),
        },
        cache,
      )
    : [];
  const pull = parse(pr);
  return {
    ...item,
    kind: recorded ? item.kind : null,
    caseCount: recorded ? item.caseCount : null,
    primaryMetric: recorded ? item.primaryMetric : null,
    metric: values.find((m) => m.id === item.primaryMetric) ?? null,
    outcome: recorded ? item.outcome : null,
    pr: pull ? { number: pull.number, url: pull.url } : null,
    capture: recorded ? captureSummary(capture, item.headSha) : null,
  };
}

export function workspaceHome(ctx, { project, offset = 0 } = {}) {
  const selected = (ctx.services?.listSelectedRepos ?? listSelectedRepos)(ctx).map((r) => r.fullName);
  const filter = resolveRepositoryName(project, selected) ?? project?.trim() ?? '';
  const args = [ctx.owner, filter, filter];
  const rows = ctx.db.prepare(runProjection + runJoins + pending + sort).all(...args, reviewPageSize, offset);
  const pendingCount =
    rows[0]?.total ??
    (offset ? ctx.db.prepare('SELECT count(*) AS n' + runJoins + pending).get(...args).n : 0);
  const active = ctx.db
    .prepare(runProjection + runJoins + " AND r.status IN ('queued','running')" + sort)
    .all(...args, 3, 0);
  const cache = new Map();
  const blind = getBlindPending(ctx, rows.map(row => row.runId));
  const historical = ctx.db
    .prepare('SELECT DISTINCT repo FROM experiment_runs WHERE owner=? AND repo IS NOT NULL ORDER BY repo')
    .all(ctx.owner);
  const projects = new Map();
  for (const name of [...selected, ...historical.map((row) => row.repo)]) {
    if (name && !projects.has(name.toLowerCase())) projects.set(name.toLowerCase(), name);
  }
  return {
    pendingReviews: rows.map(row => blind.has(row.runId) ? {
      runId: row.runId, ideaId: row.ideaId, repository: row.repository, status: row.status,
      blindPending: true, blindTask: blind.get(row.runId),
    } : summarize(ctx, row, cache)),
    pendingCount,
    nextOffset: offset + rows.length < pendingCount ? offset + rows.length : null,
    activeRuns: active.map((row) => summarize(ctx, row, cache)),
    activeCount: active[0]?.total ?? 0,
    fits: shortlist(ctx, filter),
    projects: [...projects.values()].sort((a, b) => a.localeCompare(b)),
  };
}
