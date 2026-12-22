# Reading Check-in bridge

`reading-checkin-bridge` is the restricted HTTP adapter for the external ChatGPT Reading Check-in automation. It exposes exactly three owner-fixed operations and no arbitrary SQL, table, RPC, user-selection, or administration surface. Supabase remains the canonical source.

## Operations

- Snapshot: `GET <SUPABASE_URL>/functions/v1/reading-checkin-bridge?action=snapshot&token=<READ_TOKEN>`. The function calls the service-only `reading_checkin_bridge_snapshot()`, which resolves `private.app_state.owner_user_id` and returns `reading_checkin_snapshot()`. The Phase 4A revision adds `snapshot.checkin_context` through a separate service-only lookup with a 750 ms deadline.
- Health: `GET <SUPABASE_URL>/functions/v1/reading-checkin-bridge?action=health&token=<READ_TOKEN>`. It checks whether the canonical snapshot RPC is available but never returns snapshot contents or writes a note.
- Note (preferred): `POST <SUPABASE_URL>/functions/v1/reading-checkin-bridge` with JSON containing `action`, `token`, `note_text`, and optional `book_id`, `page`, `progress_percent`, `chapter_number`, and `chapter_title`.
- Note (automation compatibility): `GET <SUPABASE_URL>/functions/v1/reading-checkin-bridge?action=note&token=<WRITE_TOKEN>&book_id=<BOOK_ID>&page=<PAGE>&progress_percent=<PERCENT>&note=<URL_ENCODED_NOTE>`. This state-changing GET exists only because the scheduled automation may be limited to ordinary URL retrieval. Exact duplicates are no-ops, and unchanged rapid writes are throttled in the database.

The note path defaults an omitted `book_id` to the canonical snapshot current book. A supplied book must still belong to the configured owner, be Currently Reading, and have an active reading session. Canonical page/progress are preferred and materially stale inputs are rejected.

## Secrets and deployment

The function is intentionally deployed with `verify_jwt = false` and authenticates every supported action itself using independent, constant-time-compared secrets:

- `READING_BRIDGE_READ_TOKEN`
- `READING_BRIDGE_WRITE_TOKEN`

Generate each value independently with at least 32 bytes of cryptographic randomness. Never commit them or a token-bearing URL. Set or rotate both with:

```sh
supabase secrets set --project-ref <PROJECT_REF> READING_BRIDGE_READ_TOKEN=<NEW_READ_TOKEN> READING_BRIDGE_WRITE_TOKEN=<NEW_WRITE_TOKEN>
supabase functions deploy reading-checkin-bridge --project-ref <PROJECT_REF> --no-verify-jwt
```

After rotation, update the external automation promptly; old token-bearing URLs must be treated as credentials. Do not use the project service-role key outside the Edge Function environment.

## Security and failures

Read and write tokens are not interchangeable. The read token can return only the canonical snapshot; the write token can call only the validated note path. The database RPCs are granted only to `service_role`, owner selection is server-side, response caching is disabled, browser credentialed CORS is not enabled, and errors never include database details or tokens.

Failure of a primary bridge read or write returns `503` with `{"ok":false,"error":"temporarily_unavailable"}`. The automation should remain silent and retry on its next scheduled run. If only the optional narrative read fails, expires or sees different reading state, the bridge returns the original progress fields with `question_mode: progress_only`. A consumer can use those fields for its normal eligible check-in. `contextual_feedback` and `confirmed_narrative` opt into richer context while retaining the same delivery policy. [Phase 4A contract](phase-4a-narrative-intelligence.md#automatic-check-in-fallback)

Every parsed bridge request writes a best-effort operational event to `reading_system_events`. Events contain action/outcome/status/timing and a bridge version only; credentials, URLs, request bodies, note text, snapshots, and client identifiers are never recorded. Telemetry failure does not alter the bridge response.

## Final-review check-ins

The snapshot HTTP response adds **`snapshot.recent_completion`**, also available as `snapshot.state.recent_completion`. The snapshot SQL RPC returns it at `recent_completion` and `state.recent_completion`. The progress-state SQL RPC returns it at `recent_completion`. All paths have the same value, including when there is no current book.

The value is `null` or one of the owner's completions in the last 30 days. The order is unreviewed and unprompted first, then unreviewed and already prompted, then reviewed. Within each group the most recent completion wins.

| Field | Meaning |
| --- | --- |
| `book_id`, `library_entry_id`, `session_id`, `title` | Book and exact completed reading session. Use both IDs on writes. A reread has a different session ID. |
| `completed_at`, `current_page`, `total_pages` | Canonical completion timestamp and recorded progress. Page counts may be null. |
| `rating` | Rating for this session, or null. |
| `final_review_captured` | Boolean. A qualitative session review or overall post-read feedback for this owner, book and session qualifies. |
| `last_final_review_checkin` | Null or the latest exact-session final-review event with `id`, `occurred_at` and `payload`. This is prompt history. |

Use the existing trusted database connection for the two service-only RPCs. `claim_reading_final_review_checkin(p_book_id, p_session_id)` atomically records one prompt attempt per session. Send only if it returns `claimed: true`. There is no automatic repeat after an attempted delivery. `save_reading_final_review(p_book_id, p_session_id, p_summary, p_raw_feedback)` requires the reader's qualitative response and a faithful summary. It stores the reader's words in `reading_feedback` and shows the latest captured summary on the book page alongside handwritten notes. It returns a stable `feedback_id` on successful capture or replay. Use that ID with the existing Taste Profile evidence link and its unique `(taste_profile_id, feedback_id, relation)` key. Increment any evidence count only for a new link. Record a rating only when explicitly provided through the regular rating workflow.

### Schedule prompt section

> Read snapshot.recent_completion before checking for a current book. If it exists, final_review_captured is false, and last_final_review_checkin is null, call claim_reading_final_review_checkin with its book_id and session_id. Only if claimed is true, ask once for their thoughts on the finished book. A rating is optional. Keep those two IDs for the reply. When the reader provides qualitative feedback, call save_reading_final_review with the same IDs, a faithful summary, and the reader's original words. Use the returned feedback_id for deduplicated Taste Profile evidence when the response supports a preference. Use only ratings the reader explicitly provides. When no final-review prompt is due, continue the existing active-book and spoiler-safe check-in rules.

Apply the reviewed migration before publishing the matching PWA release. Verify the existing RPC permissions and owner-bound snapshot in staging, then publish generation 142 through the normal Pages workflow and update the external prompt. The existing bridge passes through the additive snapshot fields.
