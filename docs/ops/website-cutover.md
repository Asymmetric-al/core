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

## Detach and release a lost or replaced website name

Follow this order. Each step is a POST from an authenticated operations session with a second factor.

1. Fence the name in Core with `/api/operator/domains/fence`. Core stops serving it at once and keeps the claim.
2. Verify that DNS points away from Core and Vercel. Follow every CNAME to its end and check the final A and AAAA addresses. Do not detach while DNS still points to Core: another Vercel customer could then attach the name and receive its visitors.
3. Detach the name from **all** Core Vercel projects (donor, admin and missionary), not only the project that served it. A future provider read-back port must confirm that the name is absent from every Core project.
4. Release the fenced claim with `/api/operator/domains/release`. Core reads DNS again and refuses if any name or address in the chain belongs to Core or Vercel, if the CNAME records loop or run past ten hops, or if a lookup fails.

Step 4 never succeeds today. The DNS refusals come first. When DNS passes, the hosting check answers `HOSTING_REMOVAL_UNCONFIRMED`, because Core has no provider read-back port and an operator's own record is not proof. Leave the name fenced. A DNS proxy can hide Vercel behind its own addresses, so confirm the proxy's origin in step 2.

The networks that step 4 checks are in `packages/api/src/domains/release-dns-check.ts`. They are every block that ARIN registered to Vercel (`VERCEL-01` to `VERCEL-14`, organization `ZEITI`) on 2 January 2027, and `76.223.126.88`, which `vercel-dns-0.com` names answered with that day. Compare them with [the ARIN list](https://whois.arin.net/rest/org/ZEITI/nets) before you release a name, and add any new block to the file first.

To promote an active spare after its Site's primary was fenced, POST to `/api/operator/domains/replace` with `oldHost: null` and `fenceOldAs: null`. Fencing already cleared the primary, so there is no old host to name. To start a new successor instead, use the operator domains panel, which offers it when a Site has only fenced names.

## Scheduled checks

Every six hours the worker checks attached website generations for DNS control, a matching Core front proof, a cookie-free public root and refusal of the four protected paths. Authorized database operators can inspect the latest observation in `public.site_domains.website_recheck`, including `observed_at`, failed checks, registration status and expiry. Investigate a degraded website before changing DNS. Confirm registration directly with the registrar for a warning (30 days), critical result (7 days), or unknown lookup. An observation records website health independently of activation.
