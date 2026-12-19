# Finance

**Create → Module marketplace → Finance → Enable Finance** starts an empty set of USD books for this workspace. Only admins can enable it. The navigation label changes from **Payments** to **Finance** for people with access. The existing Stripe page remains inside Finance. No historical checkout is automatically posted, and existing Payments permissions are unchanged.

The module runs on the same Cloudflare or VM installation. Back up the database and file storage together. Apply migrations 0029 through 0032 when upgrading from 0.4.7. The VM applies them at startup. The hosted demo has temporary data and no scheduler. Use fictional records there. Browser-only sample mode cannot enable Finance.

## First session

1. Open **Finance → Access**. Admins can manage everything. For a teammate, first grant Contacts and Payments in Team, then choose their Finance role. Everyone with a Finance role can see all books, bank descriptions, receipts and invoices. There is no department-level masking.
2. Check **Journal → Chart of accounts**. Cash is 1000, receivables 1100, equity 3000 and sales 4000. Add any missing accounts before importing balances.
3. Choose a starting point. You can start from zero, bring in a trial balance or keep your current accounting software as your source of truth. If you keep it, agree on which system creates invoices before recording the same activity twice.
4. Open **Invoices** to draft a bill for a contact and optionally link a deal. Open **Expenses** for paid costs. Review **Reports** and compare a known period to your original records before switching.

## Bring over balances

For QuickBooks, Xero, Zoho Books or another system, export the trial balance as of your cutover date. This version uses CSV, with no login to your accounting provider. Keep the original export and history. Map the account codes to Finance, then use **Journal → Import opening balances**. Download the example there. The importer expects a header and 2–200 distinct existing account codes, up to 64 KiB.

```csv
Code,Debit,Credit
1000,1000.00,
3000,,1000.00
```

Use a nonzero amount on only one side of each row. Check the preview, totals and opening date. Only one active opening entry is allowed. Reverse an incorrect entry before replacing it.

Plan how to handle open invoices before importing. A balance in 1100 carries a total without individual invoices. Issuing an invoice adds receivables and sales. Do not import the same amounts through both paths. The overview flags differences between the receivables account and outstanding invoices. Check any adjustments with the person responsible for your books.

## Everyday work

- **Invoices.** Drafts do not affect the ledger. Issue locks the invoice and records sales and receivables. Use Print / PDF to save a copy. The email action prepares a message for you to review. Sending and attaching the PDF are manual.
- **Monthly drafts.** Admins can open an issued original invoice, expand Monthly drafts and choose the first date, number of months (1–60) and days until due (0–120). The host scheduler creates drafts only. It copies the original customer, deal, items and instructions, so check dates and payment links. Short months use the last available day and retain the original day for later months. Stop a series under Invoices. Voiding its original also stops future drafts. The scheduler processes up to ten due series per run and catches up missed months over successive runs.
- **Payment receipts.** Record a full or partial payment already received. A paid Stripe checkout can be linked once to the matching contact and deal. Confirm the actual receipt date. Correcting a payment reverses its entry without refunding money. Unmatch the bank row first.
- **Expenses.** Record paid costs by category, vendor and optional project. Attach a PDF, JPEG or PNG receipt up to 5 MiB (1 MiB in the hosted demo). Receipts use private storage and count toward the uploader’s quota. Reverse errors with a reason.
- **Banking.** Import a statement CSV of up to 2,000 rows and 1 MB. Use a consistent account nickname and stable bank reference. Review duplicate counts. Without a reference, identical rows on the same date can collapse into one. Use unique references for legitimately repeated transactions. Matching links one bank row to one existing cash entry with the same signed amount. Importing or matching never creates a second entry. Split deposits, net payouts and live bank feeds are outside this version.
- **Journal.** Each entry has a date, actor and balanced debit and credit lines in integer cents. Corrections are separate entries. Reverse invoice payments and expenses in their originating sections. Export filtered entries with both sides in CSV. Narrow the date range for more than 25,000 lines.
- **Reports.** View profit and loss, balance sheet, cash movement for account 1000, and account activity. Download CSV for Excel. If Reporting studio is enabled, its Financial reports button opens the same reports. The existing checkout charts still use checkout dates. Finance uses posting dates. The period selector applies to activity, balances include earlier entries, and invoice aging and bank matching show current status.

Example bank file with a signed USD amount. Separate Debit and Credit columns also work.

```csv
Date,Description,Amount,Reference
2026-01-02,Office supplies,-18.50,tx-101
2026-01-03,Customer payment,250.00,tx-102
```

## People and AI

| Role | Finance changes allowed |
| --- | --- |
| View books | None |
| Manage invoices | Invoices, payment records and corrections |
| Manage expenses and banking | Expenses, statement imports and reconciliation |
| Full bookkeeping | Both of the above plus accounts, opening balances, journals and reversals |
| Administrator | All of the above plus recurring schedules, access and module settings |

Changes to Finance roles are logged. This does not change a person’s existing access to Stripe checkout requests. To revoke a Finance role permanently choose **No access**. Removing a prerequisite permission blocks access while it is missing.

For AI questions, grant **Finance totals** through **Team → MCP access**. Connect the member’s [personal MCP key](personal-mcp.md). Both Finance and the specific grant are checked when the tool is called. The shared service token does not have this tool. The optional `finance_summary` accepts `from` and `to` in YYYY-MM-DD and returns aggregate amounts in USD cents. It omits account names, entries, customer details, vendors and receipts. It cannot post transactions or move money. A copyable prompt is available on Finance overview.

## Turning it off

Return to **Create → Module marketplace → Finance → Disable Finance → Disable and keep records**. This stops monthly draft schedules, clears teammate Finance roles, hides the books and restores Payments. Re-enabling restores the records. Reassign roles and restart schedules deliberately. Personal MCP grants are managed separately, so review those before re-enabling. This module does not automate payroll, tax filings, currency conversion, charges, refunds or outgoing transfers.
