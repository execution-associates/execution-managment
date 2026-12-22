# Calendar sync

Calendar sync is included with Calendar on Cloudflare and VM installations. Members manage only their own sources. No external sign-in is required.

## Add a calendar

Open **Calendar → Calendar sync**. Choose a source name and paste a private Google Calendar iCal address, or an HTTPS link ending in `.ics` on an approved host. Never paste a private feed URL into an AI conversation. The CRM reads the calendar again when you open the Calendar or Overview, change the date range, return to the tab, click **Refresh now**, or leave the page visible for five minutes. This is one-way viewing. Make edits in the source calendar.

For a one-time copy, choose **Import .ics file**. The calendar stays private and read-only. Identical files and duplicate occurrences with the same UID and start time are skipped. No invitations, email or automation are sent. The source can be removed without altering the original. Repeat events, single-instance changes, cancellations and all-day dates are supported. Include time zones in exports. Floating times without a calendar time zone use UTC.

**Stale calendar** means the live read failed. The CRM can show the original copy saved at subscription time. It may omit new bookings or show appointments since canceled. Confirm availability with the host before booking. This release does not reserve public booking slots or write back to external calendars.

## Show CRM events elsewhere

Select **Create private link** and add the link by URL to your calendar app. Anyone with the link can read titles, notes and times for events you own in this CRM. Other members’ events and external calendars are excluded. **Revoke link** stops new reads. Cached events in other apps can remain until those apps refresh. Suspended accounts and members without Calendar access cannot serve a feed.

## Administrator setup

Use the existing stable `CREDENTIALS_KEY` to protect link metadata and the CRM’s canonical HTTPS `PUBLIC_URL` for outbound feeds. No new calendar tables are needed. Keep link URLs out of access logs. Google Calendar links work by default. For other trusted providers, set `CALENDAR_FEED_ORIGINS` to a comma-separated list of exact public HTTPS origins such as `https://calendar.example.org`. Only allow dedicated public calendar services, never internal networks or generic proxies. Query strings, redirects and embedded credentials are refused. This setting is controlled by the host.

The CRM stores imports and the original subscription snapshot in private R2 or VM storage. Each member can add ten sources of up to 5 MB each. A single read covers up to 62 days. Very frequent or excessively large recurrences are rejected. Back up database, files and credential settings together.
