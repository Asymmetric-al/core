# Files and Documents — implementation tasks

All tasks are unchecked future implementation and qualification. This publication executes no feature, migration, provider action or user study. Every listed AC range is inclusive; complete normative clauses remain binding. Dependencies are local checklist IDs, not an external implementation-ticket graph. A conditional future cohort does not block an independently qualified source.

For each behavior task, use red–green–refactor at the confirmed source-command/query/file-serving seam, keeping actual orchestration with controlled faults. Supply real-role database/concurrency, native Auth/Storage and provider proof for claims about those boundaries. Playwright/axe, manual keyboard/AT and intended-user evidence are separate. Run focused checks before applicable repository checks. Mocks, serial models, skipped mandatory fixtures and documentation validation cannot complete native qualification.

- [ ] 1.1 Register source profiles and exact prerequisites.
  - **REQ slice:** REQ29-P01, REQ29-P18, REQ29-D02, REQ29-D24.
  - **AC slice:** AC29-P01-01 through AC29-P01-05; AC29-P18-01 through AC29-P18-04; AC29-D02-01 through AC29-D02-05; AC29-D24-01, AC29-D24-09, AC29-D24-10, AC29-D24-11.
  - **Dependencies:** None.
  - **Verification:** Reconcile all 23 existing and 11 future consumers, current producers, missing policy facts and capable safe repair. Unsupported future lanes must not block independent qualified foundation work.

- [ ] 1.2 Implement trusted native actor and Tenant context.
  - **REQ slice:** REQ29-P02, REQ29-D24.
  - **AC slice:** AC29-P02-01 through AC29-P02-06; AC29-D24-02.
  - **Dependencies:** 1.1.
  - **Verification:** Test real two-Tenant staff, limited recipients, no-Party and qualified NHI; current capability after waits, application/database agreement and pooled reset on success/error/cancel/retry. A service credential is not business authority.

- [ ] 1.3 Enforce logical integrity and every database door.
  - **REQ slice:** REQ29-P03, REQ29-D01, REQ29-D24.
  - **AC slice:** AC29-P03-01 through AC29-P03-06; AC29-D01-01 through AC29-D01-05; AC29-D24-03.
  - **Dependencies:** 1.1,1.2.
  - **Verification:** Test null-complete same-scope constraints, immutable attribution, safe deletion, global definitions and actual grants/roles/views/functions/Storage, including trigger-result rows and zero-row failure.

- [ ] 1.4 Implement coherent semantic commands and recovery.
  - **REQ slice:** REQ29-P05, REQ29-P06, REQ29-P07, REQ29-P08, REQ29-P10.
  - **AC slice:** AC29-P05-01 through AC29-P05-06; AC29-P06-01, AC29-P06-03, AC29-P06-04, AC29-P06-05; AC29-P07-01 through AC29-P07-05; AC29-P08-01 through AC29-P08-05; AC29-P10-01 through AC29-P10-05.
  - **Dependencies:** 1.2,1.3.
  - **Verification:** Test matching original result before new eligibility, changed intent, source equivalence across keys, complete no-op versus equal-display correction, ABA and expired control evidence. Inject precommit/postcommit/refresh faults and actual after-wait clocks.

- [ ] 1.5 Implement current queries projections and serving admission.
  - **REQ slice:** REQ29-P04, REQ29-P13, REQ29-D08, REQ29-D09.
  - **AC slice:** AC29-P04-01 through AC29-P04-06; AC29-P13-01, AC29-P13-03; AC29-D08-01, AC29-D08-04, AC29-D08-05; AC29-D09-02, AC29-D09-05.
  - **Dependencies:** 1.2,1.3.
  - **Verification:** Test authorization before counts/serialization, stable unique keyset paging, current per-page/chunk checks, set-wise governance, exact R6 exceptions and late-response/cache fencing. Deny raw alternate doors.

- [ ] 1.6 Implement accountable source operation recovery.
  - **REQ slice:** REQ29-P14, REQ29-D23.
  - **AC slice:** AC29-P14-01 through AC29-P14-05; AC29-D23-04, AC29-D23-05, AC29-D23-06, AC29-D23-08, AC29-D23-09, AC29-D23-10.
  - **Dependencies:** 1.4,1.5.
  - **Verification:** Test departed owners, bounded failure/unknown diagnosis, source-authorized repair, safe telemetry and kill switches. Known success survives refresh failure; normal repair needs no direct production SQL.

- [ ] 2.1 Implement source-admitted private intake and resume.
  - **Progress:** Slice AL-2437 (custody, not complete): `private.stored_files` starts an upload for one registered kind, declared type and size, an unkept upload is cleaned up, and one person has at most 20 unfinished uploads. Exact intake resume and grant reissue are open. So is AC29-D03-03 for an upload that still runs a day after its link ended.
  - **REQ slice:** REQ29-D03.
  - **AC slice:** AC29-D03-01 through AC29-D03-05.
  - **Dependencies:** 1.1,1.2,1.3,1.4.
  - **Verification:** Test actual grant issue/reissue ambiguity, exact intake resume, expired intent, interrupted transfers and finite limits. Reconcile before reminting; expiry is not proof that admitted writers stopped.

- [ ] 2.2 Verify immutable receipt and admit references coherently.
  - **Progress:** Slice AL-2437 (custody, not complete): the server reads the bytes back, records type, size, digest and the generation of the object, and a feature keeps the file in the transaction of its own row. The file is type checked, not scanned.
  - **REQ slice:** REQ29-D04, REQ29-D11.
  - **AC slice:** AC29-D04-01 through AC29-D04-06; AC29-D11-01, AC29-D11-02.
  - **Dependencies:** 2.1,1.4.
  - **Verification:** Test stored identity/type/completeness/digest, forged callbacks and same-intake uniqueness. Race source closure/correction and reference protection versus deletion using real sessions. No staging receipt or cleanup after unknown finalization.

