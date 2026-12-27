# Phase 28 — Finance, goals and stewardship

This volume defines missionary workspace consumption of financial truth, optional
support goals and personal stewardship work. It does not create a financial
ledger, commitment engine, recognition store, intake queue or second task system.
Financial and source contracts remain with Phases 13–16 and 21; relationships,
responsibility and shared tasks remain with Phase 9; current authority and
projection remain with Phases 10 and 12. Phase 27 continues to own Requests and
appeals. Requirements below amend specific owner behavior where expressly stated.
Their publication is a planning contract, not evidence of an implemented source.

## REQ28-F01 — Distinguish support facts and relationship meaning

**Story US28-F01:** As a missionary, I want to understand my permitted support
information without confusing money, commitments or relationships, so that I can
decide what to do confidently.

**Decision basis:** D16; D19; D21; D40; completeness C04/C05; P14 H3–H5;
P16; P21 D1/D2/D8–D12; P27 REQ27-F78/F79; 2026-11-29 founder clarification on
usual offline gift timing in the monthly giving view; 2026-11-30 founder
amendment establishing one live support account balance with immediate
approved-gift crediting and clear gift reversals.

The workspace SHALL distinguish received monetary support, qualified recognition,
commitment expectations, monthly-equivalent planning, approved need, workspace
goal, the single live support account balance (with no provisional-vs-confirmed
split) and relationship facts. It SHALL identify amount basis, exact
ministry/project, Legal Entity, currency, applicable period and source
freshness where needed to interpret a figure. Approved gifts credit the live
support account balance immediately upon approval/posting (card succeeded, ACH
cleared, Finance-posted offline gift), and refunds, chargebacks, ACH returns,
or bounced checks appear immediately as clearly labeled **Gift reversal** lines
for full transparency; any administrative fees, approved expenses, or
payouts/transfers appear as separate labeled lines. A missing, denied,
incomplete or unavailable value SHALL NOT become zero. A recorded gift SHALL NOT
prove contact permission, an active commitment or cultivation enrollment.

Where there is no recorded schedule, the monthly giving view SHALL show the
usual timing of offline gifts when authorized, current gift history establishes
a consistent pattern for that supporter and ministry. After the usual window,
it SHALL describe what has been recorded for the period. This observation is
informational. It cannot establish a pledge, a confirmed missed payment or an
outreach duty. Sparse or incomplete history cannot establish a usual window.

- **AC28-F01-01:** Given a received gift awaiting commitment matching, the
  permitted view shows the received fact and unresolved match separately; it does
  not mark the gift missing or the commitment fulfilled.
- **AC28-F01-02:** Given different currencies or overlapping legal/recognition
  lenses, the view presents qualified separate measures and never adds them into
  an unlabeled total or silently converts currency.
- **AC28-F01-03:** Given no approved Plan or no goal, the view states that absence
  without a zero target, a funding percentage or an inferred finance requirement.
- **AC28-F01-04:** Given a church's checks are usually recorded between the
  10th and 15th and it has no recorded schedule, when the missionary checks on
  the 22nd and current records show an online gift but no check this month,
  then the view shows the usual window and says no check from this church has
  been recorded for this ministry this month. Only the actual online gift
  contributes to received giving from the church for the period.

## REQ28-F02 — Preserve continuing relationships independently of giving recency

**Story US28-F02:** As a missionary, I want continuing financial and nonfinancial
relationships to stay available while independently authorized, so that an older
gift does not make a person disappear from my work.

**Decision basis:** Completeness C04; P9 supports_policy_v1; P14 H3/H4/H5.

The native relationship workspace SHALL admit independently authorized continuing
relationships without deriving their lifespan from financial recency. P14's
supports_policy_v2 financial recognition roster remains its own read model and P9's named
supports_policy_v1 remains unchanged. P14 historical inclusion SHALL retain its
own 365/730-day policy, but a historical exclusion SHALL NOT override an
independently qualifying current Phase 16 commitment. Display copy SHALL describe
financial recency neutrally; it SHALL NOT label the person or relationship
“lapsed.” Neither pathway grants contact fields or indefinite data retention.

- **AC28-F02-01:** A continuing nonfinancial relationship with no recent gift
  remains in the authorized workspace while a financial-recency view accurately
  reports its lack of recent recognized giving.
- **AC28-F02-02:** A supporter with a qualifying current typed commitment remains
  included through that commitment path after the historical-only 730-day limit.
- **AC28-F02-03:** Removing financial-history inclusion changes no independent
  relationship, contact authority, commitment, task or retention policy.

## REQ28-F03 — Qualify the exact financial source and audience

**Story US28-F03:** As a missionary, I want financial information to reflect my
actual authorized scope, so that a shared donor or designation never exposes
another ministry's information.

**Decision basis:** D19–D22; D29–D33; P13/P14/P16; completeness C04/C05;
2026-11-30 founder amendment establishing default missionary micro-CRM
visibility/editing for direct non-anonymous supporters while keeping indirect
church-remittance members non-contactable.

Every financial projection or follow-up qualifier SHALL resolve the exact Tenant,
Legal Entity, canonical Party, typed Phase 9 Ministry Assignment or Ministry
Project, relevant monetary lines, currency and material owner revisions. A login,
worker name, household, Page, source code, legacy donor assignment or visible list
is not that identity. P14 SHALL supply subject-qualified recognition; Phase 28
SHALL NOT spread header credits across subjects, infer DAF/church members, or add
recognition to legal money. Current privacy and field floors SHALL apply before
enumeration, aggregation, ranking and action eligibility. Direct, non-anonymous
supporters of the missionary's assigned fund(s) or project(s) receive the
default missionary micro-CRM fields subject to granular tenant field toggles
(REQ28-R08), while indirect church-remittance members who have never given
directly remain visible-not-contactable with no contact fields under P14.

- **AC28-F03-01:** One split contribution supporting two ministries yields only
  the viewer's qualified portion and permitted reason; neither other amounts nor
  omitted-row counts are inferable from totals.
- **AC28-F03-02:** Multiple lawful recognition paths for one Party and business
  gift produce one applicable gift-purpose member, without multiplying money.
- **AC28-F03-03:** A missionary's relationship permission does not expose staff
  financial ratings, private remittance provenance, or contact fields for
  anonymous donors, do-not-contact supporters, or indirect church-remittance
  members; direct, non-anonymous supporters show only fields permitted by the
  organization's current missionary field policy.

## REQ28-F04 — Keep incomplete sources honest and independently recoverable

**Story US28-F04:** As a missionary, I want unavailable financial conclusions to
be explained without blocking unrelated work, so that I can continue safely.

**Decision basis:** D16; D19–D22; D31; D40; E7 reconciliation.

Automatic financial conclusions SHALL require complete, coherent owner-qualified
coverage for the exact conclusion. A capped list, empty response, stale cached
number, maximum of unrelated cursors or missing match SHALL NOT supply that proof.
Only the affected measure, qualifier or source lane SHALL be held when evidence is
unavailable. Qualified money facts, manual work and unrelated source lanes SHALL
continue. Owner repair SHALL preserve the original live/history cohort and
business identity; processing time is never a new gift date or activation event.

- **AC28-F04-01:** A first-support conclusion remains held for incomplete history
  even when the current visible gift list contains one gift; another fully
  qualified subject continues independently.
- **AC28-F04-02:** An unqualified received-toward-appeal association displays
  Unavailable while permitted received money and nonfinancial Request work remain
  usable; the app does not invent an association from amount, date or source code.
- **AC28-F04-03:** Repairing a read model restores qualified facts without
  reposting money, generating historical follow-up or duplicating an admitted
  business effect.

## REQ28-F05 — Offer simple, scoped goal-management controls

**Story US28-F05:** As authorized staff, I want to choose who manages a support
goal, so that the organization can delegate editing without changing finance or
publication permissions.

**Decision basis:** D16 C01–C06.

One organization default SHALL initially be **Staff-managed**. The existing
settings surface SHALL offer Staff-managed or Missionary-managed. An exact typed
ministry/project subject MAY explicitly use the organization default or either
supported override; inheritance SHALL show the effective result. There is no
implicit household, project-member or Page cascade. Current goal-write authority
and the effective management policy are both required. Policy administration,
goal reading and goal writing SHALL remain independent capabilities. A goal is
optional; no actor must create one to use the workspace.

- **AC28-F05-01:** A new organization with no explicit override permits only
  currently authorized staff goal writers; a missionary sees the permitted goal
  and Staff-managed explanation without a misleading edit control.
- **AC28-F05-02:** Setting an exact subject to Missionary-managed permits an
  independently authorized missionary writer there and changes no sibling subject
  or shared project's identity.
- **AC28-F05-03:** A policy administrator without goal-read permission can change
  the permitted policy without receiving a protected goal amount in the result.

## REQ28-F06 — Keep one goal authority with truthful units and history

