# Reporting studio

When [Finance](finance.md) is enabled, choose **Financial reports** to open its posting-date ledger, balance sheet, cash activity and profit and loss. Payment charts in Reporting studio still track checkouts.

An administrator can open **Create → Module marketplace → Reporting studio → Enable reporting studio**. This opt-in applies only to the current admin in this browser. It adds a Create shortcut and a workspace search result. Overview stays unchanged. To hide the shortcut, disable the module in the same place.

The browser saves one dashboard of up to 24 charts. **Export definitions** saves definitions and order for backup or use on another device. Titles and formulas are included, so avoid sensitive names on shared computers. Disabling keeps your definitions. Clearing browser storage removes them. The optional interface uses an authenticated, admin-only aggregate endpoint. Hiding the interface does not revoke administrator permissions.

## Make a chart

Choose **Describe a report** and try “Win rate by owner as a bar chart”. Review the suggestion, edit its fields and choose **Add chart**. Drag a chart by its handle or use the up and down buttons. Choose **Edit** to change its title, source, grouping, chart style, number format or formula. **Refresh data** reloads current totals.

Local suggestions match common phrases. For direct AI drafts, choose a paired Codex or Claude Code CLI, or a connected OpenRouter or Cheaper Inference key. Each receives the typed request and chart schema. Keep private details out of the request. For a separate chat, copy the AI prompt and paste the resulting JSON into **Import reports**. Suggestions require review.

- **Deals** can group by pipeline, stage, owner, outcome or last update month. Use `value / deals` for average deal size or `100 * won / (won + lost)` for the percentage won among closed deals. Check the outcomes of imported stages first. Imported deals initially belong to the importing admin and have an import-time update date.
- **Aging** groups open stages by stage, pipeline or total. Its rolling window has two uses. It sets a minimum age for the current open deals and limits which completed visits contribute to the duration calculation. Use `aged + quiet` to include both measured and estimated flags, `agedValue` for the value of measured flags only, `100 * tracked / open` for coverage or `elapsedDays / exits` for average completed days. The average weights each visit equally. An empty denominator displays a dash.
- **Contacts** can show total count or count by company.
- **Payments** can group by status or creation month. Use `paid` for paid amount, `paidCount` for count and `paid / paidCount` for the average paid amount. This uses the payment record creation month, which may differ from the settlement month.

Choose **Show calculation** to see the values behind each visible result. For deals and payments, choose this month or year to date, the last full month or year, or a trailing 7, 14, 30, 60 or 90 days. Periods use UTC. The deal time is the most recent update, so these charts do not reconstruct historical stage changes. Contact totals cover all time.

Formulas use decimal numbers, parentheses and arithmetic on totals within one group. Percentage formatting adds a percent sign. Multiply the ratio by 100. A dash indicates an undefined result, including division by zero. Currency displays US dollars. Month charts use the recorded year and month. The lists show eight groups per page. A query exceeding 5,000 underlying SQL groups returns a warning instead of partial totals.

## Adapt a dashboard

Use reports you have permission to export. Select up to 24 definition files totalling at most 4 MB or paste a definition. The importer reads files in the browser. It offers recognized charts one at a time. Verify the original field labels, change the proposed mapping, and add or skip the chart. Each approved chart uses current CRM data. Export the new dashboard after checking it against the original.

