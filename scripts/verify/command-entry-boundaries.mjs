import { createHash } from "node:crypto";
import capabilityKeys from "./command-capabilities.json" with { type: "json" };

const capabilities = new Set(capabilityKeys);

const assignmentReader =
  "tenant_guard.resolve_command_assignment(p_tenant_id uuid)";

const assignmentReaderDigest =
  "f5f2272e554bfaa1cfce3ca9dd566804fc05151bfba5df0ca832bc4a992a8101";

const digest = (body) => createHash("sha256").update(body.trim()).digest("hex");

const acceptInvitationFunction =
  "tenant_guard.accept_membership_invitation(p_selector text, p_verifier text)";

const acceptInvitationReason =
  "AL-2676 WP3c R1/R14/R15: invitation acceptance admits a non-operator caller who holds no membership yet after refusing platform operators and issuer self-acceptance and verifying selector, constant-time verifier digest, live status, expiry, and confirmed non-deleted email via private.resolve_invitation_for_caller before tenant_guard.enter or any lock; AL-2678 WP5 rest part B (invariant 11): an invitation naming a worker's Party is accepted only at READ COMMITTED (25001), under the donor writer's lock taken after the organization's row and before the caller's memberships, and ties the login to that worker through private.accept_worker_invitation, refusing a worker with a login (55006) and a login tied to another Party there (21000); AL-2671 N4 1b (issue 2877 item 1, issue 2835 items 3, 6 and 11): when the request's x-asym-tenant names an organization (the verified name's, with the switch on), another organization's invitation is refused (42501) before tenant_guard.enter; a retry by the login that accepted, also one that overlapped the first (after the invitation's locked read, an invitation no longer issued asks the reader before it refuses), is answered as the first through private.accepted_invitation_answer while the membership it names is active, the organization is active and a worker invitation's login is still tied to that worker (fix round R4 and R5); a Party invitation's READ COMMITTED check precedes the organization's lock; and an active same-role membership is kept when the worker is tied";

const startAccountClaim = "tenant_guard.start_account_claim(p_tenant_id uuid)";

const redeemAccountClaim =
  "tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)";

const startAccountClaimReason =
  "AL-2678 W5-R5, findings B2, B3 and B5, ruling on B4: a signed-in person with no membership in the tenant starts a donor account claim; the caller is the session's login, the request's x-asym-tenant must name the tenant (42501), the tenant must be active, a platform operator never matches, the confirmed non-deleted Auth email is the only match key, locks run tenant, the caller's memberships FOR SHARE NOWAIT, then the Party without waiting (a Party another caller holds is recorded as claim_already_open), then the claim, nothing is linked or granted, and every outcome answers the same at once; AL-2678 WP5 claim A: only an address a gift or staff proved (private.donor_email_provenance) opens a claim, and the reread after the Party's lock must still carry the caller's address, proven; an eligible caller's request first tries the donor writer's lock on (tenant, caller) without waiting (held, it records claim_already_open), then locks the caller's open claims there without waiting and supersedes them (one the token step holds records claim_already_open and closes nothing); a worker row another login holds counts as linked, the caller's own does not; AL-2671 donor logins: a login private.login_belongs refuses at the tenant (another organization's donor login, or a shared login beside the organization's own) opens nothing and records other_login_serves_mailbox";

const redeemAccountClaimReason =
  "AL-2678 W5-R5, findings B2, B3 and B5, WP5 rest 2 item zero (b): a signed-in person with no membership in the tenant redeems a mailed claim token; the request's x-asym-tenant must name the tenant (42501), the token's SHA-256 under the tenant, the donor writer's lock on (tenant, caller), membership, Party and claim locks is the authority, it is single-use, checks expiry against wall time after the locks, is bound to the requester and the donor's email at issue, a platform operator, a login without a confirmed address or a login already tied to another Party of the tenant is refused, the link insert cannot raise a unique violation, every failure answers the same, and it runs only at READ COMMITTED (25001 before any read; issue 2835, 28 November); AL-2678 WP5 claim A: after the claim is found it takes settlement's lock on the donor's address (donor_email_writer, tenant:address) before the Party's, and refuses a login no longer confirmed at the claim's address, a donor whose address or address revision moved since the token step or whose address is unproven, and a record another login gave to or is giving to under that address; a worker row another login holds counts as linked, the caller's own does not; AL-2671 donor logins: a login private.login_belongs refuses at the tenant (another organization's donor login, or a shared login beside the organization's own) is refused with the same answer, audited other_login_serves_mailbox, and the record stays unlinked";

export const reviewedPreMembership = Object.freeze({
  [acceptInvitationFunction]: Object.freeze({
    reason: acceptInvitationReason,
    digest: "86136039e0f32c83e340f13d3da1a4aa88d1e93cd87d4c6c7f9ac16bcfd767ef",
  }),
  [startAccountClaim]: Object.freeze({
    reason: startAccountClaimReason,
    digest: "5a7f5d4b86788e6aa64924424e1e08ce3a56b559486e1f6a9e8eb7db1c6ec12d",
  }),
  [redeemAccountClaim]: Object.freeze({
    reason: redeemAccountClaimReason,
    digest: "a1c7cc0fdc9e3e9a660a9f2f024acd5a4aa534d8b2259355911e90c8af361c9c",
  }),
});

export const preMembershipEntries = Object.freeze([
  Object.freeze({
    function: acceptInvitationFunction,
    reason: acceptInvitationReason,
  }),
  Object.freeze({
    function: startAccountClaim,
    reason: startAccountClaimReason,
  }),
  Object.freeze({
    function: redeemAccountClaim,
    reason: redeemAccountClaimReason,
  }),
]);

const submitMinistryUpdate =
  "tenant_guard.submit_ministry_update(p_tenant_id uuid, p_post_id uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean, p_expected_updated_at timestamp with time zone, p_expected_draft boolean)";

const withdrawOwnMinistryUpdate =
  "tenant_guard.withdraw_own_ministry_update(p_tenant_id uuid, p_post_id uuid)";

const submitMinistryUpdateReason =
  "AL-2680 WP7 PR 1 invariant 1 (Q2): a missionary writes their own update. It opens with begin_human_command(<tenant>, NULL); tenant_guard.lock_live_assignment then refuses (42501) unless the selected assignment is the caller's live missionary row in an active tenant, and tenant_guard.own_ministry names the caller's own worker row through account_links and its Party; it locks that Party FOR SHARE and refuses (42501) unless the worker row is the one its profile maps to; it writes only a post of that ministry that the caller authored, an edit only while the post still has the updated_at (and, for an autosave, the draft state) it was loaded with (40001 otherwise), takes no owner, assignment, Party or profile argument, and the posts trigger sets the review state; since AL-2680 WP7 PR 2a it refuses (22023) an update naming an image that is not a ready upload the caller started for their own ministry, and under the automatic policy writes the media uses of the update it approved. AL-2678 WP5-Expand (D-18, 20270143010000): the worker row's login is the sole account link to its Party, never missionaries.profile_id, and unless that link is the caller's it refuses (42501, HINT worker_not_linked)";

const withdrawOwnMinistryUpdateReason =
  "AL-2680 WP7 PR 1 invariant 1 (Q2): a missionary withdraws their own update with no reason. Same opening and checks as submit_ministry_update; it locks and changes only a submitted or approved post of the caller's own ministry that the caller authored (22023 for any other state) and writes one audit row";

const startOwnMediaUpload =
  "tenant_guard.start_own_media_upload(p_tenant_id uuid, p_byte_size bigint, p_mime_type text)";

const admitOwnMediaFinalize =
  "tenant_guard.admit_own_media_finalize(p_tenant_id uuid, p_asset_id uuid)";

const startOwnMediaUploadReason =
  "AL-2680 WP7 PR 2a invariant 8 (Q2): a missionary starts an upload of an image for their own updates. Same opening and checks as submit_ministry_update (begin_human_command(<tenant>, NULL), lock_live_assignment, own_ministry); it refuses (22023) a size outside 1 to 15728640 bytes or a type other than JPEG, PNG or WebP, inserts one uploading media_assets row whose created_by is the caller and one ministry_media_uploads row naming the caller's own ministry, and takes no owner, assignment, Party or profile argument";

const admitOwnMediaFinalizeReason =
  "AL-2680 WP7 PR 2a invariant 8 (Q2): the admission of a missionary's finalize, before the storage module writes anything. Same opening and checks as submit_ministry_update; it locks FOR SHARE the asset only when it is an uploading or ready upload the caller started for their own ministry and refuses (42501) otherwise; it writes nothing and takes no owner, assignment, Party or profile argument";

const saveMinistryUpdate =
  "tenant_guard.save_ministry_update(p_tenant_id uuid, p_post_id uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean, p_expected_updated_at timestamp with time zone, p_expected_draft boolean)";

const saveMinistryUpdateReason =
  "AL-2680 WP7 PR 1e (issue 2850 items 27 and 28): submit_ministry_update's save, with the same opening, checks, preconditions (40001 when the stored updated_at or the draft state moved) and audit row, answering the update's id with the updated_at its own write stored, so the next save's expectation comes from that write. WP7 2a applies the same own-image requirement and automatic approval media uses as submit; it takes no owner, assignment, Party or profile argument. AL-2678 WP5-Expand (D-18, 20270143010000): as submit, the worker row's login is the sole account link to its Party and must be the caller's, never missionaries.profile_id";

const createMinistryUpdate =
  "tenant_guard.create_ministry_update(p_tenant_id uuid, p_create_key uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean)";