**Story US28-F06:** As an authorized goal editor, I want a clear goal and its
history, so that changes are meaningful and do not create competing targets.

**Decision basis:** D16 C06–C10; ADR-0208; P13 campaign goals; P21 planning.

A logical goal SHALL have one authoritative head and immutable attributed
versions. Its identity SHALL distinguish exact subject, purpose, currency and
goal/period meaning. Recurring support and special-purpose goals may coexist;
one shared project does not gain a separate authoritative goal per member.
Campaign/Designation goals SHALL remain Phase 13-owned rather than being copied
to enable missionary editing. Newly entered amounts SHALL be positive, finite,
within the qualified supported range and exactly representable in that currency.
Blank, end, absence and legacy zero SHALL remain distinct. Ordinary edits are
prospective at acceptance, with no implicit backdating, proration, currency change
or scheduled adjustment.

- **AC28-F06-01:** Editing a shared project's goal through two permitted surfaces
  resolves the same logical identity and history rather than two current heads.
- **AC28-F06-02:** An unsupported fractional minor unit, overflow, negative or
  zero new goal is rejected without coercion, rounding or a default USD currency.
- **AC28-F06-03:** Changing a goal creates a prospective version; prior dated
  results retain their applicable goal version and the old version stays
  attributable and readable only within current permissions.

## REQ28-F07 — Save goals once and handle conflicts honestly

**Story US28-F07:** As an authorized goal editor, I want a single reliable Save
and understandable recovery, so that a slow connection cannot overwrite someone
else's change or create duplicate history.

**Decision basis:** D16 C09–C13.

A goal save SHALL bind the reviewed goal identity, base revision, normalized
payload and semantic operation identity. Accepted version, head, required
history/audit and result SHALL commit coherently. Relevant concurrent edits and
current authority SHALL be revalidated at acceptance. Same-intent retry SHALL
recover its original result under current disclosure rights; changed payload
under that identity conflicts. An unchanged save SHALL not create another version.
Turning missionary editing Off preserves goal/history and fences future
unauthorized saves without changing goal visibility or publication.

- **AC28-F07-01:** Two editors saving from the same base cannot silently replace
  one another: one accepted change is retained and the stale conflicting editor
  receives a truthful refresh path with permitted unsaved input preserved.
- **AC28-F07-02:** A lost success response followed by retry creates one version
  and returns the accepted result; a newer version is not overwritten.
- **AC28-F07-03:** When policy revocation wins acceptance order, a stale missionary
  save fails without changing the goal; when Save wins, later revocation preserves
  the accepted version and current reads still enforce present authority.

## REQ28-F08 — Show qualified progress without inventing finance

**Story US28-F08:** As a missionary, I want support progress with clear meaning,
so that I can distinguish what is planned, committed and received.

**Decision basis:** D16 C14–C18; P16; P21 D8–D12; P27 F78/F79.

Every progress comparison SHALL identify a compatible numerator and denominator
with exact scope, Legal Entity, currency, period and basis. It SHALL use complete
qualified source coverage, not a display page or mutable profile counter.
Monthly-equivalent commitments, dated expected occurrences and received money
SHALL remain distinct. Absent, zero, denied or incompatible targets SHALL produce
no ratio. Valid over-goal progress SHALL remain truthful rather than being capped
at 100%. Source corrections update current derived results without rewriting a
dated historical artifact or its goal version.

- **AC28-F08-01:** A 120-unit qualified received amount against a compatible
  100-unit goal displays 120% with the actual amounts; an incompatible currency
  produces no combined percentage.
- **AC28-F08-02:** A recurring monthly-equivalent figure does not sum this month's
  received gifts or claim those commitments are cash available to spend.
- **AC28-F08-03:** A source refund changes the current qualified numerator, while
  an issued historical report retains its stated historical basis and links to
  permitted correction context rather than silently changing bytes.

## REQ28-F09 — Reuse an approved Plan only by deliberate copy

**Story US28-F09:** As an authorized goal editor, I want to copy a compatible
approved Support Plan amount when helpful, so that I do not retype it or create a
second planning process.

**Decision basis:** D16 C15–C17; P21 D8–D12.

**Copy from approved Plan** SHALL be optional and available only with independent
current Plan-read and goal-write authority for the exact compatible scope,
currency and amount basis. The editor SHALL review the candidate amount and exact
approved version before saving. The accepted goal SHALL retain immutable copy
provenance. Later Plan changes SHALL NOT synchronize the goal, and later goal
changes SHALL NOT amend the approved Plan, budget, balance, reserve or
compensation. Manual goal use SHALL remain possible without any Plan.

- **AC28-F09-01:** Copying a compatible approved version saves the reviewed goal
  and provenance without modifying the Plan; a later Plan version leaves that
  goal unchanged.
- **AC28-F09-02:** A denied, unapproved, unavailable or differently scoped Plan
  supplies no amount, default or inferred goal, while ordinary permitted manual
  goal entry remains usable.

## REQ28-F10 — Separate goal editing, disclosure and public publication

**Story US28-F10:** As a missionary, I want to know where my goal appears, so that
an internal edit does not unexpectedly publish private planning information.

**Decision basis:** D16 C17–C20; P21; P22 D6/D13.

Internal goal Save SHALL NOT publish a Page, alter a released public goal version,
share a coach view, create a task, send a notification or change finance. Public
adoption SHALL use the existing authorized publication/release boundary and exact
safe version. Field Account balances, assessments, reserves, availability and
compensation SHALL NOT become public support progress by resemblance or linkage.
Unavailable private data SHALL be safely suppressed rather than replaced by zero.

- **AC28-F10-01:** Saving an internal goal leaves the released public Page and
  its adopted version unchanged until a separate authorized publication action.
- **AC28-F10-02:** A user unable to read the internal amount cannot retrieve it
  through public progress, search, export, cache or an edit-policy response.
- **AC28-F10-03:** The edit flow clearly identifies the goal's scope and explains
  that Save changes the workspace goal; pilot users can distinguish that effect
  from approved finance and public publication without another confirmation step.

## REQ28-F11 — Admit first-support work from complete subject history

**Story US28-F11:** As a missionary, I want a first-support follow-up when someone
first gives qualifying recorded support to my ministry, so that I can respond
without treating their support elsewhere as disqualifying.

**Decision basis:** D19 C01–C10.

The native first-support purpose SHALL require positive qualified monetary
support for the exact typed ministry/project subject, complete owner-certified
recorded history and coherent financial, recognition, attribution and canonical
identity revisions. It SHALL not claim first-ever support or a new donor to the
organization. Pledges, attempts, unsupported pending payment, valuations and
nonpositive corrections are not received support. Subject identity survives
worker succession, names, multiple designations, Page changes, years and currency
changes. Genuine prior support through a qualified recognition path remains
history even where that path never allowed contact.

- **AC28-F11-01:** A donor's first qualified gift to this subject may create work
  even after gifts to another subject; a second designation mapped to the same
  subject does not create another first-support purpose.
- **AC28-F11-02:** Simultaneous first gifts produce one purpose using qualified
  source history, without treating ingestion order as gift chronology.
- **AC28-F11-03:** A promise, failed charge, incomplete import or empty capped
  history produces no verified first-support conclusion or automatic task.

## REQ28-F12 — Preserve first-support purpose identity through repair

**Story US28-F12:** As a missionary, I want first-support work to survive retries
and truthful corrections without repeating completed work, so that my queue is
reliable.

**Decision basis:** D19 C08–C12.

Durable coverage SHALL be keyed to the source-certified canonical supporter,
typed subject and first-support purpose within the tenant/entity scope. Source
event IDs, responsible worker and display task IDs are lineage, not substitute
business identity. Admission SHALL retain its durable task-projection intent.
Historical imports establish baseline without catch-up tasks. A source-invalid
unhandled admission SHALL be withdrawn without recording human completion;
qualified correction may restore that original live purpose or establish its
true later live first support only when no genuine prior support or human handling
contradicts it. A refund of genuine prior support never restarts firstness.

- **AC28-F12-01:** Repeated provider deliveries, responsibility changes and
  optional workflow consumption produce at most one active first-support purpose.
- **AC28-F12-02:** A corrected mistaken-person allocation preserves its audit
  history and permits only owner-proved eligible repair; a historical import or
  replay alone does not create new personal work.
- **AC28-F12-03:** Canonical identity merge reconciles active purpose coverage
  while retaining both real prior interactions; it never creates a third welcome
  task or silently relabels protected history.

## REQ28-F13 — Make personal first-support completion truthful

**Story US28-F13:** As a missionary, I want to finish or decline personal
follow-up without filing a report, so that simple stewardship remains simple.

**Decision basis:** D19 C06/C07/C11/C13/C14; ADR-0183.

