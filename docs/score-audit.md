# Score availability audit

December 27, 2026 · Baseline `2fab74f` · Scope covers the score feed, database, API, browser startup and game clock. Username-only sign-in is intentional and unchanged.

## Findings and fixes

| Impact | Finding | Change |
|---|---|---|
| High | A two-minute browser poll could hit a five-minute server throttle, plus a CDN response up to three minutes old. | A visible page checks every 15 seconds during play and every 5 seconds near the end of a half and in overtime. Live CDN responses expire after 3 seconds. |
| High | A slow session or failed personal picks request could block the entire scoreboard and show an incorrect missed-pick count. | Scores load independently. The compact scoreboard works while personal data is missing. |
| High | Reloading without a connection lost the page and the scores. | A production service worker saves the app shell. The browser saves public scores by week and displays the last check time. |
| Medium | Live refreshes repeated the team names, kickoff times and betting lines for every game. | A full week loads once. Compact rows use game IDs and a version check to detect when a full reload is needed. |
| Medium | Stats, admin and other nonessential code competed with the first score. | The browser loads other pages on demand. Slower connections skip web fonts and team images. The offline installer fetches only startup assets. |
| High | The estimated clock could reach zero during a timeout. | The reported clock takes precedence during the last two minutes of each half, overtime and recognized stoppages. Ordinary estimates stop after 15 seconds and never run down to zero. |
| Medium | Each live sync could rewrite the whole slate. One freshly updated game could mask a missing game. | Each active game has its own refresh threshold. Updates use a guarded batch and the existing locked lines. The hourly job still reconciles the full schedule. |
| Medium | A fallback lookup for the next kickoff could skip the last game of the week while it was still live. | The database calendar includes unfinished games kicked off within six hours. |

## Time to first visible score

Median of three local Chrome runs per build with a 390 × 850 viewport, 384 kbps download, 96 kbps upload, 400 ms latency, gzip and a 16-game fixture. The local server delayed the session by 900 ms, picks by 1,400 ms and other API responses by 350 ms in both builds. Timing starts at navigation and ends when a score appears in the rendered page. A repeat visit can show a **saved** score immediately while fresh data loads.

| Visit | Baseline | Updated |
|---|---:|---:|
| First visit | 6.29 s | 4.09 s |
| Repeat visit | 6.83 s | 0.044 s |
| Offline reload after a successful visit | Could not open | 0.026 s |

The initial JavaScript bundle dropped from 112.24 to about 102 kB gzipped. In the 16-game API test, a compact update was about 400 bytes gzipped compared with 1,500 bytes for the full response, excluding HTTP headers. These local timings do not measure production delivery or the delay from an on-field play to ESPN.

## Verification and limits

- Four simultaneous requests to one local API instance used one ESPN call against the live Week 16 feed. All 16 games came back. An immediate repeat read reused the stored results. The database was a temporary PGlite instance.
- With a simulated end to a game, the clock held at 0:30 during a timeout, changed to 0:23 on the next play, stayed there through a 503 from ESPN, and resumed at 0:18. Earlier in the game, the app looks for stoppages including incomplete passes, reviews and scoring plays. A delayed or missing stop signal can still cause a correction.
- A team name change in the database triggered a full reload on the next compact check. Tests covered all 32 teams in selected and locked layouts from 320 to 1,440 pixels wide, including tapping the Google link without saving a pick.
- Chrome retained scores through a failed picks request, reopened offline, kept weeks separate and retrieved new scores after reconnecting. A device with no prior visit or cleared storage needs a connection.
- The optional [BALLDONTLIE backup](https://nfl.balldontlie.io/#games) was tested with simulated responses. A live key was unavailable. A backup score needs an existing game and a matching, newer observation. Only ESPN results feed grading.
- Faster polling increases requests during games. Coalescing applies within a single function instance. Netlify, Neon and physical phones were outside the local test environment.

See [Live scores and outages](../README.md#live-scores-and-outages) for configuration and an offline check.
