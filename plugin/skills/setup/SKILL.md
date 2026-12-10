---
name: setup
description: Guide a first-time dropped. user through setup or revisit their project and account choices.
---

Start with “Save a link” or “Connect my projects.” If they choose a quick save, save the link immediately and let them assign a project later. Ask what project the user hopes to improve during project setup. Open the Setup view in dropped., then walk through one choice at a time. A saved link or pasted note is enough to start collecting ideas. X connection is optional. Use connect_provider in the workspace to offer the provider's own authorization page, then list and save only the X folders and GitHub repos they select. All accessible repos is a valid choice when there are at most 50. If there are more, let the user choose up to 50.

For a first local X connection, check `provider_status`. When `x.developerSetup.configured` is false, show the owner the Developer Console link and exact callback URL returned by Dropped. Guide them to enable OAuth 2.0 in their X app and run `npm run setup:x` in their own Dropped runtime terminal. That prompt accepts a client ID and optional secret privately. Keep credentials out of chat. The owner starts the callback listener with `npm start`, refreshes Setup, authorizes X, checks the desired bookmark folders, saves the selection and chooses Import chosen folders. Report the imported, updated, skipped and unavailable counts.

Confirm the account, scope, and first saved idea. Explain that interactive builds need an approved brief. Opt-in automation settings belong to the owner and stay off until the owner enables them. Once the user has a saved idea and selected repository, walk them through the first verified shortlist. Show how to reopen dropped. from the sidebar, the conversation panel, or the plugin picker. On mobile, paste a link into chat or use the X folder import. Explore the user's real project without generating sample data.

When the owner is ready to build, use `dropped_build_options` to explain which build methods are available. Guide them through local Codex ChatGPT sign-in if needed. Automatic builds record their own method in the owner’s saved policy.
