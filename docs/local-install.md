# Install Dropped from the ZIP

Use Node.js 24 or later, unzip and a Codex CLI that supports local plugin marketplaces. The ZIP contains the stdio server, its locked production dependencies, the Workspace UI and nine skills. Pick a permanent directory for the extracted marketplace. From the directory where you downloaded the ZIP, run

```sh
unzip dropped-chatgpt-portable.zip -d dropped-plugin
cd dropped-plugin
node runtime/scripts/setup-local.mjs
codex plugin marketplace add .
codex plugin add dropped-chatgpt@dropped-portable
```

Open a fresh **local** Codex chat, select **dropped.**, and ask **“Open the Jev_zero demo.”** You can also open Workspace and choose **Open JevZero demo**. The recorded public example opens on a clean install without GitHub, X, Docker or an API key. Compare **3/5** on the baseline with **5/5** on the candidate, inspect the **0.65** case, and follow the public PR. To experiment with your own bookmarks, say “Save this idea for later: run the same benchmark on both revisions.” Then ask “What did I save?” The archive runs locally using Node on your PATH. Local settings live in `~/.config/dropped-chatgpt/settings.env`. Saved ideas live in SQLite at `~/.local/share/dropped-chatgpt/dropped.sqlite` by default.

To repeat the five measurements yourself, run the following command from the extracted `dropped-plugin` directory. It fetches the two pinned public GitHub revisions anonymously, runs the same five synthetic inputs through JevZero and compares each output with the bundled results.

```sh
node runtime/scripts/replay-jevzero.mjs
```

The optional rerun needs Git, uv and internet access to GitHub. The first run may also download Python 3.12 and JevZero’s locked dependencies. Opening the recorded example in Workspace only needs the local plugin.

For X bookmarks, open **Setup → X bookmark folders** to register the displayed callback in the X Developer Console. Run `npm run setup:x` in the extracted `runtime` directory to enter the credentials privately. Keep the callback listener open with `npm start`, then authorize X, save the folder selection and import.

For GitHub or experiment workers, run the setup commands from the extracted `runtime` directory. For owner actions, run the one-time `npm run approve-panel -- REQUEST_ID` command shown by the panel, approve the matching request in that terminal and return to **Continue**. The extracted guides are `runtime/docs/providers.md` and `runtime/docs/worker.md`.

Web and mobile ChatGPT require a separately reachable HTTPS MCP endpoint or a verified secure tunnel. This ZIP installs the local Codex integration. [Connect an MCP server to ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)
