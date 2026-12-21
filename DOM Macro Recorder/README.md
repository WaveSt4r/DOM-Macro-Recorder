# DOM Macro Recorder for Microsoft Edge

A local-only Manifest V3 extension for recording, editing, and replaying browser workflows using DOM elements rather than mouse coordinates.

## Install in Edge

1. Keep this folder together; it contains the extension's manifest, source files, and toolbar icon assets.
2. Open `edge://extensions` in Microsoft Edge.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select this project folder.
5. Select the extension toolbar icon to open its sidebar. The toolbar action opens the sidebar directly.

## Use

1. In the sidebar, create a macro and select it. When the sidebar opens, the macro with the most recent modification date is selected automatically.
2. Choose **Record**, then interact with a supported web page. The page shows a small recording indicator; values in password and likely payment/authentication fields are ignored.
3. Choose **Stop recording**. Review and edit the action list, delays, selectors, order, and repetition count. Each action stops the macro on failure by default; change **On fail** to **Continue macro** to report the failed step and proceed. Use the picker icon beside a click action's selector to choose a page element without activating it. The **Click in coordinates** action has its own page picker and stores viewport coordinates.
4. Choose **Play** to run in the current tab. The **Stop** button interrupts the current run.
5. Enter a shortcut in the shortcut field by focusing it and pressing the desired key combination. The assigned macro is triggered by a page-level key listener even when the sidebar is closed. Assignments must be unique. Edge/browser-reserved combinations cannot be intercepted.
6. Open **Settings** using the square gear button. Export or import macros as JSON there; imported actions are validated and only supported action types are accepted.
7. In **Settings**, add or remove domains in the **Excluded websites** list to prevent recording on those sites and their subdomains.
8. Use the sun/moon button beside **Settings** to switch between light and dark themes; the selection is saved locally.

## Testing checklist

- Load the unpacked extension and open the sidebar on a regular HTTP/HTTPS page.
- Create a macro, record a button click and text entry, stop, and confirm the actions appear.
- Reorder, duplicate, edit the delay, and delete an action; close and reopen the sidebar to confirm persistence.
- Add a unique shortcut, close the sidebar, and press the shortcut on a webpage.
- Run a macro and use **Stop** while it is running.
- Open **Settings**, export the macros, import the JSON, and confirm the imported copy is present.
- Add and remove an excluded website in **Settings**, then verify recording is disabled for that domain.
- Try a missing or ambiguous selector and verify playback stops with an error.

## Privacy and platform limits

Macro definitions and action data are stored in `chrome.storage.local`; there is no remote service or telemetry. Password inputs and likely card, security-code, one-time-code, token, and secret fields are excluded from value recording. Do not record confidential data in other kinds of fields. Playback prefers unique selectors and recorded parent-context selectors, then accessible names, visible text, and XPath. If duplicate visible controls remain indistinguishable, playback stops rather than clicking an arbitrary one.

This extension requests access to HTTP and HTTPS pages so that recording, page-level shortcuts, and playback can work across sites. It does not work on browser-internal pages, Edge settings, or other restricted origins. Coordinate clicks use viewport CSS pixels and can target a different element if the page scrolls, resizes, or changes layout before playback. Cross-origin frames, closed Shadow DOM, native browser dialogs, CAPTCHA, and sites that require trusted user activation may not be controllable. DOM-generated input and click events are synthetic and may not trigger every website's behavior.

Shortcuts are stored per macro and listened for within webpages; the extension does not register dynamically chosen shortcuts with Edge because the browser only permits a limited static command set. Browser-reserved key combinations remain unavailable. Same-tab navigation is supported; complex popup and cross-tab workflows are not.
