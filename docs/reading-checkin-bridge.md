# Reading Check-in bridge

`reading-checkin-bridge` is the HTTP adapter for the external ChatGPT **Reading Check-in** and **Reading Librarian Note** schedules. Its three operations use the owner configured in Supabase.

## Operations

| Operation | Method and path suffix | Authorization header |
| --- | --- | --- |
| Snapshot | `GET ?action=snapshot` | `Bearer <READ_TOKEN>` |
| Health | `GET ?action=health` | `Bearer <READ_TOKEN>` |
| Note | `POST` to the base path | `Bearer <WRITE_TOKEN>` |

The base path is `<SUPABASE_URL>/functions/v1/reading-checkin-bridge`. The only supported query parameter is `action` on GET. A query credential or note field, a JSON `token` field, or an invalid note body returns `400`. A bare `GET ?action=note` returns `405`. A valid request shape with a missing, incorrect, or wrong-scope bearer credential returns `401`. These rejections make zero database calls.

Snapshot calls the service-only `reading_checkin_bridge_snapshot()` for the canonical owner state and optionally loads `snapshot.checkin_context` with a 750 ms deadline. The snapshot retains note and progress metadata, with `latest_card_note.note_text` and `recent_progress[*].notes` set to `null`. Health returns only the bridge version and snapshot availability.

Note requires `Content-Type: application/json` and a JSON object with `action: "note"` and `note_text`. The optional fields are `book_id`, `page`, `progress_percent`, `chapter_number`, and `chapter_title`. The response contains the save, duplicate or throttle receipt. Exact duplicates are no-ops, and unchanged rapid writes are throttled in the database.

The note path defaults an omitted `book_id` to the canonical snapshot current book. A supplied book must still belong to the configured owner, be Currently Reading, and have an active reading session. Canonical page/progress are preferred and materially stale inputs are rejected.

## External schedule replacements

