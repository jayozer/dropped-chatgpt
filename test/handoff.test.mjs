import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../ui/bridge.js', import.meta.url), 'utf8');
const markedCase = {
  runId: 'run-1', ideaId: 'idea-2', caseId: 'threshold', repo: 'team/project',
  baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), input: { score: 0.65 },
  expected: { review: true }, base: { review: false }, candidate: { review: true },
  metric: { id: 'routing', label: 'Routing accuracy', unit: 'fraction', base: 0.6, candidate: 1 },
};

async function host(capabilities = {}, openai, respond = () => ({ result: {} })) {
  const requests = [];
  const timers = new Map();
  let nextTimer = 0, receive;
  const parent = {
    postMessage(message) {
      requests.push(message);
      if (!message.id) return;
      const reply = message.method === 'ui/initialize'
        ? { result: { protocolVersion: '2026-01-26', hostCapabilities: capabilities } }
        : respond(message);
      if (reply) queueMicrotask(() => receive({
        source: parent, origin: 'https://host.test', data: { jsonrpc: '2.0', id: message.id, ...reply },
      }));
    },
  };
  const window = { parent, openai, addEventListener: (name, callback) => { receive = callback; } };
  runInNewContext(source, {
    window,
    setTimeout: (fn) => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: (timer) => timers.delete(timer),
  });
  const bridge = window.droppedBridge;
  await bridge.connect();
  requests.length = 0;
  return { bridge, requests, timeout: () => { for (const fn of timers.values()) fn(); } };
}

test('one user turn carries the measured case, selected metric and exact return arguments', async () => {
  const { bridge, requests } = await host({ message: { text: {} }, updateModelContext: { structuredContent: {} } });
  const first = bridge.explainCase(markedCase);
  const repeat = bridge.explainCase({ ...markedCase });
  assert.equal(first, repeat);
  const { status, prompt } = await first;
  assert.equal(status, 'sent');
  assert.deepEqual(requests.map(r => r.method), ['ui/update-model-context', 'ui/message']);
  const target = { view: 'experiment', project: 'team/project', ideaId: 'idea-2', runId: 'run-1', caseId: 'threshold', metricId: 'routing' };
  assert.equal(JSON.stringify(requests[0].params.structuredContent.droppedExperiment), JSON.stringify(target));
  assert.equal(requests[1].params.role, 'user');
  assert.equal(requests[1].params.content[0].text, prompt);
  assert.ok(prompt.includes(JSON.stringify(target)));
  assert.match(prompt, /"baselineOutput":\{"review":false\}/);
  assert.match(prompt, /"candidateOutput":\{"review":true\}/);
  assert.match(prompt, /"id":"routing"/);
  assert.match(prompt, /a{40}/);
  assert.match(prompt, /b{40}/);
});

test('an intentional click after delivery sends a fresh user turn', async () => {
  const { bridge, requests } = await host({ message: { text: {} } });
  assert.equal((await bridge.explainCase(markedCase)).status, 'sent');
  assert.equal((await bridge.explainCase(markedCase)).status, 'sent');
  assert.deepEqual(requests.map(r => r.method), ['ui/message', 'ui/message']);
  assert.notEqual(requests[0].id, requests[1].id);
});

test('a definite refusal can be retried on the next explicit click', async () => {
  let attempts = 0;
  const { bridge, requests } = await host({ message: { text: {} } }, undefined,
    () => ++attempts === 1 ? { error: { code: -32000, message: 'Denied' } } : { result: {} });
  assert.equal((await bridge.explainCase(markedCase)).status, 'copy');
  assert.equal(attempts, 1);
  assert.equal((await bridge.explainCase(markedCase)).status, 'sent');
  assert.equal(requests.length, 2);
});

test('a legacy send that never acknowledges returns a check-chat prompt', async () => {
  let attempts = 0;
  const openai = { sendFollowUpMessage() { attempts++; return new Promise(() => {}); } };
  const { bridge, timeout } = await host({}, openai);
  const sent = bridge.explainCase(markedCase);
  timeout();
  assert.equal((await sent).status, 'unknown');
  assert.equal((await bridge.explainCase(markedCase)).status, 'unknown');
  assert.equal(attempts, 1);
});

