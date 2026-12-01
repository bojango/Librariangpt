# Barcode scanning and edition accuracy

Generation 134 is the candidate for the barcode and edition accuracy update. The baseline is the deployed and physically accepted generation 133 on `2c07f04154cd6954a55b857f6cd428987a9481fa`. Phase 3E Proactive Librarian and Phase 4B Check-ins are active.

## Scanning workflows

**Menu → Scan ISBN** opens the continuous scanner. Start the rear camera or enter the printed ISBN. The scanner checks the ISBN checksum and looks for ISBN-10/13 equivalents in saved editions before going to Open Library and Google Books. It verifies an owned copy automatically when the local match and selected edition are clear. The status names the book and any edition fields updated. A different verified edition, an active reading edition change, conflicting verified pages, or a disputed provider match requires review. Cross-work or unresolved ISBN conflicts stop with a message so the reader can check the catalogue record.

For a matched book outside the owned library, choose **Add to Library**, **Add to Wishlist**, or **Skip**. A canonical work already on the Wishlist or Recommendations is reused. Library additions use the existing ownership, recommendation and enrichment paths. Wishlist additions retain non-owned status. A skipped or completed ISBN is suppressed for that scan session, including entry through an equivalent ISBN-10. **New scan session** clears the counts and duplicate list. Summary counts can overlap. An added book can also be verified or corrected. The session is scoped to the signed-in reader and browser tab. Reopening the scanner offers to resume an unfinished ISBN, including after reload where the browser retains its tab session.

**Book & edition details → Scan ISBN** targets the open work. The action is also in **Browse editions**. A matching ISBN verifies the selected physical edition and returns to the book. A wrong-work ISBN leaves the book as it was. An active-session edition change keeps the stored page and reading target. The reader then checks the printed page against the new copy and saves it through **Update progress**.

**Library → Library Accuracy** lists owned books. Filters show confirmed physical editions, ISBNs that need attention, unverified edition pages and reviewed narrative mapping. Scan or check pages from a row. Reviewed mapping describes evidence coverage for the selected edition and depends on separate research and review.

## Camera and browser compatibility

