# Reading Room loading performance

Generation 137 starts the router after establishing the browser's authenticated session. It restores eligible snapshots for that account, then reads the compact library list, confirmed sections, committed Up Next queue, and journey summaries. NFC recovery starts at the same point and still respects explicit routes and account changes. Preferences, recommendations, and planner reconciliation can finish after Home becomes usable. The collection catalogue loads on collection routes, signed avatars load on Profile, and reading history and time load on their respective tabs. Edition browsing fetches its own records when opened.

## Generation 136 evidence

The December 1 standalone iPhone trace contained 731 Supabase events. The two launches recorded 3,849 and 3,510 ms from the navigation clock to the application completion event. The library snapshot took 2,505 and 2,182 ms. Supabase session restoration took 0–1 ms after application initialisation began. The preference wait took approximately 942–973 ms before snapshot dispatch. NFC recovery accounted for approximately 218–231 ms after the snapshot. Generation 136 recreated 52 image elements on each return to Home. Its Home DOM render took 25–32 ms on return, and the slowest cover completion record was 3,346 ms. Those completion events do not establish when content first became visible. The reported ten-second launch was absent from this trace.

Read-only production statistics showed a 622 ms weighted mean and 6,022 ms maximum for the Up Next refresh RPC across 473 observed calls. The existing client waited for it before reading the committed queue. It also ran independent collection reads in sequential waves and signed the avatar after the snapshot. The compact library plan under the reader's database role processed 94 rows in 45 ms of execution time in a single probe. Projecting the fields used by list and Home screens reduced the database-serialised library result from 270,349 to 96,774 bytes, a 64% reduction before HTTP compression. These observations supported changing request ordering and payloads without a database release.

## Cache and consistency

The presentation cache uses bounded browser local storage so the compact Home snapshot can be read immediately after session restoration. Its version is independent of the shell. It scopes lookups to the authenticated account, expires records after seven days, keeps up to twelve visited books and twelve related-book records, caps individual entries, and discards invalid or incompatible records. Logout and account switches remove the previous account's saved data. Signed resource URLs and credentials are excluded. Supabase remains authoritative. Account and request revisions invalidate in-flight results after writes, Up Next keeps its optimistic edits and committed reconciliation, and a single-book change can refresh just that book. Profile totals and history are read from canonical session data on demand. An interrupted NFC session is recovered through the existing owner-authorised RPCs.

Home reuses loaded cover nodes with identical book IDs and URLs and restores horizontal shelf positions. The first current title is prioritised. Other current cards and offscreen shelves use browser lazy loading. The service worker preserves its compatible public cover cache across shell releases. It limits that cache to 120 entries and revalidates older responses with a readable date while continuing to display the saved cover. Opaque provider responses lack reliable age headers and are replaced by URL changes or eviction. The baseline included Supabase images up to 1,320 × 2,000 pixels. Generation 137 keeps canonical and manually selected artwork at its existing resolution. This leaves a cold-load improvement opportunity for provider assets with reliable smaller variants.

## Controlled benchmark

The benchmark ran three iterations for each engine and latency, per generation. Both builds used the same 94 synthetic books, iPhone 13 dimensions, standalone flag, loopback API fixture, and cover delay. A cold launch used fresh application and service-worker storage with a synthetic authenticated session. A repeat launch closed and reopened the document in the same browser context and used its installed worker. Home measurements start at document navigation and wait for visible content after the splash, with a separate check for image readiness. Book measurements start at navigation and distinguish the first metadata from the full details view. Times include browser and Playwright overhead and were measured on Windows.

Every cell shows median / slowest in milliseconds. Each arrow goes from Generation 136 to Generation 137.

| Engine and API delay | Cold Home usable | Repeat Home usable | Return Home visible | Uncached book first | Uncached book full | Revisited book full |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium, 80 ms | 931 / 934 → 248 / 263 | 919 / 920 → 274 / 274 | 25 / 27 → 30 / 36 | 28 / 31 → 32 / 33 | 218 / 219 → 220 / 225 | 264 / 264 → 32 / 33 |
| Chromium, 350 ms | 2,781 / 2,801 → 469 / 482 | 2,784 / 2,788 → 273 / 274 | 26 / 28 → 27 / 29 | 28 / 29 → 24 / 33 | 765 / 765 → 759 / 765 | 1,049 / 1,064 → 32 / 32 |
| WebKit, 80 ms | 1,539 / 1,559 → 390 / 400 | 1,496 / 1,511 → 513 / 546 | 211 / 213 → 182 / 195 | 91 / 92 → 46 / 46 | 308 / 308 → 276 / 277 | 303 / 333 → 204 / 211 |
| WebKit, 350 ms | 3,386 / 3,404 → 636 / 657 | 3,409 / 3,437 → 557 / 567 | 210 / 214 → 166 / 192 | 79 / 82 → 45 / 46 | 843 / 847 → 789 / 803 | 896 / 927 → 190 / 224 |

The eager cover was ready by the first visible Home frame on every Generation 137 repeat run. At 350 ms, cold first-cover times were 649 / 661 ms in Chromium and 745 / 766 ms in WebKit. All initially visible covers settled at 844 / 848 and 1,146 / 1,171 ms, respectively. That last metric covers the visible image set. Test Mode's full initial viewport event also checks for visible data placeholders.

After background startup requests settled, the fixture dropped from 24 API calls and 61,104 JSON bytes per launch to 10 calls and 22,146 JSON bytes. Generation 137 had dispatched nine calls by first complete cold cover observation. An uncached Chromium book still needed about 760 ms to show all supplemental content under the 350 ms test delay, and WebKit still exceeded the 100 ms Home return target. WebKit's cached book result passed 200 ms in some runs and exceeded it in others. Real installed iPhone timings for Generation 137 require a fresh diagnostic session.

## Recording a comparable iPhone trace

1. Open Reading Room from the existing iPhone Home Screen icon on a normal connection. Open the app menu and choose **Turn on** under **Test Mode**. If Test Mode is already on with no recording, choose **Start fresh session**.
2. Force-close Reading Room from the app switcher and reopen it twice. Let Home and its first covers appear each time. Keep the same Test Mode session running.
3. Open the current book, return Home, open two other books, and revisit one. Wait for each page's details to settle. Use the same connection throughout and note any visible blank or stalled state with the issue marker.
4. Choose **End & upload** under **Test Mode** and share the displayed session code. Leave app and website storage intact so the two repeat launches measure the same installed app.

Test Mode retains the original upload format and adds a launch ID per document, navigation timing, request timing and response size where available, cache outcomes, rendered-versus-visible readiness, and browser-supported long-task observations.
