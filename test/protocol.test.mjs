import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {service} from '../src/server.mjs';
import {openDatabase} from '../src/store.mjs';
import {approvePanelRequest} from '../src/auth.mjs';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';

const run = promisify(execFile);
const serverPath = fileURLToPath(new URL('../src/server.mjs',import.meta.url));
const clientName = {name:'dropped-protocol-test',version:'1.0.0'};
const call = (client,name,args={}) => client.callTool({name,arguments:args});

async function workspace(t) {
  const dir=await mkdtemp(join(tmpdir(),'dropped-protocol-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'settings.env');
  await writeFile(config,'',{mode:0o600});
  return {dir,env:{DROPPED_DB_PATH:join(dir,'dropped.sqlite'),DROPPED_ENV_FILE:config}};
}

async function ownerCode(env) {
  const result=await run(process.execPath,[serverPath,'--owner-code'],{env:{PATH:process.env.PATH,...env}});
  return result.stdout.trim();
}

async function authorizeLocal(client,env) {
  const start=await call(client,'dropped_request_panel_access');
  const {requestId,claimKey}=start._meta;
  const claim=()=>call(client,'dropped_claim_panel_access',{requestId,claimKey});
  assert.equal((await claim())._meta?.pending,true);
  const db=openDatabase(env.DROPPED_DB_PATH);
  try { approvePanelRequest({local:true,owner:env.DROPPED_OWNER_ID||'owner',db},requestId); }
  finally { db.close(); }
  const granted=await claim();
  assert.equal((await claim()).isError,true);
  return granted;
}

async function startLocal(t,env) {
  const client=new Client(clientName);
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({
    command:process.execPath,args:[serverPath,'--stdio'],env,stderr:'pipe',
  }));
  return client;
}

test('stdio negotiates MCP and exposes the inbox, idea resource and owner-only triage',async t=>{
  const {dir,env}=await workspace(t);
  const secret=await ownerCode(env);
  assert.ok(secret.length>=12);
  if (process.platform!=='win32') assert.equal((await stat(join(dir,'owner-control.key'))).mode&0o777,0o600);
  assert.equal(await ownerCode(env),secret);

  const client=await startLocal(t,env);
  assert.equal(client.getServerVersion()?.name,'dropped-chatgpt');
  const {tools}=await client.listTools();
  const triage=tools.find(tool=>tool.name==='dropped_triage');
  assert.deepEqual(triage._meta.ui.visibility,['app']);
  assert.ok(triage.inputSchema.required.includes('ownerGrant'));

  const {structuredContent:{idea}}=await call(client,'dropped_save_idea',{title:'Reduce processing cost',text:'Batch identical inputs.'});
  const list=await client.listResources();
  const view=list.resources.find(row=>row.uri.startsWith('ui://'));
  assert.ok(view);
  const {contents:[html]}=await client.readResource({uri:view.uri});
  assert.match(html.text,/<!doctype html>/i);
  assert.equal(html.mimeType,'text/html;profile=mcp-app');
  const templates=await client.listResourceTemplates();
  assert.ok(templates.resourceTemplates.some(row=>row.uriTemplate==='dropped://ideas/{id}'));
  const uri='dropped://ideas/'+idea.id;
  const read=async c=>JSON.parse((await c.readResource({uri})).contents[0].text).idea;
  assert.equal((await read(client)).title,'Reduce processing cost');

  assert.ok(!tools.some(tool=>tool.name==='dropped_unlock_controls'));
  assert.deepEqual(tools.find(tool=>tool.name==='dropped_request_panel_access')._meta.ui.visibility,['app']);
  await assert.rejects(call(client,'dropped_unlock_controls',{code:secret}));
  const args={ideaId:idea.id,action:'try'};
  assert.equal((await call(client,'dropped_triage',args)).isError,true);
  const unlocked=await authorizeLocal(client,env);
  assert.ok(unlocked._meta.droppedOwnerGrant);
  const grant=unlocked._meta.droppedOwnerGrant;
  assert.ok(!JSON.stringify(unlocked.content).includes(grant));
  assert.equal((await call(client,'dropped_triage',{...args,ownerGrant:grant})).structuredContent.idea.state,'discussing');

  const other=await startLocal(t,{...env,DROPPED_OWNER_ID:'second-owner'});
  assert.deepEqual((await call(other,'dropped_list_ideas')).structuredContent.ideas,[]);
  await assert.rejects(other.readResource({uri}));
  const denied=await call(other,'dropped_triage',{...args,ownerGrant:grant});
  assert.equal(denied.isError,true);
  assert.match(denied.content[0].text,/Unlock owner controls/);
});

test('a panel grant is bound to its request, local owner and expiry',async t=>{
  const {env}=await workspace(t);
  const client=await startLocal(t,env);
  const other=await startLocal(t,{...env,DROPPED_OWNER_ID:'another-owner'});
  const first=(await call(client,'dropped_request_panel_access'))._meta;
  const second=(await call(client,'dropped_request_panel_access'))._meta;
  assert.ok(first.requestId!==second.requestId);
  const claim=(c,requestId,claimKey)=>call(c,'dropped_claim_panel_access',{requestId,claimKey});
  assert.equal((await claim(client,first.requestId,second.claimKey)).isError,true);
  assert.equal((await claim(other,first.requestId,first.claimKey)).isError,true);
  await assert.rejects(run(process.execPath,[serverPath,'--approve-panel',first.requestId],{env:{PATH:process.env.PATH,...env}}),/Run this command yourself in a local terminal/);
  const db=openDatabase(env.DROPPED_DB_PATH);
  try {
    assert.throws(()=>approvePanelRequest({db,local:true,owner:'another-owner'},first.requestId),/unavailable/);
    db.prepare('UPDATE panel_requests SET expires=0 WHERE request_id=?').run(first.requestId);
    assert.throws(()=>approvePanelRequest({db,local:true,owner:'owner'},first.requestId),/expired/);
    assert.equal((await claim(client,first.requestId,first.claimKey)).isError,true);
  } finally {db.close();}
});

test('the legacy HTTP owner-code command honors settings and is unavailable as a desktop tool',async t=>{
  const {env}=await workspace(t);
  const code=randomBytes(20).toString('base64url');
  const configured={...env,DROPPED_OWNER_TOKEN:randomBytes(32).toString('hex')};
  await writeFile(env.DROPPED_ENV_FILE,'DROPPED_CONTROL_CODE='+code+'\n');
  assert.ok((await ownerCode(configured))===code,'the printed code must match the shared local settings file');
  const override=randomBytes(20).toString('base64url');
  const result=await run('npm',['--silent','run','owner-code'],{
    cwd:fileURLToPath(new URL('..',import.meta.url)),
    env:{PATH:process.env.PATH,...configured,DROPPED_CONTROL_CODE:override},
  });
  assert.ok(result.stdout.trim()===override,'the normal npm command must honor a shell override');
  const client=await startLocal(t,configured);
  await assert.rejects(call(client,'dropped_unlock_controls',{code}));
  assert.ok((await authorizeLocal(client,configured))._meta?.droppedOwnerGrant);
});

async function listen(t,server) {
  try {
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});
    });
  } catch (error) {
    if (['EACCES','EPERM'].includes(error.code) && !process.env.DROPPED_REQUIRE_LOOPBACK_TESTS) {
      t.skip('This host disallows a loopback listener; run the same test with local networking enabled.');
      return null;
    }
    throw error;
  }
  t.after(async()=>{
    const closing=new Promise(resolve=>server.close(resolve));
    server.closeAllConnections();
    await closing;
  });
  return new URL('http://127.0.0.1:'+server.address().port+'/mcp');
}

