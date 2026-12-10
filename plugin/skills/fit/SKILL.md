---
name: fit
description: Match a saved idea to selected projects and recommend the smallest worthwhile experiment.
---

Read dropped_shortlist and dropped_list_ideas first. To assess an unscored idea, inspect its source with dropped_get_idea. If it is a bare link, use dropped_read_source and disclose retrieval failures. Then use list_github_repos and get_repo_evidence for the selected repo. Quote an exact passage from each. Propose a concrete connection and a bounded test via dropped_verify_fit. State whether alignment was explicit or inferred. Use the server's verified result, stored score and breakdown.

In an interactive check, return up to three verified outstanding ideas in rank order for the requested project or selection. Include fewer when fewer qualify. For each, show the supporting quote and provenance, the project and pinned file, the score breakdown and rationale, and the smallest test. Offer Try this, Revisit later with a date, or Reject through the owner controls. The remaining ideas stay outstanding. The morning routine returns one best fit. Tell the user when nothing fits. A high fit score is a reason to try an experiment, not evidence the proposed change improves a project. Only create a standalone proof of concept on the user's request.