- [ ] 2.3 Qualify hostile processing and source fidelity.
  - **Progress:** No scanner yet. Until it exists, adding a private file is closed for every kind unless the owner sets `UNSCANNED_FILE_UPLOADS_ENABLED` (`docs/security/private-files.md`).
  - **REQ slice:** REQ29-D05, REQ29-P12.
  - **AC slice:** AC29-D05-01 through AC29-D05-05; AC29-P12-01 through AC29-P12-05.
  - **Dependencies:** 2.2.
  - **Verification:** Use real parser/decoder hostile corpora and profile boundaries. Prove minimal credentials, no unapproved egress, truthful quarantine/unsupported/unknown outcomes and actual installed processor/license qualification.

- [ ] 2.4 Implement exact D32 read-only representations.
  - **REQ slice:** REQ29-D07.
  - **AC slice:** AC29-D07-01 through AC29-D07-08.
  - **Dependencies:** 2.2,2.3,1.5.
  - **Verification:** Prove complete represented-scope Find, Office/text/CSV fidelity, exact numeric limits, retry/promotion and 15-minute/24-hour clocks. Execute inherited load/mobile fixtures; missing caches are not zero and failures never auto-download.

- [ ] 2.5 Implement qualified whole photo-to-PDF assembly.
  - **REQ slice:** REQ29-D06, REQ29-C87, REQ29-C88, REQ29-C89, REQ29-C90, REQ29-C91, REQ29-C92, REQ29-C93, REQ29-C94.
  - **AC slice:** AC29-D06-01 through AC29-D06-06; AC29-C87-01 through AC29-C87-03; AC29-C88-01 through AC29-C88-04; AC29-C89-01 through AC29-C89-05; AC29-C90-01 through AC29-C90-04; AC29-C91-01 through AC29-C91-05; AC29-C92-01 through AC29-C92-05; AC29-C93-01 through AC29-C93-04; AC29-C94-01 through AC29-C94-04.
  - **Dependencies:** 2.2,2.3.
  - **Verification:** Test sealed inputs, exact order/rotation and trusted inert output before whole-unit receipt. Exercise fidelity, late writers/generations, cancel/cleanup races and lawful direct-photo/prepared-PDF/assisted alternatives.

- [ ] 2.6 Implement current private byte delivery.
  - **Progress:** Slice AL-2437 (custody, not complete): Core sends whole files after a current check of the right and records every opening it allows or refuses. The observed stream outcome of AC29-D09-04 (whether the bytes were sent to the end) is not recorded and stays open. HEAD, ranges, validators and per-transfer budgets are open.
  - **REQ slice:** REQ29-D08, REQ29-D09, REQ29-P04.
  - **AC slice:** AC29-D08-01 through AC29-D08-05; AC29-D09-01 through AC29-D09-06; AC29-P04-01 through AC29-P04-06.
  - **Dependencies:** 2.2,1.5.
  - **Verification:** Test actual full/HEAD/304/range/validator/stream behavior and current revocation with per-transfer budgets. No raw-provider fallback, content diagnostics or claim that transfer proves reading or destination custody.

- [ ] 3.1 Implement tenant custom policy drafts.
  - **REQ slice:** REQ29-E15, REQ29-E19.
  - **AC slice:** AC29-E15-01 through AC29-E15-06; AC29-E19-01, AC29-E19-04.
  - **Dependencies:** 1.1,1.2,1.3,1.4.
  - **Verification:** Test blank/copy/incomplete/discard/custom values, manager versus issuer, compatible classes and units. Supported changes require no vendor ticket; no arbitrary SQL, GF approval inference or settings-row shortcut.

- [ ] 3.2 Implement policy semantic versions and activation.
  - **REQ slice:** REQ29-E16, REQ29-E18.
  - **AC slice:** AC29-E16-01 through AC29-E16-06; AC29-E18-01, AC29-E18-02, AC29-E18-04, AC29-E18-05, AC29-E18-07, AC29-E18-09.
  - **Dependencies:** 3.1,1.4.
  - **Verification:** Test immutable governing meaning, source-classified metadata correction, successor, retirement and current reactivation of unchanged meaning. Race default/source restriction with new assignments; no-op/ABA/replay remain distinct.

- [ ] 3.3 Apply approved policy at actual admission stages.
  - **REQ slice:** REQ29-E01, REQ29-E02, REQ29-E03, REQ29-E05.
  - **AC slice:** AC29-E01-01 through AC29-E01-07; AC29-E02-01 through AC29-E02-07; AC29-E03-01 through AC29-E03-09; AC29-E05-01 through AC29-E05-04.
  - **Dependencies:** 3.2,2.1.
  - **Verification:** Test visible default with one Issue, authorized required choice, fixed policy without manager power and unknown versus absent applicability. Preparation has independent authority; issuance cannot retroactively bless bytes.

- [ ] 3.4 Implement assignment correction and existing-record impact.
  - **REQ slice:** REQ29-E04, REQ29-E17.
  - **AC slice:** AC29-E04-01 through AC29-E04-04; AC29-E17-01 through AC29-E17-05.
  - **Dependencies:** 3.3,1.6.
  - **Verification:** Test safe before/after consequence, equal-display factual correction, exact reviewed cohort and honest partial/unknown impact. Required restrictive controls precede async reconciliation; no clock reset, hold release or invented restoration.

- [ ] 3.5 Implement independent policy Pause and Resume.
  - **REQ slice:** REQ29-E17, REQ29-E18.
  - **AC slice:** AC29-E17-01 through AC29-E17-05; AC29-E18-03, AC29-E18-04, AC29-E18-05.
  - **Dependencies:** 3.2,3.4,1.6.
  - **Verification:** Pause works despite invalid unrelated drafts and orders against final dispatch. Resume needs fresh current eligibility; expired workers and possible external effects are never cleared by a toggle.

