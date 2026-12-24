# Google and Microsoft calendars

Each member can sign in to their own Google or Microsoft account and choose one calendar per account. It is optional. Calendars without it work as before. It is separate from [private calendar links and file imports](calendar-sync.md).

## What syncs

- Open **Calendar → Google & Microsoft**, connect an account, then choose a calendar you own. Nothing is copied before you choose.
- Events you own in the CRM that end in the future and start within 180 days are copied to that calendar. Later edits to the title or time travel in both directions.
- Other events in the chosen calendar appear in your CRM Calendar. Only you can see them, and the CRM does not store them. You can edit or remove single timed events that have no guests.
- Only the title, start and end are sent. Notes stay in the CRM. **People who can already see the calendar you choose can see the copies.**
- Syncing runs about every five minutes, or sooner while a backlog remains. **Sync now** runs one pass. A pass writes at most four events, so a first sync of many events takes several passes. Installations with more than about ten connected accounts take longer between passes.

## Safeguards

- The CRM never adds guests and never writes to an event that has guests, repeats, lasts all day or belongs to another organizer. Google is also told not to notify anyone.
- If both sides changed, neither is overwritten. **Review** appears on the button, and you choose the version to keep.
- If a copy is removed from your calendar, the CRM event stays. You can add the copy again or stop syncing that event.
- Deleting a CRM event removes its copy only if the copy is unchanged. When more than ten synced events disappear from the CRM together, their copies are kept until you decide.
- An uncertain create is looked up by a private marker before any retry, so a lost answer does not make a second copy.
- Edits send the version last read. Google documents this check (`If-Match`) for event changes. Microsoft documents the general precondition error but not the header on its event pages, so the CRM also reads each event immediately before changing it. On Microsoft, a change made in that brief moment could be overwritten.

## Connection changes

- **Disconnect** deletes the stored access and the sync history. Events stay in both places. Google access is also revoked. For Microsoft, remove the app from your account's app permissions to finish.
- Connecting again to the same calendar finds the earlier copies. Choosing a different calendar leaves earlier copies where they are.
- Losing Calendar access, being deactivated or changing email address ends the connection.
- Avoid also subscribing to the same calendar through a private link, or adding your CRM feed to it. Events would appear twice.

## Administrator setup

1. Back up the database. Apply `0048_calendar_native_sync.sql` before publishing the new Worker. A VM applies it at startup.
2. Set `PUBLIC_URL` to the CRM's exact HTTPS address. Keep the existing `CREDENTIALS_KEY` of at least 32 characters. It encrypts each member's access.
3. Set up either provider or both. Store the values as Worker secrets or in the VM's private environment, never in chat or Git.

**Google.** Use a separate Google Cloud project, because revoking calendar access can affect other access granted to the same project. Enable the Google Calendar API and create a **Web application** OAuth client with this redirect address:

`https://crm.example.org/api/calendar-native-sync/google/callback`

Add the scopes `calendar.events.owned` and `calendar.calendarlist.readonly` to the consent screen. Google may require verification before people outside your organization can use the app. Set `CALENDAR_GOOGLE_CLIENT_ID` and `CALENDAR_GOOGLE_CLIENT_SECRET`.

**Microsoft.** Register an app in Microsoft Entra that supports accounts in any organization and personal accounts. Add a **Web** redirect address:

`https://crm.example.org/api/calendar-native-sync/microsoft/callback`

Add the delegated Microsoft Graph permission `Calendars.ReadWrite`. Do not add application permissions. Some organizations require administrator approval. Set `CALENDAR_MICROSOFT_CLIENT_ID` and `CALENDAR_MICROSOFT_CLIENT_SECRET`, and renew the secret before it expires.

4. Connect a test account first. Create, edit and delete a private event on each side before inviting the team.

Automated tests use simulated providers. Verify real sign-in on your own installation.

## References

- Google: [scopes](https://developers.google.com/workspace/calendar/api/auth), [version checks](https://developers.google.com/workspace/calendar/api/guides/version-resources), [creating events](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [private markers](https://developers.google.com/workspace/calendar/api/guides/extended-properties), [errors](https://developers.google.com/workspace/calendar/api/guides/errors), [sign-in](https://developers.google.com/identity/protocols/oauth2/web-server)
- Microsoft: [creating events](https://learn.microsoft.com/en-us/graph/api/calendar-post-events?view=graph-rest-1.0), [updating](https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0), [calendar view](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0), [private markers](https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-get?view=graph-rest-1.0), [stable ids](https://learn.microsoft.com/en-us/graph/outlook-immutable-id), [sign-in](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
