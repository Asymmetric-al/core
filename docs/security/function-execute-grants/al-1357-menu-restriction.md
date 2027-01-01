## AL-1357 Menu links in a worker restriction

| Function                                              | Security | EXECUTE grantees (exact) |
| ----------------------------------------------------- | -------- | ------------------------ |
| `private.judge_live_site_heads(uuid, uuid[], text[])` | DEFINER  | `postgres` (owner)       |

Migration `20270357366902_al1357_menu_restriction.sql` changes two sections of this function. Its signature, owner and grants stay the same.

The staff preview and the withdrawal use the same rule for menu links. They look up the live page by ID or address as the public menu does, then check its worker or fund. A menu can follow a moved page by its old address. A button on another page keeps the address as written. The public site redirects old addresses only for ordinary pages and articles.

Rollback restores both sections and the function comment.
