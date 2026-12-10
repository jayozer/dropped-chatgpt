// Run from the trusted local checkout. GitHub's consent pages perform registration
// and installation. Only the designated repository can be selected by this helper.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { loadLocalEnv, localSettingsPath, sessionSettings } from '../src/config.mjs';
import { openDatabase } from '../src/store.mjs';
import { connectProvider, listGitHubRepos, providerHttp, providerStatus, selectGitHubRepos } from '../src/providers.mjs';

const rand = () => randomBytes(32).toString('base64url');
const esc = (s) => String(s).replace(/[<>&"']/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'})[c]);
const root = '/setup/github';
const noCache = {'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'};
const csrfCookie = 'dropped_github_setup';
const workspaceStyle = readFileSync(new URL('../ui/workspace.css', import.meta.url), 'utf8');

function html(res,title,body,extra={},status=200) {
  res.writeHead(status, {...noCache,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'",...extra});
  res.end(`<!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${esc(title)} · dropped.</title>
      <style>
        ${workspaceStyle}
        #shell { max-width: 46rem; }
        main > * + * { margin-top: 1rem; }
        small { display: block; color: var(--dim); }
      </style>
    </head>
    <body><div id="shell">
      <header class="top"><div class="brand">dropped<span class="brand-stop">.</span></div></header>
      <main><h1>${esc(title)}</h1>${body}</main>
    </div></body></html>`);
}
function redirect(res,location) {res.writeHead(303,{...noCache,Location:location});res.end();}
function reject(res,code,message) {
  html(res,'Resume GitHub setup','<p>'+esc(message)+'</p><p><a href="'+root+'/installed">Continue with the registered app</a></p>',{},code);
}
function button(action,label,sess) {
  return '<form method="POST" action="'+esc(action)+'"><input type="hidden" name="csrf" value="'+esc(sess.formToken)+'"><button class="primary">'+esc(label)+'</button></form>';
}
async function validPost(req,sess,origin) {
  const source=req.headers.origin;
  if (!sess || (source && source!=='null' && source!==origin) || req.headers['sec-fetch-site']==='cross-site') return false;
  if (req.headers['content-type']?.split(';',1)[0]!=='application/x-www-form-urlencoded') return false;
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>4096) return false;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8')).get('csrf')===sess.formToken;
}

export function makeManifest(origin,name,permission) {
  return {
    name,url:origin+root,description:'Connect selected projects to the private dropped. plugin for ChatGPT.',
    redirect_url:origin+root+'/registered',callback_urls:[origin+'/providers/github/callback'],
    setup_url:origin+root+'/installed',request_oauth_on_install:false,setup_on_update:false,
    public:false,default_events:[],default_permissions:permission==='read' ? {metadata:'read',contents:'read'} :
      {metadata:'read',contents:'write',pull_requests:'write'},
  };
}

function persist(file,values) {
  let data=readFileSync(file,'utf8');
  for(const [key,value] of Object.entries(values)){
    if(!/^[A-Za-z0-9_./:+-]+$/.test(value))throw Error('Invalid integration configuration value.');
    data=data.split('\n').filter(line=>!(new RegExp('^\\s*(?:export\\s+)?'+key+'\\s*=')).test(line)).join('\n');
    data=data.trimEnd()+'\n'+key+'='+value+'\n';
  }
  const temp=file+'.'+rand()+'.tmp';
  writeFileSync(temp,data,{mode:0o600,flag:'wx'});
  renameSync(temp,file);
}

export function localGithubSetup({repo,port,env=process.env,fetcher=fetch}) {
  if(!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo || ''))throw Error('Specify the GitHub repository as owner/name.');
  if(!Number.isInteger(port) || port<1 || port>65535)throw Error('Specify a valid local port.');
  const settings=loadLocalEnv(env);
  if(!settings.DROPPED_TOKEN_KEY)throw Error('Run npm run setup:local first.');
  const origin='http://127.0.0.1:'+port;
  const file=localSettingsPath(env);
  const db=openDatabase(settings.DROPPED_DB_PATH);
  const owner=settings.DROPPED_OWNER_ID || 'owner';
  const expectedLogin=repo.split('/')[0];
  const sessions=new Map();
  const context=()=>({db,env:{...sessionSettings(settings,()=>loadLocalEnv(env)),PORT:String(port),DROPPED_PUBLIC_URL:origin},owner,fetch:fetcher});
  const current=()=>providerStatus(context()).github;

  function session(req,res,create) {
    const cookies=String(req.headers.cookie || '').split(/;\s*/);
    const id=cookies.find(c=>c.startsWith(csrfCookie+'='))?.slice(csrfCookie.length+1);
    const before=sessions.get(id);
    if(before && before.expires>Date.now())return before;
    if(!create) return null;
    for(const [key,v] of sessions) if(v.expires<=Date.now())sessions.delete(key);
    if(sessions.size>=100)throw Error('Too many setup sessions. Close the additional tabs and restart the local helper.');
    const sid=rand(),value={expires:Date.now()+60*60_000,states:new Map(),formToken:rand()};
    sessions.set(sid,value);
    res.setHeader('Set-Cookie',csrfCookie+'='+sid+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600');
    return value;
  }
  function registerForm(sess,tier,label) {
    const state=rand();
    sess.states.set(state,tier);
    const name='Dropped '+expectedLogin+' '+randomBytes(2).toString('hex');
    const manifest=makeManifest(origin,name,tier);
    return '<form method="POST" action="https://github.com/settings/apps/new?state='+state+'"><input type="hidden" name="manifest" value="'+esc(JSON.stringify(manifest))+'"><button class="primary">'+esc(label)+'</button></form>';
  }
  function show(req,res) {
    const sess=session(req,res,true);
    const conf=context().env,connected=current();
    const install=conf.GITHUB_APP_SLUG ? 'https://github.com/apps/'+encodeURIComponent(conf.GITHUB_APP_SLUG)+'/installations/new' : '';
    if(connected.connected) {
      html(res,'Choose a project','<p>GitHub account <strong>'+esc(connected.account)+'</strong> is connected.</p><p>Selecting this project makes its source available to dropped. An experiment still requires an approved brief or a separately enabled automatic-build policy. Merging always requires your decision.</p>'+(sess.verified ? button(root+'/select','Use '+repo,sess) : '<p>Open the repository picker in your workspace, or confirm your GitHub account here.</p>'+button(root+'/authorize','Authorize GitHub and use '+repo,sess)));
    } else if(conf.GITHUB_CLIENT_ID && conf.GITHUB_CLIENT_SECRET) {
      html(res,'Authorize '+repo,'<p>Your private GitHub App is registered. Authorize your GitHub account to select <strong>'+esc(repo)+'</strong> in dropped.</p>'+button(root+'/authorize','Authorize GitHub and use '+repo,sess)+'<p>This chooses the project for analysis. A build still requires an approved brief or an enabled automatic-build policy. Merging requires your decision.</p>'+(install?'<details><summary>Manage installation access</summary><p>If GitHub does not list the project after authorization, <a href="'+esc(install)+'">review the app installation</a> and choose this repository.</p></details>':''));
    } else {
      sess.states.clear();
      html(res,'Connect '+repo+' to your workspace','<p>Register a private GitHub App owned by your account. On the next GitHub screen, review its name and permissions. During installation, choose <strong>Only select repositories</strong> and <strong>'+esc(repo)+'</strong>.</p><p>The full test needs repository contents and pull-request write access to create a candidate branch and draft PR after you approve a brief. Merging is a separate decision.</p>'+registerForm(sess,'write','Review draft-PR permissions on GitHub')+'<p>For fit analysis only, grant read access to repository contents.</p>'+registerForm(sess,'read','Review read-only permissions on GitHub')+'<small>GitHub returns the app credentials directly to this local listener. You do not need to paste credentials into chat.</small>');
    }
  }
  async function chooseRepository(res,sess) {
    if(!sess.verified || current().account?.toLowerCase()!==expectedLogin.toLowerCase())return reject(res,400,'Authorize the expected GitHub account first.');
    const {repositories}=await listGitHubRepos(context());
    const target=repositories.find(r=>r.fullName.toLowerCase()===repo.toLowerCase());
    if(!target)return html(res,'Repository access is pending','<p>Install the GitHub App on <strong>'+esc(repo)+'</strong>, then return here.</p><a href="'+root+'">Return to setup</a>');
    await selectGitHubRepos(context(),{ids:[target.id]});
    return html(res,'Project connected','<p><strong>'+esc(repo)+'</strong> is selected for dropped. Return to ChatGPT to check which saved ideas fit this project.</p>');
  }
  const server=createServer(async(req,res)=>{
    try {
      if(req.headers.host!==new URL(origin).host)return reject(res,403,'Use the loopback address printed by the setup command.');
      const u=new URL(req.url,origin);
      if(req.method==='GET' && u.pathname==='/health'){
        res.writeHead(200,{...noCache,'Content-Type':'application/json'});return res.end(JSON.stringify({service:'dropped-github-setup',status:'ok'}));
      }
      if(req.method==='GET' && (u.pathname===root || u.pathname===root+'/installed'))return show(req,res);
      if(req.method==='GET' && u.pathname===root+'/registered'){
        const sess=session(req,res,false),state=u.searchParams.get('state'),code=u.searchParams.get('code');
        if(!sess || !sess.states.has(state) || !/^[A-Za-z0-9_-]{8,256}$/.test(code||''))return reject(res,400,'This setup link expired. Start again in dropped.');
        sess.states.delete(state);
        const configured=context().env;
        if(configured.GITHUB_CLIENT_ID || configured.GITHUB_CLIENT_SECRET)return reject(res,409,'GitHub app credentials are already configured. Restart from the setup page.');
        const response=await fetcher('https://api.github.com/app-manifests/'+encodeURIComponent(code)+'/conversions',{method:'POST',redirect:'error',headers:{accept:'application/vnd.github+json','user-agent':'Dropped-local-setup'},signal:AbortSignal.timeout(20_000)});
        if(!response.ok)return reject(res,400,'GitHub did not complete registration. Review the app in GitHub settings.');
        const app=await response.json();
        if(app.owner?.login?.toLowerCase()!==expectedLogin.toLowerCase() || !app.client_id || !app.client_secret || !/^[a-z0-9-]+$/.test(app.slug || ''))return reject(res,400,'The returned app has a different owner or incomplete credentials.');
        persist(file,{GITHUB_CLIENT_ID:app.client_id,GITHUB_CLIENT_SECRET:app.client_secret,GITHUB_APP_SLUG:app.slug,PORT:String(port),DROPPED_PUBLIC_URL:origin});
        return redirect(res,root);
      }
      if(req.method==='GET' && u.pathname==='/providers/x/callback')return providerHttp(req,res,{...context(),owner:null},u);
      const sess=session(req,res,false);
      if(req.method==='POST' && [root+'/authorize',root+'/select'].includes(u.pathname)){
        if(!await validPost(req,sess,origin))return reject(res,403,'This form is stale or the setup session is missing. Open a fresh form below in this browser.');
        if(u.pathname.endsWith('/authorize')){
          const link=connectProvider(context(),{provider:'github',offline:true});
          sess.oauthState=new URL(link.authorizationUrl).searchParams.get('state');
          return redirect(res,link.authorizationUrl);
        }
        return await chooseRepository(res,sess);
      }
      if(req.method==='GET' && u.pathname==='/providers/github/callback'){
        const match=sess && typeof sess.oauthState==='string' && sess.oauthState===u.searchParams.get('state');
        if(match)delete sess.oauthState;
        const ctx=context();
        if(!match) {
          const state=u.searchParams.get('state');
          if(state && [...sessions.values()].some(s=>s.oauthState===state))return reject(res,400,'Finish the connection in the browser where you started setup.');
          return providerHttp(req,res,{...ctx,owner:null},u);
        }
        const verifiedFetch=async(input,opts)=>{
          const response=await fetcher(input,opts);
          const requested=new URL(input);
          if(requested.origin==='https://api.github.com' && requested.pathname==='/user' && response.ok){
            const user=await response.clone().json();
            if(user.login?.toLowerCase()!==expectedLogin.toLowerCase())return Response.json({}, {status:403});
          }
          return response;
        };
        const reply={setHeader(){},writeHead(status){this.status=status;},end(message){this.message=message;}};
        await providerHttp(req,reply,{...ctx,owner:null,fetch:verifiedFetch},u);
        if(reply.status!==200)return reject(res,reply.status || 400,'Authorization failed or the selected account differs. Return to the local setup page to reconnect.');
        sess.verified=true;
        return await chooseRepository(res,sess);
      }
      return reject(res,404,'Page unavailable.');
    } catch {
      if(!res.headersSent)reject(res,400,'Setup did not finish. Return to the local setup page to retry.');
      else res.end();
    }
  });
  server.on('close',()=>db.close());
  return {server,origin};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try {
    const repo=process.argv[2],port=Number(process.argv[3]||8788);
    const {server,origin}=localGithubSetup({repo,port});
    server.once('error',e=>{console.error('Could not start the local GitHub listener ('+e.code+').');process.exitCode=1;});
    server.listen(port,'127.0.0.1',()=>console.log('Open '+origin+root+' to review GitHub setup for '+repo+'.'));
    for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>server.close());
  } catch(e) {console.error(e.message);process.exitCode=1;}
}
