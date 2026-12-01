# Proactive Librarian reliability and recommendation review

## 1 December 2026 incident

The read-only production check at 09:16 UTC found one pending discovery with version 1, completed version 0, one attempt, no recorded limitation and a lease that expired at 08:47:33 UTC. `Shadow Divers` had no matching canonical row or discovery receipt. The foreign key from recommendations to canonical books rules out a recommendation for a missing canonical row. The lease fields show that the worker claimed the work. They cannot identify what happened after research.

The available Supabase logs around the claim and expiry contained no matching discovery publication error. The actual scheduled publication tool call, its arguments and its response are needed to distinguish a skipped or blocked connector call, invalid input, contention, and an expired lease. The task configuration and original execution transcript were unavailable. Production evidence does not establish which of these stopped that run.

A local replay showed that the old publisher returns `22023` with `Invalid sourced discovery or assessment` when a required judgment is omitted. The result is no canonical book, recommendation or receipt, with the lease retained until expiry. The original worker instructions did not require a research checkpoint or a separate receipt lookup. A second, independent visibility gap existed after a successful database publication because the recommendation shelf required a later Phase 3C assessment. The changes cover both failure modes.

## Database and application contract

The additive migration is [20261201092150_proactive_librarian_reliability.sql](../supabase/migrations/20261201092150_proactive_librarian_reliability.sql). It updates the canonical books, editions, Goodreads ratings, recommendations, discovery work and thematic revisions already used by Reading Room.

| Interface | Behaviour |
| --- | --- |
| `private.claim_librarian_discovery(uuid,integer,boolean)` | Keeps exclusive 20-minute leases. A retry gets a new token and may carry `research` and `research_matches_inputs`. Evidence changes require rechecking cited refs and fit. |
| `private.save_librarian_discovery_research(uuid,text,bigint,uuid,text,jsonb)` | Saves bounded source-backed research before publication. The last valid claimant can save research after expiry until another claimant takes over. |
| `private.publish_librarian_discovery(uuid,text,bigint,uuid,text,jsonb)` | Existing signature and payload fields, with optional `metadata` and `journey_addition`. Atomically writes canonical data, recommendation and receipt. Schema and field validation failures identify the field and candidate when possible. Contention, identity collisions and technical failures have distinct results. An exact replay returns `duplicate`. Explicit exclusions, ambiguous identity and unresolved reading order produce candidate-level decisions. Duplicate candidates do not undo the batch. |
| `private.retry_librarian_discovery(uuid,text,bigint,uuid,text)` | Retains saved research. Keeps bounded backoff and adds `validation_failed`, `identity_conflict` and `publication_error` as limitations. Only the live token can release the work. |
| `private.read_librarian_discovery_receipt(uuid,text,bigint)` | Returns `committed` or `not_found` in a separate transaction. Candidate fields verify present book and recommendation rows, Goodreads rating availability and the latest assessment ID. |
| `private.librarian_discovery_followups(uuid)` | Lists recent researched candidates with indicated journeys and remaining proposal work. Current proposals, accepted books and prior rejections suppress repeats. If a proposal needs fresh evidence or a valid position, it remains available for reconsideration. |
| `private.publish_thematic_addition(uuid,text,uuid,integer,text,jsonb)` | Uses the same journey evidence and canonical identity rules as grouped proposals. Publishes one independently reviewable book, optionally before a specified eligible entry. Initial journeys and interdependent replacements use `private.publish_thematic_path`. Existing grouped proposals keep their grouped review. A journey finishes one type of review before beginning the other. |
| `public.change_thematic_addition(uuid,integer,uuid,text)` | An owner confirms one `accept` or `reject` decision using the current journey revision and proposal ID. Accepted additions recalculate sequence against live dependencies and protected positions. Rejections stay recorded against the work identity in that journey. Other pending additions remain actionable after the client refreshes its revision. |
| `public.read_recommendation_book(uuid,text)` | Owner-only supplemental book data for a recommendation or journey book. Accepts a canonical UUID or a verified catalogue key. The existing Library detail stays authoritative for a reader’s copy and reading history. |

The shelf displays a committed discovery and its sourced reason while the existing Phase 3C compatibility assessment is pending. Optional Goodreads data goes to `public.public_ratings`, including the observed average, count where available, direct Goodreads URL and retrieval date. A missing Goodreads rating has no effect on publication. Page count belongs to a reliably identified ISBN edition. Metadata fills gaps and keeps manually corrected records, verified pagination and protected cover choices under generation 134’s rules. The existing Library enrichment queue and Goodreads refresh remain in use when a reader explicitly acquires or Wishlists a book.

