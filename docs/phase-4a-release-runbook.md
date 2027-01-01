# Reading Room generation 133 release runbook

**Release review only.** [Draft PR #33](https://github.com/bojango/Librariangpt/pull/33) stages generation 133. The production baseline is generation 132, Git commit `13cf9eb`, and Supabase project `fbbpovieqfsjunmqtxvf`. A separately approved operator runs the hosted steps. Phase 4B delivery changes, research activation and the Proactive Librarian remain outside this cutover.

For current bridge deployment and recovery, follow the header-only cutover in the [Reading Check-in bridge runbook](reading-checkin-bridge.md#production-cutover). The deployment and rollback steps below record the original Phase 4A release.

## Components and baseline

| Component | Reviewed production baseline | Generation 133 candidate |
| --- | --- | --- |
| Supabase database | PostgreSQL 17.6, 93 registry entries ending in `20261130092923`. Phase 4A absent. | Guarded single-transaction `20261130141246` adds nine private RLS tables and bounded context. It preserves the legacy bridge and progress RPCs. |
| `chapter-map` Edge Function | Active v8, gateway JWT enabled, hosted bundle SHA-256 `6db8263ae6b45171325cba5ca6f7cc66c6c05f4329f53ab93d69c06df11c2f78`. | Counts and status only. Provider requests require explicit `research: true`, including from older clients during upgrade. |
| `reading-checkin-bridge` Edge Function | Active v8, gateway JWT disabled. Existing independent read and write capability tokens. Hosted bundle SHA-256 `d7fb531856b610d303fe6be61701d35e923db93f97094f4a9df84fae24c4a7f5`. | Adds the optional owner-fixed read, deadline and three automatic question modes. Primary snapshot, health and note validation retain their established interfaces. |
| GitHub Pages | Generation 132 worker, app and widget. | Generation 133 asset references and worker cache. The existing main-branch workflow publishes the approved merge only. |
| NFC Edge Functions | `nfc-reading-session` v2 and `nfc-open-book` v1 both use their existing explicit capability authentication. | Same hosted functions and secrets. Regression coverage exercises start, finish, skip and recovery. |

Read-only production inspection established the registry, role restrictions and the two Edge versions above. The security advisor reported existing findings, including policy-free RLS on private tables. Compare the actual security and performance baselines again at cutover. Policy-free Phase 4A tables intentionally deny direct API role access. Any unexpected API grant or hosted scope failure blocks promotion. [Supabase advisor rule](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)

## Reproduce review artifacts locally

Run from the reviewed checkout. Use the matching PostgreSQL 17 binaries and restricted-JWT test library. The Pages verifier stages only the workflow's public allowlist and exercises cache upgrade from 132. The release preparer bundles the two Edge entry points locally with external runtime imports left to the Supabase host, then records source, build and SQL hashes in `release-manifest.json`.

```powershell
npm ci
npm run build
npm run check
npm test
npm run test:e2e -- --workers=3
node scripts/prepare-phase-4a-release.mjs output/phase4a-consolidated
$env:READING_ROOM_PAGES_GENERATION = '133'
node scripts/verify-phase-3e-pages.mjs output/phase4a-consolidated
node scripts/verify-phase-three-postgres.mjs $PgBin $Backup.archive output/phase4a-consolidated/apply.sql $JwtFixture --phase4a
```

The verifier rolls back the guarded package first, compares the schema, then commits the package and confirms duplicate rejection. A populated restore checks protected data fingerprints, owner/foreign access, the service bridge, stale work, concurrent progress and the genuine historical feedback replay. The section-completion fixture is synthetic. It verifies no-page scope, wrong work and edition, wrong heading type, repeated numbering, start versus finish, unreviewed event associations, withdrawal, backwards corrections, edition round trips, replacement publications and a replayed receipt on a reread. Keep archives in an access-controlled directory. [Verifier](../scripts/verify-phase-three-postgres.mjs) · [Section fixture](../tests/fixtures/phase4a-section-confirmation.sql)

| Consolidated review evidence | Verified result |
| --- | --- |
| Unit and browser checks | 494 unit and database tests. 339 browser passes and one mobile-only case skipped on desktop. The full run includes Chromium and iPhone WebKit, both themes, NFC and startup recovery. The generation 133 startup cases passed all 24 independent repeated runs. |
| PostgreSQL apply and rollback | The guarded package passed on a populated restore and on a schema-only restore. On the populated restore it registered exactly one version, preserved 23 relation fingerprints and retained the existing NFC, progress and bridge routine fingerprint. All nine new tables use RLS and no raw narrative grants were found. |
| Native NFC | Service-capability start, rapid-tap deduplication, owner end and recovery, finish, and repeated finish passed on both migrated restores. The repeated finish produced exactly one canonical progress log and the Check-in context stayed in progress-only mode. |
| Staged Pages artifact | 39 files, 20 precached URLs and four widget assets. All four browser and theme combinations upgraded the local cache from 132 to 133 and loaded the shell offline. Release docs and SQL returned 404 on the staged site. |
| Normalized migration SHA-256 | `c7384c056bcb048130d9f5d2301ad93edebc5c9ef926894bc2e603bef5fda694` |
| Guarded apply SHA-256 | `c7ea9c82246e2c6966b698f9ad2a13eb7bb8e78be30048a6d757f090a414f115` |

The manifest fingerprints the reviewed source files and the local Edge bundles. Supabase assigns a hosted bundle hash after deployment. The live baseline inspection did not run the candidate on hosted infrastructure or a physical iPhone. Those checks are release gates below.

## Backup and approval gate

1. Record the approved PR head, release manifest, current Pages deployment SHA and current Edge versions, auth flags and bundle hashes. Arrange a quiet write window and record the owner, a second verifier and escalation path. Obtain a fresh hosted backup or recovery point and a TLS-verified independent logical export. Confirm available restore permissions and recovery time before starting.
2. Use the existing project-pinned backup utility with an access-controlled location. It verifies the session pooler and TLS, sets the database connection read-only and compares the full archive's schema to a separate schema-only capture. Configure credentials outside Git and command output. `pg_dump` saves database rows and Storage metadata. Record the separate recovery path for Storage objects, Auth settings and protected Edge configuration. [Supabase backup and restore](https://supabase.com/docs/guides/platform/backups)
3. Download the two current deployed Edge sources into a separate private workspace before deploying either replacement. Keep the actual v8 source, auth flags and hosted SHA values for recovery. Verify both downloads are present and fingerprint their contents. Keep capability tokens in the existing secret store. Never put them in the downloaded source archive, reports or URLs. Confirm the backup bundle can be prepared without publishing it.
4. Rehearse the exact guarded package on the fresh populated archive and record its hashes and test evidence. If the baseline, role, guard or check results differ, stop before production writes. The archived baseline used in development predates Phase 3E. The rehearsal restores Phase 3E locally when missing. The authorised cutover uses a fresh archive with the already installed Phase 3E schema and registry.

```powershell
$ProjectRef = 'fbbpovieqfsjunmqtxvf'
node scripts/backup-phase-3e.mjs $SupabaseCli $PgBin $PoolerCa $PrivateReleaseDirectory
$Backup = Get-Content (Join-Path $PrivateReleaseDirectory 'backup.json') -Raw | ConvertFrom-Json
node scripts/verify-phase-three-postgres.mjs $PgBin $Backup.archive output/phase4a-consolidated/apply.sql $JwtFixture --phase4a

Push-Location $PrivateEdgeBackupCheckout
try {
  & $SupabaseCli functions list --remote=$ProjectRef
  & $SupabaseCli functions download chapter-map --remote=$ProjectRef --use-api
  & $SupabaseCli functions download reading-checkin-bridge --remote=$ProjectRef --use-api
} finally { Pop-Location }
```

Use CLI help for the approved version before the window. Download into a separate folder, never over the reviewed checkout. Compare the current hosted generations and checksums to the baseline in this runbook.

## Coordinated deployment after separate approval

1. **Preflight.** Resolve the project and database connection independently. Use a protected libpq service named `reading_room_production` with `sslmode=verify-full` and the approved deployer assuming the restricted `postgres` role. Capture the read-only SQL report below. Expect 93 registry entries and zero Phase 4A objects. Set ordinary reading and automated delivery checks for the period without changing live schedules.
2. **Deploy the receipt-only `chapter-map` adapter first.** Keep gateway JWT enabled and separately verify owner authorisation. Check that a legacy request can get cached status or `research_required` without exposing a chapter. This is the compatibility gate before any new chapter evidence can be present. Avoid using a real book with `research: true` for a smoke test.
3. **Apply the guarded SQL exactly once.** Validate the manifest hash against the approved artifact. The package locks the registry with the existing 5-second lock and 60-second statement limits, checks the reviewed baseline and registers the migration in the same transaction. Stop on error. If the connection drops, use the read-only report to establish whether the commit occurred. Confirm one additional registry entry, nine private tables with RLS and zero sampled grants to API roles. Verify that the protected fingerprints and existing NFC, progress and bridge function fingerprint agree. Account for any genuine writes during the window before proceeding.
4. **Deploy `reading-checkin-bridge`.** Preserve `--no-verify-jwt` and the current scoped tokens. The primary RPC stays independent of its optional lookup. Verify unauthorised requests fail and a valid read follows the additive contract. Confirm that normal fallback returns HTTP 200 where the primary snapshot succeeds. Perform clock, data-race and forced optional-failure scenarios on staging or loopback. A normal production smoke should leave `progress_only` unless reviewed reader context is already available. Keep the live tasks on their existing configuration. [Bridge operations](reading-checkin-bridge.md) · [Supabase Edge deployment](https://supabase.com/docs/guides/functions/deploy)
5. **Publish the frontend.** After the backend checks and release approval, merge the reviewed head using the repository process. The main-branch Pages workflow publishes generation 133. Check that the run and downloaded artifact belong to that merge SHA. Confirm live HTML, worker scope, service-worker control and old shell-cache eviction. A still-running or ambiguous workflow is reason to wait for the original run. [Pages workflow](../.github/workflows/deploy-pages.yml)
6. **Hosted and device acceptance.** Sign in as the owner and verify Home, Book Details, progress, both themes, journey, queue, recommendation history and the widget. A foreign test account should receive no library chapter rows and direct public chapter-table access should be denied. Verify the legacy bridge health and snapshot independently, the existing audit metadata and the newly scoped optional RPC. Recheck hosted advisors after the schema cache refresh. On a physical iPhone, verify the upgrade to 133, offline shell, authenticated cold startup and Retry, then one approved NFC start, finish and recovery. Confirm canonical progress exactly once. Document the device, OS, merge SHA, Edge versions, DB registry, and verification results before sign-off.

Future operator commands from the approved release checkout:

```powershell
$ProjectRef = 'fbbpovieqfsjunmqtxvf'
psql "service=reading_room_production" -X -qAt -v ON_ERROR_STOP=1 -f supabase/operations/verify-phase-4a.sql > (Join-Path $PrivateReleaseDirectory 'before.txt')
& $SupabaseCli functions deploy chapter-map --remote=$ProjectRef --use-api
psql "service=reading_room_production" -X -v ON_ERROR_STOP=1 -f output/phase4a-consolidated/apply.sql
psql "service=reading_room_production" -X -qAt -v ON_ERROR_STOP=1 -f supabase/operations/verify-phase-4a.sql > (Join-Path $PrivateReleaseDirectory 'after.txt')
Compare-Object (Get-Content (Join-Path $PrivateReleaseDirectory 'before.txt') | Select-Object -Skip 1) (Get-Content (Join-Path $PrivateReleaseDirectory 'after.txt') | Select-Object -Skip 1)
& $SupabaseCli functions deploy reading-checkin-bridge --remote=$ProjectRef --no-verify-jwt --use-api
gh run list --workflow deploy-pages.yml --branch main --commit $MergeSha --json databaseId,headSha,status,conclusion,url
gh run watch $PagesRunId --exit-status
gh run download $PagesRunId --name github-pages --dir (Join-Path $PrivateReleaseDirectory 'merged-pages')
```

Stop between commands to enforce each gate. Use POST bodies and current secrets for bridge smoke tests. Compare only status codes, modes and counts in durable evidence, including denial for invalid credentials. Confirm health and note paths skip the optional lookup. On hosted staging exercise denied anonymous/foreign reads, a no-page completion, invalid or expired context and normal progress fallback. Do not generate a real reader question or write a production test note as part of read-only verification. Physical NFC writes require the approved test session. [Read-only verification SQL](../supabase/operations/verify-phase-4a.sql)

## Rollback

| When | Recovery action |
| --- | --- |
| SQL fails before commit | Stop. Use the read-only report to confirm zero Phase 4A registry entries and match protected data. Generation 132 can run with the receipt-only `chapter-map` adapter. Resolve the failure and rehearse again before retrying. |
| Optional bridge output is unsafe or the new Edge bridge regresses | Restore the backed-up v8 `reading-checkin-bridge` with gateway JWT disabled and the existing tokens from the private backup checkout. If immediate database containment is needed, an approved restricted operator can revoke `EXECUTE` on `public.reading_checkin_bridge_narrative_context()` from `service_role`. A current Edge bridge then uses progress fallback. Verify legacy health, snapshot and note safeguards before follow-up. Restore the grant only after the fault is corrected and reviewed. |
| `chapter-map` Edge regresses | Keep a receipt-only version in service once the Phase 4A database is installed. Use the reviewed candidate or a separately reviewed forward repair. The original v8 adapter can read raw chapter fields through its service credentials. Roll back to it only with the pre-Phase 4A database restored and reviewed. |
| Frontend regresses after promotion | Create a reviewed rollback branch from `main`. Restore the 132 runtime from `13cf9eb` and bump the restored `index.html` asset versions and `sw.js` to **134**, or the next unused generation. Align the PWA tests, rebuild and verify the artifact offline and on a device. Leave the receipt-only `chapter-map` in service so restored startup calls stay bounded. Publish the rollback only after approval, and verify the new shell replaces 133. |
| Database regresses after commit | Prefer a reviewed forward mitigation that preserves the registry and canonical reading data. If the database itself requires restore, freeze the cutover, capture a new forensic export, rehearse restoring the pre-cutover backup in isolation, reconcile all post-backup progress, sessions, notes, feedback, queue and edition changes, then obtain separate restore approval. Reconcile Auth and Storage and rerun device acceptance before reopening. |

Future containment command for the approved database operator, if needed:

```sql
revoke execute on function public.reading_checkin_bridge_narrative_context() from service_role;
```

The release record should retain the operator and reviewer, times, approved hashes, database backup and recovery reference, previous and final deployment versions, and the hosted and physical acceptance results. [Phase 4A architecture and Phase 4B handoff](phase-4a-narrative-intelligence.md)
