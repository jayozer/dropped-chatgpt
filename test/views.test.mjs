import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { openDatabase, saveIdea } from '../src/store.mjs';
import {
  viewTools,
  viewCapabilities,
  resources,
  readIdeaResource,
  workspaceResource,
} from '../src/views.mjs';

test('both entrypoints accept an empty invocation and ship a self-contained view', async () => {
  const registered = new Map();
  viewTools((name, desc, schema, handler, options) =>
    registered.set(name, { schema, handler, options }),
  );
  const tool = registered.get('dropped_workspace');
  assert.deepEqual(await tool.handler({}, {}), {
    view: 'workspace',
    local: false,
    project: undefined,
    ideaId: undefined,
    runId: undefined,
  });
  assert.deepEqual(
    tool.options.meta['openai/ui'].entrypoints.map((v) => v.type),
    ['thread'],
  );
  const global = registered.get('dropped_open_inbox');
  assert.equal(global.options.title, 'My drops');
  assert.deepEqual(global.options.meta['openai/ui'].entrypoints, [
    { type: 'global' },
  ]);
  assert.deepEqual(await global.handler({}, {}), {
    view: 'inbox',
    local: false,
  });
  const resource = resources.find(
    (item) => item.uri === tool.options.meta.ui.resourceUri,
  );
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
  assert.equal(resource.uri, 'ui://dropped/workspace-v7.html');
  assert.equal(workspaceResource('ui://dropped/workspace-v6.html').text, resource.text);
  assert.equal(workspaceResource('ui://dropped/workspace-v5.html').text, resource.text);
  assert.match(resource.text, />My drops<\/button>/);
  assert.equal(workspaceResource('ui://dropped/workspace-v4.html').text, resource.text);
  assert.equal(workspaceResource('ui://dropped/workspace-v3.html').text, resource.text);
  assert.equal(workspaceResource('ui://dropped/workspace-v2.html').text, resource.text);
  assert.match(resource.text, /class="brand">dropped<span class="brand-stop">\.<\/span>/);
  assert.doesNotMatch(resource.text, /ICON_URL|<img[^>]*>/);
  assert.equal(workspaceResource('ui://dropped/workspace-v1.html').text, resource.text);
  assert.equal(workspaceResource('ui://dropped/missing.html'), undefined);
  assert.doesNotMatch(
    resource.text,
    /APP_(?:LOGIC|STYLE|BRIDGE)|<script[^>]+src=/,
  );
  assert.ok(resource.text.includes('ui/initialize'));
  assert.equal(
    registered.get(viewCapabilities['openai/mentions'].searchTool).options
      .annotations.readOnlyHint,
    true,
  );
});

test('idea mention search and resource reads are scoped to the owner', async () => {
  const tools = new Map();
  viewTools((name, desc, schema, handler) => tools.set(name, handler));
  const db = openDatabase(':memory:');
  const me = { owner: 'alice', db, services: { listRunsForIdea: () => [] } };
  const other = { ...me, owner: 'bob' };
  try {
    const idea = saveIdea(me, {
      text: 'A handwritten note',
      title: 'Timing idea',
    });
    saveIdea(other, {
      text: 'Private',
      title: 'Timing idea from a different user',
    });
    const { items } = await tools.get('dropped_idea_mentions')(me, {
      query: 'TIMING',
    });
    assert.deepEqual(
      items.map((x) => x.name),
      ['Timing idea'],
    );
    assert.equal(
      JSON.parse((await readIdeaResource(me, items[0].uri)).text).idea.id,
      idea.id,
    );
    await assert.rejects(readIdeaResource(other, items[0].uri), /unavailable/);
    assert.equal(await readIdeaResource(me, 'other://resource'), undefined);
  } finally {
    db.close();
  }
});

test('bridge negotiates with the parent, ignores unrelated frames and respects tool errors', async () => {
  const listeners = new Map(),
    sent = [];
  const parent = {
    postMessage: (message, origin) => sent.push({ message, origin }),
  };
  const window = { parent, addEventListener: (k, fn) => listeners.set(k, fn) };
  runInNewContext(
    await readFile(new URL('../ui/bridge.js', import.meta.url), 'utf8'),
    { window, setTimeout, clearTimeout },
  );
  const bridge = window.droppedBridge;
  const deliver = (id, result, source = parent) =>
    listeners.get('message')({
      source,
      origin: 'https://host.test',
      data: { jsonrpc: '2.0', id, result },
    });
  const ready = bridge.connect();
  assert.equal(sent[0].message.method, 'ui/initialize');
  deliver(sent[0].message.id, { protocolVersion: 'other' }, {});
  deliver(sent[0].message.id, {
    protocolVersion: '2026-01-26',
    hostCapabilities: {},
  });
  await ready;
  assert.equal(sent[1].message.method, 'ui/notifications/initialized');
  const request = bridge.call('dropped_list_ideas');
  assert.equal(sent[2].origin, 'https://host.test');
  deliver(sent[2].message.id, {
    isError: true,
    content: [{ type: 'text', text: 'Access denied.' }],
  });
  await assert.rejects(request, /Access denied/);
});