const createMinistryUpdateReason =
  "AL-3339 ISM-06: the composer's create, keyed so that a save sent again after a lost answer reaches the update its key created. It opens as save_ministry_update does and checks the worker record's link to the sign-in on every path, then serializes on the caller's key and locks the keyed update. It creates through save_ministry_update and records the key in private.ministry_update_create_keys, answers the same words without a write, saves other words through save_ministry_update while the update holds the revision last stored under the key, or writes nothing and answers changed. It takes no owner, assignment, Party or profile argument";

const submitProfileRevision =
  "tenant_guard.submit_profile_revision(p_tenant_id uuid, p_story text, p_tagline text, p_display_name text, p_photo_asset_id uuid)";

const submitProfileRevisionReason =
  "AL-2680 WP7 Profile: the live missionary submits their own ministry’s story, tagline, display name and ready custody photo under the Party lock without withdrawing another login’s waiting revision. A restricted Party is refused. Automatic policy approves and appends the use in the same transaction only when no post-restriction review hold stands in private.profile_review_holds and private.worker_may_publish_without_review answers true for the caller’s own ministry (AL-2911, ADR-0242 decision 1: staff have reviewed the worker as standard).";

const withdrawOwnProfileRevision =
  "tenant_guard.withdraw_own_profile_revision(p_tenant_id uuid, p_revision_id uuid)";

const withdrawOwnProfileRevisionReason =
  "AL-2680 WP7 Profile: the live missionary withdraws only their own submitted or approved revision, under the same Party lock and without a reason. The action records the actor and assignment.";

const readOfferedStartingGuide =
  "tenant_guard.read_offered_starting_guide(p_tenant_id uuid)";

const readOfferedStartingGuideReason =
  "AL-2147: a missionary reads the starting guide their organization offers. It opens with begin_human_command(<tenant>, NULL), which resolves the caller's one live assignment in an active tenant, then refuses (42501) any assignment that is not a missionary row. It answers with the offered release's text or not_offered, never a draft, an earlier release or who wrote it; it writes nothing, locks nothing, acts on no ministry and takes no owner, assignment, Party or profile argument";

const guideInvitationHidden =
  "tenant_guard.starting_guide_invitation_hidden(p_tenant_id uuid)";

const guideInvitationHiddenReason =
  "AL-2147: a missionary reads whether they hide the Home invitation to the starting guide in this organization. It opens with begin_human_command(<tenant>, NULL), which resolves the caller's one live assignment in an active tenant, then refuses (42501) any assignment that is not a missionary row. It answers yes or no about the caller alone; it writes nothing, locks nothing, acts on no ministry and takes no owner, assignment, Party or profile argument";

const setGuideInvitationHidden =
  "tenant_guard.set_starting_guide_invitation_hidden(p_tenant_id uuid, p_hidden boolean)";

const setGuideInvitationHiddenReason =
  "AL-2147: a missionary hides the Home invitation to the starting guide in this organization, or brings it back. It opens with begin_human_command(<tenant>, NULL); tenant_guard.lock_live_assignment then refuses (42501) unless the selected assignment is the caller's live missionary row in an active tenant. It adds or removes one row of private.hidden_guide_invitations for the caller in the entered organization and nothing else, not even an audit row, because the choice must not become evidence of use (AC28-C41-03). It acts on no ministry and takes no owner, assignment, Party or profile argument";

const checkInsOffered = "tenant_guard.check_ins_offered(p_tenant_id uuid)";

const checkInsOfferedReason =
  "AL-2141: a missionary asks whether they can open a private check-in in this organization. It opens with begin_human_command(<tenant>, NULL), which resolves the caller's one live assignment in an active tenant, then refuses (42501) any assignment that is not a missionary row. It tests for the retention period or the caller's own unexpired, nonempty writing and returns no text. It writes nothing, locks nothing, acts on no ministry and takes no owner, assignment, Party or profile argument";

const readCheckInDraft = "tenant_guard.read_check_in_draft(p_tenant_id uuid)";

const readCheckInDraftReason =
  "AL-2141: a missionary reads their own private check-in in this organization. It opens with begin_human_command(<tenant>, NULL), which resolves the caller's one live assignment in an active tenant, then refuses (42501) any assignment that is not a missionary row. It returns only the caller's unexpired writing, marked read-only after withdrawal of the retention period. While offered, an unexpired blank returns its revision alone. The table policy admits no other row. It writes nothing, locks nothing, acts on no ministry and takes no owner, assignment, Party or profile argument";

const saveCheckInDraft =
  "tenant_guard.save_check_in_draft(p_tenant_id uuid, p_body text, p_expected_revision uuid, p_operation_id uuid)";

const saveCheckInDraftReason =
  "AL-2141: a missionary saves or removes their own private check-in in this organization. It opens with begin_human_command(<tenant>, NULL); tenant_guard.lock_live_assignment then refuses (42501) unless the selected assignment is the caller's live missionary row in an active tenant. It reserves an empty revision only with a period and no live draft. With a period another reservation conflicts even on a blank. It writes or clears only against a live matching revision. Only the current operation can be acknowledged again with identical input. The writer and period are locked during the decision. Superseded operation IDs protect that draft until each original deadline. Only the caller’s own receipts are read, inserted or pruned. Without a period only an exact retry or clearing retained writing is allowed. It writes no audit row, because an audit entry would tell staff who writes and when. It acts on no ministry and takes no owner, assignment, Party or profile argument";

const readOfferedResource =
  "tenant_guard.read_offered_resource(p_tenant_id uuid, p_resource_id uuid)";

const readOfferedResourceReason =
  "AL-2145: a missionary opens one resource of their organization's library. It opens with begin_human_command(<tenant>, NULL), which resolves the caller's one live assignment in an active tenant, then refuses (42501) any assignment that is not a missionary row. It answers with the current publication's text when its audience names missionaries, and with one not_available answer for a withdrawn, unpublished, staff-only or unknown id; it writes nothing, locks nothing, acts on no ministry and takes no owner, assignment, Party or profile argument";

const readOfferedResources =
  "tenant_guard.read_offered_resources(p_tenant_id uuid, p_search text, p_category text, p_after_title text, p_after_id uuid, p_limit integer)";

const readOfferedResourcesReason =
  "AL-2145: a missionary searches their organization's resource library. It opens with begin_human_command(<tenant>, NULL), which resolves the caller's one live assignment in an active tenant, then refuses (42501) any assignment that is not a missionary row. Search, categories, totals and the next page come only from current publications whose audience names missionaries, never from a draft or a withdrawn one; it writes nothing, locks nothing, acts on no ministry and takes no owner, assignment, Party or profile argument";

export const reviewedOwnMinistry = Object.freeze({
  [guideInvitationHidden]: Object.freeze({
    reason: guideInvitationHiddenReason,
    digest: "4684fddcd4cf6e60beacac7805276cba18c7a4eb776186f168c8349a3b043fdc",
  }),
  [setGuideInvitationHidden]: Object.freeze({
    reason: setGuideInvitationHiddenReason,
    digest: "6fefd2f6c40259a664602357345cfdbfab0041efdd21c896344d4eff30e1a6d5",
  }),
  [checkInsOffered]: Object.freeze({
    reason: checkInsOfferedReason,
    digest: "9065ab911562193b5c5b85e3de7c103d5d5d04821c3677bbe424774a2584d705",
  }),
  [readCheckInDraft]: Object.freeze({
    reason: readCheckInDraftReason,
    digest: "ecf4275770e8fc92faa3bad30f0c7398c8ba87a2b3f6e2e2ea9b100cca1d6965",
  }),
  [saveCheckInDraft]: Object.freeze({
    reason: saveCheckInDraftReason,
    digest: "7f294b4cb6870704666703348be72d0d9aed1c417545f59654abe6cf0b752cb5",
  }),
  [readOfferedResource]: Object.freeze({
    reason: readOfferedResourceReason,
    digest: "72558097c012bffb8f6c0219b70b0ea6ca6e7f05b89b0907e0376dea64802ec0",
  }),
  [readOfferedResources]: Object.freeze({
    reason: readOfferedResourcesReason,
    digest: "7aff2ced4e93573fa672d319ab2136a3597ce947828c4c24eb75d3f01a2cd858",
  }),
  [readOfferedStartingGuide]: Object.freeze({
    reason: readOfferedStartingGuideReason,
    digest: "198d764b4c7c5e0639907a821e3fc7ef5a5b049278ea99b00492183f46b7331f",
  }),
  [withdrawOwnProfileRevision]: Object.freeze({
    reason: withdrawOwnProfileRevisionReason,
    digest: "319cbe99c86e6671d511adfe0b45df81ea4d2d9842d7deac2baad1dc7e1637d9",
  }),
  [submitProfileRevision]: Object.freeze({
    reason: submitProfileRevisionReason,
    digest: "6313a27e5194b5665602652331888d5aa73cf729d3c6478bda24c03cfc71ba3d",
  }),
  [submitMinistryUpdate]: Object.freeze({
    reason: submitMinistryUpdateReason,
    digest: "265cfca51508d6cb62d0de4759e20a401f1b652cd5d25e5483ba31923dc58135",
  }),
  [saveMinistryUpdate]: Object.freeze({
    reason: saveMinistryUpdateReason,
    digest: "b7be7fb1d9af702dc57f43fe767d29c6ad776b596a74c23fb42db56470f608b9",
  }),
  [createMinistryUpdate]: Object.freeze({
    reason: createMinistryUpdateReason,
    digest: "2cfcbc7c46764d9aa423989ac0143f2da3e8e793c48d17c7804a67778fe33c13",
  }),
  [withdrawOwnMinistryUpdate]: Object.freeze({
    reason: withdrawOwnMinistryUpdateReason,
    digest: "9d208e64528a4a7bc3e794e9cee10cb488b903ffa6158c77f3eeb225653dd6d4",
  }),
  [startOwnMediaUpload]: Object.freeze({
    reason: startOwnMediaUploadReason,
    digest: "d020d5cb1ef847b46e9bd756c0237f66d8fa77356e80556228df843a10435f2d",
  }),
  [admitOwnMediaFinalize]: Object.freeze({
    reason: admitOwnMediaFinalizeReason,
    digest: "4dd5ea5125b865012ddcd64d98313712d44090ac74dd997d47046179b5a166cf",
  }),
});

