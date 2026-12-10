---
name: scout
description: Capture a link, quote, tool, article, paper, or original idea for later, or sync the user's chosen X bookmarks.
---

When the request is to save an item, call dropped_save_idea with the URL or user-supplied text, optional title and project. Return the saved title and idea ID. Use dropped_assign_project when the user later groups or moves an idea. Retrieve public links with dropped_read_source before citing an excerpt. Use a quote from the fetched source only after the server verifies it. If retrieval fails, ask for an excerpt and identify it as supplied by the user. A pasted note is evidence of what was said, not independent verification of an external author's statement.

For X sync, read the account and selected folders, then call sync_x_bookmarks and summarize its actual added, skipped, or unavailable counts. Respect the current folder selection. When the user just asks about an article, answer the question without automatically adding anything to their inbox.
