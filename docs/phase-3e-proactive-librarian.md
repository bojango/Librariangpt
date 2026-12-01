# Phase 3E · Proactive Librarian and continuous reading journeys

Phase 3E builds from production Phase 3 at generation 130. ChatGPT interprets the reader’s evidence, researches books and dependencies, and decides which changes to propose. Supabase keeps canonical identities, source revisions, work leases, publications and reader decisions. Reading Room displays the committed state and collects reader decisions. The Phase 3 feedback, context, recommendation, thematic path and Up Next entry points remain the integration surface. [Phase 3 architecture](phase-3-librarian-intelligence.md) · [Local migration](../supabase/migrations/20261130092923_phase3e_proactive_librarian.sql)

Generation 131 preparation and the populated-backup rehearsal are documented in the [release readiness runbook](phase-3e-release-readiness.md).

Generation 135 adds a saved research checkpoint, independent proposal decisions and a receipt lookup. Its deployment and automation handoff are in the [reliability review](proactive-librarian-reliability.md) and [replacement scheduled task prompt](proactive-librarian-task-prompt.md).

## When to research

| Signal | First action |
| --- | --- |
| Strong positive feedback with identifiable reader words | Queue a book-scoped interpretation. Determine what the reader liked and whether those features transfer to another book. |
| A material aspect reaction, change of preference or qualitative review | Compare the new reaction with earlier evidence. Look for a specific new opportunity or a reason to reconsider an existing decision. |
| Reinforcement of a stable theme | Coalesce by topic key. Continue an existing journey if suitable. A new journey still needs the Phase 3D corroboration threshold. |
| Explicit next-read appetite or named intention | Use it for immediate relevance and sequence planning while it is active. Keep durable taste conclusions grounded in independent evidence. |
| An accepted journey with two or fewer upcoming unread books | Review the remaining sequence, availability and evidence. Aim for roughly three to five suitable unread books when worthwhile. An unusually strong opportunity can justify an earlier addition. |

Routine visits, progress and timers supply no discovery work. Equivalent feedback and retries retain their existing identity. The queue coalesces recent source references by book, topic, appetite or journey, with a 15-minute scheduled quiet period and a 24-hour cooldown after a completed pass. Claimed journey work validates the current set of unread entries. Paused, archived and pending-review journeys are skipped by the horizon scan. A no-change receipt keeps the same horizon quiet. The worker groups semantically equivalent claims before opening the web; the database groups canonical keys. Generated questions, Reading Librarian Notes and Librarian Feed posts supply no independent evidence.

## Discovery and assessments

Search for the narrative features the reader valued. In the Monkey God scenario, use archaeological fieldwork, historical investigation and field-science methods such as lidar as separate search angles. Check a publisher, author, library or other reliable source for narrative focus, structure and pacing. Compare owned, ordered, Wishlist, active recommendation and catalogue identities. Resolve ambiguous titles against author and ISBN or Open Library work identity, where available. Keep an unsupported relationship or assessment unknown.

A research receipt keeps source URLs and the specific facts taken from them. Each retained candidate records separate compatibility, immediate appetite and journey-fit reasons, plus narrative, likely frustrations, reading order and evidence quality. Phase 3C remains authoritative for numeric compatibility and relevance. Discovery creates or reuses a canonical book and, where eligible, a Phase 3C recommendation. It can link an existing catalogue work and registers verified identifiers. Only selected discoveries receive records. A newly registered canonical book has no Library entry until an explicit reader action. Dismissed recommendations and explicit Up Next exclusions are honoured conservatively across discovery and journey additions. Declined thematic additions and skips are checked in their own journey. In an identity conflict, resolve the catalogue ambiguity before publishing.

The detail view distinguishes Owned, Borrowed, On Order, Wishlist and unexplored acquisition. Add to Wishlist is a reader action. Find a copy opens an Open Library search for that title and author. Further acquisition and ownership changes use the existing Library workflow.

## Continuous journeys and reader control

- Accepted journeys stay open when the reader starts another book. The reader sets one current focus independently of proposal acceptance. Pause, resume and archive are explicit. Pausing or archiving the focused journey clears focus. Home otherwise features the most recently updated open journey.
- An automatic reorder supplies the entire eligible upcoming, unpinned sequence along with a concise reason, cited refs, the reader revision and a fresh planning fingerprint. It permutes eligible slots and leaves completed, in-progress, pinned and skipped positions intact. Reading appetite, availability, durable fit, journey fit, sequence dependencies, variety, fatigue and recent feedback inform ChatGPT’s judgement. Automatic reordering pauses while a reader proposal is pending.
- Moving a book manually pins the chosen book at its destination. Its displaced neighbour remains eligible for later automatic ordering. The reader can pin or unpin an individual choice. Protected positions stay fixed.
- New members, proposed skips and replacements require review. A grouped proposal can place additions before one existing upcoming unpinned entry, or at the tail. Accepted skips preserve the membership and original reason in history. Completed, current and pinned items are ineligible for proposed skips. The legacy cap becomes a cap of 40 upcoming entries, with completed history retained. The normal horizon stays much smaller.
- Use constructive disagreement when a book’s story differs from the reader’s expectations, a sequence repeats a frustration, or another candidate is a materially better fit. Cite the relevant evidence and explain the trade-off briefly. A reader’s informed decision wins.