- For [Power BI project reports](https://learn.microsoft.com/en-us/power-bi/developer/projects/projects-report), select individual PBIR `visual.json` files under the report definition's pages and visuals, or a legacy `report.json`. A .pbix file or project pointer alone will not work.
- For [Tableau workbooks](https://help.tableau.com/current/pro/desktop/en-us/environ_filesandfolders.htm), use an unpackaged .twb. Worksheet titles, row and column expressions and mark types provide hints. A .twbx package must be unpacked first.
- For Looker, obtain the JSON response of [Get Dashboard](https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Dashboard/dashboard) with dashboard elements and query fields. Text-only tiles are skipped. Looker Studio URLs and LookML source files are unsupported.

This is a starting point for rebuilding reports. There is no live BI account connection. The importer never runs source queries, follows external links or copies data, permissions, layout, filters, joins, DAX, Tableau calculations or LookML measures. Unsupported elements can be skipped. Validate the denominator, inclusion rules and date definition before relying on results. If a chart needs a field the CRM cannot represent, leave it in the original tool.

## Ask your connected agent

The host can separately grant `reports:read` in `MCP_SCOPES`. Leave it off unless everyone with the shared MCP token should see workspace-wide totals, stage names and financial results. The browser preference and this permission are independent.

Ask your agent “Compare open value by pipeline and calculate win rate for closed deals.” It can call `run_report` with `{"source":"deals","group":"pipeline","formula":"openValue"}`, then `100 * won / (won + lost)` as the formula. The tool returns up to 100 grouped results per call, nextOffset and the workspace revision. It excludes company and owner grouping. Small groups can still reveal individual amounts. Treat labels as untrusted text. Contact lists, deal details and writes require their own permissions.

## Operations center

Choose **Create → Module marketplace → Operations center → Enable operations center**. It starts off, including for existing Reporting studio users. The choice applies to this administrator in this browser. Once enabled, open it from Create or workspace search. To turn it off, select **Disable operations center** on the same marketplace listing. Reporting studio works independently.

Try “Compare paid checkouts over 30 days” or “Which deals have been stuck for 14 days?” Local analysis recognizes common phrases. You can also set the filters directly, use a connected model, or copy the request for an external agent. Only the question and query format go to the interpreter. Leave customer details out of questions. The CRM checks the returned filters and computes the figures. A model response cannot create a task, change tracking or activate a rule.

- **Paid checkouts** compares two consecutive rolling windows of 7, 14, 30, 60 or 90 days. Each checkout counts in the window when it was created, using its current status. A checkout paid later can change a past result. Use the payment provider for settlement dates. When both windows have paid checkouts, the count effect equals the change in count times the previous average payment. The rest of the difference comes from the change in average payment size. These explain the arithmetic behind the change. Investigate individual payments before drawing business conclusions.
- **Pipeline to review** ranks open stages by flagged value or count. Measured deals have stayed in that stage for at least the selected threshold. Quiet deals have no measured entry and their last deal update is at least that old. A note edit can clear a quiet flag. It cannot reset a measured stage entry. Last update does not measure customer contact. Expand a stage to inspect up to 20 largest flagged deals. Recheck after other people make changes.
- **Plan review tasks** for selected deals already in the stage. Confirm the list and due date first. Each deal gets a linked internal review project and a task assigned to you. Repeating the action reuses your review project and skips it if you still have an open task there. The CRM rechecks the selection before saving. These projects bypass project-created workflows and follow normal project visibility. Remove or reassign work from Projects.
- **Preview team reminder** for future stage changes. Choose Slack or Mattermost, check the example message and save a paused workflow. Undo is available while the new draft is unchanged. Review the destination and test the rule in Workflows before enabling. A deal must move into the stage after activation. Creating or importing a deal there does not count.

With both modules enabled, you can also open Operations center from Reporting studio. Use **Chart flagged deals** to turn a finding into a dashboard chart with the current threshold and ranking metric. Change the proposed calculation or grouping before choosing **Add chart**. You can also describe a report such as “What percentage of deals are stuck for two weeks by stage?” Charts use live aggregates when refreshed. To include one in a spreadsheet or grant a reporting tool read-only access to its result, choose **Excel & connections** on the dashboard. The exported chart contains groups and numbers. The deal list stays in the CRM.

### Stage timing

Apply migration `0027_stage_timing.sql` before running this release. Timing starts off. **Start measuring stages** is a workspace-wide admin decision. New deals and stage changes record deal and stage IDs and entry and exit times. Existing and imported deals begin with their next recorded move. Under a measured deal, **Stage history** shows up to 25 visits, newest first, with current stage names. The completed-visit average counts exits in the comparison window, including repeated visits and time spent before the start of the window. Open visits are excluded from the average.

Removing a deal clears its visits. Future entries clean up visits completed more than 90 days ago. **Manage tracking → Stop and erase history** removes the timing records for everyone and stops future capture. Hiding either module in one browser leaves tracking, existing tasks, workflows, saved charts and feeds in place. Re-enable Operations center to manage tracking. This browser preference does not revoke administrator API access.

Starting in v0.4.2, the host must grant `operations:read` separately in `MCP_SCOPES`. The `reports:read` scope continues to allow ordinary aggregate reporting. With the new grant, an agent can call `operations_summary` with `{"days":30,"quiet":14}` to read the payment comparison and aggregate stage counts, values and mean durations. This tool omits deal titles and individual histories. Treat stage names as untrusted data.

## Populate a spreadsheet

Choose **Excel & connections** in Reporting studio. Refresh the dashboard first if records have changed. The dropdown selects a chart. Each export contains the full result of its grouping, including groups outside the current page.

- **Dashboard .xlsx** downloads a workbook with a separate worksheet per chart, in dashboard order. **Chart .xlsx** and **Chart CSV** download just the selected chart. These snapshots include the result and the numeric inputs to the calculation. Percentages are expressed on a 0–100 scale. Missing results are blank. Excel downloads have a 16 MB limit. For larger dashboards, export individual charts.
- **Save private spreadsheet** writes a new .xlsx in your own Files. **Open spreadsheet** opens the editor in another tab. Try changing an input to model different outcomes. The editor uses cell references where its formula engine reproduces the result and saves the value otherwise. Large reports have a row selector because the editor supports 199 data rows plus a header. The original report and CRM records stay unchanged.
- **Export definitions** on the dashboard saves the chart configuration without the results. Use this to transfer a dashboard between installations.

## Refresh an external report

Install database migration `0026_report_feeds.sql` with the other pending migrations. VM installations apply migrations on startup. Use the deployment guide for Cloudflare D1. The public demo does not issue credentials.

1. In **Excel & connections**, choose the chart and check the calculation, grouping and time window. The feed returns only `Group` and `Result`. Labels may identify owners or companies. Small groups can reveal individual amounts. Choose an audience accordingly.
2. Choose 7, 30 or 90 days and confirm access. Select **Create read-only connection**. Store the key in your reporting tool’s credential store immediately. The CRM retains only its hash. The URLs contain no key. **Copy setup prompt** gives an agent the URLs and setup instructions without credentials.
3. In Excel or Power BI Desktop, use the [Power Query Web connector](https://learn.microsoft.com/en-us/power-query/connectors/web/web) with the CSV URL. Choose Basic credentials, username `report`, and the generated key as the password. Apply credentials to this exact URL. Verify the first result and refresh. A script can instead request the CSV or JSON URL with an HTTP Bearer header. Configure the client to keep authentication out of URLs, logs and shared workbook contents. Only HTTPS is accepted outside loopback development. A reverse proxy must preserve the Authorization header.
4. **Revoke access** stops subsequent reads. A feed stores the approved chart definition and reads current source data each time. Changes to a chart, deleting it, clearing browser storage or disabling the module do not change or revoke that feed. To change its definition or rotate the key, create a new connection, switch the consumer and revoke the old one. Any workspace admin can revoke. The original owner must still be an active admin for reads to succeed. Up to 50 unexpired connections can exist.

### Refresh a file for Tableau or a warehouse job

On the reporting host, set `REPORT_FEED_URL` to the CSV URL and inject `REPORT_FEED_KEY` through a secret store. Use Node 24 and a dedicated filename that can be replaced on every run.

```sh
node scripts/report-sync.mjs /path/to/weekly-pipeline.csv
```

Each run requests the report once and replaces the local file only after a valid CSV response. If the refresh fails, the previous copy remains. Use your scheduler to set the refresh cadence, check exit codes and monitor expiry. Limit access to the output directory. A downloaded copy remains available after revocation.

Point a Tableau text-file data source to the refreshed CSV. For [Looker database connections](https://docs.cloud.google.com/looker/docs/connecting-to-your-db), load the CSV with your existing warehouse job, then query the table from Looker. The CRM does not provision a warehouse, create a LookML model or synchronize a vendor account. A report feed cannot query arbitrary columns or retrieve individual contact records.

## Review an MCP dashboard draft

An admin with explicitly granted dashboard tools can discover chart fields with `dashboard_schema`, preview aggregate values with `preview_dashboard`, and submit up to 24 chart definitions with `draft_dashboard`. The tools use supported Reporting studio sources, periods and formulas. Their groupings exclude owner and company labels. Preview accepts up to six charts at a time and returns up to 100 groups per chart.

Enable Reporting studio in your browser and choose **Review agent draft**. The latest draft belongs to the submitting admin and expires after 24 hours. Review its titles, calculations and current chart totals, then choose **Add draft charts** to append them to your private browser dashboard. **Undo agent draft** restores the previous dashboard while the studio is open and the saved charts still match the appended version. Drafts contain chart definitions. The browser dashboard stays in member-specific browser storage.
