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
first real customer.** Intuit's developer terms, section 8.2(f), want user data
deleted within 30 days, except what law requires to be kept. So for both providers:

- At the disconnect, Core stops at once, revokes the access and deletes the keys.
- Within 30 days, Core deletes everything that came from the provider: company
  details, lists of accounts and classes, and texts read back.
- Core keeps its own record: what it sent, the entry's number, the time, the result
  "agreed", and a fingerprint of what it read. It does not keep the provider's text.

The provider evidence that this record preserves after a disconnect is Core's own
record in the last point, and not the provider's data.
