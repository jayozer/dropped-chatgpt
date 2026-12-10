import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {
  connectProvider,providerHttp,providerStatus,disconnectProvider,providerTools,
  listXFolders,selectXFolders,syncX,getXPost,
  listGitHubRepos,selectGitHubRepos,getRepoEvidence,listRepoFiles,readArchive,
  publishCandidate,openDraftPR,inspectPR,mergeReviewedPR,
} from '../src/providers.mjs';

const BASE = 'a'.repeat(40), TREE = 'b'.repeat(40), NEW = 'c'.repeat(40), HEAD = 'd'.repeat(40);
const json = (data,status=200) => Response.json(data,{status});
const key = randomBytes(32).toString('base64');

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const calls=[];
  const ctx = {
    owner:'alice',db,
    env:{
      DROPPED_TOKEN_KEY:key,DROPPED_PUBLIC_URL:'https://dropped.test',
      X_CLIENT_ID:'x-app',GITHUB_CLIENT_ID:'gh-app',GITHUB_CLIENT_SECRET:'gh-secret',GITHUB_APP_SLUG:'my-dropped',
    },
    fetch:async(input,opts)=>{
      const url = new URL(input);
      calls.push({url,opts});
      if(url.pathname === '/2/oauth2/token' || url.pathname === '/login/oauth/access_token'){
        return json({access_token:'example-private-user-token',refresh_token:'example-private-refresh-token',expires_in:3600});
      }
      if(url.pathname === '/2/users/me')return json({data:{id:'42',username:'tester'}});
      if(url.pathname === '/user')return json({id:17,login:'tester'});
      if(ctx.handle)return ctx.handle(url,opts);
      throw new Error('Unexpected test URL '+url.pathname);
    },
  };
  return {ctx,calls};
}

async function callback(ctx,provider,state,owner=null) {
  const url=new URL('https://dropped.test/providers/'+provider+'/callback');
  url.search=new URLSearchParams({state,code:'mock-code'});
  const res={setHeader(){},writeHead(n){this.statusCode=n;},end(value){this.message=value;}};
  const handled=await providerHttp({method:'GET'},res,{...ctx,owner},url);
  assert.equal(handled,true);
  return res;
}

async function connect(ctx,provider) {
  const link=connectProvider(ctx,{provider,offline:true});
  const url=new URL(link.authorizationUrl);
  const state=url.searchParams.get('state');
  const res=await callback(ctx,provider,state);
  assert.equal(res.statusCode,200,res.message);
  return {link,url,state};
}

test('OAuth binds provider and owner, checks PKCE, encrypts tokens and consumes each state once',async t=>{
  const {ctx,calls}=fixture(t);
  const {url,state}=await connect(ctx,'x');
  assert.equal(url.searchParams.get('scope'),'bookmark.read tweet.read users.read offline.access');
  const body=calls.find(({url})=>url.pathname==='/2/oauth2/token').opts.body;
  const challenge=createHash('sha256').update(body.get('code_verifier')).digest('base64url');
  assert.equal(challenge,url.searchParams.get('code_challenge'));
  const sealed=ctx.db.prepare('SELECT sealed FROM provider_accounts').get().sealed;
  assert.doesNotMatch(sealed,/example-private/);
  assert.deepEqual(providerStatus(ctx).x,{connected:true,account:'tester',selected:0});
  assert.equal(providerStatus({...ctx,owner:'other'}).x.connected,false);
  assert.equal((await callback(ctx,'x',state)).statusCode,400);
  const other=connectProvider(ctx,{provider:'github'});
  assert.equal(other.installationUrl,'https://github.com/apps/my-dropped/installations/new');
  const pending=new URL(other.authorizationUrl).searchParams.get('state');
  assert.equal((await callback(ctx,'github',pending,'other')).statusCode,400);
  assert.equal(providerStatus(ctx).github.connected,false);
  assert.equal(disconnectProvider(ctx,{provider:'x'}).connected,false);
  assert.throws(()=>connectProvider({...ctx,owner:null},{provider:'x'}),/Connect your dropped\./);
});