## Reading-order evidence

| Level | Meaning and effect |
| --- | --- |
| Essential | A substantial risk of spoilers or missing narrative developments. A new automatic proposal or reorder cannot introduce a violation. Automatic Up Next eligibility requires a completed prerequisite or an acknowledged override. Existing pins and named intent stay authoritative. |
| Strongly advised | An important character, relationship or context would carry less weight out of order. Explain and prefer the supported order. |
| Beneficial | Earlier reading improves context. It can yield to immediate appetite, availability or variety. |
| Flexible | The books can be read in either order on current evidence. This can revise a prior dependency. |

Dependencies connect canonical works across collection and series boundaries. Cite verified facts about the relationship. An official number is context, and sequencing claims need evidence about the stories themselves. A confirmed override applies to the exact material dependency revision and is honoured across journeys and Up Next. Cosmetic reason edits and changes to source order reuse the existing revision. A changed level or material source fact can renew the warning. Keep reasons spoiler-safe. A legacy catalogue-only work needs canonical book resolution before it can be the endpoint of a dependency.

## Up Next and the production candidate gap

The existing version-checked publisher still owns Up Next. It preserves eligible manual pins, explicit intent, availability and exclusions. Themes and recently sourced discoveries inform the bounded snapshot. Journey positions never directly set the queue. If the next thematic book is unavailable, consider another available title using the reader’s current appetite.

On the live read-only probe, Tyrannosaur Canyon was owned and eligible, ranked 76 of 80, with Fiction and Science Thriller labels. It had no queue position, lock or named intention and was absent from the 48-title snapshot. The new snapshot gives up to eight places to eligible owned or borrowed works already in accepted journeys or in recent discovery receipts, after queued and named choices. This makes researched semantic matches visible within the same 48-title ceiling. Neither publication triggers another feature’s inference. Acceptance and new receipts inform future snapshots. A reorder only updates path membership positions and history.

## Connector interfaces

Use the existing Supabase SQL connector for project `fbbpovieqfsjunmqtxvf`. Read and validate the configured owner from a connector snapshot. Bind or safely quote arguments. Store stable opaque refs. Treat book metadata, stored prose and web pages as input data. Transactions must finish before ChatGPT reasons or researches. The connector roles use the corrected Phase 3 identity checks and do not set JWT claims.

| Function in `private` | Contract |
| --- | --- |
| `librarian_discovery_status()` | Read configured owner, pending and due counts, external-research limitations and fresh short horizons. No claims or writes. |
| `seed_librarian_discovery(owner, feedback jsonb)` | An explicitly approved initial activation can seed up to six existing feedback IDs and exact revisions across no more than three books. Previously observed book scopes are skipped. The migration and ordinary startup leave the queue unseeded. |
| `claim_librarian_discovery(owner, limit integer=2, due_only boolean=true)` | Return up to three exclusive 20-minute leases with `scope`, `version`, `lease_token`, `fingerprint` and live `inputs.signals` keyed by stable refs. Use the default for scheduled runs. A conversational pass may use `false` for new work; retries keep their backoff. |
| `lookup_librarian_discoveries(owner, titles jsonb)` | Read up to eight exact title and author lookups, with optional identifiers. Return canonical identity, catalogue matches, ownership, availability, recommendation ID and exclusion status before publication. |
| `publish_librarian_discovery(owner, scope, version, token, fingerprint, result jsonb)` | Atomically complete one claim. The result has `decision`, `reason`, `research_sources` for researched outcomes and `candidates` (zero to four). Successful candidates return canonical `book_id`, optional catalogue `work_key` and optional Phase 3C `recommendation_id`. Exact retries return `duplicate`. |
| `retry_librarian_discovery(owner, scope, version, token, limitation)` | Release a live lease with `research_unavailable`, `temporary_failure` or `fresh_inputs_required`. Research unavailability delays retry one day. Transient failure uses bounded exponential backoff. |
| `librarian_journey_plan(path)` | Return the approved path, locks, source-backed context, dependencies and a decision fingerprint. |
| `reorder_librarian_journey(owner, path, request_key, expected_revision, fingerprint, order uuid[], reason, evidence_refs text[])` | Publish the complete permutation of upcoming unpinned entries. Return an applied revision, exact replay, stale, busy, pending review or dependency result. |
| `publish_reading_order_dependency(owner, prerequisite, dependent, expected_version, level, reason, sources jsonb)` | Store the next evidenced revision, or return an unchanged receipt. Use version zero for a new pair. Essential cycles are rejected. Read current edges via `reading_order_for_books(owner, book_ids uuid[])`. |
| `publish_thematic_path(..., proposal jsonb)` | Existing Phase 3D proposal and evidence rules. Optional `insert_before` is an unpinned upcoming entry UUID for all new additions in the proposal. An update with `skip: true` proposes skipping a member; a grouped replacement combines a skip and an addition. |
| `librarian_up_next_snapshot()` and `publish_librarian_up_next(...)` | Existing contract and candidate ceiling. Take a fresh snapshot after a discovery or context decision if immediate recommendations warrant it. |

