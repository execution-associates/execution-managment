# CRM workflows

Workflows can react to new contacts, new deals, deal stage changes, new projects, and confirmed Stripe payments. Each rule schedules one email, SMS, or team chat message. For a follow-up sequence, add rules that share the same trigger and filters. Give each rule its own provider and delay. For example, alert the team in Slack as soon as a deal enters Qualified, then queue an email to the opted-in contact 30 minutes later.

For deal, project, and payment events, you can restrict a rule to a pipeline stage and set an inclusive minimum in USD. The payment trigger uses the amount received. The other triggers use the deal value. The minimum uses the value at the time of the event. At delivery time, the worker skips paused or deleted rules and rechecks the address, channel consent, and opt-outs for email and SMS.

A delayed message about a deal is also rechecked against the deal when it is due. The worker skips it in these cases:

- The deal was deleted.
- The deal no longer meets the stage condition or moved to another stage after entering an Otherwise branch.
- For a stage change, the deal has left the stage that triggered it. A deal that leaves a stage and comes back gets only the follow-up from its latest move.
- For a new deal or stage change by email or SMS, the deal now belongs to a different contact.

For example, a "still thinking it over?" email set for 3 days after a deal enters Proposal is not sent if the deal moved to Won in the meantime. The **Delivery log** shows the reason. The subject and body are written when the message is queued, so later edits to the rule text or to the contact's or deal's name do not change a queued message. Apply `0018_workflow_deal_recheck.sql` for this check. Messages queued before that migration are rechecked from their trigger. If the worker cannot tell which deal or stage an older message was for, it sends a message without a stage filter and skips one with a stage filter or a stage-change trigger.

## Email campaigns

1. In **Contacts**, pick a manual, smart or imported list. For checked rows, use **New list** to save the selection. You can refine a list with search and additional AND/OR filters.
2. Choose **Start campaign** beside the results count. You can also choose **Email campaigns → New campaign** in Inbox or Workflows. On a phone open the Inbox folder menu.
3. Choose the sending provider and write a subject and plain-text message. Campaigns use the configured workflow sender, separate from your personal Inbox identity and signature. Personalize with `{{firstName}}`, `{{name}}` or `{{company}}`. Use **Add drip email** to add up to nine follow-ups. Each delay starts when the provider accepts that person's previous email.
4. Choose an optional start time in your device's time zone. **Save & review** stores a draft and fixes the audience. It includes matching contacts with email consent and a plausible email address, once per normalized address. Counts cover the whole database before opt-outs and final address validation. Preview values are fictional. Editing and reviewing again rebuilds the audience.
5. Approve the audience and messages, then launch or schedule. A blank start time means the next delivery run. New list members do not join a running campaign. Each send rechecks the creator's permissions, membership, filters, address, consent and shared workflow opt-outs. A contact who no longer qualifies skips the remaining emails. Replies do not stop this sequence.
6. Open **Email campaigns** to review progress, pause, resume or cancel. A request already in flight can finish. Accepted counts provider acknowledgments across steps. An ambiguous response stops that recipient and pauses the campaign for review. Stale sending attempts become unknown after ten minutes. Unknown and failed emails never retry automatically. Check the provider log before deciding whether to contact someone again.

Administrators and managers with both Contacts and Workflows can start campaigns. Managers see their own campaigns. Administrators can view and stop other creators' campaigns. Only the creator can edit, launch or resume. The queue clears addresses when a recipient finishes the sequence or stops qualifying. Delete unused drafts to remove their saved audience.

### Delivery setup

Configure Cloudflare Email, Resend or Gmail for workflow sending. Set `AUTOMATION_PUBLIC_URL` to the public HTTPS CRM origin and `AUTOMATION_UNSUBSCRIBE_SECRET` to a dedicated, stable random secret. Keep `/api/unsubscribe` reachable by recipients. Each email includes a signed unsubscribe link. Cloudflare and Resend also receive one-click headers.

Set `AUTOMATION_SEND_ENABLED=true` only when ready to enable workflow and campaign delivery. With delivery off you can review drafts. Active campaigns wait while this switch is off. To keep a specific campaign stopped after re-enabling delivery, pause it.

The standard timer runs every minute. `CAMPAIGN_BATCH_SIZE` sets a shared limit of 1–75 recipients per run, default 10. At 10 per minute, 50,000 recipients take at least 83 hours and 20 minutes for one email if all qualify. Factor in your provider's daily quota, database writes, Worker limits and other active campaigns before changing this setting. A provider rate limit pauses the campaign. Resume after the limit clears.

## Visual builder

**Workflows → Visual builder** draws a follow-up as one flow: a trigger at the top, one column for each branch, and an ordered sequence of message steps in each column. Managers and administrators can build flows. Members can open a flow to view and test it.

