import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const validId = (x) => typeof x === 'string' && /^[a-zA-Z0-9_.-]{1,90}$/.test(x);
const hashImage = /(?:^|@)sha256:[a-f0-9]{64}$/;
const kinds = new Set(['exact_match', 'mean', 'absolute_error']);

// Configured by the operator. Prompts and MCP arguments cannot select a command or path.
export function loadProfile(ctx, repo) {
  const location = ctx.env?.DROPPED_WORKER_CONFIG ?? process.env.DROPPED_WORKER_CONFIG;
  if (!location) return null;
  const config = JSON.parse(readFileSync(location, 'utf8'));
  const profile = config.projects?.[repo ?? 'poc'];
  if (!profile) return null;
  const plan = profile.benchmark;
  if (
    !plan ||
    typeof plan.adapter !== 'string' ||
    !validId(plan.id) ||
    !validId(plan.version) ||
    !hashImage.test(profile.testImage ?? '')
  )
    throw new Error('Configure a versioned benchmark and a digest-pinned testImage.');
  if (
    !Array.isArray(plan.cases) ||
    !plan.cases.length ||
    plan.cases.length > 200 ||
    plan.cases.some((c) => !validId(c.id) || !Object.hasOwn(c, 'input')) ||
    new Set(plan.cases.map((c) => c.id)).size !== plan.cases.length
  )
    throw new Error('Configure 1–200 fixed cases with unique IDs and inputs.');
  if (
    !Array.isArray(plan.metrics) ||
    !plan.metrics.length ||
    plan.metrics.length > 16 ||
    plan.metrics.some(
      (m) =>
        !validId(m.id) ||
        !kinds.has(m.kind) ||
        typeof m.label !== 'string' ||
        !m.label ||
        typeof m.unit !== 'string' ||
        !m.unit ||
        !['higher', 'lower'].includes(m.direction) ||
        [m.path, m.expectedPath].some(
          (p) => p !== undefined && (!Array.isArray(p) || p.some((k) => typeof k !== 'string')),
        ),
    ) ||
    new Set(plan.metrics.map((m) => m.id)).size !== plan.metrics.length ||
    !plan.metrics.some((m) => m.id === plan.primaryMetric)
  )
    throw new Error('Invalid benchmark metrics or primary metric.');
  if (
    typeof plan.criterion !== 'string' ||
    !plan.criterion ||
    !Number.isFinite(plan.target) ||
    (repo && plan.target < 0) ||
    Buffer.byteLength(JSON.stringify(plan)) > 1024 * 1024
  )
    throw new Error('Configure a fixed criterion, numeric nonnegative target and bounded fixtures.');
  const source = readFileSync(path.resolve(path.dirname(location), plan.adapter), 'utf8');
  if (Buffer.byteLength(source) > 512 * 1024) throw new Error('Adapter exceeds size limit.');
  const { adapter: unused, ...fixed } = plan;
  const signature = digest(
    JSON.stringify({
      fixed,
      adapterSha256: digest(source),
      testImage: profile.testImage,
      scorerVersion: 1,
    }),
  );
  return { config, profile, plan, source, signature };
}

export function getBenchmarkPlan(ctx, repo) {
  const profile = loadProfile(ctx, repo);
  if (!profile) return null;
  const { plan, signature } = profile;
  return {
    id: plan.id,
    version: plan.version,
    fixtureIds: plan.cases.map((x) => x.id),
    caseCount: plan.cases.length,
    primaryMetric: plan.primaryMetric,
    metrics: plan.metrics.map(({ id, label, unit, direction, kind }) => ({ id, label, unit, direction, kind })),
    criterion: plan.criterion,
    target: plan.target,
    signature,
  };
}