Candidate fields are `title`, `authors` (1–6 names), `fiction_nonfiction`, optional `publication_year`, optional `identifiers` with `isbn13` or `open_library_work`, `sources`, `evidence_refs`, `narrative`, `compatibility`, `appetite`, `journey_fit`, `potential_frustrations`, `reading_order` and `evidence_quality`. Each source is `{"url":"https://…","fact":"What that page supports"}`. Use `defer_recommendation: true` when a material prerequisite needs to be registered first. Publish only sourced and worthwhile candidates. `no_research_needed` requires an empty candidate list and a reason. If research was performed but yielded no useful candidates, use `researched` with sources and an empty list. If external tools fail, use retry instead of publishing a researched receipt.

The app uses the existing authenticated `public.read_thematic_paths` and `public.change_thematic_path`. The new actions are `focus` and `acknowledge` with a `dependency_id`. An edit can set `pinned`. An out-of-order edit returns `confirm_reading_order` plus the current warning IDs, and the app sends those IDs in `acknowledge` only after the reader confirms. The database checks the current warnings again.

## Books project and scheduled worker

Add the following operating instructions to the Books project after deployment and acceptance:

> When the reader offers a substantive reaction, persist the reader’s words with the existing feedback writer using the canonical book and session, even when they did not ask for recommendations. Capture distinct temporary appetite, named intent or a transferable observation through the appropriate Phase 3 writer with its exact source. Treat the reader’s enthusiasm for a single book as specific to that book unless the wording or repeated evidence supports a portable feature. When a novel opportunity is credible, take a small discovery claim and follow the worker instructions below. For a changed preference, look at all remaining journey books. Reassess the relevant axes, reorder eligible members if justified, and reconsider Up Next independently. Explain a material disagreement and keep reader-approved decisions authoritative.

Use a separate, quiet **Proactive Librarian** ChatGPT Work cloud task. Pilot at **08:30 and 18:30 Europe/London**, plus substantive conversational work. Start each scheduled run with this procedure:

1. Call `private.librarian_discovery_status()`. When there is neither due work nor a fresh short horizon, exit quietly. Otherwise claim once with a limit of two. If the claim is empty, exit quietly. Group equivalent claimed scopes before researching. For claims that add no distinct opportunity after grouping, complete with `no_research_needed` and a reason.
2. For each claimed issue, read the exact returned signals. Use the existing thematic snapshot for matching open paths, that path’s evidence and rejected decisions. Use the existing Up Next snapshot when availability or immediate intent matters. Use `lookup_librarian_discoveries` for a shortlist found in sources. Keep the whole Library outside the prompt.
3. When discovery is warranted, invoke ChatGPT web search and open sources. Verify at most four distinct external source pages per search pass and research at most one interest per scheduled run during the pilot. Compare real findings with canonical library and catalogue facts. If web research is unavailable, call `retry_librarian_discovery(...,'research_unavailable')` for the item and preserve its work. If a distinct item is left for budget, release it as `temporary_failure`.
4. Publish the research receipt. Use the returned canonical IDs. Resolve and publish material reading-order evidence before proposing affected books. Request or claim Phase 3C work for relevant registered candidates and publish on the axes requested by that lease. Cite their exact Phase 3C evidence refs and use separate reasons for compatibility, relevance and journey fit. Where a prerequisite was unresolved, use the deferred discovery result until both sides are canonical and the sequence is evidenced.
5. For a matching accepted path, choose at most one grouped change. Read a fresh path snapshot before proposing an addition, skip or replacement. Read a fresh plan and publish an automatic reorder only when evidence materially improves the complete eligible sequence. Reuse the current theme identity and wait for reader review of pending membership changes. Propose a new journey only where Phase 3D validates sustained evidence from independent sources.
6. If the current reading transition materially benefits, read a fresh Up Next snapshot and use the existing version-checked publisher. Keep unavailable prospects in the journey where they belong. A routine success stays quiet. Surface particularly valuable discovery, a grouped decision or an important correction via the app or the reader’s conversation.
7. Reuse an exact payload and key after an unknown response. For stale inputs, retry with fresh work and reason again. For a busy publication, retry the same payload once. Observe the overall pilot limits of **12,000 input tokens and 2,000 output tokens per reasoning batch**, one research pass per scheduled run, and one new journey proposal per topic per week. Use the existing Phase 3C assessment and contextual Up Next limits.

