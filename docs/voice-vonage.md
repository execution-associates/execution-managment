# Connect a Vonage phone number

Use this option instead of Twilio to answer incoming calls with short spoken replies and offer transfer to a team member. Vonage handles speech recognition and speech playback with the NCCO [input and talk actions](https://developer.vonage.com/en/voice/voice-api/ncco-reference). This works over HTTPS on the Worker and VM. It requires no extra audio server. Budget for [Vonage Voice and speech recognition usage](https://www.vonage.com/communications-apis/voice/pricing/), the model and any forwarded call leg.

## Ask Claude or Codex to guide you

> Help me connect Vonage inbound calls to my Execution Managment CRM. Ask whether I already have a Vonage virtual number with voice, identify my public CRM URL and help me find the Vonage application settings. Check which application and answer URL the number uses today and plan how to restore it. Keep all secrets out of chat. I will enter the signature secret myself. Ask before buying a number, relinking a number, changing an application or placing a test call. Walk me through a test of an approved FAQ, silence, and transfer to the team with keypad zero. Leave my SMS configuration alone.

## Connect

1. Use a voice-capable Vonage virtual number you control. For a pilot, choose a separate test number if your existing line serves customers. Note which application the number is linked to and that application's answer URL and HTTP method so you can restore them.
2. In the [Vonage API Dashboard](https://dashboard.nexmo.com/) open **API Settings**. Copy the **API key**. Under **Signature secret**, find the secret. If it is shorter than 16 characters, set a long random value of at least 32 characters. The signature secret applies to the whole account. Changing it affects anything else that verifies Vonage signatures with the old secret, such as signed SMS. Vonage's sample signed-webhook tokens use HS256, which the CRM requires. Vonage states the **Signature method** setting does not affect Messages API webhook signing. It does not say the same for Voice, so if signed calls are rejected, check this setting first.
3. In the CRM voice settings choose **Vonage**. Enter the **API key** as the account, the **signature secret**, and the Vonage number including its country code, for example `+12025550101`. Do not enter the API secret or an application private key. The CRM needs neither for inbound calls.
4. Review the chatbot's approved answers, test the selected model and set a trusted handoff number that reaches a person. Avoid routing back to the AI line. Save and enable the connection when ready.
5. In the Dashboard open **Applications** and either create a new application or edit an existing one dedicated to this line. Turn on the **Voice** capability and set:
   - **Answer URL**: the CRM's exact answer URL, such as `https://crm.example.org/api/voice/vonage/answer`, with method **HTTP POST**. The adapter rejects GET.
   - **Event URL**: any HTTPS endpoint you already use for call events, or leave the default. The CRM does not read general call events.
   - Under **Show advanced features**, keep **Use signed webhooks** turned on. It is on by default for new applications and off by default for Voice applications created before signing was introduced. The CRM rejects unsigned requests.

   If the Dashboard generates a key pair for the application, the CRM does not use the private key. Store or discard it according to your own policy.
6. Under the application's **Linked numbers**, link the virtual number. A number can belong to one application at a time, so linking moves it away from its previous application.
7. Allow Vonage to reach both `/api/voice/vonage/answer` and `/api/voice/vonage/turn` on the public HTTPS CRM hostname. Preserve the host, path, query string, `Authorization` header and exact JSON body in the proxy. The CRM provides the turn URL with its step number automatically. Keep the administrative endpoints behind sign-in.

## How requests are verified

Every answer and turn request must carry `Authorization: Bearer <JWT>` as described in [Vonage signed webhooks](https://developer.vonage.com/en/getting-started/concepts/webhooks#signed-webhooks). The CRM accepts it only when all of these hold:

- The token uses HS256 and its signature matches the configured signature secret.
- `iss` is `Vonage` and `api_key` equals the configured API key.
- `iat` is no more than five minutes old and no more than one minute in the future. `exp` and `nbf` are honored when present. `jti` must be present.
- `payload_hash` equals the SHA-256 of the exact request body, so a body changed in transit is rejected.
- The request is a POST with `Content-Type: application/json` to the answer path or a turn path, over HTTPS.
- The body's `to` is the configured number, `from` is a phone number, and `conversation_uuid` is well formed. `endpoint_type` must be `phone` when present.

Vonage documents that an internal error can rarely produce an unsigned callback and that a 5xx response triggers a retry. The CRM answers unsigned requests with 403, so such a call fails rather than reaching the assistant.

## Call behavior

- Each reply is an NCCO. A spoken reply uses `talk` with barge-in, followed by `input` that accepts speech or one keypad digit. Input ends after a two-second pause in speech or five seconds with no keypress. Speech starts timing out after five seconds and is capped at 60 seconds. A silent turn still reaches the CRM.
- The speech result with the highest confidence is used. Pressing **0** requests a person. Any other single key counts as an empty turn.
- Transfer uses `connect` to a phone endpoint with a 20-second ring timeout and a 15-minute connected limit. The caller ID is a Vonage number linked to the application, because Vonage connects a phone leg only from one of your virtual numbers. A failed or unanswered transfer ends the call. Vonage may charge the transferred leg separately.
- A reply without a next step or transfer ends the call after the last message. Spoken text is limited to 1,000 characters, and angle brackets are removed so replies are never interpreted as SSML.

## Test and troubleshoot

Call the line from a separate phone with visible caller ID. Confirm the AI greeting, ask a question with an approved answer and try a silent turn. Press **0** to request handoff.

- A 403 response usually means the signature secret, API key, linked number, server clock or request body differs from what Vonage signed. Check for a proxy that reformats JSON, an application with signed webhooks turned off, or a secret from a different account or subaccount.
- A 405 or 415 response means the answer URL is set to GET or the proxy changed the method or content type.
- A 404 response means the URL path or query string was rewritten.
- The adapter accepts inbound PSTN calls with E.164 caller and destination numbers. Withheld or anonymous caller ID, SIP, WebSocket and in-app calls are unsupported and are rejected. Caller ID alone cannot establish a customer's identity.
- Speech is turn-based. Allow for a pause between speaking and hearing a reply. The adapter issues no recording instructions and does not ask Vonage to save input audio.
- Speech recognition uses Vonage's default language, US English. Other languages are not configured yet.
- To revert, relink the number to its previous application, or restore that application's answer URL and method, first. Then disable the CRM voice connection. Check the restored route with an approved test call.
