import test from 'node:test';
import assert from 'node:assert/strict';
import { viewTools, workspaceResource } from '../src/views.mjs';

test('the public JevZero demo is available without an owner, provider or private database', async () => {
  const tools = new Map();
  viewTools((name, _desc, _schema, handler, options) => tools.set(name, {handler, options}));
  const {handler, options} = tools.get('dropped_public_demo');
  const demo = await handler({}, {});
  assert.equal(demo.recorded, true);
  assert.equal(demo.view, 'publicDemo');
  assert.equal(demo.prUrl, 'https://github.com/jayozer/jevzero/pull/1');
  assert.equal(demo.caseId, 'signature-at-cutoff');
  assert.equal(demo.results.cases.length, 5);
  const primary = demo.results.metrics.find(m => m.id === demo.results.primaryMetric);
  assert.deepEqual([primary.base, primary.candidate], [3/5, 1]);
  const cases = demo.results.cases;
  assert.equal(cases.find(c => c.input.signatureRequested === 0.65).candidate.needsReview, true);
  assert.equal(cases.find(c => c.input.signatureRequested === 0.64).candidate.needsReview, false);
  assert.equal((await handler({}, {caseId: 'signature-below'})).caseId, 'signature-below');
  assert.throws(() => handler({}, {caseId: 'private-run'}), /recorded JevZero cases/);
  assert.equal(demo.runId, undefined);
  assert.equal(demo.ideaId, undefined);
  assert.deepEqual(options.meta.ui.visibility, ['model', 'app']);
  const main = workspaceResource(options.meta.ui.resourceUri).text;
  assert.match(main, /Open JevZero demo/);
  assert.match(main, /Recorded public demo/);
});
