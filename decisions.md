# Dropped design decisions

## December 10, 2026 — One conversation, one build worker per experiment

The owner approved this architecture and the v1.0 build on December 10, 2026.

| Part of the session | Who does the work | What the next step receives |
| --- | --- | --- |
| Find, Judge, Discuss | ChatGPT uses the scout, fit, and discuss skills in the same conversation. MCP tools retrieve saved items, check quotes against sources, and verify repo references. | A versioned brief that captures the selected idea, the owner's reasoning, the test, and what counts as a win. |
| Build | One Codex worker owns each authorized experiment, including its branch for an existing project. It can delegate a narrow investigation within the job. | A candidate revision or standalone proof of concept, linked to the run and brief. |
| Prove | A benchmark runner executes the fixed test. ChatGPT explains the scores and one case where the outputs differ. Capture supplies a recording when available. | Measured results and supporting evidence. A standalone proof of concept gets an acceptance test. |
| Decide | The owner reviews the evidence, saves Keep or Drop, and separately authorizes any merge. | A decision attached to the tested revision and its evidence. |

**Why we chose it.** A user might pick the second-ranked idea because it helps them finish a workflow they already care about. Keeping the discussion in one conversation preserves that reasoning. One worker gives a single branch a clear owner. Using the same inputs and scoring code on both revisions makes the result inspectable. A separate agent at each step would add handoffs to a mostly sequential workflow.

**What must persist.** Both interactive and automatic runs use the same database. Before dispatch, record the idea, project, brief version, constraints, test and success criterion, authorization, run ID, and base revision where applicable. Attach the worker reference, status, results, recording, and PR as they become available. A later ChatGPT session can resume the job or choose the next outstanding idea from that history.

**Tradeoff to revisit.** The build handoff needs reliable status and retries. If auto mode regularly spends builds on weak fits, try an independent reviewer that looks for contrary repo evidence. Compare the weak fits it catches with the time and cost it adds before adopting it.

## December 10, 2026 — SQLite for the hackathon

Use one SQLite database on local disk for the first build. If we move the MCP server to a host, give it a persistent disk for the same database. This fits the single-server design and keeps setup simple. ChatGPT and Codex access saved ideas, brief versions, run status, decisions, and evidence references through MCP tools. For example, an automatic run can see that a PR is awaiting review and move to the next outstanding idea.

## December 10, 2026 — Ship the Dot integration in v1.1

v1.0 delivers the full Dropped workflow in ChatGPT, including the morning check and opt-in automatic builds. The hackathon demo can run entirely in ChatGPT. In v1.1 the owner can ping their Dot to read an experiment’s status and evidence or ask for the next eligible fit. The first acceptance test is a real, authorized lookup from the owner’s Dot against the same hosted MCP server.

This keeps the main demo independent of a connection that failed on previous projects. OpenAI documents shared permissions for supported plugins. We will verify that the owner’s Dot can call this private plugin in the intended workspace before relying on it for a recurring Dot report. [Dot plugin access](https://learn.chatgpt.com/docs/dots/computers-and-apps)

## December 10, 2026 — Demo an existing project the owner picks

The demo will apply one saved idea to one of the owner’s real projects. The owner will choose from candidates such as `jevzero`, `jispr_flow`, or a `poppy` project. The core plugin can be built before that choice. For the first end-to-end test, agree on the repo, one saved idea, and one repeatable case with an observable outcome. Reuse a case from the repo where possible.

## December 10, 2026 — Keep the first v1.0 build local

Run the MCP server, SQLite database, and build worker on the owner’s machine for development and the first real-project test. The owner will pick the repository and saved idea. This lets us test whether the recommendation and before/after evidence help make a real decision before choosing a host.

**Revisit hosting after the first end-to-end test, or earlier if we need the plugin in ChatGPT web or mobile, a demo other people can open, or a morning check while the computer is asleep.** At that point, choose a private HTTPS endpoint and persistent storage and verify the scheduled check with the laptop offline. Until then, morning checks can be requested locally while the machine is awake. “Ping my Dot” stays in v1.1.

## December 10, 2026 — Test how we review new user-facing features

When trying Dropped on additional repos, include a feature that introduces a user action the original app cannot perform. Agree on one observable task in the brief, such as opening a saved draft and restoring it after a restart. Run the same task on both revisions and record what the user can do on each. If the baseline cannot perform the action, report “Feature unavailable on baseline.” A test harness error leaves that case unmeasured.

For a change whose value depends on the experience, review a Capture video of the same task before and after. Use the checks to establish which behaviors work and the recording to judge the experience. The current worker requires a scored benchmark for an existing repo. After trials on real projects, decide whether Workspace needs a video-first review that can leave the numerical measure unset.

[Plugin Creator prompt](PLUGIN_CREATOR_PROMPT.md) · [Presentation notes](presentation-notes.md)

## December 10, 2026 — Use a personal Codex subscription for interactive builds

The owner’s signed-in local Codex CLI is the default interactive builder. Docker runs the fixed benchmark on both revisions. Keep the Docker API-key gateway available as an explicit choice and offer a separately signed-in personal Docker worker for private projects. Pin the method to the approved run and to each automatic build policy. Retrying a run cannot silently switch its billing source.

## December 10, 2026 — Keep functional evidence and human preference separately

For a new feature, test an observable behavior and optionally record its previous workaround and the candidate doing the same task. The owner can compare two clips blind, pick A, B, or Neither, or skip the comparison. Reveal the versions after that choice. Record an independent one-to-five-star candidate rating with an optional explanation. Four or five stars recommends Keep. The owner can leave the draft open, save Keep, or explicitly confirm a merge of the tested revision.

## December 10, 2026 — Hackathon package and demo films

Use the portable local build for the live demo and upload its desktop draft ZIP on the OpenAI Plugins dashboard. The signed-in Cerebral Valley form requires a successful draft upload for judging. Submission for public directory review and publication are later decisions. A judge can inspect the recorded JevZero experiment on a fresh installation and optionally reproduce its five cases from the public commits.

For promo films, use HyperFrames Studio or HyperFrames by HeyGen for motion, with HeyGen Video, Voice & Avatar or fal when the story calls for generated media. Open on the real draft for five seconds, rewind to the exact save prompt, show the conversation beside the actual Workspace, and end on the owner’s decision. Show which build settings the owner chooses before Auto mode runs.