export const ownMinistryEntries = Object.freeze([
  Object.freeze({ function: checkInsOffered, reason: checkInsOfferedReason }),
  Object.freeze({ function: readCheckInDraft, reason: readCheckInDraftReason }),
  Object.freeze({ function: saveCheckInDraft, reason: saveCheckInDraftReason }),
  Object.freeze({
    function: guideInvitationHidden,
    reason: guideInvitationHiddenReason,
  }),
  Object.freeze({
    function: setGuideInvitationHidden,
    reason: setGuideInvitationHiddenReason,
  }),
  Object.freeze({
    function: readOfferedResource,
    reason: readOfferedResourceReason,
  }),
  Object.freeze({
    function: readOfferedResources,
    reason: readOfferedResourcesReason,
  }),
  Object.freeze({
    function: readOfferedStartingGuide,
    reason: readOfferedStartingGuideReason,
  }),
  Object.freeze({
    function: withdrawOwnProfileRevision,
    reason: withdrawOwnProfileRevisionReason,
  }),
  Object.freeze({
    function: submitProfileRevision,
    reason: submitProfileRevisionReason,
  }),
  Object.freeze({
    function: submitMinistryUpdate,
    reason: submitMinistryUpdateReason,
  }),
  Object.freeze({
    function: withdrawOwnMinistryUpdate,
    reason: withdrawOwnMinistryUpdateReason,
  }),
  Object.freeze({
    function: startOwnMediaUpload,
    reason: startOwnMediaUploadReason,
  }),
  Object.freeze({
    function: admitOwnMediaFinalize,
    reason: admitOwnMediaFinalizeReason,
  }),
  Object.freeze({
    function: saveMinistryUpdate,
    reason: saveMinistryUpdateReason,
  }),
  Object.freeze({
    function: createMinistryUpdate,
    reason: createMinistryUpdateReason,
  }),
]);

const lockLiveAssignment =
  "tenant_guard.lock_live_assignment(p_ctx tenant_guard.command_context, p_capability text)";

const ownMinistryHelper =
  "tenant_guard.own_ministry(p_ctx tenant_guard.command_context)";

export const reviewedOwnMinistryHelpers = Object.freeze({
  [lockLiveAssignment]: Object.freeze({
    reason:
      "AL-2680 WP7 PR 1, fix round C3: the lane's assignment check. It takes the tenant FOR SHARE through private.share_lock_tenant and the selected membership FOR SHARE, and refuses (42501) unless that row is the caller's live assignment in an active tenant, a missionary row when no capability is named, or one holding the named capability",
    digest: "012bf2cdb9fef2d480726faedf02a20bfa1b3689d82ea6b54b671aabecbf94ed",
  }),
  [ownMinistryHelper]: Object.freeze({
    reason:
      "AL-2680 WP7 PR 1, fix round C3: the lane's ministry. It names the caller's own worker row through account_links and its Party and refuses (42501) when there is none. AL-2678 WP5 rest part C (D-18, 20261127120100): only when that row's login is the caller's and the login holds no other worker row in the organization, the workspace's placement; the refusal carries HINT worker_record_not_set_up. Fix round C1: VOLATILE, it first takes the key lock (ministry_assignment_key, organization:caller) that every write of a worker row of that login takes, so the placement it reads holds to commit. AL-2678 WP5-Expand (D-18, 20270143010000): the caller's account link to the row's Party is the placement, never missionaries.profile_id, and only while no other login links to that Party; a login links to one Party per organization and a Party has one worker row there, so the row is the caller's alone",
    digest: "914ceaccc5d92b53647d620bb6ccce9f30ef6451c9719a3aca336bc42bcc48e1",
  }),
});

const eveOperatorOpening =
  "tenant_guard.begin_eve_operator_command(p_tenant_id uuid)";

export const reviewedEveOperatorOpening = Object.freeze({
  [eveOperatorOpening]: Object.freeze({
    reason:
      "AL-2910 under ADR-0241:23-24 (every Eve endpoint enforces a verified authz.platform_operators identity with MFA; tenantAdministrator grants zero access to Eve governance state): the opening of every Eve human command. It runs tenant_guard.begin_human_command(<tenant>) with no capability, then refuses (42501, 'platform: ...') a caller who is not signed in, is not on the operator list or whose session is not aal2, as platform.require_operator() does, then refuses (42501) unless the selected assignment is a staff row carrying the administrator flag. It names no capability, so no tenant bundle can admit a caller. AL-2910 lane A2b, item 12 (20270147010000): it reads that assignment FOR SHARE in the organization it entered and refuses (42501) unless the row is still the caller's live staff row with the administrator flag, so a demotion cannot commit between the opening and the command's write. Fix round, item 2 (same migration): the operator-list test is private.lock_platform_operator_row(tenant_guard.caller_id()), which reads the caller's row in authz.platform_operators FOR KEY SHARE, so a removal cannot commit between the opening and the command's write either. Fix round, item 3 (same migration): the opening and that helper carry SET lock_timeout TO '5s' as a function mark, so a wait behind a demotion or removal that does not commit ends in five seconds with 55P03, refused, whatever the calling session sets. AL-2683 (20270357366913): that helper also refuses (42501) a login with a row in private.login_locks, so the opening admits no locked operator; its own body does not change",
    digest: "701e79dc0e261c412cbe89f455bcadd0d09692d21c904989971872a73995c543",
  }),
});

const EVE_OPERATOR_OPENING =
  /^\s*(?:PERFORM\s+|[a-z_][\w$]*\s*:=\s*)tenant_guard\.begin_eve_operator_command\s*\(\s*(?:[a-z_][\w$]*|\$[1-9]\d*)\s*\)\s*;/i;

