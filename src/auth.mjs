import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const digest = s => createHash('sha256').update(s).digest();
function matches(a,b) { return typeof a==='string' && typeof b==='string' && b.length>0 && timingSafeEqual(digest(a),digest(b)); }
export function localControls(path) {
  const file=resolve(dirname(path),'owner-control.key');
  if (!existsSync(file)) {
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    try { writeFileSync(file,randomBytes(24).toString('base64url'),{mode:0o600,flag:'wx'}); }
    catch(error) { if (error.code!=='EEXIST') throw error; }
  }
  return readFileSync(file,'utf8').trim();
}
const jwksCache = new Map();
export async function authenticate(req,env) {
  const auth=req.headers.authorization || '';
  const match=/^Bearer (\S+)$/i.exec(auth);
  if (!match) return null;
  if (env.DROPPED_OWNER_TOKEN?.length>=32 && matches(match[1],env.DROPPED_OWNER_TOKEN)) return env.DROPPED_OWNER_ID || 'owner';
  if (!env.DROPPED_JWKS_URL || !env.DROPPED_ISSUER || !env.DROPPED_AUDIENCE) return null;
  if (!jwksCache.has(env.DROPPED_JWKS_URL)) jwksCache.set(env.DROPPED_JWKS_URL,createRemoteJWKSet(new URL(env.DROPPED_JWKS_URL)));
  try {
    const {payload}=await jwtVerify(match[1],jwksCache.get(env.DROPPED_JWKS_URL),{
      issuer:env.DROPPED_ISSUER,audience:env.DROPPED_AUDIENCE,algorithms:['RS256','ES256','EdDSA'],requiredClaims:['exp','sub']});
    return typeof payload.sub==='string' && payload.sub ? 'oauth:'+payload.sub : null;
  } catch {return null;}
}
export function controlsCode(ctx) {
  if (ctx.owner.startsWith('oauth:')) {
    try {
      const codes=JSON.parse(ctx.env.DROPPED_CONTROL_CODES || '{}');
      return typeof codes?.[ctx.owner]==='string' ? codes[ctx.owner] : '';
    } catch {throw new Error('Check the server’s per-owner control code configuration.');}
  }
  return ctx.env.DROPPED_CONTROL_CODE || (ctx.local ? localControls(ctx.env.DROPPED_DB_PATH) : '');
}
function init(ctx) {
  ctx.db.exec(`CREATE TABLE IF NOT EXISTS control_grants(owner TEXT NOT NULL, hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS panel_requests (
      owner TEXT NOT NULL, request_id TEXT PRIMARY KEY, claim_hash TEXT NOT NULL,
      expires INTEGER NOT NULL, approved INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS control_attempts(owner TEXT PRIMARY KEY, failures INTEGER NOT NULL, since INTEGER NOT NULL);`);
}
export function requestPanelAccess(ctx) {
  if (!ctx.local) throw new Error('Open a local Dropped panel to request desktop access.');
  init(ctx);
  const now = Date.now();
  ctx.db.prepare('DELETE FROM panel_requests WHERE expires <= ?').run(now);
  const requestId = randomBytes(8).toString('hex').toUpperCase();
  const claimKey = randomBytes(32).toString('base64url');
  const expires = now + 5 * 60_000;
  const inserted = ctx.db.prepare(`
    INSERT INTO panel_requests(owner, request_id, claim_hash, expires)
    SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM panel_requests WHERE owner = ?) < 12
  `).run(ctx.owner, requestId, digest(claimKey).toString('hex'), expires, ctx.owner);
  if (!inserted.changes) throw new Error('Too many pending panel requests. Wait five minutes and try again.');
  return {
    content: [{type: 'text', text: 'Waiting for the owner to authorize the local panel.'}],
    _meta: {requestId, claimKey, expires},
  };
}

// Called by the local terminal command. No MCP tool can approve a request.
export function approvePanelRequest(ctx, requestId) {
  if (!ctx.local) throw new Error('Confirm panel access on the computer running Dropped.');
  init(ctx);
  const approved = ctx.db.prepare(`
    UPDATE panel_requests SET approved = 1 WHERE owner = ? AND request_id = ? AND expires > ?
  `).run(ctx.owner, requestId, Date.now());
  if (!approved.changes) throw new Error('This panel request is unavailable or expired. Start again in Dropped.');
}

export function claimPanelAccess(ctx, {requestId, claimKey}) {
  if (!ctx.local) throw new Error('Return to the local Dropped panel to finish.');
  init(ctx);
  const now = Date.now();
  const claimHash = digest(claimKey).toString('hex');
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const request = ctx.db.prepare(`
      SELECT approved FROM panel_requests WHERE owner = ? AND request_id = ? AND claim_hash = ? AND expires > ?
    `).get(ctx.owner, requestId, claimHash, now);
    if (!request) throw new Error('This panel request is unavailable or expired. Start again in Dropped.');
    let result = {content: [{type: 'text', text: 'Awaiting terminal confirmation.'}], _meta: {pending: true}};
    if (request.approved) {
      ctx.db.prepare('DELETE FROM panel_requests WHERE request_id = ?').run(requestId);
      result = issueGrant(ctx, now);
    }
    ctx.db.exec('COMMIT');
    return result;
  } catch (error) {
    ctx.db.exec('ROLLBACK');
    throw error;
  }
}

export function unlock(ctx,code) {
  if (ctx.local) throw new Error('Authorize the local panel from your terminal.');
  init(ctx);
  const now=Date.now();
  const last=ctx.db.prepare('SELECT * FROM control_attempts WHERE owner=?').get(ctx.owner);
  if (last?.failures>=8 && last.since>now-300000) throw new Error('Too many unlock attempts. Try again in five minutes.');
  const secret=controlsCode(ctx);
  if (!secret || secret.length<12 || !matches(code,secret)) {
    const active=last && last.since>now-300000;
    ctx.db.prepare('INSERT OR REPLACE INTO control_attempts VALUES(?,?,?)').run(ctx.owner,active?last.failures+1:1,active?last.since:now);
    throw new Error('Owner controls are locked. Enter the control code set for this account.');
  }
  ctx.db.prepare('DELETE FROM control_attempts WHERE owner=?').run(ctx.owner);
  return issueGrant(ctx, now);
}
function issueGrant(ctx, now) {
  ctx.db.prepare('DELETE FROM control_grants WHERE expires<=?').run(now);
  const grant=randomBytes(32).toString('base64url');
  const expires=now+1800000;
  ctx.db.prepare('INSERT INTO control_grants VALUES(?,?,?)').run(ctx.owner,digest(grant).toString('hex'),expires);
  return {content:[{type:'text',text:'Owner controls unlocked for this panel.'}],_meta:{droppedOwnerGrant:grant,expires}};
}
export function assertControls(ctx,grant) {
  init(ctx);
  if (typeof grant!=='string' || !ctx.db.prepare('SELECT 1 FROM control_grants WHERE hash=? AND owner=? AND expires>?')
    .get(digest(grant).toString('hex'),ctx.owner,Date.now())) throw new Error('Unlock owner controls in the dropped. panel to confirm this action.');
}