First-support work SHALL use the shared closed **Independent follow-up** task
contract. **Done** and **Not needed** are deliberate human dispositions, not
evidence of a conversation, send, receipt, financial resolution or permanent
suppression of other purposes. No narrative is required. Optional actual
interaction recording retains its own audience, occurrence and truth. A source
correction SHALL preserve a separately accepted call, promise or other undertaking
and reconcile any Phase 27 next-action requirement; opening, claiming or
commenting alone does not create such an undertaking. Contact actions require
independent current purpose/channel authority.

- **AC28-F13-01:** Marking Done closes the reviewed personal purpose without
  sending a message, inventing an interaction or changing money or consent.
- **AC28-F13-02:** Conditional Undo appends a correction only when the latest
  disposition, source state and authority remain compatible; it cannot erase
  an actual conversation or recall a message.
- **AC28-F13-03:** An anonymous or contact-ineligible recognition path creates
  no actionable named-contact task or disabled-button substitute; independently
  permitted financial awareness remains available.

## REQ28-F14 — Use explicit special-gift reasons

**Story US28-F14:** As a missionary, I want each special-gift follow-up to explain
why it exists, so that I can act without guessing what an algorithm inferred.

**Decision basis:** D21; D22; D29–D31.

Automatic special-gift eligibility SHALL use only the independently qualified
purpose/amount contracts below. Prior-giving comparisons SHALL NOT decide task
admission, unsolicited suggestions, badges, default prioritization or notices.
The exclusion includes relabeling a historical-comparison score, import marker,
model output or memo as a generic special-gift flag. Ordinary one-time payment,
missing commitment, catching up or paying in advance does not prove additional
support or excess. Authorized historical charts and deliberate user sorting may
remain, without becoming an automatic reason.

- **AC28-F14-01:** Holding the qualifying current source facts fixed while
  changing prior-giving comparison context leaves automatic purpose admission,
  unsolicited highlighting and default priority unchanged.
- **AC28-F14-02:** Every visible reason identifies the actual permitted fact,
  such as donor-stated additional support, a specific one-time need, a configured
  amount or support above a recorded commitment; it does not imply donor intent
  from amount alone.

## REQ28-F15 — Group compatible special gifts in one current task

**Story US28-F15:** As a missionary, I want compatible special gifts from one
supporter together, so that I can handle them once without losing their evidence.

**Decision basis:** D20 C01–C05/C09; D21.

There SHALL be at most one current compatible special-gift task for the same
Tenant, Legal Entity, typed subject, qualified follow-up Party, completion
authority and accountable responsibility scope. Each business contribution,
Party, subject and purpose SHALL have separate stable membership; multiple lines,
reasons, recognition paths, source revisions or deliveries do not multiply it.
Distinct equal-value/date gifts remain distinct. Shared tasks own membership and
reviewed disposition; Phase 28 owns purpose admission, not a second task ledger.
An old task surviving only for an independent undertaking does not automatically
remain the current special-gift group.

- **AC28-F15-01:** Concurrent eligible gifts for one compatible scope join one
  current task with distinct gift members and clear factual reasons.
- **AC28-F15-02:** A new eligible gift after the prior special-gift group finished
  creates or joins the next current group without reopening handled members.
- **AC28-F15-03:** Different subjects, Legal Entities, Parties or incompatible
  responsibility/authority scopes remain separate even when names or amounts
  match.

## REQ28-F16 — Complete exactly the reviewed gift members

**Story US28-F16:** As a missionary, I want Done to cover exactly the gifts I
reviewed, so that a new arrival or hidden item is never silently handled.

**Decision basis:** D20 C06–C10/C17; D32.

A disposition SHALL bind a nonempty definite inspectable set of member identities,
material source/dependency revisions, purpose, responsibility, completion
authority, intended outcome and semantic intent. The server SHALL revalidate that
scope. A material selected change rejects the whole new disposition without
partial coverage; unrelated additions neither invalidate unchanged reviewed work
nor become handled. Exact coverage, history, receipt and residual task state SHALL
commit atomically. Same-intent recovery returns the original result rather than
reevaluating today's group. Hidden/unloaded members SHALL not be silently selected
or disclosed through residue counts.

- **AC28-F16-01:** When gift C arrives while Maya reviews A and B, completing A
  and B succeeds if their relevant facts remain valid; C stays actionable in the
  current group and is never included in that completion receipt.
- **AC28-F16-02:** A relevant correction to B before acceptance rejects the
  entire A/B disposition with no newly completed subset and offers a fresh
  permitted review.
- **AC28-F16-03:** After a lost completion response, retry returns exactly its
  accepted coverage; changing the selected set under the same operation identity
  conflicts.

## REQ28-F17 — Correct grouped work without erasing independent obligations

**Story US28-F17:** As a missionary, I want corrected financial reasons and
mistaken task dispositions handled clearly, so that valid remaining work is not
lost or duplicated.

**Decision basis:** D20 C08/C11/C12; D21; D32.

Source corrections SHALL affect only dependent unhandled automatic reasons or
members. Independent promises, actual interactions, human dispositions and
historical financial evidence remain. A qualified correction may restore an
originally live unconsumed gift-purpose under current eligibility; replay,
historical reclassification or a criterion change alone cannot restore handled
work. Conditional Undo SHALL resolve the current compatible group and preserve
correction lineage rather than reopening a second current copy. If this viewer
has no remaining authorized actionable work, their queue projection SHALL clear
without claiming hidden work is terminal.

- **AC28-F17-01:** Withdrawing one invalid reason leaves another qualified reason
  and any separately promised call intact; no automatic human Done is recorded.
- **AC28-F17-02:** Undo of eligible handled members restores them into the
  existing current compatible group when one exists and retains the original
  task's historical receipt.
- **AC28-F17-03:** Conflicting intervening handling returns a truthful conflict
  and the existing authorized correction path, without changing money or sends.

## REQ28-F18 — Confirm donor-stated additional-support purpose

**Story US28-F18:** As an authorized missionary or staff member, I want to record
an explicit additional-support instruction in one action, so that an eligible
received gift produces understandable follow-up.

**Decision basis:** D29.

Authorized staff and missionaries, when the organization grants the exact
capability, MAY confirm an explicit donor or authorized representative statement
that an eligible positive received gift or exact portion is additional support.
The capability SHALL be distinct from task editing, gift reading, financial
mutation and interaction authorship. One deliberate contextual Save SHALL record
and confirm minimal attributable evidence; no routine second reviewer, private
message body, essay or new checkout question is required. Qualified structured
instructions or a truthful authorized recorder attestation SHALL bind source,
Party/representative standing, method, occurrence precision, recorder and relevant
revisions. This assertion grants no financial allocation or contact authority.

- **AC28-F18-01:** A permitted actor recording a donor's explicit instruction
  against a qualified live gift yields the factual reason **Donor-stated
  additional support** and no money, commitment or receipt change.
- **AC28-F18-02:** A larger gift, nonrecurring payment, generic memo or actor
  lacking the confirmation capability cannot establish this purpose.
- **AC28-F18-03:** The first valid later confirmation may qualify still-unhandled
  originally live money; old handled work or history-only acquisition does not
  become a fresh automatic gift-purpose.

## REQ28-F19 — Keep purpose portions exact and corrections source-owned

**Story US28-F19:** As an authorized purpose recorder, I want partial-gift
instructions represented honestly, so that a purpose does not accidentally apply
to the whole gift.

**Decision basis:** D29; D30; D31; ADR-0208.

A purpose SHALL identify the entire qualified gift scope or an exact supported
positive same-currency portion established by evidence. A purpose amount is not a
financial allocation or second balance. Multiple evidence records or portions
SHALL not duplicate the gift-purpose member. Ambiguous portions, unsupported
precision, cross-currency values and portions exceeding qualified source money
SHALL be rejected or held for source resolution without guessing. Original donor
instruction and its provenance remain distinct from currently surviving monetary
coverage. An ambiguous mixed partial reversal SHALL hold only the affected
reason; Phase 28 SHALL not prorate it itself or copy protected care context.

- **AC28-F19-01:** An explicit 25-unit additional portion of a 100-unit qualified
  gift records that portion without claiming the entire gift or applying 25 units
  to a commitment.
- **AC28-F19-02:** A partial return lacking evidence about the purpose portion
  produces an unresolved affected reason, not a fabricated surviving amount;
  another independently valid reason remains usable.

## REQ28-F20 — Offer tenant-controlled one-time-need follow-up

**Story US28-F20:** As authorized staff, I want to offer follow-up for gifts to a
specific one-time need, so that the organization can support that workflow only
when useful.

**Decision basis:** D30.

One organization-wide **One-time-need gift follow-up** control SHALL start Off.
There are no per-need, donor, missionary or currency exceptions. Enabling SHALL
use the existing automation-management capability and required preview, inert
test and recorded activation; the ordinary flow presents one understandable Turn
on action. The test SHALL create no real gift, task or outward message. Eligible
positive received gifts or exact portions require a documented donor-accepted
specific bounded need, confirmed through the exact purpose capability by
authorized staff or missionaries when permitted. “One-time” describes the need,
not the payment count, campaign end or default designation. Existing qualified
Request/appeal context is reused where applicable; no invented appeal or universal
need registry is required.

