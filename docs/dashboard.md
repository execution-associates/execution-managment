# Overview and notifications

## Daily brief

Open **Overview → Daily brief** to see assigned tasks that are overdue or due today, failed or expired checkouts recorded as failed in the past 30 days by creation date, open deals without recent updates and failed or uncertain social posts. Open a row to inspect the original record. The brief respects section access and shows up to ten items per category. Ordinary members see only their own deals. The deal list searches all open stages and ranks by value. A quiet deal may still have had recent conversations. Choose a 7, 14 or 30 day threshold.

Pick a preset or **Describe your ideal day**. For example, ask for three 20-minute blocks starting with overdue tasks, then deal reviews. Admins can use a paired Codex or Claude CLI or a connected AI API. Anyone can copy the rule request and paste the JSON response. The model receives the request and supported rule format. The CRM applies the draft to your data locally. **Remember priorities** stores only the rule in this browser. A saved rule never creates events automatically.

With Calendar access, select items and preview open slots before **Add private blocks**. The planner checks visible personal and shared CRM events, uses local time and stops at 6 PM. External calendars are excluded. Up to eight blocks can be added at once. It sends no invitations, customer messages or payments. **Undo last plan** is available in this dialog until you close it or add another plan. Later, edit or delete blocks from Calendar. The event notes identify the source record to avoid planning a second future block for it.

## Choose your dashboard

For drag-and-drop reports, chart imports and calculated metrics, separately enable [Reporting studio](reports.md) in the module marketplace.

On **Overview**, choose **Customize dashboard**. Pick up to four totals, use the arrows to arrange them and choose the sections to show. Clear one total to make room for another. Pick **Save layout**. To start over, choose **Restore defaults** and save.

Your choices apply to both themes. Pacific shows the agenda, Inbox and tasks separately. After Hours groups them under **Up next**. The sales pipeline is available in either theme. The agenda arrows change the day shown without changing the **Meetings today** total.

Dashboard choices are stored per member in the current browser. They contain only section and total selections and whether to show the checklist. Changing dashboard visibility does not change access. A removed permission also removes that feature from the dashboard.

The contact count and open pipeline use workspace totals when the server supplies them, including records outside the current page. The pipeline excludes won and lost stages. **My tasks** counts open assignments for the signed-in person. **Projects** counts all projects visible to that person.

## Get started

Admins see **Getting started** by default when contacts or pipelines are missing on a live installation. Open a step to build a pipeline, import contacts, invite a teammate or add a file. The checklist reflects the current workspace. All steps are optional. Dismiss it with the × button or bring it back through **Customize dashboard**.

## Check integrations

Admins can open **Integration health** on Overview. Choose a row to open the corresponding setup, calendar, inbox or workflow screen. Only connect services your team intends to use.

- **Configured** means the CRM found the required settings. A saved API key may still be expired or lack permission.
- **Enabled** refers to the relevant CRM switch or capability. Check the delivery log or provider dashboard to confirm a real delivery.
- **Authorize** means the Google app is set up and the sending account still needs authorization.
- **Online** refers to the paired CLI connection. Keep the terminal running.
- **Unavailable** means the check did not return usable information. Try **Refresh checks** and verify that the server and database migrations are up to date.

The checks read the CRM's status endpoints on demand. They do not call providers to validate credentials, send messages or run a model. Live checks are disabled in sample workspaces.

## Review notifications

Open the bell in the header from any workspace section. The dot signals items in your current workspace snapshot, including overdue assignments, unread messages, social posts requiring attention, failed or expired checkout requests created in the last week, and an admin setup proposal when available.

Opening the bell also checks for recent failed or uncertain workflow deliveries if you have Workflows access. These notices use entries updated within seven days from the most recent 75 returned by the log, subject to member visibility. For an uncertain outcome, check the provider first to avoid sending twice. Admins also see setup issues affecting enabled workflows, scheduled posts, voice or a paired CLI.

Selecting an item takes you to the related record or section. Opening the bell leaves messages unread. Refresh the workspace for new records. **Refresh checks** reads the setup and delivery information again without updating the workspace.
