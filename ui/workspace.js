(() => {
  'use strict';
  const bridge = window.droppedBridge;
  const main = document.querySelector('#main');
  const status = document.querySelector('#status');
  const state = {
    page: 'workspace',
    caseId: null,
    ideaId: null,
    runId: null,
    metric: null,
    renderId: 0,
    ready: false,
  };
  const mergedHeads = new Set();
  const activeDecisionRequests = new Set();
  let ownerGrant = null;
  let grantUntil = 0;
  let unlocking = false;

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  }
  function group(cls, ...nodes) {
    const node = el('div', null, cls);
    node.append(...nodes.filter(Boolean));
    return node;
  }
  const p = (value, cls) => el('p', value, cls);
  const h = (level, value) => el('h' + level, value);
  const row = (...nodes) => group('row', ...nodes);
  const section = (title, ...children) =>
    group('section', h(2, title), ...children);
  const card = (...children) => group('card', ...children);
  const empty = (title, desc, ...links) =>
    group('empty', h(2, title), p(desc), row(...links));
  const labelState = (text) => String(text || '').replaceAll('_', ' ');
  const short = (sha) => sha?.slice(0, 10) || '—';
  function note(message = '', error = false) {
    status.textContent = message;
    status.className = error ? 'error' : '';
  }
  function button(label, work, cls) {
    const btn = el('button', label, cls);
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      note();
      try {
        await work();
      } catch (err) {
        note(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
    return btn;
  }
  function field(label, type = 'text', opts = {}) {
    const holder = el('label', label, 'field');
    const input = el(type === 'textarea' ? 'textarea' : 'input');
    if (type === 'textarea') input.rows = opts.rows || 3;
    else input.type = type;
    input.value = opts.value ?? '';
    if (opts.placeholder) input.placeholder = opts.placeholder;
    if (opts.required) input.required = true;
    holder.append(input);
    return { holder, input };
  }
  function safeUrl(value) {
    try {
      const u = new URL(value);
      return u.protocol === 'https:' && !u.username && !u.password
        ? u.href
        : null;
    } catch {
      return null;
    }
  }
  function link(label, url) {
    const safe = safeUrl(url);
    if (!safe) return null;
    const a = el('a', label);
    a.href = safe;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.addEventListener('click', (event) => {
      if (!state.links) return;
      event.preventDefault();
      bridge
        .request('ui/open-link', { url: safe })
        .then((result) => {
          if (result?.isError) note('ChatGPT could not open this link.', true);
        })
        .catch((err) => note(err.message, true));
    });
    return a;
  }
  function code(value) {
    return el(
      'pre',
      typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    );
  }
  async function chat(prompt) {
    const msg = { role: 'user', content: [{ type: 'text', text: prompt }] };
    if (!state.message) {
      note('Use this prompt in the conversation: ' + prompt);
      return;
    }
    const result = await bridge.request('ui/message', msg);
    if (result?.isError)
      throw new Error(
        'ChatGPT could not open this prompt. Paste it in the conversation: ' +
          prompt,
      );
    note('Sent to this conversation.');
  }
  function remember() {
    if (state.ready) bridge.saveNavigation?.({
      view:state.page, project:state.project, ideaId:state.ideaId, runId:state.runId,
      caseId:state.caseId, metricId:state.metric,
    });
  }
  async function go(page, ideaId = state.ideaId, runId = state.runId, caseId, metricId) {
    if (page === 'benchmark' && runId) page = 'experiment';
    if (runId !== state.runId) {
      state.caseId = null;
      state.metric = null;
    }
    if (caseId !== undefined) state.caseId = caseId;
    if (metricId !== undefined) state.metric = metricId;
    state.page = page;
    state.ideaId = ideaId;
    state.runId = runId;
    note();
    document.querySelector('#view-menu').open = false;
    remember();
    await refresh();
  }
  function pickIdea(idea, view = 'idea') {
    return go(view, idea.id, null);
  }
  function action(label, prompt, cls) {
    return button(label, () => chat(prompt), cls);
  }
  async function ownerDialog() {
    if (state.local === false) return hostedOwnerDialog();
    if (unlocking) return false;
    unlocking = true;
    try {
      const start = await bridge.request('tools/call', {name: 'dropped_request_panel_access', arguments: {}});
      if (start?.isError) throw new Error(start.content?.[0]?.text || 'Could not request panel access.');
      const {requestId, claimKey, expires} = start?._meta || {};
      if (!/^[0-9A-F]{16}$/.test(requestId) || !claimKey) throw new Error('Open Dropped in a fresh local chat and try again.');
      return await new Promise((resolve) => {
        const dialog = el('dialog');
        const result = p('');
        result.setAttribute('role', 'status');
        const close = (ok) => { dialog.close(); dialog.remove(); resolve(ok); };
        const next = button('Continue', async () => {
          if (Date.now() >= expires) {
            close(false); note('Panel request expired. Choose the action again.', true); return;
          }
          try {
            const response = await bridge.request('tools/call', {
              name: 'dropped_claim_panel_access', arguments: {requestId, claimKey},
            });
            if (!dialog.isConnected) return;
            if (response?.isError) throw new Error(response.content?.[0]?.text || 'Could not confirm panel access.');
            if (response?._meta?.pending) { result.textContent = 'Waiting for confirmation in your terminal.'; return; }
            const meta = response?._meta;
            if (!meta?.droppedOwnerGrant || !meta.expires) throw new Error('Panel access was not granted.');
            ownerGrant = meta.droppedOwnerGrant;
            grantUntil = meta.expires;
            close(true);
          } catch (error) { result.textContent = error.message; }
        }, 'primary');
        const command = 'npm run approve-panel -- ' + requestId;
        const copy = navigator.clipboard?.writeText && button('Copy command', async () => {
          try { await navigator.clipboard.writeText(command); result.textContent = 'Command copied.'; }
          catch { result.textContent = 'Select and copy the command shown above.'; }
        });
        dialog.append(h(2, 'Confirm this panel on your computer'),
          p('In the Dropped runtime directory, run this command yourself. Confirm the matching request in your terminal, then choose Continue here.'),
          group('stack', code(command), copy),
          p('This request expires in five minutes. You can use owner controls for 30 minutes after approval.', 'muted'),
          row(next, button('Cancel', () => close(false))), result);
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(false); });
        document.body.append(dialog);
        dialog.showModal();
      });
    } catch (error) { note(error.message, true); return false; }
    finally { unlocking = false; }
  }
  function hostedOwnerDialog() {
    if (unlocking) return Promise.resolve(false);
    unlocking = true;
    return new Promise((resolve) => {
      const dialog = el('dialog');
      const title = h(2, 'Unlock owner controls');
      const codeField = field('Control code', 'password', { required: true });
      codeField.input.autocomplete = 'off';
      const result = el('p', '', 'error');
      result.setAttribute('role', 'status');
      let closed = false;
      const close = (value) => {
        if (closed) return;
        closed = true;
        codeField.input.value = '';
        dialog.close();
        dialog.remove();
        unlocking = false;
        resolve(value);
      };
      const unlock = el('button', 'Unlock', 'primary');
      unlock.type = 'submit';
      const form = el('form');
      form.append(
        title,
        p(
          'Use the code from your local server. Enter it only in this panel.',
          'muted',
        ),
        codeField.holder,
        row(
          unlock,
          button('Cancel', () => close(false)),
        ),
        result,
      );
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (unlock.disabled) return;
        unlock.disabled = true;
        const value = codeField.input.value;
        codeField.input.value = '';
        try {
          const response = await bridge.request('tools/call', {
            name: 'dropped_unlock_controls',
            arguments: { code: value },
          });
          if (closed) return;
          const token = response?._meta?.droppedOwnerGrant;
          if (response?.isError || typeof token !== 'string' || !token)
            throw new Error(
              'Code rejected. Check your control code and try again.',
            );
          ownerGrant = token;
          grantUntil = Date.now() + 30 * 60 * 1000;
          close(true);
        } catch (err) {
          result.textContent = err.message;
          unlock.disabled = false;
          codeField.input.focus();
        }
      });
      dialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        close(false);
      });
      dialog.append(form);
      document.body.append(dialog);
      dialog.showModal();
      codeField.input.focus();
    });
  }
  async function ownerCall(name, args, metadataOnly = false) {
    if ((!ownerGrant || Date.now() >= grantUntil) && !(await ownerDialog()))
      return null;
    try {
      if (metadataOnly) {
        const response = await bridge.request('tools/call', {name, arguments:{...args, ownerGrant}});
        if (response?.isError) throw new Error(response.content?.[0]?.text || 'Recording unavailable.');
        return response?._meta || {};
      }
      return await bridge.call(name, { ...args, ownerGrant });
    } catch (err) {
      if (/unlock|owner grant|owner control|approval code/i.test(err.message)) {
        ownerGrant = null;
        grantUntil = 0;
      }
      throw err;
    }
  }
  function ideaPicker(ideas, onPick) {
    if (!ideas.length)
      return empty(
        'Your inbox is empty',
        'Save a post, paper, tool, or your own note to get started.',
        button('Save an idea', () => go('inbox')),
      );
    const list = group('list');
    for (const idea of ideas) {
      const btn = button('', () => onPick(idea), 'item');
      btn.append(
        el('strong', idea.title),
        el(
          'small',
          [labelState(idea.state), idea.project].filter(Boolean).join(' · '),
        ),
      );
      list.append(btn);
    }
    return list;
  }
  async function getIdeas() {
    const res = await bridge.call('dropped_list_ideas');
    return res.ideas || [];
  }
  function fitCard(fit, showTitle = true) {
    const nodes = [];
    if (showTitle) nodes.push(h(2, fit.title));
    nodes.push(p(fit.repository + (fit.path ? ' / ' + fit.path : ''), 'meta'));
    if (fit.source === 'user_text') nodes.push(p('User-supplied text', 'tag'));
    if (fit.source === 'x_embed') nodes.push(p('Public X excerpt', 'tag'));
    if (fit.sourceQuote) nodes.push(el('blockquote', fit.sourceQuote, 'quote'));
    if (fit.reason) nodes.push(p(fit.reason));
    if (fit.test)
      nodes.push(group('stack', h(3, 'Smallest test'), p(fit.test)));
    if (fit.repoQuote) {
      const evidence = el('details');
      evidence.append(el('summary', 'Project evidence'), code(fit.repoQuote));
      if (fit.baseSha)
        evidence.append(p('Pinned revision ' + short(fit.baseSha), 'muted'));
      nodes.push(evidence);
    }
    if (fit.score != null) {
      const score = el('details');
      score.append(el('summary', 'Fit score ' + fit.score));
      for (const [name, value] of Object.entries(fit.breakdown || {}))
        score.append(
          p(name.replace(/([a-z])([A-Z])/g, '$1 $2') + ' · ' + value, 'muted'),
        );
      nodes.push(score);
    }
    if (fit.url || fit.repoUrl)
      nodes.push(
        row(link('Source', fit.url), link('Pinned file', fit.repoUrl)),
      );
    return card(...nodes);
  }
  async function answer() {
    const { fits = [] } = await bridge.call(
      'dropped_shortlist',
      state.project ? { project: state.project } : {},
    );
    const project = field('Filter by project', 'text', {
      value: state.project || '',
      placeholder: 'owner/repository',
    });
    const controls = el('details');
    controls.append(
      el('summary', state.project || 'All selected projects'),
      group(
        'stack',
        project.holder,
        row(
          button('Apply', async () => {
            state.project = project.input.value.trim();
            await refresh();
          }),
        ),
      ),
    );
    const nodes = [h(1, 'Worth trying today'), controls];
    if (!fits.length)
      nodes.push(
        empty(
          'No verified match yet',
          'Ask dropped. to compare your saved ideas with the projects you selected.',
          action(
            'Check my ideas',
            'Use dropped. to rank up to three saved ideas worth trying on ' +
              (state.project || 'my selected projects') +
              '. Verify source and repository evidence.',
            'primary',
          ),
          button('Browse inbox', () => go('inbox')),
        ),
      );
    for (const fit of fits.slice(0, 3)) {
      const container = fitCard(fit);
      const revisit = field('Revisit date', 'date');
      const revisiting = el('details');
      revisiting.append(
        el('summary', 'Revisit later'),
        row(
          revisit.holder,
          button('Defer idea', async () => {
            if (!revisit.input.value) throw new Error('Choose a revisit date.');
            if (
              await ownerCall('dropped_triage', {
                ideaId: fit.ideaId,
                action: 'later',
                until: new Date(
                  revisit.input.value + 'T12:00:00',
                ).toISOString(),
              })
            )
              await refresh();
          }),
        ),
      );
      container.append(
        row(
          button(
            'Try this',
            async () => {
              if (
                await ownerCall('dropped_triage', {
                  ideaId: fit.ideaId,
                  action: 'try',
                })
              )
                await go('idea', fit.ideaId, null);
            },
            'primary',
          ),
          button('Open idea', () => go('idea', fit.ideaId, null)),
          button('Reject', async () => {
            if (
              await ownerCall('dropped_triage', {
                ideaId: fit.ideaId,
                action: 'reject',
              })
            )
              await refresh();
          }),
        ),
        revisiting,
      );
      nodes.push(container);
    }
    return group('stack', ...nodes);
  }
  async function inbox() {
    const ideas = await getIdeas();
    const url = field('Source link', 'url', { placeholder: 'https://…' });
    const ideaText = field('Note or source text', 'textarea', { rows: 2 });
    const project = field('Project (optional)', 'text');
    const add = el('details');
    add.open = ideas.length === 0;
    add.className = 'card';
    const save = button(
      'Save idea',
      async () => {
        if (!url.input.value.trim() && !ideaText.input.value.trim())
          throw new Error('Enter a source link or a note.');
        if (url.input.value && !url.input.reportValidity()) return;
        const args = {};
        if (project.input.value.trim())
          args.project = project.input.value.trim();
        if (url.input.value.trim()) args.url = url.input.value.trim();
        if (ideaText.input.value.trim())
          args.text = ideaText.input.value.trim();
        await bridge.call('dropped_save_idea', args);
        await go('inbox');
        note('Saved to your inbox.');
      },
      'primary',
    );
    add.append(
      el('summary', 'Save an idea'),
      group('stack', url.holder, ideaText.holder, project.holder, row(save)),
    );
    const filter = field('Search saved ideas', 'search', {
      placeholder: 'Title, project, or source…',
    });
    const list = group('list');
    function showList() {
      const q = filter.input.value.trim().toLowerCase();
      const matches = ideas.filter((i) =>
        [i.title, i.project, i.url].some((t) => t?.toLowerCase().includes(q)),
      );
      list.replaceChildren(
        matches.length
          ? ideaPicker(matches, pickIdea)
          : p(
              q ? 'No matching ideas.' : 'Your saved ideas will appear here.',
              'muted',
            ),
      );
    }
    filter.input.addEventListener('input', showList);
    showList();
    return group(
      'stack',
      h(1, 'My drops'),
      add,
      ideas.length ? filter.holder : null,
      list,
      ideas.length ? null : row(button('Open JevZero demo', () => go('publicDemo', null, null, 'signature-at-cutoff'))),
    );
  }
  async function briefCard(brief, idea) {
    if (!brief)
      return section(
        'Experiment brief',
        p('Discuss the change and agree on a test before building.'),
        action(
          'Draft in chat',
          'Use dropped. to draft an experiment brief for idea ' +
            idea.id +
            '. Agree on constraints, metric, and win condition with me.',
        ),
      );
    const parts = [
      p(
        'Version ' +
          brief.version +
          ' · ' +
          (brief.repository || 'Standalone proof of concept'),
        'meta',
      ),
      h(3, 'Proposed change'),
      p(brief.change),
    ];
    for (const [label, value] of [
      ['Constraints', brief.constraints],
      ['Test', brief.test],
      ['Proposed metric', brief.metric],
      ['Your win condition', brief.win],
    ]) {
      if (value)
        parts.push(
          h(3, label),
          p(Array.isArray(value) ? value.join(', ') : value),
        );
    }
    if (brief.baseSha)
      parts.push(p('Baseline ' + short(brief.baseSha), 'muted'));
    const plan = brief.benchmarkPlan;
    if (plan) {
      const primary = plan.metrics?.find((m) => m.id === plan.primaryMetric);
      parts.push(
        h(3, 'Registered benchmark'),
        p(
          plan.id +
            ' · v' +
            plan.version +
            ' · ' +
            plan.caseCount +
            ' fixed cases',
          'meta',
        ),
        p(
          'Scored metric: ' +
            (primary?.label || plan.primaryMetric) +
            (primary?.unit ? ' (' + primary.unit + ')' : ''),
        ),
        p(
          typeof plan.criterion === 'string'
            ? plan.criterion
            : JSON.stringify(plan.criterion),
        ),
        p(
          'Threshold: ' +
            display(plan.target) +
            (primary?.direction
              ? ' · ' +
                (primary.direction === 'lower'
                  ? 'Lower is better'
                  : 'Higher is better')
              : ''),
        ),
      );
    } else {
      parts.push(
        p(
          'Configure a real project test and save a fresh brief to enable Build.',
          'muted',
        ),
      );
    }
    const providers=plan ? taste.providerPicker(await taste.buildOptions()) : null;
    if (providers) parts.push(providers.element);
    const approve = button(
      'Approve build · v' + brief.version,
      async () => {
        const buildProvider=providers?.selected();
        if(!buildProvider) throw new Error('Choose an available provider before approving this build.');
        const result = await ownerCall('dropped_approve_build', {
          buildProvider,
          ideaId: idea.id,
          version: brief.version,
        });
        if (!result) return;
        const run = result.run || result;
        await go('benchmark', idea.id, run.id || null);
        note('Build approved.');
      },
      'primary',
    );
    parts.push(
      row(
        plan ? approve : null,
        action(
          'Revise in chat',
          'Revise the experiment brief for idea ' + idea.id + ' with me.',
        ),
      ),
    );
    return section('Experiment brief', card(...parts));
  }
  function runList(runs, ideaId) {
    if (!runs?.length) return p('No build runs yet.', 'muted');
    return group(
      'list',
      ...runs.map((run) =>
        button(
          (run.repo || 'Proof of concept') +
            ' · ' +
            labelState(run.status) +
            ' · ' +
            (run.blindPending ? 'Blind replay' : short(run.headSha || run.baseSha)),
          () => go('benchmark', ideaId, run.id),
          'item',
        ),
      ),
    );
  }
  async function ideaView() {
    if (!state.ideaId)
      return group(
        'stack',
        h(1, 'Choose an idea'),
        ideaPicker(await getIdeas(), pickIdea),
      );
    const data = await bridge.call('dropped_get_idea', {
      ideaId: state.ideaId,
    });
    const idea = data.idea;
    const source = link('Open source', idea.url);
    const triage = async (actionName, until) => {
      const result = await ownerCall('dropped_triage', {
        ideaId: idea.id,
        action: actionName,
        ...(until ? { until } : {}),
      });
      if (result) await go('idea', idea.id);
    };
    const later = field('Revisit date', 'date');
    const project = field('Project (optional)', 'text', {
      value: idea.project || '',
    });
    const discussion = field('Discussion note', 'textarea', { rows: 2 });
    const addNote = button('Save discussion note', async () => {
      if (!discussion.input.value.trim()) throw new Error('Enter a note.');
      await bridge.call('dropped_note', {
        ideaId: idea.id,
        note: discussion.input.value.trim(),
      });
      await go('idea', idea.id);
      note('Discussion note saved.');
    });
    const saveProject = button('Update project', async () => {
      const value = project.input.value.trim();
      await bridge.call('dropped_assign_project', {
        ideaId: idea.id,
        ...(value ? { project: value } : {}),
      });
      await go('idea', idea.id);
      note('Project updated.');
    });
    const notes = data.notes || idea.notes || [];
    const context = [labelState(idea.state), idea.project, idea.source === 'x_embed' ? 'Public X excerpt' : idea.source]
      .filter(Boolean)
      .join(' · ');
    const evidenceSection = data.fits?.length
      ? section('Verified fit', fitCard(data.fits[0], false))
      : null;
    const excerpt = el('details');
    excerpt.append(
      el('summary', 'Saved text'),
      p(idea.text || 'Source text is unavailable.'),
    );
    return group(
      'stack',
      h(1, idea.title),
      p(context, 'meta'),
      row(
        source,
        button('Other ideas', () => go('idea', null, null)),
      ),
      excerpt,
      evidenceSection,
      section('Project', project.holder, row(saveProject)),
      section(
        'Discussion',
        ...notes.map((n) => p(typeof n === 'string' ? n : n.note || n.text)),
        discussion.holder,
        row(addNote),
      ),
      row(
        action(
          'Discuss in chat',
          'I want to discuss saved idea ' +
            idea.id +
            ' and validate its assumptions.',
          'primary',
        ),
      ),
      section(
        'Triage',
        row(
          button('Try', () => triage('try')),
          button('Reject idea', () => triage('reject')),
          button('Restore', () => triage('restore')),
        ),
        row(
          later.holder,
          button('Save for later', () => {
            if (!later.input.value) throw new Error('Choose a revisit date.');
            return triage(
              'later',
              new Date(later.input.value + 'T12:00:00').toISOString(),
            );
          }),
        ),
      ),
      await briefCard(data.brief, idea),
      section('Build runs', runList(data.runs, idea.id)),
    );
  }
  function display(value) {
    return value == null
      ? '—'
      : typeof value === 'number'
        ? Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(
            value,
          )
        : String(value);
  }
  function canonical(x) {
    if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
    if (x && typeof x === 'object')
      return (
        '{' +
        Object.keys(x)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + canonical(x[k]))
          .join(',') +
        '}'
      );
    return JSON.stringify(x);
  }
  function localVideo(run, capture) {
    return clipPlayer({
      label:'Watch local recording',
      description:'Reviewed recording of the measured revision',
      media:capture,
      readChunk:offset=>ownerCall('read_local_capture',{runId:run.id,revision:run.headSha,digest:capture.sha256,offset},true),
    });
  }
  function clipPlayer({label,description,media,readChunk}) {
    const container = group('stack');
    const feedback = p('', 'muted');
    feedback.setAttribute('role', 'status');
    container.append(button(label, async () => {
      const total = media.byteLength;
      if (!Number.isSafeInteger(total) || total < 1 || total > 64 * 1024 * 1024)
        throw new Error('Invalid local recording size.');
      feedback.textContent = 'Opening recording…';
      try {
        const parts = [];
        let received = 0;
        while (received < total && container.isConnected) {
          const result = await readChunk(received);
          if (!result) return;
          const encoded = result.droppedVideoChunk;
          if (typeof encoded !== 'string' || encoded.length > 262144) throw new Error('Invalid recording chunk.');
          const decoded = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
          if (decoded.length !== Math.min(192 * 1024, total - received)) throw new Error('Incomplete recording.');
          parts.push(decoded);
          received += decoded.length;
        }
        if (!container.isConnected) return;
        const video = document.createElement('video');
        video.controls = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.setAttribute('aria-label', description);
        video.style.cssText = 'width:100%;max-height:70vh;border-radius:8px';
        const objectUrl = URL.createObjectURL(new Blob(parts, {type:media.mimeType || 'video/mp4'}));
        video.src = objectUrl;
        const dispose = () => {
          video.pause(); video.removeAttribute('src'); video.load();
          URL.revokeObjectURL(objectUrl);
          observer.disconnect();
          window.removeEventListener('pagehide', dispose);
        };
        const observer = new MutationObserver(() => { if (!video.isConnected) dispose(); });
        observer.observe(main, {childList:true,subtree:true});
        window.addEventListener('pagehide', dispose, {once:true});
        container.replaceChildren(video);
      } finally {
        feedback.textContent = '';
      }
    }, 'primary'), feedback);
    return container;
  }
  async function benchmark() {
    if (!state.ideaId && !state.runId)
      return group(
        'stack',
        h(1, 'Benchmark'),
        p('Choose an idea to see its build runs.'),
        ideaPicker(await getIdeas(), (i) => pickIdea(i, 'benchmark')),
      );
    if (!state.runId) {
      const { runs = [] } = await bridge.call('list_idea_runs', {
        ideaId: state.ideaId,
      });
      return group(
        'stack',
        h(1, 'Build runs'),
        runList(runs, state.ideaId),
        button('Open idea', () => go('idea', state.ideaId)),
      );
    }
    const rendering = state.renderId;
    const runId=state.runId;
    const tasteReview=await bridge.call('get_taste_review',{runId});
    if(rendering !== state.renderId) return group('stack');
    if(tasteReview.pair && !tasteReview.pair.vote) return taste.blind(tasteReview);
    const run = await bridge.call('get_run', { runId });
    const [measurements, history] = await Promise.all([
      bridge.call('get_benchmark', { runId: run.id }),
      bridge.call('dropped_get_idea', { ideaId: run.ideaId }),
    ]);
    if (rendering !== state.renderId) return group('stack');
    const decision = history.runs?.find((item) => item.id === run.id)?.decision;
    const result = measurements.results;
    const capture = measurements.capture || run.capture;
    const prLink = link('Open pull request', run.pr?.url);
    const parts = [
      review.experimentHeader(run, history),
      taste.revealed(tasteReview),
      row(prLink,button('Other runs', () => go('benchmark', run.ideaId, null))),
    ];
    if (run.error) parts.push(p(run.error, 'error'));
    if (run.status === 'failed')
      parts.push(
        button('Retry this run', async () => {
          if (await ownerCall('retry_run', { runId: run.id })) await refresh();
        }),
      );
    const measured = result?.caseCount > 0 && result.metrics?.some(metric => Number.isFinite(metric.candidate));
    if (!measured) {
      const failed=run.status==='failed';
      parts.push(empty(
        failed ? 'No completed benchmark' : 'Waiting for evidence',
        failed ? 'No scores are available for this run.' : 'Refresh after the build worker has measured this run.',
        button('Refresh run', refresh),
      ));
      if (result?.outcome) parts.push(p('Recorded outcome · '+labelState(result.outcome),'muted'));
      return group('experiment-screen', ...parts);
    }
    parts.push(review.measurements(run, result));
    const recordingPlayer = review.capturePlayer(run,capture);
    const evidenceNotes = [
      recordingPlayer ||
        p(
          capture?.instructions ||
            'A recording has not been attached to this run.',
          'muted',
        ),
    ];
    if (!recordingPlayer && run.headSha) {
      const recording = field('Reviewed recording URL', 'url', {
        placeholder: 'https://…',
      });
      evidenceNotes.push(
        recording.holder,
        button('Attach recording for ' + short(run.headSha), async () => {
          if (!safeUrl(recording.input.value))
            throw new Error('Enter an HTTPS recording URL.');
          if (
            await ownerCall('attach_capture', {
              runId: run.id,
              revision: run.headSha,
              url: recording.input.value,
            })
          )
            await refresh();
        }),
      );
    }
    parts.push(section('Capture evidence', ...evidenceNotes));
    if (run.status!=='review') return group('experiment-screen', ...parts);
    parts.push(taste.rating(tasteReview));
    const key=run.id+'@'+run.headSha;
    function decisionButton(title,work,cls) {
      return button(title,async()=>{
        if(activeDecisionRequests.has(key)) throw new Error('Wait for the current PR decision to finish.');
        activeDecisionRequests.add(key);
        try {await work();} finally {activeDecisionRequests.delete(key);}
      },cls);
    }
    const reason = field('Decision note', 'textarea', { rows: 2 });
    const decide = async (decision) => {
      if (!reason.input.value.trim())
        throw new Error('Add a short reason for this decision.');
      if (
        await ownerCall('dropped_decide', {
          runId: run.id,
          decision,
          expectedHead:run.headSha,
          reason: reason.input.value.trim(),
        })
      ) {
        await refresh();
        note('Saved your ' + decision + ' decision.');
      }
    };
    parts.push(
      section(
        'Your decision',
        decision
          ? p('Saved ' + decision.decision + ' · ' + decision.reason, 'tag')
          : null,
        reason.holder,
        row(
          decisionButton('Keep', () => decide('keep'), 'primary'),
          decisionButton('Drop', () => decide('drop')),
          run.pr && !decision ? button('Leave draft open', async()=>{
            await go('workspace');
            note('Draft left open. No decision was saved.');
          }) : null,
        ),
      ),
    );
    const hasKeep=decision?.decision==='keep' && decision.testedHead===run.headSha;
    const actualPR=Number.isSafeInteger(run.pr?.number) && run.pr.number>0 && run.pr.state==='open' &&
      run.pr.headSha===run.headSha && run.pr.baseSha===run.baseSha && run.pr.repository===run.repo;
    const canCombine=!hasKeep && actualPR && tasteReview.rating?.score>=4 && tasteReview.headSha===run.headSha;
    if (run.pr?.merged || mergedHeads.has(key)) {
      parts.push(p('Merged PR #'+run.pr.number+' · '+short(run.headSha),'tag'));
    } else if (run.pr && run.headSha && (hasKeep || canCombine)) {
      const confirm=el('input');
      confirm.type='checkbox';
      const target=(run.repo||'Pull request')+' #'+run.pr.number+' at '+short(run.headSha);
      const label=el('label',null,'check');
      label.append(confirm,document.createTextNode('I reviewed '+target+' and approve merging this revision.'));
      const command=canCombine ? 'Keep & merge' : 'Merge reviewed PR';
      const submit=decisionButton(command,async()=>{
        if (!confirm.checked) throw new Error('Confirm the reviewed PR and revision first.');
        confirm.checked=false;
        const args={runId:run.id,headSha:run.headSha};
        if (canCombine) {
          const reasonText=reason.input.value.trim() || tasteReview.rating.reason ||
            'Rated this candidate '+tasteReview.rating.score+' of 5 and approved keeping it.';
          try {
            const saved=await ownerCall('dropped_decide',{
              runId:run.id,decision:'keep',expectedHead:run.headSha,reason:reasonText,
            });
            if(!saved) return;
          } catch (error) {
            let savedKeep=false;
            try {
              const latest=await bridge.call('dropped_get_idea',{ideaId:run.ideaId});
              const stored=latest.runs?.find(item=>item.id===run.id)?.decision;
              savedKeep=stored?.decision==='keep' && stored.testedHead===run.headSha;
            } catch { /* The owner can reload the decision independently. */ }
            await refresh();
            note((savedKeep?'Keep is saved.':'Check the saved decision.')+' No merge was requested. '+error.message,true);
            return;
          }
        }
        try {
          const response=await ownerCall('dropped_merge',args);
          if(response?.merged) mergedHeads.add(key);
          await refresh();
          note(response?.merged ? 'Merged '+target+'.' :
            response ? 'Keep is saved. Check the current pull request status.' : 'Keep is saved. Merge confirmation was cancelled.');
        } catch(error) {
          await refresh();
          note('Keep is saved. Check GitHub before retrying. The PR may have been marked ready or merged. '+error.message,true);
        }
      });
      parts.push(section(command,
        canCombine?p('Your '+tasteReview.rating.score+'/5 rating recommends Keep. Confirming saves Keep and asks GitHub to merge this tested revision.'):null,
        label,row(submit)));
    }
    return group('experiment-screen', ...parts);
  }
  async function setup() {
    const [providers, policy, options] = await Promise.all([
      bridge.call('provider_status'),
      bridge.call('dropped_policy'),
      taste.buildOptions(),
    ]);
    const parts = [
      h(1, 'Workspace setup'),
      p(
        'Save a link, choose where to look for ideas, then select the projects you want to improve.',
      ),
    ];
    parts.push(
      section(
        '1. Save an idea',
        row(
          button('Open inbox', () => go('inbox')),
          action(
            'Get guided setup',
            'Guide me through the dropped. setup skill one step at a time.',
          ),
        ),
      ),
    );
    function providerCard(provider) {
      const isGit = provider === 'github';
      const account = providers[provider] || {};
      const title = isGit ? 'GitHub repositories' : 'X bookmark folders';
      const connection = el('div', null, 'stack');
      const selections = el('div', null, 'stack');
      const options = async () => {
        const res = await bridge.call(
          isGit ? 'list_github_repos' : 'list_x_folders',
        );
        const choices = (isGit ? res.repositories : res.folders) || [];
        const checks = group('choice-list');
        const inputs = new Map();
        for (const item of choices) {
          const check = el('input');
          check.type = 'checkbox';
          check.checked = !!item.selected;
          inputs.set(item.id, check);
          const label = el('label', null, 'check');
          label.append(
            check,
            document.createTextNode(isGit ? item.fullName : item.name),
          );
          checks.append(label);
        }
        const notices = p('', 'muted');
        const count = () =>
          Array.from(inputs.values()).filter((input) => input.checked).length;
        const update = () => {
          notices.textContent =
            count() + ' selected' + (isGit ? ' · Maximum 50 per run' : '');
        };
        checks.addEventListener('change', update);
        update();
        const all = button('Select all', () => {
          if (isGit && choices.length > 50)
            throw new Error('Choose up to 50 repositories.');
          inputs.forEach((input) => (input.checked = true));
          update();
        });
        const save = button(
          'Save selection',
          async () => {
            const ids = [...inputs]
              .filter(([, input]) => input.checked)
              .map(([id]) => id);
            if (isGit && ids.length > 50)
              throw new Error('Choose up to 50 repositories.');
            if (
              await ownerCall(
                isGit ? 'select_github_repos' : 'select_x_folders',
                { ids },
              )
            ) {
              await refresh();
              note('Selection saved.');
            }
          },
          'primary',
        );
        selections.replaceChildren(
          choices.length
            ? checks
            : p('No options are available on this account.', 'muted'),
          notices,
          row(all, save),
        );
      };
      if (account.connected) {
        connection.append(
          p(
            [account.account, account.selected + ' selected']
              .filter(Boolean)
              .join(' · '),
            'meta',
          ),
          row(
            button(isGit ? 'Choose repositories' : 'Choose folders', options),
            button('Disconnect', async () => {
              const sure = button('Confirm disconnect', async () => {
                if (await ownerCall('disconnect_provider', { provider })) {
                  await refresh();
                  note('Account disconnected.');
                }
              });
              selections.replaceChildren(
                p(
                  'Disconnect this ' +
                    (isGit ? 'GitHub' : 'X') +
                    ' account and clear its selection?',
                ),
                row(
                  sure,
                  button('Cancel', () => selections.replaceChildren()),
                ),
              );
            }),
          ),
        );
        if (!isGit)
          connection.append(
            button('Import chosen folders', async () => {
              const result = await bridge.call('sync_x_bookmarks');
              note(
                'Imported ' +
                  result.added +
                  ' · Updated ' +
                  (result.updated || 0) +
                  ' · Skipped ' +
                  result.skipped +
                  ' · Unavailable ' +
                  result.unavailable +
                  '.',
              );
            }),
          );
      } else if (!isGit && account.developerSetup && !account.developerSetup.configured) {
        const { callbackUrl, consoleUrl } = account.developerSetup;
        connection.append(
          p('Enable OAuth 2.0 user authentication for your app in the X Developer Console. Register this exact callback URL.'),
          code(callbackUrl),
          link('Open X Developer Console', consoleUrl),
          p('In your Dropped checkout or the ZIP’s runtime folder, run this command in a private terminal to enter your app credentials.'),
          code('npm run setup:x'),
          button('Refresh X setup', refresh),
        );
      } else {
        if (!isGit && account.developerSetup) connection.append(
          p('Keep the callback listener running with npm start while you authorize X.'),
          code(account.developerSetup.callbackUrl),
        );
        const offline = el('input');
        offline.type = 'checkbox';
        const background = el('label', null, 'check');
        background.append(
          offline,
          document.createTextNode('Also request background access for X sync.'),
        );
        if (!isGit) connection.append(background);
        connection.append(
          button('Connect ' + (isGit ? 'GitHub' : 'X'), async () => {
            const result = await ownerCall(
              'connect_provider',
              isGit ? { provider } : { provider, offline: offline.checked },
            );
            if (!result) return;
            connection.replaceChildren(
              p(
                'Complete authorization with the provider, then refresh this panel.',
                'muted',
              ),
              row(
                link('Authorize account', result.authorizationUrl),
                link('Install GitHub App', result.installationUrl),
                button('Refresh', refresh),
              ),
            );
          }),
        );
      }
      return card(h(3, title), connection, selections);
    }
    parts.push(
      section(
        '2. Choose your sources and projects',
        group('stack', providerCard('x'), providerCard('github')),
      ),
    );
    const auto = el('input');
    auto.type = 'checkbox';
    auto.checked = !!policy.enabled;
    const opt = el('label', null, 'check');
    opt.append(
      auto,
      document.createTextNode(
        'Allow qualifying ideas to create candidate PRs.',
      ),
    );
    const timezone = field('Automation timezone', 'text', {
      value:
        policy.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    const threshold = field('Minimum verified fit score', 'number', {
      value: policy.threshold ?? 85,
    });
    threshold.input.min = '0';
    threshold.input.max = '100';
    threshold.input.step = '1';
    const repositories = field(
      'Eligible selected repositories, one full name per line',
      'textarea',
      { value: (policy.repositories || []).join('\n') },
    );
    const automatic=taste.providerPicker(options,{automatic:true,saved:policy.buildProvider});
    automatic.element.hidden=!auto.checked;
    auto.addEventListener('change',()=>{automatic.element.hidden=!auto.checked;});
    const savePolicy = button('Save build policy', async () => {
      const buildProvider=auto.checked ? automatic.selected() : policy.buildProvider;
      if(auto.checked && !buildProvider)throw new Error('Choose an available provider for automatic builds.');
      const score = Number(threshold.input.value);
      if (
        !threshold.input.value ||
        !Number.isInteger(score) ||
        score < 0 ||
        score > 100
      )
        throw new Error('Enter a score from 0 to 100.');
      const repos = [
        ...new Set(repositories.input.value.split(/\s+/).filter(Boolean)),
      ];
      if (!timezone.input.value.trim()) throw new Error('Enter a timezone.');
      if (auto.checked && !repos.length)
        throw new Error('Choose at least one repository for hands-off builds.');
      if (
        await ownerCall('dropped_set_policy', {
          enabled: auto.checked,
          ...(buildProvider ? {buildProvider} : {}),
          threshold: score,
          repositories: repos,
          timezone: timezone.input.value.trim(),
        })
      ) {
        await refresh();
        note('Build policy saved.');
      }
    });
    parts.push(
      section(
        '3. Decide when builds may start',
        group(
          'stack',
          opt,
          automatic.element,
          threshold.holder,
          repositories.holder,
          timezone.holder,
          row(savePolicy),
        ),
      ),
      section(
        'Morning check',
        p(
          state.local
            ? 'Schedule this local check while this computer and the desktop app are running.'
            : 'Run a recommendation now, or ask ChatGPT Work to set a daily time in your timezone.',
          'muted',
        ),
        row(
          action(
            'Run morning check',
            'Use dropped. for my morning check and tell me what is worth trying today.',
          ),
          action(
            'Set a schedule',
            state.local
              ? 'Help me schedule my dropped. morning check in this local desktop workspace. Confirm my time and timezone, then show the next scheduled run.'
              : 'Help me schedule my dropped. morning check in ChatGPT Work. Confirm my time and timezone, then show the next scheduled run.',
          ),
        ),
      ),
    );
    if (ownerGrant && Date.now() < grantUntil)
      parts.push(
        button('Lock owner controls', async () => {
          ownerGrant = null;
          grantUntil = 0;
          await refresh();
          note('Owner controls locked in this panel.');
        }),
      );
    return group('stack', ...parts);
  }
  const taste=window.droppedTaste({bridge,el,group,p,h,row,button,section,field,go,refresh,note,ownerCall,clipPlayer});
  const review = window.droppedReview({
    state,bridge,el,group,p,h,row,button,link,empty,code,go,refresh,action,localVideo,note,canonical,remember,display,
  });
  const renderers = { publicDemo:review.publicDemo, workspace:review.workspace, experiment:benchmark, answer, inbox, idea:ideaView, benchmark, setup };
  const pageTitles = {publicDemo:'JevZero demo',workspace:'Workspace',experiment:'Experiment',answer:'Recommendations',inbox:'My drops',idea:'Idea',benchmark:'Experiments',setup:'Setup'};
  let explicitRoute = false;
  function openRoute(data) {
    if (!data || !Object.hasOwn(renderers,data.view)) return;
    if (data.project !== undefined) state.project = data.project;
    return go(data.view, data.ideaId || null, data.runId || null, data.caseId, data.metricId);
  }
  async function refresh() {
    if (!state.ready) return;
    const version = ++state.renderId;
    main.setAttribute('aria-busy', 'true');
    document.querySelector('#location').textContent=pageTitles[state.page];
    for (const tab of document.querySelectorAll('[data-view]')) {
      if (tab.dataset.view === state.page)
        tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    try {
      const view = await renderers[state.page]();
      if (version === state.renderId) main.replaceChildren(view);
    } catch (err) {
      if (version === state.renderId)
        main.replaceChildren(
          h(1, 'Could not load ' + labelState(state.page)),
          p(err.message, 'error'),
          row(button('Try again', refresh)),
        );
    } finally {
      if (version === state.renderId) main.setAttribute('aria-busy', 'false');
    }
  }
  function hostContext(context = {}) {
    if (context.theme) document.documentElement.dataset.theme = context.theme;
    if (context.safeAreaInsets)
      for (const [k, v] of Object.entries(context.safeAreaInsets)) {
        if (
          ['top', 'right', 'bottom', 'left'].includes(k) &&
          Number.isFinite(v)
        )
          document.documentElement.style.setProperty(
            '--safe-' + k,
            Math.max(0, v) + 'px',
          );
      }
    const path = context['openai/deepLink']?.url;
    if (path?.startsWith('/') && !path.startsWith('//')) {
      const u = new URL(path, 'https://dropped.invalid');
      const page = u.pathname.slice(1);
      if (Object.hasOwn(renderers, page)) {
        explicitRoute = true;
        const param = (long,short) => u.searchParams.get(long) || u.searchParams.get(short) || undefined;
        void openRoute({view:page,ideaId:param('ideaId','idea'),runId:param('runId','run'),
          caseId:param('caseId','case'),metricId:param('metricId','metric'),project:u.searchParams.get('project') ?? undefined});
      }
    }
  }
  for (const tab of document.querySelectorAll('[data-view]'))
    tab.addEventListener('click', () => tab.dataset.view==='benchmark' ? go('benchmark',null,null) : go(tab.dataset.view));
  document.querySelector('#refresh').addEventListener('click', () => {
    note();
    void refresh();
  });
  bridge.on('ui/notifications/host-context-changed', hostContext);
  bridge.on('ui/notifications/tool-result', (result) => {
    const value = result?.structuredContent || {};
    if (!Object.hasOwn(renderers, value.view)) return;
    if (typeof value.local === 'boolean') state.local = value.local;
    const stored=bridge.readNavigation?.();
    const generic=value.view==='workspace' && !value.explicitView && !value.runId && !value.ideaId && !value.project;
    if (generic && (stored?.view || explicitRoute)) return;
    explicitRoute = true;
    void openRoute(value);
  });
  bridge
    .connect()
    .then(async (handshake) => {
      state.ready = true;
      state.links = !!handshake.hostCapabilities?.openLinks;
      state.message = !!handshake.hostCapabilities?.message?.text;
      if (!explicitRoute && !handshake.hostContext?.['openai/deepLink']?.url) {
        await openRoute(bridge.readNavigation?.());
      }
      hostContext(handshake.hostContext);
      await refresh();
      if (window.ResizeObserver) {
        let lastHeight = 0;
        new ResizeObserver(() => {
          const height = Math.ceil(
            document.querySelector('#shell').getBoundingClientRect().height,
          );
          if (height !== lastHeight) {
            lastHeight = height;
            bridge.notify('ui/notifications/size-changed', {
              width: document.documentElement.clientWidth,
              height,
            });
          }
        }).observe(document.querySelector('#shell'));
      }
    })
    .catch((err) => {
      main.setAttribute('aria-busy', 'false');
      main.replaceChildren(
        h(1, 'Open dropped. in ChatGPT'),
        p(err.message, 'muted'),
      );
    });
})();
