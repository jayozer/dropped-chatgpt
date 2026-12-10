import recording from '../examples/jevzero/results.json' with { type: 'json' };

const repository = 'jayozer/jevzero';
const source = 'https://github.com/' + repository;
const { baseSha, headSha, results } = recording;
const titles = {
  'signature-above': 'Signature at 0.90',
  'signature-at-cutoff': 'Signature at 0.65',
  'signature-below': 'Signature at 0.64',
  'existing-risk-route': 'Risk at 0.50',
  'existing-payment-label': 'Payment at 0.80',
};

// Case IDs and measurement data come from the same artifact used by the local
// replay command. The optional case argument only selects a row to discuss.
const cases = results.cases.map(item => ({ ...item, title: titles[item.id] }));

export function readPublicDemo(_ctx, { caseId = 'signature-at-cutoff' } = {}) {
  if (!cases.some(item => item.id === caseId)) throw new Error('Choose one of the five recorded JevZero cases.');
  return {
    view: 'publicDemo', caseId, recorded: true, title: 'Signature requests in review', repository,
    source: { title: 'OpenAI Developers on using Decisions API scores',
      quote: 'Turn scaled inputs into useful labels, rankings, and scores.',
      url: 'https://x.com/OpenAIDevs/status/2107573387489165530' },
    brief: 'JevZero already recognized signature requests. Test whether a contract scoring at least 0.65 reaches human review while the existing risk and payment labels still work.',
    test: 'Both revisions processed the same five fixed classifier responses offline. Each case required the expected queue placement and labels.',
    repositoryUrl: source, prUrl: source + '/pull/1', compareUrl: source + '/compare/' + baseSha + '...' + headSha,
    baseSha, headSha, results: { ...results, cases },
  };
}
