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

## One-minute demo on my project

I saved an OpenAI Developers post about turning model decisions into routes and labels. My JevZero project already recognized signature requests on attachments. We tested whether those requests reached human review.

| Time | Action and narration |
| --- | --- |
| 0–10 s | Open the saved idea. “I bookmark things while I’m away from my desk. I want to know which one could help something I already built.” |
| 10–22 s | Open the source quote and JevZero evidence. Show the brief that connects an existing signature score to the review queue. |
| 22–40 s | Open the experiment. Five fixed cases ran on each revision. Correct review routes and labels went from 3/5 to 5/5. At 0.65 the candidate sends the contract to review. At 0.64 it stays out unless another review rule applies. |
| 40–52 s | Open the cutoff case. Send it to chat, ask “Why did this one change?”, then return to the same case. Play the reviewed Capture clip if time allows. |
| 52–60 s | Show draft PR #1 awaiting a human decision. “I can open the code and see the evidence before I decide whether to keep it.” |

**What OpenAI contributed.** ChatGPT proposed the fit and test. Dropped verified the source and repository passages. Codex generated the candidate on its own branch. The fixed benchmark produced the scores. The recorded JevZero build used the API-backed worker. We also verified the signed-in subscription builder in a separate disposable experiment. [End-to-end walkthrough](docs/end-to-end-test.md)

## After the demo — v1.1

When I’m back out walking the dog, I want to ping my Dot: “What did Dropped try, and is there a PR for me?” The v1.1 milestone is a read-only reply backed by a real run, with the evidence I need to open the review. The v1.0 demo shows that review in ChatGPT.

[Design decisions](decisions.md) · [Plugin Creator prompt](PLUGIN_CREATOR_PROMPT.md)
