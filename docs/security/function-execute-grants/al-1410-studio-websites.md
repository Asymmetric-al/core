## AL-1410 · Websites available to a Web Studio editor

| Function                               | Security | EXECUTE grantees (exact)            |
| -------------------------------------- | -------- | ----------------------------------- |
| `public.web_studio_active_sites(uuid)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366834_al1410_studio_websites.sql` lets an editor with
`web_studio.edit` list the active website IDs of the current organization.
The existing `web_studio_site_live_host` check supplies each live address.
An editor can prepare a website before it has a live address. A denied read
returns null. An organization without active websites returns an empty list.

After reverting the consumer, `rollback_20270357366834_al1410_studio_websites.sql`
drops the function and its grants.
