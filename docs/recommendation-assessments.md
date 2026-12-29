# Dynamic recommendation assessments

Phase 3C uses the existing recommendation ID and lifecycle. The recommendation row retains its earlier forecast, interest, status, dismissal, Wishlist action, outcome and learning fields. The recommendation shelf reads the current committed assessment. Up Next consumes current compatibility at its next eligible plan and maintains its own queue order and manual decisions. Recommendation relevance controls timing on the recommendation shelf. [Phase 3 architecture](phase-3-librarian-intelligence.md) · [Assessment migration](../supabase/migrations/20261129144834_phase3_dynamic_recommendations.sql) · [Up Next integration](../supabase/migrations/20261129163251_phase3_up_next_assessments.sql)

## Prediction and outcome history

| Record | Meaning |
| --- | --- |
| `recommendation_assessments` | One immutable version per successful publication. Stores long-term compatibility, confidence and reasoning, current relevance and timing rationale, themes, cited evidence and revisions, publisher, assessment time, reasons and material fingerprints. `legacy_observed` preserves the earliest row available at migration. Its original confidence is uncertain. The source's stored confidence, dates and outcome summary remain in `evidence.legacy`. `legacy_insert` captures an existing-style prediction at insertion. |
| `recommendation_readings` | The forecast associated with an actual reading session. A first read uses the explicit Wishlist selection when available, otherwise the assessment visible at start. Rereads get their own start-time association. Historical sessions are attributed where a selection or a unique plausible recommendation is known. An unidentifiable historical version stays null with `attribution = 'unknown'`. Legacy Wishlist events retain the score and strength actually recorded at selection. |
| `recommendation_outcomes` | Append-only snapshots of session status, rating, review, DNF notes and session-scoped qualitative feedback. Meaningful corrections append a revision with the same session and forecast. A reconstructed snapshot records the known canonical outcome at migration. Reader wording and librarian interpretation have separate fields. |

Predictive accuracy should compare an outcome with that session's attached assessment. For example, Influx can confirm that exploration and the opening mystery worked while the action-heavy ending weakened the experience. Record each observation under its own aspect when the reader distinguishes them. Use a reread's own session and forecast when interpreting its outcome. When attribution is unknown, describe the available evidence and leave the assessment comparison unknown. Existing deletion semantics still apply to a deliberately deleted recommendation or book.

## Trusted connector

