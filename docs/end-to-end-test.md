# Test Dropped

## On a fresh installation

Download the [portable plugin ZIP](../releases/dropped-chatgpt-portable.zip) and follow [Install from the ZIP](local-install.md). Select **dropped.** in a fresh local Codex chat, save a short idea and ask “What did I save?” A fresh installation uses its own inbox. The **Judge walkthrough** below opens the recorded public JevZero experiment. **Run a new experiment on your project** describes using a reviewer-owned repo or fork.

## Test X folder selection and sync

1. Open **Setup**. For your own installation, follow the X developer setup instructions if the client ID is missing. Register the callback displayed in Setup, enter your client ID privately with `npm run setup:x`, then start the local callback listener with `npm start`. A configured installation can go straight to **Connect X**.
2. On the X authorization page, verify the account and grant read access. Return to Dropped, choose **Choose folders**, select one or more named folders, and save. For Jay’s demo choose **ideas-4-chatgpt**.
3. Choose **Import chosen folders**. Check the added, updated, skipped and unavailable counts, then open **My drops** and ask “Which of my saved ideas fits JevZero?” On the first live trial, the selected folder returned seven posts. A second import skipped all seven.
4. To test another folder, open **Choose folders**, tick it, and save the full selection. Only selected folders participate in subsequent imports. Manual sync uses your configured X plan. The optional offline-access setting lets the app request a refresh token when authorizing.

## Judge walkthrough on a fresh install