- [ ] 3.6 Implement supported external occurrence recording.
  - **REQ slice:** REQ29-E20, REQ29-E21, REQ29-E23.
  - **AC slice:** AC29-E20-01 through AC29-E20-10; AC29-E21-01 through AC29-E21-05, AC29-E21-07; AC29-E23-01 through AC29-E23-03.
  - **Dependencies:** 3.2,1.4.
  - **Verification:** Test an actual qualified owner/event profile, true versus planned/unknown dates, source precision and recorded time, native/manual collisions, cardinality and narrow powers. No legal-completion inference or global event engine.

- [ ] 3.7 Implement event correction retraction and current impact.
  - **REQ slice:** REQ29-E22, REQ29-E21, REQ29-E23.
  - **AC slice:** AC29-E22-01 through AC29-E22-06; AC29-E21-01 through AC29-E21-05; AC29-E23-01 through AC29-E23-03.
  - **Dependencies:** 3.6,3.4,3.5.
  - **Verification:** Test independent evidence, mistaken retraction, wrong-target independent containment and later-record applicability. Race holds/Stop/disposal; late facts do not replay old notices, enrollment, access or workflows.

- [ ] 3.8 Qualify integrated records controls and mixed-version recovery.
  - **REQ slice:** REQ29-E18, REQ29-E19, REQ29-E21, REQ29-E23.
  - **AC slice:** AC29-E18-01 through AC29-E18-09; AC29-E19-01 through AC29-E19-09; AC29-E21-01 through AC29-E21-07; AC29-E23-01 through AC29-E23-08.
  - **Dependencies:** 3.1 through 3.7, 7.3, 7.4, 8.1.
  - **Verification:** Complete real-role, actual provider/possible-effect, restore, mixed-version, performance and whole-manager/event user tests after the owning behaviors exist. Verify unsupported policy representations fail closed, departed-owner repair, truthful late facts, independent records duties and current controls before serving or executing. Earlier source-command tests alone do not complete this integrated qualification.

- [ ] 4.1 Implement request preparation issuance and recipient confirmation.
  - **REQ slice:** REQ29-A01, REQ29-A02, REQ29-A11, REQ29-A12, REQ29-B05.
  - **AC slice:** AC29-A01-01 through AC29-A01-06; AC29-A02-01 through AC29-A02-06; AC29-A11-01 through AC29-A11-06; AC29-A12-01 through AC29-A12-06; AC29-B05-01 through AC29-B05-06.
  - **Dependencies:** 1.4,1.5,2.2,2.3,2.6,3.3.
  - **Verification:** Test intended person, limited access without enrollment, forwarded/wrong/shared-account recovery and actual issuance time. Native source works without Workflow; invitation, access and receipt remain separate.

- [ ] 4.2 Implement recipient readback correction and history.
  - **REQ slice:** REQ29-A03, REQ29-A04, REQ29-A05.
  - **AC slice:** AC29-A03-01 through AC29-A03-07; AC29-A04-01 through AC29-A04-06; AC29-A05-01 through AC29-A05-06.
  - **Dependencies:** 4.1,2.6.
  - **Verification:** Test exact Submitted Original, permitted concise history, deliberate download and correction receipt boundary. Failed replacement preserves lawful predecessor; staging never fences it.

- [ ] 4.3 Implement unfinished completed and fresh access.
  - **REQ slice:** REQ29-A06, REQ29-A07, REQ29-A08, REQ29-A09, REQ29-A10, REQ29-A13, REQ29-A14, REQ29-A15, REQ29-A16, REQ29-A17, REQ29-A18, REQ29-A19.
  - **AC slice:** AC29-A06-01 through AC29-A06-06; AC29-A07-01 through AC29-A07-06; AC29-A08-01 through AC29-A08-06; AC29-A09-01 through AC29-A09-06; AC29-A10-01 through AC29-A10-06; AC29-A13-01 through AC29-A13-06; AC29-A14-01 through AC29-A14-06; AC29-A15-01 through AC29-A15-06; AC29-A16-01 through AC29-A16-06; AC29-A17-01 through AC29-A17-06; AC29-A18-01 through AC29-A18-07; AC29-A19-01 through AC29-A19-06.
  - **Dependencies:** 4.1,1.4.
  - **Verification:** Test exact fixed periods, F and expiry order, equality, sequential fresh admissions and retained history. Requested by, retention, reading and late email cannot renew access.

- [ ] 4.4 Implement individual review acceptance and fulfillment.
  - **REQ slice:** REQ29-B01, REQ29-B02, REQ29-B03, REQ29-B04.
  - **AC slice:** AC29-B01-01 through AC29-B01-06; AC29-B02-01 through AC29-B02-06; AC29-B03-01 through AC29-B03-06; AC29-B04-01 through AC29-B04-06.
  - **Dependencies:** 4.2,1.4,1.6.
  - **Verification:** Test current exact inspection/evidence/requirement/concern basis and eligible responsibility. Q22 whole predicate and durable follow-through remain separate from receipt/acceptance; use real correction/F races.

- [ ] 4.5 Implement selected acceptance in one real transaction.
  - **REQ slice:** REQ29-C64, REQ29-C65, REQ29-C66, REQ29-C67, REQ29-C68, REQ29-P06.
  - **AC slice:** AC29-C64-01 through AC29-C64-04; AC29-C65-01 through AC29-C65-04; AC29-C66-01 through AC29-C66-05; AC29-C67-01 through AC29-C67-05; AC29-C68-01 through AC29-C68-04; AC29-P06-01 through AC29-P06-05.
  - **Dependencies:** 4.4,1.3,1.4.
  - **Verification:** Test all-or-none NEW decisions, preserved existing attribution, overlap and narrow matching-approval recognition. All-existing terminal reconciliation is read-only; changed evidence cannot rebase. Multiple SDK/RPC calls are a failing counterexample.

