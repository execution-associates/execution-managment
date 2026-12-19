# CRM workflows

Workflows can react to new contacts, new deals, deal stage changes, new projects, and confirmed Stripe payments. Each rule schedules one email, SMS, or team chat message. For a follow-up sequence, add rules that share the same trigger and filters. Give each rule its own provider and delay. For example, alert the team in Slack as soon as a deal enters Qualified, then queue an email to the opted-in contact 30 minutes later.

For deal, project, and payment events, you can restrict a rule to a pipeline stage and set an inclusive minimum in USD. The payment trigger uses the amount received. The other triggers use the deal value. The minimum uses the value at the time of the event. At delivery time, the worker skips paused or deleted rules and rechecks the address, channel consent, and opt-outs for email and SMS.

A delayed message about a deal is also rechecked against the deal when it is due. The worker skips it in these cases:

- The deal was deleted.
- The rule has a stage and the deal is no longer in that stage, or the rule now names a different stage.
- For a stage change, the deal has left the stage that triggered it. A deal that leaves a stage and comes back gets only the follow-up from its latest move.
- For a new deal or stage change by email or SMS, the deal now belongs to a different contact.

For example, a "still thinking it over?" email set for 3 days after a deal enters Proposal is not sent if the deal moved to Won in the meantime. The **Delivery log** shows the reason. The subject and body are written when the message is queued, so later edits to the rule text or to the contact's or deal's name do not change a queued message. Apply `0018_workflow_deal_recheck.sql` for this check. Messages queued before that migration are rechecked from their trigger. If the worker cannot tell which deal or stage an older message was for, it sends a message without a stage filter and skips one with a stage filter or a stage-change trigger.

## Visual builder

**Workflows → Visual builder** draws a follow-up as one flow: a trigger at the top, one column for each branch, and an ordered sequence of message steps in each column. Managers and administrators can build flows. Members can open a flow to view and test it.

- **Branches.** Each branch has a label, an optional pipeline stage, and an optional inclusive minimum in USD. These are the same filters a single rule has. There is no "otherwise" branch. One event starts every branch whose stage and minimum match, so two branches exclude each other only when they name different stages. The builder lists the branches that can run together under each condition. A flow that starts when a contact is created has no filters, and all its branches run.
- **Steps and timing.** Add an email, SMS, or team chat step with the buttons under a branch, or drag one from the palette beside the trigger. Drag a step by its handle to reorder it or move it to another branch. The arrow buttons and the **Branch** menu in an open step do the same from the keyboard. Each step waits a number of minutes, hours, or days after the step before it. The card shows the resulting time after the trigger. A moved step keeps its own wait.
- **Test run.** Choose an example contact, deal, stage, and amount. The builder marks each branch as **Runs** or **Skipped** with the reason and lists the scheduled steps in time order. **Run dry preview** renders every scheduled message and checks the recipient, consent, and opt-outs, as the rule editor's preview does. It sends nothing. With an example deal, the builder renders a branch that has a minimum amount in the browser, so stored opt-outs are checked only when you choose a real deal.
- **Saving.** A flow saves as ordinary rules, one for each step. Each rule carries its branch's stage and minimum and its total delay from the trigger. New steps are saved paused. Steps that were already enabled stay enabled, and edits to them take effect when you save. Use **Enable all** or **Pause all** on the flow, or the switch on each rule in **Rules**.

Saved flows appear under **Flows**, where you can reopen, duplicate, pause, or delete them. A duplicate is a new flow with every step paused. The steps also appear in **Rules** and the **Delivery log**, named `Flow › Branch › Step`. You can edit a step in the rule editor. If you rename it there, the builder falls back to generated branch labels. If you change its trigger there, it leaves the flow.

Delivery works as it does for any rule. The worker schedules each step on its own from the trigger event, so a failed or skipped step does not hold back later steps, and a step cannot wait for a reply or for an earlier step to finish. At delivery time the worker skips paused or deleted steps and rechecks the address, consent, and opt-outs. Removing a step from a flow deletes its rule, and queued messages for it are skipped. Only administrators can add or change team chat steps. Other managers can view and test a flow that contains them. A flow can have up to 6 branches of 10 steps each, and a step can land up to 365 days after the trigger.

## Slack and Mattermost

Administrators can also choose **Workflows → Describe a workflow** to draft steps from a prompt in [AI studio](studio.md). Public website submissions can trigger internal alerts on contact and deal creation. To follow up with a customer, review the inquiry, record consent and move the deal to a stage with the appropriate workflow.

Create an incoming webhook in the team chat provider for the channel that should receive CRM notifications. Set these values in the Worker environment or in the VM service environment through its deployment configuration.

| Destination | Server configuration                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack       | Store the complete incoming URL as `AUTOMATION_SLACK_WEBHOOK_URL`.                                                                                                                              |
| Mattermost  | Store the complete incoming URL as `AUTOMATION_MATTERMOST_WEBHOOK_URL` and set `AUTOMATION_MATTERMOST_ORIGIN` to the HTTPS origin of the Mattermost server, such as `https://chat.example.com`. |

Each provider has one configured channel. The URL is a secret. Use the Worker secret store or the VM's protected environment file. Choose a private channel whose members may see the metadata you include. Slack requires an official Slack webhook origin. Mattermost must match the configured HTTPS origin. The worker requires a direct response from the configured URL. [Slack incoming webhooks](https://api.slack.com/messaging/webhooks), [Mattermost incoming webhooks](https://docs.mattermost.com/developers/integrate/webhooks/incoming)

Apply the repository migrations for your deployment, including `0006_workflow_chat.sql`. In **Workflows**, an administrator can select **Team chat**, choose Slack or Mattermost, and run a dry preview. Chat templates support deal ID, stage, and value, plus project ID or payment amount on the corresponding triggers. A contact-created alert uses static text. Keep personal information out of the message. The integration status exposes whether a webhook is configured, while the secret remains on the server.

New rules start paused in the editor. Delivery requires an enabled rule and `AUTOMATION_SEND_ENABLED=true`. The log marks matching deliveries as skipped while global delivery is off. Before posting a chat alert, the worker checks that the rule's delivery settings and destination still match the queued message.

The **Delivery log** records accepted messages, skips, failures, and deliveries that need review. The worker retries explicit rate limits with backoff and observes `Retry-After` delays up to 24 hours. If a network failure or an unexpected response leaves the delivery outcome unclear, check the destination before sending a replacement. Each rule in a sequence runs on its own schedule. [Slack Web API and webhook rate limits](https://docs.slack.dev/apis/web-api/rate-limits/)
