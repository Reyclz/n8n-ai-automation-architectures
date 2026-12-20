# 03 — ClipForge AI (n8n v2.50 Reference Architecture · Sandbox Prototype)

> **Verification Boundary**: Self-initiated n8n v2.50 reference architecture verified in a local REST API sandbox using synchronous HTTP 200 media adapter stubs (**no live MP3/MP4 video is rendered locally**). Not live-vendor-tested yet; live deployment requires client vendor accounts and async/binary adapters.

![ClipForge AI Overview](./clipforge-01-cover.png)

## Exported n8n Workflows
Exported directly from `n8n v2.50.15` (local instance owner metadata stripped; all nodes, expressions, and routing intact):
1. [`clipforge-video-pipeline.json`](./clipforge-video-pipeline.json) — Server-enforced atomic budget reserve/settle, Sheets v4 `PromptFeedbackMemory` read-back into OpenAI prompt, claim-risk gate with atomic `$2.09` refund on blocks, parallel media adapter merge, Slack Block Kit review payload, and Sheets v4 ledger write.
2. [`clipforge-publish-decision.json`](./clipforge-publish-decision.json) — Env-authenticated (`$env.PUBLISH_CALLBACK_SECRET` → `401`/`500`, no hardcoded fallback) & anti-replay (`404`/`409`) publish decision callback.
3. [`clipforge-analytics-feedback.json`](./clipforge-analytics-feedback.json) — Nightly hook retention sync writing Google Sheets v4 2D rows to `PromptFeedbackMemory`.

## Real n8n Canvas & Execution Proof
| Video Orchestration Canvas | Execution Trace (Reserve, Claim-Risk Refund & Review) |
| :---: | :---: |
| ![ClipForge Canvas](./clipforge-02-canvas.png) | ![ClipForge Executions](./clipforge-03-execution.png) |

## Sandbox-Verified Controls & Explicit Prototype Scope
- **12-Way Concurrency & Cap-Injection Test**: Under a server-side `$6.50` cap, 12 simultaneous requests injecting `{ dailyCostCapUsd: 9999 }` ignore the caller override, atomically grant **3 reservations (`$6.45 <= $6.50`)**, and halt the remaining 9.
- **Closed Analytics Feedback Loop**: `sync-analytics` writes top 3s-retention hooks into `PromptFeedbackMemory`, and the main video pipeline reads those rows back into the OpenAI prompt (`feedbackHooksUsed >= 1`).
- **Explicit Sandbox Prototype Boundary**: Unit costs (`$0.06` / `$2.15`) are configurable estimates (not live vendor billing APIs). ElevenLabs binary TTS, Runway async polling, Creatomate rendering, Drive multipart upload, and social publishing are modeled via synchronous HTTP 200 adapter stubs — **no real MP3/MP4 video is rendered locally**.

## Live Deployment Adaptation Notes
- **Media Vendors**: Replace synchronous stubs with vendor-specific binary/async polling or webhook callbacks (ElevenLabs audio buffer → S3/R2, Runway task polling, Creatomate render webhook, Drive multipart upload).
- **Slack Interactivity & State Store**: Wire Slack Signing Secret + form payload verification for live review clicks, and back budget/review state with Postgres, Redis, or Supabase.
