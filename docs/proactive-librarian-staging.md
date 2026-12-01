# Generation 135 staging and release approval

[Draft PR #35](https://github.com/bojango/Librariangpt/pull/35) is ready for release review. The tested application and migration are from `acbd6965b33b324edfaab32d94eef0189978dd6c`, based on generation 134 at `1867732b250f0b8f10c5204268a4a54cac9b69c2`. Read-only production checks on 1 December 2026 found migration `20261201054430` as the latest registered version. The live app and service worker both reported 134.

## Staging results

The temporary public HTTPS stage used the production schema, PostgreSQL 17.11, PostgREST with real database roles and JWT verification, and the deployed-equivalent Deno handlers. It used synthetic reader data, temporary JWTs and a staging sign-in adapter. The Supabase Free organisation had no staging branch and both project slots were occupied. The populated recovery archive stayed on an isolated loopback database. The HTTPS stage was taken down after validation. Managed Auth and gateway behaviour remain cutover smoke checks, alongside the actual scheduled ChatGPT runtime.

| Check | Observed result |
| --- | --- |
| Generation 134 baseline | Matched production across 84 `public` and `private` tables and their effective role grants, 950 column definitions, 13 views, 255 routines and 64 RLS policies. |
| Exact database cutover | The guarded release file rolled back fully, then committed exactly one migration and rejected a second apply on both schema-only and populated restores. Checksums matched across 31 protected relations, including library, covers, ratings, reading history, accepted journeys, discovery and narrative records. The populated restore also preserved existing narrative work and feedback-link state. The new Book RPC became reachable through the running HTTPS PostgREST instance after commit and schema reload. |
| Discovery and receipts | Saved fixture reader feedback queued discovery work. A field validation failure produced no receipt. A saved research checkpoint survived lease expiry. A fresh claim reused it, and the replaced token could not publish. The exact publication replay returned `duplicate`. A separate SQL call confirmed both canonical books and recommendations, with Goodreads provenance for *Shadow Divers*. *Jungle of Stone* published with its Goodreads rating missing. |
| API permissions and Recommendations | PostgREST rejected an invalid JWT and denied anonymous, foreign-user and service-role access to owner-only book details and decisions. Private worker RPCs were unavailable through the public REST API. The foreign user's recommendation shelf was empty. Both recommendations appeared for the owner before assessment. A later receipt confirmed the published compatibility assessment, and the shelf showed 8.9. |
| Reader review | Desktop Chromium and iPhone WebKit ran generation 135 in a secure context with an active service worker and no page errors. Home linked to two pending additions. The unowned Book page opened from Recommendations and the journey. Accepting *Shadow Divers* preserved completed, current and pinned positions, then placed it before its eligible anchor. Rejecting *Jungle of Stone* wrote history and suppressed its next automatic proposal. A stale decision changed nothing, the other proposal stayed actionable after acceptance, and Book visits and decisions created zero Library or Wishlist entries. |
| Phase 4B narrative research | All 30 narrative-related routines retained their definitions and effective API-role grants. Their combined digest remained `b7f4af790f642c86642d004867261bd2`. The hosted `chapter-map` v10 and `reading-checkin-bridge` v10 entry points and core files matched the repo, with their existing JWT and scoped-token settings. Staged request, claim, publish, duplicate, conflicting replay and status calls passed. The native fixtures also covered stale research, edition scope, section confirmation and withdrawal. |
| Phase 4B delivery and feedback | The chapter map returned only status and counts. Browser roles could not read raw chapters or invoke the service-only narrative bridge. Its HTTPS snapshot switched from `progress_only` to `confirmed_narrative` after confirmed encounter evidence and returned to `progress_only` during a simulated optional-context outage. It withheld future plot detail. One saved feedback row linked idempotently to existing discovery work without creating a new work version. Discussion recording also replayed idempotently. |

The original branch verification also covers catalogue-only books, explicit Wishlist acquisition, grouped journey review, reading-order dependencies, concurrent decisions, ISBN scanning, manual covers, NFC and Up Next. Physical barcode acceptance applies to generation 134. [HTTPS test output](evidence/proactive-librarian/staging-https.json) · [Branch verification](proactive-librarian-reliability.md#verification) · [Mobile screenshots](evidence/proactive-librarian/README.md)

## Reviewed artifacts

| Artifact | SHA-256 |
| --- | --- |
| Pages ZIP `reading-room-135-pr35.zip` | `49b1c8d6050172db15d48c9682ab748f32a4a5d943feb8b5335f29a0ce572d2b` |
| Normalized `20261201092150_proactive_librarian_reliability.sql` | `15e368a49cf1d8e006af835509f55af9d4c3040b1113b09c63f4a38e74c2bed7` |
| Generated guarded `apply.sql` | `cbac0e6ba2e0812b884ac7750a8286c3bbc3e8291fa3f79b74c8fc9dd22b2a18` |
| Normalized read-only `verify-proactive-librarian.sql` | `dd499179bfa20d3d8ab61a47d2a09b68e64112783086f784cc3bf0ccd432dea9` |

The ZIP contains 44 allowlisted site files, including both ISBN modules and the hashed WASM. Its app and worker report 135. Generate the same artifacts from the reviewed branch. The public Pages workflow builds from the eventual main merge.

```powershell
$ReleaseDir = 'output/proactive-librarian-release'
node scripts/prepare-proactive-librarian-release.mjs $ReleaseDir
git archive --format=zip --prefix=ReadingRoom-135/ --output="$ReleaseDir/reading-room-135-pr35.zip" acbd6965b33b324edfaab32d94eef0189978dd6c -- .nojekyll index.html manifest.webmanifest sw.js supabase-config.js src/styles/app.css assets icons dist widgets
Get-ChildItem $ReleaseDir -File | Get-FileHash -Algorithm SHA256
```

## Cutover after separate approval

1. Recheck the PR runtime diff and the production project `fbbpovieqfsjunmqtxvf`. Capture a fresh recovery point, the current Pages rollback commit and the before report from the read-only verifier. Confirm the generation 134 migration baseline, narrative digest and existing role grants. Keep credentials in the approved libpq service with `sslmode=verify-full`. [Read-only verifier](../supabase/operations/verify-proactive-librarian.sql)
2. Use the generated guarded `apply.sql` for the single reviewed migration. The production registry includes historical versions and timestamp equivalents outside this branch. This package follows the generation 134 cutover by applying the exact reviewed SQL and recording it in the same locked transaction. It requests a PostgREST schema reload on commit. Verify version `20261201092150`, the unchanged narrative digest and the expected grants before switching the frontend. The authenticated role can reach the two owner-gated RPCs and the trusted SQL connector can reach the private discovery and journey publication routines. The narrative bridge remains service-only. [Registry history](reading-room-release-runbook.md#migration-reconciliation) · [PostgREST cache reload](https://supabase.com/kb/troubleshooting/refresh-postgrest-schema)
3. Merge only after the database checks pass and merge is approved. A merge to `main` triggers the production Pages deployment. Wait for the workflow for that exact commit and confirm the live app, assets and worker at generation 135. Smoke-test signed-in owner reads, new RPC discovery through the managed gateway, existing recommendations, the journey, the spoiler-safe bridge and the installed PWA on iPhone. Use the reader's normal barcode, cover, NFC and Up Next flows for device acceptance.
4. ChatGPT combines the discovery publication instructions with the existing Phase 4B workflow. In the actual scheduled runtime, first use a read-only dry run to confirm the connector role, web research access and that both workflows retain their budgets, gates and separate receipts. The first authorised publication should confirm the discovery receipt in a separate call and verify any assessment and pending journey entry independently. Any new narrative publication uses its existing edition, version and lease and verifies `narrative_research_status`. Qualitative feedback keeps its existing canonical ID and revision. Discovery uses the bounded linked reaction, leaving unpublished narrative evidence private. [Discovery publication instructions](proactive-librarian-task-prompt.md) · [Phase 4B workflow](phase-4a-narrative-intelligence.md#phase-4b-operating-instructions)

Run each database command separately and inspect its result before continuing.

```powershell
psql "service=reading_room_production" -X -qAt -v ON_ERROR_STOP=1 -f "$ReleaseDir/verify-proactive-librarian.sql"
psql "service=reading_room_production" -X -v ON_ERROR_STOP=1 -f "$ReleaseDir/apply.sql"
psql "service=reading_room_production" -X -qAt -v ON_ERROR_STOP=1 -f "$ReleaseDir/verify-proactive-librarian.sql"
```

## Rollback

If the database transaction fails, verify the generation 134 registry and role report before retrying. If the frontend fails after a database commit, keep the additive migration and any decisions or receipts. Redeploy the generation 134 UI from the verified rollback commit with the next unused service-worker generation so installed clients update. Stop the discovery publication step if containment is needed. Existing narrative research and check-in delivery can continue on their established contracts. If a database routine needs to change after commit, use a separately approved forward repair that preserves reader history.