- [ ] 4.6 Implement staff existing and new-local evidence supply.
  - **REQ slice:** REQ29-B08, REQ29-C69, REQ29-C70, REQ29-C71, REQ29-C72, REQ29-C73, REQ29-C74.
  - **AC slice:** AC29-B08-01 through AC29-B08-06; AC29-C69-01 through AC29-C69-04; AC29-C70-01 through AC29-C70-05; AC29-C71-01 through AC29-C71-05; AC29-C72-01 through AC29-C72-05; AC29-C73-01 through AC29-C73-04; AC29-C74-01 through AC29-C74-05.
  - **Dependencies:** 4.4,2.2.
  - **Verification:** Test distinct Q28 reuse/Q53 upload origins, required participant acts, per-file outcomes, current admission and permitted post-admission Checking. Accepted/terminal errors have actual source remedies.

- [ ] 4.7 Implement contextual questions and paired reading.
  - **REQ slice:** REQ29-B09, REQ29-B10.
  - **AC slice:** AC29-B09-01 through AC29-B09-06; AC29-B10-01 through AC29-B10-06.
  - **Dependencies:** 4.4,2.4.
  - **Verification:** Test exact-version independent navigation and qualified Find, source-owned questions/replies and relevant review fences. No automatic differences, CRM discussion or inferred notice purpose.

- [ ] 4.8 Implement item instructions cancellation and no-longer-required changes.
  - **REQ slice:** REQ29-B13, REQ29-B14, REQ29-B16, REQ29-B17.
  - **AC slice:** AC29-B13-01 through AC29-B13-06; AC29-B14-01 through AC29-B14-06; AC29-B16-01 through AC29-B16-07; AC29-B17-01 through AC29-B17-07.
  - **Dependencies:** 4.4,1.4.
  - **Verification:** Test same continuing purpose, finite item changes, versioned instructions and each exact terminal remedy. Independent urgent containment is not blocked by invalid unrelated preparation.

- [ ] 4.9 Implement withdrawal and lawful retained-byte re-offer.
  - **REQ slice:** REQ29-C40, REQ29-C41, REQ29-C42, REQ29-C43, REQ29-C44, REQ29-C45.
  - **AC slice:** AC29-C40-01 through AC29-C40-04; AC29-C41-01 through AC29-C41-05; AC29-C42-01 through AC29-C42-05; AC29-C43-01 through AC29-C43-04; AC29-C44-01 through AC29-C44-05; AC29-C45-01 through AC29-C45-04.
  - **Dependencies:** 4.6,4.4,2.2.
  - **Verification:** Test exact unaccepted unit, true staff-assisted actor, tenant control epoch and original replay. Re-offer is new resupply with old byte receipt preserved, no predecessor revival or forced upload.

- [ ] 4.10 Implement requested-by changes.
  - **REQ slice:** REQ29-C36, REQ29-C37, REQ29-C38, REQ29-C39.
  - **AC slice:** AC29-C36-01 through AC29-C36-04; AC29-C37-01 through AC29-C37-04; AC29-C38-01 through AC29-C38-05; AC29-C39-01 through AC29-C39-05.
  - **Dependencies:** 4.1,1.4.
  - **Verification:** Test source-zone date-only meaning, optional clear, earlier/later targets, no-op and ABA. Preserve historical receipt/timing and access; all-received staff review is not outstanding recipient work.

- [ ] 4.11 Implement guided different-person replacement.
  - **REQ slice:** REQ29-B18, REQ29-B19, REQ29-B20.
  - **AC slice:** AC29-B18-01 through AC29-B18-05; AC29-B19-01 through AC29-B19-06; AC29-B20-01 through AC29-B20-06.
  - **Dependencies:** 4.1,4.8,1.4.
  - **Verification:** Test resumable preparation, bound-draft every-door fence, at most one issued successor and coherent stop/issuance. Urgent committed stop survives failed successor; no transcript/grant/contact transfer or reminder-count evasion.

- [ ] 4.12 Implement acceptance correction and terminal reliance repair.
  - **REQ slice:** REQ29-C116, REQ29-C117, REQ29-C118, REQ29-C119, REQ29-C120, REQ29-C121, REQ29-C122, REQ29-C123, REQ29-C124.
  - **AC slice:** AC29-C116-01 through AC29-C116-03; AC29-C117-01 through AC29-C117-05; AC29-C118-01 through AC29-C118-04; AC29-C119-01 through AC29-C119-04; AC29-C120-01 through AC29-C120-04; AC29-C121-01 through AC29-C121-04; AC29-C122-01 through AC29-C122-04; AC29-C123-01 through AC29-C123-04; AC29-C124-01 through AC29-C124-04.
  - **Dependencies:** 4.4,4.5,4.8,1.4.
  - **Verification:** Test both correction/F orders, unfinished review versus terminal error, correction of mistaken finding and later lawful finding. Fresh same-person work preserves F/history and excludes auto reminders; Q49 is no shortcut.

- [ ] 4.13 Implement exact private sharing and recipient entry.
  - **REQ slice:** REQ29-A21, REQ29-A22.
  - **AC slice:** AC29-A21-01 through AC29-A21-05; AC29-A22-01 through AC29-A22-05.
  - **Dependencies:** 4.4,2.6,1.4.
  - **Verification:** Test exact issuer-selected scope, recipient confirmation and current read authority, independent end/cancel/expiry and original recovery. No enrollment, broad archive grant or public-link fallback.

