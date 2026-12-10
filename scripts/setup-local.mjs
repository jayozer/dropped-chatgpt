import { randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { localSettingsPath } from '../src/config.mjs';

function envLine(key, value) {
  if (/[\r\n\0]/.test(value)) throw new Error('Use a single-line value for ' + key + '.');
  if (/^[A-Za-z0-9_./~+=:-]+$/.test(value)) return key + '=' + value;
  // Node's env-file parser supports literal single, double, and backtick quotes.
  for (const delimiter of ["'", '"', String.fromCharCode(96)]) {
    if (!value.includes(delimiter)) return key + '=' + delimiter + value + delimiter;
  }
  throw new Error('Use a dotenv-compatible value for ' + key + '.');
}

export function setupLocal(env = process.env) {
  const destination = localSettingsPath(env);
  const dir = path.dirname(destination);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(destination)) return { path: destination, created: false };

  // Preserve established local credentials when migrating from shell-only settings.
  const home = env.HOME || env.USERPROFILE || homedir();
  const configured = env.DROPPED_DB_PATH || '~/.local/share/dropped-chatgpt/dropped.sqlite';
  const db = configured.startsWith('~/') ? path.join(home, configured.slice(2)) : path.resolve(configured);
  let control = env.DROPPED_CONTROL_CODE;
  if (!control) {
    try {
      control = readFileSync(path.join(path.dirname(db), 'owner-control.key'), 'utf8').trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const credentials = {
    DROPPED_OWNER_TOKEN: env.DROPPED_OWNER_TOKEN || randomBytes(32).toString('base64url'),
    DROPPED_CONTROL_CODE: control || randomBytes(24).toString('base64url'),
    DROPPED_TOKEN_KEY: env.DROPPED_TOKEN_KEY || randomBytes(32).toString('base64'),
  };
  if (
    credentials.DROPPED_OWNER_TOKEN.length < 32 ||
    credentials.DROPPED_CONTROL_CODE.length < 12 ||
    credentials.DROPPED_CONTROL_CODE.length > 256 ||
    Buffer.from(credentials.DROPPED_TOKEN_KEY, 'base64').length !== 32 ||
    new Set(Object.values(credentials)).size !== 3
  )
    throw new Error('Existing Dropped credentials must be independent and correctly sized.');
  const text = [
    '# Dropped local settings. Preserve this private file across restarts.',
    'HOST=127.0.0.1',
    'PORT=8787',
    envLine('DROPPED_OWNER_ID', env.DROPPED_OWNER_ID || 'owner'),
    envLine('DROPPED_DB_PATH', db),
    ...Object.entries(credentials).map(([key, value]) => envLine(key, value)),
    '',
    '# For provider registration and permissions, see docs/providers.md.',
    '# X_CLIENT_ID=',
    '# X_CLIENT_SECRET=',
    '# GITHUB_APP_SLUG=',
    '# GITHUB_CLIENT_ID=',
    '# GITHUB_CLIENT_SECRET=',
    '',
    '# For benchmarks and the model gateway, see docs/worker.md.',
    '# DROPPED_WORKER_CONFIG=worker.json',
    '# Optional Codex CLI or sign-in directory overrides for this worker.',
    '# DROPPED_CODEX_BIN=',
    '# DROPPED_CODEX_HOME=',
    '# DROPPED_DOCKER_CODEX_HOME=',
    '',
  ].join('\n');

  // Publish a fully written private file atomically. Concurrent setup never replaces a winner.
  const temporary = path.join(dir, '.settings-' + randomUUID() + '.tmp');
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, destination);
    } catch (error) {
      if (error.code === 'EEXIST') return { path: destination, created: false };
      throw error;
    }
    return { path: destination, created: true };
  } finally {
    unlinkSync(temporary);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = setupLocal();
    console.log(
      (result.created ? 'Created private settings at ' : 'Using existing settings at ') + result.path,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
