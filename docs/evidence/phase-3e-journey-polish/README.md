# Phase 3E journey polish

The Home and full journey detail screenshots use the real app with isolated API fixtures. The before captures come from generation 131 on main. The after captures use iPhone-width WebKit. The wider before view shows the original completed and upcoming cards together.

| View | Reading Room before | Reading Room after | Terminal before | Terminal after |
| --- | --- | --- | --- | --- |
| Home on arrival | [Current book](before-home-current-reading-room.png) | [Current book](after-home-journey-reading-room.png) | [Current book](before-home-current-terminal.png) | [Current book](after-home-journey-terminal.png) |
| Home earlier in the journey | [Completed books](before-home-wide-reading-room.png) | [Completed books](after-home-completed-reading-room.png) | [Completed books](before-home-wide-terminal.png) | [Completed books](after-home-completed-terminal.png) |
| Home later in the journey | [Upcoming books](before-home-wide-reading-room.png) | [Upcoming books](after-home-upcoming-reading-room.png) | [Upcoming books](before-home-wide-terminal.png) | [Upcoming books](after-home-upcoming-terminal.png) |
| Journey detail | [Full journey](before-detail-reading-room.png) | [Full journey](after-detail-reading-room.png) · [Status close-up](after-journey-detail-status-reading-room.png) | [Full journey](before-detail-terminal.png) | [Full journey](after-detail-terminal.png) · [Status close-up](after-journey-detail-status-terminal.png) |

The earlier fixture used On Order and a 9.1 compatibility score for The Lost City of Z and gave Tyrannosaur Canyon a simulated 8.4. The updated screenshots use the current production values for those two books. Other reading and recommendation data are controlled fixtures.

## Production data check

- The Lost City of Z has an earlier On Order event. The current library entry and the projection shared by Home and journey detail both return Owned. The current entry is Owned - Unread and has no expected arrival date. The Owned badge is correct. Its available compatibility score is 9.4, from the existing recommendation.
- Tyrannosaur Canyon is Owned - Unread and has no saved recommendation or compatibility score. Home and journey detail now say **Assessment pending**. The existing projection supplies the score once available. The browser test covers both the pending state and a later score returned by a simulated API response.
- The Lost City of Z has a live Up Next queue row. The Up Next view gets its ownership from the library entry, which is Owned. Tyrannosaur Canyon has no queue row. Isolated fixtures verify Owned, On Order and Borrowed across Home, journey detail and Up Next. Up Next previously displayed Borrowed as Owned and now uses the same label as the library.

## Validation

- 30 browser checks passed across Chromium and iPhone-width WebKit, including both themes, leading-edge positioning, keyboard scrolling in both directions, scrollbar hiding, title styling, ownership and compatibility.
- 24 focused unit checks passed for Home, Up Next and Book Detail. The app build and runtime architecture check passed.
- Momentum on a physical iPhone remains unverified. The scroller uses native overflow with no touch or scroll interception.