- [ ] 5.1 Implement metadata discovery and reusable definitions.
  - **REQ slice:** REQ29-C01, REQ29-C02, REQ29-C03, REQ29-C04, REQ29-C05, REQ29-C06, REQ29-C07, REQ29-C08.
  - **AC slice:** AC29-C01-01 through AC29-C01-05; AC29-C02-01 through AC29-C02-05; AC29-C03-01 through AC29-C03-05; AC29-C04-01 through AC29-C04-04; AC29-C05-01 through AC29-C05-04; AC29-C06-01 through AC29-C06-05; AC29-C07-01 through AC29-C07-04; AC29-C08-01 through AC29-C08-05.
  - **Dependencies:** 1.5,4.1.
  - **Verification:** Test authorized metadata-only search and allowlisted reusable definition fields. No body/hidden-match index, cloned grants/evidence/policy history or live matching-set admission.

- [ ] 5.2 Implement source-use organization and shared views.
  - **REQ slice:** REQ29-C14, REQ29-C15, REQ29-C16, REQ29-C17, REQ29-C18, REQ29-C19, REQ29-C20, REQ29-C21, REQ29-C22.
  - **AC slice:** AC29-C14-01 through AC29-C14-05; AC29-C15-01 through AC29-C15-05; AC29-C16-01 through AC29-C16-03; AC29-C17-01 through AC29-C17-05; AC29-C18-01 through AC29-C18-04; AC29-C19-01 through AC29-C19-04; AC29-C20-01 through AC29-C20-05; AC29-C21-01 through AC29-C21-04; AC29-C22-01 through AC29-C22-05.
  - **Dependencies:** 1.5,4.6.
  - **Verification:** Test finite folders/home/labels, independent equal-byte uses and compatible replacement carry. Views are query definitions, never access grants or implicit bulk commands; counts and pages remain current.

- [ ] 5.3 Implement finite immutable ZIP export.
  - **REQ slice:** REQ29-C23, REQ29-C24, REQ29-C25, REQ29-C26, REQ29-C27, REQ29-C28, REQ29-D10.
  - **AC slice:** AC29-C23-01 through AC29-C23-05; AC29-C24-01 through AC29-C24-06; AC29-C25-01 through AC29-C25-05; AC29-C26-01 through AC29-C26-05; AC29-C27-01 through AC29-C27-04; AC29-C28-01 through AC29-C28-05; AC29-D10-01 through AC29-D10-08.
  - **Dependencies:** 2.2,2.6,5.2.
  - **Verification:** Test exact selection, protected source copies, truthful partial download, safe names/manifest and verified sealed archive before Ready. Exercise whole-result serving authority, expiry, held copies and distinct-transfer budgets.

- [ ] 5.4 Implement exact-version comments and visual locations.
  - **REQ slice:** REQ29-C29, REQ29-C30, REQ29-C31, REQ29-C32, REQ29-C33, REQ29-C34, REQ29-C35.
  - **AC slice:** AC29-C29-01 through AC29-C29-04; AC29-C30-01 through AC29-C30-04; AC29-C31-01 through AC29-C31-05; AC29-C32-01 through AC29-C32-04; AC29-C33-01 through AC29-C33-03; AC29-C34-01 through AC29-C34-05; AC29-C35-01 through AC29-C35-05.
  - **Dependencies:** 4.4,2.4,1.4.
  - **Verification:** Test comment powers/history, finite typed geometry and representation compatibility. Edit/withdraw/Restore are attributed, anchors never migrate automatically and unavailable preview does not erase lawful text work.

- [ ] 5.5 Implement staff-only source-use display names.
  - **REQ slice:** REQ29-C54, REQ29-C55, REQ29-C56, REQ29-C57.
  - **AC slice:** AC29-C54-01 through AC29-C54-05; AC29-C55-01 through AC29-C55-05; AC29-C56-01 through AC29-C56-04; AC29-C57-01 through AC29-C57-04.
  - **Dependencies:** 5.2,1.4.
  - **Verification:** Test Set/Clear normalization, immutable received provenance, visible current basis, ABA and old no-op replay. Hidden/unknown values are not empty; participant/download names do not change.

- [ ] 5.6 Implement local directed staff attention.
  - **REQ slice:** REQ29-C58, REQ29-C59, REQ29-C60, REQ29-C61, REQ29-C62, REQ29-C63.
  - **AC slice:** AC29-C58-01 through AC29-C58-04; AC29-C59-01 through AC29-C59-05; AC29-C60-01 through AC29-C60-04; AC29-C61-01 through AC29-C61-04; AC29-C62-01 through AC29-C62-05; AC29-C63-01 through AC29-C63-05.
  - **Dependencies:** 5.4,1.4.
  - **Verification:** Test one revision/person slot across actors and frozen original access basis. One source/P6 plan/event/projection/result transaction commits or rolls back; unknown controls deny and Off/access loss never revive. No email or queued pseudo-success.

- [ ] 5.7 Implement optional pre-intent existing-file suggestions.
  - **REQ slice:** REQ29-C75, REQ29-C76, REQ29-C77, REQ29-C78, REQ29-C79.
  - **AC slice:** AC29-C75-01 through AC29-C75-04; AC29-C76-01 through AC29-C76-04; AC29-C77-01 through AC29-C77-05; AC29-C78-01 through AC29-C78-04; AC29-C79-01 through AC29-C79-05.
  - **Dependencies:** 4.6,1.5.
  - **Verification:** Test untrusted browser discovery against trusted held originals and current candidate disclosure/reuse. Fence stale queries/context and privacy even with zero results; Q28 versus Q53 has one admitted route, no late silent switch.

