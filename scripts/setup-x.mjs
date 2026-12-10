import { randomUUID } from 'node:crypto';
import { linkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadLocalEnv, xCredentialsPath } from '../src/config.mjs';
import { callbackUrl } from '../src/providers.mjs';
import { setupLocal } from './setup-local.mjs';

export function saveXCredentials(env, clientId, secret, replace = false) {
  // OAuth client credentials use visible ASCII. Reject newlines and accidental pastes of a full config.
  if (typeof clientId !== 'string' || typeof secret !== 'string' ||
      !/^[!-~]{1,1024}$/.test(clientId) || !/^[!-~]{0,2048}$/.test(secret)) {
    throw new Error('Enter the OAuth 2.0 client ID and optional secret as single-line values.');
  }
  const destination = xCredentialsPath(env);
  const temporary = destination + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, JSON.stringify({ clientId, secret }) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  try {
    if (replace) renameSync(temporary, destination);
    else linkSync(temporary, destination);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('X settings already exist. Use --replace to replace them.');
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: { replace: { type: 'boolean' } } });
  const env = process.env;
  setupLocal(env);
  const settings = loadLocalEnv(env, { includeXCredentials: !values.replace });
  console.log('Enable OAuth 2.0 user authentication for your app at https://console.x.com/.');
  console.log('Register this exact callback URL: ' + callbackUrl(settings, 'x'));
  if (!settings.X_CLIENT_ID || values.replace) {
    if (Object.hasOwn(env, 'X_CLIENT_ID') || Object.hasOwn(env, 'X_CLIENT_SECRET')) {
      throw new Error('The process environment overrides X credentials. Configure them there or unset those overrides first.');
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup:x in your own interactive terminal.');
    const output = new Writable({write(_chunk, _encoding, done) { done(); }});
    const terminal = createInterface({ input: process.stdin, output, terminal: true });
    const abort = new AbortController();
    terminal.on('SIGINT', () => abort.abort());
    const ask = async (label) => {
      process.stdout.write(label);
      const answer = await terminal.question('', { signal: abort.signal });
      process.stdout.write('\n');
      return answer.trim();
    };
    try {
      const clientId = await ask('OAuth 2.0 client ID (hidden): ');
      const secret = await ask('Client secret (hidden, press Enter for a public PKCE app): ');
      saveXCredentials(env, clientId, secret, !!values.replace);
      console.log('Saved private X settings.');
    } finally {
      terminal.close();
    }
  } else {
    console.log('X app credentials are configured. To change them, run npm run setup:x -- --replace.');
  }
  console.log('Keep the callback listener running with npm start in this folder. If the GitHub setup helper is already listening on this callback origin, you can keep using it.');
  console.log('Return to Dropped Setup, refresh, then choose Connect X and authorize your account.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.name === 'AbortError' ? 'X setup cancelled.' : error.message);
    process.exitCode = 1;
  });
}
