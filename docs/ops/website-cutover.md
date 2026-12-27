# Organization website cutover

The organization’s hostname serves the public website and guest checkout. Sign-in, invitations, password recovery and authenticated portals use the Core hostname mapped to each surface in `private.core_surface_hosts`.

## Before changing DNS

Obtain the proposed Core edge IP and website hostname from the approved hosting attachment. Keep the Core verification TXT record published. For an existing website whose DNS still points elsewhere, supply the lowercase SHA-256 digest of the expected TXT value from the original claim. Compute the digest over the exact TXT value without a trailing newline.

```sh
bun scripts/ops/check-domain-cutover.mjs --host www.ministry.org --address 76.76.21.21 --txt-sha256 <expected-digest>
```

The command connects directly to the proposed public IP with the website hostname as HTTP Host and TLS SNI. Exit zero requires a matching DNS target or TXT proof, a trusted hostname-matched unexpired certificate, a public root answering 200 without cookies, and a 404 with `no-store`, no redirect and no cookies on all four protected paths. It reads DNS and makes credential-free HTTPS requests. If DNS already points to the intended target, omit `--txt-sha256`. Keep the existing DNS while correcting any failed check. Repeat against each proposed address.

## First administrator and pre-mail recovery

Sign in to the Core operations address with a second factor. Verify the recipient’s identity through the established out-of-band channel and confirm the tenant and intended account. From the same authenticated operations session, POST JSON to `/api/operator/core-handoff` on the operations address.

| Field      | First administrator                                            | Pre-mail recovery                       |
| ---------- | -------------------------------------------------------------- | --------------------------------------- |
| `kind`     | `invitation`                                                   | `recovery`                              |
| `tenantId` | Provisioned organization ID                                    | Organization ID                         |
| `targetId` | Current, unexpired first-admin invitation ID from provisioning | Live membership ID in that organization |
| `email`    | Invited address                                                | Verified recipient’s login address      |

Hand the returned `url`, including its fragment, directly to the verified person in private. Keep the link out of tickets, screenshots, terminals with request logging, and the audit record. An existing account signs in on Core to accept. A new administrator sets their password on Core. Recovery is available while the tenant has no ready sender and excludes platform operators. Issuance replaces the previous live link of the same kind for the recipient in that organization. The link expires in 15 minutes or at the invitation’s earlier expiry. Record the tenant, target ID and audit event for follow-up.

[Platform operators](platform-operators.md#invite-the-first-administrator) says how the invitation is issued and reissued, and what each refusal means.

## Scheduled checks

Every six hours the worker checks attached website generations for DNS control, a matching Core front proof, a cookie-free public root and refusal of the four protected paths. Authorized database operators can inspect the latest observation in `public.site_domains.website_recheck`, including `observed_at`, failed checks, registration status and expiry. Investigate a degraded website before changing DNS. Confirm registration directly with the registrar for a warning (30 days), critical result (7 days), or unknown lookup. An observation records website health independently of activation.
