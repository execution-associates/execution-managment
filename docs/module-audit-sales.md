# Sales module audit: contacts, pipeline, projects, payments, docs, workflows

Audit date: 2026-12-18. Scope: Contacts, Pipeline, Projects/Tasks, Payments (Stripe), Files documents and spreadsheets, Workflows (automation outbox), Overview dashboard, global search, and the MCP and AI chat paths that touch sales data.

Method: code review of the working paths, `npx vitest run worker` (33 files and 223 tests passed), and a throwaway probe that ran `scopeWorkspace` and `mergeScopedWorkspace` against a synthetic workspace. No server was started, nothing was deployed and no files other than this one were changed.

Severity: **P1** means data integrity, wrong sends or money state. **P2** means a missing core workflow or misleading UI. **P3** is polish or a known limitation.

## Follow-up in this checkout

The findings below describe the initial review. The [full-page editors](office.md) now keep the tab open and save owner edits in place. The quick editor still saves a copy. Delayed sends now recheck deal eligibility (0018). Workspace saves reject newly broken references and project deletes that would erase hidden tasks. Verified checkout expiration and asynchronous failure events now mark matching pending payments failed. Existing Stripe endpoints need the additional events in [the deployment guide](../DEPLOYMENT.md). Search now covers contact addresses and phone numbers, projects, tasks, files, payments and calendar events. Overview links into projects. Remaining gaps include contact imports and activity history, manual payment voiding, and full balance tracking. Queued message text still reflects the version at scheduling.

## Initial findings

### P1-1. Delayed stage workflows still send after the deal has left the stage

- **Where:** `worker/automation.ts` `sendOutboxItem` (about lines 271–313). The send check covers the rule, the contact, consent, the recipient and opt-out. It never rechecks the deal's current stage, whether the deal still exists, or `rule.stageId`.
- **Repro:** Create the rule "deal.stage_changed → stage *Proposal*, email, delay 3 days". Move a deal to Proposal, then to Won the next day. The "still thinking it over?" follow-up still goes out on day 3.
- **Also:** The subject and body are rendered when the message is queued (`prepareAutomationStatements`). Edits to the rule text, or to the deal or contact name, made during the delay never reach the message. Only a channel or provider change, or disabling the rule, stops it.
- **Fix:** Store `deal_id` and `stage_id` on `automation_outbox` with a migration. For `deal.stage_changed` and for rules with a `stageId`, skip when `deal.stageId !== rule.stageId` or the deal no longer exists. You could also re-render the preview at send time, or skip when `rule.stageId` changed. Add a vitest case next to the existing outbox tests in `worker/automation.test.ts`.

### P1-2. Stripe pending payments never expire or fail, and the UI keeps offering dead links

