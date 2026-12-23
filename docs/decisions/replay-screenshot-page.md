# A replay screenshot shows the page reached by the click

## Problem

`shipguard run` took the screenshot as soon as `agent-browser click` answered. The click answers in about 0.01 s, before the browser has replaced the page. Measured on `aa3e7ed6` with `agent-browser` 0.39.1, on a form that opens a confirmation page, in 31 runs of the same manifest:

- 27 saved a screenshot of the page before the click, with the verdict `PASS`;
- 1 saved the confirmation page;
- 3 saved nothing. Twice the browser tool did not answer within 30 s (`Resource temporarily unavailable`), once it answered `Not attached to an active page`. The run ended with `ERROR` and exit code 2.

The third result also made `recorder-navigation-smoke-test.mjs` fail in some runs of the full suite.

## Decision

The first screenshot after a step that can change the page (`click`, `fill`, `select`, `upload`, `press`, `back`, `forward`) waits for the page first. `waitForDrawnPage` asks the page to draw two frames. While a new page is on its way, the browser holds the answer until it arrives. When the browser tool answers that the target navigated, the question is asked again to the new page, ten times at most. The screenshot follows.

The browser tool gives up after about 30 s without an answer. With a manifest `timeout`, this silence is not an answer: the question is asked again until the page answers or the `timeout` is reached.

The wait has limits:

- A page that never draws, for example with a replaced `requestAnimationFrame`, answers after 500 ms at most. This limit uses `AbortSignal.timeout`, which still works when the page also replaces `setTimeout`.
- With a manifest `timeout`, this limit is also at most a quarter of the time that is left, so the screenshot keeps enough time.
- A page that was only opened is captured without any wait.

With this change, 189 runs out of 189 saved the confirmation page: 119 with a server that answers at once, 70 with one that answers in 0 to 800 ms.

## One result changes

When the manifest declares a `timeout` and the new page arrives after it, the run now ends with `ERROR`, exit code 2 and the reason `manifest timeout exceeded before screenshot`. The screenshot is not requested, so no image is written, even later. Before, the run ended with `PASS` and an image of the wrong page. The requester accepted this change in a private message on 2026-12-23.

Measured with a server that answers late:

| Server answers after | Manifest `timeout` | `aa3e7ed6` | This change |
|---|---|---|---|
| 4 s | 2 s | `PASS`, page before the click | `ERROR`, no image |
| 20 s | 3 s | `PASS`, page before the click | `ERROR`, no image |
| 42 s | 36 s | `PASS`, page before the click | `ERROR`, no image |
| 38 s | 50 s | `PASS`, page before the click | `PASS`, page after the click, in about 40 s |
| 4 s | none | `PASS`, page before the click | `PASS`, page after the click, in about 5 s |
| 9 s | none | `PASS`, page before the click | `PASS`, page after the click, in about 10 s |

## Rejected

- **Waiting until the same document answers twice in a row.** It gave no better screenshot, and it asked more questions while the page changed. On a page that reloads itself every 150 ms, 17 runs out of 40 failed after a click, against 6 out of 40 on `aa3e7ed6`.
- **Two frames without a limit of their own.** A page that never draws used the whole manifest `timeout`, and the run went from `PASS` to `ERROR`.
- **Half of the manifest `timeout` for the wait, then a screenshot in all cases.** The run ended with `ERROR`, but the browser still wrote the image when it closed.
- **The same wait after `open`.** The page is already loaded there. On a page that reloads itself every 150 ms, 3 runs out of 14 failed, against none without the wait.
- **`agent-browser wait --load load`.** The page before the click is already loaded, so the command can answer at once. The screenshot still blocked 3 times out of 122.
- **A fixed pause.** 0.3 s gave no failure out of 204, but the right length depends on the server and the machine.
- **A longer limit or a second screenshot after a failure.** Both leave the wrong page with `PASS`.
- **A listener in the page that notes a started navigation.** It works, but it changes the tested page, and it waited until its limit for a 204 answer, an attachment and a `mailto:` link.
- **A `wait` step added to recorded manifests.** Existing manifests would keep the defect.

## Tests

- `cli-smoke-test.mjs`: the browser tool reports a replaced page twice, then answers. The screenshot comes only after these three answers.
- `cli-smoke-test.mjs`: with a manifest `timeout`, the question is asked again after a silence of the browser tool. If the page then answers, it is captured. If the `timeout` is reached, the run is an `ERROR` and no screenshot is requested.
- `cli-smoke-test.mjs`: a page that was only opened is captured without waiting.
- `cli-smoke-test.mjs`, with a real browser: a page that never draws a frame, with a manifest `timeout`, is still captured.
- `recorder-navigation-smoke-test.mjs`, with a real browser: the screenshot of the replayed recording has the background color of the confirmation page.
- `recorder-navigation-smoke-test.mjs`, with a real browser and a server that answers after 4 s: with `timeout: 2s`, `ERROR` and no image on the disk; without `timeout`, the late page is captured.
- All fail with the code of `aa3e7ed6`, except the page that was only opened and the page that never draws. These two fail with a wait that has no limit and also runs after `open`.

## Limits

- Without a manifest `timeout`, the browser tool stops waiting after about 30 s. With a server that answers later, here 38 s and 45 s, the run still ends with `PASS` and the page before the click, as before.
- A page that changes later, after a timer or a request made by a script, still needs a `wait` step before its screenshot.
- A click on a page that reloads itself every 150 ms still fails sometimes: 14 runs out of 64 (22 %), against 19 out of 104 (18 %) on `aa3e7ed6`. The difference is too small to say that it is worse or equal.
- Only screenshots wait. The other steps are unchanged.
- The visual lane driven by an agent (`sg-visual-run`) sends its own browser commands and is not changed here.
