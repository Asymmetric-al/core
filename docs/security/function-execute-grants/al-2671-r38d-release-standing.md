## AL-2671 R38d: what visitors get from a live page

| Function                                           | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_organization_giving_fund(uuid)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.web_studio_release_standing(uuid, uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |

`20270357300000_al2671_release_standing.sql` tells Web Studio whether visitors get each live page and can give on it. Both functions answer only for the request's own organization and only to a caller who holds `web_studio.edit`. `web_studio_release_standing` returns no row for another organization's release, a page that is not live, or a request for more than 100 releases. `web_studio_organization_giving_fund` returns no row instead of an answer. They return booleans, release IDs the caller already named, and the ID of one listed fund of the caller's own organization, and grant no access to the underlying tables.
