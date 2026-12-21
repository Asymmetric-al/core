import { describe, expect, it } from "vitest";

import {
  compileNativeFixture,
  compileVirtualFixture,
  lineRangeForFunction,
} from "./generated-client-fixture";
import { clientFactories } from "./generated-types/client-factories";
import { contributions } from "./generated-types/contributions";
import { crmDetail } from "./generated-types/crm-detail";
import { crmReports } from "./generated-types/crm-reports";
import { funds } from "./generated-types/funds";
import { inboundEmail } from "./generated-types/inbound-email";
import { memberCare } from "./generated-types/member-care";
import { missionaryPortal } from "./generated-types/missionary-portal";
import { profileBackfill } from "./generated-types/profile-backfill";
import { rowHelpers, rowHelperSelfTests } from "./generated-types/row-helpers";
import { rpcRows } from "./generated-types/rpc-rows";
import { tableReads } from "./generated-types/table-reads";

const readFamilies = [
  clientFactories,
  tableReads,
  contributions,
  crmDetail,
  crmReports,
  funds,
  memberCare,
  missionaryPortal,
  inboundEmail,
  profileBackfill,
  rpcRows,
];

const fixture = `
import type { AdminSupabaseClient, getAdminClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type { Database, Json, Tables } from "@asym/database/types";
import type { InboundWorkerClient } from "../../../../packages/api/src/admin/support-hub/inbound-router";
import type { RequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import type { WorkflowLedgerClient } from "../../../../packages/api/src/workflows/ledger-client";
import type { createDatabaseClient } from "../../../../scripts/lib/database-client.mjs";
import type { databaseFactories } from "../../../integration/supabase/client-runtime-sdk.mjs";
import type { serviceClient, sweepClients } from "../../../integration/api-contract/live-stack";
import type { SupabaseClient } from "@supabase/supabase-js";

type Service = ReturnType<typeof serviceClient>;
type Sweep = ReturnType<typeof sweepClients>;
type ScriptClient = ReturnType<typeof createDatabaseClient>;
type VerificationSdk = ReturnType<typeof databaseFactories>;
type QualificationClient = ReturnType<VerificationSdk["createClient"]>;
type QualificationServer = ReturnType<VerificationSdk["createServerClient"]>;
type InboundWorkflowClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

${rowHelpers}

export async function positiveControl(
  admin: AdminSupabaseClient,
  server: ServerSupabaseClient,
  client: SupabaseClient<Database>,
  ledger: WorkflowLedgerClient,
  session: RequestSessionClient,
  script: ScriptClient,
  runtime: QualificationClient,
  ssr: QualificationServer,
  service: Service,
  sweep: Sweep,
  worker: InboundWorkerClient,
  workflow: InboundWorkflowClient,
  fulfilArgs: Database["public"]["Functions"]["fulfil_site_publish"]["Args"],
  firstChallengeArgs: Database["public"]["Functions"]["start_first_domain_verification"]["Args"],
) {
${readFamilies.map((family) => family.positive).join("\n")}

  return {
    exactRouterTenantStatus, exactCareActivity, exactCareRequirement,
    exactCareNote, exactBackfillProfile, exactAdapterDispatchKey,
    exactAdapterMessageLink,
    exactFeedContext, exactMetricsWorker, exactRecipientAnonymity,
    exactMediaAccess, exactContainReply, exactFulfilReply,
    exactFirstChallengeReply, exactAttachmentReply,
    exactRowInputAllocation, exactRowInputFund, exactLinkedLoginDonor,
    exactSearchDonor, exactContributionDonor, exactContributionStagedGift,
    exactCrmDetailDonation, exactCrmDetailStagedGift, exactCrmDetailActivity,
    exactCrmDetailPledge, exactCrmDetailLink, exactCrmReportDonation,
    exactCrmReportFund, exactCrmReportDonor, exactCrmReportExportDonor,
    exactCrmReportLink, exactFundGiftPosted, exactFundSummaryStagedGift,
    exactFundSummaryAllocation, exactPortalProfile, exactPortalMissionary,
    exactDonation, exactProfile, exactOrganization, exactAssignment,
    exactInteraction, exactHost, exactPage,
    exactDonationAmount, exactProfileEmail, exactTenantSlug,
    exactSessionRequirement, exactSweepProfile, exactSsrProfile,
    serviceIds, scopedIds, probe,
    campaignIds, donorIds, runtimeProfiles, runtimeFunds, serverProfiles,
    tenantState,
    dispatchKey,
    messageLink,
    avatar,
    careActivity,
    careNote,
    careInterval,
    linkRow,
    attempts,
    donationRow,
    profileRow,
    mediaRow,
    missionaryRows,
    fundRows,
    hostRows,
    pageRows,
    orgRows,
    assignmentRows,
    postRow,
    interactionRows,
    policyRows,
    overrideRows,
    tenantRow,
  };
}

${readFamilies.map((family) => family.negative).join("\n")}
${rowHelperSelfTests}
`;