test('X sync imports verified long-form content from selected folders, de-duplicates and notices edits',async t=>{
  const {ctx}=fixture(t);
  await connect(ctx,'x');
  let version='Original long-form post';
  ctx.handle=(url,opts)=>{
    assert.equal(opts.headers.authorization,'Bearer example-private-user-token');
    if(url.pathname==='/2/users/42/bookmarks/folders')return json({data:[{id:'1',name:'Try'},{id:'2',name:'Private control'}]});
    if(url.pathname==='/2/users/42/bookmarks/folders/1'){
      return url.searchParams.has('pagination_token')?json({data:[{id:'70'},{id:'71'}]}):json({data:[{id:'70'}],meta:{next_token:'2'}});
    }
    if(url.pathname==='/2/tweets')return json({data:url.searchParams.get('ids').split(',').filter(id=>id==='70').map(id=>({id,text:'Short',note_tweet:{text:version}}))});
    if(url.pathname==='/2/tweets/70')return json({data:{id:'70',text:version}});
    throw Error('Unexpected request '+url.pathname);
  };
  const saves=[];
  ctx.saveIdea=(_ctx,input)=>saves.push(input);
  assert.equal((await listXFolders(ctx)).folders.length,2);
  await assert.rejects(selectXFolders(ctx,{ids:['does-not-exist']}),/unavailable/);
  await selectXFolders(ctx,{ids:['1']});
  const first=await syncX(ctx);
  assert.deepEqual(first,{added:1,updated:0,skipped:0,unavailable:1,folders:1});
  assert.equal(saves[0].text,'Original long-form post');
  assert.equal(saves[0].source,'x_api');
  assert.equal((await syncX(ctx)).skipped,1);
  version='The author edited this post';
  assert.equal((await syncX(ctx)).updated,1);
  assert.equal(saves[1].text,version);
  assert.equal((await getXPost(ctx,{url:saves[0].url})).text,version);
});

function repoRoutes(repoCount=1) {
  const repos=Array.from({length:repoCount},(_,i)=>({id:i+21,full_name:'tester/repo'+i,default_branch:'main',private:true}));
  return (url)=>{
    if(url.pathname==='/user/installations')return json({installations:[{id:2}]});
    if(url.pathname==='/user/installations/2/repositories')return json({repositories:repos});
    if(url.pathname==='/repositories/21')return json(repos[0]);
    if(url.pathname==='/repos/tester/repo0/commits/main' || url.pathname==='/repos/tester/repo0/commits/'+BASE) return json({sha:BASE,commit:{tree:{sha:TREE}}});
  };
}

test('repository picker enforces user scope and the 50 repo limit; file evidence uses exact SHA',async t=>{
  const {ctx,calls}=fixture(t);
  await connect(ctx,'github');
  const routes=repoRoutes(51);
  ctx.handle=(url)=>{
    const result=routes(url);
    if(result)return result;
    assert.equal(url.searchParams.get('ref'),BASE);
    if(url.pathname==='/repos/tester/repo0/contents/src')return json([{path:'src/entry.js',type:'file'}]);
    if(url.pathname==='/repos/tester/repo0/contents/src/entry.js')return json({type:'file',encoding:'base64',size:3,content:Buffer.from('one').toString('base64'),path:'src/entry.js'});
    throw Error('Unexpected request '+url.pathname);
  };
  assert.equal((await listGitHubRepos(ctx)).repositories.length,51);
  await assert.rejects(selectGitHubRepos(ctx,{all:true}),/up to 50/);
  await selectGitHubRepos(ctx,{ids:['21']});
  await assert.rejects(getRepoEvidence(ctx,{repository:'tester/repo1'}),/outside/);
  await assert.rejects(getRepoEvidence({...ctx,owner:'stranger'},{repository:'tester/repo0'}),/outside/);
  const files=await listRepoFiles(ctx,{repository:'tester/repo0',prefix:'src'});
  assert.deepEqual(files.paths,[{path:'src/entry.js',type:'file'}]);
  await assert.rejects(getRepoEvidence(ctx,{repository:'wrong/repo0'}),/outside/);
  const ev=await getRepoEvidence(ctx,{repository:'Repo_0',path:'src/entry.js'});
  assert.equal(ev.text,'one');assert.equal(ev.sha,BASE);assert.match(ev.url,new RegExp(BASE));
  assert.ok(calls.some(({url})=>url.pathname==='/repositories/21'));
});

