# Destination-pinned provider-native authorization lifecycle

**Status:** Accepted (founder ruling, Phase 20 grill session — D14; amended
2027-01-01, see Amendments)

Phase 20 separates each stable, tenant- and Legal-Entity-scoped **Accounting
Destination Connection** from its replaceable, encrypted **Provider
Authorization Grant**. Every provider call remains pinned to the exact QBO
`realmId` or Xero `tenantId` and environment; reconnect may repair only that
same organization, while another organization requires a prospective
destination replacement that preserves prior Accounting Releases and provider
evidence.

Credential rotation follows each provider's actual grant semantics. QBO grants
are normally company-scoped, while one Xero user/app grant may authorize
several exact organization connections and a broad token revocation can remove
all of them. Asym therefore serializes grant rotation, fences stale workers,
uses the narrowest provider disconnect, quarantines new direct work before
remote revocation, keeps artifact delivery available, and exposes one quiet
connection surface rather than a generic OAuth or secrets product.

## Amendments

### 2027-01-01: Provider facts and data after a disconnect

This records facts from the providers' documents and a working default. It does not
say that refresh, disconnect or deletion is built.

**Consent in QuickBooks Online ends after five years.** A refresh token is valid for
at most five years, and refreshing does not extend that. The customer must then
consent again, through a reconnect address that Intuit requires. Xero's documents
state no such limit.
([Intuit FAQ](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/faq),
[Intuit, 12 November 2025](https://blogs.intuit.com/2025/11/12/important-changes-to-refresh-token-policy))

**A replaced refresh token.** Xero accepts the old one for another 30 minutes.
QuickBooks Online documents no such time, so a lost answer to a refresh can end the
connection there. This is why rotation is serialized.
([Xero token types](https://developer.xero.com/documentation/guides/oauth2/token-types/))

**Data after a disconnect: working default, to be confirmed by a lawyer before the
first real customer.** Section 8.2(f) of
[Intuit's developer terms of 12 November 2026](https://developer.intuit.com/app/developer/qbo/docs/legal-agreements/intuit-terms-of-service-for-intuit-developer-services)
wants user data deleted within 30 days, except what law requires to be kept. So for
both providers:

- **Order.** Core stops at once, revokes the access, and then deletes the key. If the
  provider cannot be reached, the sealed key stays only for the revocation, for 7
  days at most.
- **Without a click in Core.** Access that is revoked after a quarantine, or by the
  customer at the provider, counts as a disconnect from that day, unless the same
  company is connected again within the 30 days. A quarantine alone deletes nothing.
- **What goes within 30 days.** Names, lists and texts that came from the provider:
  company details, lists of accounts, classes and tracking, and texts read back.
- **What stays.** The company's ID or its fingerprint, so that a reconnect can prove
  the same company; the IDs inside what Core sent and inside pinned versions; and
  Core's own record of each entry: what it sent, the entry's number, the time, the
  result "agreed", and a fingerprint of what it read. A package for import that Core
  made is such a record, with the names inside it. Those names are not readable through
  the agent doorway.

The provider evidence that this record preserves after a disconnect is what stays in
this list. The agent doorway follows the same list: what goes is never readable there.
