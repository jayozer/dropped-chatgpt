import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupLocal } from '../scripts/setup-local.mjs';
import { loadLocalEnv } from '../src/config.mjs';

test('private settings survive repeated setup, resolve identically in new processes and accept environment overrides', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'dropped-settings-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home };
  const first = setupLocal(env);
  assert.equal(first.path, path.join(home, '.config', 'dropped-chatgpt', 'settings.env'));
  assert.equal(first.created, true);
  assert.equal(statSync(first.path).mode & 0o777, 0o600);
  const initial = readFileSync(first.path, 'utf8');
  assert.equal(setupLocal(env).created, false);
  assert.equal(readFileSync(first.path, 'utf8'), initial);
  appendFileSync(first.path, '\nDROPPED_WORKER_CONFIG=profiles/worker.json\nX_CLIENT_ID=fixture\n');
  const config = loadLocalEnv(env);
  assert.equal(
    config.DROPPED_DB_PATH,
    path.join(home, '.local', 'share', 'dropped-chatgpt', 'dropped.sqlite'),
  );
  assert.equal(
    config.DROPPED_WORKER_CONFIG,
    path.join(path.dirname(first.path), 'profiles', 'worker.json'),
  );
  assert.equal(config.DROPPED_PUBLIC_URL, 'http://127.0.0.1:8787');
  assert.equal(Buffer.from(config.DROPPED_TOKEN_KEY, 'base64').length, 32);
  assert.equal(
    new Set([config.DROPPED_TOKEN_KEY, config.DROPPED_OWNER_TOKEN, config.DROPPED_CONTROL_CODE]).size,
    3,
  );
  const other = loadLocalEnv({
    HOME: '/unused',
    DROPPED_ENV_FILE: first.path,
    PORT: '9444',
    X_CLIENT_ID: 'override',
  });
  assert.equal(other.DROPPED_DB_PATH, config.DROPPED_DB_PATH);
  assert.equal(other.DROPPED_PUBLIC_URL, 'http://127.0.0.1:9444');
  assert.equal(other.X_CLIENT_ID, 'override');
  const setupScript = fileURLToPath(new URL('../scripts/setup-local.mjs', import.meta.url));
  const stdout = execFileSync(process.execPath, [setupScript], { env, cwd: home, encoding: 'utf8' });
  assert.ok(stdout.includes(first.path));
  assert.ok(!stdout.includes(config.DROPPED_CONTROL_CODE));
  assert.ok(!stdout.includes(config.DROPPED_OWNER_TOKEN));
  assert.ok(!stdout.includes(config.DROPPED_TOKEN_KEY));
});
