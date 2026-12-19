# Connect a Twilio phone number

Use this option to answer incoming calls with short spoken replies and offer transfer to a team member. Twilio handles speech recognition and speech playback with [Gather](https://www.twilio.com/docs/voice/twiml/gather) and [Say](https://www.twilio.com/docs/voice/twiml/say). This works over HTTPS on the Worker and VM. It requires no extra audio server. Budget for [Twilio voice and speech usage](https://www.twilio.com/en-us/voice/pricing/us), the model and any forwarded call leg.

## Ask Claude or Codex to guide you

> Help me connect Twilio inbound calls to my Execution Managment CRM. Ask whether I already have a voice-enabled number, identify my public CRM URL and help me find the voice settings. Check the existing call route and plan how to restore it. Keep all secrets out of chat. I will enter the Auth Token myself. Ask before buying a number, changing routing, enabling voice or placing a test call. Walk me through a test of an approved FAQ, silence, and transfer to the team with keypad zero. Leave my text messaging configuration alone.

## Connect

1. Use a voice-capable number you control. For a pilot, choose a separate test number if your existing line serves customers. Save a copy of the current inbound voice handler and method before making changes.
2. In **Customer support → Chatbot setup**, choose a connected API model and practice a question. In **Voice setup** choose **Twilio**. Enter the **Account SID** beginning with `AC`, the matching account's **Auth Token**, and the Twilio number including its country code, for example `+12025550101`. For a subaccount use that subaccount's credentials. The Auth Token verifies [signed webhooks](https://www.twilio.com/docs/usage/security#validating-requests). An API key SID beginning with `SK` and its API key secret serve a different purpose.
3. Set a daily call limit and trusted handoff number that reaches a person. Avoid routing back to the AI line. Save paused. **Check Twilio number** checks the number, voice capability and webhook without making a call. A different webhook is expected before cutover. Confirm permission to change the route and enable the CRM connection before pointing callers at it.
4. In [Twilio Console](https://console.twilio.com/) open **Phone Numbers → Manage → Active numbers**, select the number and find **Voice configuration**. Set **A call comes in** to **Webhook** and **HTTP POST**. Use the CRM's exact answer URL, such as `https://crm.example.org/api/voice/twilio/answer`. Save the configuration. [Twilio's phone number guide](https://help.twilio.com/articles/223135027-Configuring-phone-numbers-to-receive-voice-calls) covers the console options.
5. Allow Twilio to reach both `/api/voice/twilio/answer` and `/api/voice/twilio/turn` on the public HTTPS CRM hostname. Preserve the host, path, query string and form body in the proxy. The CRM provides the turn URL with its step number automatically. Keep the administrative endpoints behind sign-in.

## Test and troubleshoot

Run **Check Twilio number** again. Call the line from a separate phone with visible caller ID. Confirm the AI greeting, ask a question with an approved answer and press **0** to request handoff. Test silence separately. A transfer uses [Dial](https://www.twilio.com/docs/voice/twiml/dial) with a 20-second ring timeout and a 15-minute connected limit. A failed or unanswered transfer ends the call. Twilio may charge the transferred leg separately.

- A 403 response usually means the configured account, called number, signature or public URL differs from the request. Check for redirects, rewritten query strings and a credential from the wrong subaccount.
- The adapter accepts inbound calls with E.164 caller and destination numbers. Anonymous callers and client identifiers are unsupported. Caller ID alone cannot establish a customer's identity.
- Speech is turn-based. Allow for a pause between speaking and hearing a reply. The adapter requests a five-second input timeout and a two-second speech pause. It issues no recording instructions.
- To revert, restore the previous voice webhook or call flow and method in Twilio first. Then disable the CRM voice connection. Check the restored route with an approved test call.
