import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';

const homeOf = (env) => env.HOME || env.USERPROFILE || homedir();
function expandHome(value, home) {
  return value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value;
}
export function localSettingsPath(env = process.env) {
  const home = homeOf(env);
  return path.resolve(expandHome(env.DROPPED_ENV_FILE || '~/.config/dropped-chatgpt/settings.env', home));
}

// Keep X app credentials independent of edits made by GitHub registration.
export function xCredentialsPath(env = process.env) {
  return localSettingsPath(env) + '.x.json';
}

function readXCredentials(env) {
  let value;
  try {
    value = JSON.parse(readFileSync(xCredentialsPath(env), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Could not read private X settings. Run npm run setup:x -- --replace.');
  }
  if (typeof value?.clientId !== 'string' || typeof value.secret !== 'string') {
    throw new Error('Invalid private X settings. Run npm run setup:x -- --replace.');
  }
  return { X_CLIENT_ID: value.clientId, X_CLIENT_SECRET: value.secret };
}

/** Local clients use one settings file even when started by a GUI without a login shell. */
export function loadLocalEnv(env = process.env, { includeXCredentials = true } = {}) {
  const file = localSettingsPath(env);
  const home = homeOf(env);
  let saved = {};
  try {
    saved = parseEnv(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' || env.DROPPED_ENV_FILE) throw error;
  }
  const merged = {
    HOST: '127.0.0.1',
    PORT: '8787',
    DROPPED_DB_PATH: path.join(home, '.local', 'share', 'dropped-chatgpt', 'dropped.sqlite'),
    ...saved,
    ...(includeXCredentials ? readXCredentials(env) : {}),
    ...env,
  };
  // Resolve file-supplied relative paths from that same file under every launcher.
  for (const key of ['DROPPED_DB_PATH', 'DROPPED_WORKER_CONFIG', 'DROPPED_RUN_DIR', 'DROPPED_CODEX_BIN', 'DROPPED_CODEX_HOME', 'DROPPED_DOCKER_CODEX_HOME']) {
    if (!merged[key] || merged[key] === ':memory:') continue;
    const base = Object.hasOwn(env, key) ? process.cwd() : path.dirname(file);
    merged[key] = path.resolve(base, expandHome(merged[key], home));
  }
  if (!merged.DROPPED_PUBLIC_URL && ['127.0.0.1', 'localhost', '::1'].includes(merged.HOST)) {
    const host = merged.HOST === '::1' ? '[::1]' : merged.HOST;
    merged.DROPPED_PUBLIC_URL = 'http://' + host + ':' + merged.PORT;
  }
  return merged;
}

// Keep account identity, encrypted-token key, auth policy, and database fixed for
// this session. Provider setup and worker selection may change while a chat is open.
const liveKeys = [
  'DROPPED_PUBLIC_URL', 'DROPPED_WORKER_CONFIG', 'DROPPED_RUN_DIR',
  'DROPPED_CODEX_BIN', 'DROPPED_CODEX_HOME', 'DROPPED_DOCKER_CODEX_HOME',
  'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_APP_SLUG',
  'X_CLIENT_ID', 'X_CLIENT_SECRET',
];

export function sessionSettings(started, readSettings = loadLocalEnv) {
  const latest = readSettings();
  if (latest.DROPPED_DB_PATH !== started.DROPPED_DB_PATH ||
      (latest.DROPPED_OWNER_ID || 'owner') !== (started.DROPPED_OWNER_ID || 'owner')) {
    throw new Error('The workspace changed. Reconnect the plugin before using the new owner or database.');
  }
  const env = {...started};
  for (const key of liveKeys) {
    if (latest[key] === undefined) delete env[key];
    else env[key] = latest[key];
  }
  return env;
}
