// Re-run the original five-case adapter against the public code used for PR #1.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { compareOutputs } from '../src/run-benchmark.mjs';

const remote = 'https://github.com/jayozer/jevzero.git';
const baseSha = '95914a4ceec674a8b52179404526c65a7d61b536';
const headSha = '468d3a3e59c120d42b6fdfc54d2c77940af0ab25';
const fixture = fileURLToPath(new URL('../examples/jevzero/', import.meta.url));
const plan = JSON.parse(readFileSync(join(fixture, 'plan.json'), 'utf8'));

function replay() {
  const scratch = mkdtempSync(join(tmpdir(), 'dropped-jevzero-replay-'));
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_TERMINAL_PROMPT: '0',
  };
  // Both checkout and SQLite data are temporary. The subprocesses receive no
  // provider tokens or API keys. uv may fetch Python and locked dependencies.
  function run(command, args, input) {
    return execFileSync(command, args, {
      cwd: scratch, env, input, encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'inherit'], timeout: 300_000,
    });
  }
  function observe(sha) {
    run('git', ['checkout', '--quiet', '--detach', sha]);
    if (run('git', ['rev-parse', 'HEAD']).trim() !== sha) throw new Error('Unexpected JevZero revision.');
    run('uv', ['--no-config', 'sync', '--locked', '--no-dev', '--no-install-project', '--python', '3.12']);
    // A frozen Decisions response is passed to the real JevZero code; Gmail
    // is unconfigured and the adapter writes only to a temporary Store.
    return JSON.parse(run('uv', [
      '--no-config', 'run', '--offline', '--no-sync',
      process.execPath, join(fixture, plan.adapter),
    ], JSON.stringify(plan.cases)));
  }
  try {
    run('git', ['init', '--quiet']);
    run('git', ['-c', 'credential.helper=', 'fetch', '--quiet', '--depth=1', '--no-tags', remote, baseSha, headSha]);
    const results = compareOutputs(plan, observe(baseSha), observe(headSha));
    return { baseSha, headSha, results };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  const output = replay();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    const { cases, metrics, primaryMetric } = output.results;
    const primary = metrics.find(metric => metric.id === primaryMetric);
    console.log(`JevZero PR #1: ${baseSha} → ${headSha}`);
    console.table(cases.map(c => ({
      case: c.id, baseline: isDeepStrictEqual(c.base, c.expected) ? 'pass' : 'fail',
      candidate: isDeepStrictEqual(c.candidate, c.expected) ? 'pass' : 'fail',
    })));
    console.log(`${primary.label}: ${primary.base * cases.length}/${cases.length} → ${primary.candidate * cases.length}/${cases.length}`);
    const recorded = JSON.parse(readFileSync(join(fixture, 'results.json'), 'utf8'));
    if (!isDeepStrictEqual(output, recorded)) throw new Error('The new observations differ from the packaged replay.');
    console.log('All five observed outputs on both revisions match the bundled public example.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