- [ ] 5.8 Implement exact notices and P6 transport.
  - **REQ slice:** REQ29-A20, REQ29-B06, REQ29-B07, REQ29-B11, REQ29-B12, REQ29-B15, REQ29-C09, REQ29-C10, REQ29-C11, REQ29-C12, REQ29-C13, REQ29-P09.
  - **AC slice:** AC29-A20-01 through AC29-A20-07; AC29-B06-01 through AC29-B06-06; AC29-B07-01 through AC29-B07-06; AC29-B11-01 through AC29-B11-07; AC29-B12-01 through AC29-B12-07; AC29-B15-01 through AC29-B15-07; AC29-C09-01 through AC29-C09-04; AC29-C10-01 through AC29-C10-03; AC29-C11-01 through AC29-C11-05; AC29-C12-01 through AC29-C12-06; AC29-C13-01 through AC29-C13-03; AC29-P09-01 through AC29-P09-05.
  - **Dependencies:** 4.1,4.4,4.7,4.8,1.4.
  - **Verification:** Test each source producer/control, full finite compiler plan, original publication order, zero-member result and exact sealed-envelope per-call bounds. No generic notice, historical replay or reversal of a true source fact.

- [ ] 5.9 Implement manual and automatic outstanding-work reminders.
  - **REQ slice:** REQ29-C46, REQ29-C47, REQ29-C48, REQ29-C49, REQ29-C50, REQ29-C51, REQ29-C52, REQ29-C53, REQ29-P07, REQ29-P09.
  - **AC slice:** AC29-C46-01 through AC29-C46-05; AC29-C47-01 through AC29-C47-05; AC29-C48-01 through AC29-C48-04; AC29-C49-01 through AC29-C49-05; AC29-C50-01 through AC29-C50-05; AC29-C51-01 through AC29-C51-05; AC29-C52-01 through AC29-C52-05; AC29-C53-01 through AC29-C53-04; AC29-P07-01 through AC29-P07-05; AC29-P09-01 through AC29-P09-05.
  - **Dependencies:** 5.8,4.10,4.9.
  - **Verification:** Test guarded Off activation, actual work, captured calendar/IANA profile, DST/window edges, shared spacing/counts, unknown may-call and pause/resume anchors. Original finite attempts remain; Q60 corrective cohort cannot acquire auto reminders.

- [ ] 6.1 Implement shared resource publication.
  - **REQ slice:** REQ29-C103, REQ29-C104, REQ29-C105, REQ29-C106, REQ29-C107, REQ29-C108, REQ29-C109, REQ29-D20.
  - **AC slice:** AC29-C103-01 through AC29-C103-03; AC29-C104-01 through AC29-C104-04; AC29-C105-01 through AC29-C105-05; AC29-C106-01 through AC29-C106-04; AC29-C107-01 through AC29-C107-04; AC29-C108-01 through AC29-C108-04; AC29-C109-01 through AC29-C109-04; AC29-D20-01 through AC29-D20-05.
  - **Dependencies:** 2.2,2.6,1.4.
  - **Verification:** Test explicit qualified staff/missionary audiences without role union, preparation versus Publish and reference protection against disposal. Last declared audience removal differs from zero currently eligible members.

- [ ] 6.2 Implement advisory review dates and truthful correction.
  - **REQ slice:** REQ29-C80, REQ29-C81, REQ29-C82, REQ29-C83, REQ29-C84, REQ29-C85, REQ29-C86.
  - **AC slice:** AC29-C80-01 through AC29-C80-04; AC29-C81-01 through AC29-C81-04; AC29-C82-01 through AC29-C82-04; AC29-C83-01 through AC29-C83-04; AC29-C84-01 through AC29-C84-03; AC29-C85-01 through AC29-C85-03; AC29-C86-01 through AC29-C86-04.
  - **Dependencies:** 6.1,1.4.
  - **Verification:** Test none versus unknown, source civil date, actual review time/basis after waits and explicit next target. Reschedule cannot fake review; independent safety/rights restrictions remain.

- [ ] 6.3 Implement resource problem reporting and handling.
  - **REQ slice:** REQ29-C95, REQ29-C96, REQ29-C97, REQ29-C98, REQ29-C99, REQ29-C100, REQ29-C101, REQ29-C102.
  - **AC slice:** AC29-C95-01 through AC29-C95-03; AC29-C96-01 through AC29-C96-04; AC29-C97-01 through AC29-C97-03; AC29-C98-01 through AC29-C98-04; AC29-C99-01 through AC29-C99-03; AC29-C100-01 through AC29-C100-04; AC29-C101-01 through AC29-C101-03; AC29-C102-01 through AC29-C102-04.
  - **Dependencies:** 6.1,1.4,1.6.
  - **Verification:** Test current NEW admission, independent report-purpose later return, own edit/withdraw/Restore, revision-bound Handle/Reopen/outcome correction and capable privacy repair. No new inbox/email/body grant.

- [ ] 6.4 Implement personal Save for later.
  - **REQ slice:** REQ29-C110, REQ29-C111, REQ29-C112, REQ29-C113, REQ29-C114, REQ29-C115.
  - **AC slice:** AC29-C110-01 through AC29-C110-04; AC29-C111-01 through AC29-C111-04; AC29-C112-01 through AC29-C112-05; AC29-C113-01 through AC29-C113-04; AC29-C114-01 through AC29-C114-03; AC29-C115-01 through AC29-C115-04.
  - **Dependencies:** 6.1,1.4,1.5.
  - **Verification:** Test person-scoped intent without union access, neutral own-reference cleanup, delayed opposite intent and original replay. Same-state fencing does not reorder Save date; GC/restore/forged IDs cannot create ABA or unbounded control records.

- [ ] 6.5 Implement optional ongoing partner references.
  - **REQ slice:** REQ29-E11, REQ29-E12, REQ29-E13, REQ29-E14, REQ29-D20.
  - **AC slice:** AC29-E11-01 through AC29-E11-06; AC29-E12-01 through AC29-E12-06; AC29-E13-01 through AC29-E13-09; AC29-E14-01 through AC29-E14-10; AC29-D20-01 through AC29-D20-05.
  - **Dependencies:** 4.4,3.3,2.2,2.6.
  - **Verification:** Test sufficient accepted unit/subset, target-only readership, ACTIVE semantic dedupe and distinct needs. Coherent Replace, independent End, accidental-End fresh admission and Q60 reliance correction preserve history and independent bytes.

