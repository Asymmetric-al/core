# Independent review of shared recovery and table controls

Reviewed the working-tree change against `3bb6622aa` on `codex/core-ui`. The interface review followed the affected controls through the donor recovery and registration screens, Mission Control worker directory, missionary Tasks and missionary partner roster. Donor history and partner giving detail also use the shared card layouts. Both disable this toolbar's built-in filters. Recovery is shared by all three customer apps. The fresh recovery interaction below used the donor route.

The React review covered Core's installed React 19.3.1, Base UI 1.9.0 and its Maia wrappers. The changed code uses HTML inputs, the shared Button and a React 19 heading ref. Core's installed UI SDK packages remain at 0.1.0-beta.17. The changed components do not call a UI SDK adapter. The review covered the existing React and browser owners.

## Findings observed in Chromium

| Class | User action and measured effect | Needed behavior |
| --- | --- | --- |
| Introduced, medium | On a 320-pixel worker directory with one record, an unmatched search gave “No results found.” Pressing Enter on the newly available Reset restored the row, cleared the input and preserved the Unreviewed queue. The button disappeared and `document.activeElement` became `BODY`. | Keep the initiating control focusable during URL updates. When it disappears, return focus to the visible search field or collapsed search trigger. |
| Pre-existing, medium | Enter on the worker search field’s Clear search button also restored the result and lost keyboard focus to `BODY`. Both desktop and phone clear buttons use the same conditional rendering. | Share the reset focus behavior, retain the field's scope and respect a user who moved focus during the wait. |
| Pre-existing, medium | On the real donor recovery page, keyboard submission natively disabled the button. Focus moved to `BODY` and stayed there after a simulated HTTP 503. The alert described the service failure and the valid address remained available for retry. | After a failed response, restore focus to the form when the initiating control lost it. Preserve native duplicate-submission protection and any deliberate focus move. |

The worker checks mounted the application's actual WorkersDirectory, its data-table owner and compiled styles. Network reads used an isolated generated worker. The donor checks ran on the local Next routes. The reset response came from a browser-intercepted HTTP endpoint. Raw observations are under `.scratch/core-ux-ui/shared/independent-review-{initial,fixture,long-card}.json`.

### Fix verification

The final worker build restored focus to Search workers after Reset and Clear search at both 320 and 1280 CSS pixels. Reset with the 320-pixel field collapsed returned focus to Open search. All five interactions restored the worker record. Six of the focused regression cases failed against the earlier implementation. All 24 tests then passed, including delayed URL updates, duplicate activation, configured facets and deliberate focus moves. The canonical scoped ESLint check passed. Consolidating the two clear buttons reduced the toolbar's existing `shadcn/no-restyle` count from 56 to 52. See `.scratch/core-ux-ui/shared/independent-review-fixed.json`, `toolbar-independent-red.log` and `toolbar-independent-rerun.log`.

The final donor recovery route moved focus from the submitting button to its read-only email field while preserving native submit protection. The field retained focus and its value after HTTP 503. Moving focus to Back to sign in while the request was pending kept focus on that link after a successful response. Request another link restored the populated field. See `.scratch/core-ux-ui/shared/independent-review-recovery-fixed.json`.

### Real recovery origins

The repository's password-recovery spec ran with real local Auth, SMTP, inbox and database services. For each listed origin it checked where the link returned, changed the password in the app, checked that the new password worked and the old password failed, signed in from another browser context, and confirmed link reuse reached the expired-link screen. [Canonical journey](../../../tests/e2e/auth-password-recovery.spec.ts)

| Origin | Verified destination | Result |
| --- | --- | --- |
| Missionary workspace, `http://localhost:44332` | Authorized organization page and tenant scope | Passed, 18.4 seconds, exit 0 |
| Donor portal, `http://localhost:44457` | Donor dashboard | Passed, 32.4 seconds, exit 0 |
| Staff Mission Control, `http://localhost:44458` | Authorized organization page and tenant scope | Passed, 1.2 minutes, exit 0 |

## Measured behavior retained

- After client navigation from donor sign-in to registration, clicking each of the four visible labels focused its corresponding visible field within the registration form.
- A delayed recovery request made the email read-only. Moving focus to Back to sign in during the request kept it there after the receipt rendered. Request another link restored focus to the email and preserved the address. The service outage used an alert and did not mark the address invalid.
- A 320-pixel worker card held a 158-character mixed Latin/Thai name and a 95-character alias. The card spanned x=16–304, and the text stayed within x=33–261. Document width equaled viewport width. Filtering removed the card and clearing restored its one correctly named link.
- The missionary Tasks check used the shared FilterBar ref. Keyboard recovery from an unmatched query restored input focus and the original scoped records on the signed-in tenant route. The separate partner roster preserved its query on return from detail. [Missionary route evidence](./missionary.md)

## Missionary workflow coverage

All eight protected route families rendered with a session issued by the local test service. The Tasks and Analytics observations used schema-shaped fixture responses. The TipTap editor, draft retry with identical serialized content, partner detail, profile preview/discard, sparse account data, navigation and retry controls have component or route-browser evidence. These checks establish the measured UI outcomes.

Subsequent provider-backed checks closed three gaps. The missionary reset email arrived in Mailpit and its link completed a password change, new sign-in and expired-link check. A real task and a TipTap draft each received HTTP 201, persisted in the correct tenant and appeared after a separate browser context signed in. The task's empty-search action restored the persisted row and input focus. [Provider journeys](./missionary.md#local-provider-verification)

The neighboring upload, publication review and invitation flows retain their existing controls and authority boundaries. Their ledger names the shipped owners, relevant acceptance cases, observations from this review and where fresh service or actor proof ends. Follower notification email remains a deferred capability. [Retained workflow decisions](./missionary.md#retained-neighboring-workflows)
