# 0001. Share layout blocks between preview and public pages

Recorded on 2026-12-20 from source comments ([#2751](https://github.com/Asymmetric-al/core/issues/2751)). This describes existing implementation and ratifies no product intent.

## Keep preview and delivery consistent

Web Studio preview and the public site use `renderPublicBlocks` from
[the block registry](../../components/public/blocks/registry.tsx) to keep
the same layout and ordering (WP7, NC-02). A stored type must be an own key
of the registry. Inherited names such as `constructor` cannot select a
renderer. Unknown entries are omitted, leaving the caller to handle an empty
layout.

[Block readers](../../components/public/blocks/block-data.ts) accept
partially authored drafts. Keep usable fields and omit empty headings.
Plain text stays text. Pass links through `readPublicLinkAddress` so a
script URL or protocol-relative address cannot become an action. Only use
the address returned by the parser, which agrees with the publish check.

## Leave media and link behavior to the caller

The [server-renderable sections](../../components/public/blocks/block-sections.tsx)
delegate image resolution and action rendering to
[`PublicBlockSurface`](../../components/public/blocks/surface.ts). This lets the
preview control whether links work and how stored images are resolved.

Amended on 2026-12-29 ([#1422](https://github.com/Asymmetric-al/core/issues/1422)): the prototype's `PublicCmsImage` and `PublicCmsMediaFigure`, described below, are gone. A published picture is a [release image](../../../lib/cms/release-image.ts) drawn by [`PublishedImage`](../../../lib/cms/published-image.tsx).

`PublicCmsImage` and `PublicCmsMediaFigure` accepted serialized media. A
bare ID, missing URL or missing dimensions leaves
the slot empty. A resolved image carries its alt text and dimensions to
`next/image`. Reserve preloading for above-the-fold media, such as a hero
or the first media block. See Phase 5 ruling A12 and
[#529](https://github.com/Asymmetric-al/core/issues/529).
