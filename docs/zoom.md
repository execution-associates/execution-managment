# Connect Zoom to Calendar

Each host connects their own Zoom account. This optional integration works with a CRM running on Cloudflare Workers or on a VM. The meeting runs on Zoom. A workspace without Zoom can still use all ordinary calendar events.

## One-time setup for the installation

1. Back up the database. Apply `0039_zoom.sql` on D1 before publishing the new Worker. A VM applies the migration when the updated server starts with your existing data directory. The migration adds `zoom_accounts` and `zoom_meetings`.
2. In **Calendar → Connect Zoom**, copy the redirect URL or the setup prompt for your AI. Use your CRM's exact public HTTPS address, for example `https://crm.example.org/api/zoom/callback`. Keep the CRM hostname separate from public and preview sites.
3. In the [Zoom App Marketplace](https://marketplace.zoom.us/develop/create), [create a user-managed General OAuth app](https://developers.zoom.us/docs/integrations/create/). Add the redirect URL to the app and its allow list. Enable only the user scopes `meeting:write:meeting`, `meeting:update:meeting` and `meeting:delete:meeting`. Use the matching development or production credentials. Check Zoom's distribution requirements before offering an app outside your Zoom account.
4. Set `PUBLIC_URL` to the CRM origin. Store `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET` using Worker secrets or the VM's private environment. Keep the existing `CREDENTIALS_KEY`. Generate a random value of at least 32 characters only if the installation has never used one. Replacing it makes other stored credentials unreadable. Keep secrets out of chat, client code, logs and Git.
5. Restart the VM or publish the Worker with its existing bindings. Give each participating host **Calendar** access. Each host selects **Calendar → Connect Zoom → Continue to Zoom** and signs into their own account in the same browser. The sign-in request expires after ten minutes. Verify the connection with a private test event before sharing it.

## Schedule and manage

- Create or edit your event. Select **Add Zoom meeting** and save. The CRM saves the calendar event first. It sends the title, start and duration to Zoom with a request for a waiting room and a new meeting ID. Notes and contacts stay in the CRM. Use a title of up to 200 characters and a duration of one minute through 24 hours, subject to your Zoom plan and account policy.
- Use **Copy join link** to send the participant link yourself. Anyone with that link may be able to join. **Share with the team** gives everyone with Calendar access the link. Sign into Zoom as the host to start the meeting. The CRM discards the privileged host start URL. If your Zoom policy requires a separate passcode, share that privately from Zoom.
- Changing the title or time in the event editor updates the meeting on save. A mismatch hides the link until you reconnect and save again. External changes in Zoom do not flow back. Check Zoom directly after an uncertain cancellation or edit.
- **Cancel Zoom meeting** deletes it on Zoom and keeps the event. **Unlink only** removes the CRM link and leaves the meeting on Zoom. Use one of these before deleting a linked event. Unlinking cannot revoke links you already sent.
- If Zoom might have accepted a creation request, the CRM blocks repeat attempts. Check your Zoom meetings for the original, cancel any unwanted meeting there, then use **Clear attempt** after one minute before retrying. Reopen the saved event if the connection dropped.
- **Manage Zoom → Disconnect my Zoom account** deletes the local credentials and attempts to revoke access at Zoom. If revocation fails, remove the app in Zoom too. Changing a member's email, deactivating them or removing Calendar access clears their local credentials. Review existing meetings separately during offboarding.

This version covers individual saved events. Website booking requests still need manual confirmation. Automatic guest invitations, recurring Zoom meetings and two-way sync are outside this release.

[Zoom OAuth documentation](https://developers.zoom.us/docs/integrations/oauth/) · [Zoom Meetings API](https://developers.zoom.us/docs/api/meetings/)
