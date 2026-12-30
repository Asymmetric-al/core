# 0001. Authorize public documents before serialization

Recorded on 2026-12-20 from source comments ([#2751](https://github.com/Asymmetric-al/core/issues/2751)). This describes existing implementation and ratifies no product intent.

Amended on 2026-12-29 ([#1422](https://github.com/Asymmetric-al/core/issues/1422)): the prototype's `serializer.ts` and `reader.ts` are gone. Published pages now come from [release.ts](../../src/cms/public/release.ts), and the [publish serializer](../../../../apps/admin/src/cms/publish-serializer.ts) selects their public fields. The next two sections are kept as history.

## Who can see a document

The caller of `serializePublicPage`, `serializePublicNavigation` or
`serializePublicUpdate` in `serializer.ts` must authorize the document
first. Each function accepts a
`PublicRequestContext` for a consistent interface but never checks ownership.
The operational tenant ID identifies the organization for designations and
checkout. The CMS tenant ID identifies the content owner.

The original reader contract in `reader.ts` separates page types by
collection, lookup field and reference kind. Keep these inputs
in the page registry so callers can use the same reader for different page
types. A missing host mapping must never broaden a lookup. For the current
release path, see [ADR-0229](../../../../docs/adr/0229-per-page-releases-and-two-publish-commands.md).

## What can leave the reader

The serializer introduced in [#522](https://github.com/Asymmetric-al/core/issues/522)
selects known fields and drops unknown block types. Preserve compatibility
with `PublicCmsPage` when adding fields. A media relationship may still be
a bare ID. The optional filename and caption are emitted only when supplied.
An operational reference may carry an ID, never a populated private record.

Lexical content and rich-text bodies pass through unchanged. A reader of
Payload documents must use depth zero or reduce populated upload and
relationship nodes to IDs or public URLs before serialization. Otherwise a
nested document could escape the field allowlist. This is the reader
obligation recorded for [#523](https://github.com/Asymmetric-al/core/issues/523).

## Cache tags

[Cache tag helpers](../../src/cms/public/cache-tags.ts) separate segments
with a colon. Use short, stable IDs because the sanitizer truncates long
segments and maps punctuation, including embedded colons, to a hyphen.
This preserves the tag structure but can map different inputs to one tag.
Tags therefore cannot prove identity or authorize a read. See the amendment
to [ADR-0030](../../../../docs/adr/0030-function-level-tagged-caching-publish-signal.md)
for the change from the planned invalidation signal to immutable releases.
