# Dropped presentation notes

*Onsite demo, December 10, 2026. The JevZero results below come from the measured experiment.*

## Why I’m building Dropped

I find AI tools, papers, and model updates on X while I’m walking my dog, watching TV, or looking after my eight-month-old. I can bookmark a post in a few seconds. Trying it on a project takes a different kind of afternoon.

By the time I’m back at my desk, I might have three ideas for the same unfinished project. I’ve forgotten why I saved one. Another sounds promising, but I have no idea whether it fits my code. What I want to ask in ChatGPT is, “Which of these is worth an hour on *this* project?” And when I come back tomorrow, I want to know what I tried and whether it helped.

## How a session works

```mermaid
flowchart TD
    save["Save a link in chat or sync selected X bookmarks"] --> inbox["Find · browse saved ideas"]
    inbox --> fit["Judge · verify the source and check repo evidence"]
    fit -->|Interactive| shortlist["Rank up to three fits for my project"]
    shortlist -->|Try this| discuss["Discuss · refine the test and approve the brief"]
    shortlist -->|Revisit later| later["Pause until my chosen date"]
    shortlist -->|Reject| reject["Exclude until I restore it"]
    fit -->|Auto mode opted in| auto{"Does an outstanding idea meet my rules?"}
    auto -->|No| report["Report no qualifying fit"]
    auto -->|Yes| top["Pick the top eligible idea for this run"]
    discuss --> log["Save the brief and log the experiment"]
    top --> log
    log --> build["Build · one Codex worker owns the branch"]
    build --> prove["Prove · run both revisions on the same cases"]
    prove --> review["Review scores, example outputs, and Capture footage"]
    review --> decide["Decide · I record Keep or Drop with the evidence"]
    decide -->|If I choose to merge| merge["Confirm the reviewed PR in chat"]
```

The diagram follows an existing repo. If no idea fits, Dropped can say so. If I choose to explore a standalone idea, the worker can build a small proof of concept and run its acceptance test. In v1.0 I can get a morning fit check in ChatGPT. Automatic builds require my opt-in.

## Decisions to explain to the judges

- **Why show three?** I can browse the whole inbox, but when I ask what to try, I want a short, ranked choice. Picking one leaves the others available. Revisit later and Reject carry over to future syncs and automatic runs.
- **Why keep one conversation?** I might pick the second idea and say, “This is the idea that could help me finish the feature I’ve been putting off.” The discuss skill saves that tradeoff in the brief. One Codex worker gets the brief, the test, and the repo revision. Dropped keeps the brief and run history in SQLite on its local MCP server, so tomorrow’s chat can pick up where I left off.
- **What makes the evidence convincing?** ChatGPT explains the fit. MCP tools verify the quote and repo reference. A benchmark runner measures both revisions with the same inputs and scoring code. In the side panel I can see how the original and new versions handled the same task in my project. The Capture clip points back to that run.
- **How much do I delegate?** In auto mode I choose the eligible repos and threshold. Dropped logs each experiment before building, so the next run can take the next outstanding idea. I own the final Keep or Drop decision and authorize any merge separately.

## One-minute product demo

**Save the idea. Test it on a real project.**

| Time | What to show |
| --- | --- |
| 0–5 s | Open on the real JevZero draft and the five-case result, 3/5 → 5/5. It is waiting for the owner to decide. |
| 5–15 s | Rewind to the exact `@dropped` prompt that saved the source. Show the conversation beside its entry in **My drops**, then show the selected X folder as a second way in. |
| 15–45 s | Show why the saved idea fits a selected project. Open the evidence, show **Try this**, **Revisit later** and **Reject**, then discuss the smallest test. Show how the owner opts into a scheduled check, chooses eligible repos and sets the automatic-build score threshold. |
| 45–60 s | Review the actual signature-routing draft. Compare the case at 0.65 with the control at 0.64, show how to discuss a case, then hold on the draft and its owner’s decision. |

The chat footage comes from a real local Codex session using Dropped. Local scheduled checks need the desktop app and computer running. The signature-routing draft came from the original approved experiment. The policy shown demonstrates how an owner can opt in to future automatic builds.

**What OpenAI contributed.** ChatGPT proposed the fit and test. Dropped verified the source and repository passages. Codex generated the candidate on its own branch. The fixed benchmark produced the scores. The recorded JevZero build used the API-backed worker. We also verified the signed-in subscription builder in a separate disposable experiment. [End-to-end walkthrough](docs/end-to-end-test.md)

## After the demo — v1.1

When I’m back out walking the dog, I want to ping my Dot: “What did Dropped try, and is there a PR for me?” The v1.1 milestone is a read-only reply backed by a real run, with the evidence I need to open the review. The v1.0 demo shows that review in ChatGPT.

[Design decisions](decisions.md) · [Plugin Creator prompt](PLUGIN_CREATOR_PROMPT.md)
