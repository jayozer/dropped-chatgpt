/* Build settings and owner-only review of recorded behavior. */
window.droppedTaste = function createTasteUI({
  bridge,
  el,
  group,
  p,
  h,
  row,
  button,
  section,
  field,
  go,
  refresh,
  note,
  ownerCall,
  clipPlayer,
}) {
  const ids = new Set(['local_chatgpt', 'docker_api', 'docker_chatgpt']);
  const providerLabels = {
    local_chatgpt: 'Build with my ChatGPT plan',
    docker_api: 'Docker with API billing',
    docker_chatgpt: 'Docker with my ChatGPT plan',
  };
  const sideName = {
    candidate: 'Candidate',
    baseline: 'Baseline',
    workaround: 'Workaround',
  };
  async function buildOptions() {
    try {
      return await bridge.call('dropped_build_options');
    } catch (error) {
      return { providers: [], error: error.message };
    }
  }
  function providerPicker(options, { automatic = false, saved } = {}) {
    const choices = (options.providers || []).filter(
      (option) =>
        ids.has(option.id) &&
        (option.id !== 'docker_chatgpt' ||
          option.available ||
          saved === option.id),
    );
    const initial =
      saved ||
      (automatic
        ? options.automaticDefault || 'docker_api'
        : options.defaultProvider || 'local_chatgpt');
    const container = el('fieldset', null, 'build-providers');
    const legend = el(
      'legend',
      automatic ? 'Provider for automatic builds' : 'Build provider',
    );
    container.append(legend);
    const radios = [];
    for (const option of choices) {
      const control = el('input');
      control.type = 'radio';
      control.name = automatic
        ? 'automatic-build-provider'
        : 'interactive-build-provider';
      control.value = option.id;
      control.checked = option.id === initial;
      control.disabled = option.available !== true;
      const name =
        option.id === 'local_chatgpt'
          ? providerLabels.local_chatgpt
          : option.label || providerLabels[option.id];
      const label = el('label', null, 'provider-choice');
      label.append(
        control,
        group(
          'provider-copy',
          el('strong', name),
          option.detail ? p(option.detail, 'muted') : null,
          !option.available ? p('Unavailable', 'tag') : null,
        ),
      );
      container.append(label);
      radios.push(control);
    }
    if (!choices.length)
      container.append(
        p(options.error || 'No build providers are available.', 'muted'),
      );
    function selected() {
      return (
        radios.find((control) => control.checked && !control.disabled)?.value ||
        null
      );
    }
    return { element: container, selected };
  }

  function clip(runId, pair, side, revealed) {
    const media = pair.clips?.[side];
    const heading = revealed
      ? 'Clip ' + side + ' · ' + (sideName[revealed] || revealed)
      : 'Clip ' + side;
    const block = group('taste-clip', h(3, heading));
    if (
      !media ||
      !Number.isSafeInteger(media.byteLength) ||
      media.byteLength <= 0
    ) {
      block.append(p('This recording is unavailable.', 'muted'));
      return block;
    }
    const player = clipPlayer({
      label: 'Play clip ' + side,
      description: heading,
      media,
      readChunk: (offset) =>
        ownerCall(
          'read_taste_clip',
          { runId, pairId: pair.id, side, offset },
          true,
        ),
    });
    block.append(player);
    return block;
  }
  function pairVideos(taste, revealed = false) {
    const { pair, runId } = taste;
    return group(
      'taste-pair',
      ...['A', 'B'].map((side) =>
        clip(runId, pair, side, revealed && pair.vote?.sides?.[side]),
      ),
    );
  }
  // Each submit is a single owner action. A missed reply is reconciled by re-reading its receipt.
  async function save(name, args, persisted) {
    try {
      return await ownerCall(name, args);
    } catch (err) {
      let current;
      try {
        current = await bridge.call('get_taste_review', { runId: args.runId });
      } catch {
        throw new Error(
          err.message + ' Refresh this experiment to check what was saved.',
        );
      }
      if (persisted(current)) return current;
      throw err;
    }
  }
  function blind(taste) {
    const { pair, runId } = taste;
    const root = group(
      'taste-screen',
      button('← Workspace', () => go('workspace'), 'back-link'),
      h(1, 'Blind replay'),
      p(pair.task, 'replay-task'),
      pairVideos(taste),
    );
    const voting = el('fieldset', null, 'taste-vote');
    voting.append(el('legend', 'Which behavior do you prefer?'));
    let saving = false;
    async function choose(choice) {
      if (saving) return;
      saving = true;
      voting.disabled = true;
      try {
        const skipping = choice === 'skipped';
        const current = await save(
          skipping ? 'skip_taste_pair' : 'vote_taste_pair',
          { runId, pairId: pair.id, ...(skipping ? {} : { choice }) },
          (next) => next.pair?.id === pair.id && !!next.pair.vote,
        );
        if (!current) return;
        await refresh();
        note(
          current.pair?.vote?.choice === 'skipped'
            ? 'Blind voting skipped. The clips are revealed.'
            : 'Preference saved. The clips are revealed.',
        );
      } finally {
        voting.disabled = false;
        saving = false;
      }
    }
    voting.append(
      row(
        button('Prefer A', () => choose('A')),
        button('Prefer B', () => choose('B')),
        button('Neither', () => choose('neither')),
      ),
    );
    const skip = el('details', null, 'taste-skip');
    skip.append(
      el('summary', 'Skip blind voting'),
      p('Revealing these clips closes blind voting for this pair.', 'muted'),
      button('Reveal without voting', () => choose('skipped')),
    );
    voting.append(skip);
    root.append(voting);
    return root;
  }
  function revealed(taste) {
    const { pair } = taste;
    if (!pair?.vote) return null;
    const choice = pair.vote.choice;
    const verdict =
      choice === 'skipped'
        ? 'You revealed the clips without voting.'
        : choice === 'neither'
          ? 'You preferred neither clip.'
          : 'You preferred clip ' +
            choice +
            ' · ' +
            (sideName[pair.vote.sides?.[choice]] ||
              pair.vote.preferred ||
              'Recorded preference') +
            '.';
    const replay = el('details', null, 'taste-reveal');
    replay.append(
      el('summary', 'Replay the revealed clips'),
      p(pair.task, 'muted'),
      pairVideos(taste, true),
    );
    return section('Blind replay result', p(verdict, 'vote-result'), replay);
  }
  function rating(taste) {
    if (!taste.eligible || (taste.pair && !taste.pair.vote)) return null;
    const saved = taste.rating;
    const panel = group('stack');
    if (saved) {
      const text = 'Your rating · ' + saved.score + ' of 5';
      panel.append(
        p(text, 'taste-saved'),
        ...(saved.reason ? [p(saved.reason)] : []),
      );
      if (saved.score >= 4)
        panel.append(p('Recommended decision · Keep', 'taste-recommendation'));
    }
    const review = el(saved ? 'details' : 'div', null, 'taste-rating');
    if (saved) review.append(el('summary', 'Edit rating'));
    const form = el('fieldset', null, 'rating-scale');
    form.append(el('legend', 'How useful is this candidate?'));
    const numbers = group('rating-options');
    const values = [];
    for (let score = 1; score <= 5; score++) {
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'candidate-taste-rating';
      radio.value = String(score);
      radio.checked = saved?.score === score;
      const choice = el('label');
      choice.append(radio, el('span', score));
      numbers.append(choice);
      values.push(radio);
    }
    form.append(numbers, p('1 = poor fit · 5 = worth keeping', 'muted'));
    const reason = field('Reason (optional)', 'textarea', {
      rows: 2,
      value: saved?.reason || '',
    });
    reason.input.maxLength = 2000;
    const submit = button('Save rating', async () => {
      const score = Number(values.find((control) => control.checked)?.value);
      if (!Number.isInteger(score) || score < 1 || score > 5)
        throw new Error('Choose a rating from 1 to 5.');
      const text = reason.input.value.trim();
      const current = await save(
        'rate_taste',
        {
          runId: taste.runId,
          headSha: taste.headSha,
          score,
          ...(text ? { reason: text } : {}),
        },
        (next) =>
          next.headSha === taste.headSha &&
          next.rating?.score === score &&
          (next.rating.reason || '') === text,
      );
      if (!current) return;
      await refresh();
      note('Taste rating saved.');
    });
    review.append(form, reason.holder, row(submit));
    panel.append(review);
    return section('Taste rating', panel);
  }
  return { buildOptions, providerPicker, blind, revealed, rating };
};
