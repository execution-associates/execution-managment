# Move an existing Wrangler CRM to Alchemy

This is a **one-time, same-account** move from standard Wrangler v0.5 (through `0032_spending.sql`) or v0.6 (through `0033_drive_storage.sql`) to a **new** Alchemy `prod` stack. It copies the CRM D1 and the entire private FILES bucket, not a separate diagnostics database, DNS or secrets. Do not use this to merge installations, refresh a running stack or migrate a VM. Read [deployment settings](../DEPLOYMENT.md#cloudflare-workers) and [writer coordination](updates.md) first.

## Prepare before the outage

- Record the actual source Worker version, D1 UUID, bucket, domains, routes, schedules, email rules and callback destinations. Check the account and bindings, not just their names. Verify Alchemy state and Cloudflare contain **no existing target** Worker, D1 or bucket. Stop if the plan proposes adoption, replacement or deletion. Disable automatic deployments and updaters for the entire window.
- Use one reviewed checkout with `npm ci`, Node 24.15+ and Bun. In private `deploy.env`, preserve the **exact original `CREDENTIALS_KEY`** from the installation's vault and set `ADMIN_TOKEN` and the other required production settings. Do not run setup to generate replacement secrets. If the key is unavailable, stop: the encrypted rows alone are insufficient and a Worker secret cannot be read back. Preserve other integration secrets and intended public origin. Keep outbound features disabled until tested.
- In a separate operator shell inject `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (D1 export access), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and the same `CREDENTIALS_KEY` from the vault. Use temporary R2 S3 credentials scoped to the two buckets (read only for preflight/verify, object read/write for copy); use the default account R2 jurisdiction. Never put S3 keys in Worker configuration. The helper does not source `deploy.env`. Its local storage check verifies every sealed credential against that key without printing values. An installation without saved credentials has no ciphertext to check: confirm the key independently. Use a separate deploy shell with Alchemy permissions for the same account.
- Set these **non-secret** environment variables in the operator shell. Use lowercase canonical UUIDs. `CUTOVER_SCRATCH` must already exist on a private encrypted disk outside the checkout. Allow room for two full SQL exports, two SQLite restores and sort space. Set `TMPDIR` there too. SQL files contain private data. Temporary copies are removed on normal exit; inspect and securely clear leftovers after interruption. The helper restores each SQL dump in memory via Node's SQLite API; if the export exceeds Node's string or available memory limits, stop rather than skip verification.

```sh
export WRANGLER_SOURCE_D1_ID='replace-with-source-uuid'
export CUTOVER_SOURCE_BUCKET='execution-managment-files'
export CUTOVER_SCRATCH='/private/encrypted/crm-transfer'
export TMPDIR="$CUTOVER_SCRATCH"
npm run cf:cutover
```

Without a subcommand and explicit confirmation the helper makes **no remote calls**. Plan for D1 export downtime, R2 operations and reading both buckets in full twice. Rehearse with expendable synthetic resources first.

## Freeze and back up

1. Finish or cancel multipart uploads. Block all client access including workers.dev, preview and custom routes. Pause cron, email routing, webhooks, queues, imports, direct bucket writers and lifecycle expiration. Arrange upstream buffering or retries; drain requests and background work. Do not leave an old browser or agent able to write. Keep **both** installations quiescent through verification.
2. Take an independent encrypted backup of the frozen source: from the original Wrangler checkout run `npx wrangler d1 export DB --remote --output /private/encrypted/backup/source.sql` with its original binding. Back up **all** R2 keys, bytes and metadata separately, including mail, receipts, historical versions and adopted objects. Verify restore and record the D1 recovery point. The scratch exports below are not backups.
3. In the operator shell run `npm run cf:cutover -- preflight --confirm-read`. This uses Wrangler's remote D1 export by UUID, restores SQLite locally, checks stored records and Wrangler history, rehearses pending SQL on the scratch copy, lists the full bucket and checks live/recovery references. Resolve every refusal before proceeding. Do not alter ledger rows or run `0033` manually.

## Provision storage, not the Worker

In the **deploy shell** add `CUTOVER_STORAGE_ONLY=true` and `WRANGLER_SOURCE_D1_ID` set to exactly the same source UUID to `deploy.env`. Run `npm run cf:plan`. Confirm only fresh storage will be created with the intended clone source, no live Worker, routes or cron. Only then run `npm run cf:deploy`.

On first creation Alchemy uses Cloudflare D1 export/import to clone into the new database. It converts the applied `d1_migrations` names to `__alchemy_migrations` with local SQL hashes and leaves the Wrangler ledger frozen. It runs only pending migrations: for v0.5, `0033` moves Drive visibility into `workspace_files` and clears the document list. For v0.6 it must not repeat that SQL. Do not import a dump over an initialized schema, run Wrangler migrations on the target or attempt to reseed an existing database.

## Copy and verify before activation

Read the new D1 UUID and bucket name from Cloudflare and compare them with the stack. In the **operator shell**:

```sh
export CUTOVER_TARGET_D1_ID='replace-with-new-uuid'
export CUTOVER_TARGET_BUCKET='execution-managment-prod-files'
npm run cf:cutover -- copy --confirm-copy
npm run cf:cutover -- verify --confirm-read
```

Each command freshly exports both databases and compares the migrated source schema and every table's rows (including duplicate rows and the frozen Wrangler ledger), plus the Alchemy names and hashes. Copy refuses a nonempty target bucket. It performs server-side S3 copies by exact key, including keys outside `workspace/`, with multipart copy for large objects. Both commands check key sets, sizes, SHA-256 of every object's downloaded bytes and referenced object versions. An adopted file whose pinned ETag changes during copy is a **stop**, even if its bytes match. No delete, sync, resume or traffic switch is implicit. Require both commands to exit successfully; keep the freeze in place.

## Activate or roll back

- Remove **both** cutover settings from `deploy.env` and the deploy environment. Keep the same account, stage, checkout and Alchemy state. Run `npm run cf:plan` again. Confirm the verified storage is retained without replacement and review the Worker, schedules, domains and bindings. Resolve old domain ownership under maintenance before assigning the domain to the new Worker. Treat `npm run cf:deploy` as the **write boundary**: even without users the new cron can write.
- Check `/api/health`, sign in to the existing workspace (never create a new one), inspect CRM rows and Drive sharing, download current and historical files and mail originals, and test an existing encrypted integration using a non-mutating operation. Restore routes, email, callbacks and approved outbound settings only on the new deployment. Revoke transfer credentials and retain protected backups and frozen originals per your retention policy.
- **Before the write boundary:** on any error, do not activate. Isolate partial targets, keep the originals untouched and restore original routes and writers only after confirming the new side cannot write. A failed copy is not resumable into a populated bucket. For another attempt use reviewed fresh resources, a new freeze and fresh backups. Never destroy a stack or empty a bucket as an automatic retry.
- **After the write boundary:** stop both sides and capture fresh backups. Reconcile all post-cutover changes and external side effects before choosing a single writer. Prefer fixing forward; switching back blindly loses writes. Never run a v0.5 Worker against the migrated database.