// Earlier versions scored the same three metric kinds but omitted the kind from their results.
// Only the exact pinned configuration can identify a historical scorer.
export function recordedMetrics(ctx, { repository, planSignature, pinnedPlan, resultSignature, metrics }, cache = new Map()) {
  if (!Array.isArray(metrics)) return [];
  if (!metrics.some(metric => !metric.kind) || !resultSignature || resultSignature !== planSignature) return metrics;
  let config = pinnedPlan;
  if (config?.signature !== resultSignature || !config.metrics?.some(metric => metric.kind)) {
    if (!cache.has(repository)) {
      try { cache.set(repository, getBenchmarkPlan(ctx, repository)); }
      catch { cache.set(repository, null); } // Retired or reconfigured projects still show the recorded scores.
    }
    config = cache.get(repository);
  }
  if (config?.signature !== resultSignature) return metrics;
  const kinds = new Map(config.metrics.map(metric => [metric.id, metric.kind]));
  return metrics.map(metric => !metric.kind && kinds.get(metric.id) ? { ...metric, kind:kinds.get(metric.id) } : metric);
}

function selected(obj, keys) {
  for (const key of keys ?? []) {
    if (obj === null || typeof obj !== 'object' || !Object.hasOwn(obj, key)) return undefined;
    obj = obj[key];
  }
  return obj;
}

function scored(metric, output, expected) {
  const value = selected(output, metric.path);
  const reference = selected(expected, metric.expectedPath ?? metric.path);
  if (metric.kind === 'exact_match') {
    if (value === undefined || reference === undefined)
      throw new Error('Missing exact-match data for ' + metric.id);
    return isDeepStrictEqual(value, reference) ? 1 : 0;
  }
  if (!Number.isFinite(value)) throw new Error('Non-numeric observation for ' + metric.id);
  if (metric.kind === 'mean') return value;
  if (!Number.isFinite(reference)) throw new Error('Missing numeric expected value for ' + metric.id);
  return Math.abs(value - reference);
}

function byCase(rows, plan) {
  if (!Array.isArray(rows) || rows.length !== plan.cases.length)
    throw new Error('Adapter returned the wrong case count.');
  const indexed = new Map();
  for (const row of rows) {
    if (!row || indexed.has(row.id) || !Object.hasOwn(row, 'output'))
      throw new Error('Adapter repeated a case or omitted its output.');
    indexed.set(row.id, row.output);
  }
  for (const c of plan.cases) if (!indexed.has(c.id)) throw new Error('Adapter omitted case ' + c.id);
  return indexed;
}

export function compareOutputs(plan, baseRows, candidateRows) {
  const base = baseRows === null ? null : byCase(baseRows, plan);
  const candidate = byCase(candidateRows, plan);
  const cases = plan.cases.map((c) => ({
    id: c.id,
    input: c.input,
    expected: c.expected,
    base: base ? base.get(c.id) : null,
    candidate: candidate.get(c.id),
  }));
  const metrics = plan.metrics.map((m) => {
    const average = (side) =>
      cases.reduce((total, c) => total + scored(m, c[side], c.expected), 0) / cases.length;
    const b = base ? average('base') : null;
    const a = average('candidate');
    if (!Number.isFinite(a) || (base && !Number.isFinite(b)))
      throw new Error('Metric exceeded numeric limits.');
    return {
      id: m.id,
      kind: m.kind,
      label: m.label,
      unit: m.unit,
      direction: m.direction,
      base: b,
      candidate: a,
      delta: base ? a - b : null,
    };
  });
  const p = metrics.find((m) => m.id === plan.primaryMetric);
  const sign = p.direction === 'higher' ? 1 : -1;
  let outcome;
  if (!base) outcome = sign * (p.candidate - plan.target) >= 0 ? 'pass' : 'fail';
  else if (p.delta === 0) outcome = 'tie';
  else if (p.delta * sign < 0) outcome = 'regression';
  else outcome = p.delta * sign >= plan.target ? 'win' : 'inconclusive';
  return {
    kind: base ? 'comparison' : 'acceptance',
    benchmarkId: plan.id,
    version: plan.version,
    caseCount: cases.length,
    cases,
    metrics,
    primaryMetric: p.id,
    criterion: plan.criterion,
    target: plan.target,
    outcome,
  };
}
