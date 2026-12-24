# Clean up contacts

Administrators can merge duplicate contacts and edit many contacts at once. Every change starts with a preview, and most changes can be undone for 30 days. Nothing here sends a message or starts a workflow.

## Merge duplicates

**Duplicates** checks the whole directory for contacts with the same email, the same phone number, or the same name and company. A leading US country code is ignored when comparing phone numbers. People can share a phone number or a name, so check those groups before merging.

1. Uncheck anyone who does not belong in the group, then choose **Review merge**.
2. Choose the contact to keep. If names, companies, emails or phone numbers differ, choose which one to use.
3. Check the preview, then merge. You can merge up to 20 contacts at a time.

Choose **Keep separate** to hide a group. It comes back if a contact joins or leaves it.

The kept contact gets:

- Tags and custom fields from every contact. Where custom field values conflict, the kept contact's value wins.
- All notes. Names, addresses and field values that were not chosen are added to the notes.
- Deals, payments, invoices, website inquiries, import source links, activity, manual list memberships, playbook runs and workflow message history. Customer details printed on invoices do not change.

A merge is refused when:

- **A custom record links to a contact that would be removed.** Keep that contact, or change the link first. Records in the trash count too.
- **A contact to be removed has an open payment link.** Keep that contact, or wait five days for the link to settle.
- **A message or playbook step is in progress.** Try again in a few minutes.
- **A contact changed after the preview.** Preview again.

Queued workflow messages and campaign emails to the removed contacts stop. The preview shows how many. Undo does not restart them. Playbook runs that have not finished continue with the kept contact. A webhook request already waiting for approval keeps the text it was prepared with.

## Edit in bulk

**Bulk edit** can add or remove tags, set or clear the company, set or clear one custom field, and withdraw email or SMS consent. Narrow the contacts with a search, list or tag. With no filter, the edit covers every contact.

The preview fixes the exact contacts and values. Contacts that match later are not included. If any of the contacts' edited fields change before you apply, the whole edit is refused and nothing is written. A preview lasts one hour, and only the administrator who made it can apply it.

## Consent

- A merge keeps email or SMS consent only if every merged contact with an address for that channel gave it. One missing consent turns it off.
- An opt-out recorded for any of the merged addresses also turns it off. Opt-out records are never changed or deleted.
- Bulk edits can withdraw consent but never grant it.
- Undo never turns consent on. After undoing a merge, consent is on only if it was on before the merge, is still on now, and the address has not opted out. Withdrawn consent stays withdrawn. Record it again on the contact if that is correct.

## Undo

Open **History**. Any administrator can undo a change. History shows who applied it and who undid it. Undo keeps later work:

- Merge: a field edited after the merge keeps its new value. Deals and other items go back only if they still belong to the kept contact. Items added after the merge stay with it.
- Bulk edit: contacts whose edited fields changed afterward keep their newer values. The result shows how many.

If you merged the kept contact into another one, undo that later merge first.

Previous values are stored for up to 30 days, then deleted. Undoing a change deletes its stored values immediately.

## For operators

- Apply migration `0046_contact_cleanup.sql` before deploying. The feature also uses the tables from `0044_collections.sql`, `0047_workflow_playbooks.sql` and `0052_record_audit.sql`. The VM applies migrations at startup.
- `GET /api/contact-cleanup` returns the history. `POST` accepts the actions `duplicates`, `keep-separate`, `preview-merge`, `preview-bulk`, `apply` and `undo`. Both require an active administrator.
- Each apply or undo is one database batch guarded by the workspace revision and the session. Repeating `apply` after a lost response is safe.
- Every changed contact and moved deal gets an entry in the record audit trail. The trail keeps the newest 100,000 entries, so a bulk edit of 50,000 contacts can push out older ones.
- `pruneContactCleanup` deletes expired previews and stored values. It runs on the schedule and before each preview.
- A test fails when a new table stores a contact ID. Decide in `worker/contact-cleanup.ts` whether a merge moves that reference or is refused.