const CALLS_EVE_OPERATOR_OPENING =
  /tenant_guard\s*\.\s*"?begin_eve_operator_command"?\s*\(/i;

export function eveOperatorOpeningExceptions(
  commands,
  reviewed = reviewedEveOperatorOpening,
  stripComments = (body) => body,
) {
  const failures = [];

  for (const [signature, pinned] of Object.entries(reviewed)) {
    const name = signature.slice(0, signature.indexOf("("));

    const target = commands.find(
      (command) =>
        command.function === signature && command.schema === "tenant_guard",
    );

    const used = commands.some(
      (command) =>
        command.function !== signature &&
        CALLS_EVE_OPERATOR_OPENING.test(
          stripComments(String(command.body ?? "")),
        ),
    );

    const sameName = commands.filter(
      (command) =>
        command.function.slice(0, command.function.indexOf("(")) === name,
    );

    if (!target && !used && !sameName.length) {
      continue;
    }

    if (
      !target ||
      sameName.length !== 1 ||
      target.owner !== "postgres" ||
      target.definer ||
      target.language !== "plpgsql" ||
      target.authenticated ||
      target.service_role ||
      target.anon ||
      target.public_execute ||
      !pinned?.reason?.trim() ||
      pinned.digest !== digest(target.body)
    ) {
      failures.push({
        code: "COMMAND_EXCEPTION_UNREVIEWED",
        function: signature,
        detail:
          "Missing or changed Eve operator opening: the one postgres-owned SECURITY INVOKER plpgsql function of its name, which no API role may execute, with its reviewed body",
      });
    }
  }

  return { failures };
}

const agentOpening =
  "tenant_guard.begin_agent_command(p_tenant_id uuid, p_access_digest bytea, p_address text, p_capability text)";

export const reviewedAgentOpening = Object.freeze({
  [agentOpening]: Object.freeze({
    reason:
      "AL-2898 under ADR-0224 (amendment of 2026-12-25) and ADR-0240, section 5: the opening of every agent's entry. It refuses (42501) a request that carries a signed-in person or an assignment, reads the token by its digest in the organization that was entered, names the agent for the audit log, refuses a token that has ended or expired before any lock, and proves agent, owner, organization and right with tenant_guard.lock_live_agent, then, with the connection locked FOR SHARE, that connection and token are live, the owner may still act in the connection's Legal Entity, the right is in the scope and the address is the one the connection was made for and still the organization's own. Its nested block catches one error, the refusal of lock_live_agent by its text; every other one is raised again. A refusal is an answer (credential, right or busy), so that its audit row stays. It takes one of the places for requests at the same moment last",
    digest: "505cece665bd5e071b85f58fb36cabc8cc7daf9038b17d11a9b70806a36dac12",
  }),
});

const agentRequestLimits = Object.freeze({
  statement_timeout: "5s",
  lock_timeout: "2s",
});

const exchangeLimits = Object.freeze({
  statement_timeout: "8s",
  lock_timeout: "7s",
});

const limitedByWrapper = Object.freeze({
  because:
    "The public wrapper sets the limits on the outer statement. The guard schema is not exposed.",
});

export const AGENT_TOKEN_READERS = Object.freeze(
  Object.fromEntries([
    [
      "public.agent_read_accounting_report(p_access_digest bytea, p_address text, p_first_month date, p_last_month date)",
      agentRequestLimits,
    ],
    [
      "public.agent_read_accounting_report_gaps(p_access_digest bytea, p_address text, p_last_month date)",
      agentRequestLimits,
    ],
    [
      "public.take_agent_request(p_access_digest bytea, p_address text)",
      agentRequestLimits,
    ],
    [
      "public.agent_can_view_accounting(p_access_digest bytea, p_address text)",
      agentRequestLimits,
    ],
    [
      "tenant_guard.take_agent_request(p_tenant_id uuid, p_access_digest bytea, p_address text)",
      Object.freeze({
        because:
          "its one caller, public.take_agent_request, carries the limits, and a limit of the statement counts from the outermost call",
      }),
    ],
    [
      "public.exchange_agent_code(p_code_digest bytea, p_client_id text, p_redirect_uri text, p_challenge text, p_address text, p_access_digest bytea, p_refresh_digest bytea)",
      exchangeLimits,
    ],
    [
      "tenant_guard.exchange_agent_code(p_tenant_id uuid, p_code_digest bytea, p_client_id text, p_redirect_uri text, p_challenge text, p_address text, p_access_digest bytea, p_refresh_digest bytea)",
      limitedByWrapper,
    ],
    [
      "public.exchange_agent_refresh(p_refresh_digest bytea, p_client_id text, p_address text, p_access_digest bytea, p_new_refresh_digest bytea)",
      exchangeLimits,
    ],
    [
      "tenant_guard.exchange_agent_refresh(p_tenant_id uuid, p_refresh_digest bytea, p_client_id text, p_address text, p_access_digest bytea, p_new_refresh_digest bytea)",
      limitedByWrapper,
    ],
    [
      "public.end_agent_connection_by_token(p_digest bytea, p_client_id text)",
      exchangeLimits,
    ],
    [
      "tenant_guard.end_agent_connection_by_token(p_tenant_id uuid, p_digest bytea, p_client_id text)",
      limitedByWrapper,
    ],
    [
      "public.trim_agent_credentials(p_limit integer)",
      Object.freeze({
        because:
          "Maintenance deletes a bounded batch with SKIP LOCKED, outside the queues, and holds no live credential.",
      }),
    ],
  ]),
);

/** @type {Readonly<Record<string, string>>} */
export const AGENT_ENTRIES_WITHOUT_ENTITY = Object.freeze({
  "tenant_guard.agent_can_view_accounting(p_tenant_id uuid, p_access_digest bytea, p_address text)":
    "It proves the token for a request that reads nothing, and reads no row of a Legal Entity itself. The opening has proved the connection's Legal Entity already.",
});

const NAMES_AGENT_OPENING = /\bbegin_agent_command\b/i;

const NAMES_AGENT_TOKENS = /\bagent_(?:tokens|authorization_requests)\b/i;

const bareName = (command) =>
  command.function
    .slice(command.function.indexOf(".") + 1, command.function.indexOf("("))
    .replaceAll("$", String.raw`\$`);

const keepsItsLimits = (limits, settings) =>
  limits.because === undefined
    ? ["statement_timeout", "lock_timeout"].every(
        (name) =>
          /^[1-9]\d*(?:ms|s)$/.test(limits[name] ?? "") &&
          settings?.includes(`${name}=${limits[name]}`),
      )
    : limits.because.trim() !== "";

const AGENT_ENTRY_OPENING =
  /^\s*PERFORM\s+tenant_guard\.enter\s*\(\s*([a-z_][\w$]*)\s*\)\s*;\s*([a-z_][\w$]*)\s*:=\s*tenant_guard\.begin_agent_command\s*\(\s*\1\s*,\s*[a-z_][\w$]*\s*,\s*[a-z_][\w$]*\s*,\s*'([a-z][a-z0-9_.]+)'\s*\)\s*;/i;

const refusalAnswer = (variable) =>
  `IF ${variable}.refusal IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', ${variable}.refusal); END IF;`;

const NAMES_LEGAL_ENTITY = /legal_entity/i;

const changesVariable = (variable, raw, masked) => {
  const name = variable.replaceAll("$", String.raw`\$`);
  const field = String.raw`(?:[\w$]+\s*\.\s*)?\b${name}(?![\w$])(?:\s*\.\s*[\w$]+|\s*\[[^\]]*\])*`;

  return (
    raw.toLowerCase().includes(`"${variable.toLowerCase()}"`) ||
    [
      String.raw`${field}\s*:=`,
      String.raw`(?:^|;|\b(?:BEGIN|THEN|ELSE|LOOP)\b)\s*${field}\s*=`,
      String.raw`\bINTO\s+(?:STRICT\s+)?(?:[\w$.]+\s*,\s*)*${field}`,
      String.raw`\bFOR(?:EACH)?\s+(?:[\w$.]+\s*,\s*)*${field}`,
      String.raw`\bDECLARE\b(?:(?!\bBEGIN\b)[\s\S])*?(?<![\w$.])${name}\s`,
    ].some((form) => new RegExp(form, "i").test(masked))
  );
};

const isAgentEntry = (command, frame, outerBlockHasHandler, withoutEntity) => {
  const opening = AGENT_ENTRY_OPENING.exec(frame?.raw ?? "");

  if (opening === null) {
    return false;
  }

  const [{ length }, , variable, capability] = opening;
  const raw = frame.raw.slice(length);
  const masked = frame.main.slice(length);

  return (
    command.schema === "tenant_guard" &&
    command.owner === "tenant_guard" &&
    command.definer &&
    command.language === "plpgsql" &&
    command.service_role &&
    !command.authenticated &&
    !command.anon &&
    !command.public_execute &&
    capabilities.has(capability) &&
    raw
      .replaceAll(/\s+/g, " ")
      .trimStart()
      .startsWith(refusalAnswer(variable)) &&
    !NAMES_LEGAL_ENTITY.test(
      command.function.slice(command.function.indexOf("(")),
    ) &&
    (masked.includes(`${variable}.legal_entity_id`) ||
      Boolean(withoutEntity[command.function]?.trim())) &&
    !/:=|=|\b(?:DEFAULT|ALIAS)\b/i.test(frame.declarations) &&
    !outerBlockHasHandler(frame.main) &&
    !changesVariable(variable, raw, masked) &&
    !NAMES_AGENT_OPENING.test(raw)
  );
};

export function agentOpeningExceptions(
  { commands, wrappers, tokenReaders, tokenRelations = [] },
  {
    reviewed = reviewedAgentOpening,
    readers = AGENT_TOKEN_READERS,
    withoutEntity = AGENT_ENTRIES_WITHOUT_ENTITY,
    stripComments = (body) => body,
    entryStatement,
    outerBlockHasHandler,
  },
) {
  const failures = [];

  const names = (row, pattern) =>
    pattern.test(stripComments(String(row.body ?? "")));

  const [[signature, pinned]] = Object.entries(reviewed);
  const name = signature.slice(0, signature.indexOf("("));

  const sameName = commands.filter(
    (command) =>
      command.function.slice(0, command.function.indexOf("(")) === name,
  );

  const callers = [
    ...commands.filter(
      (command) =>
        command.function !== signature && names(command, NAMES_AGENT_OPENING),
    ),
    ...wrappers.filter((wrapper) => names(wrapper, NAMES_AGENT_OPENING)),
  ];

  const target = sameName.find((command) => command.function === signature);

  if (
    (sameName.length > 0 || callers.length > 0) &&
    (!target ||
      sameName.length !== 1 ||
      target.owner !== "postgres" ||
      target.definer ||
      target.language !== "plpgsql" ||
      target.authenticated ||
      target.service_role ||
      target.anon ||
      target.public_execute ||
      !pinned?.reason?.trim() ||
      pinned.digest !== digest(target.body))
  ) {
    failures.push({
      code: "COMMAND_EXCEPTION_UNREVIEWED",
      function: signature,
      detail:
        "Missing or changed opening of agents' entries: the one postgres-owned SECURITY INVOKER plpgsql function of its name, which no API role may execute, with its reviewed body",
    });
  }

  for (const caller of callers) {
    if (
      !isAgentEntry(
        caller,
        entryStatement(caller.body),
        outerBlockHasHandler,
        withoutEntity,
      )
    ) {
      failures.push({
        code: "AGENT_ENTRY_SHAPE",
        function: caller.function,
        detail:
          "tenant_guard.begin_agent_command opens agents' entries only: a guard-owned SECURITY DEFINER plpgsql function in tenant_guard for service_role alone, whose first statements are PERFORM tenant_guard.enter(<tenant>), the opening for the same tenant with two arguments and one literal right, and exactly the RETURN of the refusal; it takes its Legal Entity from the opening and never from an argument (or says why not in AGENT_ENTRIES_WITHOUT_ENTITY), never changes the opening's answer, and has no initializers, no outer EXCEPTION section and no second call",
      });
    }
  }

  for (const { relation, body } of tokenRelations) {
    if (names({ body }, NAMES_AGENT_TOKENS)) {
      failures.push({
        code: "AGENT_TOKEN_RELATION",
        relation,
        detail:
          "a view or a rule names a credential table: only the functions in AGENT_TOKEN_READERS read a token",
      });
    }
  }

  const agentEntries = commands.filter(
    (command) =>
      command.function !== signature &&
      (names(command, NAMES_AGENT_OPENING) ||
        (command.service_role && names(command, NAMES_AGENT_TOKENS))),
  );

  const namesAgentEntry =
    agentEntries.length > 0
      ? new RegExp(
          String.raw`(?<![\w$])(?:${agentEntries.map(bareName).join("|")})(?![\w$])`,
          "i",
        )
      : null;

  const reviewedReaders = new Map(
    [
      ...tokenReaders.filter((row) => names(row, NAMES_AGENT_TOKENS)),
      ...(namesAgentEntry
        ? [...commands, ...wrappers].filter((row) =>
            names(row, namesAgentEntry),
          )
        : []),
    ].map((row) => [row.function, row]),
  );

  for (const reader of reviewedReaders.values()) {
    if (!Object.hasOwn(readers, reader.function)) {
      failures.push({
        code: "AGENT_TOKEN_READER",
        function: reader.function,
        detail:
          "it names a credential table and service_role may run it, or it calls an agent's entry: only the functions in AGENT_TOKEN_READERS find a request's organization and carry its limits",
      });
    } else if (!keepsItsLimits(readers[reader.function], reader.settings)) {
      failures.push({
        code: "AGENT_TOKEN_READER_LIMIT",
        function: reader.function,
        detail:
          "its statement_timeout and lock_timeout are not the ones AGENT_TOKEN_READERS says, or the list gives neither limits nor a reason",
      });
    }
  }

  for (const reader of Object.keys(readers)) {
    if (tokenReaders.length > 0 && !reviewedReaders.has(reader)) {
      failures.push({
        code: "AGENT_TOKEN_READER_STALE",
        function: reader,
        detail:
          "AGENT_TOKEN_READERS names a function that reads no token and calls no agent's entry",
      });
    }
  }

  return { failures };
}

const cancelRecurring =
  "tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)";

const donorLiveRecurringCommitments =
  "tenant_guard.donor_live_recurring_commitments(p_tenant uuid, p_limit integer)";

const donorStopOpening =
  "tenant_guard.begin_donor_stop_command(p_tenant_id uuid)";

export const reviewedDonorStopOpening = Object.freeze({
  [donorStopOpening]: Object.freeze({
    reason:
      "AL-2671 FR-02 under plan 5.5 (Tenant status by operation): a donor can still cancel their own monthly gift while the tenant is suspended, and the one remaining portal page reads that donor's live monthly gifts under the same rule. The opening is tenant_guard.begin_human_command's no-capability path for a donor assignment: a signed-in caller, the named or sole live membership in the tenant, the staff-session check, then 42501 unless the row is a donor row. Its one difference is the tenant-status condition: private.share_lock_tenant reads the status FOR SHARE and admits active or suspended, so a closed tenant is still refused ('tenant_guard: tenant is not active'). It then requires the request tenant to match and enters the tenant. Only the two reviewed callers may open with it",
    digest: "71cf4f318ade900acbb801505a09059bb11ec9008507dee89808d76039563531",
    callers: Object.freeze([cancelRecurring, donorLiveRecurringCommitments]),
  }),
});

const CALLS_DONOR_STOP_OPENING =
  /tenant_guard\s*\.\s*"?begin_donor_stop_command"?\s*\(/i;

export function donorStopOpeningExceptions(
  commands,
  reviewed = reviewedDonorStopOpening,
  stripComments = (body) => body,
) {
  const failures = [];

  for (const [signature, pinned] of Object.entries(reviewed)) {
    const name = signature.slice(0, signature.indexOf("("));

    const target = commands.find(
      (command) =>
        command.function === signature && command.schema === "tenant_guard",
    );

    const callers = commands.filter(
      (command) =>
        command.function !== signature &&
        CALLS_DONOR_STOP_OPENING.test(
          stripComments(String(command.body ?? "")),
        ),
    );

    const sameName = commands.filter(
      (command) =>
        command.function.slice(0, command.function.indexOf("(")) === name,
    );

    if (!target && !callers.length && !sameName.length) {
      continue;
    }

    if (
      !target ||
      sameName.length !== 1 ||
      target.owner !== "postgres" ||
      target.definer ||
      target.language !== "plpgsql" ||
      target.authenticated ||
      target.service_role ||
      target.anon ||
      target.public_execute ||
      !pinned?.reason?.trim() ||
      pinned.digest !== digest(target.body)
    ) {
      failures.push({
        code: "COMMAND_EXCEPTION_UNREVIEWED",
        function: signature,
        detail:
          "Missing or changed donor stop opening: the one postgres-owned SECURITY INVOKER plpgsql function of its name, which no API role may execute, with its reviewed body",
      });
    }

    for (const caller of callers) {
      if (!pinned?.callers?.includes(caller.function)) {
        failures.push({
          code: "COMMAND_EXCEPTION_UNREVIEWED",
          function: caller.function,
          detail: `Calls ${name}, which only the reviewed donor stop and its read may call`,
        });
      }
    }
  }

  return { failures };
}

const OWN_MINISTRY_OPENING =
  /^\s*(?:PERFORM\s+|[a-z_][\w$]*\s*:=\s*)tenant_guard\.begin_human_command\s*\(\s*(?:[a-z_][\w$]*|\$[1-9]\d*)\s*,\s*NULL\s*\)\s*;/i;

export function ownMinistryEntry(command, frame, outerBlockHasHandler) {
  return (
    command.language === "plpgsql" &&
    Boolean(frame) &&
    !/:=|=|\bDEFAULT\b/i.test(frame.declarations) &&
    OWN_MINISTRY_OPENING.test(frame.raw) &&
    !outerBlockHasHandler(frame.main)
  );
}

/** @typedef {readonly {function: string, reason: string}[]} ExceptionEntries */
/** @typedef {Readonly<Record<string, {reason: string, digest: string}>>} ExceptionReviews */

export function ownMinistryExceptions(
  commands,
  entries = /** @type {ExceptionEntries} */ (ownMinistryEntries),
  reviewed = /** @type {ExceptionReviews} */ (reviewedOwnMinistry),
  opens = () => true,
  helpers = {},
) {
  const allowed = new Set();
  const failures = [];

  for (const [signature, pinned] of Object.entries(helpers)) {
    const target = commands.find(
      (command) =>
        command.function === signature && command.schema === "tenant_guard",
    );

    if (
      !target ||
      target.owner !== "postgres" ||
      target.definer ||
      target.language !== "plpgsql" ||
      target.authenticated ||
      target.service_role ||
      target.anon ||
      target.public_execute ||
      !pinned?.reason?.trim() ||
      pinned.digest !== digest(target.body)
    ) {
      failures.push({
        code: "COMMAND_EXCEPTION_UNREVIEWED",
        function: signature,
        detail:
          "Missing or changed own-ministry helper: a postgres-owned SECURITY INVOKER plpgsql function that no API role may execute, with its reviewed body",
      });
    }
  }

  for (const entry of entries) {
    const target = commands.find(
      (command) =>
        command.function === entry.function &&
        command.authenticated &&
        !command.service_role &&
        command.schema === "tenant_guard",
    );

    const pinned =
      Object.hasOwn(reviewed, entry.function) && reviewed[entry.function];

    if (
      !target ||
      !pinned ||
      !entry.reason?.trim() ||
      pinned.reason !== entry.reason ||
      pinned.digest !== digest(target.body) ||
      !opens(target) ||
      allowed.has(entry.function)
    ) {
      failures.push({
        code: "COMMAND_EXCEPTION_UNREVIEWED",
        function: entry.function,
        detail:
          "Missing, stale, duplicate or changed own-ministry command, or one that does not open with tenant_guard.begin_human_command(<tenant>, NULL)",
      });
    } else {
      allowed.add(entry.function);
    }
  }

  return { allowed, failures };
}

export const isAssignmentReader = (command) =>
  command.function === assignmentReader &&
  digest(command.body) === assignmentReaderDigest;

export function preMembershipExceptions(
  commands,
  entries = /** @type {ExceptionEntries} */ (preMembershipEntries),
  reviewed = /** @type {ExceptionReviews} */ (reviewedPreMembership),
) {
  const allowed = new Set();
  const failures = [];

  for (const entry of entries) {
    const target = commands.find(
      (command) =>
        command.function === entry.function &&
        command.authenticated &&
        !command.service_role &&
        command.schema === "tenant_guard",
    );

    const pinned =
      Object.hasOwn(reviewed, entry.function) && reviewed[entry.function];

    if (
      !target ||
      !pinned ||
      !entry.reason?.trim() ||
      pinned.reason !== entry.reason ||
      pinned.digest !== digest(target.body) ||
      allowed.has(entry.function)
    ) {
      failures.push({
        code: "COMMAND_EXCEPTION_UNREVIEWED",
        function: entry.function,
        detail: "Missing, stale, duplicate or changed pre-membership exception",
      });
    } else {
      allowed.add(entry.function);
    }
  }

  return { allowed, failures };
}

const disabledRecurringDonorStub = `BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;`;

const reviewedRecurringDonorDigests = Object.freeze({
  "tenant_guard.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)":
    "a5f9b177d934ea53cb194e04700811ef5382fc93181b30d1dccab2d811dbae14",
  [cancelRecurring]:
    "04c915ad24bf5a20e3a1f9968e3e498852bd0b1e2f05066d3611c091069d5a62",
  "tenant_guard.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)":
    "289dd17d597a1defbfc6a262e0b429ade898dbe945c22d819370918eec2a99b9",
  "tenant_guard.donor_recurring_commitments(p_tenant uuid, p_limit integer)":
    "d62f0ea040cc14788fe6a0e00b3660240fae901b669449ee2f5c42430281fbcb",
  [donorLiveRecurringCommitments]:
    "8d4a81e68327c09228557613cdf14657b5a00ba41be9b5b1a6af2d1f2152031b",
  "tenant_guard.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)":
    "3b1e2b3ed9b2e19336203f85079b2757423913135d127c70153561b70dd08631",
  "tenant_guard.redeem_recurring_proof(p_tenant_id uuid, p_token text, p_selector text, p_landing_digest bytea)":
    "22ed3477d59a0a1861c55fa748c0781dc6de6641fc5d659deeb0d5d270b74f17",
  "tenant_guard.request_recurring_proof(p_tenant uuid, p_group uuid)":
    "26fd626a3b8e514d09e03408c5296f0275306a738eca4b6cb9432993e18bd33b",
  "tenant_guard.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)":
    "2532ef3c333d13655a4b20981c4fb1063665fc1a138d336b3fb0164f2ce544c2",
  "tenant_guard.skip_recurring_gift(p_tenant uuid, p_group uuid, p_date date, p_rev integer, p_key text)":
    "115f4e6756d267fc1736c37aeb66e4e43a0b5e37decdb494ab2e72ce1280d51e",
  "tenant_guard.pause_recurring_gift(p_tenant uuid, p_group uuid, p_starts_on date, p_resumes_on date, p_rev integer, p_key text)":
    "a97f8503176c84b55855d381acdd94622e5c253b4a8298e1d7762a94cdd5e68d",
  "tenant_guard.preview_recurring_pause(p_tenant uuid, p_group uuid, p_action text, p_resumes_on date)":
    "9311d3f8e3580d4fb45c45f0362e118cfb446539c0a5852fcd6e1f759969892e",
  "tenant_guard.resume_recurring_gift(p_tenant uuid, p_group uuid, p_ends_on date, p_rev integer, p_key text)":
    "096a5d686ce3ed9fe18c844aebda96f18ec1c3b0fc84c5141805971dd5157c53",
  "tenant_guard.change_recurring_destination(p_tenant uuid, p_group uuid, p_line uuid, p_fund uuid, p_missionary uuid, p_next date, p_rev integer, p_key text)":
    "ae5fe37e130f5392ac37d6b1123cb01c988a708fcc1bae41deb613569cf642cf",
  "tenant_guard.set_recurring_last_date(p_tenant uuid, p_group uuid, p_line uuid, p_last date, p_next date, p_rev integer, p_key text)":
    "99a44b7e085f7ddf7dd76cee480750408e048b7bb2066d3f15960b831c7ebe97",
  "tenant_guard.end_recurring_line(p_tenant uuid, p_group uuid, p_line uuid, p_next date, p_rev integer, p_key text)":
    "2e28ca1bc79d3f694564182ec9ec606876a298aee0e103653e4f4393e99ab43b",
  "tenant_guard.change_recurring_next_date(p_tenant uuid, p_group uuid, p_date date, p_next date, p_rev integer, p_key text)":
    "8f57b3749c94195534c976e29521139a7d643406fcb9de94e41e38a2806e1f1f",
  "tenant_guard.preview_recurring_change(p_tenant uuid, p_group uuid, p_action text, p_line uuid, p_fund uuid, p_missionary uuid, p_date date)":
    "5b721acefd5236a045e228198ca21221761fe19136d0f1c323699daae3070845",
  "tenant_guard.list_recurring_destinations(p_tenant uuid, p_group uuid, p_search text)":
    "dacf1e1d86dd33bbd993a18ee23343cff7a379c334c668da5c8e8c6f7b9ed6d3",
});

const importReaders = new Set([
  "tenant_guard.count_data_import_people(p_tenant_id uuid, p_import_id uuid, p_left_out_fields jsonb)",
  "tenant_guard.list_imports_source_namespaces(p_tenant_id uuid)",
  "tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)",
  "tenant_guard.read_data_import_file(p_tenant_id uuid, p_import_id uuid)",
  "tenant_guard.read_data_import_outcomes(p_tenant_id uuid, p_import_id uuid, p_outcome text, p_after_row integer, p_limit integer)",
  "tenant_guard.read_data_import_plan(p_tenant_id uuid, p_import_id uuid, p_plan_revision integer)",
  "tenant_guard.read_data_import_problems(p_tenant_id uuid, p_import_id uuid, p_after_row integer, p_limit integer)",
  "tenant_guard.read_imports_source_namespace(p_tenant_id uuid, p_namespace_id uuid)",
]);

function reviewedImportRead(command, frame, commands, outerBlockHasHandler) {
  if (
    command.function === "tenant_guard.read_imports_switches(p_tenant_id uuid)"
  ) {
    return (
      digest(command.body) ===
      "0a301eb777322ed018d8976ac4c331c67c618268da4bf385f6fe2f6ddd97bf59"
    );
  }

  if (
    !importReaders.has(command.function) ||
    outerBlockHasHandler(frame.main) ||
    !frame.raw.trimStart()
      .startsWith(`v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);`)
  ) {
    return false;
  }

  const helpers = commands.filter((c) =>
    c.function.startsWith("tenant_guard.require_import_reader("),
  );

  const [helper] = helpers;

  return (
    helpers.length === 1 &&
    helper.function ===
      "tenant_guard.require_import_reader(p_ctx tenant_guard.command_context)" &&
    helper.owner === "postgres" &&
    !helper.definer &&
    helper.language === "plpgsql" &&
    !helper.authenticated &&
    !helper.anon &&
    !helper.service_role &&
    !helper.public_execute &&
    digest(helper.body) ===
      "1d7a03c4d0c479e8bb4b05a8fdf9bb97b7e0daad79fc1e5d25873e659658d212"
  );
}

export function protectedEntry(command, frame, outerBlockHasHandler, commands) {
  if (
    command.language !== "plpgsql" ||
    !frame ||
    /:=|=|\bDEFAULT\b/i.test(frame.declarations)
  ) {
    return false;
  }

  if (
    Object.hasOwn(reviewedRecurringDonorDigests, command.function) &&
    command.body.trim() !== disabledRecurringDonorStub
  ) {
    return (
      command.authenticated &&
      !command.service_role &&
      !outerBlockHasHandler(frame.main) &&
      digest(command.body) === reviewedRecurringDonorDigests[command.function]
    );
  }

  if (command.service_role) {
    return (
      /^\s*PERFORM\s+tenant_guard\.enter\s*\(\s*(?:[a-z_][\w$]*|\$[1-9]\d*)\s*\)\s*;/i.test(
        frame.raw,
      ) && !outerBlockHasHandler(frame.main)
    );
  }

  const capability =
    /^\s*(?:PERFORM\s+|[a-z_][\w$]*\s*:=\s*)tenant_guard\.begin_human_command\s*\(\s*(?:[a-z_][\w$]*|\$[1-9]\d*)\s*,\s*'([a-z][a-z0-9_.]+)'\s*\)\s*;/i.exec(
      frame.raw,
    )?.[1];

  return (
    capabilities.has(capability) ||
    EVE_OPERATOR_OPENING.test(frame.raw) ||
    reviewedImportRead(command, frame, commands, outerBlockHasHandler)
  );
}

export const WORKER_WRAPPER_ANCHOR_LOOKUPS = Object.freeze([
  "public.resolve_verified_host",
]);

export const WORKER_WRAPPER_ANCHOR_SIGNATURES = Object.freeze({
  "public.resolve_verified_host": "public.resolve_verified_host(p_host text)",
});

export const WORKER_WRAPPER_TENANT_ARG_EXCEPTIONS = Object.freeze([
  "public.acquire_workflow_work_claim(p_tenant_id uuid, p_subject_type text, p_subject_id text, p_claimed_by text, p_ttl_seconds integer)",
  "public.release_workflow_work_claim(p_tenant_id uuid, p_claim_id uuid, p_status text)",
]);

const MULTI_WORD_SQL_TYPE =
  /^(?:double\s+precision|character\s+varying|character|timestamp(?:\s*\(\s*\d+\s*\))?\s+(?:with|without)\s+time\s+zone|time(?:\s*\(\s*\d+\s*\))?\s+(?:with|without)\s+time\s+zone|bit\s+varying)\b/i;

function splitTopLevelArgs(text) {
  const parts = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      i = close === -1 ? text.length : close;

      while (text[i + 1] === ch) {
        const next = text.indexOf(ch, i + 2);
        i = next === -1 ? text.length : next;
      }

      continue;
    }

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }

  const tail = text.slice(start);

  if (tail.trim()) {
    parts.push(tail);
  }

  return parts;
}

