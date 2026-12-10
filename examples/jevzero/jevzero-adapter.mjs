import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Inputs are fixed probability triples. The adapter exercises JevZero's real Decisions
// parser, label policy and service-level merge without making provider requests.
const evaluate = String.raw`
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from jevzero import classifier, decisions
from jevzero.service import MailService
from jevzero.store import Store

# Response vocabulary taken from the pinned Decisions integration fixture.
kinds = ("invoice", "receipt", "statement", "contract", "tax", "identity-or-health",
         "resume", "ticket-or-itinerary", "report-or-slides", "marketing", "photo-or-screenshot", "other")

def fixed_response(case):
    probabilities = {kind: 0.0 for kind in kinds}
    probabilities.update(contract=0.91, other=0.09)
    predicates = {
        "payment_due": case["paymentDue"],
        "signature_requested": case["signatureRequested"],
        "matches_email": 0.9,
        "risk": case["risk"],
    }
    return {
        "answers": [
            {"type": "choice", "name": "kind", "choice": "contract", "confidence": 0.91,
             "probabilities": [{"value": k, "probability": p} for k, p in probabilities.items()]},
            *[{"type": "predicate", "name": k, "probability": p} for k, p in predicates.items()],
            {"type": "score", "name": "sensitivity", "score": 2.1, "confidence": 0.7, "probabilities": []},
        ],
    }

with TemporaryDirectory() as scratch:
    store = Store(Path(scratch))
    service = MailService(store, gmail=None)
    settings = {**service.settings(), "threshold": 0.75}
    observations = []
    for row in json.load(sys.stdin):
        parsed = decisions.parse_answers(fixed_response(row["input"]))
        if parsed["status"] != "classified":
            raise ValueError("Fixed Decisions response could not be parsed")
        attachment = {"filename": "case.pdf", **parsed}
        message = {"approved": False, "result": {"review_reasons": []}, "attachments": [attachment]}
        service.merge_attachment_reasons(message, settings)
        labels, _ = classifier.attachment_labels(message["attachments"], settings["threshold"])
        observations.append({"id": row["id"], "output": {
            "needsReview": bool(message["result"]["review_reasons"]) and not message["approved"],
            "paymentDueLabel": "JevZero/Attachments/Payment due" in labels,
            "reviewRiskLabel": "JevZero/Signals/Review risk" in labels,
        }})
    store.db.close()
print(json.dumps(observations))
`;

const observations = execFileSync('python', ['-B', '-c', evaluate], {
  cwd: process.cwd(),
  input: readFileSync(0),
  timeout: 15000,
  maxBuffer: 1024 * 1024
});
process.stdout.write(observations);