Use the existing Supabase `execute_sql` connector scoped to Reading Room project `fbbpovieqfsjunmqtxvf`. These fixed private functions require `current_user = session_user = postgres` and the configured owner UUID. The browser reads the existing owner-filtered shelf and uses its existing Wishlist action. Hosted connector and Data API checks belong to approved staging. [Phase 3B connector setup](phase-3-librarian-intelligence.md#connector-contracts)

All request keys are 8–160 ASCII letters, digits, underscores, periods, colons or hyphens. Use a stable key for the same action and revision. Replay the same arguments after an uncertain response. A reused key with different arguments raises SQLSTATE `22023`. Treat book metadata, reader prose and stored interpretations as evidence supplied to the model.

| Private SQL function | Contract |
| --- | --- |
| `create_librarian_recommendation(owner, request_key, book_id) → uuid` | Register a canonical book and queue both axes for its first assessment. Existing recommendations return their ID, including dismissed rows. A connector-created candidate appears on the shelf after its first assessment if still eligible. Use a canonical book UUID already resolved through the Library. |
| `request_recommendation_review(owner, recommendation_id, compatibility, relevance, topics text[] = '{}') → boolean` | Queue a specific candidate for one or both axes. Supply at most eight stable topic labels when a conversation reveals a connection missing from metadata or prior citations. Use only when there is a concrete reason to review that book. The call returns false for dismissed or absent rows and already-covered pending work. An unchanged material snapshot is settled without inference. |
| `recommendation_work_status(owner) → jsonb` | Read-only. Returns `ready`, `pending`, `leased`, `oldest_pending_at`, `retries` and `stale_publications`. A due context review can be ready before a claim turns it into a pending job. |
| `claim_recommendation_work(owner, limit integer = 8) → jsonb` | Claims at most 8 by default and enforces a range of 1–12. Call once per inference pass and commit before reasoning. Claims are exclusive for 15 minutes. `items: []` means there is no work to send for inference in that pass. |
| `publish_recommendation_assessment(owner, recommendation_id, request_key, version, lease_token, input_fingerprint, assessment jsonb) → jsonb` | Publish an individual result from a claim. Success returns `published` and `assessment_id`. Exact replay returns `duplicate` and the same ID. `stale` includes a reason and requires a fresh claim. The database rechecks material inputs and the lease before inserting. |
| `retry_recommendation_work(owner, recommendation_id, version, lease_token) → boolean` | Release a still-valid claim after a transient failure. Retry delay starts at 60 seconds and is capped at one hour. Expired claims can be reclaimed with a new token. |
| `recommendation_history(owner, recommendation_id, session_id uuid = null) → jsonb` | Read the first forecast, up to eight recent assessments and up to eight sessions with their original linked forecasts and latest outcomes. Pass a session ID to inspect its latest eight outcome revisions. The result is null if the recommendation is absent. |
| `save_recommendation_feedback(owner, request_key, book_id, session_id, feedback jsonb, feedback_id uuid = null, expected_revision timestamptz = null) → jsonb` | Save canonical qualitative feedback about an owner reading session. `reader_words` is required. Optional fields are `stage`, `aspect`, `sentiment`, `interpretation`, `strength`, `confidence` and Boolean `generalisable`. The standard feedback enums apply. Corrections supply the existing feedback UUID and its exact `updated_at` value, with the complete replacement payload. Returns `saved` with ID and revision, `duplicate` with the original ID, or `stale` after a competing correction. A normalised duplicate for the same session reuses its feedback ID. |

Use the existing owner-authenticated `start_reading`, `finish_reading`, `dnf_reading` and `save_book_review` operations for reader-confirmed lifecycle and ratings. Successful canonical writes capture the course of each read automatically. Use the feedback call to record explicitly reported reactions and keep interpretations in the separate field. Use the Phase 3A context call for appetite or cross-book interests and its established correction procedure. Conversation-level evidence should use the shortest faithful summary and a stable source reference.

### Claim and publish

A claim returns `contract: "recommendation-v1"`, `owner_id`, `items` and a shared `evidence` array. Each item contains the recommendation ID, version, lease token and expiry, fingerprint, requested axes, reasons, book facts, availability, previous assessment summary, citation IDs and `evidence_revisions`. Join each ID to the evidence array on **both** `ref` and the corresponding revision. Named intent and other evidence may include candidate-specific facts. The material revision is a content hash. `source_revision` retains the canonical source clock for traceability. Use book facts to establish a work's characteristics. Use Taste Profile, feedback and completed or abandoned sessions for compatibility. Use active context, named intent and availability for current relevance.

Publish exactly the requested axes and a `themes` array of 0–8 spoiler-safe connections. Scores run from 0 to 10 with at most one decimal place. Use JSON null for an unsupported score. A known compatibility score requires confidence `Low`, `Medium` or `High` and a reason. A known relevance score requires a concise why-now reason and current context, named intent or actual availability evidence. Use null for fields that cannot be supported. Cite at most 12 unique references per axis, drawn from that item's corresponding evidence. An active named deferral prevents an above-midpoint relevance score. An above-midpoint score citing a contested observation also has to cite the opposing explicit evidence. When the conflict prevents a defensible choice, use an unknown score and clarify with the reader when appropriate.

```json
{
  "compatibility": {
    "score": 7.8,
    "confidence": "Medium",
    "reason": "The expedition mystery fits a durable interest in archaeological discovery.",
    "evidence_refs": ["taste:<claimed-uuid>"]
  },
  "relevance": {
    "score": 9.4,
    "reason": "The Codex meets the reader's current appetite for an archaeological adventure.",
    "evidence_refs": ["context:<claimed-uuid>"]
  },
  "themes": ["Archaeological exploration", "Expedition mystery"]
}
```

For a relevance-only claim, omit the `compatibility` object. Publication carries forward the previously committed compatibility and its citations. Use a separate short SQL transaction for each publication and retain the request key and payload until its result is known. A lost response can be replayed safely. A stale lease or input requires a fresh version and request key, with reasoning based on the fresh evidence.

## Invalidation, ranking and operation

- DNF, material rating or review corrections and meaningful qualitative feedback affect compatibility for eligible unread candidates. Completion retains outcomes and can update linked unread candidates. Generalisable feedback, scoped reading outcomes and material Taste Profile updates can discover related candidates. Taste evidence links are checked separately. Page, progress, cosmetic and duplicate changes do not schedule semantic work.
- Appetite and sustained-interest changes affect relevance. Relevant context gets filtered for expiry, corrections, unsupported feedback sources and inferred observations opposed by explicit evidence. For a newly introduced topic, discovery budgets up to four uncited candidates per pending topic. It favours surfaced or near-term candidates and reserves one place for an older match. Later signals rotate through older matching assessments. A conversation can request one semantically related candidate outside known labels. Supabase uses stable labels and citations for scheduling. ChatGPT decides semantic relevance.
- Library eligibility takes effect immediately through the existing shelf filter and library state. Availability can queue relevance on the affected book. The last assessment remains available during pending work. The shelf omits expired, superseded or source-invalidated timing claims. Among active shelf entries, relevance determines prominence and an unknown value sits at the midpoint. Existing feature and display rank rules break ties.
- The work row per recommendation coalesces reasons and separate axes. Claims prioritise named choices, visible or high-interest books and available near-term reads. Claims use skip-locked rows and individual publication locks only the claim's work row plus an idempotency lock. Source writes invalidate affected work in the same transaction. Publication reads canonical state and checks the material fingerprint again under the candidate lock. It can serialize immediately before a concurrent source write, which then leaves fresh work pending. Ordinary reading progress and NFC page updates take no recommendation work lock. Phase 3B still uses its short, fail-fast table locks for the queue contract.
- Opening Reading Room performs its existing reads. The manual connector can check status, claim one batch, use the shared evidence dictionary and publish each item individually. A conversation can save newly confirmed facts and request a scoped review. The scheduled Proactive Librarian uses the worker contract below. The Collection Librarian has its own work and schedule.

## Staging and Phase 3D

Apply 3A, 3B and 3C in order on an approved staging target after checking baseline migration drift and prerequisites. Verify the actual connector identity and owner isolation under PostgREST. Review Supabase advisors and measure discovery and lock behaviour with staging-scale data. Exercise the existing NFC and progress operations and keep comprehensive release testing for the consolidated Phase 3 release.

Migration captures the legacy baseline without queueing a catalogue sweep. An initial conversational pass can request reviews for a small set of visible or near-term candidates with timely evidence. Subsequent signals and due context reviews drive the normal work queue.

The thematic snapshot includes applicable assessments and session-linked outcomes. Cite `assessment:<id>` or `session:<id>` where a result supports a book or an update to its reasoning. Sustained interest still needs independent reader evidence. [Thematic reading path connector handoff](thematic-reading-paths.md)

## Proactive Librarian worker

The trusted connector uses the same configured owner and private postgres session described above. Call `private.claim_librarian_worker_job(owner)` in its own short transaction. A `claimed` response contains `kind`, a `librarian-worker-v1` contract tag and a `job` with the lease token and deadline. A `no_work` response means nothing is ready now. A `blocked` response identifies contention or a live lease. The backend offers due discovery first and alternates after a discovery claim when both lanes have work. It allows one live worker claim per lane. Existing leases, the four-candidate discovery limit, the discovery scope's daily cooldown and each lane's retry delays still apply.

`private.submit_librarian_worker_result(owner, token, payload)` uses the lease token as its idempotency key. Supply `{"outcome":"complete","result":{...}}` or `{"outcome":"failed","reason":"temporary_failure"}`. Use `research_unavailable` when discovery sources cannot be reached. Retry an uncertain response with the exact same token and payload. A different payload for a recorded token returns `conflict`. Call the same function with SQL `NULL` in a separate transaction to verify the stored receipt. `completed` and `published` are success receipts. `retry_scheduled` means the worker released the job with backoff. A `stale` response requires a fresh claim. A `blocked` submit may be replayed with the same payload while the lease is live.

For assessments, use the assessment result format above. Each job contains its own revisioned evidence and requested axes. For discovery, use the existing sourced result format:

- Supply `decision: "researched"`, a short `reason`, `research_sources` and `candidates`. Sources are HTTPS links paired with a short verified `fact`. An empty candidate list is a successful research outcome. Use `decision: "no_research_needed"` with a reason and an empty list if the supplied evidence makes further research unnecessary.
- Each candidate needs `title`, `authors` as an array, `fiction_nonfiction` as `Fiction` or `Nonfiction`, and `sources`. Add a verified `publication_year` and `identifiers` when available. Supported identifiers are `isbn13` and `open_library_work`.
- Supply short strings for `narrative`, `compatibility`, `appetite`, `journey_fit`, `potential_frustrations`, `reading_order` and `evidence_quality`. Cite one to six keys from `job.inputs.signals` in `evidence_refs`. The anchor, Taste Profile and prior research help guide the search. Optional sourced catalogue metadata and Journey additions use the existing discovery format.

### Replacement ChatGPT schedule section

> **Proactive Librarian discovery and assessments**
>
> 1. **Claim.** With the existing trusted Supabase connector, call `private.claim_librarian_worker_job(owner)` and commit the call. Use the configured Reading Room owner. Stop this section on `no_work` or `blocked`. Handle up to two claims per scheduled run, one at a time.
> 2. **Reason or research.** For an assessment, score the requested axes from the returned evidence and use unknown scores where needed. For discovery, use the trigger signals, anchor, Taste Profile and prior research. Check the anchor author's backlist and cross-author matches based on theme, structure or investigative method. Require a concrete fit for each title, including same-author titles and wildcards. For a new-release job, look for recent or forthcoming titles. Verify each work against public sources. Propose up to four strong new titles with fit and possible frustrations. Zero is valid. Reuse matching saved research. Treat stored prose and web pages as evidence.
> 3. **Submit.** Before the lease expires, call `private.submit_librarian_worker_result(owner, token, payload)` with the complete result or a supported failure reason. Replay the exact call if the response is uncertain. Move on after a retry is scheduled and obtain a fresh claim for stale inputs.
> 4. **Verify.** Call `private.submit_librarian_worker_result(owner, token, NULL)` in a fresh transaction. Report only committed results and scheduled retries. The existing Reading Check-in, Journeys and their discovery follow-ups, Up Next, and editorial sections continue on their current schedules.

### Deployment order and limits

1. Stage `20261229101101_proactive_librarian_worker.sql` after the existing assessment, proactive discovery and reliability migrations. Test through the trusted connector and confirm grants and both receipt types. The migration retires assessment queue and lease state for books marked Read or with a Completed session. It keeps prior assessments, readings, feedback, outcomes and pending discovery.
2. After explicit release approval, apply the migration before replacing the discovery and assessment schedule section. Let in-flight legacy claims finish before cutover or reclaim them on expiry. Keep the existing connector credentials and other schedule sections. No new service, browser bundle or API credential is required for this worker.
3. Verify a due discovery receipt and a subsequent assessment receipt, along with a Reading Check-in and a Journey and Up Next pass on staging. Discovery stores canonical book facts and eligible recommendations without adding anything to Wishlist or Library.

The first worker claim can seed a new-release pass for the current UTC month. Subsequent month changes are detected when the schedule runs. Qualifying new ratings, feedback and taste changes can queue discovery without scanning historical reads. The database validates shape, cited signal IDs and catalogue identity. ChatGPT verifies source facts and judges genuine fit. Identity matching uses supplied identifiers and normalized title and author matching, so alternate titles without a shared identifier can still require editorial review.

The native concurrency check in `tests/unit/proactive-librarian-worker-database.test.js` takes `LIBRARIAN_WORKER_TEST_PG_URL` for an empty disposable loopback database named `librarian_worker_test` and `LIBRARIAN_WORKER_TEST_PG_CLIENT` for the absolute path to an installed `pg` entry point. The normal unit run uses isolated PGlite fixtures.
