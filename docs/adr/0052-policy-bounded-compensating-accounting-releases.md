# Policy-bounded compensating Accounting Releases

**Status:** Accepted (founder ruling, Phase 20 grill session — D11; amended 2026-12-22 by
[ADR-0246](./0246-native-nonprofit-fund-accounting-ledger.md) and 2027-01-01 by
[ADR-0248](./0248-journal-entries-are-the-standard-recipe-for-online-giving.md))

Phase 20 corrects released accounting only through a new, source- and
cause-linked **Compensating Accounting Release**. The original Accounting
Release remains immutable. A pinned, prospective, accountant-confirmed tenant
**Correction Posting Policy Version** supplies the permitted treatments and
periods; authorized finance staff may choose only among those permitted
options. If no treatment is permitted, or the issue may require a restatement,
material-error judgment, or locked-period exception, Asym blocks delivery for
accountant-owned resolution instead of backdating or silently choosing the
current period.

The correction preserves source-effective, discovery, accounting-effective,
and provider-posting dates independently and compiles through D4-D8's existing
canonical effects, Posting Profiles, mappings, Carrier Plans, immutable
artifacts, and mutually exclusive delivery lanes. For a Legal Entity whose books
are External, QuickBooks Online or Xero remains authoritative for period locks, accepted provider resources,
reconciliation, close, and the books. Provider preflight is advisory: QBO's
official close-date surfaces are not reliable enough to replace its closed-
period response, while Xero exposes lock dates but can still reject a write.

First-class direct delivery uses the provider-native resource selected by the
active Carrier Plan rather than forcing every correction through a generic
journal. Every operation retains an operation-granular QBO `requestid` or Xero
idempotency key, resolves unknown outcomes before retry, reads the exact
provider resource back, compares its accepted effect, detects later drift, and
retains the artifact lane when direct delivery is unavailable. Asym never
changes provider lock settings, stores a close password, or determines GAAP
materiality. Unless the books are Native it also never prepares financial-statement
restatements or becomes the general ledger.

**Amendment, 2027-01-01 ([ADR-0248](./0248-journal-entries-are-the-standard-recipe-for-online-giving.md)).**
For online giving, an operation needs a new provider key after a definite refusal. In
Xero it needs one after 5 minutes too. QuickBooks Online otherwise keeps the same
`requestid`. The OpenSpec change
[`add-accounting-exports-reconciliation`](../../openspec/changes/add-accounting-exports-reconciliation/proposal.md)
has the rules.

**Amendment, 2026-12-22 ([ADR-0246](./0246-native-nonprofit-fund-accounting-ledger.md)).**
For a Legal Entity whose books are Native, Core's ledger holds the period locks
and the close. The organization's accountant or finance authority judges whether an
error is material. A material error in an earlier year of the current Native book is
corrected in that year's own period. That year's statements, and those of later
years it changes, are issued again as restated. A material error from before the
current book, former Native books included, adjusts its opening net assets. An
immaterial error is booked openly in the current period. A person approves each of
these. A correction posts to the ledger and is not delivered to a provider.

**Phase 21 D25 precision amendment (2026-08-02).** A D25 Expense Claim
Resolution Case may request and observe a Phase 20 correction only after an
independently authoritative source correction qualifies through the closed
accounting admission contract. D25 cannot choose accounting treatment or
posting period, create or deliver a Compensating Accounting Release, retry an
ambiguous operation, satisfy readback, or declare drift resolved. Phase 20,
the tenant's accountant, the period controls, and the Legal Entity's books of
record _(amended 2026-12-22 by ADR-0246; before, "provider-period controls, and
QBO/Xero")_ retain those authorities; D25 stores at most opaque correlation and the manifested result.