- **AC28-F20-01:** A qualified vehicle-repair gift admitted under an enabled
  policy shows **Gift for vehicle repairs**, without requiring additional-support
  wording, mathematical excess or an amount threshold.
- **AC28-F20-02:** When the detailed need is private, the permitted reason is
  **Gift for a one-time need**; private title or context is not exposed.
- **AC28-F20-03:** Changing a need title, closing a funded need or tagging a
  normal gift does not manufacture or invalidate its accepted donor meaning.

## REQ28-F21 — Apply one-time-need policy changes prospectively

**Story US28-F21:** As authorized staff, I want turning one-time-need follow-up
Off to have a predictable effect, so that settings do not erase accepted work or
replay old gifts.

**Decision basis:** D30 C04–C08.

Policy revisions SHALL preserve attributable history and authoritative admission
order. Eligibility binds the first owner-certified live received event and any
first later purpose confirmation within the same enabled interval. Off ends
admission for unadmitted candidates in that interval; accepted purpose intents,
task materialization and qualified repair of their unconsumed reasons survive.
Re-enabling starts a new interval and SHALL not replay an Off interval or
historical gifts. Other independently required reasons and manual work remain
available. Policy uncertainty SHALL not authorize new admission.

- **AC28-F21-01:** If purpose admission wins the race with Off, the accepted task
  still materializes once; if Off wins, the stale candidate is not admitted.
- **AC28-F21-02:** Re-enable does not revive an unadmitted gift from the previous
  interval, while a genuinely new qualifying live gift uses the new interval.
- **AC28-F21-03:** Turning this policy Off does not disable confirmed-excess,
  first-support or independently enabled amount-based reasons.

## REQ28-F22 — Configure an optional inclusive amount rule

**Story US28-F22:** As authorized staff, I want a simple optional amount rule,
so that gifts meeting the organization's threshold can receive follow-up without
guessing from previous giving.

**Decision basis:** D22.

One organization-wide amount-based rule SHALL initially be Off with no suggested
threshold. Staff MAY configure one positive exact supported threshold per
qualified currency through existing automation-management controls. A currency
without a configured amount SHALL supply no amount reason. There are no donor or
subject overrides, FX comparison, cumulative-history threshold or percentage rule.
Qualification SHALL use **greater than or equal to** the threshold against one
contribution's exact Party/subject/currency scope: qualified relevant monetary
allocations excluding fee-cover and unrelated support, before processor fees or
Field Account assessments, after effective monetary corrections; or the exact
P14-certified subject-recognition basis backed by that eligible money. Those
lenses SHALL never be added or arbitrarily prorated from a header credit.

- **AC28-F22-01:** A configured threshold of 100 admits a qualified basis of 100
  and rejects 99.99 in a currency supporting cents; unrelated allocation and
  charitable fee-cover do not push the gift across that threshold.
- **AC28-F22-02:** An unconfigured currency, noncash valuation, expected matching
  gift, payout balance or aggregate of earlier gifts produces no amount reason.
- **AC28-F22-03:** Configuring or removing a threshold changes no other qualifying
  purpose and offers no missionary-facing amount settings.

## REQ28-F23 — Freeze the amount rule at its proper live boundary

**Story US28-F23:** As a missionary, I want amount-based work to retain the rule
that actually admitted it, so that later settings changes do not rewrite my queue
or create historical work.

**Decision basis:** D22.

The source SHALL capture the relevant policy at the first owner-certified eligible
live received/support boundary independently of threshold success and worker or
recognition delay. A first genuine finality event may establish that boundary;
late processing of already eligible money does not. Changed thresholds apply
prospectively. Off or removal of one currency ends that unadmitted interval;
accepted intents and source-qualified correction of originally admitted,
unconsumed work retain their original rule. Re-enabling never revives an old held
or Off cohort. Conclusively invalid corrected reasons are withdrawn; uncertainty
is not zero and handled coverage does not restart.

- **AC28-F23-01:** A gift whose qualified live boundary preceded a threshold
  change retains the captured rule despite delayed recognition or task dispatch.
- **AC28-F23-02:** Removing EUR leaves an accepted EUR intent and its materialization
  recoverable, ends unadmitted EUR candidates and preserves a continuous USD rule.
- **AC28-F23-03:** A correction re-evaluates the captured rule and causal source
  facts without applying today's lower threshold or admitting historical money.

## REQ28-F24 — Recognize any source-confirmed positive excess

**Story US28-F24:** As a missionary, I want confirmed support above a commitment
to have a factual reason, so that even a small real excess is handled consistently.

**Decision basis:** D31.

Any eligible strictly positive excess in the currency's exact supported minor
unit SHALL qualify without a minimum, percentage, epsilon or tenant amount
setting. Phase 16 SHALL own a bounded comparison association and per-gift excess
certificate distinct from fulfillment application capacity. The association SHALL
bind the entire compared portion to lawful source lineage and the exact recurring
occurrence line or whole fixed-pledge designation-line scope, including applicable
future named expectations and valid unscheduled capacity, within one exact Tenant,
Legal Entity and currency; no FX or cross-scope sum is permitted. Matching guesses,
unmatched residual, a reduced pledge total, one paid installment or capped
applications cannot certify excess. Phase 28 consumes the certificate and SHALL
not allocate, reserve or route money.

- **AC28-F24-01:** One positive supported minor unit with a valid certificate
  supplies **Support above the recorded commitment**, regardless of D22 or D30
  settings; zero and negative excess do not.
- **AC28-F24-02:** A fixed pledge with remaining valid future capacity does not
  produce excess merely because its current installment is filled.
- **AC28-F24-03:** An unmatched or ambiguous gift remains unresolved for this
  reason and never becomes “all excess” because no comparison is available.

## REQ28-F25 — Conserve excess across gifts, terms and corrections

**Story US28-F25:** As a finance source owner, I want excess certificates to
conserve real support across ordered gifts and corrections, so that personal
follow-up never rests on a duplicated or retroactively invented amount.

**Decision basis:** D31 C01–C24.

Phase 16 SHALL maintain a durable accepted association order per exact comparison
scope under its existing lock discipline. A first lawful late association appends
at acceptance; receipt dates and worker order SHALL not insert it retrospectively
into an accepted prefix. For qualified exact minor-unit values B (complete prior
compared support), G (this eligible gross-support portion excluding fee-cover,
before processor fees or Field Account assessments) and T (the recorded target
applicable to the original gift), the certificate SHALL equal
`max(B + G - T, 0) - max(B - T, 0)` and satisfy `0 ≤ excess ≤ G`.
The original terms, prefix and result SHALL remain evidence. Corrections SHALL
revalidate all causal dependencies, including earlier gifts; ordinary term
lowering creates no new past excess. Surviving excess SHALL not exceed the original
proved amount unless the owner explicitly supersedes an erroneous certificate.
Expiry or consumption of an old application instruction SHALL not block a
mandatory source correction or erase a lawful historical comparison.

- **AC28-F25-01:** Two 60-unit gifts against a 100-unit target certify zero and
  20 respectively, never 20 each; a later 0.01-unit qualifying gift can certify
  0.01 where that currency supports it.
- **AC28-F25-02:** Reversing the earlier 60-unit gift invalidates dependent excess
  in the second gift even when the second gift's own record did not change; stale
  completion cannot rely on that older certificate.
- **AC28-F25-03:** Lowering the commitment target without new money does not
  create a new gift-purpose. An ambiguous partial return holds affected proof
  rather than silently reallocating later gifts or prorating excess.

## REQ28-F26 — Qualify whole fixed-commitment fulfillment separately

**Story US28-F26:** As a missionary, I want a fulfilled-commitment purpose to
represent the actual completion of the promise, so that I do not congratulate a
supporter for a partial installment or administrative release.

**Decision basis:** D32; P16 fulfillment ownership.

Phase 16 SHALL issue the whole fixed-commitment milestone only for an accepted
positive money-derived application or linked-coverage delta that crosses the
whole applicable positive promise under the same terms. All lines, named
expectations and valid unscheduled capacity SHALL be accounted for within
the pledge's exact Legal Entity and currency; a different currency is not summed
into fulfillment. A term
reduction, release, ending, zero target, paid installment or recurring end is not
that milestone. One continuing fixed pledge SHALL have one automatic fulfillment
purpose; revision, alias, refund/reapply and responsibility changes do not reset
it. A genuinely new pledge has a new purpose. Accepted milestone evidence and
durable consumer intent belong to the owning command, not a side effect of a pure
evaluation or money-posting retry.