1. Follow [Install from the ZIP](local-install.md) and open a fresh local chat with **dropped.** Ask **“Open the Jev_zero demo.”** The public example also opens from the empty Workspace.
2. Inspect the recorded baseline and candidate. Correct routing and labels went from 3/5 to 5/5 on five fixed cases. Check why a contract scoring exactly 0.65 now routes to review and follow the [public PR](https://github.com/jayozer/jevzero/pull/1) to its diff.
3. To try a live fit, connect your own GitHub account, select a repository and save your own source. To publish a new branch you need write access to the target or your own fork. The public replay can be reviewed offline. To reproduce all five measurements from the public commits, use the verification command in [Install from the ZIP](local-install.md).

## Review the original owner's experiment

In a fresh local Codex chat, select **dropped.** and say “Open my dropped. Workspace and show me which experiments are ready for review.” Choose **Review experiment** on the `jayozer/jevzero` card. If needed, say “Open Dropped experiment c74b95e3-9ad0-42aa-8745-baee454ee1fa.”

- Inspect **Correct review route and labels**. The recorded baseline passed 3 of 5 fixed cases at `95914a4`. The candidate passed 5 of 5 at `468d3a3`. This run used the Docker API gateway.
- Choose **signature-at-cutoff** and **Discuss this case**. Check that the reply explains the input, expected behavior and both outputs. Say “Take me back to that case.” Verify the same run, case and metric reopen. If the client offers a copyable handoff, paste the supplied prompt.
- Play **Watch local recording**. Unlock the owner controls when prompted. Open the linked draft PR and compare its current head with the recorded SHA. This run has a reviewed local recording and no blind pair or saved owner decision. [Recorded PR](https://github.com/jayozer/jevzero/pull/1)

## Run a new experiment on your project

1. **Install or reopen Dropped.** On this Mac, Dropped is already installed. Open a fresh local Codex chat and select **dropped.** On another Mac or Linux machine, follow [Install from the ZIP](local-install.md), then return here. The setup and worker commands below run in the checkout or the extracted `runtime` directory.

2. **Pick an idea and a project.** In a fresh chat select **dropped.** and say “Save this for later” with a link or excerpt you have permission to use. Ask “What did I save?” In Setup, use your selected GitHub project, or authorize the specific repository you want. One repository is currently selected here. For X, connect the account in Setup, choose the bookmark folders and import them. A direct post link also works. For a new personal GitHub App, run `node scripts/connect-github.mjs OWNER/REPO 8788`, select the desired permissions and **Only select repositories**, then finish account authorization in the browser. Read-only permission supports fit analysis. Creating a draft PR needs contents and PR write permissions. [Provider setup](providers.md)
3. **Check the recommendation.** Say “Which saved ideas are worth trying on OWNER/REPO?” Show the exact saved passage and pinned project passage for a verified fit. Choose **Try this** for the idea you want. If Dropped returns no verified fit, supply missing source text or select a different idea. In the conversation, agree on one observable change, fixed inputs and a measurable success condition.
4. **Register and approve the test.** The worker operator configures the trusted adapter, immutable Docker test image, case inputs, expected outputs and target under the selected repository in the private worker configuration. Set `publish: false` for local evidence, or authorize creation of a draft PR. Save a fresh brief so its version includes the registered benchmark. Review the test, metric, threshold, revision and build destination. Run `codex login status` as the worker user. If necessary, use `codex login` and choose ChatGPT. In Idea choose **Build with my ChatGPT plan** and **Approve build · vN**. For an owner action, run the one-time `npm run approve-panel -- REQUEST_ID` command shown in the panel in your runtime terminal. Confirm the matching request, then choose **Continue**. [Worker configuration and adapter contract](worker.md)
5. **Run the worker and inspect proof.** Start Docker and run `npm run worker -- --once` against the same settings and database. Ask Dropped to reopen the run. Check its saved build method, measured SHAs, case count, observed change and underlying case outputs. An existing-project experiment scores both revisions on identical inputs. A standalone POC scores the candidate against its acceptance target. Preserve a tie, regression or failed run as shown. After resolving a recoverable error, **Retry this run** preserves the same approved run and billing method.
6. **Record and review.** Use Capture on the tested revision while performing the agreed task. Review the resulting MP4. For a local recording, use the single-video command below with a JSON receipt containing `runId`, full measured `head` and the MP4's `sha256`. An approved HTTPS recording can instead be attached in the panel. For a blind review, record both versions doing the same task under matching conditions, omit visible version labels and use the pair command. The pair receipt needs `runId`, `baseSha`, `headSha`, a neutral `task`, `baseline: {kind, sha256}` and `candidate: {sha256}`. Use `workaround` and a null base SHA for a standalone POC. Each MP4 may be up to 64 MiB.

   ```sh
   node scripts/import-capture.mjs --run RUN_ID --revision FULL_SHA --video reviewed.mp4 --receipt evidence.json
   node scripts/import-capture.mjs --run RUN_ID --baseline before.mp4 --candidate after.mp4 --receipt pair.json
   ```

7. **Make the human decision.** Open the paired experiment. Play A and B before seeing results. Choose **Prefer A**, **Prefer B**, **Neither**, or **Skip blind voting → Reveal without voting**. Reload to verify the recorded choice. Compare it with the measured result, then rate the candidate 1–5 with an optional reason. Four or five stars recommends Keep. **Leave draft open** ends review without saving a decision. To save **Keep** or **Drop**, add a decision note. Merging requires the owner to review the tested PR head and check the explicit confirmation. A local-only run has no PR to merge.

## One-minute demo

Open the existing run if the new one still needs to build. Show the source and project passages, the agreed test, one changed case, **Discuss this case** and the Capture recording. Close on the owner’s review options. Identify which run the footage comes from. Credit Codex for generating the measured candidate. A signed-in local run, a blind pair, an owner vote and a merge each need their own evidence before being described as demonstrated. The hackathon form requests all team members, a one-minute onsite video and project thread IDs. Local Codex installation and stdio work on the owner’s machine. ChatGPT web/mobile require a separately connected endpoint and client test. Dot is planned for v1.1.

## Verified on this Mac, December 10, 2026

Version 1.0.6 passed 74 automated tests. A fresh, read-only Codex chat called `dropped_public_demo` for “Open the Jev_zero demo” and returned 3/5 and 5/5. An offline UI check against the extracted ZIP opened both entry points, discussed a case, reopened that case and switched metrics with the owner inbox still empty. The packaged replay command fetched both public commits and reproduced every case. In a separate, disposable workspace, the terminal confirmation unlocked the panel for an owner action while builds stayed disabled.

The portable v1.0.3 archive passed a clean Codex installation and an upgrade preserving existing data. A separate v1.0.2 installation smoke test negotiated the packaged stdio server against an empty, disposable database. It saved an idea and brief, rejected approval without an owner grant, and accepted the same brief twice with one resulting run. The signed-in local Codex CLI created `greet.mjs` at `78b7e6a7279dbfdceac1866044737e7707804360`. The pinned Docker benchmark invoked it with `Ada` and observed `Hello, Ada!`, passing 1/1 fixed case. The MCP review opened the exact case and metric for run `14eb703b-1ad6-43af-9a92-92246a3c7595`. This standalone acceptance run produced a local candidate and a Capture handoff. It is available in the disposable database. Use the existing `jevzero` review for the real-project before/after comparison and Capture clip. Neither run had an owner vote or saved decision at the time of verification.
