# Reading Room roadmap

Supabase is the canonical source for the library, reading activity, editions, preferences and derived records. Reading Room’s installed iPhone PWA and its NFC bookmark are the primary reading surfaces. Each phase must preserve verified copy data, historical reads and NFC recovery.

| Phase | Status | Scope and dependencies |
| --- | --- | --- |
| 1. Final physical acceptance | Signed off on 29 November 2026. Generation 129 deployed. | The owner successfully tested physical iPhone NFC start, finish and progress. See the [Phase 1 audit](phase-1-stability-audit.md#physical-iphone-acceptance). |
| 3A. Architecture and foundations | Live at generation 130. | Establish shared context evidence and decision contracts. See the [Phase 3 architecture](phase-3-librarian-intelligence.md). |
| 3B. Contextual Up Next | Live. Initial connector publication succeeded. | Bounded planning snapshot, version-checked publication, persisted suggestions, manual controls and deterministic fallback. See the [Phase 3B contracts and ChatGPT handoff](phase-3-librarian-intelligence.md#phase-3b-handoff-contextual-up-next). |
| 3C. Dynamic recommendations | Live. Initial connector assessments succeeded. | Preserve original predictions and session-linked outcomes. Reassess selectively and show current relevance alongside long-term compatibility. See the [Phase 3C connector and rollout handoff](recommendation-assessments.md). |
| 3D. Thematic reading paths | Live. Initial connector publication and generation 130 iPhone acceptance passed. | Curate cross-author journeys in Collections, preserve reader decisions and show approved paths on Home. See the [thematic path contract](thematic-reading-paths.md). |
| 3E. Proactive Librarian and continuous reading journeys | Live. Journey polish physically accepted and the automation is active. | Discover books from reader evidence, extend journeys, enforce sourced reading order and show the focused timeline on Home. See the [Phase 3E release runbook](phase-3e-release-readiness.md). |
| 4A. Narrative and chapter intelligence | Generation 133 deployed and physically accepted. | Edition evidence, explicit completed-section confirmation, bounded research, automatic Check-in fallback and links to existing qualitative feedback. See the [release runbook](phase-4a-release-runbook.md), [integration handoff](phase-4a-narrative-intelligence.md) and [owned-unread audit](phase-4a-owned-unread-coverage.md). |
| 4B. Reading Check-ins and Librarian Notes | Live. The Check-in automation is active. | Use the Phase 4A narrative boundary and reading-session state for Check-ins, reader reactions and contextual notes. |
| 4C. Barcode scanner and edition accuracy | Generation 134 candidate in development. Physical iPhone acceptance and release approval pending. | Continuous ISBN scanning, physical-copy and page verification, protected cover provenance, independent narrative coordinates and Library Accuracy. See the [scanner and edition accuracy runbook](barcode-edition-accuracy.md). |
| 2. Private application usage analytics | Deferred | Agree on private collection, event definitions and retention. Measure startup, navigation and workflow completion. Keep diagnostic Test Mode distinct from ongoing usage measurement. |
| 5. Book discovery and collection intelligence | Planned | Broaden source coverage, identification, catalogue provenance and the general assessment backlog after the focused Phase 3E discovery workflow. |
| 6. Historical statistics and reading insights | Planned | Depends on stable lifecycle/page definitions from Phase 1 and the agreed analytics and context models from earlier phases. Refine History, Home, quotes and reading insights. |

Changes to production, existing automations and historical queue locks require separate approval.
