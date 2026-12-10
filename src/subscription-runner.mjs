import { execFile } from 'node:child_process';
import { access, lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const loginMessage = /^Logged in using ChatGPT(?:\s|$)/im;
const authenticationError = 'Codex requires ChatGPT sign-in. Run codex login for this worker, then retry.';
const dockerAuthError =
  'Sign in with ChatGPT in the dedicated worker directory using codex login --device-auth, then retry.';

async function localCli(env) {
  if (!['darwin', 'linux'].includes(process.platform))
    throw new Error('Local builds require macOS or Linux.');
  const nodeBin = path.dirname(process.execPath);
  const directories = [
    ...new Set(
      [nodeBin, ...(env.PATH ?? process.env.PATH ?? '/usr/bin:/bin').split(path.delimiter)].filter((p) =>
        path.isAbsolute(p),
      ),
    ),
  ];
  const selected = env.DROPPED_CODEX_BIN;
  if (selected && !path.isAbsolute(selected)) throw new Error('DROPPED_CODEX_BIN must be absolute.');
  let binary;
  for (const file of selected ? [selected] : directories.map((dir) => path.join(dir, 'codex'))) {
    try {
      await access(file, constants.X_OK);
      binary = file;
      break;
    } catch {}
  }
  if (!binary) throw new Error('Install Codex CLI or set DROPPED_CODEX_BIN to its absolute path.');
  const home = os.homedir();
  const codexHome = env.DROPPED_CODEX_HOME ?? path.join(home, '.codex');
  if (!path.isAbsolute(codexHome)) throw new Error('DROPPED_CODEX_HOME must be absolute.');
  // Allowlist these values. The worker may also hold GitHub, project API and gateway secrets.
  return { binary, env: { PATH: directories.join(path.delimiter), HOME: home, CODEX_HOME: codexHome } };
}

function confirmSeparatePaths(candidate, authHome) {
  if (authHome === candidate || candidate.startsWith(authHome + '/') || authHome.startsWith(candidate + '/'))
    throw new Error('The sign-in and candidate directories must be separate.');
}

async function signedIn(cli) {
  try {
    // Status writes to stderr on some versions. Never return either stream to the caller.
    const { stdout, stderr } = await execute(cli.binary, ['login', 'status'], {
      cwd: os.tmpdir(),
      env: cli.env,
      timeout: 7000,
      maxBuffer: 16384,
      encoding: 'utf8',
    });
    return loginMessage.test(stdout + '\n' + stderr);
  } catch {
    return false;
  }
}

export async function localChatGPTStatus(env = process.env) {
  try {
    return await signedIn(await localCli(env));
  } catch {
    return false;
  }
}

export async function dockerChatGPTHome(env = process.env) {
  const configured = env.DROPPED_DOCKER_CODEX_HOME;
  if (!configured || !path.isAbsolute(configured))
    throw new Error(
      'Set DROPPED_DOCKER_CODEX_HOME to a dedicated, owner-private, absolute sign-in directory.',
    );
  const st = await lstat(configured);
  const resolved = await realpath(configured);
  const home = await realpath(os.homedir());
  if (
    !st.isDirectory() ||
    st.mode & 0o077 ||
    st.uid !== process.getuid() ||
    resolved === home ||
    home.startsWith(resolved + '/') ||
    resolved === path.join(home, '.codex') ||
    resolved === '/'
  ) {
    throw new Error('Choose a dedicated Docker sign-in directory owned by this user with mode 0700.');
  }
  return resolved;
}

const disabled = [
  'apps',
  'browser_use',
  'computer_use',
  'in_app_browser',
  'plugins',
  'hooks',
  'multi_agent',
  'multi_agent_v2',
  'image_generation',
  'remote_plugin',
  'shell_snapshot',
  'tool_suggest',
  'workspace_dependencies',
  'skill_mcp_dependency_install',
  'daemon_auto_start',
];

function permissionSettings(candidate, workingDir, authHome) {
  // A neutral launch directory avoids loading config, hooks or skills supplied by a candidate.
  // The named profile grants minimal OS reads and writes exclusively under the candidate.
  // On macOS :minimal includes runtime reads under /tmp. Explicitly narrow those
  // grants on the host. Docker's /tmp is a private tmpfs used only by this container.
  const temporaryPaths = workingDir === '/tmp' ? '' : '":slash_tmp"="deny",":tmpdir"="deny",';
  const filesystem =
    '{":root"="deny",":minimal"="read",' +
    temporaryPaths +
    JSON.stringify(workingDir) +
    '="read",' +
    JSON.stringify(candidate) +
    '="write",' +
    JSON.stringify(authHome) +
    '="deny"}';
  return [
    'forced_login_method="chatgpt"',
    'model_provider="openai"',
    'web_search="disabled"',
    'approval_policy="never"',
    'mcp_servers={}',
    'shell_environment_policy.inherit="none"',
    'default_permissions="dropped"',
    'permissions.dropped.filesystem=' + filesystem,
    'permissions.dropped.network.enabled=false',
  ];
}

function subscriptionArgs(candidate, workingDir, authHome) {
  const settings = permissionSettings(candidate, workingDir, authHome);
  return [
    '--ask-for-approval',
    'never',
    'exec',
    '--ignore-user-config',
    '--ignore-rules',
    '--ephemeral',
    '--json',
    '--skip-git-repo-check',
    '--cd',
    workingDir,
    ...settings.flatMap((setting) => ['-c', setting]),
    ...disabled.flatMap((feature) => ['--disable', feature]),
    '-',
  ];
}

async function probeDockerSandbox({ config, control, runtime, signal }) {
  // This container sees only disposable canaries. It checks actual kernel enforcement without
  // ever mounting account credentials, candidate source, or enabling external networking.
  const writable = path.join(control, 'probe-work');
  const protectedDir = path.join(control, 'probe-account');
  await mkdir(writable, { mode: 0o700 });
  await mkdir(protectedDir, { mode: 0o700 });
  await writeFile(path.join(protectedDir, 'canary'), 'sandbox probe', { mode: 0o600 });
  const options = permissionSettings('/work', '/tmp', '/auth').flatMap((value) => ['-c', value]);
  try {
    await runtime({
      image: config.builderImage,
      network: 'none',
      workdir: '/tmp',
      env: ['CODEX_HOME=/tmp'],
      mounts: [
        [writable, '/work', false],
        [protectedDir, '/auth', true],
      ],
      entrypoint: 'codex',
      args: [
        ...options,
        'sandbox',
        '-P',
        'dropped',
        '/bin/sh',
        '-c',
        'echo probe > /work/check && [ -s /work/check ] && ! /bin/cat /auth/canary >/dev/null 2>&1',
      ],
      timeout: 10000,
      limit: 16384,
      signal,
    });
  } catch {
    throw new Error(
      'This Docker runner cannot enforce the Codex sandbox. Use a personally controlled worker with unprivileged user namespaces available, or choose local ChatGPT.',
    );
  }
}

export async function runSubscription({
  provider,
  ctx,
  config,
  candidate,
  control,
  prompt,
  name,
  runtime,
  command,
  onLine,
  signal,
}) {
  const timeout = config.buildTimeoutMs ?? 15 * 60 * 1000;
  const common = { input: prompt, timeout, limit: 16 * 1024 * 1024, signal, onLine };
  if (provider === 'local_chatgpt') {
    const cli = await localCli(ctx.env ?? process.env);
    if (!(await signedIn(cli))) throw new Error(authenticationError);
    const authHome = await realpath(cli.env.CODEX_HOME);
    const work = await realpath(candidate);
    confirmSeparatePaths(work, authHome);
    return command(cli.binary, subscriptionArgs(work, control, authHome), {
      ...common,
      env: cli.env,
      cwd: control,
    });
  }
  const auth = await dockerChatGPTHome(ctx.env);
  const work = await realpath(candidate);
  confirmSeparatePaths(work, auth);
  await probeDockerSandbox({ config, control, runtime, signal });
  const mounts = [[auth, '/auth', false]];
  const base = {
    image: config.builderImage,
    network: 'bridge',
    workdir: '/tmp',
    mounts,
    entrypoint: 'codex',
    env: ['CODEX_HOME=/auth'],
  };
  try {
    const result = await runtime({
      ...base,
      args: ['login', 'status'],
      includeStderr: true,
      signal,
      timeout: 10000,
      limit: 16384,
    });
    if (!loginMessage.test(result.toString())) throw new Error();
  } catch {
    throw new Error(dockerAuthError);
  }
  return runtime({
    ...base,
    ...common,
    mounts: [...mounts, [work, '/work', false]],
    name,
    args: subscriptionArgs('/work', '/tmp', '/auth'),
  });
}
