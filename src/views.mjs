import { readFileSync } from 'node:fs';
import { readPublicDemo } from './public-demo.mjs';
import { getIdea, listIdeas, projectName } from './store.mjs';
import { workspaceHome } from './workspace-home.mjs';
import { rowFor } from './run-store.mjs';

const uri = 'ui://dropped/workspace-v7.html';
const workspaceUris = new Set([uri, 'ui://dropped/workspace-v6.html', 'ui://dropped/workspace-v5.html', 'ui://dropped/workspace-v4.html', 'ui://dropped/workspace-v3.html', 'ui://dropped/workspace-v2.html', 'ui://dropped/workspace-v1.html']);
const template = (file) =>
  readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8');
const icon = readFileSync(
  new URL('../plugin/assets/monogram.png', import.meta.url),
).toString('base64');
const html = template('workspace.html')
  .replace('/* APP_STYLE */', () => template('fonts.css') + '\n' + template('workspace.css'))
  .replace('/* APP_REVIEW */', () => template('review.js'))
  .replace('/* APP_BRIDGE */', () => template('bridge.js'))
  .replace('/* APP_TASTE */', () => template('taste.js'))
  .replace('/* APP_LOGIC */', () => template('workspace.js'));

export const resources = [
  {
    uri,
    name: 'dropped. workspace',
    mimeType: 'text/html;profile=mcp-app',
    text: html,
    _meta: {
      ui: {
        prefersBorder: false,
        csp: { connectDomains: [], resourceDomains: ['blob:', 'data:'] },
      },
    },
  },
];
export function workspaceResource(requestedUri) {
  if (workspaceUris.has(requestedUri)) {
    return { ...resources[0], uri: requestedUri };
  }
}

export const viewCapabilities = {
  'openai/mentions': { searchTool: 'dropped_idea_mentions' },
};
export const ideaResourceTemplate = {
  uriTemplate: 'dropped://ideas/{id}',
  name: 'Saved idea',
  mimeType: 'application/json',
};
const toolIcon = {
  src: 'data:image/png;base64,' + icon,
  mimeType: 'image/png',
  sizes: ['128x128'],
};

export async function readIdeaResource(ctx, resourceUri) {
  const match = /^dropped:\/\/ideas\/([^/?#]+)$/.exec(resourceUri);
  if (!match) return undefined;
  const id = decodeURIComponent(match[1]);
  const record = await getIdea(ctx, id);
  return {
    uri: resourceUri,
    mimeType: 'application/json',
    text: JSON.stringify(record),
  };
}

function route(ctx, { view, project, ideaId, runId, caseId, metricId }) {
  let page = view ?? (runId ? 'experiment' : ideaId ? 'idea' : 'workspace');
  if (page === 'benchmark' && runId) page = 'experiment';
  if ((caseId || metricId) && (!runId || page !== 'experiment')) throw new Error('Select an experiment run for this case or metric.');
  if (runId && page === 'experiment') {
    const row = rowFor(ctx, runId);
    if (ideaId && ideaId !== row.idea_id) throw new Error('This run belongs to a different idea.');
    ideaId = row.idea_id;
    if (caseId || metricId) {
      const results = JSON.parse(row.results || 'null');
      if (caseId && !results?.cases?.some(item => item.id === caseId)) throw new Error('This case is unavailable in the selected run.');
      if (metricId && !results?.metrics?.some(item => item.id === metricId)) throw new Error('This metric is unavailable in the selected run.');
    }
  }
  return {view:page, local:ctx.local === true, project:projectName(ctx, project), ideaId, runId,
    ...(view === 'workspace' ? {explicitView:true} : {}),
    ...(caseId ? {caseId} : {}), ...(metricId ? {metricId} : {})};
}

export function viewTools(register) {
  const input = {
    type: 'object',
    properties: {
      view: {
        type: 'string',
        enum: ['workspace', 'experiment', 'answer', 'idea', 'benchmark', 'inbox', 'setup'],
      },
      project: { type: 'string' },
      ideaId: { type: 'string' },
      runId: { type: 'string' },
      caseId: { type: 'string', minLength: 1, maxLength: 256 },
      metricId: { type: 'string', minLength: 1, maxLength: 90 },
    },
    additionalProperties: false,
  };
  register(
    'dropped_workspace',
    'Open the dropped. workspace for pending reviews and verified fits. Pass a runId to inspect its measured experiment, optionally reopening a caseId and metricId from the conversation.',
    input,
    route,
    {
      title: 'Experiment workspace',
      icons: [toolIcon],
      annotations: { title: 'Experiment workspace', readOnlyHint: true },
      meta: {
        ui: { resourceUri: uri, visibility: ['model', 'app'] },
        'openai/ui': { entrypoints: [{ type: 'thread' }] },
      },
    },
  );
  register(
    'dropped_public_demo',
    'Open or discuss the recorded public JevZero (Jev_zero) demo. Read its public source, five cases, and results. Use for this example even with no accounts connected. It does not run a new experiment or modify any repository.',
    { type: 'object', properties: { caseId: { type: 'string', maxLength: 80 } }, additionalProperties: false },
    readPublicDemo,
    {
      title: 'JevZero public demo',
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      meta: { ui: { resourceUri: uri, visibility: ['model', 'app'] } },
    },
  );
  register(
    'dropped_workspace_home',
    'Read the signed-in owner’s pending reviews, active experiments, selected projects and up to three distinct eligible saved-idea fits.',
    { type:'object', properties:{project:{type:'string'}, offset:{type:'integer',minimum:0,maximum:2147483647}}, additionalProperties:false },
    workspaceHome,
    {title:'Workspace overview', annotations:{readOnlyHint:true}, meta:{ui:{visibility:['app']}}},
  );
  register(
    'dropped_open_inbox',
    'Open the saved idea inbox from the dropped. sidebar.',
    { type: 'object', properties: {}, additionalProperties: false },
    async (ctx) => ({ view: 'inbox', local: ctx.local === true }),
    {
      title: 'My drops',
      icons: [toolIcon],
      annotations: { readOnlyHint: true },
      meta: {
        ui: { resourceUri: uri, visibility: ['app'] },
        'openai/ui': { entrypoints: [{ type: 'global' }] },
      },
    },
  );
  register(
    'dropped_idea_mentions',
    'Find a saved idea by title for the composer mention picker.',
    {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    },
    async (ctx, { query }) => {
      const search = query.trim().toLocaleLowerCase();
      const result = await listIdeas(ctx);
      const ideas = Array.isArray(result) ? result : result.ideas;
      return {
        items: ideas
          .filter((idea) => idea.title.toLocaleLowerCase().includes(search))
          .slice(0, 25)
          .map((idea) => ({
            type: 'resource_link',
            uri: 'dropped://ideas/' + encodeURIComponent(idea.id),
            name: idea.title,
            mimeType: 'application/json',
            description: idea.project || 'Saved idea in dropped.',
          })),
      };
    },
    {
      title: 'My drops',
      annotations: { readOnlyHint: true },
      meta: { ui: { visibility: ['app'] } },
    },
  );
}
