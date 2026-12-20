# n8n AI Workflow Automation Reference Architectures

Self-initiated **n8n v2.50** reference architectures (8 exported workflow JSONs across 3 end-to-end systems) built and verified against a local REST API sandbox covering input validation, concurrency races, callback authentication, replay protection, and error handling.

> **Honest Scope & Verification Boundary**
> All 8 workflows were imported into, activated on, executed inside, and exported directly from real `n8n v2.50.15`, then verified against the included local REST sandbox (`sandbox-api/server.mjs`). **No live paid vendor accounts were connected during testing** — production deployment requires client vendor accounts, credentials, and adapter wiring noted in each project README.

---

## Included Reference Systems

| # | Architecture | Workflows | Key Sandbox-Verified Patterns |
| :-: | :--- | :---: | :--- |
| **01** | [**LeadFlow AI**](./01-leadflow-ai/) — B2B Lead Scoring, HubSpot Sync & HITL | 3 | Email validation (`400`), rolling 24h timestamp dedup, OpenAI JSON scoring, Gmail RFC-2822 MIME, env-auth anti-replay HITL callback (`401/404/409`), `429` Error Trigger → Sheets v4 DLQ |
| **02** | [**ClinicDesk AI**](./02-clinicdesk-ai/) — Multilingual WhatsApp Booking & Guardrail | 2 | EN/FR/ZH locale detection, Airtable FAQ lookup, pre-LLM clinical guardrail (0 Claude calls on covered terms), `claude-sonnet-5-5`, Calendar Free/Busy + sandbox `HTTP 409` slot lock (5×2 concurrency), Airtable `filterByFormula` + `PATCH` reminders |
| **03** | [**ClipForge AI**](./03-clipforge-ai/) — AI Content Pipeline & Atomic Budget Guard | 3 | Server-side atomic budget reserve/settle (12-way concurrency safe, ignores caller cap overrides), Sheets v4 feedback read-back into OpenAI prompts, claim-risk auto-refund, parallel HTTP media stubs (no live MP4 rendered), env-auth anti-replay publish callback |

---

## Visual Previews

### 01 · LeadFlow AI
[![LeadFlow AI](./01-leadflow-ai/leadflow-01-cover.png)](./01-leadflow-ai/)

### 02 · ClinicDesk AI
[![ClinicDesk AI](./02-clinicdesk-ai/clinicdesk-01-cover.png)](./02-clinicdesk-ai/)

### 03 · ClipForge AI
[![ClipForge AI](./03-clipforge-ai/clipforge-01-cover.png)](./03-clipforge-ai/)

---

## Local Sandbox Quickstart (Optional)

You can inspect and import any of the 8 `.json` workflow files directly into your own `n8n` instance, or run the included zero-dependency Node.js local REST sandbox (`Node.js 20+`) to test endpoints locally:

```bash
# 1. Start the local REST API sandbox & atomic state store (default port 4100)
node sandbox-api/server.mjs

# 2. Copy .env.example to your local n8n environment and set your own random secrets
cp .env.example .env
# Required for authenticated callbacks (workflows fail closed with HTTP 500 if unset):
#   HITL_CALLBACK_SECRET=<your-random-secret>
#   PUBLISH_CALLBACK_SECRET=<your-random-secret>
#   N8N_BLOCK_ENV_ACCESS_IN_NODE=false

# 3. Import any *.json workflow file from 01-leadflow-ai/, 02-clinicdesk-ai/, or 03-clipforge-ai/ into n8n
```

---

## Live Production Notes
- **Slack Interactivity**: Production Slack buttons use `application/x-www-form-urlencoded` `payload` + `X-Slack-Signature` verification rather than custom JSON headers.
- **HubSpot**: Production contact sync requires pre-created custom properties (`last_leadflow_at`, `leadflow_score`, `leadflow_tier`) and batch upsert / search-then-PATCH.
- **WhatsApp >24h Reminders**: Meta Cloud API requires pre-approved `type: "template"` messages outside the 24-hour customer-care window.
- **Calendar & State Persistence**: Back slot locks, HITL states, and daily budget ledgers with Postgres, Redis, or Supabase (with UTC interval locks for overlapping bookings).
- **ClipForge Media Adapters**: Replace synchronous HTTP 200 stubs with real async polling / webhook callbacks for ElevenLabs, Runway, Creatomate, Google Drive, and social publishing.

## License
MIT License — see [`LICENSE`](./LICENSE).