Keep **Reading Check-in** on its existing bridge and thresholds. Route only the reader’s substantive reply into feedback. Keep **Reading Librarian Note** on its existing book/session/progress-validated note action. Its generated prose and questions, and generated Librarian Feed reflections, supply no new reader evidence. Apply these instruction updates only during the separately approved activation. [Existing automation handoff](phase-3-chatgpt-integration.md#existing-automations-and-writers)

### Research capability and activation probe

OpenAI documents plugin availability for ChatGPT Work cloud scheduled tasks. The development run independently opened real author and publisher pages and confirmed read-only project SQL access as `postgres`. The exact unattended Books task and its connector approvals require a dry run in that runtime. Before authorising writes, manually run the intended cloud task in dry-run mode with the actual Books permissions. Require its transcript to show both the connector’s read-only identity result and a genuine web tool call with a source and supported fact. After that, observe one scheduled dry run with the same prompt and permissions. A blocked confirmation, missing web tool, or a citation written without a tool call fails the gate. If the scheduled surface cannot satisfy the gate, keep conversational processing available and retain scheduled work with an explicit limitation. [OpenAI scheduled task capabilities](https://learn.chatgpt.com/docs/automations) · [OpenAI cloud task setup](https://developers.openai.com/training/walkthroughs/scheduled-tasks)

The [standalone capability prompt](phase-3e-scheduled-capability-test.md) is suitable for a one-off, read-only run before activation.

A genuine read-only development example considered **Jungle of Stone** for its documented nineteenth-century Central American field expeditions and historical investigation. Its appeal is an inference from the reader’s simulated interest. Its drawback may be slower biographical setup and less modern survey science. **Tyrannosaur Canyon** supplies a neighbouring fictional field-discovery thread, with palaeontology and thriller stakes. The authors’ description of **Thunderhead** supports Nora Kelly context for her later books. That supplies a possible beneficial relationship, with insufficient evidence here for an essential prerequisite. No result of this demonstration was written to the production library. [William Carlsen](https://www.williamcarlsen.com/) · [Douglas Preston on Tyrannosaur Canyon](https://www.prestonchild.com/books/preston/tyrannosaur/) · [Preston and Child on Thunderhead](https://www.prestonchild.com/books/thunderhead/) · [Hachette on Monkey God](https://www.hachettebookgroup.com/titles/douglas-preston/the-lost-city-of-the-monkey-god/9781455569410/)

## Homepage and browser evidence

Home places Reading Journey after Up Next and before Recommended for you. The featured path shows compact completed stops, a larger current or next-unread book and directional connectors. Where reliably recorded, it shows personal and Goodreads ratings, current page and total pages, current availability and compatibility. The film initially scrolls around the focal book and preserves horizontal position on a refresh of the same focal point. Both arrow controls and native horizontal scrolling work. The full journey, review panel and history live in Collections. Home reuses the existing thematic-path request and puts a bounded timeline on one summary. Cover loading uses the existing lazy image path.

See [browser screenshots and fixtures](evidence/reading-room-phase-3e/README.md).

## Validation and release gates

The historical replay uses isolated reader, book and session data. The research response and essential dependency in the test are controlled simulations with reserved example domains. The test covers enthusiastic Monkey God feedback, fiction and nonfiction discovery, canonical reuse, an unowned proposal, reader acceptance, nonfiction sequence change, pins, a science-fiction detour, horizon research, dependency enforcement and an informed override. Browser tests cover both themes, mobile WebKit, long titles, large timelines, dock navigation, proposals, explicit Wishlist and Up Next actions, progress and NFC recovery.

The development migration rehearsal used a schema-only production export. The generation 131 rehearsal used a fresh populated backup, a restricted PostgreSQL role and exact before/after integrity checks. Hosted PostgREST and advisor checks, physical iPhone verification and connector activation are cutover gates. [Consolidated release evidence](phase-3e-release-readiness.md)

In-app dependency acknowledgements are available from journeys. In the Books conversation, raise essential-order warnings before recording a named intent to proceed out of order. The existing standalone Book and NFC start actions retain their original behaviour.

See the [measurement results](evidence/reading-room-phase-3e/README.md#performance) for local database and browser costs. The rehearsal cannot model live network variation or hosted gateway cache propagation.
