dropped. helps a developer turn a passing idea into a tested draft PR. Save a link in chat or import selected X bookmarks. ChatGPT proposes a fit, Dropped checks both the saved quote and a passage from the selected GitHub project, and Codex builds the approved change. The owner compares evidence and decides what ships.

The local desktop ZIP includes nine skills (setup, scout, fit, discuss, build, prove, write-up, post, morning), a stdio MCP server and SQLite. Codex can use an existing local ChatGPT sign-in or a configured API worker. The bundled public JevZero demo works without connected accounts. A sleeping laptop pauses local scheduled work. Dot is planned for v1.1.

Available to the model and panel

- **Inbox** — dropped_save_idea saves a link or note. dropped_list_ideas lists the inbox. dropped_get_idea reads its history. dropped_read_source fetches the source. dropped_assign_project sets its project.
- **Connections** — provider_status checks access. list_x_folders and list_github_repos list choices. sync_x_bookmarks imports selected folders and skips unchanged posts.
- **Fit** — list_repo_files lists pinned files. get_repo_evidence reads one. dropped_verify_fit validates both quotes and scores the fit. dropped_shortlist ranks up to three.
- **Plan** — dropped_note records discussion. dropped_save_brief versions the test and win condition. dropped_build_options lists workers and billing. dropped_policy reads automation rules. dropped_morning picks the top fit. dropped_auto_run queues at most one eligible experiment per local day.
- **Review** — list_idea_runs lists experiments. get_run shows status. get_candidate_changes reads changes. get_benchmark compares both revisions on the same cases. get_taste_review reads ratings and blind replay. dropped_workspace opens an exact run, case and metric. dropped_public_demo opens the five-case public replay.

Panel-only controls

- **Navigation** — dropped_open_inbox opens My drops globally. dropped_workspace_home loads reviews and fits. dropped_idea_mentions finds saved ideas in the composer.
- **Access** — dropped_request_panel_access starts owner approval. dropped_claim_panel_access receives the terminal-confirmed grant. connect_provider and disconnect_provider manage OAuth. select_x_folders and select_github_repos save the owner's scope (up to 50 repos).
- **Build** — dropped_triage tries, defers, rejects or restores an idea. dropped_approve_build queues the displayed brief. retry_run resumes the same run. dropped_set_policy enables or pauses automatic builds.
- **Evidence** — attach_capture pins a recording to a revision. read_local_capture streams it. read_taste_clip plays an anonymous A/B clip. vote_taste_pair records a preference. skip_taste_pair reveals without voting. rate_taste records 1–5 stars. dropped_decide records Keep/Drop. dropped_merge requires a separate confirmation for the tested PR head.
