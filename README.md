# Logistics Document Scanner

**Reads shipping documents with a local AI model, checks them with plain code, and files them in a Google Sheet. A person approves anything the code is unsure about.**

Built with n8n and Ollama on an 8 GB MacBook. No paid APIs, and documents never leave the computer.

Entry for **Arbiter Hacks V1 (General Track)**.

> **Demo video (2 min 12 s):** https://youtu.be/OgCCTBU7Q1g

---

## The problem

Freight companies receive bills of lading (the carrier's receipt for the goods) and packing lists (what is in each box). Staff still copy weights, container numbers and ports from these papers into spreadsheets by hand. A single typo in a container number or a weight can hold a shipment at port.

## What it does

- **Reads** a bill of lading or packing list from a photo, screenshot or PDF and pulls out 12 fields: document number, date, shipper, consignee, ports, container numbers, cargo lines and weights.
- **Checks** every value with ordinary code (container check digits, weight totals, real dates, pounds to kilograms).
- **Matches** each packing list to its bill of lading and reports any disagreement.
- **Files** clean documents in a *Processed* tab and doubtful ones in a *Needs Review* tab, with a plain-English reason for each.
- **Chat:** upload documents, approve them (`approve BL-2026-0103`) and ask questions (`how many shipments go to Long Beach?`) in one chat window.

## How it works

The design rule: **the AI only reads; code decides.**

```mermaid
flowchart LR
    A[Upload in chat<br/>photo, screenshot or PDF] --> B[Read the file<br/>PDF: text / image: as is]
    B --> C[Local AI model<br/>qwen3-vl 2B fills a fixed form]
    C --> D[Rule checks in code]
    D --> E[Packing lists matched<br/>to their bill of lading]
    E --> F{All checks pass?}
    F -- yes --> G[(Processed tab)]
    F -- no --> H[(Needs Review tab<br/>with reasons)]
    H --> I[Person types approve<br/>in the chat]
    I -- moved within 2 min --> G
```

Three n8n workflows:

| Workflow | What it does |
| --- | --- |
| **Document Reader** | Reads the file, asks the local model for the fields (as JSON with a fixed schema), runs the rule checks, matches packing lists, saves to the right tab |
| **Shipment Assistance** | The chat: takes uploads, shows a summary card, handles `approve`, answers questions |
| **Approve Reviewed Docs** | Runs every 2 minutes and moves approved rows from *Needs Review* to *Processed* |

For questions, code first picks the relevant rows and computes every count and total; the model only writes the answer sentence. This cut answer time from about 50 s to 3 to 10 s and stopped wrong arithmetic.

## What the code checks

| Check | Example it catches |
| --- | --- |
| Required fields are present | Missing document number or date |
| Real calendar date, converted to YYYY-MM-DD | `08/14/2026` and `14 Aug 2026` become `2026-08-14`; `2026-02-30` is rejected; future dates are flagged |
| Container numbers follow ISO 6346, including the check digit | `TRLU7712045` has a wrong last digit; `400CARTONS` is a package count, not a container |
| Weights in pounds are converted to kg | 18,999 lb saved as 8,618 kg and flagged for a human check |
| Line weights add up to the total (1% tolerance) | Lines add to 17,400 kg but the total says 19,400 kg |
| Shipper ≠ consignee, port of loading ≠ port of discharge | The same value on both sides usually means a misread |
| No duplicated cargo lines | One line copied twice |
| Anything read from a photo gets a human check | Until photo accuracy is proven on more documents |

**Packing list matching** finds the bill of lading by the B/L number printed on the packing list (or by a shared container number) and compares total weight, package count, containers, shipper and consignee.

## Test results

Every test document has a written answer key, and every field was scored against it.

| Date | Test | Result |
| --- | --- | --- |
| Dec 15 | End-to-end run on 3 new documents: a bill of lading (photo), its packing list (PDF), a packing list with no bill of lading, 2 questions, 1 approval | 6 of 6 steps correct |
| Dec 14 | 5 chat questions | 2 of 5 before the fix, 5 of 5 after |
| Dec 14 | 3 packing lists: one match, one weight mismatch, one container mismatch | 3 of 3 correct |
| Dec 13 | Re-test after fixes: 10 made-up documents with traps | 10 of 10 passed, 11.1 s average |
| Dec 13 | 4 public sample documents from the web | No crashes; 1 passed, 3 partly right and all sent to review |
| Dec 11 | First stress test: the same 10 documents | 7 of 10 passed, 87 of 90 fields correct, 11.3 s average |
| Dec 11 | The same 4 public samples | 0 of 4 passed, 2 crashed |

The traps included weights in pounds, a wrong container check digit, package counts printed next to container numbers, a seal number in the container box, a future date and a net weight column next to the gross weight.

Full logs: [`results/v1-stress-test-Dec-11.xlsx`](results/v1-stress-test-Dec-11.xlsx) (before fixes) and [`results/v2-re-test-Dec-13.xlsx`](results/v2-re-test-Dec-13.xlsx) (after). Answer keys are in [`answer-keys/`](answer-keys/).

### Stress test v1 (Dec 11): 7 of 10 passed

87 of 90 fields and 20 of 22 cargo lines were correct. Average read 11.3 s.

| Failure | Document | Likely cause | Confidence | Fixed in v2 |
| --- | --- | --- | --- | --- |
| A package count ("400 CARTONS", "300") saved as an extra container number | S01, S02 | The model copied numbers printed next to the container box | High | Yes |
| Weights printed in pounds saved as kilograms (18,999 kg instead of 8,618 kg) | S04 | Nothing converted units or warned about them | High | Yes: converted, and the document goes to review with a warning |
| A wrong container check digit (TRLU7712045) was not caught | S08 | The rules only checked the format, not the ISO 6346 check digit | High | Yes |

Smaller issues found in the same run: a future date was only a warning on the card, not a review reason (S09); cargo descriptions kept counts and capitals (S10); the card said "1 lines". These are still open.

### Re-test v2 (Dec 13): 10 of 10 passed

All three failures above were fixed, with no regressions on the seven that already passed. Average read 11.1 s (7 to 18 s). S08 now catches all three planted errors.

### Public sample documents (Dec 11 and Dec 13)

Four real-world sample documents from the web, with messy layouts and unusual forms. These are the hardest test.

- v1: 2 of 4 crashed, 0 of 4 passed.
- v2: no crashes. 1 passed, and 3 were only partly right (about 3, 6 and 8 of 9 fields).
- Every partly right document was sent to Needs Review, so no wrong data reached the Processed tab.
- One run invented a container number by copying an example value from my instructions. I removed every example value from the prompt.

### Demo recording (Dec 19)

| Step | Result |
| --- | --- |
| Bill of lading photo (BL-2026-0120) | All fields right, read in 17 s, sent to review because it came from a photo |
| Its packing list as a PDF | All fields right, read in 9 s, weight mismatch caught (20,300 vs 19,950 kg) |
| "does PL-2026-0120 match its bill of lading?" | Correct, with both weights |
| "approve BL-2026-0120" | Moved to Processed within 2 minutes |
| "how many shipments go to Oakland?" | The count (3) was right, but the answer named no document numbers |
| "which shipments go to Oakland?" | Listed a packing list as a shipment and stopped mid-sentence |

The code passed the right list (BL-2026-0103, BL-2026-0108, BL-2026-0120) to the model each time. The likely cause is the small 2B model working with 21 records at once. Confidence: medium. The fix I would try first: when a question names a destination, send the model only the documents for that destination.

## Limitations

- **Poor scans are hard for a 2B model.** Low-quality public samples are mostly not read correctly; the system flags them for a person instead of filing wrong data.
- **Scanned PDFs** (images inside a PDF) are not read yet. Convert them to JPG or PNG first.
- **Order matters:** upload a bill of lading before its packing list, or the packing list reports "No bill of lading found".
- A matching packing list can reach *Processed* before its bill of lading is approved.
- **Questions about many documents are less reliable.** Questions about one document were right in testing, but a question about all shipments to one place can come back without document numbers or cut short (see the Dec 19 results).
- Speed: 9 to 21 s per document on an 8 GB M1 MacBook.

## Tech stack

- [n8n](https://n8n.io) (self-hosted in Docker) for the workflows
- [Ollama](https://ollama.com) running `qwen3-vl:2b-instruct` locally
- Google Sheets for storage
- JavaScript in n8n Code nodes for all checks and matching

## Run it yourself

1. Install Docker and Ollama, then pull the model: `ollama pull qwen3-vl:2b-instruct`
2. Start n8n in Docker. From inside the container, Ollama is at `http://host.docker.internal:11434`.
3. Make a Google Sheet with two tabs, **Processed** and **Needs Review** (the names matter). Header row:
   `processed_at, doc_type, doc_number, issue_date, shipper_name, consignee_name, port_of_loading, port_of_discharge, container_numbers, item_count, total_gross_weight_kg, items_json, needs_review, review_reasons, model_seconds`
   then on *Needs Review* add `approved, moved_to_processed`, and on both tabs add `related_doc_number, total_packages, match_result`.
4. Import the three workflow files (`Document-Reader.json`, `Shipment-Assistance.json`, `Approve-Reviewed-Docs.json`, in the main folder) and connect your own Google Sheets credential.
5. Publish all three, open the Shipment Assistance chat and upload a document from `test-documents/`.

## Repository contents

```
*.json              n8n workflow exports (Document Reader, Shipment Assistance, Approve Reviewed Docs)
code/               the Code node scripts (request builder, Validate, Match packing list, Build summary, Pick relevant rows)
test-documents/     made-up bills of lading and packing lists
answer-keys/        the expected value for every field
results/            stress test results
```

## What I learned

- **Small models copy examples.** A sample container number in my instructions came back as the answer for a document with no container. I removed every example value.
- **Let code do the arithmetic.** The model now only writes sentences around numbers that code has already computed.
- **Answer keys find bugs that look fine by eye,** like pounds saved as kilograms and box counts saved as container numbers.
- **Design for doubt.** Instead of chasing 100% on poor scans, the system says when it is unsure and hands the document to a person.

## Privacy

Everything runs locally. All test documents in this repository are made up; no real company data is included.

## Author

Nguyen Xuan Khoi ([@pucaluca](https://github.com/pucaluca)). Also by me: [Scheduling-AI-Automation-Project](https://github.com/pucaluca/Scheduling-AI-Automation-Project), a dental booking assistant built on the same "AI reads, code decides" idea.

## Copyright

© 2026 Nguyen Xuan Khoi. All rights reserved. You are welcome to read this code to review or learn from it. Please ask me before copying or reusing it in your own project.
