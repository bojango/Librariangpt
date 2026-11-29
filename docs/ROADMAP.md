# Reading Room roadmap

Supabase is the canonical source for the library, reading activity, editions, preferences and derived records. Reading Room’s installed iPhone PWA and its NFC bookmark are the primary reading surfaces. Each phase must preserve verified copy data, historical reads and NFC recovery.

| Phase | Status | Scope and dependencies |
| --- | --- | --- |
| 1. Stability and bug audit | Implementation and audit submitted for review. Production rollout and native iPhone acceptance are open. | Confirm defects with fixtures or read-only production evidence. Restore reliability across startup, progress, metadata, queue state and release packaging. See the [Phase 1 audit](phase-1-stability-audit.md). |
| 2. Private application usage analytics | Planned | After the Phase 1 release establishes a stable baseline, agree on private collection, event definitions and retention. Measure startup, navigation and workflow completion. Keep diagnostic Test Mode distinct from ongoing usage measurement. |
| 3. Librarian intelligence and contextual planning | Planned | Depends on the Phase 1 planner contract and reliable source data. Use Phase 2 evidence where it helps prioritisation. Improve contextual Up Next, dynamic recommendations, scoring explanations and thematic reading paths. |
| 4. Story-aware check-ins and Librarian Notes | Planned | Depends on reliable progress, edition and chapter identity from Phase 1 and the evidence model agreed in Phase 3. Improve spoiler-aware notes, automation and meaningful check-ins. |
| 5. Book discovery and collection intelligence | Planned | Depends on Phase 1 worker operability and relevant Phase 3 recommendation improvements. Improve source coverage, identification, catalogue provenance and the assessment backlog. |
| 6. Historical statistics and reading insights | Planned | Depends on stable lifecycle/page definitions from Phase 1 and the agreed analytics and context models from earlier phases. Refine History, Home, quotes and reading insights. |

Phase 1’s close-out requires review of the proposed database changes, isolated hosted acceptance and approval for any production release. A pull request review does not authorise deployment, production data repair, automation changes or the start of another phase.