test('pinned archive follows the single codeload redirect without forwarding a GitHub token',async t=>{
  const {ctx}=fixture(t);await connect(ctx,'github');
  const routes=repoRoutes();
  ctx.handle=(url,opts)=>{
    const result=routes(url);if(result)return result;
    if(url.pathname==='/repos/tester/repo0/tarball/'+BASE)return new Response(null,{status:302,headers:{location:'https://codeload.github.com/manual-fixture'}});
    if(url.hostname==='codeload.github.com'){assert.equal(opts.headers,undefined);return new Response(Buffer.from('archive'));}
    throw Error('Unexpected request '+url.pathname);
  };
  await selectGitHubRepos(ctx,{all:true});
  const data=await readArchive(ctx,{repository:'tester/repo0',ref:BASE});
  assert.equal(data.toString(),'archive');
  await assert.rejects(readArchive(ctx,{repository:'tester/repo0',ref:'main'}),/exact commit/);
});

test('candidate retries reuse verified branch and PR and merge only the reviewed head',async t=>{
  const {ctx}=fixture(t);await connect(ctx,'github');
  const routes=repoRoutes();
  const repository='tester/repo0', head='dropped/try',base='main';
  let branch=false,opens=0,merges=0,commitTree=NEW,pr=null,ready=false;
  ctx.handle=(url,opts)=>{
    const fromSetup=routes(url);if(fromSetup)return fromSetup;
    const route=decodeURIComponent(url.pathname).replace('/repos/'+repository,'');
    const method=opts.method||'GET';
    if(route==='/git/trees')return json({sha:NEW});
    if(route==='/git/ref/heads/'+head)return branch?json({object:{sha:HEAD}}):json({},404);
    if(route==='/git/commits' && method==='POST')return json({sha:HEAD},201);
    if(route==='/git/commits/'+HEAD)return json({sha:HEAD,tree:{sha:commitTree},parents:[{sha:BASE}]});
    if(route==='/git/refs') {assert.equal(branch,false);branch=true;return json({ref:'refs/heads/'+head},201);}
    if(route==='/pulls' && method==='GET')return json(pr?[pr]:[]);
    if(route==='/pulls' && method==='POST'){
      opens++;
      assert.equal(JSON.parse(opts.body).draft,true);
      pr={number:1,node_id:'PR_1',state:'open',draft:true,merged:false,html_url:'https://github.com/tester/repo0/pull/1',head:{ref:head,sha:HEAD,repo:{id:21}},base:{ref:base,sha:BASE}};
      return json(pr,201);
    }
    if(route==='/pulls/1')return json(pr);
    if(route==='/graphql'){ready=true;pr.draft=false;return json({data:{markPullRequestReadyForReview:{pullRequest:{isDraft:false}}}});}
    if(route==='/pulls/1/merge'){
      assert.equal(ready,true);assert.equal(JSON.parse(opts.body).sha,HEAD);merges++;pr.merged=true;pr.merge_commit_sha=NEW;
      return json({merged:true,sha:NEW});
    }
    throw Error('Unexpected request '+method+' '+url.pathname);
  };
  await selectGitHubRepos(ctx,{all:true});
  const publish={repository,baseSha:BASE,head,changes:[{path:'src/test.js',content:'test'}]};
  assert.equal((await publishCandidate(ctx,publish)).sha,HEAD);
  assert.equal((await publishCandidate(ctx,publish)).sha,HEAD);
  commitTree=TREE;await assert.rejects(publishCandidate(ctx,publish),/branch has changed/);
  const input={repository,head,base,title:'Try an idea'};
  assert.equal((await openDraftPR(ctx,input)).number,1);
  assert.equal((await openDraftPR(ctx,input)).number,1);assert.equal(opens,1);
  assert.equal((await inspectPR(ctx,{repository,number:1})).headSha,HEAD);
  await assert.rejects(mergeReviewedPR(ctx,{repository,number:1,headSha:BASE}),/head changed/);
  assert.equal(ready,false);assert.equal(merges,0);
  const ok=await mergeReviewedPR(ctx,{repository,number:1,headSha:HEAD});
  assert.equal(ok.merged,true);
  await mergeReviewedPR(ctx,{repository,number:1,headSha:HEAD});assert.equal(merges,1);
  const exposed=new Map();
  providerTools((name,_d,_s,_f,o)=>exposed.set(name,o));
  assert.equal(exposed.has('mergeReviewedPR'),false);
  assert.equal(exposed.get('select_github_repos').ownerOnly,true);
});