- **Branches.** Use **Stage is** or **Stage is not** with an optional inclusive minimum in USD. A negative stage filter needs a deal with a known stage. One event starts every matching branch. Choose **Otherwise** on one branch to catch events that match none of the other filters. A matching branch still counts when its steps are paused or a contact has opted out. The builder lists branches that can run together. A new contact has no stage or amount, so every branch runs for that trigger.
- **Steps and timing.** Add an email, SMS, or team chat step with the buttons under a branch, or drag one from the palette beside the trigger. Drag a step by its handle to reorder it or move it to another branch. The arrow buttons and the **Branch** menu in an open step do the same from the keyboard. Each step waits a number of minutes, hours, or days after the step before it. The card shows the resulting time after the trigger. A moved step keeps its own wait.
- **Test run.** Choose an example contact, deal, stage, and amount. The builder marks each branch as **Runs** or **Skipped** with the reason and lists the scheduled steps in time order. **Run dry preview** renders every scheduled message and checks the recipient, consent, and opt-outs, as the rule editor's preview does. It sends nothing. With an example deal, the builder renders a branch that has a minimum amount in the browser, so stored opt-outs are checked only when you choose a real deal.
- **Saving.** A flow saves as ordinary rules, one for each step. Each rule carries its branch's stage and minimum and its total delay from the trigger. New steps are saved paused. Steps that were already enabled stay enabled, and edits to them take effect when you save. Use **Enable all** or **Pause all** on the flow, or the switch on each rule in **Rules**.

Saved flows appear under **Flows**, where you can reopen, duplicate, pause, or delete them. A duplicate is a new flow with every step paused. The steps also appear in **Rules** and the **Delivery log**, named `Flow › Branch › Step`. You can edit a step in the rule editor. If you rename it there, the builder falls back to generated branch labels. If you change its trigger there, it leaves the flow.

The worker schedules each step independently from the trigger event. An earlier failure or skipped step leaves later steps on their original schedule. At delivery time the worker skips paused or deleted steps and rechecks the address, consent, and opt-outs. Only administrators can view or edit flows containing team chat or reply conditions. A flow can have up to 6 branches of 10 steps each, and a step can land up to 365 days after the trigger.

## Waiting for replies

Apply migration `0024_workflow_conditions.sql`. As an administrator, edit an email or SMS step, set a delay of at least one minute from the trigger and choose a **Reply condition** and **Inbox for replies**. Select the active mailbox that actually receives inbound mail or Twilio texts. An outbound provider alone cannot report replies.

- **Stop on reply** cancels this step when the inbox receives a matching message. Enable it on every follow-up that should stop.
- **Wait for reply** makes the step due on the first matching message. The next scheduler run can deliver it. The scheduled time becomes the reply deadline. With no matching message by that time the step is skipped.
- **Send as scheduled** leaves this step independent of replies.

For example, send an introductory email immediately. Add a reminder one day later with **Stop on reply**. A second branch can send an acknowledgement with **Wait for reply** and the same one-day deadline. In **Test run**, try both simulated reply scenarios. This uses no private inbox data and sends nothing.

Each step watches from the original trigger until its deadline. Matching uses the selected inbox, the same channel and the contact's email address or phone number. An unrelated message or automatic response from the same address also counts. The system does not inspect the subject, body or thread. A replayed webhook for an older inbox message cannot activate a new wait. Removing the message later cannot reverse the decision. A message already submitted to a provider cannot be recalled.

Changing the selected mailbox, removing access, or changing a reply condition cancels affected queued steps when checked for delivery. Consent and opt-outs still apply. Check **Delivery log** as an administrator to see skips and delivery outcomes.

## Slack and Mattermost

Administrators can also choose **Workflows → Describe a workflow** to draft steps from a prompt in [AI studio](studio.md). Public website submissions can trigger internal alerts on contact and deal creation. To follow up with a customer, review the inquiry, record consent and move the deal to a stage with the appropriate workflow.

Create an incoming webhook in the team chat provider for the channel that should receive CRM notifications. Set these values in the Worker environment or in the VM service environment through its deployment configuration.

| Destination | Server configuration                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack       | Store the complete incoming URL as `AUTOMATION_SLACK_WEBHOOK_URL`.                                                                                                                              |
| Mattermost  | Store the complete incoming URL as `AUTOMATION_MATTERMOST_WEBHOOK_URL` and set `AUTOMATION_MATTERMOST_ORIGIN` to the HTTPS origin of the Mattermost server, such as `https://chat.example.com`. A [Chat posting address](chat.md#bots) from this CRM works here too. |

Each provider has one configured channel. The URL is a secret. Use the Worker secret store or the VM's protected environment file. Choose a private channel whose members may see the metadata you include. Slack requires an official Slack webhook origin. Mattermost must match the configured HTTPS origin. The worker requires a direct response from the configured URL. [Slack incoming webhooks](https://api.slack.com/messaging/webhooks), [Mattermost incoming webhooks](https://docs.mattermost.com/developers/integrate/webhooks/incoming)

Apply the repository migrations for your deployment, including `0006_workflow_chat.sql`. In **Workflows**, an administrator can select **Team chat**, choose Slack or Mattermost, and run a dry preview. Chat templates support deal ID, stage, and value, plus project ID or payment amount on the corresponding triggers. A contact-created alert uses static text. Keep personal information out of the message. The integration status exposes whether a webhook is configured, while the secret remains on the server.

New rules start paused in the editor. Delivery requires an enabled rule and `AUTOMATION_SEND_ENABLED=true`. The log marks matching deliveries as skipped while global delivery is off. Before posting a chat alert, the worker checks that the rule's delivery settings and destination still match the queued message.

The **Delivery log** records accepted messages, skips, failures, and deliveries that need review. The worker retries explicit rate limits with backoff and observes `Retry-After` delays up to 24 hours. If a network failure or an unexpected response leaves the delivery outcome unclear, check the destination before sending a replacement. Each rule in a sequence runs on its own schedule. [Slack Web API and webhook rate limits](https://docs.slack.dev/apis/web-api/rate-limits/)