function unquoteIdentifier(raw) {
  const trimmed = raw.trim();

  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('""', '"').toLowerCase();
  }

  return trimmed.toLowerCase();
}

export function parseWrapperParameters(signature) {
  const open = signature.indexOf("(");
  const close = signature.lastIndexOf(")");
  const head = open === -1 ? signature : signature.slice(0, open);
  const dot = head.lastIndexOf(".");

  const wrapperShortName = unquoteIdentifier(
    dot === -1 ? head : head.slice(dot + 1),
  );

  if (open === -1 || close <= open) {
    return { namedParams: new Set(), paramCount: 0, wrapperShortName };
  }

  const inner = signature.slice(open + 1, close).trim();

  if (!inner) {
    return { namedParams: new Set(), paramCount: 0, wrapperShortName };
  }

  const namedParams = new Set();
  let paramCount = 0;

  for (const rawPart of splitTopLevelArgs(inner)) {
    const part = rawPart
      .trim()
      .replace(/^(?:INOUT|IN|OUT|VARIADIC)\s+/i, "")
      .replace(/\s+(?:DEFAULT|=)\s+[\s\S]*$/i, "")
      .trim();

    if (!part) {
      continue;
    }

    paramCount += 1;

    if (part.startsWith('"')) {
      const m = /^("(?:[^"]|"")+")\s+\S/.exec(part);

      if (m) {
        namedParams.add(unquoteIdentifier(m[1]));
      }

      continue;
    }

    if (MULTI_WORD_SQL_TYPE.test(part)) {
      continue;
    }

    const m = /^([A-Za-z_][A-Za-z0-9_$]*)\s+\S/.exec(part);

    if (m) {
      namedParams.add(m[1].toLowerCase());
    }
  }

  return { namedParams, paramCount, wrapperShortName };
}

