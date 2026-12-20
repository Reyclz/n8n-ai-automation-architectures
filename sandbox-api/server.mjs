import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function createInitialState() {
  return {
    config: {
      forceHubspotError: false,
      dailyCostCapUsd: Number(process.env.DAILY_COST_CAP_USD || 10.0),
      demoDelayMs: Number(process.env.SANDBOX_DEMO_DELAY_MS || 0),
    },
    requestLog: [],
    hubspotContacts: [],
    slackMessages: [],
    gmailSent: [],
    gmailDrafts: [],
    whatsappMessages: [],
    calendarEvents: [
      {
        id: 'gcal_seed_1',
        iCalUID: 'slot-primary-2026-12-21T09:30:00Z@clinicdesk.local',
        summary: 'Annual Checkup — Claire Moreau',
        start: { dateTime: '2026-12-21T09:30:00Z' },
        end: { dateTime: '2026-12-21T10:15:00Z' },
      },
    ],
    // Unique atomic slot lock index keyed by `${calendarId}::${slotStartIso}`
    slotLocks: new Set(['primary::2026-12-21T09:30:00Z']),
    // Atomic HITL & Video Review state stores (server-side source of truth; prevents forging & replay)
    hitlApprovals: new Map(),
    videoReviews: new Map(),
    // Atomic daily budget ledger keyed by YYYY-MM-DD -> { reservedUsd, spentUsd, reservations: Map }
    budgetByDay: new Map(),
    airtable: {
      ClinicFAQKnowledge: [
        {
          id: 'rec_faq_1',
          fields: {
            Topic: 'pricing',
            EN: 'Standard dental cleaning & checkup is €75 (up to 70% covered by Carte Vitale + mutuelle).',
            FR: 'Détartrage & bilan complet : 75 € (prise en charge Carte Vitale + mutuelle).',
            ZH: '常规洗牙与口腔检查费用为 €75（支持医保与补充险报销）。',
          },
        },
        {
          id: 'rec_faq_2',
          fields: {
            Topic: 'hours',
            EN: 'Open Mon–Fri 08:30–19:00 and Sat 09:00–14:00 CET at 14 Rue de la Paix, Annecy.',
            FR: 'Ouvert lun–ven 8h30–19h00, sam 9h00–14h00 (14 Rue de la Paix, Annecy).',
            ZH: '营业时间：周一至周五 08:30–19:00，周六 09:00–14:00。',
          },
        },
      ],
      AppointmentsAndReminders: [
        {
          id: 'rec_appt_seed_fr',
          fields: {
            PatientName: 'Claire Moreau',
            Phone: '+33612445501',
            Locale: 'fr',
            Treatment: 'Annual Checkup',
            SlotStart: '2026-12-21T09:30:00Z',
            CalendarEventId: 'gcal_seed_1',
            Status: 'CONFIRMED',
            Reminder48hSent: false,
            Reminder24hSent: false,
            Reminder3hSent: false,
            NextReminderDue: '2026-12-18T00:00:00Z',
          },
        },
        {
          id: 'rec_appt_seed_zh',
          fields: {
            PatientName: 'Lin Wei',
            Phone: '+8613800138001',
            Locale: 'zh',
            Treatment: '常规洗牙',
            SlotStart: '2026-12-21T14:00:00Z',
            CalendarEventId: 'gcal_seed_zh',
            Status: 'CONFIRMED',
            Reminder48hSent: false,
            Reminder24hSent: false,
            Reminder3hSent: false,
            NextReminderDue: '2026-12-18T00:00:00Z',
          },
        },
      ],
      HumanEscalations: [],
    },
    // Real Google Sheets 2D `values` matrix per sheet name (header row at index 0)
    sheets: {
      AuditLog: [['timestamp', 'approvalId', 'email', 'company', 'tier', 'score', 'status', 'reviewer', 'gmailId']],
      DeadLetterQueue: [['timestamp', 'workflowName', 'executionId', 'failedNode', 'httpCode', 'severity', 'message']],
      CostAndPublishLedger: [['date', 'reservationId', 'videoId', 'slug', 'topic', 'factScore', 'estimatedCostUsd', 'status', 'driveUrl']],
      PromptFeedbackMemory: [['date', 'topHook', 'bestRetention3s', 'rankedHooksJson']],
    },
    driveFiles: [],
    bufferUpdates: [],
    analyticsPosts: [
      { id: 'post_1', hook: 'Stop letting AI bots email clients blindly', hookRetention3s: 79, completionRate: 54, channel: 'TikTok' },
      { id: 'post_2', hook: 'Self-hosted n8n vs $800/mo Zapier bill', hookRetention3s: 74, completionRate: 51, channel: 'YT Shorts' },
      { id: 'post_3', hook: '3 AI workflow mistakes breaking automations', hookRetention3s: 71, completionRate: 48, channel: 'IG Reels' },
    ],
  };
}

