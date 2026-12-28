# Register existing storage in Files

Available in **v0.6.0** after migration `0033_drive_storage.sql`. Rehearse with a disposable CRM database and a fixture bucket first. No legacy database credentials, source service API or bucket listing permission are needed by the import script.

## Before registering anything

1. Back up the CRM database, storage and configuration together. On Cloudflare bind **FILES** to the bucket that already holds the objects. The database belongs to the CRM. Never apply CRM migrations to a source application's database. A fresh VM uses its configured local blob store, with keys resolved by the VM storage adapter. Pointing a VM at an arbitrary directory of plain filenames will not map those files.
2. Explicitly set the host variable `FILE_ADOPTION_PREFIX=f/` for a legacy store that uses keys like `f/123`. Registration is disabled when the variable is absent. Use a dedicated legacy prefix with no private system objects. Only direct children of the configured prefix qualify. The CRM reserves `workspace/`, `finance/` and `social/`. Do not share a bucket with another CRM using those same prefixes. Check bucket lifecycle and old-platform deletion policies before relying on the originals.
3. Create the target members and grant Files access. Choose the owner by CRM member ID. For one owner of a 165 GB library, a 200 GiB quota allows headroom. File sizes, mail, retained versions, receipts, social media and pending uploads count against the owner. Run separate manifests for different owners or sharing scopes.
4. Prepare a private JSON manifest outside the checkout. Export names and paths from your source metadata. The script does not infer folders from keys. Reconcile source permissions before choosing a space. **private** puts items in the owner's My Drive. **team** makes the file readable to everyone with Files access and places it in Shared. External links do not imply team access.

```json
{
  "ownerId": "administrator",
  "space": "private",
  "folders": [["Events", "Empty folder"]],
  "files": [
    {
      "key": "f/fixture-001",
      "name": "Opening.mp4",
      "size": 14200000000,
      "type": "video/mp4",
      "createdAt": "2026-12-01T12:00:00Z",
      "folder": ["Events", "December"]
    }
  ]
}
```

Use exact byte lengths and timestamps with an explicit time zone. Provide a MIME type such as `application/octet-stream` if unknown. Object IDs may use letters, digits, underscores, hyphens and internal dots. Use plain filenames up to 200 characters. Use arrays of folder names with no slash, backslash, control characters or relative path components. Root is `[]`. Folders are created as needed. Include `folders` for empty paths. Use NFC names up to 100 characters and 20 levels deep. Sibling names must be unique ignoring case. Resolve conflicting names before import. Layouts support up to 5,000 folders and 1,500,000 encoded bytes per personal or team layout.

## Rehearsal and registration

For a local end-to-end exercise, run `npm run build` then `node scripts/pilot-adoption.mjs` with the headless Chromium executable configured in `CHROME_PATH`. This pilot creates and removes a private fixture store.

Run the adoption command with Node 24+ from the release checkout. Supply `CRM_ADMIN_EMAIL` and `CRM_ADMIN_PASSPHRASE` privately through the process environment, or `CRM_ADMIN_TOKEN` for an installation using a host admin token. Use only a trusted CRM origin. Credentials go to its standard sign-in route. The script refuses redirects and uses the resulting cookie only for that run, then signs out. Never include credentials in the manifest or the command line.

```sh
node scripts/adopt-files.mjs https://crm.staging.example manifest.json
node scripts/adopt-files.mjs https://crm.staging.example manifest.json --apply
```

The first command checks objects and estimates added bytes. Dry runs evaluate each batch against current state independently. Compare the **combined** byte estimate to available quota. Check final folder totals separately. Only the second command registers files. A batch commits file rows, receipts, folder placement and a workspace revision together. Earlier batches remain if a later one fails. Fix that problem and replay the manifest. Pause structural folder changes until verification is complete.

The same interface is available through `POST /api/files/adopt` with a signed-in administrator session, same-origin JSON and the manifest fields plus a required boolean `dryRun`. Each request accepts at most 32 files, 100 explicit folder paths and 192,000 body bytes. Example response fields include `created`, `skipped`, `foldersCreated`, `bytes` and, on apply, `files` with `key`, `id` and `skipped`. No destination key is accepted from an ordinary upload. The script batches automatically and prints counts only on success.

Registration reads object metadata using HEAD. It never downloads, copies, rewrites or deletes the original. Missing keys, changed sizes or conflicting registrations fail the batch. A unique source receipt pins the original key, ETag and a digest of the registration. An exact replay skips the file even after deletion. Moving files or renaming them in the original system does not synchronize those changes. Replays cannot change owner, visibility or metadata. Reusing an old key for a different object requires separate reconciliation.

## Verify and protect existing shares

- Check the per-owner and team counts, a nested folder and an empty folder. Test private access with a second account. Read an older file by searching Files. Verify a large video with a range request, including bytes near the end. Repeat the manifest and confirm zero new files.
- Reads use the original key and verify its ETag. Replacing an original can block CRM reads. Deleting it upstream removes the bytes for both applications. Preserve originals and backups independently. On a VM the identity includes local filesystem metadata, so moving an adopted store can require re-verification.
- Trash, version pruning and permanent removal never delete an adopted object. This release deliberately leaves physical deletion to a separate, explicit storage-administrator action after all consumers have retired. Editing an Office file creates a new CRM-owned blob. Restoring from Trash makes the restored record private. A registration receipt survives permanent removal to prevent accidental re-import.
- Remove `FILE_ADOPTION_PREFIX` when done. This stops registrations without disabling registered reads. Keep the legacy service, thumbnail keys, metadata, link host and link handlers intact while old public links remain in circulation. Files can have new [public links](files.md#share-with-a-public-link), but the legacy addresses are not carried over.
- To undo a staging rehearsal, discard only the disposable CRM database or restore its pre-import backup. Do not delete the bucket. On an active installation, coordinate backups and subsequent writes before attempting a database rollback.

## Follow-up design for external links

Single files have [public links](files.md#share-with-a-public-link). Folder links, download counts and a separate host for public reads are not built. For those, keep public links separate from team visibility. Issue a high-entropy capability per file or folder, store its digest and a revocation record, and allow an owner to set an expiry. Bind each grant to the issuing member, object or folder ID and layout scope. Recheck expiry, owner access, current ancestry and exclusions on every browse, download and video range request. Removing a file from the folder or moving it to Trash should end inherited access immediately. Serve public reads through an isolated host with no CRM credentials, active content forced to download and no raw bucket keys exposed. Count a logical download once across range requests, with separate preview counts. Verify replacements link by link before retiring legacy handlers.