function firstCallArgument(text, openIndex) {
  let depth = 0;

  for (let i = openIndex + 1; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      i = close === -1 ? text.length : close;

      while (text[i + 1] === ch) {
        const next = text.indexOf(ch, i + 2);
        i = next === -1 ? text.length : next;
      }

      continue;
    }

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth === 0) {
        return text.slice(openIndex + 1, i).trim();
      }

      depth -= 1;
    } else if (ch === "," && depth === 0) {
      return text.slice(openIndex + 1, i).trim();
    }
  }

  return null;
}

const IDENT = "[A-Za-z_][A-Za-z0-9_$]*";
const QUOTED_NAME_SENTINEL = "§";

const QUOTED_KEYWORDS = new Set(
  `absolute alias all alter analyse analyze and any array as asc assert asymmetric backward begin between both by
   call case cast chain check close cluster collate column column_name comment commit constant constraint
   constraint_name continue copy create cross current current_catalog current_date current_role current_time
   current_timestamp current_user cursor datatype deallocate debug declare default deferrable delete desc detail
   diagnostics discard distinct do drop dump else elseif elsif end error except exception execute exit false fetch
   filter first for foreach foreign forward from full get grant group having hint if ilike import in info
   initially inner insert intersect into is join key label last lateral leading left like limit listen localtime
   localtimestamp lock locked log loop merge message message_text move natural next no not notice notify nowait
   null of offset on only open option or order over perform pg_context pg_datatype_name pg_exception_context
   pg_exception_detail pg_exception_hint pg_routine_oid placing prepare primary print_strict_params prior query
   raise recursive references refresh reindex relative reset return returned_sqlstate returning reverse revoke
   right rollback row_count rowtype savepoint schema schema_name scroll security select session_user set share
   similar skip slice some sqlstate stacked strict symmetric system_user table table_name then to trailing true
   truncate type union unique unlisten update use_column use_variable user using vacuum variable_conflict variadic
   warning when where while window with within`
    .split(/\s+/)
    .filter(Boolean),
);

