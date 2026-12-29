# Video in first-release page text, 28 December 2026

Staff can add one video to the page body and one to each Rich text section.
Pages keep the default editor features and text format. The narrower draft
format and paste handling in D11 are outside this delivery.

Each video stores its provider, ID, optional Vimeo share hash, start time
in whole seconds from 0 through 86,400, and the choice of captions or
equivalent text. Its only child is the visible title, so the existing
protected-name check sees it. The original address and embed markup are
discarded. Staff are responsible for checking the captions or nearby text.

The private preview shows the title, a disabled play button and the address
as text. It never contacts the provider. A released page offers a watch
link and loads a player only when a visitor chooses Play video. Without
scripts the release route keeps showing its loading placeholder.

Only the donor app adds the YouTube privacy-enhanced and Vimeo player
origins to the report-only frame policy on possible release paths.
The sandbox allows scripts, presentation and each player's own origin.