- **AC28-F26-01:** The positive final application completing all required pledge
  scope yields one source-certified fulfillment purpose; paying one installment
  while future capacity remains does not.
- **AC28-F26-02:** Releasing an unpaid balance or reducing the pledged amount to
  received coverage produces no automatic “commitment fulfilled” purpose.
- **AC28-F26-03:** A duplicate source event or refund/reapply cycle cannot repeat
  a human-handled milestone; an unhandled corrected purpose preserves its lineage.

## REQ28-F27 — Let tenants combine compatible gift and fulfillment work

**Story US28-F27:** As authorized staff, I want one organization setting for
combining compatible follow-ups, so that missionaries can handle related purposes
together without losing either obligation.

**Decision basis:** D32, organization-wide choice ratified.

One organization-wide setting SHALL offer **Combine compatible follow-ups** or
**Keep separate**. New qualified activations initially combine; an existing
separate deployment SHALL preserve that behavior until staff deliberately choose
otherwise. Unknown or invalid policy safely keeps separate. Separation disables
composition, not either required purpose. No missionary/project exception matrix
is introduced. Combination SHALL be limited to compatible special-gift work and
whole fixed-commitment fulfillment causally linked to the completing gift, with
the same Tenant, Legal Entity, exact subject, Party, current responsibility,
disclosure and Independent follow-up authority. First support, receipts, care,
financial exceptions and unrelated promises SHALL not be swept into this rule.

- **AC28-F27-01:** The same eligible completing gift and compatible fulfilled
  commitment appear in one follow-up with two explicit purposes and separate
  evidence when Combine is effective.
- **AC28-F27-02:** Keep separate presents both required purposes independently
  without suppressing them or altering money; a malformed policy cannot imply
  combined completion authority.
- **AC28-F27-03:** A late milestone cannot reopen a handled gift merely to attach
  it to an unrelated current group; a new joint placement requires currently
  unhandled causally qualifying gift membership.

## REQ28-F28 — Reconcile placement and complete purposes independently

**Story US28-F28:** As a missionary, I want one combined action to have precise
results even when policies or gifts change, so that I can trust what remains.

**Decision basis:** D32 C06–C13; D20.

Current combination policy SHALL govern new and unfinished compatible work through
bounded owner reconciliation, with one active placement per purpose. Keep the
current special-gift anchor; move only unresolved fulfillment placement where
needed. Current policy SHALL fence a joint disposition immediately even while
projection catches up; a stale combine worker cannot override a later Separate
decision. A joint action SHALL bind the exact reviewed purpose/member set and
atomically record separate coverage receipts and resulting residue. Material
selected changes reject the whole new action; unrelated arrivals stay unhandled.
A fulfillment-only residue may stay in its container but SHALL release the current
special-gift grouping slot. Previously accepted dispositions survive later policy
changes. One optional actual interaction may reference explicitly covered
compatible work without inventing separate interactions.

- **AC28-F28-01:** Switching to Separate during a combined review rejects a new
  stale joint completion but permits a newly reviewed valid single-purpose action.
- **AC28-F28-02:** Handling the gift purpose while fulfillment remains leaves
  truthful fulfillment work and allows a later unrelated gift its next current
  special-gift group.
- **AC28-F28-03:** A lost successful joint-response retry recovers the original
  two-purpose result; a later mode change does not re-execute or rewrite it.

## REQ28-F29 — Make missionary offline reporting optional and Off by default

**Story US28-F29:** As authorized staff, I want to enable missionary reports of
actual offline gifts only when appropriate, so that ordinary finance intake stays
simple for organizations that do not need this doorway.

**Decision basis:** D33 C01–C04/C18/C23; P15; P27 F56–F74.

One organization-wide **Allow missionaries to report offline gifts** setting
SHALL initially be Off for new tenants and existing tenants without an explicit
qualified choice. Upgrades preserve a deliberately selected qualified On or Off.
On is necessary but not sufficient for a missionary's current reporting
capability. Staff entry SHALL remain usable without a missionary report. Phase 28
SHALL call the existing Phase 15 operational-intake owner; it SHALL not insert a
financial gift, staging record, parallel intake ledger or task-as-source record.
Enable only the qualified narrow reporting/handling/finance continuation lane,
without requiring every future accounting feature or a new workflow builder.

- **AC28-F29-01:** An Off organization with no retained permitted reports sees
  no unused missionary reporting control, while ordinary giving and staff intake
  remain available.
- **AC28-F29-02:** On plus exact current reporting authority reveals one optional
  action; role name, possession or feature On alone cannot authorize acceptance.
- **AC28-F29-03:** Missing or invalid policy never enables creation, and migration
  does not infer opt-in from old gifts, roles or legacy settings.

## REQ28-F30 — Record actual receipt with honest incomplete facts

**Story US28-F30:** As an authorized missionary, I want a short form for a gift
I actually received, so that I can hand known facts to finance without guessing.

**Decision basis:** D33 C04–C08/C17/C19; P15; P27 F56–F60/F68–F70.

The report SHALL be a deliberate attributed assertion of actual organizational
receipt. A promise or a donor saying a check was mailed is insufficient. The form
SHALL distinguish trusted recorder/tenant/acceptance time from asserted receipt
time and precision, reported receiver/holder and accountable next actor. Unknown
donor, amount, currency, intended Legal Entity, allocation or tender details may
remain explicit in a restricted nonfinancial envelope; required source identity
and accountability remain nonnull. A normalized amount requires known validated
currency and precision; unresolved literal information is an assertion, not money.
No fake Party, zero amount, guessed USD, signature, check photograph, bank/card
data, OCR, routine second approval or compulsory essay is introduced.

- **AC28-F30-01:** Maya can submit an eligible actual receipt with an honestly
  unknown donor or amount, receiving an attributable operational report rather
  than a fabricated financial record.
- **AC28-F30-02:** Selecting another reported holder records a validated
  assertion without granting that person access or proving chain of custody.
- **AC28-F30-03:** A date-only or approximate reported receipt retains its
  precision; the server does not manufacture an exact historical timestamp.

## REQ28-F31 — Continue the same intake and keep handling separate

**Story US28-F31:** As finance staff, I want to continue the same reported item,
so that Maya does not re-enter it and recording money does not hide unfinished
physical handling.

**Decision basis:** D33 C12–C16; P27 F61–F67.

Finance SHALL continue or exactly reconcile the same Phase 15 intake through its
qualified batch/commit path. Lineage SHALL survive splits, moves, carry-forward,
corrections and linking an already-posted result without reposting or reissuing
receipts. Similar amount, name, date or check number is not exact reconciliation.
Independent reports retain separate origins until owner-qualified duplicate
resolution; neither universal one-report/one-header cardinality nor a general
matching engine is presumed. Financial recording, reported possession/transfer,
deposit, clearance, commitment and fulfillment SHALL remain separate. Each
accepted report SHALL have qualified next responsibility or an owned unresolved
exception using existing source work, not a guessed staff audience.

- **AC28-F31-01:** Recording the gift resolves exactly covered recording work
  while **Handling still needed** remains if applicable; completing transfer
  first does not post money.
- **AC28-F31-02:** Exactly reconciling an already-posted check links the result
  and preserves both report origins without creating another contribution,
  commitment application or receipt.
- **AC28-F31-03:** Return, loss, dispute, rejection, duplicate or mistake retains
  attributable history and precise remaining work; reversal or NSF does not
  resurrect physical possession.

## REQ28-F32 — Preserve accepted reports across Off, retries and correction

**Story US28-F32:** As a missionary, I want clear report status and safe recovery,
so that a disabled setting or interrupted connection does not lose an accepted
handoff or create it twice.

**Decision basis:** D33 C09–C11/C15/C17/C20/C23.

Policy changes and report admission SHALL share an authoritative acceptance fence.
Off stops new missionary acceptance, including stale forms, but preserves accepted
reports, staff processing and independently permitted reads/corrections/handling.
Accepted report, required history, result receipt and durable accountable work
intent SHALL commit coherently. Same-intent recovery returns an earlier accepted
result even after Off under current read rights; changed payload conflicts. An
Off rejection is a terminal no-effect outcome, never queued for On. An intervening
Off/On cycle requires fresh deliberate review and a new intent for a previously
unaccepted form. Older actual receipts may be deliberately reported while
currently permitted with their real occurrence date. Closing a submitted form is
not cancellation of an accepted or indeterminate command.

- **AC28-F32-01:** If acceptance wins the Off race, **Awaiting finance** remains
  recoverable; if Off wins, no report is created and later On does not replay it.
- **AC28-F32-02:** A timeout displays an unknown outcome with same-operation
  Check status/Retry; it does not claim failure or invite duplicate submission.
- **AC28-F32-03:** **Recorded by finance** and remaining handling are shown as
  separately permitted facts; reporting alone changes no received total, deposit,
  fulfillment, receipt, acknowledgment or donor message.