function normalizedBody(body, stripComments) {
  return stripComments(String(body ?? ""), { blankStrings: true }).replaceAll(
    /"((?:[^"]|"")+)"/g,
    (_quoted, name) =>
      /^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) &&
      !QUOTED_KEYWORDS.has(name.toLowerCase())
        ? name.toLowerCase()
        : QUOTED_NAME_SENTINEL.repeat(name.length + 2),
  );
}

function isPlpgsqlBody(text, language) {
  if (language) {
    return String(language).toLowerCase() === "plpgsql";
  }

  return /^\s*(?:<<\s*\w+\s*>>\s*)?(?:DECLARE|BEGIN)\b/i.test(text);
}

function escapeRegExp(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function localNames(text) {
  const names = new Set();

  for (const block of text.matchAll(/\bDECLARE\b([\s\S]*?)\bBEGIN\b/gi)) {
    for (const part of block[1].split(";")) {
      const declared = new RegExp(`^\\s*(${IDENT})\\b`).exec(part);

      if (declared) {
        names.add(declared[1].toLowerCase());
      }
    }
  }

  for (const label of text.matchAll(
    new RegExp(`<<\\s*(${IDENT})\\s*>>`, "g"),
  )) {
    names.add(label[1].toLowerCase());
  }

  for (const loop of text.matchAll(
    new RegExp(`\\bFOR\\s+(${IDENT}(?:\\s*,\\s*${IDENT})*)\\s+IN\\b`, "gi"),
  )) {
    for (const name of loop[1].split(",")) {
      names.add(name.trim().toLowerCase());
    }
  }

  return names;
}

function closingParenthesis(text, open) {
  let depth = 0;

  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") {
      depth += 1;
    } else if (text[i] === ")") {
      depth -= 1;

      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

const ANCHOR_ALIAS_KEYWORDS = new Set([
  "where",
  "join",
  "cross",
  "left",
  "right",
  "inner",
  "full",
  "natural",
  "union",
  "intersect",
  "except",
  "on",
  "using",
]);

const ANCHOR_ROW_LOCK =
  "(?:\\s+FOR\\s+(?:NO\\s+KEY\\s+UPDATE|UPDATE|SHARE|KEY\\s+SHARE)(?:\\s+(?:NOWAIT|SKIP\\s+LOCKED))?)?";

const ANCHOR_PREDICATE_FORBIDDEN =
  /\b(?:SELECT|JOIN|UNION|INTERSECT|EXCEPT|GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|OFFSET|FETCH|FOR)\b/i;

const STATEMENT_BOUNDARY_BEFORE = /(?:^|\b(?:BEGIN|THEN|ELSE|LOOP))\s*$/i;

function isPlainPredicate(text) {
  let depth = 0;

  for (const ch of text) {
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;

      if (depth < 0) {
        return false;
      }
    } else if (ch === "," && depth === 0) {
      return false;
    }
  }

  return depth === 0 && !ANCHOR_PREDICATE_FORBIDDEN.test(text);
}

function isLookupAnchorStatement(statement, variable, scope) {
  const into = variable
    ? `\\s+INTO\\s+(?:STRICT\\s+)?${escapeRegExp(variable)}`
    : "";

  const match = new RegExp(
    `^SELECT\\s+(${IDENT})\\s*\\.\\s*(${IDENT})${into}\\s+FROM\\s+(${IDENT})\\s*\\.\\s*(${IDENT})\\s*\\(\\s*(${IDENT})\\s*\\)(?:\\s+(?:AS\\s+)?(${IDENT}))?(?:\\s+WHERE\\s+([\\s\\S]+?))?\\s*$`,
    "i",
  ).exec(statement.trim());

  if (!match) {
    return false;
  }

  const [
    ,
    qualifierRef,
    columnRef,
    schemaRef,
    nameRef,
    argRef,
    aliasRef,
    predicate,
  ] = match;

  const lookup = `${schemaRef.toLowerCase()}.${nameRef.toLowerCase()}`;

  if (!WORKER_WRAPPER_ANCHOR_LOOKUPS.includes(lookup)) {
    return false;
  }

  const alias = aliasRef?.toLowerCase();

  if (alias && ANCHOR_ALIAS_KEYWORDS.has(alias)) {
    return false;
  }

  const qualifier = qualifierRef.toLowerCase();

  if (qualifier !== (alias ?? nameRef.toLowerCase())) {
    return false;
  }

  const argument = argRef.toLowerCase();

  if (!scope.namedParams.has(argument) || argument.includes("tenant")) {
    return false;
  }

  if (
    scope.namedParams.has(qualifier) ||
    scope.locals.has(qualifier) ||
    qualifier === scope.functionName
  ) {
    return false;
  }

  const column = columnRef.toLowerCase();

  if (
    ["null", "true", "false"].includes(column) ||
    scope.namedParams.has(column) ||
    scope.locals.has(column) ||
    column === scope.functionName
  ) {
    return false;
  }

  return predicate === undefined || isPlainPredicate(predicate);
}

function isAnchorStatement(statement, variable, scope) {
  if (
    !scope.namedParams.has("p_expected_tenant_id") &&
    isLookupAnchorStatement(statement, variable, scope)
  ) {
    return true;
  }

  const into = variable
    ? `\\s+INTO\\s+(?:STRICT\\s+)?${escapeRegExp(variable)}`
    : "";

  const match = new RegExp(
    `^SELECT\\s+(${IDENT})\\s*\\.\\s*(${IDENT})${into}\\s+FROM\\s+${IDENT}\\s*\\.\\s*(${IDENT})(?:\\s+(?:AS\\s+)?(${IDENT}))?\\s+WHERE\\s+([\\s\\S]+?)${ANCHOR_ROW_LOCK}\\s*$`,
    "i",
  ).exec(statement.trim());

  if (!match) {
    return false;
  }

  const [, qualifierRef, columnRef, relation, aliasRef, predicate] = match;
  const qualifier = qualifierRef.toLowerCase();
  const column = columnRef.toLowerCase();
  const alias = aliasRef?.toLowerCase();

  if (alias && ANCHOR_ALIAS_KEYWORDS.has(alias)) {
    return false;
  }

  if (qualifier !== (alias ?? relation.toLowerCase())) {
    return false;
  }

  if (
    scope.namedParams.has(qualifier) ||
    scope.locals.has(qualifier) ||
    qualifier === scope.functionName
  ) {
    return false;
  }

  if (
    ["null", "true", "false"].includes(column) ||
    scope.namedParams.has(column) ||
    scope.locals.has(column) ||
    column === scope.functionName
  ) {
    return false;
  }

  if (scope.namedParams.has("p_expected_tenant_id")) {
    const row = escapeRegExp(qualifier);

    const keyPredicate = new RegExp(
      `^\\s*${row}\\s*\\.\\s*tenant_id\\s*=\\s*p_expected_tenant_id\\s+AND\\s+` +
        `${row}\\s*\\.\\s*(${IDENT})\\s*=\\s*(${IDENT})(?=\\s*(?:AND\\b|$))`,
      "i",
    ).exec(predicate);

    const keyColumn = keyPredicate?.[1].toLowerCase();
    const input = keyPredicate?.[2].toLowerCase();

    if (
      column !== "tenant_id" ||
      !input ||
      keyColumn === "tenant_id" ||
      keyColumn === input ||
      input === variable ||
      !(scope.namedParams.has(input) || scope.locals.has(input)) ||
      /\bOR\b/i.test(predicate)
    ) {
      return false;
    }
  }

  return isPlainPredicate(predicate);
}

function statementAround(text, index) {
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
    } else if (ch === ";" && depth === 0) {
      if (i >= index) {
        return text.slice(start, i);
      }

      start = i + 1;
    }
  }

  return text.slice(start);
}

