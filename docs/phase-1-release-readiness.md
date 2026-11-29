# Reading Room Phase 1 release readiness

29 November 2026. [PR #29](https://github.com/bojango/Librariangpt/pull/29) targets `main` from `audit/reading-room-phase-1`. The reviewed code is locally validated and GitHub reported a clean merge against `5dd2a67f107d26ea58746ae29073fa710d512a00`. The PR remains draft because a merge automatically publishes Pages and must follow the database cutover. The independent code approval was supplied by the owner. GitHub exposed no PR-triggered workflow runs or commit statuses.

## Evidence and release gates

| Check | Result |
| --- | --- |
| Fresh backup | TLS-verified, read-only `pg_dump` started at 11:01 UTC. Archive `production-2026-11-29T11-01-08-009Z.dump` is 7,363,378 bytes. SHA-256 `7734cc3193e7a65dc02187dcfe34ef3c33c1868791e3da4a0aec8d1a2b44485a`. Keep it in the ignored private local directory. |
| Restore | Restored `public`, `private`, `auth` and `storage` to password-protected local PostgreSQL 17.11. All 99 restored table counts matched the archive, totalling 22,771 rows. PostgreSQL validated the restored application foreign keys. The library had 92 rows, with 15 reading sessions, 77 timed sessions and eight queue entries. The archive contains 105 table-data entries. Supabase-managed auxiliary schemas, role provisioning and Storage object bytes were outside this restore rehearsal. |
| Production drift | A full schema-only render from the fresh archive matched the previous audited export exactly after removing generated archive headers and restriction keys. The live registry still has 85 versions with neither Phase 1 migration applied. All 18 Edge Function versions and gateway JWT settings match the audit. Pages shell, worker, app bundle, CSS, manifest and public config match the baseline, and production serves generation 128. Ordinary data changes are outside the schema drift comparison. |
| Current frontend compatibility | Replayed generation 128's separate page-count and progress RPCs, its full-list queue reorder without `moved_queue_id`, and its existing queue refresh on the migrated schema. Legacy view projections and grants stayed identical. The same rehearsal exercised RLS, normal/NFC concurrency, duplicate NFC finish protection and the queue rollback path. |
| Hosted testing | The production project has no preview branches. The only other connected project is MeetingRecorder, which is outside this release. The no-cost alternative used the audited production schema locally with synthetic test data. Hosted PostgREST schema-cache propagation, gateway/JWT behaviour, Storage delivery and physical iPhone Shortcuts remain unverified. Release needs either an existing approved hosted test target or the owner’s explicit acceptance of those residual risks. |

The local backup does not substitute for a managed-platform disaster recovery exercise. Restore the archive only in an approved environment with its permissions and managed extension dependencies understood. [PostgreSQL restore documentation](https://www.postgresql.org/docs/17/app-pgrestore.html)

## Approved cutover sequence

These are release instructions for the approval step. The preparation run stopped before applying SQL to production or merging.

1. Confirm the archive still meets the release recovery window and verify its SHA-256. Record the Pages release and PR head. Recheck `main`, the two unapplied migration IDs, and the production project reference `fbbpovieqfsjunmqtxvf`. Stop if the approved scope, database fingerprints or deployment baseline have changed.
2. From the approved PR head generate the two reviewed SQL packages. The generator only writes local files. The optional second command rehearses both packages and generation 128's RPCs against the existing local schema-only export.

   ```powershell
   node scripts/prepare-phase-one-release.mjs
   node scripts/verify-phase-one-postgres.mjs output/postgresql-tools/pgsql/bin output/phase1-review/production-schema.dump output/phase1-release
   ```

3. After separate production approval, load the approved credentials for a TLS-verified `psql` connection in the environment. Confirm the target and execute only the generated apply file. It applies `20261129092003` then `20261129092316`, and records both original versions and SQL bodies in the same transaction. The script aborts if the registry or reviewed definitions disagree. Avoid a repository-wide migration push because older migration IDs differ from the live registry.

   ```powershell
   psql -X -v ON_ERROR_STOP=1 -f output/phase1-release/apply.sql
   ```

4. While generation 128 is still live, verify both registry records exist, the old view columns and cover logic match the audited snapshot, the trailing column is available, and the new RPC has its intended grant. Check the authenticated Data API by issuing a GET for `v_library?select=reading_total_pages&limit=1` and checking its OpenAPI document for `save_reading_progress`. If the cache remains stale, stop before publishing. With cache-reload approval, run `NOTIFY pgrst, 'reload schema';` and repeat the checks. No Edge Function deployment is part of Phase 1.
5. After the database and hosted acceptance gates are satisfied or explicitly accepted, mark the PR ready and squash-merge it. Record the resulting `main` SHA. The `main` push triggers Pages. Check that the run publishes that exact SHA, generation 129 controls a fresh browser session, and staged artifacts include the app and widget assets.
6. Run the [physical iPhone acceptance checklist](phase-1-stability-audit.md#physical-iphone-acceptance) on an approved test installation. It covers both themes, locked covers, startup, duplicate NFC scans, pending recovery, offline retry, auth, invalid pages and Test timer classification. Record device, iOS, release SHA and outcome.

## Rollback sequence

- **Before Pages publishes** — If apply fails, the transaction rolls back the DDL and registry writes. Keep generation 128 live. If apply succeeds but the read-only verification fails, keep the PR draft. The additive view column and progress RPC are compatible with generation 128.
- **After Pages publishes** — Prepare a rollback PR from current `main`. Restore `index.html`, `src/` and `dist/` from verified commit `5dd2a67f107d26ea58746ae29073fa710d512a00`. Set the restored document asset versions and generation from 128 to **130**, and the current `sw.js` generation from 129 to **130**. Retain its cover-cache protections and the scoped Pages workflow. Build and smoke-test the rollback artifact with legacy progress, NFC recovery, covers and the widget, then publish only with release approval. Verify generation 130 on the device.
- **If the planner itself requires rollback** — After the legacy frontend has returned, use the approved production connection and run the command below. The SQL guards the installed queue definitions and default, restores both original queue routines and the `context-v2` default, and appends a forward rollback registry entry. It preserves existing queue rows, locks, refresh history, the additive progress RPC and the appended view column. Capture the rollback registry version and reconcile it into source control after approval.

   ```powershell
   psql -X -v ON_ERROR_STOP=1 -f output/phase1-release/rollback-queue.sql
   ```
