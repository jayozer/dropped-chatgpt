import { createServer as createHttpServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv';
import pkg from '../package.json' with { type: 'json' };
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema, ListResourcesRequestSchema, ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { openDatabase } from './store.mjs';
import { loadLocalEnv, sessionSettings } from './config.mjs';
import { approvePanelRequest,authenticate,assertControls,controlsCode } from './auth.mjs';
import { tasteTools } from './taste-review.mjs';
import { coreTools } from './tools.mjs';
import { toolAnnotations } from './tool-annotations.mjs';
import { providerHttp, providerTools } from './providers.mjs';
import { workerTools, initRuns } from './worker.mjs';
import { viewTools, resources, workspaceResource, viewCapabilities,readIdeaResource,ideaResourceTemplate } from './views.mjs';

const ajv=new Ajv({allErrors:false,strict:false,ownProperties:true});
ajv.addFormat('uri',value=>{try{new URL(value);return true;}catch{return false;}});
const registry=new Map();
function register(name,description,schema,handler,options={}) {
  if (registry.has(name)) throw new Error('Duplicate tool: '+name);
  const inputSchema=options.ownerOnly?{...schema,properties:{...schema.properties,ownerGrant:{type:'string',maxLength:256}},required:[...(schema.required||[]),'ownerGrant']}:schema;
  const meta=options.ownerOnly?{...options.meta,ui:{...options.meta?.ui,visibility:['app']}}:options.meta;
  const annotations={...options.annotations,...toolAnnotations(name)};
  const tool={name,description,inputSchema,annotations,...(options.title?{title:options.title}:{}),
    ...(meta?{_meta:meta}:{}),...(options.icons?{icons:options.icons}:{})};
  registry.set(name,{tool,options,handler,validate:ajv.compile(inputSchema)});
}
coreTools(register);providerTools(register);workerTools(register);viewTools(register);tasteTools(register);

export function createProtocol(ctx, readSettings) {
  const context = () => readSettings ? {...ctx,env:sessionSettings(ctx.env,readSettings)} : ctx;
  const server=new Server({name:'dropped-chatgpt',version:pkg.version},{
    capabilities:{tools:{},resources:{},extensions:viewCapabilities,experimental:viewCapabilities}});
  const available = ({options}) => !(options.localOnly && !ctx.local || options.hostedOnly && ctx.local);
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[...registry.values()].filter(available).map(e=>e.tool)}));
  server.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const action=registry.get(params.name);
    if (!action || !available(action)) throw new McpError(ErrorCode.InvalidParams,'Unknown tool.');
    const args={...(params.arguments||{})};
    try {
      if (!action.validate(args)) throw new Error('Check tool input: '+ajv.errorsText(action.validate.errors));
      const active=context();
      if (action.options.ownerOnly) {assertControls(active,args.ownerGrant);delete args.ownerGrant;}
      const value=await action.handler(active,args);
      if (action.options.raw) return value;
      const result=(value && typeof value==='object' && !Array.isArray(value))?value:{items:value??[]};
      return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
    } catch(error) {
      const message=error.message || 'The action could not be completed.';
      return {isError:true,content:[{type:'text',text:message}]};
    }
  });
  server.setRequestHandler(ListResourcesRequestSchema,async()=>({resources:resources.map(({text,...description})=>description)}));
  server.setRequestHandler(ListResourceTemplatesRequestSchema,async()=>({resourceTemplates:[ideaResourceTemplate]}));
  server.setRequestHandler(ReadResourceRequestSchema,async({params:{uri}})=>{
    const resource=workspaceResource(uri) || await readIdeaResource(context(),uri);
    if (!resource) throw new McpError(ErrorCode.InvalidParams,'Resource unavailable.');
    const {mimeType,text,_meta}=resource;
    return {contents:[{uri,mimeType,text,...(_meta?{_meta}:{})}]};
  });
  return server;
}
function asJson(res,status,value,extra={}) {
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...extra});
  res.end(JSON.stringify(value));
}
function trustedOrigin(req,base) {
  const origin=req.headers.origin;
  if (origin===undefined) return true;
  if (base) return origin===base.origin;
  try {
    const value=new URL(origin);
    const local=['127.0.0.1','localhost','[::1]'].includes(value.hostname);
    return local && value.protocol==='http:' && origin===value.origin &&
      value.host===req.headers.host && Number(value.port || 80)===req.socket.localPort;
  } catch {return false;}
}

