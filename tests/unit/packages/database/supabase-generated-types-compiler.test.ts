import { describe, expect, it } from "vitest";

import {
  compileVirtualFixture,
  lineRangeForFunction,
} from "./generated-client-fixture";

describe("generated Supabase Database types under the compiler", () => {
  it("rejects wrong projections and wrong field types across generated database reads while accepting the clean control", () => {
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

type IsTyped<T> = 0 extends 1 & T ? false : true;
type Exact<A, B> =
  IsTyped<A> extends true
    ? (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2
      ? true
      : false
    : false;
type WrongFields<Row, Expected> =
  | Exclude<keyof Row, keyof Expected>
  | {
      [K in keyof Expected]: K extends keyof Row
        ? Exact<Row[K], Expected[K]> extends true
          ? never
          : K
        : K;
    }[keyof Expected];
type ExactRow<Row, Expected> =
  [WrongFields<Row, Expected>] extends [never] ? true : WrongFields<Row, Expected>;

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
  const serviceIds: { id: string }[] | null =
    (await service.from("donors").select("id")).data;
  const scopedIds: { id: string }[] | null =
    (await sweep.client.from("profiles").select("id")).data;
  const probe = await sweep.probeRelation("authz", "memberships").select("*");
  const campaignIds: { id: string }[] | null =
    (await script.from("campaigns").select("id")).data;
  const donorIds: { id: string }[] | null =
    (await script.from("donors").select("id")).data;
  const runtimeProfiles: { id: string }[] | null =
    (await runtime.from("profiles").select("id")).data;
  const runtimeFunds: { id: string }[] | null =
    (await runtime.from("funds").select("id")).data;
  const serverProfiles: { id: string }[] | null =
    (await ssr.from("profiles").select("id")).data;
  const tenantState: { status: string } | null =
    (await admin.from("tenants").select("status").maybeSingle()).data;
  const dispatchKey: { idempotency_key: string } | null =
    (await admin.from("workflow_dispatch_requests").select("idempotency_key").maybeSingle()).data;
  const messageLink: { initial_dispatch_request_id: string | null } | null =
    (await admin.from("email_inbound_messages").select("initial_dispatch_request_id").maybeSingle()).data;
  const avatar: { avatar_url: string | null } | null =
    (await admin.from("profiles").select("id, avatar_url").maybeSingle()).data;
  const careActivity: { description: string }[] | null =
    (await session.from("member_care_activities").select("id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at")).data;
  const careNote: { content: string }[] | null =
    (await session.from("member_care_private_notes").select("id, missionary_id, author_user_id, author_name_snapshot, content, created_at")).data;
  const careInterval: { interval_days: number }[] | null =
    (await session.from("member_care_requirements").select("id, missionary_id, activity_type, interval_days, notes")).data;

  const link = await ledger
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .maybeSingle();
  const linkRow: { initial_dispatch_request_id: string | null } | null =
    link.data;

  const history = await ledger
    .from("workflow_dispatch_requests")
    .select("id, idempotency_key, status, dispatch_attempts, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  const attempts: number | undefined = history.data?.[0]?.dispatch_attempts;

  const donation = await admin
    .from("donations")
    .select("id, amount, currency, donor_id")
    .maybeSingle();
  const donationRow: {
    id: string;
    amount: number;
    currency: string;
    donor_id: string | null;
  } | null = donation.data;

  const profile = await server
    .from("profiles")
    .select("email, first_name, last_name, avatar_url")
    .maybeSingle();
  const profileRow: {
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
  } | null = profile.data;

  const media = await client
    .from("media_assets")
    .select("id, tenant_id, status")
    .maybeSingle();
  const mediaRow: { id: string; tenant_id: string; status: string } | null =
    media.data;

  const missionary = await client.rpc("web_studio_missionary_subject", {
    p_tenant_id: "t",
    p_missionary_id: "m",
  });
  const missionaryRows:
    | {
        id: string;
        public_name: string;
        security_level: string;
        security_level_source: string;
      }[]
    | null = missionary.data;

  const fund = await client.rpc("web_studio_fund_subject", {
    p_tenant_id: "t",
    p_fund_id: "f",
  });
  const fundRows: { id: string; is_active: boolean }[] | null = fund.data;

  const hosts = await client.rpc("web_studio_publish_hosts", {
    p_tenant_id: "t",
  });
  const hostRows: { host: string }[] | null = hosts.data;

  const pages = await client.rpc("web_studio_live_site_pages", {
    p_tenant_id: "t",
    p_site_id: "s",
    p_locale: "en",
  });
  const pageRows: { doc_id: string; path: string }[] | null = pages.data;

  const orgs = await client.rpc("current_user_organizations");
  const orgRows: { tenant_id: string; name: string }[] | null = orgs.data;

  const assignments = await client.rpc("current_user_assignments");
  const assignmentRows: { id: string; is_tenant_admin: boolean }[] | null =
    assignments.data;

  const post = await server
    .from("posts")
    .select("id, content_version")
    .maybeSingle();
  const postRow: { id: string; content_version: number } | null = post.data;

  const interactions = await admin.rpc("get_user_post_interactions", {
    p_user_id: "u",
    p_post_ids: ["p"],
  });
  const interactionRows: { post_id: string; user_liked: boolean }[] | null =
    interactions.data;

  const policies = await admin
    .from("eve_model_policies")
    .select("id, eval_status, policy_hash");
  const policyRows:
    | { id: string; eval_status: string; policy_hash: string }[]
    | null = policies.data;

  const overrides = await admin
    .from("eve_model_budget_overrides")
    .select("id, additional_requests");
  const overrideRows: { id: string; additional_requests: number }[] | null =
    overrides.data;

  const tenant = await client
    .from("tenants")
    .select("id, name, slug")
    .maybeSingle();
  const tenantRow: { id: string; name: string; slug: string } | null =
    tenant.data;

  const donationFields = await admin
    .from("donations")
    .select("id, amount, currency, status, donor_id")
    .maybeSingle();
  const exactDonation: ExactRow<
    NonNullable<typeof donationFields.data>,
    {
      id: string;
      amount: number;
      currency: string;
      status: string | null;
      donor_id: string | null;
    }
  > = true;
  const exactProfile: ExactRow<
    NonNullable<typeof profile.data>,
    {
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      avatar_url: string | null;
    }
  > = true;
  const exactOrganization: ExactRow<
    NonNullable<typeof orgs.data>[number],
    { name: string; tenant_id: string }
  > = true;
  const exactAssignment: ExactRow<
    NonNullable<typeof assignments.data>[number],
    {
      id: string;
      is_tenant_admin: boolean;
      role: string;
      staff_role: string;
      tenant_id: string;
      updated_at: string;
      user_id: string;
    }
  > = true;
  const exactInteraction: ExactRow<
    NonNullable<typeof interactions.data>[number],
    {
      post_id: string;
      user_fired: boolean;
      user_liked: boolean;
      user_prayed: boolean;
    }
  > = true;
  const exactHost: ExactRow<
    NonNullable<typeof hosts.data>[number],
    { host: string }
  > = true;
  const exactPage: ExactRow<
    NonNullable<typeof pages.data>[number],
    { doc_id: string; path: string }
  > = true;
  const exactDonationAmount: Exact<Tables<"donations">["amount"], number> = true;
  const exactProfileEmail: Exact<Tables<"profiles">["email"], string | null> =
    true;
  const exactTenantSlug: Exact<Tables<"tenants">["slug"], string> = true;

  const sessionRequirement = await session
    .from("member_care_requirements")
    .select("interval_days, notes")
    .maybeSingle();
  const exactSessionRequirement: ExactRow<
    NonNullable<typeof sessionRequirement.data>,
    { interval_days: number; notes: string | null }
  > = true;
  const sweepProfile = await sweep.client
    .from("profiles")
    .select("id, email")
    .maybeSingle();
  const exactSweepProfile: ExactRow<
    NonNullable<typeof sweepProfile.data>,
    { id: string; email: string | null }
  > = true;
  const ssrProfile = await ssr
    .from("profiles")
    .select("id, user_id")
    .maybeSingle();
  const exactSsrProfile: ExactRow<
    NonNullable<typeof ssrProfile.data>,
    { id: string; user_id: string }
  > = true;

  const rowInputAllocations = await admin
    .from("staged_gift_allocations")
    .select(
      "id, staged_gift_id, amount, fund_id, missionary_id, memo, is_fee_cover",
    )
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("created_at", { ascending: true });
  const exactRowInputAllocation: ExactRow<
    NonNullable<typeof rowInputAllocations.data>[number],
    {
      id: string;
      staged_gift_id: string;
      amount: number;
      fund_id: string | null;
      missionary_id: string | null;
      memo: string | null;
      is_fee_cover: boolean | null;
    }
  > = true;
  const rowInputFunds = await admin
    .from("funds")
    .select(
      "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind",
    )
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const exactRowInputFund: ExactRow<
    NonNullable<typeof rowInputFunds.data>[number],
    {
      id: string;
      name: string;
      missionary_id: string | null;
      goal_amount: number;
      start_date: string | null;
      end_date: string | null;
      system_purpose: string | null;
      fund_kind: string;
    }
  > = true;
  const linkedLoginDonors = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .in("party_id", ["p"])
    .limit(1);
  const exactLinkedLoginDonor: ExactRow<
    NonNullable<typeof linkedLoginDonors.data>[number],
    { id: string }
  > = true;
  const searchDonors = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .or("name.ilike.x")
    .limit(200);
  const exactSearchDonor: ExactRow<
    NonNullable<typeof searchDonors.data>[number],
    { id: string }
  > = true;
  const contributionDonors = await session
    .from("donors")
    .select(
      "id, party_id, name, email, phone, type, location, organization, notes",
    )
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const exactContributionDonor: ExactRow<
    NonNullable<typeof contributionDonors.data>[number],
    {
      id: string;
      party_id: string;
      name: string | null;
      email: string | null;
      phone: string | null;
      type: string | null;
      location: string | null;
      organization: string | null;
      notes: string | null;
    }
  > = true;
  const contributionStagedGifts = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, status, review_reason, receipt_status, crm_post_status",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const exactContributionStagedGift: ExactRow<
    NonNullable<typeof contributionStagedGifts.data>[number],
    {
      id: string;
      donation_id: string;
      fund_id: string | null;
      missionary_id: string | null;
      status: string;
      review_reason: string | null;
      receipt_status: string;
      crm_post_status: string;
    }
  > = true;
  const crmDetailDonations = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, is_recurring, recurring_interval, pledge_id, donation_type, gift_date, refund_amount, refunded_at, stripe_payment_intent_id, stripe_charge_id, created_at, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("created_at", { ascending: false })
    .limit(101);
  const exactCrmDetailDonation: ExactRow<
    NonNullable<typeof crmDetailDonations.data>[number],
    {
      id: string;
      donor_id: string | null;
      missionary_id: string | null;
      fund_id: string | null;
      amount: number;
      currency: string;
      status: string | null;
      intake_format: string;
      is_recurring: boolean | null;
      recurring_interval: string | null;
      pledge_id: string | null;
      donation_type: string | null;
      gift_date: string;
      refund_amount: number;
      refunded_at: string | null;
      stripe_payment_intent_id: string | null;
      stripe_charge_id: string | null;
      created_at: string | null;
      updated_at: string | null;
    }
  > = true;
  const crmDetailStagedGifts = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, receipt_status, crm_post_status, status, twenty_record_id, posted_at, created_at",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const exactCrmDetailStagedGift: ExactRow<
    NonNullable<typeof crmDetailStagedGifts.data>[number],
    {
      id: string;
      donation_id: string;
      fund_id: string | null;
      missionary_id: string | null;
      receipt_status: string;
      crm_post_status: string;
      status: string;
      twenty_record_id: string | null;
      posted_at: string | null;
      created_at: string;
    }
  > = true;
  const crmDetailActivities = await session
    .from("donor_activities")
    .select("id, type, title, description, amount, date, created_at")
    .eq("donor_id", "d")
    .order("date", { ascending: false })
    .limit(50);
  const exactCrmDetailActivity: ExactRow<
    NonNullable<typeof crmDetailActivities.data>[number],
    {
      id: string;
      type: string;
      title: string;
      description: string | null;
      amount: number | null;
      date: string | null;
      created_at: string | null;
    }
  > = true;
  const crmDetailPledges = await session
    .from("donor_pledges")
    .select(
      "id, amount, frequency, status, missionary_id, fund_id, next_payment_date, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("updated_at", { ascending: false })
    .limit(50);
  const exactCrmDetailPledge: ExactRow<
    NonNullable<typeof crmDetailPledges.data>[number],
    {
      id: string;
      amount: number;
      frequency: string | null;
      status: string | null;
      missionary_id: string | null;
      fund_id: string | null;
      next_payment_date: string | null;
      updated_at: string | null;
    }
  > = true;
  const crmDetailLinks = await session
    .from("donation_crm_links")
    .select("id, donation_id, staged_gift_id, link_status, twenty_record_id")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("staged_gift_id", ["s"]);
  const exactCrmDetailLink: ExactRow<
    NonNullable<typeof crmDetailLinks.data>[number],
    {
      id: string;
      donation_id: string | null;
      staged_gift_id: string | null;
      link_status: string;
      twenty_record_id: string | null;
    }
  > = true;
  const crmReportDonations = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, refund_amount, status, currency, is_anonymous, gift_date, created_at",
    )
    .eq("tenant_id", "t")
    .neq("intake_format", "line_based")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(0, 0);
  const exactCrmReportDonation: ExactRow<
    NonNullable<typeof crmReportDonations.data>[number],
    {
      id: string;
      donor_id: string | null;
      missionary_id: string | null;
      fund_id: string | null;
      amount: number;
      refund_amount: number;
      status: string | null;
      currency: string;
      is_anonymous: boolean | null;
      gift_date: string;
      created_at: string | null;
    }
  > = true;
  const crmReportFunds = await session
    .from("funds")
    .select("id, name, fund_kind, restriction_class, system_purpose")
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const exactCrmReportFund: ExactRow<
    NonNullable<typeof crmReportFunds.data>[number],
    {
      id: string;
      name: string;
      fund_kind: string;
      restriction_class: string;
      system_purpose: string | null;
    }
  > = true;
  const crmReportDonors = await session
    .from("donors")
    .select("id, name, organization, status")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const exactCrmReportDonor: ExactRow<
    NonNullable<typeof crmReportDonors.data>[number],
    {
      id: string;
      name: string | null;
      organization: string | null;
      status: string | null;
    }
  > = true;
  const crmReportExportDonors = await session
    .from("donors")
    .select("id, name, organization, status, giving_preferences")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const exactCrmReportExportDonor: ExactRow<
    NonNullable<typeof crmReportExportDonors.data>[number],
    {
      id: string;
      name: string | null;
      organization: string | null;
      status: string | null;
      giving_preferences: Json | null;
    }
  > = true;
  const crmReportLinks = await session
    .from("donation_crm_links")
    .select("id, link_status, updated_at")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("link_status", ["queued", "failed"])
    .limit(250);
  const exactCrmReportLink: ExactRow<
    NonNullable<typeof crmReportLinks.data>[number],
    { id: string; link_status: string; updated_at: string }
  > = true;
  const fundGiftPosted = await session
    .from("posted_gifts")
    .select("id, donation_id")
    .eq("tenant_id", "t")
    .in("id", ["p"]);
  const exactFundGiftPosted: ExactRow<
    NonNullable<typeof fundGiftPosted.data>[number],
    { id: string; donation_id: string | null }
  > = true;
  const fundSummaryStagedGifts = await session
    .from("staged_gifts")
    .select("id, currency")
    .eq("tenant_id", "t")
    .eq("intake_format", "line_based")
    .in("status", ["received"])
    .order("id", { ascending: true })
    .range(0, 999);
  const exactFundSummaryStagedGift: ExactRow<
    NonNullable<typeof fundSummaryStagedGifts.data>[number],
    { id: string; currency: string }
  > = true;
  const fundSummaryAllocations = await session
    .from("staged_gift_allocations")
    .select("id, staged_gift_id, fund_id, amount")
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("id", { ascending: true })
    .range(0, 999);
  const exactFundSummaryAllocation: ExactRow<
    NonNullable<typeof fundSummaryAllocations.data>[number],
    {
      id: string;
      staged_gift_id: string;
      fund_id: string | null;
      amount: number;
    }
  > = true;
  const portalProfile = await session
    .from("profiles")
    .select("id, email, first_name, last_name, full_name, display_name, phone")
    .eq("id", "p")
    .single();
  const exactPortalProfile: ExactRow<
    NonNullable<typeof portalProfile.data>,
    {
      id: string;
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      full_name: string | null;
      display_name: string | null;
      phone: string | null;
    }
  > = true;
  const portalMissionary = await session
    .rpc("missionary_own_workspace_record")
    .select(\`
  id,
  tenant_id,
  worker_public_profile,
  mission_field,
  funding_goal,
  current_funding,
  location,
  phone,
  timezone,
  region,
  social_links
\`)
    .single();
  const exactPortalMissionary: ExactRow<
    NonNullable<typeof portalMissionary.data>,
    {
      id: string;
      tenant_id: string;
      worker_public_profile: Json;
      mission_field: string;
      funding_goal: number;
      current_funding: number;
      location: string;
      phone: string;
      timezone: string;
      region: string;
      social_links: Json;
    }
  > = true;

  const feedContext = await session.rpc("donor_own_feed_context");
  const exactFeedContext: ExactRow<
    NonNullable<typeof feedContext.data>[number],
    { donor_id: string }
  > = true;
  const metricsWorker = await session
    .rpc("staff_resolve_metrics_worker", { p_identifier: "w" })
    .maybeSingle();
  const exactMetricsWorker: ExactRow<
    NonNullable<typeof metricsWorker.data>,
    { id: string; tenant_id: string }
  > = true;
  const recipientAnonymity = await session.rpc(
    "staff_donor_recipient_anonymity",
    { p_donor_ids: ["d"] },
  );
  const exactRecipientAnonymity: ExactRow<
    NonNullable<typeof recipientAnonymity.data>[number],
    { id: string; is_anonymous_to_recipient: boolean }
  > = true;
  const mediaAccess = await client.rpc("resolve_staff_media_access", {
    p_asset_id: "a",
  });
  const exactMediaAccess: ExactRow<
    NonNullable<typeof mediaAccess.data>[number],
    { assignment_id: string; tenant_id: string }
  > = true;
  const contained = await session.rpc("contain_media_asset", {
    p_tenant_id: "t",
    p_asset_id: "a",
    p_reason: "r",
  });
  const exactContainReply: Exact<typeof contained.data, Json> = true;
  const fulfilled = await admin.rpc("fulfil_site_publish", fulfilArgs);
  const exactFulfilReply: Exact<typeof fulfilled.data, Json> = true;
  const firstChallenge = await session.rpc(
    "start_first_domain_verification",
    firstChallengeArgs,
  );
  const exactFirstChallengeReply: Exact<typeof firstChallenge.data, Json> =
    true;
  const attachment = await session.rpc("record_domain_attachment", {
    p_tenant_id: "t",
    p_host: "h",
    p_reason: "r",
  });
  const exactAttachmentReply: Exact<typeof attachment.data, Json> = true;

  const routerTenantStatus = await worker
    .from("tenants")
    .select("status")
    .eq("id", "t")
    .maybeSingle();
  const exactRouterTenantStatus: ExactRow<
    NonNullable<typeof routerTenantStatus.data>,
    { status: string }
  > = true;
  const careActivities = await session
    .from("member_care_activities")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at",
    )
    .eq("tenant_id", "t")
    .order("occurred_at", { ascending: false })
    .limit(500);
  const exactCareActivity: ExactRow<
    NonNullable<typeof careActivities.data>[number],
    {
      id: string;
      missionary_id: string;
      author_user_id: string;
      author_name_snapshot: string | null;
      type: string;
      title: string | null;
      description: string;
      occurred_at: string;
    }
  > = true;
  const careRequirements = await session
    .from("member_care_requirements")
    .select("id, missionary_id, activity_type, interval_days, notes")
    .eq("tenant_id", "t")
    .order("updated_at", { ascending: false })
    .limit(1000);
  const exactCareRequirement: ExactRow<
    NonNullable<typeof careRequirements.data>[number],
    {
      id: string;
      missionary_id: string;
      activity_type: string;
      interval_days: number;
      notes: string | null;
    }
  > = true;
  const careNotes = await session
    .from("member_care_private_notes")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, content, created_at",
    )
    .eq("tenant_id", "t")
    .eq("author_user_id", "a")
    .order("created_at", { ascending: false })
    .limit(500);
  const exactCareNote: ExactRow<
    NonNullable<typeof careNotes.data>[number],
    {
      id: string;
      missionary_id: string;
      author_user_id: string;
      author_name_snapshot: string | null;
      content: string;
      created_at: string;
    }
  > = true;
  const backfillProfile = await admin
    .from("profiles")
    .select("id, avatar_url")
    .eq("user_id", "u")
    .maybeSingle();
  const exactBackfillProfile: ExactRow<
    NonNullable<typeof backfillProfile.data>,
    { id: string; avatar_url: string | null }
  > = true;
  const adapterDispatchKey = await workflow
    .from("workflow_dispatch_requests")
    .select("idempotency_key")
    .eq("tenant_id", "t")
    .eq("id", "d")
    .maybeSingle();
  const exactAdapterDispatchKey: ExactRow<
    NonNullable<typeof adapterDispatchKey.data>,
    { idempotency_key: string }
  > = true;
  const adapterMessageLink = await workflow
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", "r")
    .eq("tenant_id", "t")
    .maybeSingle();
  const exactAdapterMessageLink: ExactRow<
    NonNullable<typeof adapterMessageLink.data>,
    { initial_dispatch_request_id: string | null }
  > = true;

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

export async function negServiceDonorId(service: Service) {
  const result = await service.from("donors").select("id");
  const bad: { id: number }[] | null = result.data;
  return bad;
}

export async function negSweepProfileProjection(sweep: Sweep) {
  const result = await sweep.client.from("profiles").select("id");
  const bad: { email: string | null }[] | null = result.data;
  return bad;
}

export async function negCatalogRow(sweep: Sweep) {
  const result = await sweep.probeRelation("authz", "memberships").select("*");
  const bad: { id: string }[] | null = result.data;
  return bad;
}

export function negCatalogWrite(sweep: Sweep) {
  return sweep.probeRelation("authz", "memberships").insert({});
}

export async function negSmokeCampaignId(script: ScriptClient) {
  const result = await script.from("campaigns").select("id");
  const bad: { id: number }[] | null = result.data;
  return bad;
}

export async function negAvatarDonorProjection(script: ScriptClient) {
  const result = await script.from("donors").select("id");
  const bad: { tenant_id: string }[] | null = result.data;
  return bad;
}

export async function negVerificationProfile(runtime: QualificationClient) {
  const result = await runtime.from("profiles").select("id");
  const bad: { id: number }[] | null = result.data;
  return bad;
}

export async function negVerificationFund(runtime: QualificationClient) {
  const result = await runtime.from("funds").select("id:absent_column");
  const bad: { id: string }[] | null = result.data;
  return bad;
}

export async function negVerificationSession(ssr: QualificationServer) {
  const result = await ssr.from("profiles").select("id");
  const bad: { user_id: string }[] | null = result.data;
  return bad;
}

export async function negTenantStateProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("tenants").select("status").maybeSingle();
  const wrong: { id: string } | null = data;
  return wrong;
}

export async function negDispatchKeyProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("workflow_dispatch_requests").select("idempotency_key").maybeSingle();
  const wrong: { id: string } | null = data;
  return wrong;
}

export async function negMessageLinkProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("email_inbound_messages").select("initial_dispatch_request_id").maybeSingle();
  const wrong: { id: string } | null = data;
  return wrong;
}

export async function negAvatarProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("profiles").select("id, avatar_url").maybeSingle();
  const wrong: { user_id: string } | null = data;
  return wrong;
}

export async function negCareActivityProjection(session: RequestSessionClient) {
  const { data } = await session.from("member_care_activities").select("id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at");
  const wrong: { tenant_id: string }[] | null = data;
  return wrong;
}

export async function negCareNoteProjection(session: RequestSessionClient) {
  const { data } = await session.from("member_care_private_notes").select("id, missionary_id, author_user_id, author_name_snapshot, content, created_at");
  const wrong: { tenant_id: string }[] | null = data;
  return wrong;
}

export async function negCareIntervalProjection(session: RequestSessionClient) {
  const { data } = await session.from("member_care_requirements").select("id, missionary_id, activity_type, interval_days, notes");
  const wrong: { tenant_id: string }[] | null = data;
  return wrong;
}

export async function negInboundLinkWrongProjection(ledger: WorkflowLedgerClient) {
  const { data } = await ledger
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .maybeSingle();
  const badRow: { id: string } | null = data;
  return badRow;
}

export async function negDispatchHistoryWrongField(ledger: WorkflowLedgerClient) {
  const { data } = await ledger
    .from("workflow_dispatch_requests")
    .select("id, idempotency_key, status, dispatch_attempts, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  const badRows: { dispatch_attempts: string }[] | null = data;
  return badRows;
}

export async function negAdminDonationsWrongFieldType(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("donations")
    .select("id, amount, currency")
    .maybeSingle();
  const badRow: { id: string; amount: string; currency: number } | null = data;
  return badRow;
}

export async function negAdminDonationsMisspelledProjection(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("donations")
    .select("id, nonexistent_col")
    .maybeSingle();
  const badRow: { id: string; nonexistent_col: string } | null = data;
  return badRow;
}

export async function negAdminAccessProfileWrongProjection(
  server: ServerSupabaseClient,
) {
  const { data } = await server
    .from("profiles")
    .select("email, first_name")
    .maybeSingle();
  const badRow: {
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
  } | null = data;
  return badRow;
}

export async function negCoreSessionMediaCustodyWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client
    .from("media_assets")
    .select("id, status")
    .maybeSingle();
  const badRow: { id: string; tenant_id: string; status: string } | null = data;
  return badRow;
}

export async function negCoreSessionMissionaryRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_missionary_subject", {
    p_tenant_id: "t",
    p_missionary_id: "m",
  });
  const badRows: { id: number; public_name: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionFundRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_fund_subject", {
    p_tenant_id: "t",
    p_fund_id: "f",
  });
  const badRows: { id: string; is_active: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionPublishHostsRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_publish_hosts", {
    p_tenant_id: "t",
  });
  const badRows: { domain: string }[] | null = data;
  return badRows;
}

export async function negCoreSessionLiveSitePagesRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("web_studio_live_site_pages", {
    p_tenant_id: "t",
    p_site_id: "s",
    p_locale: "en",
  });
  const badRows: { doc_id: string; slug: string }[] | null = data;
  return badRows;
}

export async function negAuthOrgNamesRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("current_user_organizations");
  const badRows: { organization_id: string; name: string }[] | null = data;
  return badRows;
}

export async function negAuthAssignmentsRpcWrongField(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.rpc("current_user_assignments");
  const badRows: { id: string; is_tenant_admin: string }[] | null = data;
  return badRows;
}

export async function negDatabaseQueryOncePostsWrongProjection(
  server: ServerSupabaseClient,
) {
  const { data } = await server.from("posts").select("id, content").maybeSingle();
  const badRow: { id: string; content_version: number } | null = data;
  return badRow;
}

export async function negDatabasePostInteractionsRpcWrongField(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin.rpc("get_user_post_interactions", {
    p_user_id: "u",
    p_post_ids: ["p"],
  });
  const badRows: { post_id: string; user_liked: number }[] | null = data;
  return badRows;
}

export async function negEveRuntimeModelPoliciesWrongProjection(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("eve_model_policies")
    .select("id, eval_status");
  const badRows: { id: string; policy_hash: string }[] | null = data;
  return badRows;
}

export async function negEveRuntimeBudgetOverridesWrongField(
  admin: AdminSupabaseClient,
) {
  const { data } = await admin
    .from("eve_model_budget_overrides")
    .select("id, additional_requests");
  const badRows: { id: string; additional_requests: string }[] | null = data;
  return badRows;
}

export async function negSeedDemoUsersTenantsWrongProjection(
  client: SupabaseClient<Database>,
) {
  const { data } = await client.from("tenants").select("id, slug").maybeSingle();
  const badRow: { id: string; name: string; slug: string } | null = data;
  return badRow;
}

export function negExactRowAnyField() {
  const bad: ExactRow<
    { amount: ReturnType<typeof JSON.parse> },
    { amount: number }
  > = true;
  return bad;
}

export function negExactRowAnyRow() {
  const bad: ExactRow<ReturnType<typeof JSON.parse>, { amount: number }> =
    true;
  return bad;
}

export function negExactRowWiderField() {
  const bad: ExactRow<{ status: string | null }, { status: string }> = true;
  return bad;
}

export async function negRowInputsAllocationAmount(admin: AdminSupabaseClient) {
  const { data } = await admin
    .from("staged_gift_allocations")
    .select(
      "id, staged_gift_id, amount, fund_id, missionary_id, memo, is_fee_cover",
    )
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("created_at", { ascending: true });
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negRowInputsFundGoalAmount(admin: AdminSupabaseClient) {
  const { data } = await admin
    .from("funds")
    .select(
      "id, name, missionary_id, goal_amount, start_date, end_date, system_purpose, fund_kind",
    )
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const bad: { goal_amount: string }[] | null = data;
  return bad;
}

export async function negLinkedLoginDonorId(session: RequestSessionClient) {
  const { data } = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .in("party_id", ["p"])
    .limit(1);
  const bad: { id: number }[] | null = data;
  return bad;
}

export async function negSearchDonorId(session: RequestSessionClient) {
  const { data } = await session
    .from("donors")
    .select("id")
    .eq("tenant_id", "t")
    .or("name.ilike.x")
    .limit(200);
  const bad: { id: number }[] | null = data;
  return bad;
}

export async function negContributionDonorPartyId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("donors")
    .select(
      "id, party_id, name, email, phone, type, location, organization, notes",
    )
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const bad: { party_id: number }[] | null = data;
  return bad;
}

export async function negContributionStagedGiftDonationId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, status, review_reason, receipt_status, crm_post_status",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const bad: { donation_id: number }[] | null = data;
  return bad;
}

export async function negCrmDetailDonationAmount(session: RequestSessionClient) {
  const { data } = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, is_recurring, recurring_interval, pledge_id, donation_type, gift_date, refund_amount, refunded_at, stripe_payment_intent_id, stripe_charge_id, created_at, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("created_at", { ascending: false })
    .limit(101);
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negCrmDetailStagedGiftRecordId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gifts")
    .select(
      "id, donation_id, fund_id, missionary_id, receipt_status, crm_post_status, status, twenty_record_id, posted_at, created_at",
    )
    .eq("tenant_id", "t")
    .in("donation_id", ["d"]);
  const bad: { twenty_record_id: number }[] | null = data;
  return bad;
}

export async function negCrmDetailActivityAmount(session: RequestSessionClient) {
  const { data } = await session
    .from("donor_activities")
    .select("id, type, title, description, amount, date, created_at")
    .eq("donor_id", "d")
    .order("date", { ascending: false })
    .limit(50);
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negCrmDetailPledgeFundId(session: RequestSessionClient) {
  const { data } = await session
    .from("donor_pledges")
    .select(
      "id, amount, frequency, status, missionary_id, fund_id, next_payment_date, updated_at",
    )
    .eq("tenant_id", "t")
    .eq("donor_id", "d")
    .order("updated_at", { ascending: false })
    .limit(50);
  const bad: { fund_id: number }[] | null = data;
  return bad;
}

export async function negCrmDetailLinkStagedGiftId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("donation_crm_links")
    .select("id, donation_id, staged_gift_id, link_status, twenty_record_id")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("staged_gift_id", ["s"]);
  const bad: { staged_gift_id: number }[] | null = data;
  return bad;
}

export async function negCrmReportDonationRefund(session: RequestSessionClient) {
  const { data } = await session
    .from("donations")
    .select(
      "id, donor_id, missionary_id, fund_id, amount, refund_amount, status, currency, is_anonymous, gift_date, created_at",
    )
    .eq("tenant_id", "t")
    .neq("intake_format", "line_based")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(0, 0);
  const bad: { refund_amount: string }[] | null = data;
  return bad;
}

export async function negCrmReportFundKind(session: RequestSessionClient) {
  const { data } = await session
    .from("funds")
    .select("id, name, fund_kind, restriction_class, system_purpose")
    .eq("tenant_id", "t")
    .in("id", ["f"]);
  const bad: { fund_kind: number }[] | null = data;
  return bad;
}

export async function negCrmReportDonorStatus(session: RequestSessionClient) {
  const { data } = await session
    .from("donors")
    .select("id, name, organization, status")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const bad: { status: number }[] | null = data;
  return bad;
}

export async function negCrmReportExportDonorPreferences(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("donors")
    .select("id, name, organization, status, giving_preferences")
    .eq("tenant_id", "t")
    .in("id", ["d"]);
  const bad: { giving_preferences: string }[] | null = data;
  return bad;
}

export async function negCrmReportLinkStatus(session: RequestSessionClient) {
  const { data } = await session
    .from("donation_crm_links")
    .select("id, link_status, updated_at")
    .eq("tenant_id", "t")
    .eq("scope", "parent")
    .in("link_status", ["queued", "failed"])
    .limit(250);
  const bad: { link_status: number }[] | null = data;
  return bad;
}

export async function negFundGiftPostedDonationId(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("posted_gifts")
    .select("id, donation_id")
    .eq("tenant_id", "t")
    .in("id", ["p"]);
  const bad: { donation_id: number }[] | null = data;
  return bad;
}

export async function negFundSummaryStagedGiftCurrency(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gifts")
    .select("id, currency")
    .eq("tenant_id", "t")
    .eq("intake_format", "line_based")
    .in("status", ["received"])
    .order("id", { ascending: true })
    .range(0, 999);
  const bad: { currency: number }[] | null = data;
  return bad;
}

export async function negFundSummaryAllocationAmount(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("staged_gift_allocations")
    .select("id, staged_gift_id, fund_id, amount")
    .eq("tenant_id", "t")
    .in("staged_gift_id", ["s"])
    .order("id", { ascending: true })
    .range(0, 999);
  const bad: { amount: string }[] | null = data;
  return bad;
}

export async function negPortalProfileEmail(session: RequestSessionClient) {
  const { data } = await session
    .from("profiles")
    .select("id, email, first_name, last_name, full_name, display_name, phone")
    .eq("id", "p")
    .single();
  const bad: { email: number } | null = data;
  return bad;
}

export async function negPortalMissionaryFundingGoal(
  session: RequestSessionClient,
) {
  const { data } = await session
    .rpc("missionary_own_workspace_record")
    .select(\`
  id,
  tenant_id,
  worker_public_profile,
  mission_field,
  funding_goal,
  current_funding,
  location,
  phone,
  timezone,
  region,
  social_links
\`)
    .single();
  const bad: { funding_goal: string } | null = data;
  return bad;
}

export async function negFeedContextDonorId(session: RequestSessionClient) {
  const { data } = await session.rpc("donor_own_feed_context");
  const bad: { donor_id: number }[] | null = data;
  return bad;
}

export async function negMetricsWorkerId(session: RequestSessionClient) {
  const { data } = await session
    .rpc("staff_resolve_metrics_worker", { p_identifier: "w" })
    .maybeSingle();
  const bad: { id: number } | null = data;
  return bad;
}

export async function negRecipientAnonymityFlag(session: RequestSessionClient) {
  const { data } = await session.rpc("staff_donor_recipient_anonymity", {
    p_donor_ids: ["d"],
  });
  const bad: { is_anonymous_to_recipient: string }[] | null = data;
  return bad;
}

export async function negMediaAccessTenantId(client: SupabaseClient<Database>) {
  const { data } = await client.rpc("resolve_staff_media_access", {
    p_asset_id: "a",
  });
  const bad: { tenant_id: number }[] | null = data;
  return bad;
}

export async function negContainReplyUnparsed(session: RequestSessionClient) {
  const { data } = await session.rpc("contain_media_asset", {
    p_tenant_id: "t",
    p_asset_id: "a",
    p_reason: "r",
  });
  const bad: { asset_id: string; contained_at: string } | null = data;
  return bad;
}

export async function negFulfilReplyUnparsed(
  admin: AdminSupabaseClient,
  args: Database["public"]["Functions"]["fulfil_site_publish"]["Args"],
) {
  const { data } = await admin.rpc("fulfil_site_publish", args);
  const bad: { tenant_id: string; intent_id: string; site_id: string } | null =
    data;
  return bad;
}

export async function negFirstChallengeReplyUnparsed(
  session: RequestSessionClient,
  args: Database["public"]["Functions"]["start_first_domain_verification"]["Args"],
) {
  const { data } = await session.rpc("start_first_domain_verification", args);
  const bad: { resumed: boolean } | null = data;
  return bad;
}

export async function negAttachmentReplyUnparsed(
  session: RequestSessionClient,
) {
  const { data } = await session.rpc("record_domain_attachment", {
    p_tenant_id: "t",
    p_host: "h",
    p_reason: "r",
  });
  const bad: { attached_at: string } | null = data;
  return bad;
}

export async function negRouterTenantStatus(worker: InboundWorkerClient) {
  const { data } = await worker
    .from("tenants")
    .select("status")
    .eq("id", "t")
    .maybeSingle();
  const bad: { status: number } | null = data;
  return bad;
}

export async function negCareActivityDescription(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("member_care_activities")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at",
    )
    .eq("tenant_id", "t")
    .order("occurred_at", { ascending: false })
    .limit(500);
  const bad: { description: number }[] | null = data;
  return bad;
}

export async function negCareRequirementIntervalDays(
  session: RequestSessionClient,
) {
  const { data } = await session
    .from("member_care_requirements")
    .select("id, missionary_id, activity_type, interval_days, notes")
    .eq("tenant_id", "t")
    .order("updated_at", { ascending: false })
    .limit(1000);
  const bad: { interval_days: string }[] | null = data;
  return bad;
}

export async function negCareNoteContent(session: RequestSessionClient) {
  const { data } = await session
    .from("member_care_private_notes")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, content, created_at",
    )
    .eq("tenant_id", "t")
    .eq("author_user_id", "a")
    .order("created_at", { ascending: false })
    .limit(500);
  const bad: { content: number }[] | null = data;
  return bad;
}

export async function negBackfillProfileAvatarUrl(admin: AdminSupabaseClient) {
  const { data } = await admin
    .from("profiles")
    .select("id, avatar_url")
    .eq("user_id", "u")
    .maybeSingle();
  const bad: { avatar_url: number } | null = data;
  return bad;
}

export async function negAdapterDispatchKey(workflow: InboundWorkflowClient) {
  const { data } = await workflow
    .from("workflow_dispatch_requests")
    .select("idempotency_key")
    .eq("tenant_id", "t")
    .eq("id", "d")
    .maybeSingle();
  const bad: { idempotency_key: number } | null = data;
  return bad;
}

export async function negAdapterMessageLink(workflow: InboundWorkflowClient) {
  const { data } = await workflow
    .from("email_inbound_messages")
    .select("initial_dispatch_request_id")
    .eq("id", "r")
    .eq("tenant_id", "t")
    .maybeSingle();
  const bad: { initial_dispatch_request_id: number } | null = data;
  return bad;
}
`;

    const { diagnostics, sourceFile } = compileVirtualFixture(
      fixture,
      "tests/unit/packages/database/__supabase_generated_types_fixture__.ts",
    );

    const positiveRange = lineRangeForFunction(sourceFile, "positiveControl");

    const positiveDiagnostics = diagnostics.filter(
      (diag) =>
        diag.line >= positiveRange.startLine &&
        diag.line <= positiveRange.endLine,
    );

    expect(positiveDiagnostics).toEqual([]);

    const write = lineRangeForFunction(sourceFile, "negCatalogWrite");
    expect(
      diagnostics.filter(
        (diag) => diag.line >= write.startLine && diag.line <= write.endLine,
      ),
    ).toContainEqual(expect.objectContaining({ code: 2339 }));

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