## REQ28-F33 — Keep missed recurring gifts informational

**Story US28-F33:** As a missionary, I want to see a confirmed missed gift and the
next scheduled gift, so that I can understand the situation and choose whether
personal follow-up would help.

**Decision basis:** D40; completeness C05; P16.

When Phase 16 confirms that a scheduled automatic gift was not received after its
qualified recovery ended and confirms regular giving remains scheduled, the
permitted support view SHALL show those separate facts and the current next
scheduled gift. This condition alone SHALL create no automatic missionary review,
outreach task or donor message. Maya MAY deliberately add ordinary authorized
follow-up. Generic action-required status, missed-count thresholds or missing
observations SHALL not manufacture a missionary obligation. Provider/payment
repair, manual-expectation review, stale-source incidents and independently
established source duties retain their existing exact owners.

- **AC28-F33-01:** A qualified missed occurrence with a next regular scheduled
  occurrence appears informationally and leaves the missionary task count
  unchanged until a deliberate permitted manual task is added.
- **AC28-F33-02:** Pending recovery, stale/unknown source state, a manual expected
  gift or canceled future giving is not presented as the same confirmed-miss-plus-
  next-scheduled condition.
- **AC28-F33-03:** Late evidence proving pre-closure success corrects the source
  occurrence and permitted display; it does not record a fictional human action
  or create a fresh task from replay.

## REQ28-F34 — Control new missed-gift notices without hiding truth

**Story US28-F34:** As authorized staff, I want to control new informational
missed-gift notices, so that attention fits the organization without suppressing
financial facts.

**Decision basis:** D40; P17/P6 notification ownership; 2026-11-30 founder amendments (REQ28-F45), which replaced D40's in-product-only limit.

One organization-wide **New missed-gift notices** control SHALL govern the
optional missionary notification-plan slot, in-app and by email. It is the
REQ28-F45 organization ceiling for the **Recurring payment permanently failed**
category. It starts On at qualified
Live activation and preserves an explicit Off choice. Off SHALL stop new notices,
including accepted but unpublished queued candidates, at the actual publication
boundary without rewriting sealed plans. Existing published history retains its
ordinary lifecycle. On SHALL not replay suppressed or historical notices. The
control SHALL not erase payment facts, next schedule, tasks, consent or donor
communications. Each authorized missionary SHALL set their own in-app and email
choice for this event under REQ28-F45, only within what the organization allows.
No per-missionary threshold or retry calendar is
added; notification preference is never authority to inspect a source.

- **AC28-F34-01:** Off accepted before publication suppresses the queued notice
  but leaves authorized recurring-support facts and existing tasks unchanged.
- **AC28-F34-02:** Re-enable admits only qualified new candidates, without
  replaying the suppressed occurrence or changing donor notification policy.
- **AC28-F34-03:** A notice contains only currently permitted facts and opens the
  existing authorized source view; expired access removes forbidden content.

## REQ28-F35 — Use organization-selected correction approval policy

**Story US28-F35:** As authorized finance staff, I want posted-gift corrections
to use the organization's approval policy, so that a small team can work simply
while stronger required controls remain intact.

**Decision basis:** D48; P13 D5; P12; ADR-0009/ADR-0206.

Phase 13/12 SHALL own the applicable organization policy for staff-initiated
posted-gift corrections. The light new-organization default SHALL not impose a
blanket second approver. Organizations MAY require a different authorized human
generally or for supported categories/qualified amount thresholds through existing
policy capabilities. No arbitrary workflow builder or per-correction bypass is
added. Mandatory money-out/risk controls, exact current financial capabilities,
required reason, immutable history, concurrency and idempotency remain. Required
independence SHALL use canonical human identity; another role, profile or session
does not make the requester a different approver. Authenticated provider/bank
settlement, return or dispute evidence follows its own source correction path
without waiting for staff ceremony.

- **AC28-F35-01:** A permitted ordinary correction under the light policy offers
  **Apply correction** after its before/after review and reason; a correction
  requiring approval offers **Request approval** and truthful Awaiting approval.
- **AC28-F35-02:** Mandatory stronger controls remain effective despite relaxed
  tenant policy, and an alternate profile for the same human cannot satisfy a
  required independent approval.
- **AC28-F35-03:** A missionary's report, goal or task authority grants no posted
  correction, refund, receipt or approval capability.

## REQ28-F36 — Revalidate corrections at application without rewriting history

**Story US28-F36:** As finance staff, I want a reviewed correction to respect
current policy and exact source facts when applied, so that waiting or retrying
cannot bypass a changed rule or alter the wrong gift.

