# Calendar sync

Calendar sync is included with Calendar on Cloudflare and VM installations. Members manage only their own sources. No external sign-in is required.

## Add a calendar

Open **Calendar → Calendar sync**. Choose a source name and paste a private Google Calendar iCal address, or an HTTPS link ending in `.ics` on an approved host. Never paste a private feed URL into an AI conversation. The CRM reads the calendar again when you open the Calendar or Overview, change the date range, return to the tab, click **Refresh now**, or leave the page visible for five minutes. A link is one-way. Make edits in the source calendar. To copy events between calendars, see **Keep calendars in step**.

For a one-time copy, choose **Import .ics file**. The calendar stays private and read-only. Identical files and duplicate occurrences with the same UID and start time are skipped. No invitations, email or automation are sent. The source can be removed without altering the original. Repeat events, single-instance changes, cancellations and all-day dates are supported. Include time zones in exports. Floating times without a calendar time zone use UTC.

**Stale calendar** means the live read failed. The CRM can show the original copy saved at subscription time. It may omit new bookings or show appointments since canceled. Confirm availability with the host before booking. Links never write back to the calendar they come from.

## Keep calendars in step

Open **Calendar → Calendar sync**, connect an account and choose what each calendar does:

| Choice | Effect |
| --- | --- |
| Both ways | Its events are copied to the others, and theirs to it |
| Only copy from it | Its events block time elsewhere. Nothing is written to it |
| Only copy into it | It receives copies. Its own events stay put |

- **Accounts:** CalDAV (your mail server, iCloud, Fastmail) with an app password, and Google Calendar. Microsoft calendars can take part through a private `.ics` link, read-only. The CRM calendar and your private links can also be read from.
- **Busy by default.** A copy says “Busy” with no other detail. Choose **Copies show details** on a calendar to copy titles, places and notes into it. Guest names go in the notes. Nobody is added as a guest, so no invitation is sent.
- **Deleting a copy** keeps that event off that calendar. Deleting or cancelling the original removes its copies. Set the calendar to **Not synced** and back to start over.
- **Same meeting twice** (an invitation on two calendars) is not doubled. Free, declined and past events are not copied.
- **Timing:** about every ten minutes, or **Sync now**. It covers the next 60 days. Each repeat of a series is copied as a single event.
- **Booking:** a synced busy time stops you from confirming a website booking request over it, as of the last sync.
- A copy you add guests to is left in place, so deleting it never emails anyone.
- Losing Calendar access or being suspended stops the sync. Copies already made stay, so disconnect accounts first.
- Do not run another calendar mirroring tool over the same calendars. Each would copy the other's copies.

## Show CRM events elsewhere

Select **Create private link** and add the link by URL to your calendar app. Anyone with the link can read titles, notes and times for events you own in this CRM. Other members’ events and external calendars are excluded. **Revoke link** stops new reads. Cached events in other apps can remain until those apps refresh. Suspended accounts and members without Calendar access cannot serve a feed.

## Administrator setup

Use the existing stable `CREDENTIALS_KEY` to protect link metadata and the CRM’s canonical HTTPS `PUBLIC_URL` for outbound feeds. Sync needs migration `0046`. Keep link URLs out of access logs. Google Calendar links work by default. For other trusted providers, set `CALENDAR_FEED_ORIGINS` to a comma-separated list of exact public HTTPS origins such as `https://calendar.example.org`. Only allow dedicated public calendar services, never internal networks or generic proxies. Query strings, redirects and embedded credentials are refused. This setting is controlled by the host.

The CRM stores imports and the original subscription snapshot in private R2 or VM storage. Each member can add ten sources of up to 5 MB each. A single read covers up to 62 days. Very frequent or excessively large recurrences are rejected. Back up database, files and credential settings together.

### Calendar accounts

- **CalDAV:** iCloud and Fastmail work as they are. Allow other servers with `CALDAV_ORIGINS`, a comma-separated list of exact HTTPS origins such as `https://mail.example.org`. Only list public mail or calendar servers.
- **Google:** in the Google Cloud project that holds your OAuth client, enable the **Google Calendar API**, add the redirect URI `https://<your CRM>/api/calendar-sync/google/callback`, and add the scopes `calendar.events` and `calendar.calendarlist.readonly` to the consent screen. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (or enter them under the Gmail provider in Settings). The **Connect Google Calendar** button appears once both are set. Google may require verifying the app before people outside your test users can connect.

Passwords and Google tokens are encrypted with `CREDENTIALS_KEY`. Event titles and times from synced calendars are stored in the database for display and booking checks.