- [ ] 7.1 Implement complete source-use and copy coverage.
  - **REQ slice:** REQ29-D11, REQ29-D12.
  - **AC slice:** AC29-D11-01 through AC29-D11-05; AC29-D12-01 through AC29-D12-05.
  - **Dependencies:** 2.2,1.5.
  - **Verification:** Test all reached references/holds/processors/writers, stale/missing coverage and hidden-use projection. New use/protection and disposition share one ordering; no global longest-rule shortcut.

- [ ] 7.2 Implement exact automatic/manual disposal admission.
  - **REQ slice:** REQ29-D13, REQ29-E06, REQ29-E07.
  - **AC slice:** AC29-D13-01 through AC29-D13-06; AC29-E06-01 through AC29-E06-08; AC29-E07-01 through AC29-E07-05.
  - **Dependencies:** 7.1,3.4,3.5.
  - **Verification:** Test actual mode, finite immutable targets, current execution power after waits and complete eligibility before durable final dispatch. Claim is not authorization; finite permits block new stale calls without clearing old possible effects.

- [ ] 7.3 Implement physical reconciliation and Stop recovery.
  - **REQ slice:** REQ29-D14, REQ29-E08, REQ29-E09, REQ29-E10.
  - **AC slice:** AC29-D14-01 through AC29-D14-06; AC29-E08-01 through AC29-E08-05; AC29-E09-01 through AC29-E09-07; AC29-E10-01 through AC29-E10-09.
  - **Dependencies:** 7.2,1.6.
  - **Verification:** Test actual mixed/unknown/absent/denied provider outcomes, late delete/put and expired cleanup lease. Fresh deletes requalify; late observation is not permission. Stop persists across rediscovery, no fictitious Undo.

- [ ] 7.4 Implement actual byte restore and provider exit.
  - **REQ slice:** REQ29-D15, REQ29-D16, REQ29-P16.
  - **AC slice:** AC29-D15-01 through AC29-D15-05; AC29-D16-01 through AC29-D16-05; AC29-P16-01 through AC29-P16-06.
  - **Dependencies:** 1.3,1.4,1.6,7.1 and the actual source's required physical-attempt/control contract.
  - **Verification:** Prove byte/key/metadata/reference recovery and adverse-first serving with isolated fixtures. Copy-verify-register-switch-observe precedes independent old-copy disposal; a database probe or acknowledgment is insufficient. Required current source-specific dispatch and possible-effect fences remain mandatory. Ordinary policy authoring or automatic-disposal adoption is not a prerequisite for an independently qualified specialist lane.

- [ ] 7.5 Integrate P22 specialized ministry-media custody.
  - **REQ slice:** REQ29-D18.
  - **AC slice:** AC29-D18-01 through AC29-D18-05.
  - **Dependencies:** 2.3,7.1,7.4.
  - **Verification:** Test exact raw/name discard, sanitized output, placement rights/accessibility and release-pinned generations. No generic original retention, social derivative shortcut or editorial-record deletion.

- [ ] 7.6 Integrate P23 public Media and distinct Trash.
  - **REQ slice:** REQ29-D19.
  - **AC slice:** AC29-D19-01 through AC29-D19-07.
  - **Dependencies:** 2.3,2.6,7.4 and P23's exact D1, Phase10, Site/locale, presentation and disposition/recovery prerequisites.
  - **Verification:** Test exact manifest/current origin cutoff, active/delivery/recovery classes, Media versus Page Trash and no auto purge. Preserve adopted 25k/50-item workloads and pilot gate without claiming observed success. Shared custody and processing may be reused, but P22's specialized raw/source-name-discard and editorial profile is not a prerequisite or policy default for P23. P23's own current rights, references, dispatch and possible-effect fences, and retain-until-review/no-auto-purge rules remain mandatory; ordinary policy authoring or automatic-disposal adoption is not a prerequisite.

- [ ] 8.1 Census retained data and execute guarded cutovers.
  - **REQ slice:** REQ29-D17, REQ29-P15.
  - **AC slice:** AC29-D17-01 through AC29-D17-05; AC29-P15-01 through AC29-P15-05.
  - **Dependencies:** 1.1,1.3,7.1.
  - **Verification:** Test actual old doors/objects, evidence-based mapping, guards before writers, both compatibility directions and digest/reference parity. No reset, fabricated prior approval or rollback to unsafe readers.

- [ ] 8.2 Qualify finite workloads and operations.
  - **REQ slice:** REQ29-D23, REQ29-P13, REQ29-P14.
  - **AC slice:** AC29-D23-01 through AC29-D23-10; AC29-P13-01 through AC29-P13-05; AC29-P14-01 through AC29-P14-05.
  - **Dependencies:** 1.5,1.6,7.3.
  - **Verification:** Measure declared units at/over limits, skew/fairness, held/orphan bytes, query plans and CPU/memory/queue/retry/lock bounds. Preserve inherited R6/source profiles; never relax safety for quotas or claim zero cost.

- [ ] 8.3 Qualify native surfaces and intended-user recovery.
  - **REQ slice:** REQ29-P11, REQ29-P17, REQ29-D24.
  - **AC slice:** AC29-P11-01 through AC29-P11-07; AC29-P17-01 through AC29-P17-06; AC29-D24-07, AC29-D24-08.
  - **Dependencies:** 4.1,4.4,4.13,6.1,7.6.
  - **Verification:** Run real private and public baseline journeys plus every offered slice's negative/recovery/accessibility cases. Playwright/axe, manual AT and intended users remain separate; missing fixtures/providers remain unqualified.