test('refresh validates provider identity and expires mismatched account before repository access',async t=>{
  const {ctx}=fixture(t);
  const issue=ctx.fetch;
  let issued=0;
  ctx.fetch=(url,options)=>{
    const path=new URL(url).pathname;
    if(path==='/login/oauth/access_token'){
      issued++;
      return json({access_token:'lease'+issued,refresh_token:'fake-refresh',expires_in:issued===1?10:3000});
    }
    if(path==='/user')return json({id:issued===1?83:84,login:issued===1?'original':'other'});
    if(path==='/user/installations')throw Error('A changed GitHub account must never reach repository lookup.');
    return issue(url,options);
  };
  await connect(ctx,'github');
  await assert.rejects(listGitHubRepos(ctx),/identity changed during refresh/);
  assert.equal(issued,2);
  assert.equal(providerStatus(ctx).github.connected,false);
});

test('concurrent disconnect cancels an in-flight OAuth callback',async t=>{
  const {ctx}=fixture(t);
  const originalFetch=ctx.fetch;
  const link=connectProvider(ctx,{provider:'x'});
  const state=new URL(link.authorizationUrl).searchParams.get('state');
  let entered,leave;
  const exchanged=new Promise(r=>{entered=r;});
  const gate=new Promise(r=>{leave=r;});
  ctx.fetch=async(url,opts)=>{
    if(new URL(url).pathname==='/2/users/me'){entered();await gate;}
    return originalFetch(url,opts);
  };
  const result=callback(ctx,'x',state);
  await exchanged;
  disconnectProvider(ctx,{provider:'x'});leave();
  assert.equal((await result).statusCode,400);
  assert.equal(providerStatus(ctx).x.connected,false);
});

test('removing a repository during a publish stops subsequent ref and PR writes',async t=>{
  const {ctx}=fixture(t);await connect(ctx,'github');
  const routes=repoRoutes();
  const writes=[];
  ctx.handle=async(url,opts)=>{
    const result=routes(url);if(result)return result;
    if(opts.method==='POST')writes.push(url.pathname);
    if(url.pathname.endsWith('/git/trees')){
      await selectGitHubRepos(ctx,{ids:[]});
      return json({sha:NEW});
    }
    throw Error('Unexpected request '+url.pathname);
  };
  await selectGitHubRepos(ctx,{all:true});
  await assert.rejects(publishCandidate(ctx,{repository:'tester/repo0',baseSha:BASE,head:'dropped/abc',changes:[{path:'readme.txt',content:'replacement'}]}),/selection changed/);
  assert.deepEqual(writes,['/repos/tester/repo0/git/trees']);
});

test('archive fetch refuses unexpected hosts, oversized responses and nested redirects',async t=>{
  const {ctx}=fixture(t);await connect(ctx,'github');
  const routes=repoRoutes();
  let destination='https://example.org/file';
  let nested=false;
  ctx.handle=(url)=>{
    const result=routes(url);if(result)return result;
    if(url.pathname.endsWith(BASE))return new Response(null,{status:302,headers:{location:destination}});
    if(url.origin==='https://codeload.github.com'){
      if(nested)return new Response(null,{status:302,headers:{location:'https://example.org/file'}});
      return new Response('a',{headers:{'content-length':String(100*1024*1024)}});
    }
    throw Error('Credentials or archive request reached an untrusted host.');
  };
  await selectGitHubRepos(ctx,{ids:['21']});
  const input={repository:'tester/repo0',ref:BASE};
  await assert.rejects(readArchive(ctx,input),/Unexpected GitHub archive host/);
  destination='https://codeload.github.com/file';
  await assert.rejects(readArchive(ctx,input),/size limit/);
  nested=true;
  await assert.rejects(readArchive(ctx,input),/returned HTTP 302/);
});