The full Book page displays the personal rating only when there is a Library entry, and labels Goodreads and compatibility independently. Journey associations and current reading-order warnings appear alongside the existing detail components. The Home count is scoped to the featured journey, and its journey page places pending additions above the accepted order. Opening a book or deciding a journey proposal creates no Library or Wishlist entry.

The scheduled discovery instructions include the exact payload, checkpoint, verification and follow-up steps. ChatGPT will combine them with the existing Phase 4B narrative research workflow after release approval. [Scheduled discovery instructions](proactive-librarian-task-prompt.md)

## Verification

Run `npm run build`, `npm run check`, `npm test` and `npm run test:e2e -- --workers=3`. [The database test](../tests/unit/proactive-librarian-database.test.js) exercises failure, recovery and ordering safeguards. [The browser workflow](../tests/e2e/proactive-librarian.spec.js) runs feedback, publication and real reader RPCs against an isolated fixture database with Chrome and iPhone WebKit. It covers the Recommendations shelf, full details, a catalogue-only book, individual accept and reject, persistence, future eligibility and explicit Wishlist acquisition.

- Build and runtime checks passed. The unit suite passed all 499 tests.
- The browser regression suite had 352 passes and one expected desktop skip for a mobile-only case. One Chromium navigation hit Windows `ERR_NO_BUFFER_SPACE`. It passed on the single-worker retry, which brought the total to 353 distinct passes. The retry also passed the new workflow in both browsers.
- Isolated PostgreSQL 17.11 passed transaction rollback and reapply, connector and reader privileges, the feedback-to-recommendation workflow and a two-session conflict. The first decision committed, the concurrent stale decision changed no rows, and a fresh retry resolved the remaining proposal.
- Existing recommendation timing and fit, ISBN scanner, manual cover, NFC, Up Next and narrative-boundary regression tests passed. No device or hosted task run was part of this branch verification.

The fixtures use public bibliographic facts and controlled reader feedback. The Goodreads test value comes from a public indexed copy of the Goodreads work page. The workflow does not rely on a live Goodreads response. [Shadow Divers publisher page](https://www.penguinrandomhouse.com/books/96300/shadow-divers-by-robert-kurson/) · [Shadow Divers on Goodreads](https://www.goodreads.com/book/show/9530.Shadow_Divers) · [Jungle of Stone author page](https://www.williamcarlsen.com/)

The mobile screenshots show the fixture after verified publication. The staging and release report records the public HTTPS checks, the production-equivalent rehearsal and the remaining managed-platform and task-runtime checks. Physical barcode testing reported for generation 134 preceded this branch. [Mobile screenshots](evidence/proactive-librarian/README.md) · [Staging and release report](proactive-librarian-staging.md)

## Deployment after separate approval

Follow the cutover runbook for the exact guarded migration, artifact hashes and managed-platform checks. [Staging and cutover runbook](proactive-librarian-staging.md#cutover-after-separate-approval)

1. Back up the current database and record the deployed frontend commit and automation prompt. Verify the approved guards and the read-only production baseline against the staging results.
2. Apply the single additive migration through the reviewed guarded release file. Verify discovery overloads and their grants, the `v_ai_recommendations` read and the two new owner RPCs. Deploy the reviewed generation 135 frontend only after the migration is available.
3. Combine the discovery instructions with the existing Phase 4B workflow. Verify SQL and public web access in the same unattended runtime before its first approved write. Confirm the first real run via a separate discovery receipt, then verify any assessment and pending journey proposal independently. The expired December 1 work can be reclaimed normally if it is still due.
4. Smoke-test a Library book, an unowned recommendation, pending journey additions, ISBN scanning, a protected manual cover, NFC, Up Next and a spoiler-safe narrative page. Verify the app and service worker report the same generation.

## Rollback after separate approval

Pause Proactive Librarian publication if new writes need to stop. Restore the previous application behaviour and release it with a fresh service-worker generation so installed clients refresh their shell. The additive database migration can remain in place during an application rollback. It keeps discovery receipts, saved research, pending proposals and reader decisions available for a corrected release. If an incident requires reverting database routines, restore their generation 134 definitions in a reviewed forward migration and keep the persisted rows and revision history. Resume publication only after receipt, access and lifecycle checks pass.