- [ ] 9.1 Qualify E01 — Ordinary private request/receipt/review/share.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-01; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 4.1,4.4,4.13, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.2 Qualify E02 — Official receipts and corrections.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-02; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.6,7.1,7.4, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.3 Qualify E03 — Statements and generated donor artifacts.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-03; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.6,7.1,7.4, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.4 Qualify E04 — Receipt Evidence Asset and expense claim.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-04; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.2,2.6,7.1, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.5 Qualify E05 — P21 D24 collaborator evidence with claimant confirmation.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-05; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.2,2.6, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.6 Qualify E06 — Expense case coordination.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-06; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.6,2.6, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.7 Qualify E07 — Pre-approval quote/proof.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-07; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1,2.2, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.8 Qualify E08 — Mileage route/continuity evidence.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-08; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.5,2.2, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.9 Qualify E09 — Card upload/parse evidence.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-09; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.2,2.3, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.10 Qualify E10 — Financial/backfill/import evidence.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-10; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1,2.2, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.11 Qualify E11 — P21 compensation/reimbursement handoff artifacts.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-11; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.6,7.1, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.12 Qualify E12 — P21 D26 multi-family records package.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-12; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.2,2.6,7.1,7.4, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.13 Qualify E13 — P22 ministry-media placements.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-13; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 7.5, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.14 Qualify E14 — P23 Media with P24 Site/locale.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-14; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 7.6, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.15 Qualify E15 — Page/Article Trash and references.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-15; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 7.6, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.16 Qualify E16 — P26 Support attachments and D32.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-16; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.4,2.6, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.17 Qualify E17 — P27 deterministic preparation screen and conditional artifact.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-17; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1,2.6, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.18 Qualify E18 — P28 organization resources.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-18; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 6.1, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.19 Qualify E19 — Missionary self-import/CSV.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-19; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.2,2.3, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.20 Qualify E20 — Eve-specific artifact custody.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-20; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.3,2.6,7.1, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.21 Qualify E21 — Reached legacy file/asset/editor paths.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-21; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 8.1, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.22 Qualify E22 — P15 offline gift entry and reserved scan/slip lanes.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-22; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1,2.2, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 9.23 Qualify E23 — P25/P3 private donor-history CSV.
  - **REQ slice:** REQ29-D21, REQ29-D24.
  - **AC slice:** AC29-D21-23; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 2.6,7.1, 1.1; the exact source row determines additional source prerequisites.
  - **Verification:** Exercise this complete consumer row, its source-owned content/authority/clocks, current producer and capable repair. Preserve independently lawful baseline behavior when a conditional artifact lane is unqualified. Record actual native/provider evidence for offered behavior; custody success cannot create financial, legal or publication facts.

- [ ] 10.1 Qualify F30 — migration imports and target admission when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-01; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.2 Qualify F31 — optional external destination custody when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-02; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.3 Qualify F34 — five BP-11 contracts and separate related recipes when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-03; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.4 Qualify F37 — event/registration evidence when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-04; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.5 Qualify F38 — sensitive care documents when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-05; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.6 Qualify F39 — optional offline persistence when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-06; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.7 Qualify F40 — controlled extraction and search when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-07; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.8 Qualify F41 — application evidence when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-08; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.9 Qualify F42 — development artifacts when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-09; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.10 Qualify F43 — conditional message attachments when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-10; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 10.11 Qualify F44 — conditional trust/audit artifacts when its source lane is reached.
  - **REQ slice:** REQ29-D22, REQ29-D24.
  - **AC slice:** AC29-D22-11; AC29-D24-01, AC29-D24-09, AC29-D24-10.
  - **Dependencies:** 1.1, 1.2, 1.3, 2.2, 2.6, 7.1 and this exact source gate; no unrelated future consumer is a dependency.
  - **Verification:** Establish the actual producer/owner/profile and source starting gate before enabling this lane; test the complete row-specific denial, recovery and byte contract. Explicitly unoffered conditional lanes remain unsupported without inventing a feature or blocking qualified foundation work.

- [ ] 11.1 Prove the composed native partner-document reference journey.
  - **REQ slice:** REQ29-E24.
  - **AC slice:** AC29-E24-01 through AC29-E24-20.
  - **Dependencies:** Applicable 4.1–4.13 source paths, applicable 3.1–3.7 policy/event paths, 5.8 and 5.9 only for their offered qualified effects, 6.5 only when a reference is deliberately offered, and 8.1–8.3.
  - **Verification:** Run GEN-05/BP-11 through qualified native collection/review/F and independent handoff with Studio unavailable. Retain multi-item, staff supply, assembly and correction branches. GF drafts are unapproved mapping evidence. Missing actual policy or partner authority blocks only its affected consequential step. Separate real native/user results from agent walkthroughs.

- [ ] 11.2 Assemble evidence and activate only each fully qualified cohort.
  - **REQ slice:** REQ29-P15, REQ29-P16, REQ29-P17, REQ29-P18, REQ29-D24.
  - **AC slice:** AC29-P15-01 through AC29-P15-05; AC29-P16-01 through AC29-P16-06; AC29-P17-01 through AC29-P17-06; AC29-P18-01 through AC29-P18-06; AC29-D24-01 through AC29-D24-11.
  - **Dependencies:** Every task applicable to the exact proposed cohort, including its individual task 9 or 10 row. Unoffered future cohorts are excluded from this dependency set.
  - **Verification:** Close actual source-policy, legacy, role, provider, privacy, recovery, workload and user gates with revision/environment artifacts. Validate source maps/generated projections, run applicable Core checks and independent review, and exercise scoped stop/rollback/roll-forward before actual source release. Ready documentation is not activated software. Keep unsupported tasks open; archive only after accepted merged implementation.
