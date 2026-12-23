# A replay screenshot shows the page reached by the click

## Problem

`shipguard run` took the screenshot as soon as `agent-browser click` answered. The click answers in about 0.01 s, before the browser has replaced the page. Measured on `aa3e7ed6` with `agent-browser` 0.39.1, on a form that opens a confirmation page, in 31 runs of the same manifest:

- 27 saved a screenshot of the page before the click, with the verdict `PASS`;
- 1 saved the confirmation page;
- 3 saved nothing. Twice the browser tool did not answer within 30 s (`Resource temporarily unavailable`), once it answered `Not attached to an active page`. The run ended with `ERROR` and exit code 2.

The third result also made `recorder-navigation-smoke-test.mjs` fail in some runs of the full suite.

## Decision

Before every screenshot, `captureScreenshot` asks the page to draw two frames. When the page is replaced in the meantime, the browser tool answers that the target navigated, and the request is sent again to the new page, ten times at most. The screenshot follows. After any other answer the screenshot is taken as before, so no run is refused for a new reason.

With this change, 55 runs out of 55 saved the confirmation page, with a server that answers at once and with one that answers in 0 to 400 ms. The median run took 1.22 s instead of 1.27 s in the first case, and 1.45 s instead of 1.16 s in the second, where the run now waits for the answer of the server.

## Rejected

- **`agent-browser wait --load load`.** The page before the click is already loaded, so the command can answer at once. The screenshot still blocked 3 times out of 122.
- **A fixed pause.** 0.3 s gave no failure out of 204, but the right length depends on the server and the machine.
- **A longer limit or a second screenshot after a failure.** Both leave the wrong page with `PASS`.
- **A listener in the page that notes a started navigation.** It works, but it changes the tested page, and it waited until its limit for a 204 answer, an attachment and a `mailto:` link.
- **A `wait` step added to recorded manifests.** Existing manifests would keep the defect.

## Tests

- `cli-smoke-test.mjs`: a browser tool that reports a replaced page once is asked again before the screenshot.
- `recorder-navigation-smoke-test.mjs`: the screenshot of the replayed recording has the background color of the confirmation page.
- Both fail with the code of `aa3e7ed6`.
- Tried by hand on 16 kinds of click, among them a link answered after 1.5 s, a page that never ends loading, a 204 answer, an attachment, a new tab and an alert: none blocks.

## Limits

- A page that changes later, after a timer or a request made by a script, still needs a `wait` step before its screenshot.
- Only screenshots wait. The other steps are unchanged.
- The visual lane driven by an agent (`sg-visual-run`) sends its own browser commands and is not changed here.
