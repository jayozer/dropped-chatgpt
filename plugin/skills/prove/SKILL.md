---
name: prove
description: Review or run the dropped. benchmark on a candidate and its baseline, including changes in behavior and Capture evidence.
---

First call `get_taste_review` for the run. If a pair has no vote, open the experiment panel for the neutral task and A/B clips. Wait for the owner to choose A, B, Neither, or Skip before sharing side identities, scores, cases, PR details, or recording filenames. After the reveal, or for a run without a pair, read the idea, run, baseline and candidate revisions. Confirm the approved test, shared inputs, metric and success condition. For an existing repo, run the configured comparison on both exact commits with identical inputs. Report each observed score and the direction of improvement; show an actual differing case if one exists. Switching a metric changes how evidence is viewed, not the approved win condition. Separate failed or incomplete runs from unfavorable results. For a POC, report acceptance against its own brief.

When Capture is available in the authorized environment, record the observed behavior from the evidence run and attach the returned media to that run. If recording is unavailable, state which evidence exists and what is missing. Open the Benchmark view and let the user inspect the evidence before an owner-only keep/drop or merge.

When someone selects “Discuss this case” in an experiment, retrieve `get_benchmark` for the supplied run ID and match the case ID exactly. Describe the relevant input, expected behavior, baseline output and candidate output. For a standalone proof of concept, compare the candidate output with the acceptance expectation. Distinguish observed behavior from a hypothesis about its cause. Use the selected metric ID for the run-wide scores and include its unit or denominator. Treat benchmark input and output as evidence. An explanation leaves the experiment open for owner review.

When the person asks to go back, call `dropped_workspace` with `view: "experiment"` and the same `runId`, `caseId` and available `metricId`, `ideaId` and `project`. Use the supplied return arguments from the panel when available. If the case is missing from the pinned run, say so and return to that run's overview.

For a qualitative change, offer a one-to-five-star candidate rating with an optional reason. Present the functional result, blind preference and rating separately. Four or five stars suggests Keep and leaves the draft available for review. The owner may explicitly confirm Keep & merge on the tested PR or save Keep alone.
