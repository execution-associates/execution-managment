# Voice controls in website chat

Enable **Website** and its voice controls in **Settings → General → Customer support → Chatbot setup**, then save. Open the public `/support` link over HTTPS. Voice controls start off. No phone number, telephony service or additional CRM credential is needed. Your existing [support channel permissions](support.md) still apply, including team-only replies.

1. **Tap to speak** starts a single dictation. Your browser may ask for microphone access. Speak a short phrase or choose **Cancel dictation**. Listening stops after 30 seconds.
2. Check and edit the transcript in the message box. It appends to your draft. Only **Send** submits the message.
3. **Read last reply** speaks the most recent team or assistant reply. **Stop reading** ends playback. Switching tabs stops both controls.

The visitor's browser provides [speech recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) and [speech synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis). Either feature can be unavailable depending on device support, permissions and policy. Typed chat remains available.

The CRM receives text only. The browser or device may use an external service to process audio or reply text. The page warns visitors before they use the controls. Leave voice disabled if your privacy requirements prohibit that processing.

To run the isolated browser fixture, set `CHROME_PATH` to your headless Chromium executable and run `npx vitest run worker/support-page.test.mjs`. The fixture intercepts network traffic and simulates dictation and playback without using a real microphone.