const FIXTURE_PATH =
  "tests/unit/packages/database/__supabase_generated_types_fixture__.ts";

const negativeCases = [
  "negServiceDonorId",
  "negSweepProfileProjection",
  "negCatalogRow",
  "negSmokeCampaignId",
  "negAvatarDonorProjection",
  "negVerificationProfile",
  "negVerificationFund",
  "negVerificationSession",
  "negTenantStateProjection",
  "negDispatchKeyProjection",
  "negMessageLinkProjection",
  "negAvatarProjection",
  "negCareActivityProjection",
  "negCareNoteProjection",
  "negCareIntervalProjection",
  "negInboundLinkWrongProjection",
  "negDispatchHistoryWrongField",
  "negAdminDonationsWrongFieldType",
  "negAdminDonationsMisspelledProjection",
  "negAdminAccessProfileWrongProjection",
  "negCoreSessionMediaCustodyWrongProjection",
  "negCoreSessionMissionaryRpcWrongField",
  "negCoreSessionFundRpcWrongField",
  "negCoreSessionPublishHostsRpcWrongField",
  "negCoreSessionLiveSitePagesRpcWrongField",
  "negAuthOrgNamesRpcWrongField",
  "negAuthAssignmentsRpcWrongField",
  "negDatabaseQueryOncePostsWrongProjection",
  "negDatabasePostInteractionsRpcWrongField",
  "negEveRuntimeModelPoliciesWrongProjection",
  "negEveRuntimeBudgetOverridesWrongField",
  "negSeedDemoUsersTenantsWrongProjection",
  "negExactRowAnyField",
  "negExactRowAnyRow",
  "negExactRowWiderField",
  "negRowInputsAllocationAmount",
  "negRowInputsFundGoalAmount",
  "negLinkedLoginDonorId",
  "negSearchDonorId",
  "negContributionDonorPartyId",
  "negContributionStagedGiftDonationId",
  "negCrmDetailDonationAmount",
  "negCrmDetailStagedGiftRecordId",
  "negCrmDetailActivityAmount",
  "negCrmDetailPledgeFundId",
  "negCrmDetailLinkStagedGiftId",
  "negCrmReportDonationRefund",
  "negCrmReportFundKind",
  "negCrmReportDonorStatus",
  "negCrmReportExportDonorPreferences",
  "negCrmReportLinkStatus",
  "negFundGiftPostedDonationId",
  "negFundSummaryStagedGiftCurrency",
  "negFundSummaryAllocationAmount",
  "negPortalProfileEmail",
  "negPortalMissionaryFundingGoal",
  "negFeedContextDonorId",
  "negMetricsWorkerId",
  "negRecipientAnonymityFlag",
  "negMediaAccessTenantId",
  "negContainReplyUnparsed",
  "negFulfilReplyUnparsed",
  "negFirstChallengeReplyUnparsed",
  "negAttachmentReplyUnparsed",
  "negRouterTenantStatus",
  "negCareActivityDescription",
  "negCareRequirementIntervalDays",
  "negCareNoteContent",
  "negBackfillProfileAvatarUrl",
  "negAdapterDispatchKey",
  "negAdapterMessageLink",
];

describe.each([
  ["the classic compiler", compileVirtualFixture],
  ["the native compiler", compileNativeFixture],
])("generated Supabase Database types under %s", (_compiler, compile) => {
  it("rejects wrong projections and wrong field types across generated database reads while accepting the clean control", () => {
    const { diagnostics, sourceFile } = compile(fixture, FIXTURE_PATH);

    const positiveRange = lineRangeForFunction(sourceFile, "positiveControl");

    const lines = fixture.split("\n");

    const positiveDiagnostics = diagnostics
      .filter(
        (diag) =>
          diag.line >= positiveRange.startLine &&
          diag.line <= positiveRange.endLine,
      )
      .map((diag) => ({ ...diag, source: lines[diag.line - 1] }));

    expect(positiveDiagnostics).toEqual([]);

    const write = lineRangeForFunction(sourceFile, "negCatalogWrite");
    expect(
      diagnostics.filter(
        (diag) => diag.line >= write.startLine && diag.line <= write.endLine,
      ),
      "Expected TS2339 inside negCatalogWrite",
    ).toContainEqual(expect.objectContaining({ code: 2339 }));

    for (const fnName of negativeCases) {
      const range = lineRangeForFunction(sourceFile, fnName);

      const matching = diagnostics.filter(
        (diag) => diag.line >= range.startLine && diag.line <= range.endLine,
      );

      expect(
        matching.some((diag) => diag.code === 2322),
        `Expected TS2322 diagnostic inside ${fnName}, got: ${JSON.stringify(matching)}`,
      ).toBe(true);
    }
  }, 30_000);
});
