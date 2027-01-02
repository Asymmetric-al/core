# Publishing after a worker is erased

AL-2687 (WP14) and AL-2683 (WP10), ADR-0239. This describes `20270357366958_al2687_erased_publication.sql`. It does not turn erasure on.

## What it does

The publish check looks for the names of withheld workers in the records that hold them. An erasure empties those records. Without this migration, a draft or an old release with the name in its words could be published afterwards.

Before an erasure empties anything, Core now writes a mark for each name that the publish check withholds for that worker. A mark is the SHA-256 of a random key of the organization and the folded name. Core keeps no readable copy of the name for this check.

After the erasure, Core refuses these in that organization when their words hold a marked name:

| Action                                                                       | Answer                                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| Ask to publish a page or menu, or carry out an earlier ask                   | The same answer as for a withheld worker                |
| Give a page an old web address that holds the name                           | The same answer as for a withheld worker                |
| Move a page, when its new address or an address below it would hold the name | The same answer as for a withheld worker                |
| Name a fund, or write its public note                                        | The same answer as for a withheld worker                |
| Show a donor's words that hold the name                                      | The words are left out, as for a withheld worker        |
| Add a release, or put a page or menu live, in any other way                  | `erased_person_is_final` (`42501`), and nothing changes |

Drafts, releases and withdrawals stay as they are. Other organizations are not affected.

## When staff cannot publish a page

Remove the name from the page and publish again. The answer does not say which person the name belonged to, and no application role can look it up.

Another person with the same name is refused too. So are pages that use the erased worker's public alias or the name of their own fund. No command removes a mark. If an organization needs one removed, take it to the owner of ADR-0239. Do not delete rows by hand.

## What it does not do

- It does not look for a name of one word. The publish check never did.
- It does not change the text of a CMS draft. The name stays there until someone edits it. Only publishing is refused.
- It does not read pictures, fund codes, or posts and updates that other people write.
- It does not make the name anonymous. Whoever can read both private tables, in the database or in a backup, can test a guess at a name. No application role can read them.
- Marks are keyed hashes of the current name-folding rules (`private.fold_name_with_joints` / `private.name_spellings`). Changing how names fold later can stop existing marks from matching without error, and erased marks cannot be rebuilt.

## Before erasure is turned on

The owner of ADR-0239 must decide whether an erasure may keep these marks, and for how long. The ADR does not say. Until then, keep both doors of `erase_person` closed.

## Release order

1. Apply it after the erasure migrations (`20270357366910` to `20270357366914`) and the publish checks (`20270357366915`) that it changes. It stops, and changes nothing, if the text of one of those functions is not the text that it expects.
2. Apply it before the first erasure of a worker. It refuses to install after one, because those names are gone and cannot be marked.

To go back, run `rollback_20270357366958_al2687_erased_publication.sql`. Run it before the rollback of `20270357366915`, `20270357366911` or any earlier migration that it builds on. It refuses once an erasure of a worker has written a key or a mark. Keep the migration then, and fix forward.
