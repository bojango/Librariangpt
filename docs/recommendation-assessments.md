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

- Session completion, DNF, material rating or review corrections and meaningful qualitative feedback affect compatibility for the book and linked candidates. Generalisable feedback, scoped reading outcomes and material Taste Profile updates can discover related candidates. Taste evidence links are checked separately. Page, progress, cosmetic and duplicate changes do not schedule semantic work.
- Appetite and sustained-interest changes affect relevance. Relevant context gets filtered for expiry, corrections, unsupported feedback sources and inferred observations opposed by explicit evidence. For a newly introduced topic, discovery budgets up to four uncited candidates per pending topic. It favours surfaced or near-term candidates and reserves one place for an older match. Later signals rotate through older matching assessments. A conversation can request one semantically related candidate outside known labels. Supabase uses stable labels and citations for scheduling. ChatGPT decides semantic relevance.
- Library eligibility takes effect immediately through the existing shelf filter and library state. Availability can queue relevance on the affected book. The last assessment remains available during pending work. The shelf omits expired, superseded or source-invalidated timing claims. Among active shelf entries, relevance determines prominence and an unknown value sits at the midpoint. Existing feature and display rank rules break ties.
- The work row per recommendation coalesces reasons and separate axes. Claims prioritise named choices, visible or high-interest books and available near-term reads. Claims use skip-locked rows and individual publication locks only the claim's work row plus an idempotency lock. Source writes invalidate affected work in the same transaction. Publication reads canonical state and checks the material fingerprint again under the candidate lock. It can serialize immediately before a concurrent source write, which then leaves fresh work pending. Ordinary reading progress and NFC page updates take no recommendation work lock. Phase 3B still uses its short, fail-fast table locks for the queue contract.
- Opening Reading Room performs its existing reads. For a future scheduled workflow, check status, claim one batch and infer only for the returned items. Use the shared dictionary once per batch and publish item results individually. For a conversation, save newly confirmed facts first and request a scoped review when useful. Skip a pass when no work is returned. Use the same retry or stale-recovery path in either workflow. The Collection Librarian retains its separate work and schedule.

## Staging and Phase 3D

Apply 3A, 3B and 3C in order on an approved staging target after checking baseline migration drift and prerequisites. Verify the actual connector identity and owner isolation under PostgREST. Review Supabase advisors and measure discovery and lock behaviour with staging-scale data. Exercise the existing NFC and progress operations and keep comprehensive release testing for the consolidated Phase 3 release.

Migration captures the legacy baseline without queueing a catalogue sweep. An initial conversational pass can request reviews for a small set of visible or near-term candidates with timely evidence. Subsequent signals and due context reviews drive the normal work queue.

The thematic snapshot includes applicable assessments and session-linked outcomes. Cite `assessment:<id>` or `session:<id>` where a result supports a book or an update to its reasoning. Sustained interest still needs independent reader evidence. [Thematic reading path connector handoff](thematic-reading-paths.md)