test('two connections sharing a file rotate the refresh token once',async t=>{
  const {ctx}=fixture(t);
  const dir=mkdtempSync(join(tmpdir(),'dropped-refresh-test-'));
  const file=join(dir,'access.sqlite');
  const primary=new DatabaseSync(file),secondary=new DatabaseSync(file);
  t.after(()=>{primary.close();secondary.close();rmSync(dir,{recursive:true,force:true});});
  const initialFetch=ctx.fetch;
  let exchanges=0;
  const sharedFetch=async(url,opts)=>{
    if(new URL(url).pathname==='/login/oauth/access_token'){
      exchanges++;
      if(exchanges>1) await new Promise(r=>setTimeout(r,15));
      return json({access_token:'renewable'+exchanges,expires_in:exchanges===1?1:3600,refresh_token:'r'+exchanges});
    }
    if(new URL(url).pathname==='/user/installations')return json({installations:[]});
    return initialFetch(url,opts);
  };
  const a={...ctx,db:primary,fetch:sharedFetch},b={...ctx,db:secondary,fetch:sharedFetch};
  await connect(a,'github');
  const [one,two]=await Promise.all([listGitHubRepos(a),listGitHubRepos(b)]);
  assert.deepEqual(one,{repositories:[]});assert.deepEqual(two,one);
  assert.equal(exchanges,2);
});

test('two selected bookmark folders paginate, share one post, and stay private to each owner', async t => {
  const { ctx, calls } = fixture(t);
  const { openDatabase, listIdeas } = await import('../src/store.mjs');
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  ctx.db = db;
  const other = { ...ctx, owner: 'bob' };
  await connect(ctx, 'x');
  await connect(other, 'x');
  const folderRoute = '/2/users/42/bookmarks/folders';
  ctx.handle = (url) => {
    const next = url.searchParams.get('pagination_token');
    if (url.pathname === folderRoute) return json(next
      ? { data: [{ id: '3', name: 'Private' }] }
      : { data: [{ id: '1', name: 'Research' }, { id: '2', name: 'Builds' }], meta: { next_token: 'folders-page2' } });
    if (url.pathname === folderRoute + '/1') return json(next
      ? { data: [{ id: '102' }] }
      : { data: [{ id: '101' }], meta: { next_token: 'research-page2' } });
    if (url.pathname === folderRoute + '/2') return json({ data: [{ id: '102' }, { id: '103' }] });
    if (url.pathname === '/2/tweets') return json({
      data: url.searchParams.get('ids').split(',').map(id => ({ id, text: 'Evidence ' + id })),
    });
    throw new Error('Unexpected or excluded folder request: ' + url.pathname);
  };
  await selectXFolders(ctx, { ids: ['1', '2'] });
  assert.equal(providerStatus(other).x.selected, 0);
  assert.equal((await syncX(other)).folders, 0);
  assert.equal((await syncX(ctx)).added, 3);
  const lookedUp = calls.filter(c => c.url.pathname === '/2/tweets').flatMap(c => c.url.searchParams.get('ids').split(','));
  assert.deepEqual(lookedUp.sort(), ['101', '102', '103']);
  assert.deepEqual(await syncX(ctx), { folders: 2, added: 0, updated: 0, skipped: 3, unavailable: 0 });
  assert.equal(listIdeas(ctx).length, 3);
  assert.equal(listIdeas(other).length, 0);
  await selectXFolders(other, { ids: ['2'] });
  assert.equal((await syncX(other)).added, 2);
  assert.equal(listIdeas(other).length, 2);
  assert.equal(providerStatus(ctx).x.selected, 2);
  assert(!calls.some(c => c.url.pathname === folderRoute + '/3'));
});