- **Where:** `worker/providers.ts` `verifyStripePayment` (about lines 428–475) handles only `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Everything else returns `null`, and nothing ever sets `status: 'failed'`. `worker/access.ts:335` `canChange('payments') → false` blocks every manual change, admin included. In `src/Settings.tsx` (Payments), every `pending` row keeps showing a "Copy checkout link" button.
- **Repro:** Create a checkout link and leave it unpaid. After Stripe's default 24-hour expiry, the row still reads `pending` with a copyable link that no longer works. An async payment such as ACH that fails also stays `pending` forever. The admin cannot cancel or void the row. The probe confirmed the admin edit is refused with `You cannot change this item in payments.`
- **Fix:** Handle `checkout.session.expired` (mark it `failed`, or add an `expired` status) and `checkout.session.async_payment_failed`. In the UI, hide the copy button when `createdAt` is more than 24 hours old. Add an admin "Void request" action as a server endpoint, because the workspace PUT path rightly forbids payment edits. Document the extra webhook events in `docs/` next to the Stripe setup.

### P1-3. Deleting records leaves dangling references, with no server-side integrity check

The probe ran these through `mergeScopedWorkspace` as the real PUT path does:

| Action | Result |
| --- | --- |
| Member with Contacts access deletes a contact used by **another member's** deal | Allowed. `deal.contactId` now points at nothing. |
| Admin deletes a deal and its stage while a payment references the deal | Allowed. The payment row shows "Archived deal" and the stage is gone. |
| PUT a deal with `stageId: 'nope'` and `contactId: 'ghost'` | Accepted. |
| Member owner deletes their project | Silently cascades and deletes **other members' hidden tasks** on it (`access.ts:406-410`). |

- **Where:** `worker/access.ts` `validateWorkspace` only checks shapes and duplicate IDs. `canChange('contacts')` is `canAccess(member,'Contacts')` alone.
- **Impact:** A deal with a missing stage disappears from every board column (`src/CRM.tsx` `Pipeline` filters by `stageId`) and from the Overview totals. Workflows for a contact-less deal silently skip. Today the UI exposes few delete paths (see P2-1), but the API accepts all of these, and the delete buttons the team adds next will hit them.
- **Fix:** In `validateWorkspace` or `mergeScopedWorkspace`, reject deals whose `stageId` is not in `stages`. Reject or clear `contactId`/`dealId` references that point at removed rows, or block the removal with a 409 that names the dependents. Restrict contact deletion to managers and admins, or block it while deals reference the contact. Show the project owner how many hidden tasks the cascade will delete.

### P2-1. No way to delete contacts, deals or pipelines in the UI

- **Where:** `src/CRM.tsx`. `ContactEditor`, `DealEditor` and `PipelineEditor` have no delete action. The only removal is "Remove stage" (line 376). The MCP server has no delete or update tools either (`worker/mcp.ts`, which only has `create_contact` and `create_task`).
- **Impact:** Test data, duplicates and abandoned pipelines stay forever. Even a lost deal can only be moved to a Lost stage.
- **Fix:** Add delete actions with confirmation, applying the integrity rules from P1-3. Offer "archive pipeline", or block pipeline deletion while it still has deals.

### P2-2. Project owners who are members cannot see or manage other people's tasks on their own project

- **Where:** `worker/access.ts:233`. For `member`, `tasks` is filtered to `assigneeId === member.id` even on projects the member owns. `src/modules/Projects.tsx` then works out progress from the visible tasks only.
- **Repro:** The probe had member m1 own project *Mine* with one task assigned to m2. m1 sees 0 tasks and 0/0 progress. Deleting the project also deletes m2's task (P1-3).
- **Fix:** Include all tasks on projects where `project.ownerId === member.id` in `scopeWorkspace`. Allow `canChange('tasks')` for the project owner. The assignee picker in `Projects.tsx` is already disabled for non-team users, so decide whether owners may assign tasks to others.

### P2-3. Global search is shallow

- **Where:** `src/main.tsx:349-360`.
- **Gaps:**
  - Contacts match only on name and company, not email or phone (the Contacts page filter in `CRM.tsx:100` does include them).
  - Projects, tasks, files and payments are not indexed.
  - The detail text "Deal" is matched, so typing `deal` lists every deal.
  - Results are capped at 12 with no "more" link.
- **UI bug:** The "No results found." condition (lines 545–554) does not account for the "Connect AI", "AI studio", "New document" and "New spreadsheet" shortcuts. Typing `codex` or `docx` shows a shortcut and "No results found." together.
- **Fix:** Search contact email and phone. Add projects (needs `openId` support in `Projects`, which `main.tsx:373` does not pass today) and files. Match on label only, not the detail. Compute the empty state from the full list of rendered results.

### P2-4. No contact detail or activity view, no dedupe, no import or export

- **Where:** `src/CRM.tsx` `Contacts`. Clicking a row opens the edit form only. Deals, payments, messages and projects for that contact are not shown, only a deal count.
- **Duplicate handling is inconsistent:** MCP `create_contact` rejects a duplicate email with 409 (`worker/mcp.ts:301-306`), while the UI `ContactEditor` accepts duplicates and does not validate the email beyond `type=email`.
- No CSV import or export exists anywhere in `src/` or `worker/`. That makes it a hard requirement for onboarding a real sales team.
- **Fix:** Add a contact drawer listing linked deals, payments and Inbox threads (matched by email or phone, as `Overview.tsx` already does). Add a dedupe warning on email, and CSV import and export. Keep in mind the workspace document limit of about 1.5 MB (`worker/platform.ts` `writeWorkspace`) when sizing imports.

### P2-5. Payments page promises "deposits and balances" but tracks neither balance nor deal linkage

- **Where:** `src/Settings.tsx` `Payments`. There is no paid-vs-deal-value balance, and no per-deal payment view in `DealEditor`. The deal picker lists every deal with a contact, including Lost ones, and the amount defaults to the full deal value even after a deposit.
- **Fix:** Show "paid / value" per deal and default the amount to the remaining balance. Hide or label lost deals. Change the page description until balances exist.

### P3 items

1. **Ctrl/Cmd+S closes the editor** (`src/modules/Office.tsx` `save()` calls `onClose()` after saving). Every save also creates a new file (documented in `docs/office.md`), so repeated Ctrl+S during editing produces many copies and kicks the user out. Fix: keep the editor open after a keyboard save, or replace the previously saved copy.
2. **Spreadsheet formulas reject leading-dot decimals and percents.** `=.5*A1` and `=10%*A1` return `#FORMULA!` (`src/modules/office-sheet.ts` tokenizer). Document this or accept them.
3. **Overview "My tasks" shows only tasks due exactly today.** Overdue tasks are not counted or highlighted (`src/Overview.tsx` items and taskRows). "Open pipeline" adds up all pipelines together.
4. **Projects has no deep link.** `main.tsx` does not pass `openId` to `Projects`, and Overview task rows are not clickable to their project.
5. **Deal model gaps.** There is no expected close date, probability, created date or loss reason. `updatedAt` is never shown.
6. **The MCP `list_deals` tool returns only `id`, `value` and `stageId`** (`worker/mcp.ts:338-344`). There is no title or contact, so an agent cannot tell deals apart.
7. **The AI chat only sees counts** (`src/assistant.ts` `systemPrompt`). It cannot answer record-level questions ("which deals are stuck in Proposal?") and can only add pipelines and draft workflows. That is fine as a design choice, but the UI copy should say so.
8. **Contact-created workflows fire only once, at creation.** If consent is recorded later, the welcome message has already been skipped at send time (`hasConsent` check) and is never retried. Document this in `docs/workflows.md`, or trigger on the consent change.
9. **Workflow throughput** is five outbox items per cron tick (`dispatchAutomation` default limit 5, cron `* * * * *`), about 300 an hour. A bulk stage move or a large import will back up, and delays will grow. Document it or raise the limit with a time budget.
10. **Optimistic concurrency is workspace-wide.** Any other write (a Stripe webhook, website form, MCP call or teammate save) makes the next save fail with a 409. The client refreshes, but the user has to resubmit (`main.tsx` `save`). This is acceptable for small teams. If conflicts get frequent, consider a field-level merge.

## Remaining priorities

1. Add a contact activity view, CSV import and duplicate detection.
2. Review owner visibility for tasks assigned to other people before changing the current privacy boundary.
3. Add balance tracking, checkout cancellation and safe record deletion.

## Initial reproduction notes

- The original test suite passed before the review. New tests cover the delivery, checkout, referential integrity and search fixes.
- The probe script (scratchpad only, not committed) bundled `worker/access.ts` with esbuild. It built a workspace with an admin, two members, one contact, one deal owned by member 2, one project owned by member 1 with a task assigned to member 2, and one pending payment. It then ran `scopeWorkspace` and `mergeScopedWorkspace`. The observed outputs are quoted in P1-2, P1-3 and P2-2.
