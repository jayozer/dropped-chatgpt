# Dropped

Bring a saved idea back to a project while there’s still time to try it. In a local chat, save a link or excerpt, ask for up to three fits, and pick one. Dropped connects each recommendation to a source quote and a passage in a selected repository at a specific commit. Use the Idea view to discuss what to change and agree on the smallest test. The Benchmark view shows what happened when the same test ran on the original and candidate revisions.

## Install from the release ZIP

[Download the portable plugin ZIP](releases/dropped-chatgpt-portable.zip) · [Step-by-step end-to-end test](docs/end-to-end-test.md)

Use the portable ZIP on a machine with Node.js 24+ and a Codex CLI that supports local plugin marketplaces. The ZIP includes the runtime and its locked production dependencies. Extract it to a permanent location, then run these commands inside that folder.

```sh
node runtime/scripts/setup-local.mjs
codex plugin marketplace add .
codex plugin add dropped-chatgpt@dropped-portable
```

To build the same ZIP from this checkout, run `npm run package:plugin -- --portable`. The output is `dist/dropped-chatgpt-portable.zip`. The build requires npm registry access or a populated npm cache. The local server runs from the installed plugin. Web and mobile ChatGPT require a reachable HTTPS MCP endpoint or a verified secure tunnel.

## Start locally from a development checkout

Use Node.js 24+, npm, Git, zip, unzip, and a local client with plugin support. In this checkout, run:

```sh
npm ci
npm run setup:local
npm run package:plugin -- --local
codex plugin marketplace add ./dist/dropped-local-marketplace
codex plugin add dropped-chatgpt@dropped-local
```

Open a fresh local chat, select **Dropped**, and say “Save this for later” with a link or a pasted excerpt. Confirm the save by asking “What did I save?” Ask “Open my dropped. Workspace” to see runs awaiting review and up to three verified ideas. Choose **Review experiment** to inspect the baseline and candidate, or play the Capture recording from the Workspace. Select a case and choose **Discuss this case** to carry its measurements into chat. Say “Take me back to that case” to reopen it. The inbox, idea history and owner controls are available in the panel.

The desktop client starts the local MCP process over stdio. Keep the checkout and its installed dependencies in place. Rebuild the local package if the checkout moves. The generated ZIP is `dist/dropped-chatgpt-local.zip`. The adjacent local marketplace is the install source for Codex.

Local setup creates private settings at `~/.config/dropped-chatgpt/settings.env` and uses SQLite at `~/.local/share/dropped-chatgpt/dropped.sqlite` by default. The server, worker, and owner controls read the same configuration. Set `DROPPED_ENV_FILE` to select a different file. For local owner actions, run the panel’s one-time `npm run approve-panel -- REQUEST_ID` command in the runtime directory, confirm the matching request in your terminal, then choose **Continue** in Dropped. Build and merge each keep their own confirmation.

## Try the public JevZero demo

Ask **“Open the Jev_zero demo”** in a local Dropped chat, or choose **Open JevZero demo** in an empty Workspace. It opens a read-only replay of five routing and labeling checks with links to the public PR and tested revisions. The replay works without accounts. For new experiments use a repository you can access, or a fork you control. [Judge walkthrough](docs/end-to-end-test.md)

## Connect your projects

Manual saves work immediately. For live repository evidence, configure the GitHub App, start the local callback listener with `npm start`, and use the Setup view to authorize GitHub and pick up to 50 repositories. X bookmark import is optional. Setup shows the X Developer Console and exact callback. Enter the app credentials in a private terminal with `npm run setup:x`, keep the callback listener running, then connect X, choose folders and import them. A saved link with unreadable content stays in the inbox until you supply an excerpt or give Dropped access. [Provider setup](docs/providers.md)

When you ask “Which of my saved ideas could help this project?”, ChatGPT proposes matches. Dropped checks the quoted text before it records a fit. **Try this** opens discussion, **Revisit later** defers the idea to the chosen time, and **Reject** suppresses it across projects until you restore it. The morning check returns the highest outstanding fit. Opt-in automatic builds select up to one qualifying experiment per day in the owner's configured timezone and share the same history as interactive builds.

## First real experiment

1. Choose one existing repository and one saved source. Agree on an observable behavior, fixed inputs, primary metric and success criterion. Where possible, reuse an existing test.
2. Register that test and start the local worker. Interactive builds default to the worker owner’s signed-in Codex CLI and use their ChatGPT plan. The baseline and candidate run in Docker against the same fixed test. An owner can select the API-key gateway or configure a separate personal Docker sign-in. The operator can set `publish: false` for a local candidate. [Worker setup and adapter contract](docs/worker.md)
3. Review the proposed change and registered benchmark in Idea, then approve the displayed brief version. Follow the run back to its candidate or draft PR. Compare both revisions on the same case in Benchmark, including a tie or a regression.
4. Use the Capture handoff to record the tested revision and attach the reviewed recording. For a blind replay, import two clips of the same task and pick A, B, or Neither before revealing the versions. Rate the candidate from one to five stars and optionally explain why. Four or five stars suggests Keep. Save a decision when ready, leave the draft open, or explicitly confirm Keep & merge for the tested revision.

The first demo uses a project and idea the owner selects. The automated checks use disposable fixtures and start with a separate database. Run them with `npm test`.

## Deployment decision

The first trial runs on the owner’s machine. Morning checks and workers can run while it is awake. A private HTTPS host and a verified cloud schedule are follow-up decisions for web, mobile, a shared demo, or unattended runs while the laptop sleeps. “Ping my Dot” is a v1.1 story. [Decision record](decisions.md)