**Decision basis:** D48; D49; ADR-0206; 2026-11-30 founder ruling (ADR-0245, #2896), which made one approver the answer when no policy is saved.

Application SHALL re-prove current policy, canonical actor/approver, exact source
and material revision. A stricter effective policy governs uncommitted work; a
relaxed policy SHALL not automatically apply a waiting request. An authorized
deliberate continuation may use the same operation with renewed review when
required. Posted corrections SHALL append exact source changes and preserve
original facts, reason and before/after evidence; they SHALL not edit posted rows
in place. Existing qualified tenant policy SHALL survive upgrade. An
organization with no saved policy SHALL be answered as one approver
(`one_approver`): a person who holds the approval capability may act directly,
and everyone else still requests approval. New organizations SHALL be created
with that choice saved. An invalid or unknown saved policy SHALL not be
interpreted as permission to bypass approval.

- **AC28-F36-01:** Tightening approval policy while a correction is waiting
  prevents its unapproved application; relaxing policy leaves it waiting until a
  currently authorized human deliberately continues.
- **AC28-F36-02:** Lost-response recovery returns one applied correction rather
  than another reversal or refund; a changed reviewed payload conflicts.
- **AC28-F36-03:** A correction to intake assertions cannot mutate posted money;
  completed financial correction history remains unchanged by later policy edits.

## REQ28-F37 — Preserve accepted gift campaign attribution

**Story US28-F37:** As finance staff, I want source-code campaign changes to
affect future attribution without rewriting earlier gifts, so that campaign
reporting remains explainable.

**Decision basis:** D49; E7 reconciliation; P13 D14/D13.

An accepted gift's campaign association, including known no-campaign, SHALL remain
its Phase 13-owned reporting fact when a source code is reassigned. Source-code
mapping changes SHALL be prospective at the qualified producer's authoritative
campaign-association event. Each producer SHALL name that event and distinguish
capture-time source-code facts from an actually accepted campaign association.
Late processing, provider retry, historical import or caller backdating SHALL not
replace accepted association with today's registry. Where no earlier accepted
campaign fact exists, a preview SHALL not be fabricated as historical authority.
Known absence SHALL remain distinct from unknown legacy provenance. Mapping may
change after gifts exist; preservation applies to gift evidence, not a permanent
ban on editing the operational map.

- **AC28-F37-01:** After changing code X from campaign A to B, a prior accepted A
  gift remains A, a prior known-no-campaign gift remains none, and a newly accepted
  applicable gift receives B under its producer's qualified boundary.
- **AC28-F37-02:** Replaying the earlier gift's delivery after remapping does not
  reclassify it; unresolved legacy attribution is shown incomplete/unavailable
  rather than silently assigned B or classified as known none.
- **AC28-F37-03:** The staff mapping editor explains **Earlier gifts keep their
  recorded campaign** and changes no posted money, designation or donor credit.

## REQ28-F38 — Correct campaign attribution deliberately and independently

**Story US28-F38:** As authorized finance staff, I want to correct a gift's
campaign without falsifying its source code, so that a real attribution mistake
can be repaired permanently.

**Decision basis:** D48/D49; P13 correction ownership; ADR-0206.

A campaign-only correction SHALL be a deliberate Phase 13 append-only operation
with exact selected gift/line scope, current permission, before/after evidence,
required reason and applicable correction-approval policy. It SHALL preserve the
truthful source code and original campaign history; changing a code merely to
force a campaign is not the required correction path. Current effective reports
SHALL include accepted corrections; issued historical artifacts remain immutable.
Campaign correction SHALL not change received money, designation allocation,
recognition, commitment or fulfillment. Existing qualified bulk correction may
retain its per-item outcome semantics; this requirement adds no bulk engine.

- **AC28-F38-01:** Correcting one accepted gift from A to B changes its effective
  campaign reporting and records the original A plus reason while its monetary
  totals, designation, credit and commitment coverage remain unchanged.
- **AC28-F38-02:** A rejected, stale or unauthorized correction has no effect;
  successful retry recovers one accepted correction under current disclosure.
- **AC28-F38-03:** Previously issued report artifacts retain their stated source
  basis; a current adjusted view can explain the later correction without silently
  altering the earlier artifact.

## REQ28-F39 — Retain recurring origin and independent gift attribution

**Story US28-F39:** As finance staff, I want recurring installments to retain
their accepted origin and independently recorded gifts to retain theirs, so that
matching fulfillment never rewrites why a gift was given.

**Decision basis:** D50; E7 reconciliation; P16 term/occurrence/fulfillment.

A source-generated recurring installment SHALL inherit the applicable accepted
line, term and occurrence campaign association, including known none. Changing a
tracking-code map, amount, schedule, payment method, provider or pause/resume
SHALL not silently adopt a new campaign. A deliberate Phase 16 prospective
attribution amendment MAY affect explicitly identified future eligible occurrences
and SHALL preview the first affected occurrence; accepted/in-flight occurrences
retain their frozen lineage. Historical money changes only by the applicable
Phase 13 correction. An independently recorded gift later matched toward a
commitment SHALL retain its own accepted campaign; matching changes coverage,
not money origin. Cancel and fresh Restart giving use fresh authorization;
pause/resume remains continuation.

- **AC28-F39-01:** Code X moves A to B while a recurring line accepted under A
  continues; its generated installments remain A until a deliberate qualified
  prospective line amendment affects an eligible future occurrence.
- **AC28-F39-02:** A separately accepted B gift matched to that A commitment
  stays B and supplies exactly qualified fulfillment once; it is not relabeled A
  or counted twice.
- **AC28-F39-03:** Retry, delayed callback or provider replacement preserves an
  accepted occurrence's attribution. Retiring a code or archiving a campaign does
  not itself cancel, redirect or reclassify continuing support.

## REQ28-F40 — Explain current hierarchy and historical report bases

**Story US28-F40:** As finance staff, I want campaign and subtree totals with a
clear time basis, so that structural changes are useful without rewriting closed
history or double-counting gifts.

**Decision basis:** D49/D50; E7 reconciliation; P13 D13; P27 F78/F79.

Each gift retains its accepted/effectively corrected campaign node. Current
structural subtree reporting SHALL use the current authorized campaign hierarchy;
moving a node can change ancestor totals without changing gift attribution.
**This campaign only** and **Including sub-campaigns** SHALL remain distinct
measures over a distinct qualified line set, not parent-own plus child totals.
Closed/archived hierarchy protection SHALL cover changes to ancestors or subtrees
that would alter protected historical meaning. Dated closures and issued
artifacts SHALL retain their exact hierarchy/source basis and never rebuild
against today's tree. Reconciliation SHALL include known-no-campaign amounts as
a valid bucket per currency and scope; unknown coverage prevents an assertion of
complete reconciliation. Visibility filters precede aggregation.

- **AC28-F40-01:** Moving an open node changes applicable current ancestor totals
  while the gift's campaign node remains unchanged and each source line counts
  once in the selected subtree.
- **AC28-F40-02:** An ancestor move cannot bypass closed/archived protection; an
  earlier issued hierarchy report retains its historical figures and basis.
- **AC28-F40-03:** Qualified campaign buckets plus qualified known-none equal
  the same scoped complete financial source total per currency; unknown
  attribution is not silently included in the none bucket to force equality.

## REQ28-F41 — Enforce source contracts and tenant-safe resulting states

**Story US28-F41:** As a tenant administrator, I want every source and alternate
entry path to enforce the same scope and authority, so that a permitted update
cannot turn a safe record into an unauthorized one.

**Decision basis:** D16; D19–D22; D29–D33; D40; D48–D50; P12; ADR-0206/0208.

Owner contracts SHALL define required identity, Tenant, Legal Entity where
applicable, typed subject, Party, currency/unit, source fact kind, accepted
revision, provenance, live/history cohort, current validity and lawful correction
lineage. Mandatory relationships SHALL be nonnull at their proper owner boundary;
restricted incomplete intake is not a nullable financial root. Same-tenant
relationships and semantic uniqueness SHALL be enforced structurally where
possible. Actor, recorder, tenant and audit attribution SHALL derive from trusted
current context; a selected subject/holder/approver SHALL be independently
validated. Required immutable finance, assertions and history SHALL not be
destroyed by relationship cascades. Exact currency validation precedes coercion.

Coarse tenant RLS SHALL backstop fine-grained Phase 12 purpose/field authority.
Qualification SHALL inspect grants, effective old-row and new-row policy
behavior, SELECT requirements, views, RPC/function ownership, privileged service
paths, imports, repair and export. Omitted explicit WITH CHECK alone is not proof
of a defect where applicable PostgreSQL policy inheritance supplies the check;
tests SHALL prove actual forbidden resulting states are impossible. Legacy
role-based routes, public projections and direct browser mutation paths SHALL be
converged or fenced before affected activation.

- **AC28-F41-01:** Hostile requests cannot substitute another tenant, Legal
  Entity, Party, owner, source revision or approver through any exposed or
  privileged path, including updates to previously permitted rows.
- **AC28-F41-02:** Database/command tests prove forbidden cross-tenant references,
  duplicate current goal heads, duplicate purpose coverage and destructive
  attribution changes are rejected, not merely hidden by the UI.
- **AC28-F41-03:** Current hosted grants/RLS and service-path evidence qualify the
  intended boundary independently of migration text or a passing mock test.

## REQ28-F42 — Commit durable effects and recover without duplicate business work

**Story US28-F42:** As a missionary or staff operator, I want accepted actions to
remain recoverable after a failure, so that fixing the display never repeats
money or personal work.

**Decision basis:** D16; D19–D22; D29–D33; D40; D48–D50.

Each authoritative owner SHALL atomically accept its business effect, required
history/semantic receipt and required durable identifier-only consumer intent.
Cross-owner delivery MAY be asynchronous through existing dispatch/reconciliation;
no distributed transaction or best-effort-only event is presumed. Financial
posting SHALL not await recognition or task projection. Admission and disposition
SHALL re-prove relevant source dependencies and current authority after waits
under the owning invalidation fences. Same business purpose SHALL remain
deduplicated across transport keys, workflows, retries and aliases. Reads of old
receipts SHALL use current disclosure. Required minimal dedupe evidence SHALL
survive lawful PII redaction without restoring private payloads.

- **AC28-F42-01:** A failure after source commit but before task projection is
  repaired from the original durable intent into one task member without
  reposting money or generating another purpose.
- **AC28-F42-02:** Revocation or material source correction winning the acceptance
  order rejects a stale action even if its initial check passed; harmless
  unrelated changes do not unnecessarily invalidate the reviewed scope.
- **AC28-F42-03:** Duplicate/out-of-order delivery and restore preserve consumed
  purpose identities, current Off policies and completed human history; replay
  cannot recreate effects from deleted personal data.

## REQ28-F43 — Deliver clear, accessible and safe everyday flows

**Story US28-F43:** As a missionary using a phone or assistive technology, I want
compact understandable support actions and statuses, so that I can work reliably
with limited attention or connectivity.

**Decision basis:** D16; D19–D22; D29–D33; D40; D48–D50.

Flows SHALL reuse the existing design system and source record/task surfaces.
Expose relevant optional settings through their current owners; do not create a
finance setup wizard for missionaries. Show factual purpose, exact selected scope,
clear current next action and authoritative Save/Done feedback. Distinguish
unsent, saving, accepted, definitively rejected, unknown outcome, unavailable,
conflict and denied. Avoid mandatory narrative or redundant confirmation for
ordinary actions. Preserve international names/text, qualified currencies and
owner calendars; dates SHALL not silently change because of device timezone.
Supported keyboard, screen reader, focus, status announcements, contrast, reflow
and phone interaction SHALL work. Account/tenant changes or revocation SHALL clear
forbidden content and prevent late responses from displaying prior-context data.
No sensitive persistent offline queue or automatic replay of rejected actions is
introduced.

- **AC28-F43-01:** Actual phone and assistive journeys can find a reason, inspect
  exact reviewed members, complete permitted work and recover an unknown result
  without a hidden hover-only control, color-only state or duplicate action.
- **AC28-F43-02:** Users can correctly distinguish goal Save from publication,
  gift report from financial posting, Done from sending, and notices Off from
  erasing financial facts in observed task-based usability checks.
- **AC28-F43-03:** Switching tenant/account during an outstanding response neither
  displays the old private result nor submits its action in the new context.

## REQ28-F44 — Qualify source lanes, migration and measurable operation

**Story US28-F44:** As an operations owner, I want explicit activation evidence
and bounded recovery, so that incomplete legacy behavior cannot masquerade as a
reliable financial workspace.

**Decision basis:** D16; D19–D22; D29–D33; D40; D48–D50; E7 reconciliation.

Each affected source lane SHALL activate only after its real producer, exact
owner adapter, authority/fence, coherent revision contract, semantic uniqueness,
history baseline, alternate-path closure, failure recovery and composed user
journey are qualified. Existing examples, static migrations and finite models do
not prove deployed behavior. Source ownership and product semantics above are
settled; missing producer evidence creates a bounded implementation/proof task,
not a new product-policy choice or a permanent omission of required reporting.
Migration SHALL inventory legacy units, counters, assignments, task history and
source provenance; backfill only proved facts without retrospective task floods,
fabricated campaign attribution or guessed opt-in. Mixed versions and restore
SHALL preserve current restrictions and consumed identities. Kill switches fence
unsafe admission while retaining lawful accepted work and staff recovery.

Before activation, each owner SHALL publish numeric payload/page/batch/retry
ceilings and query/command/recovery budgets with units, measured on realistic
skewed tenant workloads, and prove below/at/above behavior. Implementations SHALL
use bounded indexed reads/reconciliation and tenant-fair backpressure; they SHALL
not scan full history per visible card, silently truncate evidence or drop tiny
eligible gifts to meet capacity. Named maintainers SHALL own the adopted signals
below through existing operational/support channels. Monitoring is not a substitute
for prevention of known authorization or integrity defects.

- **AC28-F44-01:** Activation evidence includes positive/negative source proofs,
  actual database and alternate-path authorization tests, exact-unit boundaries,
  controlled acceptance races, idempotent recovery, restore, accessibility and
  source-shaped performance results for the specific enabled lane.
- **AC28-F44-02:** Unproved historical rows are quarantined for owner resolution
  without guessed money units, campaign origin or new follow-up; independently
  qualified rows and ordinary authorized work remain usable.
- **AC28-F44-03:** Failure exercises trigger the stated owner response below and
  preserve financial facts, source history and purpose identities during recovery.

| Adopted signal                                                                                                                                                          | Threshold                                                                                                          | Accountable functional owner                                 | Required response                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unauthorized/cross-tenant source effect or disclosure; duplicate handled effect; precision/conservation failure; competing goal heads; missing required committed audit | Any confirmed occurrence/invariant violation                                                                       | P12 security owner and affected P13/P15/P16/P28 source owner | Fence the affected path, preserve lawful evidence, assess scope and repair through owner commands before reactivation. Do not change money or introduce a minimum threshold as a workaround. |
| Accepted special-gift intent without projected/reconciled task state                                                                                                    | Oldest age exceeds 5 minutes for two consecutive 1-minute checks                                                   | P28 operations on-call                                       | Inspect source cursor/queue and retry the original durable intent; escalate an unavailable dependency without creating a manual duplicate.                                                   |
| Comparison correction accepted but affected excess proof not reconciled                                                                                                 | Oldest age exceeds 1 minute for two consecutive 1-minute checks                                                    | P16 operations on-call                                       | Verify stale-proof action fencing, pause affected reason use if needed and reconcile exact dependencies. Any stale acceptance is an immediate integrity incident.                            |
| Qualified lane cannot produce required comparison evidence                                                                                                              | Sustained for more than 15 minutes                                                                                 | P16 integration owner                                        | Diagnose source authority/completeness, mark only the affected lane unavailable and repair; never infer excess from unmatched money.                                                         |
| Accepted intake work intent has no projection progress                                                                                                                  | Older than 5 minutes, or any terminal retry failure                                                                | P15 operations owner                                         | Use the existing bounded recovery and show honest updating; do not resubmit the report or repost money.                                                                                      |
| Same-intent intake recovery fails repeatedly                                                                                                                            | Three consecutive failed attempts                                                                                  | P15 operations owner                                         | Stop noisy retries and route an owned exception using supported diagnostic/recovery actions.                                                                                                 |
| Accepted intake exceeds its existing next-action deadline without progress                                                                                              | First missed applicable configured deadline                                                                        | Tenant finance operations owner                              | Review responsibility and actual remaining work, then reassign/escalate through existing routing without a new global due date.                                                              |
| Goal derivative differs from current source after successful repair read                                                                                                | One confirmed mismatch                                                                                             | P28 projection owner                                         | Invalidate/quarantine the derivative, show source-current or unavailable truth and repair the stale writer.                                                                                  |
| Duplicate/malformed comparison-source input                                                                                                                             | Any schema violation; duplicate rate above the qualified adapter baseline for 15 minutes                           | Financial integration owner                                  | Quarantine malformed input, preserve idempotent results and reconcile adapter/delivery behavior; a duplicate is not a new gift.                                                              |
| Incorrect financial meaning in user feedback, or a blocking supported accessibility flow                                                                                | Any credible unsafe misunderstanding or reproducible blocking failure                                              | Missionary product/UX and accessibility owners               | Contain the affected presentation, correct it and repeat the actual journey before wider activation.                                                                                         |
| Correct small-excess work repeatedly reported unhelpful                                                                                                                 | Three independent eligible-user complaints in a rolling 30 days; any wrong amount/meaning investigated immediately | Missionary product owner and UX lead                         | Review minimized evidence and grouping with users; any materiality-rule change requires a new explicit product decision.                                                                     |
| Workload outside qualified envelope                                                                                                                                     | Any declared capacity limit exceeded, or p95 duration above the approved release budget for 15 minutes             | Platform performance owner                                   | Bound jobs, apply tenant-fair backpressure and qualify additional capacity while preserving truth and authority fences.                                                                      |

## REQ28-F45 — Notify missionaries on gifts, reversals, and recurring changes with tenant ceiling and per-event preferences

**Story US28-F45:** As a missionary, I want per-event control over in-app and email notifications (within the events and channels my organization enables) for approved gifts, gift reversals, permanent recurring payment failures, and recurring pauses or cancellations, with grouped check-batch emails, so that I stay informed without inbox spam.

**Decision basis:** 2026-11-30 founder amendments; P13/P15/P16/P21 source occurrences; P17/P6 governed delivery (in-app and Resend email).

Missionary support-event notifications across five canonical event categories SHALL follow a **two-tier subtract-only model** (organization ceiling → missionary per-event preference) routed through Phase 17/6:

1. **Five support-event categories (all default ON for both in-app and Resend email):** (a) **Approved gifts** (`missionary_gift_received_v1` — card/wallet payment succeeded, ACH cleared/succeeded, Finance-posted Phase 15 offline gift batch, or finalized D21 noncash proceeds manifest), (b) **Gift reversals** (`missionary_gift_reversed_v1` — refund, chargeback, ACH return, bounced check/NSF, or void), (c) **Recurring payment permanently failed** (`recurring_occurrence_missed_v1` terminal `Missed` occurrence only — zero per-attempt retry noise), (d) **Recurring gift paused** (`missionary_recurring_paused_v1`), and (e) **Recurring gift canceled** (`missionary_recurring_canceled_v1`).
2. **Tenant ceiling (organization policy):** Authorized organization administrators SHALL be able to enable or disable each event category and choose which channels (in-app and/or Resend email) are allowed for each category. Any category or channel disabled by the organization SHALL remain unavailable to missionaries in that organization.
3. **Missionary per-event preference (within tenant ceiling):** For each event category permitted by the organization, each authorized missionary SHALL independently configure **in-app** (on/off, when allowed by tenant) and **Resend email** (**immediate**, **daily summary**, or **off**, when allowed by tenant), defaulting to **in-app + immediate Resend email**; preference changes SHALL never widen tenant ceilings or underlying data access.
4. **Grouping and non-negotiable safety floors:** Multiple approved gifts posted together in one offline check/gift batch for the same authorized missionary assignment SHALL group into **one** email rather than sending a separate email per gift, while each gift remains individually inspectable in-app. Privacy and anonymity rules SHALL apply before emission and rendering: anonymous or private supporters remain anonymous, donor contact fields and raw bank/processor decline codes stay excluded, calm factual wording is used everywhere with zero automatic outreach tasks, and revoked assignment access stops future notifications immediately.

- **AC28-F45-01:** Given an online card gift succeeds or an ACH gift clears for an authorized missionary assignment under default settings, when the gift credits the live support account balance, then the missionary receives an immediate in-app notification and a Resend email showing only permitted supporter and gift details.
- **AC28-F45-02:** Given Finance posts an offline check batch containing fifteen gifts for the same missionary assignment, when the batch commits under default immediate settings, then the missionary receives one grouped Resend email summarizing the batch while all fifteen gifts are individually visible in-app and in the live account balance.
- **AC28-F45-03:** Given a previously credited gift is later refunded, returned, or bounced, or a recurring gift terminally fails after retries, pauses, or cancels under default settings, when the source occurrence commits, then the live balance/schedule updates transparently and the missionary receives an in-app and Resend email notification (following the tenant ceiling and that event's missionary preference) with calm factual copy and no raw bank/processor decline details or automatic outreach tasks.
- **AC28-F45-04:** Given an organization disables a category or email channel (for example, turning off cancellation emails) or a missionary sets per-event preferences within the enabled scope (for example, immediate email for approved gifts, daily summary for reversals, and in-app only for recurring pauses), when subsequent events occur, then delivery obeys the intersection of tenant ceiling and per-event missionary preference while keeping anonymous/private supporters anonymous across every channel.
