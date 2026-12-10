// These flags describe user-visible effects, including work the tool queues.
// Provider reads are bounded by the owner's authorized folders and repositories.
const read = {readOnlyHint: true, destructiveHint: false, openWorldHint: false};
const append = {readOnlyHint: false, destructiveHint: false, openWorldHint: false};
const change = {readOnlyHint: false, destructiveHint: true, openWorldHint: false};
const openChange = {readOnlyHint: false, destructiveHint: true, openWorldHint: true};

const byName = {
  dropped_unlock_controls: append,
  dropped_request_panel_access: append,
  dropped_claim_panel_access: change,

  // Saving the same URL can replace its previous source text.
  dropped_save_idea: change,
  dropped_list_ideas: read,
  dropped_get_idea: read,
  dropped_read_source: openChange, // Fetches an arbitrary saved URL and replaces the snapshot.
  dropped_verify_fit: change,
  dropped_shortlist: read,
  dropped_triage: change,
  dropped_note: append,
  dropped_assign_project: change,
  dropped_save_brief: append, // Each revision is retained.
  dropped_build_options: read,
  dropped_decide: change,
  dropped_policy: read,
  dropped_set_policy: change,
  dropped_morning: read,

  // A queued build can spend model allowance and publish a branch and draft PR.
  dropped_approve_build: openChange,
  dropped_auto_run: openChange,
  retry_run: openChange,
  dropped_merge: openChange,

  provider_status: read,
  connect_provider: change, // Starting a new flow invalidates the previous consent link.
  disconnect_provider: change,
  list_x_folders: read,
  select_x_folders: change,
  sync_x_bookmarks: change, // Updates previously imported posts when their text changes.
  list_github_repos: read,
  select_github_repos: change,
  get_repo_evidence: read,
  list_repo_files: read,

  get_run: read,
  list_idea_runs: read,
  get_benchmark: read,
  get_candidate_changes: read,
  read_local_capture: read,
  attach_capture: change, // Stores or replaces a link locally, without fetching it.
  get_taste_review: read,
  read_taste_clip: read,
  vote_taste_pair: change, // The blind vote and reveal are final for the pair.
  skip_taste_pair: change,
  rate_taste: change,

  dropped_workspace: read,
  dropped_workspace_home: read,
  dropped_open_inbox: read,
  dropped_idea_mentions: read,
  dropped_public_demo: read,
};

export function toolAnnotations(name) {
  if (!Object.hasOwn(byName, name)) throw new Error('Missing MCP tool annotations for ' + name);
  return byName[name];
}
