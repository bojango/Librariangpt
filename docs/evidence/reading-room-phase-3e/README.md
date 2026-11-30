# Phase 3E browser and database evidence

The captures show the application running in Chromium and iPhone WebKit with an isolated API fixture. Book covers are public artwork. Reading progress, ratings, recommendations, dependency warnings and reader decisions are fixture values. The detail screenshots show the upper portion of the full page.

| Theme | Home on desktop | Home on iPhone | Journey detail on iPhone |
| --- | --- | --- | --- |
| Reading Room | [Timeline](home-reading-room-desktop.png) | [Timeline](home-reading-room-iphone.png) | [Review and reading order](detail-reading-room-iphone.png) |
| Terminal | [Timeline](home-terminal-desktop.png) | [Timeline](home-terminal-iphone.png) | [Review and reading order](detail-terminal-iphone.png) |

## Test runs

- **490 unit and database checks passed**, including the isolated historical journey replay. The replay used controlled research and a simulated essential dependency. [Database fixture](../../../tests/unit/thematic-paths-database.test.js)
- **104 targeted browser checks passed** across Chromium and iPhone WebKit. They include journey and dock navigation, both themes, long titles, horizontal scrolling, a reader-confirmed override, independent Up Next, auth, progress, edition context and NFC recovery. The final capture pass reran the four journey browser cases successfully. [Browser fixture](../../../tests/e2e/next-read-planner.spec.js)
- The app build and runtime architecture check passed.
- The 30 November schema-only export contained deployed Phase 3. The production export SHA-256 was `24c153dd3b5a71b7053c4b62643689053852b20f01c8a5bb0c9aa17ab1a2e6a6`. The schema was restored into a clean PostgreSQL 17 cluster. The migration was rolled back and reapplied successfully under a non-superuser role with neither JWT SET privilege. The commit rehearsal took **119 ms**. Owner and foreign-role probes passed. All six sampled connector interfaces excluded API roles and all five added private tables had RLS. [Native verifier](../../../scripts/verify-phase-three-postgres.mjs)

## Performance

The PostgreSQL comparison uses seven isolated `EXPLAIN ANALYZE` runs against a stress fixture with one 40-entry journey, 12 completed books and one active book. It measures database execution and excludes network and cover delivery.

| Database operation | Median | Maximum |
| --- | ---: | ---: |
| Summary without a timeline | 48.2 ms | 52.8 ms |
| Home summary with a timeline | 65.0 ms | 68.6 ms |
| Full journey detail | 81.0 ms | 103.5 ms |
| Discovery status poll | 24.7 ms | 25.8 ms |

The median database increase was **16.9 ms** on the stress fixture. The Home response was 14,149 uncompressed bytes with 25 timeline stops. Home made one existing thematic-path request. It added zero RPCs and invoked zero research or planning tools.

Browser layout timings use 15 interleaved comparisons of the same mocked Home with and without the 15-stop timeline, forcing layout and excluding image IO. This is a Windows development host with mobile WebKit emulation.

| Browser and theme | Without timeline | With timeline | Median paired increase |
| --- | ---: | ---: | ---: |
| Chromium · Reading Room | 11.8 ms | 19.6 ms | 9 ms |
| Chromium · Terminal | 14.4 ms | 19.7 ms | 8 ms |
| iPhone WebKit · Reading Room | 13 ms | 28 ms | 13 ms |
| iPhone WebKit · Terminal | 16 ms | 29 ms | 13 ms |

Set `READING_ROOM_MEASURE_JOURNEY=1` during the browser spec to reproduce the layout measurement. Optional covers can be staged in `output/phase3e-covers`; the test also runs with Reading Room’s fallback covers. Physical iPhone and production-network performance remain release checks.
