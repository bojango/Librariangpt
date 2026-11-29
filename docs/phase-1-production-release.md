# Reading Room Phase 1 production release

**Status — deployed, awaiting physical iPhone acceptance.** The owner approved the cutover and accepted the residual risks associated with the unavailable hosted test environment. Phase 1 stays open until the owner confirms the device check.

29 November 2026. [PR #29](https://github.com/bojango/Librariangpt/pull/29) was squash-merged at [`ec13f2f3`](https://github.com/bojango/Librariangpt/commit/ec13f2f3e7a804da0634f7cfd13d2237d874426b). Its tree matches reviewed head `ad12a7cc2c7817db21a9aaccbe60e0deb7b5dbd8`. [The exact Pages workflow run](https://github.com/bojango/Librariangpt/actions/runs/46259227411) succeeded.

| Check | Verified result |
| --- | --- |
| Final backup | Read-only, TLS-verified dump captured at 11:48 UTC. The private archive is 7,364,200 bytes with SHA-256 `a7065af8bb6931fc0a4cc735e42b4f143451e52b0005d35cb39359b68d8d9d28`. Restored all 99 application-scope table counts, totalling 22,772 rows, and validated application foreign keys. Managed auxiliary schemas and Storage object bytes were outside the restore rehearsal. |
| Baseline | Production schema and 18 Edge Function versions and JWT settings matched the prior audit. The six generation 128 Pages assets matched before cutover. |
| Database | Applied only `20261129092003` and `20261129092316` in one transaction before marking the PR ready. Both registry entries match the migration source in the released tree. The legacy view, grants, cover URL/source/verification/lock projections, and existing progress RPCs were preserved. The reading-history and queue snapshots matched before and after Pages deployment, including seven locked entries out of eight. The final check passed at 11:54 UTC. |
| Hosted API | The new view column returned HTTP 200 for the service-role GET and anonymous access was denied. The hosted RPC resolved the new signature and denied execution to the service role with `42501`. A read-only owner-role SQL check verified authenticated access and the new RPC grant. Auth settings returned 200. An existing locked public cover returned 200 with an image MIME type. Both NFC endpoints returned 405 to GET before entering any reading action. |
| Published PWA | Ten live shell and widget assets matched the released tree. The old audit path returned 404 on Pages. Signed-out Chromium and iPhone-profile WebKit each installed and used shell generation 129, cached 21 shell entries, rendered both themes without horizontal overflow, and reached the widget connect screen. |

Production smoke checks used reads and permission-denial probes. They created no reading records. Full authenticated browser sign-in and physical NFC handoff remain outside these checks. The [release runbook](phase-1-release-readiness.md) records the rollback sequence.

## Physical iPhone acceptance

- [ ] Open Reading Room from the Home Screen after fully closing it, then background and reopen it. Confirm Home, the navigation dock, and your current book load normally in both themes.
- [ ] Open your current book and a book with a locked cover. Confirm the expected cover, reading length and progress.
- [ ] During your next genuine reading session, start the NFC timer, lock or background the phone, then end the timer with the bookmark. Confirm the same session and start time appear on the finish screen.
- [ ] Save your actual page once. Confirm the correct progress and one corresponding update in Activity. If the finish is interrupted by connectivity or sign-in, reconnect or sign in again and confirm it resumes before saving.

Record the iPhone model and iOS version when confirming the result. Use the [isolated-device checklist](phase-1-stability-audit.md#physical-iphone-acceptance) for deliberately invalid pages or Test timers on an approved test environment.
