import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { buildCandidate, candidateChanges } from '../src/run-executor.mjs';
import { localChatGPTStatus } from '../src/subscription-runner.mjs';

async function setup(t, login = 'Logged in using ChatGPT') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dropped-subscription-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const auth = path.join(root, 'account'),
    bin = path.join(root, 'codex');
  await mkdir(auth, { mode: 0o700 });
  await writeFile(
    bin,
    `#!${process.execPath}
import fs from 'node:fs'; import path from 'node:path';
const args=process.argv.slice(2);
if (args[0]==='login') { console.error(${JSON.stringify(login)}); process.exit(0); }
if (!args.find(opt=>opt.startsWith('permissions.dropped.filesystem=') && opt.includes('":slash_tmp"="deny"') && opt.includes('":tmpdir"="deny"'))) process.exit(6);
if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY || process.env.OPENAI_BASE_URL || process.env.GITHUB_TOKEN) process.exit(3);
if (!args.includes('forced_login_method="chatgpt"') || !args.includes('permissions.dropped.network.enabled=false') || args.includes('danger-full-access')) process.exit(4);
const input=fs.readFileSync(0,'utf8'), work=input.split('Implement the authorized brief in ')[1].split('. Only produce')[0];
if (!path.isAbsolute(work) || process.cwd()===work || !args.includes('--ignore-user-config') || !args.includes('--ignore-rules')) process.exit(5);
fs.writeFileSync(path.join(work, 'result.txt'),'subscription result');
console.log(JSON.stringify({type:'thread.started',thread_id:'subscriber'}));
console.log(JSON.stringify({type:'turn.completed'}));
`,
    { mode: 0o700 },
  );
  const env = {
    DROPPED_CODEX_BIN: bin,
    DROPPED_CODEX_HOME: auth,
    DROPPED_DOCKER_CODEX_HOME: auth,
    OPENAI_API_KEY: 'prohibited',
    CODEX_API_KEY: 'prohibited',
    OPENAI_BASE_URL: 'prohibited',
    GITHUB_TOKEN: 'prohibited',
  };
  const row = {
    id: 'sub',
    branch: 'experiment',
    attempt: 1,
    build_provider: 'local_chatgpt',
    brief: '{"change":"Write result."}',
  };
  return {
    root,
    auth,
    bin,
    env,
    row,
    ctx: { env },
    loaded: { config: {}, profile: {} },
    dir: path.join(root, 'first'),
    saveWorkerRef: () => {},
  };
}

test('subscription account check admits only ChatGPT login and silently excludes lost auth and API keys', async (t) => {
  const args = await setup(t, 'Logged in using a cached API key (example)');
  assert.equal(await localChatGPTStatus(args.env), false);
  await assert.rejects(buildCandidate(args), /requires ChatGPT sign-in/);
  assert.equal(await localChatGPTStatus({ ...args.env, DROPPED_CODEX_BIN: '/nonexistent/codex' }), false);
});

test('local scope excludes project credentials and Docker gateway; completed subscription checkpoint can be replayed', async (t) => {
  const args = await setup(t);
  let ref, resume;
  assert.equal(await localChatGPTStatus(args.env), true);
  const result = await buildCandidate({
    ...args,
    saveWorkerRef: (r) => {
      ref = r;
    },
    saveResume: (r) => {
      resume = r;
    },
    runtime: () => assert.fail('Unexpected Docker model call'),
  });
  assert.equal(ref, 'subscriber');
  assert.equal(resume.provider, 'local_chatgpt');
  assert.deepEqual(await candidateChanges(args.dir), [
    { path: 'result.txt', content: 'subscription result', mode: '100644' },
  ]);
  await rm(args.bin);
  const next = { ...args, dir: path.join(args.root, 'second'), resume, row: { ...args.row, attempt: 2 } };
  assert.deepEqual(await buildCandidate(next), result);
  assert.deepEqual(await candidateChanges(next.dir), await candidateChanges(args.dir));
  await assert.rejects(
    buildCandidate({
      ...next,
      dir: path.join(args.root, 'third'),
      row: { ...args.row, build_provider: 'docker_api' },
    }),
    /changed/,
  );
});

test('signed-in Docker checks dedicated auth separately and limits the candidate mount to the execution container', async (t) => {
  const args = await setup(t);
  const calls = [];
  const runtime = async (opts) => {
    calls.push(opts);
    if (opts.args.includes('sandbox')) return Buffer.from('');
    if (opts.args[0] === 'login') return Buffer.from('Logged in using ChatGPT\n');
    await writeFile(path.join(opts.mounts.find(([, target]) => target === '/work')[0], 'test.txt'), 'ok');
    return Buffer.from('{"type":"thread.started","thread_id":"container"}\n{"type":"turn.completed"}\n');
  };
  const row = { ...args.row, build_provider: 'docker_chatgpt' };
  await buildCandidate({ ...args, row, runtime });
  assert.equal(calls.length, 3);
  const [probe, status, build] = calls;
  assert.equal(probe.network, 'none');
  assert.ok(!probe.mounts.some(([source]) => source === args.auth));
  assert.deepEqual(
    status.mounts.map(([, target]) => target),
    ['/auth'],
  );
  assert.deepEqual(
    build.mounts.map(([, target]) => target),
    ['/auth', '/work'],
  );
  assert.ok(build.args.includes('forced_login_method="chatgpt"'));
  assert.deepEqual(build.env, ['CODEX_HOME=/auth']);
  assert.ok(!build.args.includes('danger-full-access'));
  await chmod(args.auth, 0o755);
  await assert.rejects(buildCandidate({ ...args, row, dir: path.join(args.root, 'other'), runtime }), /0700/);
});

test('Docker ChatGPT refuses public repositories and API-key account status without fallback', async (t) => {
  const args = await setup(t);
  const row = { ...args.row, build_provider: 'docker_chatgpt', repo: 'owner/project' };
  const ctx = {
    ...args.ctx,
    services: {
      listGitHubRepos: async () => ({
        repositories: [{ fullName: 'owner/project', private: false, selected: true }],
      }),
    },
  };
  await assert.rejects(
    buildCandidate({ ...args, ctx, row, runtime: () => assert.fail('Unexpected Docker model call') }),
    /selected private repository/,
  );
  await assert.rejects(
    buildCandidate({
      ...args,
      row: { ...row, repo: null },
      runtime: async () => Buffer.from('Logged in using an API key'),
    }),
    /Sign in with ChatGPT/,
  );
});

test('stock Docker without nested permissions stops before accessing sign-in or contacting a model', async (t) => {
  const args = await setup(t);
  let calls = 0;
  const runtime = async (opts) => {
    calls++;
    assert.ok(opts.args.includes('sandbox'));
    assert.equal(opts.network, 'none');
    throw new Error('unavailable');
  };
  await assert.rejects(
    buildCandidate({ ...args, row: { ...args.row, build_provider: 'docker_chatgpt' }, runtime }),
    /cannot enforce the Codex sandbox/,
  );
  assert.equal(calls, 1);
});

test('a successful but empty signed-in turn cannot publish a candidate', async (t) => {
  const args = await setup(t);
  await writeFile(
    args.bin,
    `#!${process.execPath}
if(process.argv[2]==='login') console.error('Logged in using ChatGPT');
else console.log('{"type":"turn.completed"}');`,
    { mode: 0o700 },
  );
  await assert.rejects(buildCandidate(args), /without changing the isolated candidate/);
});
