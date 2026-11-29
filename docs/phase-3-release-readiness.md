# Reading Room Phase 3 release readiness

29 November 2026 · [Draft PR #30](https://github.com/bojango/Librariangpt/pull/30) · `feat/reading-room-phase-3` · release shell generation **130**.

Generation 129 is live. The owner signed off Phase 1 after successfully testing physical iPhone NFC start, finish and progress on 29 November. Phase 3 approval still requires the hosted acceptance and physical-device gates below. [Roadmap](ROADMAP.md) · [Phase 1 release process](phase-1-release-readiness.md)

## Consolidated validation

| Check | Evidence |
| --- | --- |
| Production baseline | Read-only Supabase inspection found PostgreSQL 17.6, 87 applied migration versions, both Phase 1 migrations and zero Phase 3 versions. The fresh dump and independent schema-only export matched after normalising archive wrappers. The cutover guard pins the live planner, queue and recommendation view definitions, legacy collection path RPC, and legacy path policies and constraints. |
| Fresh private backup | TLS-verified custom `pg_dump` started 17:15:55 UTC. `production-2026-11-29T17-15-55-961Z.dump` is 7,388,490 bytes with 105 table-data entries. SHA-256 `428eceefef7cf29e95c5ba93fd78a3793dd93539ebda70d959bdd412f9f9c263`. Schema SHA-256 `31b00eafa14d47df0f7727a7a950c8d361e3e8f03731022bc65c932ae96fb839`. The files are under ignored `output/phase3-release-private/`. |
| Isolated cutover | Native PostgreSQL 17.11 restored the fresh schema separately from the populated backup. The populated restore covered `public`, `private`, `auth`, `storage` and the migration registry. The release transaction took 317 ms against the empty schema and 346 ms against the restored data. The rehearsals checked rollback before commit, successful registration of all five versions and rejection of a second apply. Storage table metadata was restored. Managed roles were represented by local test roles, and Storage object bytes and managed services require platform recovery procedures. |
| Data continuity | Exact pre/post row digests matched across all protected tables and the legacy columns of saved paths and entries. This includes 92 library entries, 15 reading sessions, 78 timed sessions, 113 progress logs, 1,123 editions, 188 cover candidates, 128 original recommendations, 130 feedback rows, 25 Taste Profile rows, 102 taste evidence links, 230 collection memberships and eight queue entries. Seven queue entries were locked in production. All existing predictions received their legacy observation and no work was queued during the migration. |
| Schema delta | Compared existing routine bodies and grants, view definitions and grants, table grants and RLS policies in both application schemas. The expected existing-object changes were `private.refresh_next_read`, `private.next_read_candidates`, `public.edit_up_next`, `public.v_ai_recommendations` and the two collection path policies. The legacy `v_library`, `v_up_next`, progress and collection-save contracts were unchanged. The path primary key changed to an entry UUID while uniqueness of catalogue works and their positions remained. The original backup had zero saved paths. Rehearsal seeded one through the generation 129 RPC and confirmed its columns and membership survived, then replayed a save and checked owner isolation. |
| Generation 129 compatibility | Exercised the old queue view, full reorder payload with expected order and moved ID, deterministic refresh, atomic progress, collection save and direct collection path reads against the migrated restore. Existing recommendations preserve their IDs and original scores while the compatible shelf projection can show a committed assessment. |
| Authorization | Local role simulation verified owner-only reads, stranger isolation, explicit trusted connector owner checks, and denial of representative publication and claim interfaces to `anon`, `authenticated` and `service_role`. The production connector passed a read-only probe as `postgres` with private schema access. Hosted PostgREST schema, JWT and connector writes still require the cutover smoke test. |
| Supabase advisors | The existing production baseline returned six RLS-without-policy information findings, warnings for two existing signed-in SECURITY DEFINER routines and disabled leaked-password protection, four unindexed foreign-key and 17 unused-index information findings, and zero health findings. The two routines are `admin_edit_book` and `save_reading_card_note`. This is a baseline scan before Phase 3. Review actual post-cutover deltas before moving on to Pages. [Security lints](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) · [Performance lints](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys) |

The combined replay used synthetic reader wording. Thunderhead and Monkey God supplied completed reads and relevant evidence, and The Codex was current. Substantive feedback informed a recommendation assessment. That compatibility entered the next planner snapshot and informed an Up Next publication. The same evidence and historic outcome supported a reviewable thematic journey. The journey kept its collection-backed neighbour intact and used explicit Wishlist and queue actions. The suite also covers temporary appetite expiry, correction and withdrawal invalidation, unchanged original forecasts, retained manual locks, stale proposals and leases, and an empty repeat claim after the material work settled. [Integrated journey](../tests/unit/thematic-paths-database.test.js) · [Assessment and planner regressions](../tests/unit/dynamic-recommendations-database.test.js) · [Queue replay](../tests/unit/contextual-up-next-database.test.js)

The signed-out auth form could repaint on the initial empty session notification and erase the email before submit. The WebKit trace recorded the empty form and no password request. The strengthened regression reproduced the failure on all five runs against generation 129, confirming it predates Phase 3. The app now keeps the original form in that case. The thematic-entry foreign key also blocked the existing library book deletion. Explicit deletion now removes the relevant canonical membership and invalidates pending reasoning about it. The regression checks that other memberships and collection data survive.

## Performance and regression results

The browser benchmark compares clean generation 129 to the assembled generation 130 Pages tree. Each engine uses five fresh mocked browser contexts per generation, with 350 ms for the planner and the collection fetch and 80/150 ms for the thematic overview/detail reads. The measurements are local and fixture-specific. Record a device measurement after Pages approval.

| Median browser measure | Chromium 129 → 130 | iPhone 13 WebKit 129 → 130 |
| --- | ---: | ---: |
| Cold launch to usable Home | 890 → 881 ms | 913 → 908 ms |
| Reload to usable Home | 874 → 868 ms | 884 → 879 ms |
| Supabase requests on startup or reload | 23 → 24 | 23 → 24 |
| Navigate to cached Collections overview | 32 → 38 ms | 39 → 46 ms |
| Open journey from Collections in 130 | 1,117 ms | 785 ms |

Generation 130 replaces the queue read with `v_up_next_contextual` and adds one `read_thematic_paths` overview read. The initial collection fetch already runs during startup. The measured Collections navigation used its cached response. Journey navigation issued one detail request. Both engines made **zero inference requests** during ordinary startup.

The native timing sample uses seven executions on the 92-entry, 128-prediction private restore, with JIT disabled to match production. Precomputing the Taste Profile and feedback labels once per planner call reduces repeated work during ranking. The recommendation fixture queued just eight selected records, issued one full claim and measured a representative assessment publication inside the isolated database. The next claim produced no duplicate work. The connector snapshot and queue publication remain outside startup. Compare hosted planner latency and how long publication holds its shared input locks before enabling inference.

| Median PostgreSQL execution time | Generation 129 schema | Phase 3 schema |
| --- | ---: | ---: |
| Owner recommendation shelf | 28.5 ms | 5.6 ms |
| Planner candidate ranking | 1,750 ms | 1,014 ms |
| Forced deterministic queue refresh | 1,771 ms | 1,060 ms |
| Collection membership read | 3.8 ms | 3.7 ms |
| Connector Up Next snapshot | — | 2,033 ms |
| Thematic topic snapshot | — | 41.3 ms |
| Recommendation status / empty claim | — | 10.9 / 17.4 ms |
| Claim eight recommendations / publish one | — | 103.8 / 62.3 ms |

The native concurrency test used overlapping transactions. The recommendation retry waited and returned the original assessment receipt after 538 ms. The competing path decision returned stale after 531 ms. Queue publication returned busy in 98 ms while the assessment held its lock. After the lock released, the old queue snapshot returned stale, and one fresh publication succeeded with an idempotent replay. NFC finish and page persistence completed in 129 ms while both writes were held. The lock sample includes subprocess and loopback overhead.

The unit and database suite passed **488 checks**, and the full browser suite passed **333 checks** with one intentional desktop skip for mobile-only navigation. Chromium and iPhone WebKit covered both themes, authentication and reload, NFC recovery and normal progress, Library, Recommendations, Collections, device-width layouts, the widget and offline worker control. The corrected sign-in passed ten additional WebKit repetitions. The build and runtime architecture checks passed. The staged Pages tree served all 20 precached URLs and all four widget entry points/bundles. In both engines a real worker controlled the staged site and cached generation 130. The staged archive SHA-256 is `39b7ef7de4c1bf67e52bdb00ba3c5ce97dfead710bb8c84e8692a49db7d69f89`.

## Release gates

| Gate | Required evidence |
| --- | --- |
| Backup and drift | Verify the archive hash and recovery window. Recheck main and the approved PR head. Confirm production reference `fbbpovieqfsjunmqtxvf`, registry, schema drift, queue locks and current generation against the reviewed baseline. Refresh the private backup if outside the agreed window. |
| Hosted environment | The connected production project has no preview branches. The only other connected project is MeetingRecorder, which is outside the release. The no-cost alternative is the schema and populated local rehearsals plus mocked browser verification. Hosted JWT, Data API cache propagation, gateway role/grant behaviour, Storage delivery, device networking and a managed-platform restore remain residual risks. Require an approved hosted target or the owner's acceptance of the alternative and its residual risks. |
| Hosted database cutover | Approve applying the exact guarded transaction. Run the production verification queries while generation 129 is still live. Confirm expected app/connector grants, advisor deltas, production schema cache and an authenticated read smoke. With approval for isolated hosted writes, verify the new connector and owner-only RPCs on staging. |
| Pages and physical acceptance | Build and deploy the approved merge SHA through the existing Pages workflow. Confirm shell and worker generation 130, cover/avatar cache behaviour and widget. Complete the physical iPhone checklist with the release SHA and device/iOS recorded. |
| Activation | Review the [consolidated ChatGPT handoff](phase-3-chatgpt-integration.md), confirm recommendation writers have a migration owner, and separately approve the bounded pilot and any schedule changes. |

## Cutover sequence after approval

1. Use the current draft head. Confirm the generation 129 frontend and the 87-version baseline. Verify the fresh archive checksum and capture an updated read-only preflight using the SQL below. Record counts and the exact queue lock IDs and positions privately. Compare against the backup or refresh it after material changes. Control or pause writer activity during the approved cutover window so the comparison is meaningful.

   ```powershell
   node scripts/prepare-phase-three-release.mjs
   psql -X -v ON_ERROR_STOP=1 -f supabase/operations/verify-phase-three.sql
   Get-FileHash output/phase3-release/apply.sql -Algorithm SHA256
   ```

2. The reviewed package applies the files below in this exact order and records the corresponding migration names and SQL bodies in the same transaction. The registry and legacy-definition guards fail closed. Reviewed `apply.sql` SHA-256 `f1f8203e5df16cf0927903239b80eecb8e53084ca185c24d83a9ffc4e3f005dd`. Use the approved TLS-verified production connection with the `postgres` database role and a statement error stop. A repository-wide migration push would also consider older migration IDs outside Phase 3.

   1. `20261129133020_phase3_context_evidence.sql`
   2. `20261129141800_phase3_contextual_up_next.sql`
   3. `20261129144834_phase3_dynamic_recommendations.sql`
   4. `20261129163251_phase3_up_next_assessments.sql`
   5. `20261129163311_phase3_thematic_reading_paths.sql`

   ```powershell
   psql -X -v ON_ERROR_STOP=1 -f output/phase3-release/apply.sql
   ```

3. While 129 still serves, rerun `supabase/operations/verify-phase-three.sql`. Expect all five registry rows, the verified legacy view, policies and grants, unchanged protected counts and queue locks, 128 legacy baselines if the recommendation count still matches the snapshot, and no scheduled work caused by migration. Verify with the owner session that GETs for `v_library`, `v_up_next`, `v_up_next_contextual` and `v_ai_recommendations` succeed and `read_thematic_paths` returns its JSON contract. Verify a non-owner receives no protected rows and cannot use owner decision RPCs. Confirm the private connector operations are absent from public OpenAPI. If the cache is stale, stop before Pages. With approval, request `NOTIFY pgrst, 'reload schema';` and repeat. Rerun Supabase security, performance and health advisors and resolve unexpected access or performance findings. The release has no Edge Function deployment.
4. With database and hosted gates complete or accepted, mark PR #30 ready and squash-merge. Record the resulting `main` SHA. The Pages workflow builds and stages the public tree on the `main` push. Confirm the uploaded artifact is from that SHA and its release worker controls a new and an upgrading install. Run the checklist before allowing connector activation.

To repeat the native rehearsal, run the following command for both the schema-only archive and the populated private archive:

```powershell
node scripts/verify-phase-three-postgres.mjs output/postgresql-tools/pgsql/bin <archive> output/phase3-release/apply.sql
```

## Rollback

- **Before commit** — An error or lock timeout rolls back both DDL and registration. Confirm the five registry rows and new relations are absent and recheck generation 129 against the legacy views. Rehearse the corrected package from a fresh backup before retrying.
- **After database commit, before Pages** — Leave generation 129 in service and keep the PR draft while investigating. Its existing contracts are compatible with the new schema. Keep connector activation off. Compare the exact migration registry and the approved baseline as part of diagnosis.
- **After Pages publishes** — Restore the generation 129 runtime from verified `ec13f2f` via a rollback PR. Increase the restored shell and cache generation to **131**, rebuild and stage the same public asset scope. Verify auth, covers, NFC, legacy collection paths, recommendation shelf, and widget against the migrated database. Publish only with rollback approval and verify the active worker on the iPhone. Keep the additive database data and legacy history intact while recovering the frontend.
- **Database recovery** — Prefer a separately reviewed forward repair if the database itself regresses. Keep Phase 3 writers off and export evidence added after cutover before any restoration. If database restore is necessary, coordinate write quiescence and authorised managed recovery or PITR. Rehearse the selected backup in isolation and reconcile post-backup progress, sessions, locks and other reader changes before cutover. Recheck Auth, Storage object availability, registry and owner RLS. The local data archive supports application recovery and requires the correct Supabase platform provisioning and Storage bytes for full project recovery. [Supabase database backups](https://supabase.com/docs/guides/platform/backups)

## Physical iPhone acceptance for generation 130

Record device, iOS, build SHA, shell generation, test account and Wi-Fi/mobile conditions. Use an approved installation and test data where a step writes.

- [ ] Cold-launch the installed PWA from the Home Screen. Confirm usable Home and the current book, check for correct generation, and repeat after closing and reopening. Sign in from a clean signed-out state, verify the form keeps typed values, reload, and check session persistence.
- [ ] Verify both themes, scrolling, native keyboard and safe areas. Check exact verified edition and locked cover display, book and collection navigation, ordinary progress, recommendations and the standalone widget.
- [ ] Scan the physical NFC bookmark to start the intended current book. Repeat the scan and confirm one timer. Finish, enter a valid page and verify the session, Home progress and History. Try an out-of-range value and confirm the app keeps the finish recoverable.
- [ ] Interrupt or background the PWA during a pending finish. Reopen offline, restore connectivity and retry safely. Test sign-out and same-owner sign-in recovery and verify one saved result. Confirm Test-mode timers and skip-progress remain classified correctly.
- [ ] Open contextual Up Next with a locked card and check positions and decision labels. Exercise reorder, explicit remove and availability changes with test records. Verify deterministic behaviour when a proposal is stale.
- [ ] Open a staged thematic proposal from Collections, review evidence and reading order, accept or decline it, navigate approved books, and confirm that queue and Wishlist changes require explicit actions.
- [ ] Record the outcome and get owner sign-off before enabling any Phase 3 ChatGPT production writer.