The scanner tests `BarcodeDetector.getSupportedFormats()` for `ean_13` before using native detection. A missing, partial or failing implementation falls back to the pinned ZXing-C++ reader, `zxing-wasm@3.1.8`. Standard Safari on iPhone does not reliably expose native `BarcodeDetector`; browser compatibility data records the Safari implementation behind an experimental preference. The WebKit path uses `getUserMedia` on a secure origin, an inline muted preview, a rear-facing preference and the same-origin WASM fallback. Sources: [browser compatibility data](https://github.com/mdn/browser-compat-data/blob/main/api/BarcodeDetector.json), [WebKit media capture](https://webkit.org/blog/7763/a-closer-look-into-webrtc/) and [ZXing WASM documentation](https://github.com/Sec-ant/zxing-wasm).

The browser samples the visible centre of the camera frame locally. The scanner module loads when opened. The decoder and its WASM load only when the native route is unavailable or fails. Camera frames stay in memory. Catalogue requests carry ISBN and edition metadata, and artwork validation fetches the image from its catalogue provider. Permission denial, missing camera support and provider outages all leave manual input or lookup retry available. Closing the dialog, navigating, hiding the page or leaving an interrupted capture stops the tracks. Foregrounding offers an explicit camera restart. The existing app shell stays offline-capable. The service worker caches the scanner assets when fetched. Catalogue lookup and saves require a connection.

## Cover audit and migration

The production Supabase audit on 1 December 2026 used aggregate, read-only queries against the work, edition and candidate tables and inspected the live views and triggers. No cover URLs were published in the audit. The counts below show the planned classification on that snapshot.

| Existing cover provenance | Works | Editions |
| --- | ---: | ---: |
| Manual upload | 12 | 12 |
| Manual selection or existing lock | 16 | 18 |
| Explicitly automatic | 18 | 21 |
| Uncertain, preserved | 61 | 699 |
| Missing | 29 | 373 |

The three cover stores are `books.cover_url_preferred`, `editions.cover_url` and `book_cover_candidates`. Twelve selected candidate rows were uploaded images. Candidate selection and a provider name by themselves could describe an earlier automatic refresh or a manual selection. The classifier therefore uses upload flags, explicit manual/automatic labels, existing locks and the existing automatic filename convention. The audit found ten other current display cover URLs that differ from the work’s preferred URL. The migration pins the visible uncertain artwork to its protected edition, retaining both existing URLs. It changes neither storage objects nor the cover images themselves.

Database triggers preserve uploaded, selected and uncertain cover URLs when enrichment, an ISBN scan, or an edition switch writes to either store. The existing manual picker and upload RPC label deliberate changes. Automatic covers can accept artwork tied to the exact ISBN after it loads successfully at useful dimensions. New automatic exact artwork carries its ISBN in edition provenance so generic refreshes cannot displace it. Work-level manual art remains visible while the reader moves between editions. **Edit cover → Reset to Automatic Cover** clears protected display artwork after the reader confirms, requests enrichment and retains archived candidates for reselection.

## Pages and narrative coordinates

| Field | Meaning |
| --- | --- |
| Edition pages | Bibliographic length for the edition. An exact catalogue match can fill a missing value. The reader can correct it or attest it using the physical copy. |
| Reading target | Final printed page the reader plans to read. It defaults to the edition length on a new read when available. The chosen value lives on the reading session and is mirrored in Library. |
| Current page | Printed page entered by the reader. It defines the current position for reading progress. |

For example, a 336-page edition can be complete at a 302-page reading target. The scanner, cover changes, edition page editor and edition switches leave existing session targets and completed records intact. Resuming a paused read uses its stored target. An established reading target is changed deliberately through reading progress. Historical rows and logs receive no backfill.

Phase 4A printed-page evidence requires a verified physical edition, a physical pagination attestation and consistent session and library coordinates. An ISBN confirmation or provider-supplied length supplies no physical pagination attestation. After switching an active session to another edition, a fresh printed-page submission clears the position hold. An explicit progress anchor, the published and still-current chapter evidence, reviewed boundaries, explicit section completion and the existing spoiler checks continue to govern what can be disclosed. The Check-in bridge payload and scheduled tasks keep their existing contracts. There is no automatic conversion of reading percentage into a narrative position.

The production audit found 24 edition-page verification flags. Twenty named catalogue providers and four recorded only `frontend`. The migration retains these flags for bibliographic accuracy and requires a separate reader attestation for the printed-page evidence path. An existing explicit section-completion path still uses the reviewed-section contract.

## Database and release safeguards

`20261201054430_barcode_edition_accuracy.sql` adds cover provenance, the legacy visible-cover pointer, exact automatic artwork’s ISBN, a printed-pagination attestation and an edition-switch position hold. It indexes normalized ISBNs without merging legacy records. The scanner RPCs are transactional and owner-scoped. Saving serializes by ISBN and rechecks the candidate before changing ownership or edition. Existing RLS applies. Library Accuracy uses an owner-checked private helper that returns a mapping-presence boolean without exposing chapter text or research evidence. The existing provider Edge Function is `book-search`; scanner requests return exact candidates separately so the caller can detect contradictory work matches. The Phase 4B worker and bridge have no deployment changes.

The migration has been exercised in disposable PostgreSQL through PGlite with the relevant deployed view and preceding repository functions. The cover audit counts are a dry-run estimate. A separately approved staging release should replay the migration against the full current schema and confirm the pre/post visible artwork diff, provider response shape, permissions and concurrent edition writes before production. Keep the current hosted `book-search` bundle, generation 133 Pages artifact and an export of affected schema definitions and book/edition cover fields before production approval. Store those private exports outside the repository.

### Deployment and rollback

1. With separate approval, validate the migration and `book-search` in staging with synthetic data and compare against production aggregate counts. Check authenticated-owner reads, anonymous/foreign denial, exact ISBN aliases, an owned switch with history, one protected upload, one unknown cover and an explicit cover reset. Set a short lock timeout for production DDL and keep the database changes transactional.
2. After staging and physical acceptance on a production-like HTTPS build, apply the approved migration, release `book-search` and then publish the matching Pages build. Keep the complete generation 134 artifact, including both scanner modules and the hashed WASM. Smoke-test basic book addition, signed-in boot, scanner lookup, NFC start/finish, Up Next and thematic journeys. Confirm the live Phase 3E and Phase 4B schedules remain active with their existing configuration.
3. To roll back the client, restore the last verified build and ship it under a fresh service-worker generation so cached clients receive the rollback. Restore the prior `book-search` bundle if needed. Keep the additive database columns and cover guards while diagnosing the issue. Removing them immediately could expose manual covers or re-enable legacy progress rewrites. For a database rollback, use the captured function/view definitions in a reviewed forward repair, reconcile scan-created rows with post-release user changes, and retain cover objects and completed history. Never restore an old whole-library snapshot over reads or cover edits made after release.

## Verification

- Generation 133 versus 134, cold same-host fixture loads with six measured runs per browser after warm-up. Median shell handoff was 327.5 → 334 ms in Chromium and 846.5 → 857 ms in iPhone-profile WebKit. Startup made zero scanner asset requests. The compiled app bundle was 445,401 → 447,806 bytes and 131,488 → 132,080 bytes gzip. These are local measurements with synthetic data.
- The full browser regression run passed 349 tests with one existing desktop skip for a mobile-only navigation check. All 18 focused follow-up browser checks and all 496 unit and database tests passed. Runtime architecture and Edge Function build checks passed.
- The scanner’s fallback URI is on the application origin. The tests use synthetic camera frames to exercise real EAN-13 decoding and mock the native route to verify capability selection.
- Mobile fixture screenshots: [continuous scanner](images/barcode/continuous-scanner.png), [matched Wishlist edition](images/barcode/wishlist-match.png), [active reading edition prompt](images/barcode/edition-conflict.png), [Library Accuracy](images/barcode/library-accuracy.png).

## Physical iPhone acceptance checklist

- [ ] Open the HTTPS preview in iPhone Safari and from a fresh Home Screen installation. Record the iPhone model, iOS version and app generation. Grant camera access, check that the rear camera is used, then test denial and recovery from Settings.
- [ ] Scan several real ISBN-13 covers, including glare and a five-digit add-on. Confirm one-handed reach, visible success, no repeat writes while holding the same book in frame, and continuous operation. Enter a known ISBN-10 with `X` and an invalid ISBN-13.
- [ ] Test owned exact and alternate editions, a Wishlist or Recommendation match, a wrong-work ISBN, and an unmatched lookup. Check add, wishlist and skip in one session. Background, lock and resume the phone. Close while permission is pending and confirm the camera indicator turns off.
- [ ] Verify a manual upload, manual catalogue choice and uncertain existing cover across a scan, an edition switch and a refresh. Reset one designated fixture cover and verify an exact automatic result or graceful missing-artwork state. Test the previous cover can still be selected.
- [ ] Confirm independent edition pages and a shorter reading target, then switch an active edition and re-enter the printed page. Check the spoiler boundary before and after fresh reading evidence. Confirm a completed session and its rating remain intact.
- [ ] Repeat an NFC start, finish and progress save from the installed app. Confirm Up Next and the current thematic journey display. Go offline after an online boot, reopen the app and return to the scanner to check cached assets and a recoverable lookup failure.
