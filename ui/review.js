/* Build the review screens from measured runs and the owner's verified shortlist. */
window.droppedReview = function createReviewScreens({
  state,
  bridge,
  el,
  group,
  p,
  h,
  row,
  button,
  link,
  empty,
  code,
  go,
  refresh,
  action,
  localVideo,
  note,
  canonical,
  remember,
  display,
}) {
  const number = Number.isFinite;
  const words = (value) =>
    String(value ?? '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ');
  const titleCase = (value) =>
    words(value).replace(/^./, (c) => c.toUpperCase());
  const short = (value) => (value ? String(value).slice(0, 7) : '');
  const selectOption = (select, value, label) => {
    const option = el('option', label);
    option.value = value;
    select.append(option);
  };
  const smallNumber = new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 6,
  });
  const scientific = new Intl.NumberFormat(undefined, {
    notation: 'scientific',
    maximumSignificantDigits: 6,
  });
  function quantity(value) {
    const size = Math.abs(value);
    if (size > 0 && size < 1e-8) return scientific.format(value);
    if (size > 0 && size < 0.001) return smallNumber.format(value);
    return display(value);
  }
  const percentUnit = (unit) =>
    unit === 'fraction' || unit === 'percent' || unit === '%';
  function scoreText(value, metric) {
    if (!number(value)) return '—';
    if (metric.unit === 'fraction') return quantity(value * 100) + '%';
    return quantity(value);
  }
  const ratioUnits = new Set([
    'ns',
    'µs',
    'μs',
    'us',
    'ms',
    's',
    'sec',
    'seconds',
    'minutes',
    'hours',
    'usd',
    'eur',
    'gbp',
    'cad',
    'aud',
    'jpy',
    '$',
    '€',
    '£',
    'cents',
    'b',
    'kb',
    'mb',
    'gb',
    'tb',
    'bytes',
    'kib',
    'mib',
    'gib',
    'count',
    'cases',
    'tokens',
    'requests',
    'documents',
    'items',
    'rows',
    'records',
    'errors',
    'matches',
    'operations',
    'writes',
    'reads',
    'calls',
  ]);
  function barMaximum(unit, scores) {
    if (
      scores.length !== 2 ||
      !scores.every((value) => number(value) && value >= 0) ||
      !scores.some((value) => value > 0)
    )
      return null;
    const normalized = String(unit || '')
      .trim()
      .toLowerCase();
    if (normalized === 'fraction')
      return scores.every((value) => value <= 1) ? 1 : null;
    if (normalized === '%' || normalized === 'percent')
      return scores.every((value) => value <= 100) ? 100 : null;
    return ratioUnits.has(normalized) ? Math.max(...scores) : null;
  }
  function scoreBoard(metric, count, comparison, variant, refs = {}) {
    const board = group('scoreboard ' + variant);
    board.setAttribute('aria-label', metric?.label || 'Benchmark scores');
    if (!metric) {
      board.append(p('Scores have not been recorded yet.', 'score-label'));
      return board;
    }
    board.append(p(metric.label || metric.id, 'score-label'));
    const sides = comparison
      ? [
          ['base', 'Baseline'],
          ['candidate', 'Candidate'],
        ]
      : [['candidate', 'Candidate']];
    const scores = sides.map(([side]) => metric[side]);
    const asCount =
      metric.kind === 'exact_match' &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      scores.every(
        (value) =>
          number(value) &&
          value >= 0 &&
          value <= 1 &&
          Math.abs(value * count - Math.round(value * count)) < 1e-7,
      );
    const segmentsVisible = asCount && count <= 24 && variant === 'hero-scores';
    const maximum =
      segmentsVisible || (asCount && variant === 'detail-scores')
        ? null
        : barMaximum(metric.unit, scores);
    const cells = group('scores');
    if (!comparison) cells.classList.add('acceptance');
    for (const [side, label] of sides) {
      const value = metric[side];
      const cell = group('score');
      cell.dataset.side = side;
      const meta = group('score-meta', el('span', label));
      if (refs[side]) meta.append(el('code', short(refs[side])));
      const total = asCount ? Math.round(value * count) : null;
      const readout = el(
        'strong',
        asCount ? total : scoreText(value, metric),
        'score-number',
      );
      if (asCount) readout.append(el('small', ' of ' + count));
      else if (number(value) && metric.unit && metric.unit !== 'fraction')
        readout.append(el('small', ' ' + metric.unit));
      cell.append(meta, readout);
      if (segmentsVisible) {
        const segments = group('segments');
        segments.setAttribute('aria-hidden', 'true');
        segments.style.gridTemplateColumns =
          'repeat(' + count + ', minmax(0,1fr))';
        for (let i = 0; i < count; i++)
          segments.append(el('i', null, i < total ? 'filled' : ''));
        cell.append(segments);
      } else if (maximum) {
        const bar = group('continuous-bar');
        bar.setAttribute('aria-hidden', 'true');
        bar.title =
          'Scale from 0 to ' +
          scoreText(maximum, metric) +
          (metric.unit === 'fraction' ? '' : ' ' + metric.unit);
        const fill = el('i');
        fill.style.width = (value / maximum) * 100 + '%';
        bar.append(fill);
        cell.append(bar);
      }
      cells.append(cell);
    }
    if (comparison && scores.every(number)) {
      const delta = asCount
        ? Math.round(metric.candidate * count) - Math.round(metric.base * count)
        : metric.candidate - metric.base;
      const direction =
        metric.direction === 'lower'
          ? -1
          : metric.direction === 'higher'
            ? 1
            : 0;
      const label =
        delta === 0
          ? 'Tied'
          : !direction
            ? 'Change'
            : delta * direction > 0
              ? 'Improved'
              : 'Regressed';
      const cell = group('score score-delta');
      cell.dataset.side = 'delta';
      cell.dataset.trend = label.toLowerCase();
      const prefix = delta > 0 ? '+' : '';
      const signedChange =
        prefix +
        quantity(!asCount && metric.unit === 'fraction' ? delta * 100 : delta);
      const unit = asCount
        ? Math.abs(delta) === 1
          ? ' case'
          : ' cases'
        : percentUnit(metric.unit)
          ? ' pp'
          : metric.unit
            ? ' ' + metric.unit
            : '';
      const value = el('strong', signedChange, 'score-number');
      value.append(el('small', unit));
      cell.append(el('span', label, 'score-meta'), value);
      cells.append(cell);
    }
    board.append(cells);
    return board;
  }
  function capturePlayer(run, capture) {
    if (
      !capture ||
      capture.status !== 'ready' ||
      (capture.revision && capture.revision !== run.headSha)
    )
      return null;
    if (capture.source === 'local_capture' && capture.revision === run.headSha)
      return localVideo(run, capture);
    return link('Watch recording', capture.url);
  }
  function experimentTitle(
    approvedTitle,
    benchmarkId,
    repository,
    change,
    savedTitle,
  ) {
    if (approvedTitle?.trim()) return approvedTitle.trim();
    if (benchmarkId) {
      const repoName = repository?.split('/').pop() || '';
      const separators = /[.\s_/-]+/;
      const name = String(benchmarkId).split(separators).filter(Boolean);
      const prefix = repoName.split(separators).filter(Boolean);
      const matching =
        prefix.length < name.length &&
        prefix.every(
          (word, i) => name[i]?.toLowerCase() === word.toLowerCase(),
        );
      const meaningful = (matching ? name.slice(prefix.length) : name).join(
        ' ',
      );
      if (meaningful) return titleCase(meaningful);
    }
    if (change?.trim()) {
      const clause = change.trim().split(/[.!?](?=\s|$)|;\s/)[0];
      if (clause.length <= 106) return clause;
      return clause.slice(0, 103).replace(/\s+\S*$/, '') + '…';
    }
    return savedTitle || 'Project experiment';
  }
  function reviewCard(review) {
    if (review.blindPending) {
      const intro=group('hero-copy',p('Awaiting your preference','hero-status'),h(2,'Blind replay'),
        review.repository?p(review.repository,'hero-project'):null,
        row(button('Review blind replay',()=>go('experiment',review.ideaId,review.runId),'hero-button')));
      const task=review.blindTask ? group('hero-scores',p('Replay task','score-label'),p(review.blindTask)) : null;
      const card=group('review-record',group('review-hero',intro,task));
      card.dataset.runId=review.runId;
      return card;
    }
    const record = { id: review.runId, headSha: review.headSha };
    const repo = review.repository || 'Standalone proof of concept';
    const actions = row(
      button(
        'Review experiment',
        () => go('experiment', review.ideaId, review.runId),
        'hero-button',
      ),
      link(
        review.pr?.number
          ? 'Draft PR #' + review.pr.number
          : 'Open pull request',
        review.pr?.url,
      ),
    );
    const status =
      review.status === 'review'
        ? 'Awaiting your review'
        : titleCase(review.status || 'Run');
    const left = group(
      'hero-copy',
      p(status, 'hero-status'),
      h(
        2,
        experimentTitle(
          review.experimentTitle,
          review.benchmarkId,
          review.repository,
          review.briefSummary,
          review.title,
        ),
      ),
      p(repo, 'hero-project'),
      actions,
    );
    const hero = group(
      'review-hero',
      left,
      scoreBoard(
        review.metric,
        review.caseCount,
        review.kind
          ? review.kind !== 'acceptance'
          : review.metric?.base != null,
        'hero-scores',
      ),
    );
    const container = group('review-record', hero);
    container.dataset.runId = review.runId;
    if (review.briefSummary) {
      const brief = el('details', null, 'home-brief');
      brief.append(
        el(
          'summary',
          'Approved brief' +
            (review.briefVersion ? ' · v' + review.briefVersion : ''),
        ),
        p(review.briefSummary),
      );
      container.append(brief);
    }
    const player = capturePlayer(record, review.capture);
    if (player)
      container.append(group('home-capture', h(3, 'Capture evidence'), player));
    return container;
  }
  async function workspace() {
    const data = await bridge.call(
      'dropped_workspace_home',
      state.project ? { project: state.project } : {},
    );
    const root = group('workspace-screen', h(1, 'Workspace'));
    const records = group('review-list');
    const pending = data.pendingReviews || [];
    function appendRuns(runs) {
      for (const run of runs) records.append(reviewCard(run));
    }
    appendRuns(pending);
    if (!pending.length && data.activeRuns?.length) appendRuns(data.activeRuns);
    if (!records.children.length)
      records.append(
        empty(
          'No experiments awaiting review',
          'Completed experiments appear here when they are ready for a decision.',
          button('Open JevZero demo', () => go('publicDemo', null, null, 'signature-at-cutoff'), 'primary'),
          button('Browse experiments', () => go('benchmark', null, null)),
        ),
      );
    root.append(records);
    if (data.nextOffset != null) {
      let offset = data.nextOffset;
      const more = button('More experiments', async () => {
        const next = await bridge.call('dropped_workspace_home', {
          ...(state.project ? { project: state.project } : {}),
          offset,
        });
        appendRuns(next.pendingReviews || []);
        offset = next.nextOffset;
        if (offset == null) more.remove();
      });
      root.append(more);
    }
    const filter = el('select');
    filter.setAttribute('aria-label', 'Filter by project');
    selectOption(filter, '', 'All projects');
    const repos = new Set(
      (data.projects || []).filter((name) => typeof name === 'string'),
    );
    if (state.project) repos.add(state.project);
    for (const name of repos) selectOption(filter, name, name);
    filter.value = state.project || '';
    filter.addEventListener('change', () => {
      state.project = filter.value;
      remember();
      void refresh();
    });
    const list = group('fit-list');
    for (const fit of (data.fits || []).slice(0, 3)) {
      const item = el('details', null, 'fit-row');
      const summary = el('summary');
      summary.append(
        group(
          'fit-name',
          el('strong', fit.title || 'Saved idea'),
          el('small', fit.repository || 'Project'),
        ),
        el('span', '⌄', 'chevron'),
      );
      const detail = group(
        'fit-details',
        fit.reason ? p(fit.reason) : null,
        fit.sourceQuote ? el('blockquote', fit.sourceQuote, 'quote') : null,
        fit.test ? group('stack', h(3, 'Smallest test'), p(fit.test)) : null,
        row(
          button('Open idea', () => go('idea', fit.ideaId, null)),
          link('Source', fit.url),
          link('Pinned file', fit.repoUrl),
        ),
      );
      item.append(summary, detail);
      list.append(item);
    }
    if (!list.children.length)
      list.append(
        empty(
          'No verified matches yet',
          'Compare your saved ideas with a selected project to find the next small test.',
          action(
            'Check my ideas',
            'Use dropped. to check my saved ideas against ' +
              (state.project || 'my selected projects') +
              ' and verify both sources before recommending a test.',
            'primary',
          ),
          button('Browse inbox', () => go('inbox')),
        ),
      );
    root.append(
      group(
        'next-ideas',
        group('section-bar', h(2, 'Ideas to try next'), filter),
        list,
      ),
    );
    return root;
  }
  function valueText(value) {
    if (value === true) return 'Yes';
    if (value === false) return 'No';
    if (value == null) return value === null ? 'null' : '—';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  function output(label, value) {
    const box = group('case-output', el('span', label, 'key'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      box.append(el('strong', valueText(value)));
      return box;
    }
    if (typeof value.needsReview === 'boolean')
      box.append(
        el('strong', value.needsReview ? 'In review' : 'Outside review'),
      );
    const list = el('dl', null, 'values');
    for (const [name, entry] of Object.entries(value)) {
      if (name === 'needsReview' && typeof entry === 'boolean') continue;
      list.append(el('dt', titleCase(name)), el('dd', valueText(entry)));
    }
    if (list.children.length) box.append(list);
    if (!Object.keys(value).length) box.append(code(value));
    return box;
  }
  function caseSelection(run, results, getMetric, discussRecordedCase) {
    const cases = results.cases || [];
    if (!cases.length) return p('No per-case outputs were recorded.', 'muted');
    const isComparison = results.kind !== 'acceptance';
    const firstDifference = cases.find(
      (c) => isComparison && canonical(c.base) !== canonical(c.candidate),
    );
    let selected =
      cases.find((c) => c.id === state.caseId) || firstDifference || cases[0];
    const list = group('case-list');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Select case');
    const detail = group('case-detail');
    const buttons = [];
    function paint() {
      const c = selected;
      state.caseId = c.id;
      remember();
      for (const b of buttons)
        b.setAttribute('aria-pressed', String(b.dataset.caseId === c.id));
      const fields =
        c.input && typeof c.input === 'object' && !Array.isArray(c.input)
          ? Object.entries(c.input)
          : [];
      const inline =
        fields.length > 0 &&
        fields.length <= 4 &&
        fields.every(
          ([, v]) => typeof v !== 'object' && String(v).length <= 42,
        );
      const inputs = inline
        ? p(
            fields
              .map(([k, v]) => titleCase(k) + ' ' + valueText(v))
              .join(' · '),
            'case-input',
          )
        : null;
      const values = group(
        'case-outputs',
        isComparison ? output('Baseline', c.base) : null,
        output('Candidate', c.candidate),
      );
      const raw = el('details', null, 'case-raw');
      raw.append(
        el('summary', 'Input and expected output'),
        h(3, 'Input'),
        code(c.input),
      );
      if (c.expected !== undefined)
        raw.append(h(3, 'Expected output'), code(c.expected));
      const feedback = group('case-feedback');
      const discuss = discussRecordedCase ? discussRecordedCase(c) : button(
        'Discuss this case',
        async () => {
          const reply = await bridge.explainCase({
            runId: run.id,
            ideaId: run.ideaId,
            caseId: c.id,
            repo: run.repo,
            baseSha: run.baseSha,
            headSha: run.headSha,
            kind: results.kind,
            caseCount: results.caseCount,
            input: c.input,
            expected: c.expected,
            base: isComparison ? c.base : undefined,
            candidate: c.candidate,
            metric: getMetric(),
          });
          if (reply.status === 'sent') {
            note('Sent this case to the conversation.');
            return;
          }
          const field = el('textarea');
          field.value = reply.prompt;
          field.readOnly = true;
          field.rows = 3;
          field.setAttribute('aria-label', 'Case discussion prompt');
          const copy = button('Copy prompt', async () => {
            try {
              await navigator.clipboard.writeText(field.value);
              note('Prompt copied.');
            } catch {
              field.focus();
              field.select();
              note('Prompt selected. Copy it into the conversation.');
            }
          });
          feedback.replaceChildren(
            p(
              reply.status === 'unknown'
                ? 'Check the conversation before sending this prompt again.'
                : 'Paste this prompt into the conversation.',
            ),
            field,
            copy,
          );
        },
        'primary',
      );
      detail.replaceChildren(
        h(3, c.title || titleCase(c.id)),
        ...(inputs ? [inputs] : []),
        values,
        raw,
        row(discuss),
        feedback,
      );
    }
    for (const c of cases) {
      const b = button(
        c.title || titleCase(c.id),
        () => {
          selected = c;
          paint();
        },
        'case-select',
      );
      b.dataset.caseId = c.id;
      buttons.push(b);
      list.append(b);
    }
    paint();
    return group('case-panel', list, detail);
  }
  function outcomeSummary(results) {
    const metric = (results.metrics || []).find(
      (m) => m.id === results.primaryMetric,
    );
    const recorded = results.outcome;
    const outcome = group('outcome-summary');
    outcome.setAttribute('aria-label', 'Primary benchmark outcome');
    if (recorded)
      outcome.append(h(3, 'Primary outcome · ' + titleCase(recorded)));
    if (metric) outcome.append(p(metric.label || metric.id, 'key'));
    if (results.criterion)
      outcome.append(
        p(
          typeof results.criterion === 'string'
            ? results.criterion
            : JSON.stringify(results.criterion),
        ),
      );
    const target = results.target;
    if (
      number(target) &&
      metric &&
      ['higher', 'lower'].includes(metric.direction)
    ) {
      const acceptance = results.kind === 'acceptance';
      const higher = metric.direction === 'higher';
      let requirement;
      if (acceptance) {
        requirement =
          (higher ? 'at least ' : 'at most ') +
          scoreText(target, metric) +
          (metric.unit && metric.unit !== 'fraction' ? ' ' + metric.unit : '');
      } else {
        const amount = percentUnit(metric.unit)
          ? quantity(metric.unit === 'fraction' ? target * 100 : target) +
            ' percentage points'
          : quantity(target) + (metric.unit ? ' ' + metric.unit : '');
        requirement =
          (higher ? 'increase' : 'decrease') + ' by at least ' + amount;
      }
      outcome.append(p('Target: ' + requirement + '.', 'muted'));
    }
    return outcome.childElementCount ? outcome : null;
  }
  function measurements(run, results, discussRecordedCase) {
    const metrics = results.metrics || [];
    const control = el('select');
    control.setAttribute('aria-label', 'Metric');
    for (const m of metrics) selectOption(control, m.id, m.label || m.id);
    control.value = metrics.some((m) => m.id === state.metric)
      ? state.metric
      : results.primaryMetric || metrics[0]?.id || '';
    const current = () => metrics.find((m) => m.id === control.value);
    const container = group('metric-summary');
    function paint() {
      const m = current();
      state.metric = m?.id || null;
      remember();
      container.replaceChildren(
        scoreBoard(
          m,
          results.caseCount,
          results.kind !== 'acceptance',
          'detail-scores',
          { base: run.baseSha, candidate: run.headSha },
        ),
      );
    }
    control.addEventListener('change', paint);
    paint();
    const detail = caseSelection(run, results, current, discussRecordedCase);
    return group(
      'measured-view',
      group(
        'section-bar',
        h(
          2,
          results.kind === 'acceptance'
            ? 'Acceptance test'
            : 'Measured results',
        ),
        metrics.length > 1 ? control : null,
      ),
      container,
      outcomeSummary(results),
      group(
        'section-bar',
        h(2, results.kind === 'acceptance' ? 'Test cases' : 'Case comparison'),
        p(display(results.caseCount) + ' fixed cases', 'muted'),
      ),
      detail,
    );
  }
  function experimentHeader(run, history) {
    const title = experimentTitle(
      run.brief?.title,
      run.brief?.benchmarkId || run.results?.benchmarkId,
      run.repo,
      run.brief?.change,
      history.idea?.title,
    );
    const crumb = button('← Workspace', () => go('workspace'), 'back-link');
    const label =
      run.status === 'review'
        ? 'Awaiting your review'
        : titleCase(run.status || 'Run');
    const timeline = group('timeline');
    timeline.setAttribute('aria-label', 'Run progress');
    const measured =
      run.results?.caseCount > 0 &&
      run.results?.metrics?.some((m) => number(m.candidate));
    const stages = [
      run.briefVersion ? 'Brief approved' : null,
      run.headSha ? 'Built' : null,
      measured ? 'Tested' : null,
      label,
    ];
    for (const stage of stages.filter(Boolean))
      timeline.append(el('span', stage));
    const details = el('details', null, 'pinned-brief');
    details.append(
      el(
        'summary',
        'Approved brief' + (run.briefVersion ? ' · v' + run.briefVersion : ''),
      ),
    );
    for (const [name, value] of [
      ['Proposed change', run.brief?.change],
      ['Test', run.brief?.test],
      ['Win condition', run.brief?.win],
    ])
      if (value) details.append(h(3, name), p(value));
    return group(
      'experiment-header',
      crumb,
      group('section-bar', h(1, title), el('span', label, 'review-badge')),
      p(run.repo || 'Standalone proof of concept', 'project-name'),
      timeline,
      run.brief?.change ? details : null,
    );
  }
  async function publicDemo() {
    const demo = await bridge.call('dropped_public_demo');
    const discuss = (item) => action('Discuss this case',
      'Explain the ' + item.title + ' case from the recorded public JevZero demo. ' +
      'Open dropped_public_demo with caseId ' + item.id + ' to inspect the published results. ' +
      'If I ask to go back, reopen that same case.', 'primary');
    return group('workspace-screen',
      group('experiment-header',
        button('← Workspace', () => go('workspace', null, null, null, null), 'back-link'),
        group('section-bar', h(1, demo.title), el('span', 'Recorded public demo', 'review-badge')),
        link(demo.repository, demo.repositoryUrl),
        p(demo.brief), el('blockquote', demo.source.quote, 'quote'),
        link(demo.source.title, demo.source.url), p(demo.test),
        row(link('Read PR #1', demo.prUrl), link('Compare tested revisions', demo.compareUrl))),
      measurements(demo, demo.results, discuss));
  }
  return { workspace, publicDemo, measurements, experimentHeader, capturePlayer };
};
