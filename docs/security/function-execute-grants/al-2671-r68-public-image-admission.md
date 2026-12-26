## Function replaced by AL-2671 R68 (a public image is admitted from its own uses)

| Function                                | Security | EXECUTE grantees (exact)                                    |
| --------------------------------------- | -------- | ----------------------------------------------------------- |
| `public.admit_public_media(text, uuid)` | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |

Migration `20270357364330_al2671_public_image_admission.sql` replaces the body in place with `CREATE OR REPLACE`. The signature, the result, the owner, the empty search path and the grants stay as `20270111010000` set them, and the function gives the same answer for every name and image. It reads the live pages that show the image instead of every live page of the Site.
