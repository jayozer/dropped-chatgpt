---
name: build
description: Start or review a Codex experiment using an approved dropped. brief, or request a standalone proof of concept.
---

Read the latest idea and brief together and show the intended change, repository and baseline, constraints, test and success condition. Present the registered benchmark version, fixed cases, primary metric, criterion, and target alongside the user’s proposed success condition. If the registered test is missing, explain what the owner needs to configure and save a fresh brief. The owner approves that exact brief version before an interactive build. Use the app's owner-confirmed approval path; do not manufacture owner identity or an approval token in chat. If the brief changed, surface the new version for review.

Use the build run tools to start or resume Codex, keep its candidate isolated, and report the resulting branch, PR and run status only after the integration returns them. Reuse existing runs on retries. For a standalone POC use the approved acceptance test. Unattended candidate creation is permitted only inside the owner's saved policy after the second fit check. Never merge during a build.

Call `dropped_build_options` for the current workspace. Let the owner choose the method in the brief panel. Interactive runs default to their signed-in local ChatGPT plan. The API-key Docker gateway bills the configured project. A personal Docker subscription requires its own configured sign-in. If the selected method is unavailable, explain its setup or let the owner choose another. Preserve the selected method through retries.