export function service(env=process.env, readSettings) {
  const db=openDatabase(env.DROPPED_DB_PATH);
  initRuns(db);
  const base=env.DROPPED_PUBLIC_URL && new URL(env.DROPPED_PUBLIC_URL);
  return {db,server:createHttpServer(async(req,res)=>{
    try {
      const url=new URL(req.url,base || 'http://localhost');
      if (url.pathname==='/health' && req.method==='GET') return asJson(res,200,{service:'dropped-chatgpt',version:pkg.version,status:'ok'});
      if (url.pathname.startsWith('/providers/')) {
        const active=readSettings ? sessionSettings(env,readSettings) : env;
        if (await providerHttp(req,res,{db,env:active,owner:null},url)) return;
      }
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource') && base && env.DROPPED_ISSUER)
        return asJson(res,200,{resource:new URL('/mcp',base).href,authorization_servers:[env.DROPPED_ISSUER],bearer_methods_supported:['header']});
      if (url.pathname!=='/mcp') return asJson(res,404,{error:'Not found'});
      if (!trustedOrigin(req,base)) return asJson(res,403,{error:'Untrusted request origin'});
      const owner=await authenticate(req,env);
      if (!owner) return asJson(res,401,{error:'Connect dropped. to continue.'},{'WWW-Authenticate':base && env.DROPPED_ISSUER?
        'Bearer resource_metadata="'+new URL('/.well-known/oauth-protected-resource/mcp',base).href+'"':'Bearer realm="Dropped"'});
      if (req.method!=='POST') return asJson(res,405,{error:'Use MCP POST requests.'},{Allow:'POST'});
      const chunks=[];let size=0;
      for await(const chunk of req) {
        size+=chunk.length;
        if(size>1_000_000) return asJson(res,413,{error:'Request is too large.'});
        chunks.push(chunk);
      }
      let body;
      try {body=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {return asJson(res,400,{error:'Invalid JSON'});}
      const server=createProtocol({owner,db,env},readSettings);
      const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      res.on('close',()=>{void server.close().catch(()=>{});});
      await server.connect(transport);
      await transport.handleRequest(req,res,body);
    } catch {
      if (!res.headersSent) asJson(res,500,{error:'Could not finish the request.'}); else res.end();
    }
  })};
}
export async function main(argv=process.argv.slice(2)) {
  const env=loadLocalEnv();
  if (argv[0] === '--approve-panel') {
    const requestId = argv[1];
    if (argv.length !== 2 || !/^[0-9A-F]{16}$/.test(requestId || '')) throw new Error('Use the request ID shown in the Dropped panel.');
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run this command yourself in a local terminal.');
    const {createInterface} = await import('node:readline/promises');
    const terminal = createInterface({input: process.stdin, output: process.stdout});
    let answer;
    try {
      answer = await terminal.question('Allow owner controls for Dropped panel ' + requestId + ' for 30 minutes? [y/N] ');
    } finally { terminal.close(); }
    if (!/^y(es)?$/i.test(answer.trim())) { console.log('Panel access was not approved.'); return; }
    const db = openDatabase(env.DROPPED_DB_PATH);
    try { approvePanelRequest({db, local:true, owner:env.DROPPED_OWNER_ID || 'owner'}, requestId); }
    finally { db.close(); }
    console.log('Approved. Return to the Dropped panel and choose Continue.');
    return;
  }
  if (argv.includes('--owner-code')) {
    const code=controlsCode({env,owner:env.DROPPED_OWNER_ID || 'owner',local:true});
    if (!code || code.length<12 || code.length>256) throw new Error('Set a control code between 12 and 256 characters for this owner.');
    process.stdout.write(code+'\n');return;
  }
  if (argv.includes('--stdio')) {
    const db=openDatabase(env.DROPPED_DB_PATH);initRuns(db);
    const server=createProtocol({owner:env.DROPPED_OWNER_ID||'owner',db,env,local:true},loadLocalEnv);
    await server.connect(new StdioServerTransport());return;
  }
  if (!(env.DROPPED_OWNER_TOKEN?.length>=32 && env.DROPPED_CONTROL_CODE?.length>=12) &&
      !(env.DROPPED_JWKS_URL && env.DROPPED_ISSUER && env.DROPPED_AUDIENCE)) {
    throw new Error('Set a 32+ character DROPPED_OWNER_TOKEN and a separate 12+ character DROPPED_CONTROL_CODE, or configure OAuth.');
  }
  const {server,db}=service(env,loadLocalEnv);
  const port=Number(env.PORT || 8787);
  server.listen(port,env.HOST || '127.0.0.1',()=>console.error('Dropped MCP listening on port '+port));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close(()=>{db.close();process.exit(0);}));
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) main().catch(e=>{console.error(e.message);process.exitCode=1;});