test('denied context falls back to a self-contained request and denied messages offer a manual prompt', async () => {
  const { bridge, requests } = await host(
    { message: { text: {} }, updateModelContext: { text: {} } },
    { sendFollowUpMessage: () => assert.fail('message attempted twice') },
    msg => msg.method === 'ui/update-model-context'
      ? { error: { code: -32000, message: 'Unavailable' } }
      : { result: { isError: true } },
  );
  const { status, prompt } = await bridge.explainCase(markedCase);
  assert.equal(status, 'copy');
  assert.equal(requests[0].params.content[0].type, 'text');
  assert.equal(requests[1].params.content[0].text, prompt);
  assert.equal(requests.length, 2);
});

test('a lost reply is not retried through the compatibility alias or a repeated click', async () => {
  const { bridge, requests, timeout } = await host(
    { message: { text: {} } },
    { sendFollowUpMessage: () => assert.fail('used another transport') },
    () => null,
  );
  const result = bridge.explainCase(markedCase);
  timeout();
  assert.equal((await result).status, 'unknown');
  assert.equal((await bridge.explainCase(markedCase)).status, 'unknown');
  assert.equal(requests.length, 1);
});

test('use the compatibility alias only when exposed and no portable message modality is declared', async () => {
  let sent;
  const openai = { sendFollowUpMessage: ({ prompt }) => { sent = prompt; } };
  const compatible = await host({}, openai);
  const legacy = await compatible.bridge.explainCase(markedCase);
  assert.equal(legacy.status, 'sent');
  assert.equal(legacy.prompt, sent);
  assert.equal(compatible.requests.length, 0);

  const disabled = await host({ message: {} }, { sendFollowUpMessage: () => assert.fail() });
  const { status, prompt } = await disabled.bridge.explainCase(markedCase);
  assert.equal(status, 'copy');
  assert.equal(prompt, sent);
  assert.equal(disabled.requests.length, 0);
  const unavailable = await host();
  assert.equal((await unavailable.bridge.explainCase(markedCase)).status, 'copy');
});

test('a host error returns the exact prompt for manual handoff without another send', async () => {
  const { bridge, requests } = await host({ message: { text: {} } }, undefined,
    () => ({ error: { code: -32000, message: 'Denied' } }));
  const result = await bridge.explainCase(markedCase);
  assert.equal(result.status, 'copy');
  assert.equal(result.prompt, requests[0].params.content[0].text);
  assert.equal(requests.length, 1);
});

test('a remount restores widget-scoped navigation IDs, excluding business data and controls', async () => {
  let stored;
  const selected = { view: 'experiment', project: 'team/project', runId: 'run-1', caseId: 'threshold', metricId: 'routing' };
  const first = await host({}, { setWidgetState: (value) => { stored = value; } });
  first.bridge.saveNavigation({ ...selected, ownerGrant: 'secret', baseOutput: { review: true } });
  assert.deepEqual(JSON.parse(JSON.stringify(stored)), { privateContent: { droppedNavigation: selected } });
  assert.equal(first.requests.length, 0);
  const second = await host({}, { widgetState: stored });
  assert.deepEqual(JSON.parse(JSON.stringify(second.bridge.readNavigation())), selected);
  second.bridge.saveNavigation({ view: 'workspace' });
  assert.deepEqual(JSON.parse(JSON.stringify(second.bridge.readNavigation())), { view: 'workspace' });
  const fresh = await host();
  assert.equal(fresh.bridge.readNavigation(), null);
});

test('acceptance asks about candidate versus expectation and includes the metric denominator', async () => {
  const { bridge } = await host();
  const { prompt } = await bridge.explainCase({ ...markedCase, kind: 'acceptance', caseCount: 4 });
  assert.match(prompt, /acceptance test case/);
  assert.match(prompt, /"caseCount":4/);
  assert.match(prompt, /"expected":\{"review":true\}/);
  assert.match(prompt, /"candidateOutput":\{"review":true\}/);
  assert.doesNotMatch(prompt, /baseline/i);
});