In ChatGPT Scheduled, edit the bridge calls in **Reading Check-in** and **Reading Librarian Note**. Keep both schedules' timing and delivery rules. Replace every snapshot and health call in either task with the corresponding request below. Replace each note write in Reading Librarian Note, and any note write found in another caller, with the POST below. Apply the same mapping to any manual clients or connector operations. Store the bearer values in the HTTP action or runner's private secret store and inject them at execution time. The task instructions should reference the named operations and secret bindings only. [Manage ChatGPT scheduled tasks](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

```http
GET /functions/v1/reading-checkin-bridge?action=snapshot
Authorization: Bearer <READ_TOKEN>
```

```http
GET /functions/v1/reading-checkin-bridge?action=health
Authorization: Bearer <READ_TOKEN>
```

```http
POST /functions/v1/reading-checkin-bridge
Authorization: Bearer <WRITE_TOKEN>
Content-Type: application/json

{"action":"note","note_text":"<NOTE_TEXT>","book_id":"<BOOK_ID>"}
```

Send these requests to `<SUPABASE_URL>`. The POST example is the minimum with explicit book selection. Serialize the generated note as JSON and, when available, include the canonical numeric `page` and `progress_percent` and canonical string `chapter_number` and `chapter_title` from the same snapshot. Handle saved, duplicate and throttled receipts as before. Keep the next-scheduled-run retry after a `503`. Disable request/response capture in the HTTP action, runner, or proxy. Keep private note content out of notifications and diagnostic output.

Repository references to these schedules are operational instructions and regression tests. No application runtime caller of the bridge was found in the repository. The actual ChatGPT task configuration and HTTP capabilities are external and must be verified before deployment. The independent Librarian Feed uses its own SQL connector. A task limited to URL retrieval needs a trusted HTTP action callable by the task, or equivalent scheduling on a trusted runner, that supports secret header injection and JSON POST. Prove that path with the actual scheduled execution identity against staging before switching production.

## Production cutover

The Edge Function authenticates supported actions with independent bearer credentials and uses `verify_jwt = false`:

- `READING_BRIDGE_READ_TOKEN`
- `READING_BRIDGE_WRITE_TOKEN`

1. Stage the new caller definitions and deploy the reviewed bridge to staging with staging-only secrets. Exercise both schedules end to end against staging with a disposable active reading session. Confirm a header snapshot supplies the canonical session and that a JSON POST associates one note with that session. Confirm duplicate/throttle behavior, status-only health, and expected quiet or eligible check-in delivery. Inspect sanitized telemetry. Complete this gate before touching production.
2. Generate both replacement secrets independently with at least 32 bytes of cryptographic randomness. Stage them in the callers' private secret stores without activating the new callers. Between scheduled runs, pause both production schedules and any other affected callers and let in-flight runs finish. Save cadence and task logic for resumption and remove all URL and body credential paths from the pending configuration.
3. From the reviewed revision deploy just the Edge Function. Confirm that the header-only build is serving by testing legacy query rejection with synthetic values and checking that a headerless health call returns `401`. Then replace both production secrets in one operation using a private env file outside the repository. The file should contain the two bindings shown below. Keep the tasks paused through deployment and rotation. [Supabase deployment](https://supabase.com/docs/guides/functions/deploy) · [Edge Function secrets](https://supabase.com/docs/guides/functions/secrets)

```sh
supabase functions deploy reading-checkin-bridge --project-ref <PROJECT_REF> --no-verify-jwt
supabase secrets set --project-ref <PROJECT_REF> --env-file <PRIVATE_BRIDGE_ENV_FILE>
```

```dotenv
READING_BRIDGE_READ_TOKEN=<NEW_READ_TOKEN>
READING_BRIDGE_WRITE_TOKEN=<NEW_WRITE_TOKEN>
```

4. Activate the staged caller definitions and their new secret bindings while the schedules are paused. Replacing the two Edge secret values revokes the old values at the bridge. Verify with a controlled client using the old values only in headers: old read on health and old write on a valid JSON note request must both return `401`. Verify the new tokens fail on the opposite scopes. Remove obsolete secrets from callers, remove old request templates, and restrict or remove credential-bearing task history and logs where supported. Use synthetic strings for all URL rejection probes.
5. Check that new read credentials return `200` for health and the expected canonical snapshot. With an approved disposable production session, verify the new write credentials by saving one synthetic note and replaying the same request. Check the stored owner's book/session association and count by ID, and verify a legacy query probe and clean GET mutation create no database activity. If no disposable session is available, use the first legitimate scheduled note for the production write check and verify staging writes before resuming. Resume both schedules at their previous cadence and observe their next eligible runs. Confirm check-in delivery or quiet skip, the note receipt when eligible, and sanitized logs with no duplicate write. Reconcile a run missed during the pause with the existing eligibility and deduplication rules.

The cutover has no temporary compatibility mode. If verification fails, keep affected callers paused while correcting credentials, caller bindings or the header-only build. Resume only after verification succeeds.

## Security and failures

The read credential authorizes snapshot and health. The write credential authorizes the validated note path. The database RPCs are granted only to `service_role` and owner selection is server-side. Responses use private, no-store caching. Database rejections use fixed public codes and private browser origins receive no CORS access.

Failure of a primary bridge read or write returns `503` with `{"ok":false,"error":"temporarily_unavailable"}`. The automation should remain silent and retry on its next scheduled run. If only the optional narrative read fails, expires or sees different reading state, the bridge returns the original progress fields with `question_mode: progress_only`. A consumer can use those fields for its normal eligible check-in. `contextual_feedback` and `confirmed_narrative` opt into richer context while retaining the same delivery policy. [Phase 4A contract](phase-4a-narrative-intelligence.md#automatic-check-in-fallback)

Only dispatched operations write best-effort telemetry to `reading_system_events`, with action, outcome, public error code, status, duration and bridge version. The handler excludes headers, URLs, request bodies, note text, snapshots, and caller-supplied identifiers. The hosting or calling infrastructure can receive legacy URLs before the handler rejects them, so remove those URLs at the source. [Supabase invocation logging](https://supabase.com/docs/guides/functions/logging)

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
