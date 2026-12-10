import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connectProvider, providerStatus } from '../src/providers.mjs';
import { loadLocalEnv } from '../src/config.mjs';
import { localGithubSetup, makeManifest } from '../scripts/connect-github.mjs';

test('local GitHub setup declares both access levels and exact callbacks',()=>{
  const origin='http://127.0.0.1:8788', name='Dropped fixture';
  const write=makeManifest(origin,name,'write'), read=makeManifest(origin,name,'read');
  assert.equal(write.public,false);
  assert.equal(write.default_permissions.pull_requests,'write');
  assert.equal(read.default_permissions.contents,'read');
  assert.equal(read.default_permissions.pull_requests,undefined);
  assert.deepEqual(write.callback_urls,[origin+'/providers/github/callback']);
});

test('the registration flow saves credentials privately and selects only the repository the owner confirms',async t=>{
  const probe=createServer();
  try {await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));}
  catch(e){if(['EPERM','EACCES'].includes(e.code)){t.skip('loopback unavailable');return;}throw e;}
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const dir=await mkdtemp(join(tmpdir(),'dropped-wizard-'));
  const file=join(dir,'settings.env');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(file,'DROPPED_TOKEN_KEY='+randomBytes(32).toString('base64')+'\nX_CLIENT_ID=x-fixture\nDROPPED_DB_PATH='+join(dir,'db.sqlite')+'\n',{mode:0o600});
  const repo='alice/example', appSecret='fixture-secret';
  const mock=async(input)=>{
    const {pathname}=new URL(input);
    if(pathname.startsWith('/app-manifests/'))return Response.json({owner:{login:'alice'},slug:'local-dropped-fixture',client_id:'Iv-fixture',client_secret:appSecret,pem:'discard-fixture-pem'});
    if(pathname==='/2/oauth2/token')return Response.json({access_token:'x-fixture-user-token'});
    if(pathname==='/2/users/me')return Response.json({data:{id:'88',username:'x-fixture'}});
    if(pathname==='/login/oauth/access_token')return Response.json({access_token:'fixture-user-token'});
    if(pathname==='/user')return Response.json({id:123,login:'alice'});
    if(pathname==='/user/installations')return Response.json({installations:[{id:4}]});
    if(pathname==='/user/installations/4/repositories')return Response.json({repositories:[{id:10,full_name:repo,default_branch:'main'},{id:11,full_name:'alice/other',default_branch:'main'}]});
    throw Error('Unexpected provider request.');
  };
  const {server,origin}=localGithubSetup({repo,port,env:{DROPPED_ENV_FILE:file},fetcher:mock});
  await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  t.after(async()=>{const finished=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await finished;});
  const start=await fetch(origin+'/setup/github');
  const cookie=start.headers.get('set-cookie').split(';')[0];
  const page=await start.text();
  const state=page.match(/\/settings\/apps\/new\?state=([^"]+)/)[1];
  const callback=origin+'/setup/github/registered?code=fixture-code&state='+state;
  assert.equal((await fetch(callback)).status,400);
  const done=await fetch(callback,{headers:{cookie},redirect:'manual'});
  assert.equal(done.status,303);
  const config=await readFile(file,'utf8');
  assert.ok(config.includes('GITHUB_CLIENT_SECRET='+appSecret));
  assert.ok(!config.includes('discard-fixture-pem'));
  assert.ok(!page.includes(appSecret));
  assert.equal((await fetch(callback,{headers:{cookie}})).status,400);
  const recovery=await fetch(origin+'/setup/github/installed',{headers:{cookie}});
  const form=await recovery.text();
  assert.match(form,/Authorize GitHub and use alice\/example/);
  const csrf=form.match(/name="csrf" value="([^"]+)"/)[1];
  const post=(path,source='null',token=csrf)=>fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie,origin:source},
    body:new URLSearchParams({csrf:token})});
  const stale=await post('/setup/github/authorize','null','invalid');
  assert.equal(stale.status,403);
  assert.match(await stale.text(),/Continue with the registered app/);
  assert.equal((await post('/setup/github/authorize','https://untrusted.invalid')).status,403);
  assert.equal((await post('/setup/github/select')).status,400);
  const auth=await post('/setup/github/authorize');
  const oauthState=new URL(auth.headers.get('location')).searchParams.get('state');
  const grant=origin+'/providers/github/callback?state='+oauthState+'&code=fixture-code';
  assert.equal((await fetch(grant,{redirect:'manual'})).status,400);
  const confirmed=await fetch(grant,{headers:{cookie},redirect:'manual'});
  const xCallback=await fetch(origin+'/providers/x/callback?error=access_denied');
  assert.equal(xCallback.status,400);assert.doesNotMatch(await xCallback.text(),/Page unavailable/);
  assert.equal(confirmed.status,200);assert.match(await confirmed.text(),/Project connected/);
  const db=new DatabaseSync(join(dir,'db.sqlite'));
  try {
    assert.deepEqual(db.prepare("SELECT item_id FROM provider_selections WHERE provider='github'").all().map(v=>v.item_id),['10']);
    const ctx={db,owner:'owner',env:loadLocalEnv({DROPPED_ENV_FILE:file})};
    const xState=new URL(connectProvider(ctx,{provider:'x'}).authorizationUrl).searchParams.get('state');
    assert.equal((await fetch(origin+'/providers/x/callback?code=x-fixture&state='+xState)).status,200);
    assert.equal(providerStatus(ctx).x.account,'x-fixture');
  } finally {db.close();}
});
