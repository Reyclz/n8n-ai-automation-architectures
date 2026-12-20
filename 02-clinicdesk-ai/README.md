# 02 — ClinicDesk AI (n8n v2.50 Reference Architecture)

> **Verification Boundary**: Self-initiated n8n v2.50 reference architecture verified in a local REST API sandbox. Not live-vendor-tested yet; live deployment requires client vendor accounts, credentials, and environment variables.

![ClinicDesk AI Overview](./clinicdesk-01-cover.png)

## Exported n8n Workflows
Exported directly from `n8n v2.50.15` (local instance owner metadata stripped; all nodes, expressions, and routing intact):
1. [`clinicdesk-whatsapp-router.json`](./clinicdesk-whatsapp-router.json) — EN/FR/ZH WhatsApp webhook router with deterministic pre-LLM clinical guardrail, Anthropic Claude (`$env.ANTHROPIC_MODEL || claude-sonnet-5-5`) JSON parser, Google Calendar Free/Busy + sandbox `HTTP 409` slot-conflict handling, Airtable booking writeback, and Slack escalation.
2. [`clinicdesk-reminder-cron.json`](./clinicdesk-reminder-cron.json) — 15-minute schedule + manual trigger using official Airtable `filterByFormula`, localized EN/FR/ZH reminder payloads, and Airtable `PATCH` idempotency writeback.

## Real n8n Canvas & Execution Proof
| WhatsApp Router Canvas | Execution Trace (Booking, FAQ & Zero-LLM Guardrail) |
| :---: | :---: |
| ![ClinicDesk Canvas](./clinicdesk-02-canvas.png) | ![ClinicDesk Executions](./clinicdesk-03-execution.png) |

## Sandbox-Verified Controls
- **EN/FR/ZH Pre-LLM Guardrail**: Blocks covered clinical/medication queries (e.g., EN/FR/ZH antibiotic & symptom prompts) BEFORE calling Claude (**0 Claude calls**, logs `HIGH_CLINICAL` escalation + Slack alert).
- **FAQ vs. Booking Accuracy**: Pricing and hours questions route to `FAQ_ANSWERED` using Airtable FAQ context with 0 bookings created.
- **5×2 Concurrent Exact-Slot Race Test**: 10 simultaneous requests across 5 distinct slot strings yield **5 `BOOKING_CONFIRMED` + 5 `SLOT_CONFLICT_BLOCKED`** via atomic `HTTP 409 Conflict` handling in the sandbox.
- **Multilingual Reminders + `filterByFormula`**: Dispatches localized EN/FR/ZH payloads and `PATCH`es `Reminder48hSent=true` idempotently.

## Live Deployment Adaptation Notes
- **WhatsApp >24h Reminders**: Meta's Cloud API requires pre-approved `type: "template"` messages outside the 24-hour customer-care window; swap the reminder node's `type: "text"` payload for client-approved Meta template IDs.
- **Calendar Concurrency**: Normalize timestamps to UTC and enforce an overlapping interval exclusion constraint (e.g., Postgres `EXCLUDE USING gist` or Redis interval lock) alongside Google Calendar Free/Busy.
- **Medical Guardrail**: Expand client-specific medication/symptom dictionaries and keep Claude's safety prompt + low-confidence escalation active as a second defense layer.