test('a loopback HTTP SDK client authenticates, reads resources and confirms an owner-only action',async t=>{
  const {env}=await workspace(t);
  const token=randomBytes(32).toString('hex'),code=randomBytes(24).toString('base64url');
  const svc=service({...env,DROPPED_OWNER_TOKEN:token,DROPPED_CONTROL_CODE:code});
  t.after(()=>svc.db.close());
  const url=await listen(t,svc.server);
  if (!url)return;

  const headers={'content-type':'application/json',accept:'application/json, text/event-stream'};
  const unauthenticated=await fetch(url,{method:'POST',headers,body:'{}'});
  assert.equal(unauthenticated.status,401);
  assert.match(unauthenticated.headers.get('www-authenticate'),/^Bearer /);
  const wrong=await fetch(url,{method:'POST',headers:{...headers,authorization:'Bearer incorrect'},body:'{}'});
  assert.equal(wrong.status,401);
  const untrusted=await fetch(url,{method:'POST',headers:{...headers,authorization:'Bearer '+token,origin:'https://untrusted.invalid'},body:'{}'});
  assert.equal(untrusted.status,403);
  const invalidJson=await fetch(url,{method:'POST',headers:{...headers,authorization:'Bearer '+token},body:'{'});
  assert.equal(invalidJson.status,400);
  const client=new Client(clientName);
  t.after(()=>client.close());
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer '+token,origin:url.origin}}}));
  assert.ok((await client.listTools()).tools.some(tool=>tool.name==='select_x_folders'));
  const {structuredContent:{idea}}=await call(client,'dropped_save_idea',{title:'Local HTTP idea',text:'Try faster lookup.'});
  const resource=await client.readResource({uri:'dropped://ideas/'+idea.id});
  assert.equal(JSON.parse(resource.contents[0].text).idea.title,idea.title);
  const args={ideaId:idea.id,action:'reject'};
  assert.equal((await call(client,'dropped_triage',args)).isError,true);
  const unlocked=await call(client,'dropped_unlock_controls',{code});
  assert.equal((await call(client,'dropped_triage',{...args,ownerGrant:unlocked._meta.droppedOwnerGrant})).structuredContent.idea.state,'rejected');
});