function isScalarAnchorRead(argument, scope) {
  let inner = argument.trim();

  while (
    inner.startsWith("(") &&
    closingParenthesis(inner, 0) === inner.length - 1
  ) {
    inner = inner.slice(1, -1).trim();
  }

  return isAnchorStatement(inner, null, scope);
}

function isVariableAnchorRead(variable, text, scope) {
  const v = escapeRegExp(variable);
  const assignment = new RegExp(`\\b${v}\\s*:=`, "i");

  const statementAssignment = new RegExp(
    `(?:^|;|\\bBEGIN|\\bTHEN|\\bELSE|\\bLOOP)\\s*${v}\\s*=(?!=)`,
    "i",
  );

  const declaredDefault = new RegExp(
    `\\b${v}\\s+[A-Za-z_][^;]*?(?::=|\\bDEFAULT\\b)`,
    "i",
  );

  const otherWrites = new RegExp(
    `(?:\\bDIAGNOSTICS\\b[^;]*\\b${v}\\b|\\bFOR\\s+${v}\\s+IN\\b)`,
    "i",
  );

  const initialisedDeclaration = new RegExp(
    `^\\s*${v}\\s[\\s\\S]*?(?::=|=|\\bDEFAULT\\b)`,
    "i",
  );

  const declaredWithValue = [
    ...text.matchAll(/\bDECLARE\b([\s\S]*?)\bBEGIN\b/gi),
  ].some((block) =>
    block[1].split(";").some((part) => initialisedDeclaration.test(part)),
  );

  if (
    assignment.test(text) ||
    statementAssignment.test(text) ||
    declaredDefault.test(text) ||
    declaredWithValue ||
    otherWrites.test(text)
  ) {
    return false;
  }

  const intoTargets = [
    ...text.matchAll(
      new RegExp(
        `\\bINTO\\s+(?:STRICT\\s+)?(?:${IDENT}\\s*,\\s*)*${v}\\b(?!\\s*[.(])`,
        "gi",
      ),
    ),
  ];

  if (intoTargets.length !== 1) {
    return false;
  }

  const statement = statementAround(text, intoTargets[0].index);

  for (const select of statement.matchAll(/\bSELECT\b/gi)) {
    if (!STATEMENT_BOUNDARY_BEFORE.test(statement.slice(0, select.index))) {
      continue;
    }

    if (isAnchorStatement(statement.slice(select.index), variable, scope)) {
      return true;
    }
  }

  return false;
}

export function workerWrapperCallsLookup(body, stripComments, lookup) {
  const name = escapeRegExp(lookup).replace("\\.", "\\s*\\.\\s*");

  return new RegExp(`\\b${name}\\s*\\(`, "i").test(
    normalizedBody(body, stripComments),
  );
}

export function workerWrapperPassesTenantArg(
  signature,
  body,
  stripComments,
  language,
) {
  if (WORKER_WRAPPER_TENANT_ARG_EXCEPTIONS.includes(signature)) {
    return false;
  }

  const { namedParams, wrapperShortName } = parseWrapperParameters(signature);

  for (const name of namedParams) {
    if (name.includes("tenant") && name !== "p_expected_tenant_id") {
      return true;
    }
  }

  const text = normalizedBody(body, stripComments);

  if (
    namedParams.has("p_expected_tenant_id") &&
    ((text.match(/\bp_expected_tenant_id\b/gi) ?? []).length !== 1 ||
      /\$\d+/.test(text))
  ) {
    return true;
  }

  if (/#\s*variable_conflict\b/i.test(text)) {
    return true;
  }

  for (const block of text.matchAll(/\bDECLARE\b([\s\S]*?)\bBEGIN\b/gi)) {
    if (/\bALIAS\b/i.test(block[1])) {
      return true;
    }
  }

  if (
    new RegExp(`tenant_guard\\s*\\.\\s*${QUOTED_NAME_SENTINEL}`, "i").test(text)
  ) {
    return true;
  }

  const callRe =
    /(?:^|[^A-Za-z0-9_$."])tenant_guard\s*\.\s*[A-Za-z_][A-Za-z0-9_$]*\s*\(/gi;

  const calls = [...text.matchAll(callRe)];

  if (calls.length === 0) {
    return true;
  }

  const plpgsql = isPlpgsqlBody(text, language);

  const scope = {
    namedParams,
    locals: plpgsql ? localNames(text) : new Set(),
    functionName: wrapperShortName,
  };

  for (const match of calls) {
    const openIndex = match.index + match[0].length - 1;
    const firstArg = firstCallArgument(text, openIndex);

    if (!firstArg) {
      return true;
    }

    if (isScalarAnchorRead(firstArg, scope)) {
      continue;
    }

    const variable = new RegExp(`^${IDENT}$`).test(firstArg)
      ? firstArg.toLowerCase()
      : null;

    if (
      !plpgsql ||
      !variable ||
      namedParams.has(variable) ||
      !isVariableAnchorRead(variable, text, scope)
    ) {
      return true;
    }
  }

  return false;
}

const WRAPPER_STATEMENT_RE =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|COPY|EXECUTE|CALL|CREATE|DROP|ALTER|GRANT|REVOKE|LOCK|NOTIFY|LISTEN|UNLISTEN|VACUUM|ANALY[SZ]E|REFRESH|CLUSTER|REINDEX|COMMENT|IMPORT|DISCARD|RESET|SET|PREPARE|DEALLOCATE|SECURITY\s+LABEL|DO|COMMIT|ROLLBACK|SAVEPOINT)\b/i;

const WRAPPER_NON_CALL_WORDS = new Set(
  `if elsif in any all some exists and or not values select from where on using as return when then
   else case end array row cast over filter within into join lateral by having limit offset union except
   intersect distinct is null between like ilike similar coalesce nullif greatest least exception raise
   varchar char character numeric decimal timestamp time interval bit varbit float double precision
   with recursive group order`
    .split(/\s+/)
    .filter(Boolean),
);

const WRAPPER_READ_ONLY_FUNCTIONS = new Set([
  "jsonb_build_object",
  "json_build_object",
  "jsonb_build_array",
  "to_jsonb",
  "jsonb_typeof",
  "btrim",
  "lower",
  "upper",
  "length",
  "char_length",
  "concat",
  "concat_ws",
  "format",
  "now",
  "clock_timestamp",
  "make_interval",
  "count",
  "max",
  "min",
  "cardinality",
  "array_length",
]);

export function workerWrapperHasWrite(
  body,
  stripComments,
  language,
  searchPath,
) {
  const text = normalizedBody(body, stripComments).replaceAll(
    /\bFOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|KEY\s+SHARE|SHARE)\b(?:\s+OF\s+[\w\s,]+?)?(?:\s+(?:NOWAIT|SKIP\s+LOCKED))?/gi,
    " ",
  );

  if (WRAPPER_STATEMENT_RE.test(text)) {
    return true;
  }

  if (
    new RegExp(`${QUOTED_NAME_SENTINEL}+\\s*(?:\\.\\s*${IDENT}\\s*)?\\(`).test(
      text,
    )
  ) {
    return true;
  }

  if (!isPlpgsqlBody(text, language) && /\bINTO\b/i.test(text)) {
    return true;
  }

  const callRe =
    /(?<![A-Za-z0-9_$.:])(?:([A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?([A-Za-z_][A-Za-z0-9_$]*)\s*\(/g;

  for (const match of text.matchAll(callRe)) {
    const before = text.slice(0, match.index).trimEnd();

    if (before.endsWith("::")) {
      continue;
    }

    const schema = match[1]?.toLowerCase() ?? null;
    const name = match[2].toLowerCase();

    if (schema === "tenant_guard") {
      continue;
    }

    if (
      schema !== null &&
      WORKER_WRAPPER_ANCHOR_LOOKUPS.includes(`${schema}.${name}`)
    ) {
      continue;
    }

    if (schema === null && WRAPPER_NON_CALL_WORDS.has(name)) {
      continue;
    }

    if (
      ((schema === null && searchPath === '""') || schema === "pg_catalog") &&
      WRAPPER_READ_ONLY_FUNCTIONS.has(name)
    ) {
      continue;
    }

    return true;
  }

  return false;
}