function getDayBudget(state, day) {
  if (!state.budgetByDay.has(day)) {
    state.budgetByDay.set(day, { committedUsd: 0, reservedUsd: 0, reservations: new Map() });
  }
  return state.budgetByDay.get(day);
}

// Minimal valid binary payloads so sandbox media URLs return HTTP 200 with real content-type (never 404)
const MINIMAL_MP3_HEADER = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00]);
const MINIMAL_MP4_FTYP = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
  0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);

export function createSandboxServer() {
  let state = createInitialState();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const sendJson = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };

    let rawBody = '';
    for await (const chunk of req) rawBody += chunk;
    let body = {};
    if (rawBody) {
      try { body = JSON.parse(rawBody); } catch { body = { raw: rawBody }; }
    }

    if (!url.pathname.startsWith('/_sandbox/') && !url.pathname.startsWith('/media/')) {
      state.requestLog.push({
        at: new Date().toISOString(),
        method: req.method,
        path: url.pathname + url.search,
        body,
      });
    }

    try {
      // --- Sandbox Control & Media Serving ---
      if (req.method === 'GET' && url.pathname === '/_sandbox/health') {
        return sendJson(200, { ok: true, service: 'contract-accurate-api-sandbox-v2' });
      }
      if (req.method === 'GET' && url.pathname === '/_sandbox/state') {
        const budgetSummary = {};
        for (const [day, b] of state.budgetByDay.entries()) {
          budgetSummary[day] = {
            capUsd: state.config.dailyCostCapUsd,
            committedUsd: Number(b.committedUsd.toFixed(2)),
            reservedUsd: Number(b.reservedUsd.toFixed(2)),
            totalAllocatedUsd: Number((b.committedUsd + b.reservedUsd).toFixed(2)),
            reservationCount: b.reservations.size,
          };
        }
        return sendJson(200, {
          ...state,
          slotLocks: Array.from(state.slotLocks),
          hitlApprovals: Object.fromEntries(state.hitlApprovals),
          videoReviews: Object.fromEntries(state.videoReviews),
          budgetByDay: budgetSummary,
        });
      }
      if (req.method === 'POST' && url.pathname === '/_sandbox/reset') {
        const prevCap = body.keepCap ? state.config.dailyCostCapUsd : Number(process.env.DAILY_COST_CAP_USD || 10.0);
        state = createInitialState();
        state.config.dailyCostCapUsd = prevCap;
        return sendJson(200, { ok: true, reset: true, dailyCostCapUsd: state.config.dailyCostCapUsd });
      }
      if (req.method === 'POST' && url.pathname === '/_sandbox/config') {
        if (typeof body.forceHubspotError === 'boolean') state.config.forceHubspotError = body.forceHubspotError;
        if (typeof body.dailyCostCapUsd === 'number' && body.dailyCostCapUsd > 0) {
          state.config.dailyCostCapUsd = Number(body.dailyCostCapUsd.toFixed(2));
        }
        if (typeof body.demoDelayMs === 'number' && body.demoDelayMs >= 0 && body.demoDelayMs <= 3000) {
          state.config.demoDelayMs = Math.round(body.demoDelayMs);
        }
        return sendJson(200, { ok: true, config: state.config });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
        const isMp3 = url.pathname.endsWith('.mp3');
        res.writeHead(200, { 'Content-Type': isMp3 ? 'audio/mpeg' : 'video/mp4' });
        return res.end(isMp3 ? MINIMAL_MP3_HEADER : MINIMAL_MP4_FTYP);
      }

      // Optional realistic external-API latency for live UI demos (default 0ms; never affects E2E speed)
      if (state.config.demoDelayMs > 0 && !url.pathname.startsWith('/_sandbox/')) {
        await new Promise((r) => setTimeout(r, state.config.demoDelayMs));
      }

      // --- Atomic State Stores (Production equivalent: Postgres / Redis / Supabase) ---
      // A. Atomic LeadFlow HITL Approval Store (prevents forging + replay + concurrent double-send)
      if (req.method === 'POST' && url.pathname === '/_state/hitl-approvals') {
        const id = body.approvalId || `apr_${crypto.randomBytes(5).toString('hex')}`;
        const rec = {
          approvalId: id,
          status: 'PENDING_APPROVAL',
          email: body.email,
          company: body.company,
          tier: body.tier,
          score: body.score,
          subject: body.subject,
          draftBody: body.draftBody,
          createdAt: new Date().toISOString(),
        };
        state.hitlApprovals.set(id, rec);
        return sendJson(201, rec);
      }
      if (req.method === 'POST' && url.pathname.startsWith('/_state/hitl-approvals/') && url.pathname.endsWith('/claim')) {
        const id = decodeURIComponent(url.pathname.split('/')[3] || '');
        const rec = state.hitlApprovals.get(id);
        if (!rec) return sendJson(404, { error: `Approval '${id}' not found`, code: 'NOT_FOUND' });
        if (rec.status !== 'PENDING_APPROVAL') {
          return sendJson(409, { error: `Approval '${id}' already decided (${rec.status})`, code: 'ALREADY_DECIDED', currentStatus: rec.status });
        }
        const action = String(body.action || '').toLowerCase();
        if (action !== 'approve' && action !== 'reject') {
          return sendJson(400, { error: `Invalid action '${body.action}'` });
        }
        // Atomic single-thread state transition
        rec.status = action === 'approve' ? 'APPROVED_CLAIMED' : 'REJECTED_BY_HUMAN';
        rec.reviewer = String(body.reviewer || 'Sales Rep');
        rec.decidedAt = new Date().toISOString();
        return sendJson(200, rec);
      }

      // B. Atomic ClipForge Video Review Store (prevents approving non-existent or already-published videos)
      if (req.method === 'POST' && url.pathname === '/_state/video-reviews') {
        const id = body.videoId || `vid_${crypto.randomBytes(4).toString('hex')}`;
        const rec = {
          videoId: id,
          status: 'READY_FOR_REVIEW',
          slug: body.slug,
          topic: body.topic,
          hook: body.hook,
          mediaUrl: body.mediaUrl,
          caption: body.caption,
          scheduledAt: body.scheduledAt,
          createdAt: new Date().toISOString(),
        };
        state.videoReviews.set(id, rec);
        return sendJson(201, rec);
      }
      if (req.method === 'POST' && url.pathname.startsWith('/_state/video-reviews/') && url.pathname.endsWith('/claim')) {
        const id = decodeURIComponent(url.pathname.split('/')[3] || '');
        const rec = state.videoReviews.get(id);
        if (!rec) return sendJson(404, { error: `Video '${id}' not found`, code: 'NOT_FOUND' });
        if (rec.status !== 'READY_FOR_REVIEW') {
          return sendJson(409, { error: `Video '${id}' already decided (${rec.status})`, code: 'ALREADY_DECIDED', currentStatus: rec.status });
        }
        const action = String(body.action || '').toLowerCase();
        if (action !== 'approve' && action !== 'hold') {
          return sendJson(400, { error: `Invalid publish action '${body.action}'` });
        }
        rec.status = action === 'approve' ? 'SCHEDULED_LIVE' : 'HELD_IN_DRIVE';
        rec.decidedAt = new Date().toISOString();
        return sendJson(200, rec);
      }

      // C. Atomic Daily Budget Reservation Store (prevents TOCTOU concurrent overruns)
      if (req.method === 'POST' && url.pathname === '/_state/budget/reserve') {
        const day = new Date().toISOString().slice(0, 10);
        const cap = state.config.dailyCostCapUsd; // STRICTLY server-side configured cap; ignores untrusted caller caps!
        const amount = Number(Number(body.estimatedMaxCostUsd || 2.15).toFixed(2));
        const b = getDayBudget(state, day);
        const projected = Number((b.committedUsd + b.reservedUsd + amount).toFixed(2));
        if (projected > cap) {
          return sendJson(200, {
            granted: false,
            reason: 'DAILY_CAP_EXCEEDED',
            dailyCapUsd: cap,
            committedUsd: Number(b.committedUsd.toFixed(2)),
            reservedUsd: Number(b.reservedUsd.toFixed(2)),
            requestedUsd: amount,
          });
        }
        const reservationId = `res_${crypto.randomBytes(5).toString('hex')}`;
        b.reservedUsd = Number((b.reservedUsd + amount).toFixed(2));
        b.reservations.set(reservationId, { amount, status: 'RESERVED', createdAt: new Date().toISOString() });
        return sendJson(200, {
          granted: true,
          reservationId,
          dailyCapUsd: cap,
          committedUsd: Number(b.committedUsd.toFixed(2)),
          reservedUsd: Number(b.reservedUsd.toFixed(2)),
          projectedTotalUsd: projected,
        });
      }
      if (req.method === 'POST' && url.pathname === '/_state/budget/settle') {
        const day = new Date().toISOString().slice(0, 10);
        const b = getDayBudget(state, day);
        const resId = String(body.reservationId || '');
        const entry = b.reservations.get(resId);
        if (!entry) return sendJson(404, { error: `Reservation '${resId}' not found` });
        if (entry.status !== 'RESERVED') return sendJson(409, { error: `Reservation '${resId}' already settled` });
        const actual = Math.min(entry.amount, Math.max(0, Number(Number(body.actualCostUsd ?? entry.amount).toFixed(2))));
        b.reservedUsd = Number(Math.max(0, b.reservedUsd - entry.amount).toFixed(2));
        b.committedUsd = Number((b.committedUsd + actual).toFixed(2));
        entry.status = 'SETTLED';
        entry.actualCostUsd = actual;
        return sendJson(200, {
          settled: true,
          reservationId: resId,
          actualCostUsd: actual,
          refundedUsd: Number((entry.amount - actual).toFixed(2)),
          committedUsd: b.committedUsd,
          dailyCapUsd: state.config.dailyCostCapUsd,
        });
      }

      // --- 1. Apollo Organization Enrich ---
      if (req.method === 'GET' && url.pathname === '/v1/organizations/enrich') {
        const domain = (url.searchParams.get('domain') || '').toLowerCase();
        const dir = {
          'apexlogistics.io': { name: 'Apex Logistics Cloud', industry: 'B2B Logistics SaaS', estimated_num_employees: 140, annual_revenue_printed: '$18M' },
          'nordicscale.eu': { name: 'NordicScale Industrial', industry: 'Industrial Distribution', estimated_num_employees: 210, annual_revenue_printed: '$34M' },
          'brightleafstudio.co': { name: 'BrightLeaf Studio', industry: 'Boutique Design', estimated_num_employees: 9, annual_revenue_printed: '$750K' },
        };
        const org = dir[domain] || { name: domain, industry: 'B2B Services', estimated_num_employees: 60, annual_revenue_printed: '$6M' };
        return sendJson(200, { organization: { ...org, primary_domain: domain } });
      }

      // --- 2. OpenAI Chat Completions (Official Schema) ---
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const sys = String(body.messages?.[0]?.content || '');
        const usr = String(body.messages?.[1]?.content || '');
        let contentObj;

        if (/fact|script|captions|narrationScript/i.test(sys)) {
          let parsedUser = { topic: usr, winningHooks: [] };
          try { parsedUser = JSON.parse(usr); } catch {}
          const topic = String(parsedUser.topic || usr);
          const lower = topic.toLowerCase();
          const isRumor = /(rumor|unconfirmed|leak|free unlimited|100% guaranteed|hoax|fake)/i.test(lower);
          const factScore = isRumor ? 41 : 94;
          const slug = lower.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ai-automation-clip';
          const hookPrefix = Array.isArray(parsedUser.winningHooks) && parsedUser.winningHooks.length > 0
            ? `[Hook Inspired by: ${parsedUser.winningHooks[0].topHook}] `
            : '';
          contentObj = {
            factScore,
            hook: isRumor ? 'Unverified claim detected' : `${hookPrefix}Stop manual bottlenecks: ${topic.slice(0, 44)}`,
            narrationScript: `Verified 45-second breakdown on ${topic}. Step 1: validate input. Step 2: enforce guardrails. Step 3: log every run.`,
            visualPrompt: `Clean modern vertical 9:16 tech dashboard visualizing ${topic}`,
            captions: ['Stop manual bottlenecks', 'Verify before spending', 'Automate safely in n8n'],
            slug,
            socialCaption: `${topic} #n8n #AIAutomation`,
          };
        } else {
          let payload = {};
          try { payload = JSON.parse(usr); } catch {}
          const lead = payload.lead || {};
          const org = payload.company || {};
          let score = 24;
          const reasons = [];
          const budget = String(lead.budget || '').toLowerCase();
          if (/25,000|20,000|15,000/.test(budget)) { score += 30; reasons.push('High B2B budget'); }
          else if (/12,000|10,000|8,000|5,000/.test(budget)) { score += 18; reasons.push('Mid-market budget'); }
          else if (/under|500|free/.test(budget)) { score -= 10; reasons.push('Low budget'); }
          if (/(vp|head|director|founder|ceo|coo|partner)/i.test(String(lead.role || ''))) { score += 20; reasons.push('Decision maker'); }
          if (Number(org.estimated_num_employees || 0) >= 80) { score += 14; reasons.push(`ICP size (${org.estimated_num_employees} staff)`); }
          if (/(n8n|make|hubspot|crm|automate|slack|approval)/i.test(String(lead.message || ''))) { score += 10; reasons.push('Exact workflow fit'); }
          score = Math.max(12, Math.min(96, score));
          const tier = score >= 80 ? 'HOT' : score >= 50 ? 'WARM' : 'COLD';
          contentObj = {
            score,
            tier,
            icpReason: reasons.join(' · ') || 'General inquiry',
            subject: `${lead.company || 'Your Team'} x n8n Automation Blueprint`,
            draftBody: `Hi ${lead.firstName || 'there'},\n\nThanks for reaching out about ${lead.company || 'your workflow'}. We can wire up a clean n8n pipeline with rolling 24h deduplication, CRM upsert, and authenticated Slack approval before any email goes out.\n\nBest,\nReyc`,
          };
        }

        return sendJson(200, {
          id: `chatcmpl_${crypto.randomBytes(5).toString('hex')}`,
          object: 'chat.completion',
          model: body.model || 'gpt-4o-mini',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(contentObj) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 180, completion_tokens: 140, total_tokens: 320 },
        });
      }

      // --- 3. Anthropic Messages API (Rejects Retired claude-3-5 & claude-sonnet-4-5!) ---
      if (req.method === 'POST' && url.pathname === '/v1/messages') {
        if (body.model === 'claude-3-5-sonnet-latest' || body.model === 'claude-sonnet-4-5') {
          return sendJson(404, { type: 'error', error: { type: 'not_found_error', message: `Model ${body.model} is retired. Use claude-sonnet-5-5.` } });
        }
        let userData = {};
        try { userData = JSON.parse(body.messages?.[0]?.content || '{}'); } catch {}
        const text = String(userData.text || '');
        const locale = userData.locale || 'en';
        const lower = text.toLowerCase();

        const isPricingOrInfo = /(多少钱|价格|费用|营业|时间|地址|医保|保险|tarif|prix|combien|horaires|ouvert|carte vitale|mutuelle|price|cost|how much|hours|open|insurance)/i.test(lower);
        const hasBookingVerb = /(book|appointment|schedule|reserve|rendez-vous|réserver|prendre rdv|预约|挂号|订一个)/i.test(lower);

        let replyObj;
        if (hasBookingVerb && !isPricingOrInfo) {
          const requestedSlotStart = userData.requestedSlotStart || '2026-12-22T10:00:00Z';
          const requestedSlotEnd = new Date(new Date(requestedSlotStart).getTime() + 45 * 60000).toISOString();
          const treatment = /détartrage|cleaning|洗牙/i.test(lower) ? 'Dental Cleaning & Checkup' : 'General Consultation';
          replyObj = {
            intent: 'BOOK_APPOINTMENT',
            confidence: 0.96,
            treatment,
            requestedSlotStart,
            requestedSlotEnd,
            replyText: locale === 'fr'
              ? `Votre rendez-vous (${treatment}) est confirmé le ${requestedSlotStart}. Des rappels WhatsApp seront envoyés 48h, 24h et 3h avant.`
              : locale === 'zh'
              ? `已为您确认 ${requestedSlotStart} 的「${treatment}」预约，系统将在就诊前 48h / 24h / 3h 发送 WhatsApp 提醒。`
              : `Your ${treatment} appointment is confirmed for ${requestedSlotStart}. Automated WhatsApp reminders are queued for 48h, 24h, and 3h prior.`,
          };
        } else if (isPricingOrInfo) {
          const isHours = /(hours|open|horaires|ouvert|时间|营业|地址)/i.test(lower);
          const faq = state.airtable.ClinicFAQKnowledge.find((r) => r.fields.Topic === (isHours ? 'hours' : 'pricing'));
          const answer = faq?.fields[locale.toUpperCase()] || faq?.fields.EN || 'Cleaning is €75.';
          replyObj = { intent: 'FAQ', confidence: 0.95, treatment: '', requestedSlotStart: null, requestedSlotEnd: null, replyText: answer };
        } else {
          replyObj = {
            intent: 'HUMAN_ESCALATION',
            confidence: 0.45,
            treatment: '',
            requestedSlotStart: null,
            requestedSlotEnd: null,
            replyText: 'I have forwarded your inquiry to our front-desk team so a coordinator can assist you accurately.',
          };
        }

        return sendJson(200, {
          id: `msg_${crypto.randomBytes(5).toString('hex')}`,
          type: 'message',
          role: 'assistant',
          model: body.model || 'claude-sonnet-5-5',
          content: [{ type: 'text', text: JSON.stringify(replyObj) }],
        });
      }

      // --- 4. HubSpot Contacts Search & Upsert (Official Schema) ---
      if (req.method === 'POST' && url.pathname === '/crm/v3/objects/contacts/search') {
        const email = body.filterGroups?.[0]?.filters?.[0]?.value?.toLowerCase() || '';
        const matches = state.hubspotContacts.filter((c) => c.properties.email === email);
        return sendJson(200, { total: matches.length, results: matches });
      }
      if (req.method === 'POST' && url.pathname === '/crm/v3/objects/contacts') {
        if (state.config.forceHubspotError) {
          return sendJson(429, { status: 'error', message: 'HTTP 429: HubSpot API rate limit exceeded (simulated incident)' });
        }
        const props = body.properties || {};
        const email = String(props.email || '').toLowerCase();
        let existing = state.hubspotContacts.find((c) => c.properties.email === email);
        if (existing) {
          existing.properties = { ...existing.properties, ...props };
          return sendJson(200, existing);
        }
        const created = { id: `hs_${crypto.randomBytes(4).toString('hex')}`, properties: { ...props, email } };
        state.hubspotContacts.push(created);
        return sendJson(201, created);
      }

      // --- 5. Slack chat.postMessage (Validates Block Kit blocks when sent) ---
      if (req.method === 'POST' && url.pathname === '/api/chat.postMessage') {
        const msg = {
          ok: true,
          channel: body.channel || '#general',
          ts: `${Date.now()}.000100`,
          text: body.text || '',
          blocks: Array.isArray(body.blocks) ? body.blocks : [],
        };
        state.slackMessages.push(msg);
        return sendJson(200, msg);
      }

      // --- 6. Gmail API (STRICT Official Contract: requires RFC2822 base64url `raw`!) ---
      if (req.method === 'POST' && url.pathname === '/gmail/v1/users/me/messages/send') {
        if (!body.raw || typeof body.raw !== 'string') {
          return sendJson(400, { error: { code: 400, message: 'Gmail API requires base64url-encoded RFC2822 MIME string in `raw`.' } });
        }
        const decodedMime = Buffer.from(body.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        const rec = { id: `gm_${crypto.randomBytes(4).toString('hex')}`, threadId: `th_${crypto.randomBytes(3).toString('hex')}`, labelIds: ['SENT'], decodedMime };
        state.gmailSent.push(rec);
        return sendJson(200, rec);
      }
      if (req.method === 'POST' && url.pathname === '/gmail/v1/users/me/drafts') {
        if (!body.message?.raw || typeof body.message.raw !== 'string') {
          return sendJson(400, { error: { code: 400, message: 'Gmail Drafts API requires `{ message: { raw: "<base64url-MIME>" } }`.' } });
        }
        const decodedMime = Buffer.from(body.message.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        const rec = { id: `dr_${crypto.randomBytes(4).toString('hex')}`, message: { id: `gm_${crypto.randomBytes(3).toString('hex')}` }, decodedMime };
        state.gmailDrafts.push(rec);
        return sendJson(200, rec);
      }

      // --- 7. Google Sheets API v4 (STRICT Official 2D `values` Contract!) ---
      if (url.pathname.startsWith('/v4/spreadsheets/')) {
        const parts = url.pathname.split('/');
        const rawRange = decodeURIComponent(parts[5] || '');
        const sheetName = rawRange.replace(/:append$/, '').split('!')[0];
        if (!state.sheets[sheetName]) state.sheets[sheetName] = [];
        if (req.method === 'GET') {
          return sendJson(200, { range: `${sheetName}!A1:Z1000`, majorDimension: 'ROWS', values: state.sheets[sheetName] });
        }
        if (req.method === 'POST') {
          if (!Array.isArray(body.values) || !Array.isArray(body.values[0])) {
            return sendJson(400, { error: { code: 400, message: 'Google Sheets API v4 append requires `{ values: [[...]] }` 2D array.' } });
          }
          for (const row of body.values) state.sheets[sheetName].push(row);
          return sendJson(200, {
            spreadsheetId: parts[3],
            updates: { updatedRange: `${sheetName}!A${state.sheets[sheetName].length}`, updatedRows: body.values.length },
          });
        }
      }

      // --- 8. Google Calendar Free/Busy & Events (With Atomic Slot Lock -> HTTP 409 Conflict!) ---
      if (req.method === 'POST' && url.pathname === '/calendar/v3/freeBusy') {
        const minT = new Date(body.timeMin).getTime();
        const maxT = new Date(body.timeMax).getTime();
        const calId = body.items?.[0]?.id || 'primary';
        const busy = state.calendarEvents
          .filter((ev) => new Date(ev.start.dateTime).getTime() < maxT && new Date(ev.end.dateTime).getTime() > minT)
          .map((ev) => ({ start: ev.start.dateTime, end: ev.end.dateTime }));
        return sendJson(200, { kind: 'calendar#freeBusy', timeMin: body.timeMin, timeMax: body.timeMax, calendars: { [calId]: { busy } } });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/calendar/v3/calendars/') && url.pathname.endsWith('/events')) {
        const calId = decodeURIComponent(url.pathname.split('/')[4] || 'primary');
        const startIso = body.start?.dateTime;
        const endIso = body.end?.dateTime;
        if (!startIso || !endIso) return sendJson(400, { error: 'Calendar event requires start.dateTime and end.dateTime' });
        const lockKey = `${calId}::${startIso}`;
        // ATOMIC unique slot constraint — defeats simultaneous concurrent race conditions!
        if (state.slotLocks.has(lockKey)) {
          return sendJson(409, {
            error: { code: 409, message: `SLOT_CONFLICT: Slot ${startIso} on calendar ${calId} is already booked.` },
          });
        }
        state.slotLocks.add(lockKey);
        const created = {
          id: `gcal_${crypto.randomBytes(4).toString('hex')}`,
          iCalUID: body.iCalUID || `slot-${calId}-${startIso}@clinicdesk.local`,
          summary: body.summary,
          description: body.description || '',
          start: { dateTime: startIso },
          end: { dateTime: endIso },
        };
        state.calendarEvents.push(created);
        return sendJson(201, created);
      }

      // --- 9. Airtable REST API (STRICT Official `filterByFormula` Support!) ---
      if (url.pathname.startsWith('/v0/')) {
        const parts = url.pathname.split('/');
        const table = decodeURIComponent(parts[3] || '');
        const recordId = parts[4];
        if (!state.airtable[table]) state.airtable[table] = [];

        if (req.method === 'GET') {
          let records = state.airtable[table];
          const formula = url.searchParams.get('filterByFormula');
          if (formula && formula.includes('NextReminderDue') && formula.includes('CONFIRMED')) {
            const nowMs = Date.now();
            records = records.filter((r) => {
              const f = r.fields;
              const allSent = f.Reminder48hSent && f.Reminder24hSent && f.Reminder3hSent;
              return f.Status === 'CONFIRMED' && !allSent && f.NextReminderDue && new Date(f.NextReminderDue).getTime() <= nowMs;
            });
          }
          return sendJson(200, { records });
        }
        if (req.method === 'POST') {
          const rec = { id: `rec_${crypto.randomBytes(4).toString('hex')}`, fields: body.fields || body };
          state.airtable[table].push(rec);
          return sendJson(201, rec);
        }
        if (req.method === 'PATCH' && recordId) {
          const rec = state.airtable[table].find((r) => r.id === recordId);
          if (!rec) return sendJson(404, { error: `Record ${recordId} not found in ${table}` });
          rec.fields = { ...rec.fields, ...(body.fields || body) };
          return sendJson(200, rec);
        }
      }

      // --- 10. WhatsApp Cloud API ---
      if (req.method === 'POST' && /^\/v20\.0\/[^/]+\/messages$/.test(url.pathname)) {
        const rec = { id: `wamid_${crypto.randomBytes(5).toString('hex')}`, to: body.to, body: body.text?.body || '' };
        state.whatsappMessages.push(rec);
        return sendJson(200, { messaging_product: 'whatsapp', contacts: [{ wa_id: body.to }], messages: [{ id: rec.id }] });
      }

      // --- 11. Media Adapter Sandbox (Serving Valid 200 OK Binary Stubs — Explicitly Sandbox-Only) ---
      if (req.method === 'POST' && url.pathname.startsWith('/v1/text-to-speech/')) {
        return sendJson(200, { audio_url: `http://127.0.0.1:4100/media/voice_${crypto.randomBytes(3).toString('hex')}.mp3`, duration_sec: 44, estimated_cost_usd: 0.28 });
      }
      if (req.method === 'POST' && url.pathname === '/v1/image_to_video') {
        return sendJson(200, { id: `rw_${crypto.randomBytes(4).toString('hex')}`, status: 'SUCCEEDED', output: [`http://127.0.0.1:4100/media/broll_${crypto.randomBytes(3).toString('hex')}.mp4`], estimated_cost_usd: 1.45 });
      }
      if (req.method === 'POST' && url.pathname === '/v1/renders') {
        return sendJson(200, [{ id: `cr_${crypto.randomBytes(4).toString('hex')}`, status: 'succeeded', url: `http://127.0.0.1:4100/media/master_9x16_${crypto.randomBytes(3).toString('hex')}.mp4`, estimated_cost_usd: 0.36 }]);
      }
      if (req.method === 'POST' && url.pathname === '/upload/drive/v3/files') {
        const fileId = `drv_${crypto.randomBytes(4).toString('hex')}`;
        const f = { id: fileId, name: body.name || 'master_9x16.mp4', webViewLink: `http://127.0.0.1:4100/media/${fileId}.mp4` };
        state.driveFiles.push(f);
        return sendJson(200, f);
      }
      if (req.method === 'POST' && url.pathname === '/1/updates/create.json') {
        const u = { id: `buf_${crypto.randomBytes(4).toString('hex')}`, channels: body.channels || ['tiktok', 'youtube_shorts', 'instagram_reels'], caption: body.caption || '', mediaUrl: body.mediaUrl || '', scheduledAt: body.scheduledAt || '' };
        state.bufferUpdates.push(u);
        return sendJson(200, { success: true, updates: [u] });
      }
      if (req.method === 'GET' && url.pathname === '/1/analytics/posts.json') {
        return sendJson(200, { posts: state.analyticsPosts });
      }

      sendJson(404, { error: `Unhandled sandbox route: ${req.method} ${url.pathname}` });
    } catch (err) {
      sendJson(500, { error: err.message });
    }
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.SANDBOX_PORT || 4100);
  const server = createSandboxServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Contract-Accurate External API Sandbox v2 listening at http://127.0.0.1:${port}`);
  });
}