test('the local HTTP service binds verified JWT subjects to their own ideas and owner grants',async t=>{
  const {env}=await workspace(t);
  const {privateKey,publicKey}=await generateKeyPair('ES256');
  const jwk={...await exportJWK(publicKey),alg:'ES256',kid:'test-signing-key'};
  const issuerServer=createServer((req,res)=>{
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({keys:[jwk]}));
  });
  const issuerUrl=await listen(t,issuerServer);
  if (!issuerUrl)return;
  const issuer=issuerUrl.origin;
  const envWithAuth={...env,DROPPED_JWKS_URL:issuer+'/keys',DROPPED_ISSUER:issuer,DROPPED_AUDIENCE:'dropped-test',
    DROPPED_CONTROL_CODES:JSON.stringify({'oauth:first':'first-test-owner-code','oauth:second':'second-test-owner-code'})};
  const svc=service(envWithAuth);
  t.after(()=>svc.db.close());
  const url=await listen(t,svc.server);
  if (!url)return;

  const sign=(subject,audience='dropped-test')=>new SignJWT({}).setProtectedHeader({alg:'ES256',kid:jwk.kid})
    .setIssuer(issuer).setSubject(subject).setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const sdk=async subject=>{
    const client=new Client(clientName);
    t.after(()=>client.close());
    await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:'Bearer '+await sign(subject)}}}));
    return client;
  };
  const {status}=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+await sign('first','different-service')},body:'{}'});
  assert.equal(status,401);
  const first=await sdk('first'),second=await sdk('second');
  const {structuredContent:{idea}}=await call(first,'dropped_save_idea',{text:'Only the first owner saved this text.'});
  assert.deepEqual((await call(second,'dropped_list_ideas')).structuredContent.ideas,[]);
  await assert.rejects(second.readResource({uri:'dropped://ideas/'+idea.id}));
  const firstGrant=(await call(first,'dropped_unlock_controls',{code:'first-test-owner-code'}))._meta.droppedOwnerGrant;
  const otherIdea=(await call(second,'dropped_save_idea',{text:'Second owner.'})).structuredContent.idea;
  const args={ideaId:otherIdea.id,action:'reject',ownerGrant:firstGrant};
  assert.equal((await call(second,'dropped_triage',args)).isError,true);
  args.ownerGrant=(await call(second,'dropped_unlock_controls',{code:'second-test-owner-code'}))._meta.droppedOwnerGrant;
  assert.equal((await call(second,'dropped_triage',args)).structuredContent.idea.state,'rejected');
});

test('an open stdio session sees newly configured providers and benchmarks while keeping its owner and controls',async t=>{
  const {dir,env}=await workspace(t);
  const key=randomBytes(32).toString('base64');
  const code=randomBytes(24).toString('base64url');
  const stable='DROPPED_TOKEN_KEY='+key+'\nDROPPED_CONTROL_CODE='+code+'\n';
  await writeFile(env.DROPPED_ENV_FILE,stable);
  const client=await startLocal(t,env);
  const grant=(await authorizeLocal(client,env))._meta.droppedOwnerGrant;
  const connect=()=>call(client,'connect_provider',{provider:'github',ownerGrant:grant});
  assert.equal((await connect()).isError,true);
  const idea=(await call(client,'dropped_save_idea',{text:'Settings test.'})).structuredContent.idea;
  const brief={ideaId:idea.id,change:'Try one small change.',test:'Run the fixed case.',metric:'accuracy',win:'Match expected output.'};
  assert.equal((await call(client,'dropped_save_brief',brief)).structuredContent.benchmarkPlan,null);

  const plan={id:'updated-plan',version:'1',adapter:'adapter.mjs',cases:[{id:'one',input:1,expected:1}],
    primaryMetric:'accuracy',metrics:[{id:'accuracy',kind:'exact_match',label:'Accuracy',unit:'fraction',direction:'higher'}],
    criterion:'Accuracy reaches target',target:1};
  await writeFile(join(dir,'adapter.mjs'),'// Settings-only fixture.');
  await writeFile(join(dir,'worker.json'),JSON.stringify({projects:{poc:{testImage:'sha256:'+'a'.repeat(64),benchmark:plan}}}));
  const changed=stable+'GITHUB_CLIENT_ID=fixture-client\nGITHUB_CLIENT_SECRET=fixture-secret\nDROPPED_WORKER_CONFIG=worker.json\n';
  await writeFile(env.DROPPED_ENV_FILE,changed);
  assert.equal(new URL((await connect()).structuredContent.authorizationUrl).searchParams.get('client_id'),'fixture-client');
  assert.equal((await call(client,'dropped_save_brief',brief)).structuredContent.benchmarkPlan.id,'updated-plan');
  await writeFile(env.DROPPED_ENV_FILE,changed+'DROPPED_OWNER_ID=another-owner\n');
  assert.equal((await call(client,'dropped_list_ideas')).isError,true);
  await writeFile(env.DROPPED_ENV_FILE,changed.replace(code,'new-owner-control-code'));
  assert.ok((await authorizeLocal(client,env))._meta.droppedOwnerGrant);
});
