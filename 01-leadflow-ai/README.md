# 01 — LeadFlow AI (n8n v2.50 Reference Architecture)

> **Verification Boundary**: Self-initiated n8n v2.50 reference architecture verified in a local REST API sandbox. Not live-vendor-tested yet; live deployment requires client vendor accounts, credentials, and environment variables.

![LeadFlow AI Overview](./leadflow-01-cover.png)

## Exported n8n Workflows
Exported directly from `n8n v2.50.15` (local instance owner metadata stripped; all nodes, expressions, and routing intact):
1. [`leadflow-main-pipeline.json`](./leadflow-main-pipeline.json) — B2B lead webhook intake, email format validation (`HTTP 400`), rolling 24h HubSpot dedup (`last_leadflow_at`), Apollo + OpenAI JSON qualification scoring, Slack Block Kit review payload, and Gmail RFC-2822 MIME draft creation.
2. [`leadflow-hitl-decision.json`](./leadflow-hitl-decision.json) — Env-authenticated (`$env.HITL_CALLBACK_SECRET` → `401`/`500`, no hardcoded fallback) & anti-replay (`404`/`409`) approval callback sending RFC-2822 base64url MIME to Gmail + Google Sheets v4 2D `AuditLog`.
3. [`leadflow-error-handler.json`](./leadflow-error-handler.json) — Native n8n `Error Trigger` catching upstream `429`/API failures into Slack `#ops-alerts` + Google Sheets v4 2D `DeadLetterQueue`.

## Real n8n Canvas & Execution Proof
| Main Workflow Canvas | Execution Trace (incl. Injected 429 Error DLQ Test) |
| :---: | :---: |
| ![LeadFlow Canvas](./leadflow-02-canvas.png) | ![LeadFlow Executions](./leadflow-03-execution.png) |

## Sandbox-Verified Controls
- **Email Format Validation**: Rejects malformed inputs (`not-an-email@`, `a@b`, `@domain.com`) with `HTTP 400` (0 CRM/LLM calls).
- **Rolling 24-Hour Dedup**: Evaluates `Date.now() - Date.parse(last_leadflow_at) < 24h` instead of a UTC calendar-date key.
- **Core Payload Formats**: Gmail RFC-2822 base64url `raw` / `message.raw`, Google Sheets v4 2D `values` arrays (`valueInputOption=USER_ENTERED`), Slack Block Kit review payload, and HubSpot CRM v3 Contacts.
- **Callback Security & Anti-Replay**: Missing/invalid `x-hitl-secret` → `401` (unset env var → `500`); invalid action typo (`'aprove'`) → `400`; forged `approvalId` → `404`; parallel double-approve (`Promise.all`) → `1×200` + `1×409` (`gmailSent = 1`).

## Live Deployment Adaptation Notes
- **Slack Interactivity**: Wire Slack's `application/x-www-form-urlencoded` `payload` parser and `X-Slack-Signature` (Signing Secret) verification for live button clicks.
- **HubSpot**: Pre-create custom contact properties (`last_leadflow_at`, `leadflow_score`, `leadflow_tier`) and switch writes to HubSpot's batch upsert or search-then-PATCH pattern.
- **State Store**: Back `/_state/hitl-approvals` with Postgres, Redis, or Supabase.
