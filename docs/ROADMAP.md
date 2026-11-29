# Reading Room roadmap

Supabase is the canonical source for the library, reading activity, editions, preferences and derived records. Reading Room’s installed iPhone PWA and its NFC bookmark are the primary reading surfaces. Each phase must preserve verified copy data, historical reads and NFC recovery.

| Phase | Status | Scope and dependencies |
| --- | --- | --- |
| 1. Final physical acceptance | Generation 129 deployed. Physical iPhone and NFC acceptance pending. | Complete the physical workflow checklist and record the device, release and outcome. See the [Phase 1 audit](phase-1-stability-audit.md#physical-iphone-acceptance). |
| 3A. Architecture and foundations | Implemented and independently reviewed. Hosted staging and rollout pending. | Establish shared context evidence, decision contracts and implementation handoffs. See the [Phase 3 architecture](phase-3-librarian-intelligence.md). |
| 3B. Contextual Up Next | Implemented and independently reviewed in draft PR #30. Hosted staging and rollout pending. | Bounded planning snapshot, version-checked publication, persisted suggestions, manual controls and deterministic fallback. See the [Phase 3B contracts and ChatGPT handoff](phase-3-librarian-intelligence.md#phase-3b-handoff-contextual-up-next). |
| 3C. Dynamic recommendations | Implemented in draft PR #30. Hosted staging and rollout pending. | Preserve original predictions and session-linked outcomes. Reassess selectively and show current relevance alongside long-term compatibility. See the [Phase 3C connector and rollout handoff](recommendation-assessments.md). |
| 3D. Thematic reading paths | Implemented in draft PR #30. Consolidated Phase 3 review and hosted staging pending. | Curate cross-author journeys in Collections, preserve reader decisions and show approved paths on Home. Feed current compatibility assessments into future Up Next planning. See the [Phase 3D contract and integration handoff](thematic-reading-paths.md). |
| 4A. Narrative and chapter intelligence | Planned | Build on edition-specific chapter mapping and the Phase 3 evidence model. Establish verified narrative milestones and spoiler boundaries. |
| 4B. Reading Check-ins and Librarian Notes | Planned | Use the Phase 4A narrative boundary and reliable reading-session state to trigger meaningful check-ins, retain reader reactions and write contextual notes. |
| 2. Private application usage analytics | Deferred | Agree on private collection, event definitions and retention. Measure startup, navigation and workflow completion. Keep diagnostic Test Mode distinct from ongoing usage measurement. |
| 5. Book discovery and collection intelligence | Planned | Depends on Phase 1 worker operability and relevant Phase 3 recommendation improvements. Improve source coverage, identification, catalogue provenance and the assessment backlog. |
| 6. Historical statistics and reading insights | Planned | Depends on stable lifecycle/page definitions from Phase 1 and the agreed analytics and context models from earlier phases. Refine History, Home, quotes and reading insights. |

Phase 3 and 4 design and development can proceed while physical acceptance is pending. Changes to production, existing automations and historical queue locks require separate approval.
