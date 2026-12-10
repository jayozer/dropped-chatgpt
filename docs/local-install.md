# Install Dropped from the ZIP

Use Node.js 24 or later, unzip and a Codex CLI that supports local plugin marketplaces. The ZIP contains the stdio server, its locked production dependencies, the Workspace UI and nine skills. Pick a permanent directory for the extracted marketplace. From the directory where you downloaded the ZIP, run

```sh
unzip dropped-chatgpt-portable.zip -d dropped-plugin
cd dropped-plugin
node runtime/scripts/setup-local.mjs
codex plugin marketplace add .
codex plugin add dropped-chatgpt@dropped-portable
```

Open a fresh local Codex chat, select Dropped, and say “Save this idea for later: run the same benchmark on both revisions.” Then ask “What did I save?” The archive runs locally using Node on your PATH. Local settings live in `~/.config/dropped-chatgpt/settings.env`. Saved ideas live in SQLite at `~/.local/share/dropped-chatgpt/dropped.sqlite` by default.

For X bookmarks, open **Setup → X bookmark folders** to register the displayed callback in the X Developer Console. Run `npm run setup:x` in the extracted `runtime` directory to enter the credentials privately. Keep the callback listener open with `npm start`, then authorize X, save the folder selection and import.

For GitHub or experiment workers, run the setup commands from the extracted `runtime` directory. Use `npm run owner-code` there to get the code for owner actions. The extracted guides are `runtime/docs/providers.md` and `runtime/docs/worker.md`.

Web and mobile ChatGPT require a separately reachable HTTPS MCP endpoint or a verified secure tunnel. This ZIP installs the local Codex integration. [Connect an MCP server to ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt)
