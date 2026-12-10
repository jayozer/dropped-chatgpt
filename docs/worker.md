# Build and benchmark worker

Run `npm run setup:local` in the checkout. It creates private settings at `~/.config/dropped-chatgpt/settings.env`. The local ChatGPT plugin, callback listener and worker load this file. Both the server and worker need its `DROPPED_DB_PATH`, `DROPPED_WORKER_CONFIG` and provider settings. Run the worker under the same non-root OS account on the machine with Docker Engine and Compose. Processing pauses when the machine sleeps. Give the worker access to Git and the Docker socket. Only the broker process talks to Docker. The broker prepares a disposable checkout at the approved base revision. Docker runs the benchmark with the network disabled. The chosen build method determines which Codex process may modify the checkout.

## Choose how Codex builds

Interactive approvals default to **Build with my ChatGPT plan**. Sign into the local Codex CLI with `codex login` as the same OS user who runs Dropped. Check the connection with `codex login status`. The Workspace shows availability and records the selected method on the run. The model uses that account’s Codex allowance. The test image and benchmark adapter are still required. The API gateway is optional for this path. If needed, set `DROPPED_CODEX_BIN` to the absolute executable path or `DROPPED_CODEX_HOME` to the sign-in directory. [Codex authentication](https://learn.chatgpt.com/docs/auth)

**Docker with an API key** runs Codex in the pinned builder image using the project’s gateway. Choose it explicitly for a manual build or in the automatic build policy. Pre-existing runs and policies retain this method. When a subscription login fails or reaches its usage limit, the run records the failure and retains its approved method.

**Docker with a ChatGPT plan** is an optional personal worker for private projects. Create a separate, owner-only directory on a path shared with Docker, set its permissions to 0700, and set `DROPPED_DOCKER_CODEX_HOME` to its absolute path in the local settings file. Sign into that dedicated directory with Codex’s file credential store and device authentication, using `CODEX_HOME=/absolute/dedicated/directory codex -c cli_auth_credentials_store='"file"' login --device-auth`. Choose this method in Workspace after setup. This route needs a Docker daemon that supports Codex’s nested Linux sandbox. The worker checks the sandbox before mounting credentials and then verifies the login inside the pinned image. The stock Colima configuration on the demo machine blocks that nested sandbox. Use the signed-in local CLI on this machine. [Codex authentication](https://learn.chatgpt.com/docs/auth)

## Prepare the Docker images

The repo supplies a Codex CLI image, an HTTP streaming gateway for the OpenAI Responses API, and a private Docker network for builders. Run these setup commands on the chosen worker host. Enter the OpenAI project key through your secret manager or shell environment. Set `DROPPED_MODEL` to a model the project can use and put the same name in the worker profile.

```sh
docker build --target runner -t dropped-runner:1 worker
docker image inspect dropped-runner:1 --format '{{.Id}}'
docker compose -f worker/compose.yaml up --build -d
```

The printed `sha256:…` is the immutable image ID to use as `builderImage` and, for projects using the included Node environment, `testImage`. For other runtimes, derive an image from `dropped-runner:1` and bake in the runtime and test dependencies the adapter needs. Preload it on the worker, then use its ID or registry digest. Benchmark containers have network access disabled. The stock image includes Node 24, npm, Git, tar, ripgrep and Codex CLI. The gateway exposes only the configured model's Responses endpoint on the private builder network and enforces an hourly request ceiling. Its only outbound destination is OpenAI.

## Configure a project's fixed test

Save the operator-owned config outside the experiment repo. Set `DROPPED_WORKER_CONFIG=worker.json` in the private settings file to load `worker.json` from the same directory. Use the GitHub repository's canonical `owner/name` as its project key. For a standalone proof of concept, configure the key `poc`. Use the actual agreed fixtures and success metric before authorizing a build. The following JSON describes the shape, with replaceable placeholders.

```json
{
  "builderImage": "sha256:<runner-image-id>",
  "builderNetwork": "dropped-build",
  "modelBaseUrl": "http://gateway:8780/v1",
  "model": "<project-enabled-codex-model>",
  "projects": {
    "<owner>/<repository>": {
      "testImage": "sha256:<runtime-image-id>",
      "benchmark": {
        "id": "agreed-case",
        "version": "1",
        "adapter": "project-adapter.mjs",
        "cases": [{"id":"case-1","input":"<fixed input>","expected":"<expected output>"}],
        "metrics": [
          {"id":"accuracy","label":"Exact matches","unit":"fraction","kind":"exact_match","direction":"higher"}
        ],
        "primaryMetric": "accuracy",
        "criterion": "Increase the fraction of exact matches by at least 0.1.",
        "target": 0.1
      }
    }
  }
}
```

The adapter is a single trusted Node module whose path resolves relative to the config. The broker mounts it read-only at `/runner.mjs`. It runs with its working directory at the checked-out revision, receives JSON `[{id,input}]` on stdin, and writes JSON `[{id,output}]` to stdout. It may call the repository's real CLI, test harness or application. The scorer and expected outputs stay outside the container. Dependencies for the adapter should live in the benchmark image. Set `publish: false` in a project profile for a local-only proof. Repository builds normally publish a new `dropped/<run-id>` branch and open a draft PR.

For an existing Node CLI which accepts one string argument and prints the observed result, this adapter template shows the input/output contract. Replace the binary's path and adapt argument handling to the actual application.

```js
import { execFileSync } from 'node:child_process';
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const cases = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const observations = cases.map(({id, input}) => ({
  id,
  output: execFileSync('node', ['/work/<existing-cli>.mjs', input], {
    cwd: '/work', encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 10000
  }).trimEnd()
}));
process.stdout.write(JSON.stringify(observations));
```

Each revision runs against the same inputs, immutable image and adapter in a fresh container. The broker can aggregate a fraction of `exact_match` observations, a numeric `mean`, or `absolute_error` against expected numeric values. To expose a second metric, make outcomes objects and specify a metric's `path` as an array of keys. Use `expectedPath` when the expected value uses another path. Results include comparable per-case outputs. Workspace uses the primary metric of the registered benchmark. An exact-match comparison can show how many cases passed on each revision. A mean or absolute error shows measurements in its declared unit, such as milliseconds, and uses its declared direction to interpret the difference. A standalone proof of concept shows its candidate against the acceptance target. For an existing repo, the target is the minimum absolute improvement in the metric's native unit in the chosen direction. A zero delta is a tie. A smaller positive improvement is inconclusive. For a POC, the target is an absolute acceptance threshold. The approval stores the fixture, adapter, scoring and image fingerprint. Changes require a new brief version.

## Run and inspect

```sh
npm run worker -- --once
npm run worker
```

The first command claims at most one authorized run. The second waits for work. Set `DROPPED_RUN_DIR` to the persistent candidate directory, or use the default `runs/` beside the database. Both server and worker need read access to it to return candidate files. The broker rechecks authorization before build and publication, retains the candidate Git repository, benchmarks immutable versions, and records the PR and measured head. The GitHub publication adapter currently supports up to 100 changed UTF-8 files totaling 2 MiB. A failure stays visible. An explicit retry reuses the run ID, branch, finished candidate, benchmark result and PR where available. The API worker can resume its saved Codex thread. Subscription runs can reuse a finished candidate checkpoint. An interrupted subscription edit restarts from the approved base in an isolated checkout. A failure before the first save can restart from the pinned base. The worker never merges.

Use `get_benchmark` for results and Capture status. The recording handoff names the tested revision and benchmark. On a Capture-capable Codex machine, check out the PR head or recover the standalone source using `get_candidate_changes`. Record the agreed case with @Capture. After reviewing and sharing the recording to the intended audience, attach the HTTPS URL to the matching revision through Dropped's owner control. A missing recording remains pending. [Capture in Codex](https://help.openai.com/en/articles/20001731-capturing-screenshots-and-videos-in-codex)

Before enabling the morning build policy, run the first approved experiment interactively. Check the base and candidate scores against the test output, open the exact draft PR, and verify the recording handoff in the intended client. A local morning build requires an awake machine, a running worker and an active schedule. [Codex noninteractive execution](https://learn.chatgpt.com/docs/non-interactive-mode)


For a local desktop recording, use the operator command after reviewing the MP4. Provide a local JSON receipt containing `runId`, the full measured `head` and the video's `sha256`. The importer verifies all three, accepts MP4 video up to 64 MiB and stores the bytes in the run owner's local database.

```sh
node scripts/import-capture.mjs --run RUN_ID --revision FULL_SHA --video /path/to/reviewed.mp4 --receipt /path/to/evidence.json
```

Select **Watch local recording** on the run in the local Workspace or in its experiment view. Unlock the panel when prompted. The player reads from the local server on demand. The HTTPS recording workflow remains available for shared videos.

## Blind replay and taste ratings

Record both versions doing the same task. For a new capability, the first clip may show the existing workaround. Use a neutral task description and omit visible side labels from the recordings. Import the reviewed local MP4s with their revision and SHA-256 receipts.

```sh
node scripts/import-capture.mjs --run RUN_ID --baseline before.mp4 --candidate after.mp4 --receipt pair.json
```

The pair receipt records `runId`, `baseSha`, `headSha`, `task`, `baseline: {kind, sha256}`, and `candidate: {sha256}`. Use `baseline` or `workaround` for the first clip’s kind. A standalone POC uses `baseSha: null` and a workaround. Each clip can be up to 64 MiB. Workspace keeps the A/B order stable across visits. A vote reveals the versions and records the preference. **Neither** records a judgment about the pair. **Skip** reveals the versions without expressing a preference.

The owner can rate the candidate after the reveal, or directly on any measured run without a pair. A score of four or five suggests Keep. The functional result, vote, and taste rating appear as separate evidence. Keep, Drop, and merging the tested head still require the owner’s explicit actions.
