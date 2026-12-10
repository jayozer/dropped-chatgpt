# Connect X and GitHub

In ChatGPT, open Dropped’s setup view and choose **Connect X** or **Connect GitHub**. Authorize the connection in the provider’s browser window, then return to the view and select folders or repositories. Each Dropped account has its own provider connections and selections.

## Server configuration

| Variable | Value |
| --- | --- |
| `DROPPED_PUBLIC_URL` | Public HTTPS origin of the running Dropped MCP server. Loopback HTTP is supported during development. Set this explicitly for a tunnel. |
| `DROPPED_TOKEN_KEY` | A base64-encoded 32-byte secret generated with `openssl rand -base64 32`. Retain it across restarts and protect it separately from the database. Changing it requires reconnecting accounts. |
| `X_CLIENT_ID` | OAuth 2.0 client ID from your X developer app. |
| `X_CLIENT_SECRET` | OAuth client secret for a confidential web application. Public PKCE clients use the client ID alone. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Web OAuth credentials for your registered **GitHub App**. |
| `GITHUB_APP_SLUG` | Registered GitHub App slug for the installation link shown during setup. |

Configure exact callback URLs `<DROPPED_PUBLIC_URL>/providers/x/callback` and `<DROPPED_PUBLIC_URL>/providers/github/callback` in the respective developer consoles. Keep tokens, secrets, the encryption key and the SQLite database outside the plugin ZIP. The callback is served over HTTP, including when the plugin itself uses local stdio. For local stdio testing, start the HTTP server against the same database and encryption key, and register its loopback callback. OAuth state expires after ten minutes and can be consumed once. Each callback exchanges a PKCE code and checks the account identity before saving encrypted tokens.

## X bookmark folders

1. Open **Setup → X bookmark folders**. If the app is new, open the X Developer Console from the panel, create or select your app, and enable OAuth 2.0 user authentication. Choose a native public PKCE app for a client ID alone, or use a confidential web app with its client secret. Register the exact callback URL shown by Dropped, including the port and path. [X Developer Console](https://console.x.com/) · [X OAuth 2.0](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)
2. Run `npm run setup:x` in the checkout or the ZIP’s `runtime` folder on the host. Enter the OAuth 2.0 client ID and, for a confidential app, its client secret in the hidden terminal prompts. The helper stores only these values in a mode-0600 file next to the shared settings, `settings.env.x.json` by default. Environment variables take precedence. To correct the credentials, run `npm run setup:x -- --replace`.
3. Run `npm start` from that folder and keep the callback listener open during consent. A running GitHub setup helper at the registered origin also handles X callbacks. Refresh Dropped Setup and select **Connect X**. Unlock owner controls when prompted, then follow **Authorize account**. A successful callback directs you back to the folder picker. If X declines the request, check the exact callback, the app type and the OAuth 2.0 credentials before starting a fresh authorization.
4. Refresh Setup and choose **Choose folders**. Check each folder you want, select **Save selection**, then **Import chosen folders**. The import reports added, updated, skipped and unavailable posts. The folder selection and import history belong to the connected owner.

An X developer app needs access to the X API. Dropped requests `bookmark.read`, `users.read` and `tweet.read`. Opt in to offline access for a morning sync so the server can refresh the access token. API availability and billing depend on the developer account.

The picker reads folder IDs and names. Sync pages through the selected folders, looks up their post IDs and captures actual post text. It prefers the long-form text when available. Repeating the sync skips identical text and imports changed text as a new source snapshot. Unavailable posts are counted separately. A pasted public X post also works before account setup. Dropped checks the post ID returned by X and stores the text visible in its public embed. Long posts can yield an excerpt. Importing the private bookmark folder requires X authorization. [Public post embeds](https://docs.x.com/x-for-websites/oembed-api) [X bookmark folders](https://docs.x.com/x-api/users/get-bookmark-folders) · [Folder posts](https://docs.x.com/x-api/users/get-bookmarks-by-folder-id) · [X OAuth](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)

## GitHub App installation

For a first local connection to a personally owned repository, run `node scripts/connect-github.mjs OWNER/REPO 8788` in the Dropped checkout. Open the loopback URL printed by the helper. Choose the draft-PR or read-only permission set and review the private app on GitHub. During installation choose **Only select repositories**, select the intended repository, then return to authorize the matching account. Click **Authorize GitHub and use OWNER/REPO**. After GitHub returns, Dropped verifies the account and selects that repository. To resume after installation, open `/setup/github/installed` on the same loopback origin. This selection replaces the previous project selection.

The helper stores the client ID, secret, app slug and callback origin in the private local settings file. The installed stdio plugin and worker use the same database. Once setup is complete, stop the helper before starting the ordinary HTTP service on the same port. Existing GitHub Apps can be connected using the configuration below.

Install the GitHub App on the chosen owner or organization. On GitHub, select all repositories or grant access to individual repositories. Authorize your user account and then use Dropped’s checkbox picker to choose up to fifty accessible repositories. A GitHub administrator may need to approve an organization installation. A second account needs its own Dropped connection.

| Operation | GitHub repository permission |
| --- | --- |
| Populate the repository picker | Metadata read |
| Read source, a pinned tree, or an archive | Contents read |
| Publish a branch for an approved experiment | Contents write |
| Open a draft PR and mark it ready for review | Pull requests write |
| Merge the user-reviewed commit | Contents write and repository rules permitting merge |

The GitHub App user token enforces the intersection of the user’s and installation’s permissions. Dropped rechecks the selected immutable repository ID before accessing the repository. A build publishes a new `dropped/` branch. Repeating the same change reuses that branch if its tree and parent still match. The merge operation sends the reviewed SHA to GitHub. Existing branch rules, required reviews, and checks remain in force. [GitHub App user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Git references](https://docs.github.com/en/rest/git/refs) · [Pull requests](https://docs.github.com/en/rest/pulls/pulls)

## First live test

Use a test X folder and one project the user is authorized to change. Compare the imported text to the saved post, confirm that an unselected folder’s bookmark stays outside the inbox, then repeat the sync and check for duplicates. Inspect a selected repository’s file at its displayed commit SHA. Run an approved experiment and inspect its draft PR and evidence. Approve a merge only when the tested commit is the one the user intends to merge. Test callback cancellation, revoked access and stale-head handling separately. The automated provider tests use simulated provider responses and make no live changes.
