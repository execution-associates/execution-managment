# Voice agents for Execution Managment

Open **Settings → Integrations → Voice setup** or search for **Voice setup** as an administrator. Select an option, then choose **Guide me with AI** or **Copy setup for Claude or Codex**. Enter credentials in the private fields. The guide includes the correct callback address and no saved secrets. MCP clients can request `integration_setup` with `voice-browser`, `voice-twilio` or `voice-vonage`.

- **[Website voice](website-voice.md)** lets visitors dictate, edit and send messages and listen to replies in a compatible browser. It works with the team, a paired support CLI or an API model. No phone number is required. Audio and read-aloud text may go to a browser speech service.
- **[Twilio](voice-twilio.md)** or **[Vonage](voice-vonage.md)** can answer inbound phone calls. Set up one carrier at a time. A phone call uses short speech turns over HTTPS on either deployment. An API model handles questions using the saved [chatbot training](support.md). There is no CLI polling or additional audio server in this path.

## Before accepting calls

Apply migration `0019_voice.sql`, set `CREDENTIALS_KEY` and configure the public HTTPS CRM address. Choose an API model in Chatbot setup, add business facts, practice, and save. Voice activation is separate from permission to send automatic chat replies. Callers hear an AI disclosure. The model has no account lookup, booking or payment tools.

Choose a separate, trusted transfer number. Save paused, verify routing and activate explicitly. Twilio has a read-only number check. Route one approved test call before moving a live line. Restore the old carrier route before pausing or disconnecting. No carrier routing is changed by the CRM.

The daily limit uses UTC and counts accepted calls across both providers. Excess calls get a closing message. Budget separately for numbers, speech, model usage, inbound minutes and transfers. Set spending alerts with each provider. The CRM accepts up to six turns within ten minutes. Keypad 0, a request for a human, silence or a model timeout requests transfer. A transfer can last up to 15 minutes. No pickup ends the call.

The optional **Show incoming calls** setting adds a 30-day, admin-only timeline entry when exactly one contact matches the full inbound phone number. It stores the time and carrier against the contact. Caller ID can be inaccurate and never authorizes account access. This setting is off by default.

The CRM stores no recordings. The carrier handles audio and the model receives recognized speech. Recent-context mode keeps up to six messages while the call is active. Context clears on completion or when the scheduled cleanup expires abandoned calls. Hashed call identifiers, timestamps, turn counts and disposition expire after 30 days. Check the processing and retention settings at your providers.

## Research notes · December 18, 2026

The comparison below examines a future streaming option. Its ConversationRelay prices do not apply to the current turn-based integration. Prices are in US dollars.

## What HighLevel includes

HighLevel lists its [Starter CRM plan](https://www.gohighlevel.com/pricing) at $97/month. The separate [AI Employee Unlimited subscription](https://help.gohighlevel.com/support/solutions/articles/155000006652-ai-product-pricing) costs $97/month **for each enabled sub-account**. Three businesses on Starter with that AI plan would pay $388/month before phone usage and other extras.

[HighLevel’s billing FAQ](https://help.gohighlevel.com/support/solutions/articles/155000003906-ai-employee-access-rebilling-and-reselling) includes inbound, outbound and widget Voice AI under fair use. Phone numbers and phone calls still incur charges. Check the offer displayed in the sub-account before quoting a client.

The economics depend on the distribution of actual usage. A flat subscription can cover a mix of low- and high-volume businesses, with separate carrier charges and fair-use protections limiting exposure. HighLevel does not disclose its provider contracts or average minutes in these documents. Its retail rates cannot tell us its profit margin.

## Budget for a future streaming pilot

Use [Twilio ConversationRelay](https://www.twilio.com/docs/voice/conversationrelay) to translate between speech and text over a WebSocket. Twilio already handles SMS in the CRM. Adding voice would require a voice-capable number, call routing and a real-time connection.

[Twilio US pricing](https://www.twilio.com/en-us/voice/pricing/us) lists $0.07 per ConversationRelay minute, $0.0085 per inbound local call minute and $1.15 per month for one local number. Budget for both minute rates until a test invoice confirms the combination.

| Inbound minutes per month | Estimated relay, local calls and one number |
| ---: | ---: |
| 100 | $9.00 |
| 500 | $40.40 |
| 1,000 | $79.65 |
| 2,000 | $158.15 |

This assumes each call minute is also a relay minute. Add model tokens, compute, premium voices, forwarding legs, taxes and fees. A customer who already uses HighLevel should compare the incremental AI charges on each side. At $0.07 per relay minute alone, $97 buys about 1,386 minutes. That is a scale reference, not an all-in break-even point.

Offer usage-based billing with a monthly spending ceiling. Track actual provider minutes, model spend, answer latency, transfers and successful resolutions before considering a flat price. A user’s CLI subscription alone cannot cover carrier or speech costs.

## Proposed streaming call flow

1. Accept a verified Twilio inbound webhook. Check the account and called number, reject unsigned requests and deduplicate by call ID. Require the voice channel to be explicitly enabled by an admin.
2. Disclose AI use in the greeting and explain how to reach a person. Keep recording off. Limit call length, concurrent calls and daily minutes. Reserve enough capacity for handoff when the limit is reached.
3. Return [ConversationRelay TwiML](https://www.twilio.com/docs/voice/twiml/connect/conversationrelay) with a secure WebSocket address. Authenticate the handshake, bind each connection to a single approved call and reject cross-workspace requests.
4. Pass the final recognized text into the same support guidance with a short, spoken-answer instruction. Use a low-latency API model. The current once-per-minute dispatch and local CLI polling are unsuitable for live speech. Stop speaking on interruption and honor the support pause switch immediately.
5. Transfer on a human request, keypad zero, an unsupported question, an unavailable model or an exhausted budget. Offer a callback when nobody is available. Do not let an unverified caller read customer data, change a booking or authorize a payment.
6. Save a minimal support thread with disposition, duration and any requested follow-up. Make transcript retention explicit and configurable. Keep sensitive content out of diagnostics.

## Future streaming deployment choices

- **Cloudflare** — use a Worker with [Durable Objects for WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), one object per call. This requires a new binding and migration. It keeps the Cloudflare-only deployment option.
- **VM** — run a small Node WebSocket service behind the existing HTTPS proxy. Expose only its call route. Reuse the same turn handler and rules. Support clean disconnects, per-call timeouts and a signed handoff fallback.
- **Other options** — compare a managed [Telnyx voice assistant](https://telnyx.com/pricing/voice-ai) if setup effort dominates, or [LiveKit Agents](https://github.com/livekit/agents) for control over streaming and model providers.

## Pilot acceptance criteria

Use a test number and synthetic data. Verify signature rejection, replay handling, caller interruption, a correct FAQ answer, unknown-question escalation, keypad transfer, no-answer fallback, model timeout, minute caps, duplicate end events and transcript expiry. Compare the detailed invoice with measured minutes. Review the applicable consent and privacy requirements before handling real callers or expanding to outbound calls.
