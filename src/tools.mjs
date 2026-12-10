import {
  saveIdea,
  listIdeas,
  getIdea,
  replaceSource,
  verifyFit,
  shortlist,
  triage,
  saveBrief,
  approveBuild,
  decide,
  getPolicy,
  setPolicy,
  autoRun,
  getDecision,
  addNote,
  assignProject,
} from './store.mjs';
import { buildOptions, buildProviders } from './build-options.mjs';
import { isBlindPending } from './taste-review.mjs';
import { getRun } from './worker.mjs';
import { inspectPR, mergeReviewedPR, getXPost, providerStatus } from './providers.mjs';
import { readPublicSource } from './source.mjs';
import { claimPanelAccess, requestPanelAccess, unlock } from './auth.mjs';

const string = { type: 'string', minLength: 1, maxLength: 1000 };
const note = { type: 'string', minLength: 1, maxLength: 16000 };
const number = { type: 'integer', minimum: 1 };
const bool = { type: 'boolean' };
const obj = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const choices = (...values) => ({ type: 'string', enum: values });
const owner = { ownerOnly: true };
const read = { annotations: { readOnlyHint: true } };
export function coreTools(register) {
  register('dropped_request_panel_access', 'Start a five-minute local panel authorization request for the owner to confirm in a terminal.',
    obj(), requestPanelAccess, { raw: true, localOnly: true, meta: { ui: { visibility: ['app'] } } });
  register('dropped_claim_panel_access', 'Check an existing panel request and collect its short-lived owner grant once approved.',
    obj({ requestId: { type: 'string', pattern: '^[0-9A-F]{16}$' }, claimKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } },
      ['requestId', 'claimKey']), claimPanelAccess, { raw: true, localOnly: true, meta: { ui: { visibility: ['app'] } } });
  register(
    'dropped_unlock_controls',
    'Unlock this account’s interactive owner controls for this panel.',
    obj({ code: { type: 'string', minLength: 12, maxLength: 256 } }, ['code']),
    (ctx, { code }) => unlock(ctx, code),
    { raw: true, hostedOnly: true, meta: { ui: { visibility: ['app'] } } },
  );
  register(
    'dropped_save_idea',
    'Save a link or user-supplied excerpt to dropped. when asked. A project is optional.',
    obj({
      url: { ...string, format: 'uri', maxLength: 8192 },
      text: { type: 'string', maxLength: 200000 },
      title: { ...string, maxLength: 240 },
      project: string,
    }),
    (ctx, args) => ({ idea: saveIdea(ctx, args) }),
  );
  register(
    'dropped_list_ideas',
    'Browse the saved inbox, including ideas with no project fit.',
    obj({ query: string, project: string }),
    (ctx, args) => ({ ideas: listIdeas(ctx, args) }),
    read,
  );
  register(
    'dropped_get_idea',
    'Read the idea, its source and verified fits, latest brief, and experiment history.',
    obj({ ideaId: string }, ['ideaId']),
    (ctx, { ideaId }) => getIdea(ctx, ideaId),
    read,
  );
  register(
    'dropped_read_source',
    'Retrieve public source text for a previously saved URL and store the retrieved version. Preserve the saved link if unavailable.',
    obj({ ideaId: string }, ['ideaId']),
    async (ctx, { ideaId }) => {
      const { idea } = getIdea(ctx, ideaId);
      if (!idea.url) throw new Error('This idea contains user-supplied text only.');
      if (idea.url.startsWith('https://x.com/i/web/status/') && providerStatus(ctx).x.connected) {
        const post = await getXPost(ctx, { url: idea.url });
        return { idea: saveIdea(ctx, { ...post, source: 'x_api' }) };
      }
      if (idea.source === 'x_api') return { idea };
      const page = await readPublicSource(idea.url);
      return { idea: replaceSource(ctx, ideaId, { ...page, url: idea.url }) };
    },
  );
  register(
    'dropped_verify_fit',
    'Verify an exact saved quote and exact file passage in a selected repo, then record the rationale, test and transparent fit score.',
    obj(
      {
        ideaId: string,
        repository: string,
        path: string,
        repoQuote: note,
        sourceQuote: note,
        reason: note,
        test: note,
        alignment: choices('explicit', 'inferred'),
        bounded: bool,
      },
      ['ideaId', 'repository', 'path', 'repoQuote', 'sourceQuote', 'reason', 'test', 'bounded'],
    ),
    (ctx, args) => verifyFit(ctx, args),
  );
  register(
    'dropped_shortlist',
    'Return up to three ranked, verified outstanding ideas for the selected project. First verify new candidate fits using scout and fit skills.',
    obj({ project: string }),
    (ctx, { project }) => ({ fits: shortlist(ctx, project) }),
    read,
  );
  register(
    'dropped_triage',
    'Apply the owner’s Try this, Revisit later, Reject, or Restore choice.',
    obj({ ideaId: string, action: choices('try', 'later', 'reject', 'restore'), until: string }, [
      'ideaId',
      'action',
    ]),
    (ctx, args) => ({ idea: triage(ctx, args) }),
    owner,
  );
  register(
    'dropped_note',
    'Save a discussion note, constraint or open question to this idea when requested.',
    obj({ ideaId: string, note: note }, ['ideaId', 'note']),
    addNote,
  );
  register(
    'dropped_assign_project',
    'Group this saved idea under the named project, or clear the grouping. Any earlier fit will be verified again.',
    obj({ ideaId: string, project: string }, ['ideaId']),
    assignProject,
  );
  register(
    'dropped_save_brief',
    'Save a new brief revision, including the agreed constraints, small test, primary metric and what counts as a win. Does not start a build.',
    obj(
      {
        ideaId: string,
        repository: string,
        title: { type: 'string', minLength: 1, maxLength: 120, description: 'Short experiment name shown in the review card.' },
        change: note,
        constraints: note,
        test: note,
        metric: string,
        win: note,
      },
      ['ideaId', 'change', 'test', 'metric', 'win'],
    ),
    (ctx, args) => saveBrief(ctx, args),
  );
  register('dropped_build_options', 'List build methods available to this owner and their billing source.', obj(), buildOptions, read);
  register(
    'dropped_approve_build',
    'Enqueue the specific reviewed brief after the owner confirms Build.',
    obj({ ideaId: string, version: number, buildProvider: choices(...buildProviders) }, ['ideaId', 'version']),
    approveBuild,
    owner,
  );
  register(
    'dropped_decide',
    'Save the owner’s Keep or Drop and reason for a finished experiment.',
    obj({ runId: string, decision: choices('keep', 'drop'), reason: note, expectedHead: { type: 'string', pattern: '^[a-f0-9]{40}$' } }, ['runId', 'decision', 'reason']),
    decide,
    owner,
  );
  register(
    'dropped_merge',
    'Merge the reviewed PR only after the owner explicitly chooses Merge for this tested revision and GitHub allows it.',
    obj({ runId: string, headSha: string }, ['runId', 'headSha']),
    async (ctx, { runId, headSha }) => {
      const run = getRun(ctx, runId);
      const decision = getDecision(ctx, runId);
      if (
        decision?.decision !== 'keep' ||
        run.status !== 'review' ||
        decision.testedHead !== headSha ||
        run.headSha !== headSha ||
        !run.pr?.number
      ) {
        throw new Error('Keep the tested revision and review its pull request first.');
      }
      if (isBlindPending(ctx, runId, run.baseSha, headSha)) throw new Error('Finish or skip the blind replay before merging.');
      const pr = await inspectPR(ctx, { repository: run.repo, number: run.pr.number });
      if (pr.merged && pr.headSha === headSha) return { repository: run.repo, number: pr.number, merged: true };
      if (pr.headSha !== headSha || pr.baseSha !== run.baseSha)
        throw new Error('The PR or its base changed. Rerun the benchmark and review the new evidence.');
      const result = await mergeReviewedPR(ctx, { repository: run.repo, number: pr.number, headSha });
      return result;
    },
    { ...owner, annotations: { destructiveHint: true } },
  );
  register('dropped_policy', 'Read the owner’s current automatic build policy.', obj(), getPolicy, read);
  register(
    'dropped_set_policy',
    'Apply the owner’s opt-in or pause for automatic builds on selected repositories.',
    obj(
      {
        enabled: bool,
        buildProvider: choices(...buildProviders),
        threshold: { type: 'integer', minimum: 0, maximum: 100 },
        repositories: { type: 'array', items: string, uniqueItems: true, maxItems: 50 },
        timezone: string,
      },
      ['enabled'],
    ),
    setPolicy,
    owner,
  );
  register(
    'dropped_morning',
    'Read the top outstanding verified fit, or no fit, for a morning report. Sync selected sources and verify newly proposed fits first.',
    obj({ project: string }),
    (ctx, { project }) => ({ fit: shortlist(ctx, project)[0] ?? null, policy: getPolicy(ctx) }),
    read,
  );
  register(
    'dropped_auto_run',
    'Apply an existing owner-authorized policy to start at most one eligible experiment for this owner and local calendar day. Never enables automatic builds.',
    obj(),
    autoRun,
  );
}
