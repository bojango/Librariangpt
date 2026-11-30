# Reading Room Phase 3E release readiness

30 November 2026 · [Draft PR #31](https://github.com/bojango/Librariangpt/pull/31) · production baseline `621de2d` / shell **130** · staged release shell **131**.

The consolidated validation covers the current migration, populated production restore, generation 131 browsers and the staged Pages artifact. Production access was read-only. The migration, Pages release and Librarian activation each require a future operator decision. [Phase 3E implementation](phase-3e-proactive-librarian.md) · [Phase 3E visual evidence](evidence/reading-room-phase-3e/README.md)

## Live baseline and rehearsal

The production connector reported PostgreSQL **17.6**, login and executor `postgres`, BYPASSRLS, no superuser privilege and no SET privilege on either JWT parameter. There were 92 registry entries, ending at `20261129163311`. The existing thematic journey is a **pending proposed journey with six proposed entries**. Its history contains one proposal revision. One contextual Up Next publication exists. No Phase 3E routine was installed. The package checks the exact hashes of twelve in-scope routine definitions and the existing reading-path policies and constraints before executing DDL. [Baseline guard](../supabase/operations/phase-3e-baseline.sql)

| Evidence | Verified result |
| --- | --- |
| Fresh backup | Custom-format production logical export at **13:02 UTC**, 7,847,180 bytes and 113 table-data sections. Archive SHA-256 `23d6706a59cf15bb7427265259ec73f6913b1c207bc97a68c81cee9d4ec6788b`. The full export and independent schema-only export matched after normalising archive wrappers. Schema SHA-256 `faddd3a9b8c1158e044d353136463d40fe0f453d39848da4fd718a6014b90646`. |
| Restore and transaction | PostgreSQL 17 loopback restore from the populated backup. The deployer assumed a non-superuser `postgres` role with production-equivalent JWT restrictions. Rollback and commit passed, the commit run took **139 ms**, and the guard rejected a second application. The registry incremented by exactly one. |
| Historical data | All 31 protected relations matched by row count and row fingerprint after both rollback and cutover, excluding only the newly added path-focus and entry-pin columns. This preserved the proposed journey and revision, the eight queue entries and 158 refresh records including the contextual publication, 130 recommendation assessments and 128 original recommendations, 131 feedback rows, 81 timed sessions, 115 progress logs, and verified edition and cover data. |
| Schema and security | Eight existing private routine bodies changed as expected. Existing public RPCs, application views, grants and policies kept their definitions. All five new private relations have RLS. Seven sampled connector entry points were inaccessible to browser and service API roles. Owner-only path reads and foreign-owner denial passed. |
| Scoped activation | Three original feedback rows about *The Lost City of the Monkey God* produced one local book-scope claim. A changed source revision was rejected, repeat seeding was a no-op and concurrent identical publication returned one completion and one duplicate. A separate strong aspect reaction with `generalisable=false` queued research work while creating zero Taste Profile or thematic context rows. |
| Bounded planning | *Tyrannosaur Canyon* started outside the 48-candidate snapshot. A controlled research receipt on the restored backup reused the owned book and surfaced it inside the same 48-candidate ceiling. The proposal and Up Next queue did not need manual changes to surface it. |
| Concurrent operations | A held reading-order write deferred a competing discovery publication and reorder. A concurrent browser edit waited, then returned a spoiler-safe dependency warning. NFC finish saved page 93 while the dependency write was open, in **91 ms** on loopback. An informed retry moved and pinned only the selected book. A held reader decision made the competing reorder busy, and the older snapshot was stale after commit. Fresh auto-reordering and reader-approved insertion preserved the pinned and current positions. |
| Continuous journeys | Database replay covered horizon refresh, a retained pending limitation when web research was unavailable, ignored and skipped changes, automatic order proposals and an unrelated reading detour. Both open journeys remained available, with one timeline featured on Home. |
| Consolidated regression | **491 unit and database tests passed.** The full Playwright suite passed **337 tests** and skipped the mobile-navigation case on desktop by design. The suites cover Reading Room and Terminal, desktop Chromium and iPhone WebKit. Build and runtime architecture checks passed. |
| Pages artifact | The existing workflow scope staged 39 public files. All 20 precached URLs and four widget entry points or bundles responded. A real worker controlled the staged project subpath, replaced the generation 130 shell and loaded offline in all four browser and theme combinations. Private paths returned 404. Local tar SHA-256 `49c210b84ef99693ab3657351f35c4098ab63db2c3b6501f69862ec74fed3ab3`. |

The simulated research examples are labelled fixtures in the verifier and run solely on an isolated restore. The archive contains database rows and Storage metadata. Storage object bytes, managed platform settings and recovery controls require their own recovery evidence. [PostgreSQL verifier](../scripts/verify-phase-three-postgres.mjs) · [Supabase backup and recovery](https://supabase.com/docs/guides/platform/backups)

The populated restore's 40-entry stress fixture measured a 75.1 ms median Home projection and a 39.5 ms median summary without the timeline. The full detail median was 95.4 ms and the discovery status poll was 28.2 ms. The Home response was 15,348 uncompressed bytes, including the other path summaries.

## Review the exact package

| Artifact | SHA-256 |
| --- | --- |
| Normalised migration `20261130092923_phase3e_proactive_librarian.sql` | `00238749ee62c9140717f88158450d0888a3499121c4089e8e8808582c236ffc` |
| Guarded `apply.sql` including registry insertion | `869986913b9ca8fe71ea63f7891d0dda743199099935e72a56084abfd931c106` |

Generate only from the reviewed PR head. The commands below prepare and verify local artifacts. Set the variables to trusted executable, certificate and private output paths. The repository's previously built restricted-JWT fixture matches PostgreSQL 17. When rebuilding it, use the native fixture procedure and matching server headers. [Fixture build instructions](phase-3-release-readiness.md#hosted-authorization-correction)

```powershell
npm ci
npm run build
npm run check
npm test
npm run test:e2e -- --workers=3
node scripts/prepare-phase-3e-release.mjs output/phase3e-consolidated
node scripts/verify-phase-3e-pages.mjs output/phase3e-consolidated
node scripts/backup-phase-3e.mjs $SupabaseCli $PgBin $PoolerCa output/phase3e-release-private
$Backup = Get-Content output/phase3e-release-private/backup.json -Raw | ConvertFrom-Json
node scripts/verify-phase-three-postgres.mjs $PgBin $Backup.archive output/phase3e-consolidated/apply.sql $JwtFixture --phase3e
```

Keep the backup directory and the before/after verification output access-controlled. The backup tool checks the project-scoped session pooler and uses TLS certificate verification. The token and connection output stay in process memory.

## Production sequence for a separately authorised cutover

1. **Approve and establish the window.** Record the reviewed PR head, generation 130 deployment SHA and the two reviewed SQL checksums. Take a fresh TLS-verified backup at the start of the window and rehearse that exact archive with the restricted role. Record the backup hash, hosted recovery point and Storage recovery path. Keep Phase 3E inference inactive. Coordinate a quiet write window with the reader and the owners of existing writers so schema fingerprints can be compared without losing concurrent real activity.
2. **Preflight while 130 serves.** Verify the production project reference, hosted identity and current generation. Establish a secured libpq service named `reading_room_production` for the approved restricted database deployer, with `sslmode=verify-full` and the correct pooler host, username and CA. Run the read-only verification SQL below. Expect zero Phase 3E registry entries, zero new private objects and the reviewed Phase 3 baseline. Record existing hosted security and performance advisor results and the current Pages run ID. If drift or a partial application appears, stop and review it.
3. **Apply the reviewed transaction once.** After explicit approval of the checksum, execute the generated package. It locks the migration registry, uses 5-second lock and 60-second statement timeouts, verifies the live definitions and registers one version in the same transaction. Any error stops the session. Compare the registry and object state. A connection loss calls for a read-only preflight to determine whether the commit happened.
4. **Verify before Pages.** Run the verification SQL again. The result should show one Phase 3E registry entry with the reviewed normalised migration hash, five new private RLS tables, seven connector entry points and zero sampled API-role leaks. Match the 31 protected fingerprints in a quiet window. If genuine activity raced the comparison, account for its exact deltas before continuing. Confirm hosted authenticated reads from `v_library`, `v_up_next_contextual`, `v_ai_recommendations` and `read_thematic_paths`, and non-owner denial. Verify the private writers are absent from PostgREST and rerun hosted advisors. Investigate any newly introduced finding or schema-cache issue before promotion. There is no Edge Function deployment in this release.
5. **Publish the approved frontend.** After database verification and release approval, merge the reviewed PR. The existing push-to-`main` workflow uploads `github-pages` and waits for the artifact before deployment. Match the workflow head to the merge SHA. Do not dispatch a second deployment for an unknown or still-running result. Check live assets and manifest URLs match the built merge revision, confirm service-worker generation 131 and replacement of generation 130, then confirm both themes and the widget.
6. **Verify on the installed iPhone.** Check cold launch and PWA upgrade, owner sign-in, current read, Up Next, the journey review and scrolling in both themes. Check a legitimate NFC start, finish and recovery with the owner. Use approved test data for writes. Confirm the existing proposed journey is still waiting for its reader decision. Record device, OS, generation and exact merge SHA before sign-off.

Future cutover commands for steps 2 through 4, to be run only from the approved production connection:

```powershell
psql "service=reading_room_production" -X -qAt -v ON_ERROR_STOP=1 -f supabase/operations/verify-phase-3e.sql > output/phase3e-release-private/before.txt
psql "service=reading_room_production" -X -v ON_ERROR_STOP=1 -f output/phase3e-consolidated/apply.sql
psql "service=reading_room_production" -X -qAt -v ON_ERROR_STOP=1 -f supabase/operations/verify-phase-3e.sql > output/phase3e-release-private/after.txt
Compare-Object (Get-Content output/phase3e-release-private/before.txt | Select-Object -Skip 1) (Get-Content output/phase3e-release-private/after.txt | Select-Object -Skip 1)
```

A quiet cutover should produce no protected fingerprint differences. The first line of each file contains the schema and privilege summary and is reviewed separately. [Read-only verification SQL](../supabase/operations/verify-phase-3e.sql)

After the authorised merge, locate the one Pages run for the merge SHA, wait for successful completion and retain its uploaded artifact for verification.

```powershell
gh run list --workflow deploy-pages.yml --branch main --commit $MergeSha --json databaseId,headSha,status,conclusion,url
gh run watch $PagesRunId --exit-status
gh run download $PagesRunId --name github-pages --dir output/phase3e-release-private/merged-pages
```

Compare the extracted public paths and file contents to the build of that merge SHA. Archive metadata can differ between the Windows rehearsal and the Linux workflow. Verify the live worker and HTML, including a fresh service-worker-controlled launch, before closing the deployment step.

## Standalone scheduled capability test and bounded activation

Use the [standalone read-only prompt](phase-3e-scheduled-capability-test.md) in the exact unattended ChatGPT Work cloud runtime intended for the Librarian, using the selected project and approval configuration. The prompt's SQL returned the expected read-only role and Phase 3 baseline in an interactive development probe at 13:03 UTC. That probe is **not** the scheduled result. The scheduled capability gate remains open until the same unattended receipt shows a genuine web search, opened source pages and successful Supabase SQL. No live schedule was changed during release preparation. [OpenAI scheduled task setup](https://developers.openai.com/training/walkthroughs/scheduled-tasks)

After hosted and device verification, a separately approved activation can queue a small amount of previous feedback. Choose one to six existing feedback UUIDs with exact `updated_at` timestamps, across at most three books. For the initial expedition pass, choose up to three strong aspect reactions from *The Lost City of the Monkey God*. The connector writer `private.seed_librarian_discovery(owner, selection)` takes an array of objects with `feedback_id` and `revision`, checks the current timestamps and owner, and inserts only into previously untouched book scopes. A stale selection queues nothing. Receipt replay queues zero additional scopes. Then use the existing discovery status and claim contract and keep the first scheduled run bounded. A proposal or new assessment remains a separate reviewed consequence of actual research. [Worker operating instructions](phase-3e-proactive-librarian.md#books-project-and-scheduled-worker)

## Recovery sequence

1. **Before database commit.** Stop. Confirm rollback with the read-only verification query and show zero Phase 3E registry entries and private objects. Compare protected fingerprints. Correct the cause and repeat the local rehearsal on a current backup before another approved attempt.
2. **After database commit, before Pages.** Keep generation 130 active and Phase 3E inference inactive. Preserve the additive schema and its registry entry. Diagnose the failed verification and prefer a reviewed forward correction. Archive proof of the issue and the intact protected records before changing course.
3. **After Pages deployment.** For a frontend regression, use a rollback branch from the current `main`. Restore generation 130 runtime files from `621de2d` using `git restore --source 621de2d -- index.html sw.js src dist`. Change the restored HTML and worker cache generation to **132** and align the generation tests. Rebuild and run the Pages verifier with `READING_ROOM_PAGES_GENERATION=132` and the targeted auth, progress, NFC and owner journey regressions. Keep the Phase 3E migration and registry history in the repo. Merge and verify the rollback separately after approval. Confirm the installed PWA runs 132 and discards the failed 131 shell.
4. **Database recovery.** For a database problem after successful commit, keep inference inactive, capture fresh evidence and account for reading activity since the backup. Prefer a separately reviewed forward repair. Before an approved managed restore, rehearse it in isolation and reconcile any new feedback, sessions, progress, proposals, dependency overrides and cover locks. Verify Auth and Storage separately and confirm the latest approved state after recovery.
