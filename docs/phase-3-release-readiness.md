# Reading Room Phase 3 release readiness

30 November 2026 · [Draft PR #30](https://github.com/bojango/Librariangpt/pull/30) · `feat/reading-room-phase-3` · release shell generation **130**.

Generation 129 is live. The owner signed off Phase 1 after successfully testing physical iPhone NFC start, finish and progress on 29 November. The Phase 3 release remains gated on independent review and explicit approval of the correction, followed by hosted acceptance and physical-device verification. [Roadmap](ROADMAP.md) · [Phase 1 release process](phase-1-release-readiness.md)

## Hosted authorization correction

On 29 November PostgreSQL rejected the previous migration `20261129141800` at the function-local SET for `request.jwt.claim.sub`, with SQLSTATE `42501`. The transaction rolled back with zero Phase 3 registry entries. Protected table fingerprints, the original recommendation history, the eight queue entries and seven locks matched preflight. The hosted SQL connector runs as `current_user = session_user = postgres`. That role has `BYPASSRLS`, is not a superuser, and lacks SET on both `request.jwt.claim.sub` and `request.jwt.claims`. The previous local rehearsal used a superuser and did not capture this restriction.

The browser context writer checks `private.is_owner()` against the real PostgREST identity. The existing browser and service intent paths continue to resolve identity via `private.planner_owner()`. The two trusted connector capture functions require both PostgreSQL identities to be `postgres` and the supplied UUID to match the configured owner. They pass that owner to the same private context append and intent implementation used by the existing routes. Those shared helpers are invokers with a fixed search path and no API-role execute grants. The existing owner-checked private browser definers, exposed invoker signatures, RLS policies, and service planner grants keep their authorization boundaries. All five files remain unapplied on production.

| Migration | Hosted privilege review |
| --- | --- |
| `20261129133020` | The context ledger uses the existing schema CREATE and `auth.users` REFERENCES privileges. Its browser writer retains its narrow owner check. The shared append function is executable by its database owner. |
| `20261129141800` | The wrappers use explicit owner resolution. The planner dispatcher retains the legacy authorization function, input handling, queue lock, and grants. Existing Up Next tables and routines are application-owned. |
| `20261129144834` | The backfill, history writes and row triggers use application-owned relations and owner-scoped source data. Trigger functions keep their fixed search paths and execute revocations. |
| `20261129163251` | Replaces application-owned routines and a security-invoker view. The trusted publisher uses a normal table lock on the application-owned assessment table. |
| `20261129163311` | Alters application-owned paths, constraints and policies. Reader definer routines check the actual authenticated owner. Connector publication uses the verified database role and normal application-table locks. |

Read-only hosted inspection confirmed the existing schemas and registry grants, `auth.users` REFERENCES, and ownership of the legacy relations changed by these migrations. The revised guard also pins the deployed legacy planner dispatcher and owner resolver before running DDL. [PostgreSQL parameter permissions](https://www.postgresql.org/docs/17/config-setting.html)

Both restricted PostgreSQL 17.11 restores reproduced the earlier package's `42501` and verified rollback before running the corrected package. All five corrected migrations committed locally. All 22 protected table fingerprints matched across the populated cutover, including 128 original recommendations, 78 timed sessions, 113 progress records, the NFC bookmark, all eight queue rows and their seven locked positions, and the legacy columns of a fixture saved collection path. The native tests exercised the generation 129 queue, progress and collection operations, and NFC finish during contention. Browser and connector capture succeeded with cross-route replay and intent expiry. The legacy service intent replay succeeded, and anonymous requests, foreign owners, API roles calling private writers, and a connector impersonated with `SET ROLE postgres` were denied. Both JWT settings remained unchanged across connector calls. All 488 unit and database checks passed. Hosted PostgREST and advisor acceptance remain for the separately approved cutover.

## Consolidated validation

| Check | Evidence |
| --- | --- |
| Production baseline | Read-only Supabase inspection found PostgreSQL 17.6, 87 applied migration versions, both Phase 1 migrations and zero Phase 3 versions. The fresh dump and independent schema-only export matched after normalising archive wrappers. The cutover guard pins the live planner, queue and recommendation view definitions, legacy collection path RPC, and legacy path policies and constraints. |
| Fresh private backup | TLS-verified custom `pg_dump` started 17:15:55 UTC. `production-2026-11-29T17-15-55-961Z.dump` is 7,388,490 bytes with 105 table-data entries. SHA-256 `428eceefef7cf29e95c5ba93fd78a3793dd93539ebda70d959bdd412f9f9c263`. Schema SHA-256 `31b00eafa14d47df0f7727a7a950c8d361e3e8f03731022bc65c932ae96fb839`. The files are under ignored `output/phase3-release-private/`. |
| Isolated cutover | Native PostgreSQL 17.11 restored the schema separately from the populated backup. The corrected restricted-role rehearsal used the 17:56 UTC cutover backup from 29 November, SHA-256 `45a5d6b864f982fe2e03744b09cba85cf4c81fe6d49c58633159d6c2055b3c2c`. The populated restore covered `public`, `private`, `auth`, `storage` and the migration registry. The corrected transaction took 270 ms against the empty schema and 351 ms against the populated restore. It verified rollback before commit, successful registration of all five versions and rejection of a second apply. Storage table metadata was restored. Managed roles were represented by local test roles, and Storage object bytes and managed services require platform recovery procedures. |
| Data continuity | Exact pre/post row digests matched across all protected tables and the legacy columns of saved paths and entries. This includes 92 library entries, 15 reading sessions, 78 timed sessions, 113 progress logs, 1,123 editions, 188 cover candidates, 128 original recommendations, 130 feedback rows, 25 Taste Profile rows, 102 taste evidence links, 230 collection memberships and eight queue entries. Seven queue entries were locked in production. All existing predictions received their legacy observation and no work was queued during the migration. |
| Schema delta | Compared existing routine bodies and grants, view definitions and grants, table grants and RLS policies in both application schemas. The expected existing-object changes are `private.refresh_next_read`, `private.next_read_candidates`, `private.next_read_dispatch`, `public.edit_up_next`, `public.v_ai_recommendations` and the two collection path policies. The dispatcher retains its signature and grants. The legacy `v_library`, `v_up_next`, progress and collection-save contracts retain their definitions. The path primary key changes to an entry UUID with uniqueness of catalogue works and their positions. The original backup had zero saved paths. Rehearsal seeded one through the generation 129 RPC and checked its columns, membership, replay and owner isolation. |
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
| Owner recommendation shelf | 32.5 ms | 6.0 ms |
| Planner candidate ranking | 1,939 ms | 1,093 ms |
| Forced deterministic queue refresh | 1,959 ms | 1,151 ms |
| Collection membership read | 4.6 ms | 4.4 ms |
| Connector Up Next snapshot | — | 2,220 ms |
| Thematic topic snapshot | — | 45.1 ms |
| Recommendation status / empty claim | — | 11.4 / 17.9 ms |
| Claim eight recommendations / publish one | — | 104.7 / 64.0 ms |

The native concurrency test used overlapping transactions. The recommendation retry waited and returned the original assessment receipt after 525 ms. The competing path decision returned stale after 518 ms. Queue publication returned busy in 91 ms while the assessment held its lock. After the lock released, the old queue snapshot returned stale, and one fresh publication succeeded with an idempotent replay. NFC finish and page persistence completed in 120 ms while both writes were held. The lock sample includes subprocess and loopback overhead.

The unit and database suite passed **488 checks**, and the full browser suite passed **333 checks** with one intentional desktop skip for mobile-only navigation. Chromium and iPhone WebKit covered both themes, authentication and reload, NFC recovery and normal progress, Library, Recommendations, Collections, device-width layouts, the widget and offline worker control. The corrected sign-in passed ten additional WebKit repetitions. The build and runtime architecture checks passed. The staged Pages tree served all 20 precached URLs and all four widget entry points/bundles. In both engines a real worker controlled the staged site and cached generation 130. The staged archive SHA-256 is `39b7ef7de4c1bf67e52bdb00ba3c5ce97dfead710bb8c84e8692a49db7d69f89`.

## Release gates

| Gate | Required evidence |
| --- | --- |
| Backup and drift | Verify the archive hash and recovery window. Recheck main and the approved PR head. Confirm production reference `fbbpovieqfsjunmqtxvf`, registry, schema drift, queue locks and current generation against the reviewed baseline. Refresh the private backup if outside the agreed window. |
| Hosted environment | The connected production project has no preview branches. The only other connected project is MeetingRecorder, which is outside the release. The no-cost alternative is the schema and populated local rehearsals plus mocked browser verification. Hosted JWT, Data API cache propagation, gateway role/grant behaviour, Storage delivery, device networking and a managed-platform restore remain residual risks. Require an approved hosted target or the owner's acceptance of the alternative and its residual risks. |
| Hosted database cutover | Independently review and explicitly approve the corrected package checksum before a new cutover. Run the production verification queries while generation 129 is still live. Confirm expected app/connector grants, advisor deltas, production schema cache and an authenticated read smoke. With approval for isolated hosted writes, verify the new connector and owner-only RPCs on staging. |
| Pages and physical acceptance | Build and deploy the approved merge SHA through the existing Pages workflow. Confirm shell and worker generation 130, cover/avatar cache behaviour and widget. Complete the physical iPhone checklist with the release SHA and device/iOS recorded. |
| Activation | Review the [consolidated ChatGPT handoff](phase-3-chatgpt-integration.md), confirm recommendation writers have a migration owner, and separately approve the bounded pilot and any schedule changes. |

## Cutover sequence after approval

1. Use the current draft head. Confirm the generation 129 frontend and the 87-version baseline. Verify the fresh archive checksum and capture an updated read-only preflight using the SQL below. Record counts and the exact queue lock IDs and positions privately. Compare against the backup or refresh it after material changes. Control or pause writer activity during the approved cutover window so the comparison is meaningful.

   ```powershell
   node scripts/prepare-phase-three-release.mjs
   psql -X -v ON_ERROR_STOP=1 -f supabase/operations/verify-phase-three.sql
   Get-FileHash output/phase3-release/apply.sql -Algorithm SHA256
   ```

2. The corrected candidate applies the files below in this exact order and records the corresponding migration names and SQL bodies in the same transaction. The registry and legacy-definition guards fail closed. Corrected `apply.sql` SHA-256 `93f54878459acc3b47b1cb9318fca797090e700b87db82700f9198d3472dfcf5` awaits independent review and approval. The earlier checksum `f1f8203e5df16cf0927903239b80eecb8e53084ca185c24d83a9ffc4e3f005dd` identifies the failed package. After approval, use the TLS-verified production connection with the `postgres` database role and a statement error stop. A repository-wide migration push would also consider older migration IDs outside Phase 3.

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

To repeat the native rehearsal, build the [test-only PostgreSQL module](../tests/fixtures/phase-three-restricted-jwt.c) with the matching PostgreSQL 17 server headers and import library. On the Windows fixture host, extract `pgsql/include` from the same PostgreSQL binaries archive and run `cl` in the x64 Visual Studio Developer PowerShell:

```powershell
$pgHeaders = 'output/phase3-jwt-fixture/pgsql/include'
cl /nologo /LD /I $pgHeaders /I "$pgHeaders/server" /I "$pgHeaders/server/port/win32_msvc" /I "$pgHeaders/server/port/win32" /Fooutput/phase3-jwt-fixture/jwt.obj tests/fixtures/phase-three-restricted-jwt.c output/postgresql-tools/pgsql/lib/postgres.lib /link /OUT:output/phase3-jwt-fixture/phase-three-restricted-jwt.dll /IMPLIB:output/phase3-jwt-fixture/jwt.lib
node scripts/verify-phase-three-postgres.mjs output/postgresql-tools/pgsql/bin <archive> output/phase3-release/apply.sql output/phase3-jwt-fixture/phase-three-restricted-jwt.dll <previous-approved-apply.sql>
```

Run the verifier once with the schema-only archive and once with the private populated archive. Supply the previously approved SQL package from commit `9db3f99` as the final argument and verify its failed-package hash above. The module is loaded only in the password-protected loopback cluster. The migration connection uses a separate login acting as the non-superuser `postgres` role. Browser fixtures use a separate gateway login to represent verified JWT identity, then switch to `authenticated`. The connector session logs in directly as restricted `postgres`.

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
