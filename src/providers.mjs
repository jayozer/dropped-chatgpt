import {
  createCipheriv, createDecipheriv, createHash, randomBytes,
} from 'node:crypto';

import {setTimeout as pause} from 'node:timers/promises';
import { resolveRepositoryName } from './repository-name.mjs';

const providerNames = ['x', 'github'];

const pendingRefreshes = new WeakMap();
const initialized = new WeakSet();
const stamp = (value) => createHash('sha256').update(value).digest('base64url');
const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString('base64url');
const shaPattern = /^[0-9a-f]{40}$/;

function setup(db) {
  if (initialized.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_accounts (
      owner TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL, account_label TEXT NOT NULL,
      sealed TEXT NOT NULL, PRIMARY KEY(owner,provider)
    );
    CREATE TABLE IF NOT EXISTS provider_states (
      state_digest TEXT PRIMARY KEY, provider TEXT NOT NULL, owner TEXT NOT NULL,
      verifier TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_refresh_locks (
      owner TEXT NOT NULL, provider TEXT NOT NULL, claim TEXT NOT NULL, expires INTEGER NOT NULL,
      PRIMARY KEY(owner,provider)
    );
    CREATE TABLE IF NOT EXISTS provider_selections (
      owner TEXT NOT NULL, provider TEXT NOT NULL, item_id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(owner,provider,item_id)
    );
    CREATE TABLE IF NOT EXISTS provider_imports (
      owner TEXT NOT NULL, account_id TEXT NOT NULL, post_id TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY(owner,account_id,post_id)
    );
  `);
  initialized.add(db);
}

function ownerContext(ctx) {
  if (typeof ctx.owner !== 'string' || !ctx.owner) throw new Error('Connect your dropped. account first.');
  setup(ctx.db);
}

function validateProvider(provider) {
  if (!providerNames.includes(provider)) throw new Error('Choose X or GitHub.');
}

function key(ctx) {
  const raw = Buffer.from(ctx.env?.DROPPED_TOKEN_KEY || '', 'base64');
  if (raw.length !== 32) throw new Error('Set DROPPED_TOKEN_KEY to a base64-encoded 32-byte key before connecting accounts.');
  return raw;
}

function seal(ctx, purpose, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(ctx), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([ctx.owner, purpose])));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
}

function unseal(ctx, purpose, value) {
  const bytes = Buffer.from(value, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key(ctx), bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(12,28));
  cipher.setAAD(Buffer.from(JSON.stringify([ctx.owner, purpose])));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
}

function transaction(db, work) {
  db.exec('SAVEPOINT dropped_provider_write');
  try {
    const result = work();
    db.exec('RELEASE dropped_provider_write');
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO dropped_provider_write; RELEASE dropped_provider_write');
    throw error;
  }
}

export function callbackUrl(env, provider) {
  validateProvider(provider);
  const baseUrl = new URL(env.DROPPED_PUBLIC_URL || 'http://127.0.0.1:8787');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname);
  if (baseUrl.username || baseUrl.password || (baseUrl.protocol !== 'https:' && !(loopback && baseUrl.protocol === 'http:'))) {
    throw new Error('Configure a public HTTPS callback URL or use localhost for development.');
  }
  return new URL('/providers/' + provider + '/callback', baseUrl).href;
}

function settings(ctx, provider) {
  validateProvider(provider);
  const env = ctx.env ?? {};
  const x = provider === 'x';
  const clientId = x ? env.X_CLIENT_ID : env.GITHUB_CLIENT_ID;
  const secret = x ? env.X_CLIENT_SECRET : env.GITHUB_CLIENT_SECRET;
  if (!clientId || (!x && !secret)) throw new Error(`Configure ${x ? 'X_CLIENT_ID' : 'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET'} for this connector.`);
  return {
    clientId, secret,
    redirect: callbackUrl(env, provider),
    authorize: x ? 'https://x.com/i/oauth2/authorize' : 'https://github.com/login/oauth/authorize',
    token: x ? 'https://api.x.com/2/oauth2/token' : 'https://github.com/login/oauth/access_token',
  };
}

async function bytesOf(response, maxBytes) {
  if (Number(response.headers.get('content-length') || 0) > maxBytes) {
    await response.body?.cancel();
    throw new Error('Provider response exceeds the configured size limit.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Provider response exceeds the configured size limit.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

class ProviderError extends Error {
  constructor(provider, status) {
    const hint = status === 401 ? 'Reconnect your account.' : status === 403 ? 'Check app and repository or folder access.' : status === 429 ? 'Try again after the rate limit resets.' : 'Check the resource and try again.';
    super(`${provider} returned HTTP ${status}. ${hint}`);
    this.status = status;
  }
}

async function request(ctx, url, opts = {}) {
  return (ctx.fetch || fetch)(url, { ...opts, redirect:'manual', signal: opts.signal || AbortSignal.timeout(30_000) });
}

async function readJson(response, provider) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderError(provider,response.status);
  }
  const data = await bytesOf(response, 3 * 1024 * 1024);
  return data.length ? JSON.parse(data.toString('utf8')) : {};
}

async function exchange(ctx, provider, fields) {
  const config = settings(ctx, provider);
  const form = new URLSearchParams({ ...fields, client_id: config.clientId });
  const headers = {accept:'application/json', 'content-type':'application/x-www-form-urlencoded'};
  if (config.secret) {
    if (provider === 'github') form.set('client_secret', config.secret);
    else headers.authorization = 'Basic ' + Buffer.from(config.clientId + ':' + config.secret).toString('base64');
  }
  const data = await readJson(await request(ctx,config.token,{method:'POST',headers,body:form}),provider);
  if (!data.access_token) throw new Error(`${provider} did not grant access. Reconnect your account.`);
  return {access:data.access_token, refresh:data.refresh_token || null, expires:data.expires_in ? now()+Number(data.expires_in) : null};
}

export function connectProvider(ctx,{provider,offline = false}) {
  ownerContext(ctx);
  const config = settings(ctx,provider);
  const state = random();
  const verifier = random();
  const url = new URL(config.authorize);
  const params = {
    client_id:config.clientId, redirect_uri:config.redirect, state,
    response_type:'code', code_challenge:stamp(verifier), code_challenge_method:'S256',
  };
  if (provider === 'x') params.scope = 'bookmark.read tweet.read users.read' + (offline ? ' offline.access' : '');
  else if (offline) params.scope = 'offline_access';
  url.search = new URLSearchParams(params).toString();
  ctx.db.prepare('DELETE FROM provider_states WHERE expires <= ? OR (owner=? AND provider=?)').run(now(),ctx.owner,provider);
  ctx.db.prepare('INSERT INTO provider_states VALUES (?,?,?,?,?)').run(stamp(state),provider,ctx.owner,seal(ctx,'state:'+provider,verifier),now()+600);
  const result = {authorizationUrl:url.href};
  const slug = ctx.env?.GITHUB_APP_SLUG;
  if (provider === 'github' && slug && /^[A-Za-z0-9-]+$/.test(slug)) result.installationUrl = 'https://github.com/apps/'+slug+'/installations/new';
  return result;
}

function account(ctx, provider) {
  ownerContext(ctx);
  const row = ctx.db.prepare('SELECT * FROM provider_accounts WHERE owner=? AND provider=?').get(ctx.owner,provider);
  if (!row) throw new Error('Connect your ' + provider + ' account in the setup panel first.');
  return row;
}

async function currentToken(ctx,provider) {
  const row = account(ctx,provider);
  const data = unseal(ctx,'token:'+provider,row.sealed);
  if (!data.expires || data.expires > now()+45) return data.access;
  if (!data.refresh) throw new Error('Your ' + provider + ' session expired. Reconnect your account.');
  let locks = pendingRefreshes.get(ctx.db);
  if (!locks) {
    locks = new Map();
    pendingRefreshes.set(ctx.db,locks);
  }
  const lockKey = JSON.stringify([ctx.owner,provider]);
  if (locks.has(lockKey)) return locks.get(lockKey);
  const refreshing = refreshToken(ctx,provider,row,data);
  locks.set(lockKey,refreshing);
  try { return await refreshing; } finally { locks.delete(lockKey); }
}

async function refreshToken(ctx,provider,row,data) {
  // Workers and HTTP servers can share a DB from separate processes. Rotating
  // a provider refresh token twice can invalidate a good connection.
  const claim = random();
  const acquire = ctx.db.prepare(`
    INSERT INTO provider_refresh_locks VALUES(?,?,?,?)
    ON CONFLICT(owner,provider) DO UPDATE SET claim=excluded.claim,expires=excluded.expires
    WHERE provider_refresh_locks.expires <= ?
  `);
  let acquired = false;
  const deadline = Date.now()+28_000;
  while (!acquired && Date.now()<deadline) {
    const current = account(ctx,provider);
    if (current.account_id !== row.account_id) throw new Error('Provider account changed. Retry the operation.');
    if (current.sealed !== row.sealed) {
      const newer = unseal(ctx,'token:'+provider,current.sealed);
      if (!newer.expires || newer.expires>now()) return newer.access;
      throw new Error('Provider access expired during refresh. Please retry.');
    }
    acquired = acquire.run(ctx.owner,provider,claim,now()+90,now()).changes === 1;
    if (!acquired) await pause(150);
  }
  if (!acquired) throw new Error('The provider connection is refreshing. Try again shortly.');
  try {
    const current = account(ctx,provider);
    if (current.account_id !== row.account_id) throw new Error('Provider account changed. Retry the operation.');
    if (current.sealed !== row.sealed) return unseal(ctx,'token:'+provider,current.sealed).access;
    const updated = await exchange(ctx,provider,{grant_type:'refresh_token',refresh_token:data.refresh});
    const identity = await readIdentity(ctx,provider,updated.access);
    if (identity.id !== row.account_id) {
      transaction(ctx.db,() => {
        const removed = ctx.db.prepare('DELETE FROM provider_accounts WHERE owner=? AND provider=? AND sealed=?').run(ctx.owner,provider,row.sealed);
        if (removed.changes) ctx.db.prepare('DELETE FROM provider_selections WHERE owner=? AND provider=?').run(ctx.owner,provider);
      });
      throw new Error('The provider identity changed during refresh. Reconnect your account.');
    }
    updated.refresh ||= data.refresh;
    const saved = ctx.db.prepare('UPDATE provider_accounts SET sealed=? WHERE owner=? AND provider=? AND sealed=?')
      .run(seal(ctx,'token:'+provider,updated),ctx.owner,provider,row.sealed);
    if (saved.changes !== 1) throw new Error('This provider connection changed. Retry with its current account.');
    return updated.access;
  } finally {
    ctx.db.prepare('DELETE FROM provider_refresh_locks WHERE owner=? AND provider=? AND claim=?').run(ctx.owner,provider,claim);
  }
}

function apiRequest(ctx,provider,path,token,opts = {}) {
  const origin = provider === 'x' ? 'https://api.x.com' : 'https://api.github.com';
  if (typeof path !== 'string' || !path.startsWith('/') || new URL(path,origin).origin !== origin) throw new Error('Invalid provider API path.');
  const headers = {accept:'application/json',authorization:'Bearer '+token,'user-agent':'Dropped-ChatGPT'};
  if (provider === 'github') {
    headers.accept = 'application/vnd.github+json';
    headers['x-github-api-version'] = '2022-11-28';
  }
  if (opts.body) headers['content-type'] = 'application/json';
  return request(ctx, new URL(path,origin),{...opts,headers,body:opts.body ? JSON.stringify(opts.body) : undefined});
}

async function api(ctx,provider,path,opts) {
  return readJson(await apiRequest(ctx,provider,path,await currentToken(ctx,provider),opts),provider);
}

async function readIdentity(ctx,provider,token) {
  const data = await readJson(await apiRequest(ctx,provider,provider === 'x' ? '/2/users/me' : '/user',token),provider);
  const id = provider === 'x' ? data.data?.id : data.id;
  const label = provider === 'x' ? data.data?.username : data.login;
  if (!id || !label) throw new Error('The provider could not verify your account identity.');
  return {id:String(id),label:String(label)};
}

async function finishConsent(ctx,provider,query) {
  setup(ctx.db);
  const state = query.get('state') || '';
  if (state.length !== 43) throw new Error('Invalid or expired authorization link.');
  // Claim the nonce before contacting the provider. Keeping the claim until
  // commit lets disconnect or a newer connection cancel an in-flight exchange.
  const claim = random();
  const row = ctx.db.prepare('UPDATE provider_states SET state_digest=? WHERE state_digest=? AND provider=? AND expires>? AND (? IS NULL OR owner=?) RETURNING *')
    .get(claim,stamp(state),provider,now(),ctx.owner ?? null,ctx.owner ?? null);
  if (!row) throw new Error('Invalid or expired authorization link.');
  if (query.get('error') || !query.get('code')) {
    ctx.db.prepare('DELETE FROM provider_states WHERE state_digest=?').run(claim);
    throw new Error('Authorization was cancelled. Start again in dropped.');
  }
  const owned = {...ctx,owner:row.owner};
  const config = settings(owned,provider);
  const grant = await exchange(owned,provider,{
    grant_type:'authorization_code',code:query.get('code'),redirect_uri:config.redirect,
    code_verifier:unseal(owned,'state:'+provider,row.verifier),
  });
  const {id,label} = await readIdentity(owned,provider,grant.access);
  transaction(ctx.db,() => {
    const claimed = ctx.db.prepare('DELETE FROM provider_states WHERE state_digest=? AND expires>?').run(claim,now());
    if (claimed.changes !== 1) throw new Error('Connection changed. Restart authorization in dropped.');
    const old = ctx.db.prepare('SELECT account_id FROM provider_accounts WHERE owner=? AND provider=?').get(row.owner,provider);
    if (old && old.account_id !== String(id)) {
      ctx.db.prepare('DELETE FROM provider_selections WHERE owner=? AND provider=?').run(row.owner,provider);
    }
    ctx.db.prepare('INSERT OR REPLACE INTO provider_accounts VALUES (?,?,?,?,?)')
      .run(row.owner,provider,String(id),String(label),seal(owned,'token:'+provider,grant));
  });
}

export async function providerHttp(req,res,ctx,url) {
  const match = /^\/providers\/(x|github)\/callback$/.exec(url.pathname);
  if (!match) return false;
  res.setHeader('Content-Type','text/plain; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  if (req.method !== 'GET') {res.writeHead(405,{Allow:'GET'});res.end();return true;}
  try {
    await finishConsent(ctx,match[1],url.searchParams);
    res.writeHead(200);
    res.end(match[1] === 'x'
      ? 'X connected. Return to Dropped Setup, refresh, choose your bookmark folders, save the selection, and import.'
      : 'Connected. Return to dropped. in ChatGPT and choose what to include.');
  } catch (error) {
    res.writeHead(400);
    let hint = 'Connection failed or this link expired. Start a new connection in Dropped Setup.';
    if (error.message.includes('cancelled')) hint = 'Authorization cancelled. Return to Dropped Setup and connect again when ready.';
    else if (match[1] === 'x' && error instanceof ProviderError) {
      hint = 'X rejected the connection (HTTP ' + error.status + '). Check the callback and OAuth 2.0 credentials in the X Developer Console, then choose Connect X again.';
    }
    res.end(hint);
  }
  return true;
}

function selections(ctx,provider) {
  ownerContext(ctx);
  return ctx.db.prepare('SELECT data FROM provider_selections WHERE owner=? AND provider=? ORDER BY item_id')
    .all(ctx.owner,provider).map(row => JSON.parse(row.data));
}

function replaceSelections(ctx,provider,rows,accountId) {
  transaction(ctx.db,() => {
    if (account(ctx,provider).account_id !== accountId) throw new Error('This provider account changed. Reload the picker.');
    ctx.db.prepare('DELETE FROM provider_selections WHERE owner=? AND provider=?').run(ctx.owner,provider);
    const insert = ctx.db.prepare('INSERT INTO provider_selections VALUES (?,?,?,?)');
    for (const row of rows) insert.run(ctx.owner,provider,row.id,JSON.stringify(row));
  });
  return rows.map(row => ({...row,selected:true}));
}

function choose(rows,ids,all,limit = Infinity) {
  if (all === true && ids !== undefined) throw new Error('Choose either all repositories or a list of IDs.');
  if (!all && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string'))) throw new Error('Provide a list of IDs.');
  const requested = new Set(all ? rows.map(row => row.id) : ids);
  if (requested.size > limit) throw new Error(`Choose up to ${limit} repositories for a run.`);
  const result = rows.filter(row => requested.has(row.id));
  if (result.length !== requested.size) throw new Error('A selected item is unavailable. Reload the picker.');
  return result;
}

export function providerStatus(ctx) {
  ownerContext(ctx);
  const result = {};
  for (const provider of providerNames) {
    const row = ctx.db.prepare('SELECT account_label FROM provider_accounts WHERE owner=? AND provider=?').get(ctx.owner,provider);
    result[provider] = {connected:!!row,account:row?.account_label ?? null,selected:selections(ctx,provider).length};
  }
  if (ctx.local && ctx.owner === (ctx.env?.DROPPED_OWNER_ID || 'owner')) {
    result.x.developerSetup = {
      configured: !!ctx.env.X_CLIENT_ID,
      callbackUrl: callbackUrl(ctx.env, 'x'),
      consoleUrl: 'https://console.x.com/',
    };
  }
  return result;
}

export function disconnectProvider(ctx,{provider}) {
  ownerContext(ctx); validateProvider(provider);
  transaction(ctx.db,() => {
    for (const table of ['provider_states','provider_refresh_locks','provider_selections','provider_accounts']) {
      ctx.db.prepare('DELETE FROM '+table+' WHERE owner=? AND provider=?').run(ctx.owner,provider);
    }
  });
  return {provider,connected:false};
}

async function* xPages(ctx,path) {
  const seen = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({max_results:'100'});
    if (cursor) query.set('pagination_token',cursor);
    const page = await api(ctx,'x',path+'?'+query);
    if (page.errors?.length && !Array.isArray(page.data)) throw new Error('X could not read this folder. Check its permissions.');
    yield page.data ?? [];
    cursor = page.meta?.next_token;
    if (cursor && seen.has(cursor)) throw new Error('X repeated a pagination cursor. Retry sync.');
    seen.add(cursor);
  } while (cursor);
}

export async function listXFolders(ctx) {
  const {account_id:id} = account(ctx,'x');
  const selected = new Set(selections(ctx,'x').map(f => f.id));
  const folders = new Map();
  for await (const page of xPages(ctx,'/2/users/'+encodeURIComponent(id)+'/bookmarks/folders')) {
    for (const row of page) folders.set(String(row.id),{id:String(row.id),name:row.name,selected:selected.has(String(row.id))});
  }
  return {folders:[...folders.values()]};
}

export async function selectXFolders(ctx,{ids}) {
  const id = account(ctx,'x').account_id;
  const {folders} = await listXFolders(ctx);
  return {folders:replaceSelections(ctx,'x',choose(folders,ids,false),id)};
}

export async function syncX(ctx) {
  const {account_id:id} = account(ctx,'x');
  const folders = selections(ctx,'x');
  const result = {folders:folders.length,added:0,updated:0,skipped:0,unavailable:0};
  if (!folders.length) return result;
  const save = ctx.saveIdea ?? (await import('./store.mjs')).saveIdea;
  const visited = new Set();
  const row = ctx.db.prepare('SELECT digest FROM provider_imports WHERE owner=? AND account_id=? AND post_id=?');
  const record = ctx.db.prepare('INSERT OR REPLACE INTO provider_imports VALUES (?,?,?,?)');
  for (const folder of folders) {
    const path = '/2/users/'+encodeURIComponent(id)+'/bookmarks/folders/'+encodeURIComponent(folder.id);
    for await (const page of xPages(ctx,path)) {
      const ids = [...new Set(page.map(post => String(post.id)).filter(pid => /^\d+$/.test(pid) && !visited.has(pid)))];
      ids.forEach(pid => visited.add(pid));
      for (let i=0;i<ids.length;i+=100) {
        const batch = ids.slice(i,i+100);
        const query = new URLSearchParams({ids:batch.join(','),'tweet.fields':'id,text,note_tweet,created_at'});
        const lookup = await api(ctx,'x','/2/tweets?'+query);
        const found = new Map((lookup.data ?? []).map(post => [String(post.id),post]));
        for (const pid of batch) {
          const post = found.get(pid);
          const text = post?.note_tweet?.text || post?.text;
          if (typeof text !== 'string' || !text.trim()) {result.unavailable++; continue;}
          const digest = stamp(text);
          transaction(ctx.db,() => {
            if (account(ctx,'x').account_id !== id || !ctx.db.prepare('SELECT 1 FROM provider_selections WHERE owner=? AND provider=? AND item_id=?').get(ctx.owner,'x',folder.id)) {
              throw new Error('The connected X account or selected folders changed during sync. Retry sync.');
            }
            const old = row.get(ctx.owner,id,pid);
            if (old?.digest === digest) {result.skipped++; return;}
            save(ctx,{url:'https://x.com/i/web/status/'+pid,text,title:text.slice(0,100),source:'x_api'});
            record.run(ctx.owner,id,pid,digest);
            if (old) result.updated++; else result.added++;
          });
        }
      }
    }
  }
  return result;
}

async function* ghPages(ctx,path,field) {
  const ids = new Set();
  for (let page = 1;;page++) {
    const route = path+(path.includes('?')?'&':'?')+'per_page=100&page='+page;
    const response = await api(ctx,'github',route);
    const rows = field ? response[field] : response;
    if (!Array.isArray(rows)) throw new Error('GitHub returned an unexpected repository list.');
    for (const row of rows) {
      if (!ids.has(row.id)) {ids.add(row.id);yield row;}
      else if (rows.length === 100 && row === rows[0]) throw new Error('GitHub repeated a page. Please reload.');
    }
    if (rows.length < 100) break;
  }
}

export async function listGitHubRepos(ctx) {
  account(ctx,'github');
  const chosen = new Set(selections(ctx,'github').map(repo => repo.id));
  const repos = new Map();
  for await (const installation of ghPages(ctx,'/user/installations','installations')) {
    if (installation.suspended_at) continue;
    for await (const r of ghPages(ctx,'/user/installations/'+encodeURIComponent(installation.id)+'/repositories','repositories')) {
      const id = String(r.id);
      repos.set(id,{id,fullName:r.full_name,defaultBranch:r.default_branch,private:!!r.private,selected:chosen.has(id)});
    }
  }
  return {repositories:[...repos.values()].sort((a,b) => a.fullName.localeCompare(b.fullName))};
}

export async function selectGitHubRepos(ctx,{ids,all = false}) {
  const id = account(ctx,'github').account_id;
  const {repositories} = await listGitHubRepos(ctx);
  return {repositories:replaceSelections(ctx,'github',choose(repositories,ids,all,50),id)};
}

export function listSelectedRepos(ctx) {
  return selections(ctx,'github').map(repo => ({...repo,selected:true}));
}

async function scopedRepo(ctx,repository) {
  const selected = listSelectedRepos(ctx);
  const fullName = resolveRepositoryName(repository, selected.map(repo => repo.fullName));
  const chosen = selected.find(repo => repo.fullName === fullName);
  if (!chosen) throw new Error('This repository is outside your repository selection.');
  // Resolve by immutable GitHub ID on every operation so a name transferred to another
  // repository never inherits the previous owner's selection.
  const accountId = account(ctx,'github').account_id;
  const live = await api(ctx,'github','/repositories/'+encodeURIComponent(chosen.id));
  if (String(live.id) !== chosen.id || live.full_name.toLowerCase() !== chosen.fullName.toLowerCase()) throw new Error('Repository identity changed. Reload the picker and select it again.');
  return {repository:live.full_name,path:'/repos/'+live.full_name,defaultBranch:live.default_branch,repositoryId:chosen.id,accountId};
}

function verifySelection(ctx,repo) {
  const sameUser = account(ctx,'github').account_id === repo.accountId;
  const selected = ctx.db.prepare('SELECT 1 FROM provider_selections WHERE owner=? AND provider=? AND item_id=?').get(ctx.owner,'github',repo.repositoryId);
  if (!sameUser || !selected) throw new Error('The repository connection or selection changed. Review the experiment again.');
}

async function repoApi(ctx,repo,path,opts) {
  const token = await currentToken(ctx,'github');
  verifySelection(ctx,repo);
  return readJson(await apiRequest(ctx,'github',path,token,opts),'github');
}

function safeGitPath(path) {
  if (typeof path !== 'string' || path.length > 512 || path.split('/').some(p=>!p || p === '.' || p === '..' || p.toLowerCase() === '.git') || /[\\\x00-\x1f\x7f]/.test(path)) throw new Error('Specify a relative path within the repository.');
  return path;
}

function validRef(ref) {
  if (typeof ref !== 'string' || !ref || ref.length>255 || /[\x00-\x20\x7f~^:?*\[\\]/.test(ref) || ref.includes('..') || ref.includes('@{') || ref.startsWith('-')) throw new Error('Specify a valid branch name or commit SHA.');
  return ref;
}

async function headOf(ctx,repo,ref) {
  const branch = validRef(ref || repo.defaultBranch);
  const commit = await repoApi(ctx,repo,repo.path+'/commits/'+encodeURIComponent(branch));
  if (!shaPattern.test(commit.sha) || !shaPattern.test(commit.commit?.tree?.sha)) throw new Error('GitHub did not return a verifiable commit.');
  return {repository:repo.repository,sha:commit.sha,branch,treeSha:commit.commit.tree.sha};
}

export async function getRepoHead(ctx,{repository,ref}) {
  return headOf(ctx,await scopedRepo(ctx,repository),ref);
}

export async function getRepoEvidence(ctx,{repository,ref,path}) {
  const repo = await scopedRepo(ctx,repository);
  const commit = await headOf(ctx,repo,ref);
  const where = path ? '/contents/'+safeGitPath(path).split('/').map(encodeURIComponent).join('/') : '/readme';
  const file = await repoApi(ctx,repo,repo.path+where+'?ref='+commit.sha);
  if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string' || file.size > 512*1024) throw new Error('Select a text file under 512 KiB.');
  const buffer = Buffer.from(file.content,'base64');
  if (buffer.includes(0) || buffer.length > 512*1024) throw new Error('Select a text file under 512 KiB.');
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(buffer); } catch {throw new Error('Select a UTF-8 text file.');}
  return {...commit,path:file.path,text,url:'https://github.com/'+repo.repository+'/blob/'+commit.sha+'/'+file.path.split('/').map(encodeURIComponent).join('/')};
}

export async function listRepoFiles(ctx,{repository,ref,prefix=''}) {
  if (prefix) safeGitPath(prefix.replace(/\/$/,''));
  const repo = await scopedRepo(ctx,repository);
  const commit = await headOf(ctx,repo,ref);
  // Walk the requested directory's immediate entries; large monorepo trees need not fit in one response.
  const directory = prefix.replace(/\/$/,'').split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const entries = await repoApi(ctx,repo,repo.path+'/contents'+(directory?'/'+directory:'')+'?ref='+commit.sha);
  if (!Array.isArray(entries)) throw new Error('Choose a directory prefix.');
  return {...commit,paths:entries.slice(0,100).map(item => ({path:item.path,type:item.type})),truncated:entries.length>100};
}

export async function readArchive(ctx,{repository,ref}) {
  if (!shaPattern.test(ref)) throw new Error('Archive reads require an exact commit SHA.');
  const repo = await scopedRepo(ctx,repository);
  const token = await currentToken(ctx,'github');
  verifySelection(ctx,repo);
  const response = await apiRequest(ctx,'github',repo.path+'/tarball/'+ref,token);
  if (response.ok) return bytesOf(response,32*1024*1024);
  const location = response.headers.get('location');
  await response.body?.cancel();
  if (![301,302,303,307,308].includes(response.status) || !location) throw new ProviderError('github',response.status);
  const url = new URL(location);
  if (url.origin !== 'https://codeload.github.com' || url.username || url.password) throw new Error('Unexpected GitHub archive host.');
  const archive = await request(ctx,url);
  if (!archive.ok) {await archive.body?.cancel();throw new ProviderError('github',archive.status);}
  return bytesOf(archive,32*1024*1024);
}

function newBranch(head) {
  validRef(head);
  if (!/^dropped\/[a-z0-9][a-z0-9._/-]{0,180}$/i.test(head) || head.endsWith('.lock') || head.endsWith('.') || head.split('/').some(part=>!part || part.startsWith('.'))) throw new Error('Candidate branches must use the dropped/ namespace.');
  return head;
}

async function lookupCandidate(ctx,repo,head,parent,tree) {
  let reference;
  try { reference = await repoApi(ctx,repo,repo.path+'/git/ref/heads/'+encodeURIComponent(head)); }
  catch (error) {if(error.status === 404)return null;throw error;}
  const commit = await repoApi(ctx,repo,repo.path+'/git/commits/'+reference.object.sha);
  if (commit.tree?.sha !== tree || commit.parents?.length !== 1 || commit.parents[0].sha !== parent) throw new Error('The candidate branch has changed. Review the existing branch before retrying.');
  return {repository:repo.repository,branch:head,sha:commit.sha};
}

export async function publishCandidate(ctx,{repository,baseSha,head,changes}) {
  newBranch(head);
  if (!shaPattern.test(baseSha) || !Array.isArray(changes) || !changes.length || changes.length > 300) throw new Error('Provide an exact base SHA and 1–300 changed files.');
  const seen = new Set();
  let size = 0;
  const entries = changes.map(change => {
    const path = safeGitPath(change.path);
    if (seen.has(path)) throw new Error('Duplicate candidate path.');
    seen.add(path);
    if (change.content !== null && typeof change.content !== 'string') throw new Error('Candidate content must be UTF-8 text or null for deletion.');
    if (change.content?.includes('\0')) throw new Error('Binary candidate files are unsupported.');
    size += Buffer.byteLength(change.content || '');
    if (size>8*1024*1024) throw new Error('Candidate exceeds 8 MiB.');
    const mode = change.mode || '100644';
    if (!['100644','100755'].includes(mode)) throw new Error('Unsupported Git file mode.');
    return {path,type:'blob',mode,...(change.content === null ? {sha:null} : {content:change.content})};
  });
  const repo = await scopedRepo(ctx,repository);
  const parent = await headOf(ctx,repo,baseSha);
  if (parent.sha !== baseSha) throw new Error('Base commit changed.');
  const tree = await repoApi(ctx,repo,repo.path+'/git/trees',{method:'POST',body:{base_tree:parent.treeSha,tree:entries}});
  if (!shaPattern.test(tree.sha) || tree.sha === parent.treeSha) throw new Error('Candidate contains no verifiable changes.');
  const existing = await lookupCandidate(ctx,repo,head,baseSha,tree.sha);
  if (existing) return existing;
  const commit = await repoApi(ctx,repo,repo.path+'/git/commits',{method:'POST',body:{message:'Dropped experiment '+head,tree:tree.sha,parents:[baseSha]}});
  if (!shaPattern.test(commit.sha)) throw new Error('GitHub did not return a candidate commit.');
  try {
    await repoApi(ctx,repo,repo.path+'/git/refs',{method:'POST',body:{ref:'refs/heads/'+head,sha:commit.sha}});
  } catch(error) {
    const concurrent = await lookupCandidate(ctx,repo,head,baseSha,tree.sha);
    if (concurrent) return concurrent;
    throw error;
  }
  return {repository:repo.repository,branch:head,sha:commit.sha};
}

function prResult(repo,pr) {
  return {repository:repo.repository,number:pr.number,url:pr.html_url,head:pr.head.ref,headSha:pr.head.sha,base:pr.base.ref,baseSha:pr.base.sha,state:pr.state,draft:!!pr.draft,merged:!!pr.merged};
}

export async function openDraftPR(ctx,{repository,base,head,title,body=''}) {
  newBranch(head); validRef(base);
  if (typeof title !== 'string' || !title.trim()) throw new Error('Provide a PR title.');
  const repo = await scopedRepo(ctx,repository);
  const query = new URLSearchParams({state:'all',base,head:repo.repository.split('/')[0]+':'+head});
  const existing = async () => {
    const rows = await repoApi(ctx,repo,repo.path+'/pulls?'+query);
    return rows.find(pr => String(pr.head?.repo?.id) === repo.repositoryId && pr.head.ref === head && pr.base.ref === base);
  };
  let pr = await existing();
  if (!pr) {
    try { pr = await repoApi(ctx,repo,repo.path+'/pulls',{method:'POST',body:{head,base,title,body,draft:true}}); }
    catch (error) {pr=await existing();if(!pr)throw error;}
  }
  return prResult(repo,pr);
}

export async function inspectPR(ctx,{repository,number}) {
  if (!Number.isSafeInteger(number) || number<1) throw new Error('Supply a positive PR number.');
  const repo = await scopedRepo(ctx,repository);
  return prResult(repo,await repoApi(ctx,repo,repo.path+'/pulls/'+number));
}

// Internal owner-authorized orchestration only. The caller binds the owner-facing
// confirmation to this PR and tested head. No MCP tool exposes this directly.
export async function mergeReviewedPR(ctx,{repository,number,headSha}) {
  if (!shaPattern.test(headSha) || !Number.isSafeInteger(number) || number<1) throw new Error('Supply the reviewed PR number and full head SHA.');
  const repo = await scopedRepo(ctx,repository);
  const route = repo.path+'/pulls/'+number;
  const pr = await repoApi(ctx,repo,route);
  newBranch(pr.head.ref);
  if (String(pr.head?.repo?.id) !== repo.repositoryId || pr.head.sha !== headSha) throw new Error('The reviewed PR head changed. Review the new benchmark and capture.');
  if (pr.merged) return {repository,number,merged:true,sha:pr.merge_commit_sha};
  if (pr.state !== 'open') throw new Error('This PR is closed.');
  // GitHub cannot merge a draft (and provides no REST endpoint to mark it ready).
  if (pr.draft) {
    if (!pr.node_id) throw new Error('The PR must be marked ready for review.');
    const result = await repoApi(ctx,repo,'/graphql',{method:'POST',body:{
      query:'mutation($id: ID!) { markPullRequestReadyForReview(input:{pullRequestId:$id}) { pullRequest { isDraft } } }',
      variables:{id:pr.node_id},
    }});
    if (result.errors?.length || result.data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) throw new Error('GitHub could not mark this draft ready for review. Check your permissions.');
  }
  const result = await repoApi(ctx,repo,route+'/merge',{method:'PUT',body:{sha:headSha}});
  if (!result.merged) throw new Error('GitHub did not merge the PR. Check required reviews and branch rules.');
  return {repository,number,merged:true,sha:result.sha};
}

const objectSchema = (properties = {},required = []) => ({type:'object',properties,required,additionalProperties:false});
const str = {type:'string'};
const ids = {type:'array',items:{type:'string'},uniqueItems:true};
const provider = {type:'string',enum:providerNames};
const onlyOwner = {ownerOnly:true};
export function providerTools(register) {
  register('provider_status','Check which X and GitHub accounts are connected and how many folders or repositories are selected.',objectSchema(),providerStatus);
  register('connect_provider','Start an owner-authorized X or GitHub OAuth connection and return its consent link.',objectSchema({provider,offline:{type:'boolean'}},['provider']),connectProvider,onlyOwner);
  register('disconnect_provider','Disconnect this provider from dropped. and clear its folder or repository selection.',objectSchema({provider},['provider']),disconnectProvider,onlyOwner);
  register('list_x_folders','List the signed-in user’s X bookmark folders and indicate which are selected.',objectSchema(),listXFolders);
  register('select_x_folders','Replace the owner’s X folder selection using IDs returned by list_x_folders.',objectSchema({ids},['ids']),selectXFolders,onlyOwner);
  register('sync_x_bookmarks','Import and verify bookmarked post text from selected X folders. Repeated imports reuse unchanged posts.',objectSchema(),syncX);
  register('list_github_repos','List repositories accessible to this GitHub user and app installation, including selected state.',objectSchema(),listGitHubRepos);
  register('select_github_repos','Replace the owner’s selected GitHub repositories, up to fifty, by IDs or all available.',objectSchema({ids,all:{type:'boolean'}}),selectGitHubRepos,onlyOwner);
  register('get_repo_evidence','Read a selected repository’s README or a UTF-8 file pinned to a commit, returning its SHA and source link.',objectSchema({repository:str,ref:str,path:str},['repository']),getRepoEvidence);
  register('list_repo_files','List files and directories under a selected repository path, pinned to a commit. Use a directory prefix to narrow results.',objectSchema({repository:str,ref:str,prefix:str},['repository']),listRepoFiles);
}

export async function getXPost(ctx,{url}) {
  const original = new URL(url);
  if (original.protocol !== 'https:' || !['x.com','www.x.com','twitter.com','www.twitter.com'].includes(original.hostname)) throw new Error('Use an HTTPS X post URL.');
  const match = /^(?:\/i\/web|\/[a-zA-Z0-9_]+)\/status\/(\d+)\/?$/.exec(original.pathname);
  if (!match) throw new Error('Use an X post URL containing its status ID.');
  const post = (await api(ctx,'x','/2/tweets/'+match[1]+'?tweet.fields=id,text,note_tweet')).data;
  const text = post?.note_tweet?.text || post?.text;
  if (String(post?.id) !== match[1] || typeof text !== 'string' || !text.trim()) throw new Error('The original post is unavailable to this X account.');
  return {url:'https://x.com/i/web/status/'+match[1],text};
}
