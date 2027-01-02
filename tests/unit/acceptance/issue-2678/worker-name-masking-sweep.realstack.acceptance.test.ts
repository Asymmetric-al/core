import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, asRole } from "../issue-2674/harness";
import {
  readColumn,
  readStrings,
  readText,
} from "../../../fixtures/pg-results";
import { isObject } from "../../helpers/workflow-values";
import { fixtureSessionId } from "../shared/provider-session";
import {
  CORRECTIONS,
  LEVELS,
  ORGS,
  STAFF_ROLES,
  SWEEP_YEAR,
  booksSql,
  commentSql,
  correctionSql,
  everyWord,
  intakeSql,
  loginWords,
  maskedWords,
  organizationFundName,
  recurringSql,
  supportAgentSql,
  supportSql,
  sweepFixtureSql,
  sweepIds,
  workerNames,
  words,
} from "./worker-name-sweep.fixture";
import type {
  CorrectionAction,
  Level,
  Org,
  StaffRole,
} from "./worker-name-sweep.fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Audience = "public" | "staff" | "staff_directory";

type Who =
  | { kind: "donor" }
  | { kind: "worker"; level: Level }
  | { kind: "staff"; role: StaffRole }
  | { kind: "service_role" }
  | { kind: "tenant_guard" }
  | { kind: "owner" };

type Call = { who: Who; sql: string; shows: string[] };

type Reader = {
  audience: Audience;
  showsStoredFundNames?: true;
  calls: (org: Org) => Call[];
  cross?: (org: Org, other: Org) => Call[];
};

type Gate = { capability: string } | "any staff";

const ids = sweepIds();
const capabilities: Record<string, string[]> = {};
const stagedGift: Partial<Record<Org, string>> = {};
const other = (org: Org): Org => (org === "A" ? "B" : "A");
const names = (org: Org, level: Level) => workerNames(org, level);
const w = (org: Org, level: Level) => ids[org].workers[level];
const t = (org: Org) => `'${ids[org].tenant}'::uuid`;

const list = (values: string[]) =>
  `array[${values.map((v) => `'${v}'`).join(",")}]::uuid[]`;

const postsOf = (org: Org) => LEVELS.map((l) => w(org, l).post);
const loginsOf = (org: Org) => LEVELS.map((l) => w(org, l).user);
const publicNames = (org: Org) => LEVELS.map((l) => names(org, l).publicName);

const maskedPublic = (org: Org) =>
  LEVELS.filter((l) => names(org, l).masked).map(
    (l) => names(org, l).publicName,
  );

const labelOf = (org: Org, level: Level) =>
  names(org, level).masked
    ? names(org, level).publicName
    : names(org, level).designation;

const designated = (org: Org) => LEVELS.map((l) => labelOf(org, l));

const unmasked = (
  org: Org,
  pick: (n: ReturnType<typeof workerNames>) => string[],
) =>
  LEVELS.filter((l) => !names(org, l).masked).flatMap((l) =>
    pick(names(org, l)),
  );

const unmaskedPublic = (org: Org) => unmasked(org, (n) => [n.publicName]);

const unmaskedLoginDisplay = (org: Org) =>
  unmasked(org, (n) => [n.loginDisplay]);

const staffWorkerNames = (org: Org) => [
  ...unmasked(org, (n) => [n.staff]),
  ...maskedPublic(org),
];

const unmaskedLoginNames = (org: Org) =>
  unmasked(org, (n) => [n.loginFirst, n.loginLast]);

const noteAuthorNames = (org: Org) => [
  ...unmaskedLoginDisplay(org),
  ...maskedPublic(org),
];

const notesOnRecord = (donor: string) =>
  `with asked as materialized (
     select set_config('request.headers', (current_setting('request.headers')::jsonb || '{"x-asym-crm-notes":"1"}')::text, true) as headers
   )
   select r.* from asked, lateral public.staff_donor_activities(case when asked.headers is not null then '${donor}'::uuid end, 50) as r`;

const own = (org: Org, level: Level) => [names(org, level).publicName];
const ownLabel = (org: Org, level: Level) => [labelOf(org, level)];

const monthlyNames = (org: Org) => [
  ...publicNames(org),
  organizationFundName(org),
];

const careLookupNames = (org: Org, level: Level) =>
  names(org, level).masked ? own(org, level) : [names(org, level).staff];

const replyAuthorName = (org: Org, level: Level) =>
  names(org, level).alias ? own(org, level) : [names(org, level).loginDisplay];

const giftNames = (org: Org) => [...publicNames(org), ...designated(org)];

const admits = (org: Org, role: StaffRole, gate: Gate) =>
  gate === "any staff" ||
  (capabilities[ids[org].staff[role].membership]?.includes(gate.capability) ??
    false);

const asStaff =
  (sql: (org: Org) => string, gate: Gate, shows: (org: Org) => string[]) =>
  (org: Org): Call[] =>
    STAFF_ROLES.map((role) => ({
      who: { kind: "staff", role },
      sql: sql(org),
      shows: admits(org, role, gate) ? shows(org) : [],
    }));

const asWorkers =
  (sql: string, shows: (org: Org, level: Level) => string[]) =>
  (org: Org): Call[] =>
    LEVELS.map((level) => ({
      who: { kind: "worker", level },
      sql,
      shows: shows(org, level),
    }));

const asDonor =
  (sql: (org: Org) => string, shows: (org: Org) => string[]) =>
  (org: Org): Call[] => [
    { who: { kind: "donor" }, sql: sql(org), shows: shows(org) },
  ];

const perWorker =
  (
    who: Who,
    sql: (org: Org, level: Level) => string,
    shows: (org: Org, level: Level) => string[],
  ) =>
  (org: Org): Call[] =>
    LEVELS.map((level) => ({
      who,
      sql: sql(org, level),
      shows: shows(org, level),
    }));

const once =
  (who: Who, sql: (org: Org) => string, shows: (org: Org) => string[]) =>
  (org: Org): Call[] => [{ who, sql: sql(org), shows: shows(org) }];

const crossAs =
  (who: Who, sql: (org: Org, theirs: Org) => string) =>
  (org: Org, theirs: Org): Call[] => [
    { who, sql: sql(org, theirs), shows: [] },
  ];

const ADMIN: Who = { kind: "staff", role: "admin" };
const DONOR: Who = { kind: "donor" };
const SERVICE: Who = { kind: "service_role" };
const GUARD: Who = { kind: "tenant_guard" };
const OWNER: Who = { kind: "owner" };

const READERS = {
  "public.donor_own_pledges(integer)": {
    audience: "public",
    calls: asDonor(
      () => "select public.donor_own_pledges(200) as r",
      publicNames,
    ),
  },
  "public.donor_own_donations(integer,integer)": {
    audience: "public",
    calls: asDonor(
      () => "select public.donor_own_donations(200, 0) as r",
      publicNames,
    ),
  },
  "public.donor_annual_activity(integer)": {
    audience: "public",
    calls: asDonor(
      () => `select * from public.donor_annual_activity(${SWEEP_YEAR})`,
      giftNames,
    ),
  },
  "public.donor_own_gift_page(text,integer)": {
    audience: "public",
    calls: asDonor(
      () => "select * from public.donor_own_gift_page('', 100)",
      giftNames,
    ),
  },
  "public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)": {
    audience: "public",
    calls: once(
      SERVICE,
      (o) =>
        `select * from public.donor_portal_gift_page(${t(o)}, '${ids[o].donor}', '${ids[o].donorUser}', '', 100)`,
      giftNames,
    ),
    cross: crossAs(
      SERVICE,
      (o, x) =>
        `select * from public.donor_portal_gift_page(${t(x)}, '${ids[o].donor}', '${ids[o].donorUser}', '', 100)`,
    ),
  },
  "public.donor_recurring_commitments(uuid,integer)": {
    audience: "public",
    calls: asDonor(
      (o) => `select public.donor_recurring_commitments(${t(o)}, 50) as r`,
      monthlyNames,
    ),
  },
  "public.donor_live_recurring_commitments(uuid,integer)": {
    audience: "public",
    calls: asDonor(
      (o) => `select public.donor_live_recurring_commitments(${t(o)}, 50) as r`,
      monthlyNames,
    ),
    cross: crossAs(
      DONOR,
      (_o, x) =>
        `select public.donor_live_recurring_commitments(${t(x)}, 50) as r`,
    ),
  },
  "public.list_recurring_destinations(uuid,uuid,text)": {
    audience: "public",
    calls: asDonor(
      (o) =>
        `select public.list_recurring_destinations(${t(o)}, '${ids[o].group}', '') as r`,
      monthlyNames,
    ),
    cross: crossAs(
      DONOR,
      (o, x) =>
        `select public.list_recurring_destinations(${t(x)}, '${ids[o].group}', '') as r`,
    ),
  },
  "public.feed_post_authors(uuid[])": {
    audience: "public",
    calls: (org) => [
      ...asDonor(
        (o) => `select * from public.feed_post_authors(${list(postsOf(o))})`,
        unmaskedPublic,
      )(org),
      ...asWorkers(
        `select * from public.feed_post_authors(${list(postsOf(org))})`,
        (o) => unmaskedPublic(o),
      )(org),
    ],
    cross: crossAs(
      DONOR,
      (_o, x) => `select * from public.feed_post_authors(${list(postsOf(x))})`,
    ),
  },
  "public.post_comments_for_reader(uuid)": {
    audience: "public",
    calls: (org) => [
      ...asDonor(
        (o) =>
          `select * from public.post_comments_for_reader('${w(o, "standard").post}')`,
        publicNames,
      )(org),
      ...asWorkers(
        `select * from public.post_comments_for_reader('${w(org, "standard").post}')`,
        (o) => publicNames(o),
      )(org),
    ],
    cross: crossAs(
      DONOR,
      (_o, x) =>
        `select * from public.post_comments_for_reader('${w(x, "standard").post}')`,
    ),
  },
  "public.missionary_tenant_directory(integer,integer)": {
    audience: "public",
    calls: asWorkers(
      "select * from public.missionary_tenant_directory(200, 0)",
      (o) => publicNames(o),
    ),
  },
  "public.missionary_own_workspace_record()": {
    audience: "public",
    calls: asWorkers(
      "select * from public.missionary_own_workspace_record()",
      own,
    ),
  },
  "public.missionary_posted_lines_page(date,date,uuid,integer,integer)": {
    audience: "public",
    calls: asWorkers(
      "select * from public.missionary_posted_lines_page(null, null, null, null, 100)",
      ownLabel,
    ),
  },
  "public.web_studio_missionary_subject(uuid,uuid)": {
    audience: "public",
    calls: (org) =>
      LEVELS.flatMap((level) =>
        asStaff(
          (o) =>
            `select * from public.web_studio_missionary_subject(${t(o)}, '${w(o, level).worker}')`,
          { capability: "web_studio.edit" },
          (o) => own(o, level),
        )(org),
      ),
    cross: (org, x) =>
      LEVELS.flatMap((level) =>
        crossAs(
          ADMIN,
          () =>
            `select * from public.web_studio_missionary_subject(${t(x)}, '${w(x, level).worker}')`,
        )(org, x),
      ),
  },
  "public.web_studio_fund_subject(uuid,uuid)": {
    audience: "public",
    calls: (org) =>
      LEVELS.flatMap((level) =>
        asStaff(
          (o) =>
            `select * from public.web_studio_fund_subject(${t(o)}, '${w(o, level).fund}')`,
          { capability: "web_studio.edit" },
          (o) => (names(o, level).masked ? own(o, level) : []),
        )(org),
      ),
    cross: (org, x) =>
      LEVELS.flatMap((level) =>
        crossAs(
          ADMIN,
          () =>
            `select * from public.web_studio_fund_subject(${t(x)}, '${w(x, level).fund}')`,
        )(org, x),
      ),
  },
  "public.worker_public_name(public.missionaries)": {
    audience: "public",
    calls: once(
      SERVICE,
      (o) =>
        `select public.worker_public_name(m) from public.missionaries m where m.tenant_id = ${t(o)}`,
      publicNames,
    ),
  },
  "public.donor_worker_label(public.missionaries)": {
    audience: "public",
    calls: once(
      SERVICE,
      (o) =>
        `select public.donor_worker_label(m) from public.missionaries m where m.tenant_id = ${t(o)}`,
      publicNames,
    ),
  },
  "public.post_author_public_name(public.posts)": {
    audience: "public",
    calls: once(
      SERVICE,
      (o) =>
        `select public.post_author_public_name(p) from public.posts p where p.tenant_id = ${t(o)}`,
      publicNames,
    ),
  },
  "public.donor_fund_label(public.funds)": {
    audience: "public",
    calls: once(
      SERVICE,
      (o) =>
        `select public.donor_fund_label(f) from public.funds f where f.tenant_id = ${t(o)}`,
      publicNames,
    ),
  },
  "private.worker_public_name_for(uuid,uuid)": {
    audience: "public",
    calls: perWorker(
      OWNER,
      (o, l) =>
        `select private.worker_public_name_for(${t(o)}, '${w(o, l).worker}') as r`,
      own,
    ),
  },
  "private.worker_published_name(uuid,uuid)": {
    audience: "public",
    calls: perWorker(
      OWNER,
      (o, l) =>
        `select private.worker_published_name(${t(o)}, '${w(o, l).worker}') as r`,
      own,
    ),
  },
  "private.worker_public_name_in_tenant(uuid,uuid)": {
    audience: "public",
    calls: perWorker(
      GUARD,
      (o, l) =>
        `select private.worker_public_name_in_tenant(${t(o)}, '${w(o, l).worker}') as r`,
      own,
    ),
    cross: (org, x) =>
      LEVELS.flatMap((level) =>
        crossAs(
          GUARD,
          () =>
            `select private.worker_public_name_in_tenant(${t(x)}, '${w(x, level).worker}') as r`,
        )(org, x),
      ),
  },
  "private.safe_receipt_designation(uuid,uuid,text)": {
    audience: "public",
    calls: perWorker(
      OWNER,
      (o, l) =>
        `select private.safe_receipt_designation(${t(o)}, '${w(o, l).worker}', '${names(o, l).designation}') as r`,
      ownLabel,
    ),
  },
  "private.donor_worker_designation(uuid,uuid,text)": {
    audience: "public",
    calls: perWorker(
      OWNER,
      (o, l) =>
        `select private.donor_worker_designation(${t(o)}, '${w(o, l).worker}', '${names(o, l).designation}') as r`,
      ownLabel,
    ),
  },
  "private.receipt_worker_label(uuid,uuid,text)": {
    audience: "public",
    calls: (org) => [
      ...perWorker(
        OWNER,
        (o, l) =>
          `select private.receipt_worker_label(${t(o)}, '${w(o, l).worker}', '${names(o, l).designation}') as r`,
        ownLabel,
      )(org),
      ...perWorker(
        OWNER,
        (o, l) =>
          `select private.receipt_worker_label(${t(o)}, '${w(o, l).worker}', null) as r`,
        own,
      )(org),
    ],
  },
  "private.publication_safe_receipt_lines(uuid,jsonb)": {
    audience: "public",
    calls: perWorker(
      OWNER,
      (o, l) =>
        `select private.publication_safe_receipt_lines(${t(o)}, jsonb_build_array(
           jsonb_build_object('missionary_id', '${w(o, l).worker}', 'label', '${names(o, l).designation}'),
           jsonb_build_object('fund_id', '${w(o, l).fund}', 'label', '${names(o, l).staff}'))) as r`,
      ownLabel,
    ),
  },
  "private.receipt_fact_lines(uuid,uuid)": {
    audience: "public",
    calls: once(
      GUARD,
      (o) =>
        `select private.receipt_fact_lines(${t(o)}, '${stagedGift[o]}') as r`,
      publicNames,
    ),
    cross: crossAs(
      GUARD,
      (_o, x) =>
        `select private.receipt_fact_lines(${t(x)}, '${stagedGift[x]}') as r`,
    ),
  },
  "private.posted_line_name(uuid,uuid,uuid)": {
    audience: "public",
    calls: perWorker(
      OWNER,
      (o, l) =>
        `select private.posted_line_name(${t(o)}, null, '${w(o, l).worker}') as by_worker,
                private.posted_line_name(${t(o)}, '${w(o, l).fund}', null) as by_fund`,
      own,
    ),
    cross: crossAs(
      OWNER,
      (o, x) =>
        `select private.posted_line_name(${t(o)}, null, '${w(x, "standard").worker}') as by_worker,
                private.posted_line_name(${t(o)}, '${w(x, "standard").fund}', null) as by_fund`,
    ),
  },
  "private.posted_gift_current_lines": {
    audience: "public",
    calls: once(
      OWNER,
      (o) =>
        `select * from private.posted_gift_current_lines where tenant_id = ${t(o)}`,
      designated,
    ),
  },
  "public.line_based_gift_lines(uuid,uuid[])": {
    audience: "staff",
    calls: once(
      SERVICE,
      (o) =>
        `select * from public.line_based_gift_lines(${t(o)}, array['${ids[o].stagedDonation}']::uuid[])`,
      publicNames,
    ),
    cross: crossAs(
      SERVICE,
      (o, x) =>
        `select * from public.line_based_gift_lines(${t(o)}, array['${ids[x].stagedDonation}']::uuid[])`,
    ),
  },
  "public.staff_post_authors(uuid[])": {
    audience: "staff",
    calls: asStaff(
      (o) => `select * from public.staff_post_authors(${list(postsOf(o))})`,
      "any staff",
      publicNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) => `select * from public.staff_post_authors(${list(postsOf(x))})`,
    ),
  },
  "public.admin_missionary_directory_rows(integer,integer)": {
    audience: "staff_directory",
    calls: asStaff(
      () => "select * from public.admin_missionary_directory_rows(200, 0)",
      { capability: "admin.dashboard.access" },
      staffWorkerNames,
    ),
  },
  "public.member_care_directory_rows(uuid,uuid,integer)": {
    audience: "staff_directory",
    calls: (org) => [
      ...asStaff(
        (o) =>
          `select * from public.member_care_directory_rows(${t(o)}, null, 250)`,
        { capability: "care.access" },
        staffWorkerNames,
      )(org),
      ...LEVELS.flatMap((level) =>
        asStaff(
          (o) =>
            `select * from public.member_care_directory_rows(${t(o)}, '${w(o, level).worker}', 250)`,
          { capability: "care.access" },
          (o) => careLookupNames(o, level),
        )(org),
      ),
    ],
    cross: (org, x) =>
      STAFF_ROLES.flatMap((role) =>
        [
          `${t(x)}, null`,
          ...LEVELS.flatMap((level) => [
            `${t(x)}, '${w(x, level).worker}'`,
            `${t(org)}, '${w(x, level).worker}'`,
          ]),
        ].flatMap((args) =>
          crossAs(
            { kind: "staff", role },
            () =>
              `select * from public.member_care_directory_rows(${args}, 250)`,
          )(org, x),
        ),
      ),
  },
  "public.worker_records(uuid)": {
    audience: "staff",
    calls: asStaff(
      () => "select * from public.worker_records(null)",
      "any staff",
      (o) => [...LEVELS.map((l) => names(o, l).staff), ...maskedPublic(o)],
    ),
  },
  "public.unreviewed_worker_security_levels()": {
    audience: "staff",
    calls: asStaff(
      () => "select * from public.unreviewed_worker_security_levels()",
      "any staff",
      (o) => [names(o, "restricted").staff],
    ),
  },
  "public.staff_gift_commitment(uuid)": {
    audience: "staff",
    calls: asStaff(
      (o) =>
        `select public.staff_gift_commitment('${ids[o].stagedDonation}') as r`,
      { capability: "admin.gifts.manage" },
      maskedPublic,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select public.staff_gift_commitment('${ids[x].stagedDonation}') as r`,
    ),
  },
  "public.staff_recurring_commitments(uuid,uuid,text,integer)": {
    audience: "staff",
    calls: asStaff(
      (o) =>
        `select public.staff_recurring_commitments(${t(o)}, null, null, 50) as r`,
      { capability: "contributions.view_detail" },
      maskedPublic,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select public.staff_recurring_commitments(${t(x)}, null, null, 50) as r`,
    ),
  },
  "public.staff_posted_lines_page(uuid,uuid,uuid,date,date,date,uuid,integer,integer)":
    {
      audience: "staff",
      calls: asStaff(
        () =>
          "select * from public.staff_posted_lines_page(null, null, null, null, null, null, null, null, 100)",
        "any staff",
        maskedPublic,
      ),
    },
  "public.staff_giving_report_snapshot(text,date,date,jsonb,integer)": {
    audience: "staff_directory",
    calls: asStaff(
      () => "select public.staff_giving_report_snapshot('missionaries') as r",
      { capability: "admin.reports.view" },
      staffWorkerNames,
    ),
  },
  "public.staff_crm_person_record(uuid,integer)": {
    audience: "staff_directory",
    calls: asStaff(
      (o) => `select public.staff_crm_person_record('${ids[o].donor}') as r`,
      { capability: "admin.crm.manage" },
      staffWorkerNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select public.staff_crm_person_record('${ids[x].donor}') as r`,
    ),
  },
  "public.search_crm_records(uuid,text,integer,uuid[])": {
    audience: "staff_directory",
    calls: asStaff(
      (o) =>
        `select r.* from (values ('Staffname'),('Alias')) q(term) cross join lateral public.search_crm_records(${t(o)}, q.term, 50) r`,
      { capability: "admin.crm.manage" },
      staffWorkerNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select * from public.search_crm_records(${t(x)}, 'Staffname', 50)`,
    ),
  },
  "public.crm_party_rows(uuid,text,boolean)": {
    audience: "staff_directory",
    calls: asStaff(
      (o) => `select * from public.crm_party_rows(${t(o)})`,
      { capability: "admin.crm.manage" },
      staffWorkerNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) => `select * from public.crm_party_rows(${t(x)})`,
    ),
  },
  "tenant_guard.gift_deductibility_inputs(uuid,uuid)": {
    audience: "public",
    showsStoredFundNames: true,
    calls: asStaff(
      (o) =>
        `select public.gift_deductibility_inputs(${t(o)}, '${ids[o].stagedDonation}') as r`,
      { capability: "contributions.apply_corrections" },
      publicNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select public.gift_deductibility_inputs(${t(x)}, '${ids[x].stagedDonation}') as r`,
    ),
  },
  "public.tenant_member_directory(uuid)": {
    audience: "staff",
    calls: asStaff(
      (o) => `select * from public.tenant_member_directory(${t(o)})`,
      "any staff",
      unmaskedLoginDisplay,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) => `select * from public.tenant_member_directory(${t(x)})`,
    ),
  },
  "public.tenant_member_directory(uuid,uuid[])": {
    audience: "staff",
    calls: asStaff(
      (o) =>
        `select * from public.tenant_member_directory(${t(o)}, ${list(loginsOf(o))})`,
      "any staff",
      unmaskedLoginDisplay,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select * from public.tenant_member_directory(${t(x)}, ${list(loginsOf(x))})`,
    ),
  },
  "public.support_member_names(uuid,uuid[])": {
    audience: "staff",
    calls: asStaff(
      (o) =>
        `select * from public.support_member_names(${t(o)}, ${list(loginsOf(o))})`,
      "any staff",
      unmaskedLoginNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select * from public.support_member_names(${t(x)}, ${list(loginsOf(x))})`,
    ),
  },
  "public.admin_comment_authors(uuid[])": {
    audience: "staff",
    calls: asStaff(
      (o) => `select * from public.admin_comment_authors(${list(loginsOf(o))})`,
      "any staff",
      unmaskedLoginNames,
    ),
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select * from public.admin_comment_authors(${list(loginsOf(x))})`,
    ),
  },
  "public.crm_relationship_list(uuid,uuid,text,text[],text,text,boolean,text,text,integer)":
    {
      audience: "staff_directory",
      calls: asStaff(
        (o) =>
          `select * from public.crm_relationship_list(${t(o)}, '${ids[o].donorParty}')`,
        { capability: "admin.crm.manage" },
        staffWorkerNames,
      ),
      cross: crossAs(
        ADMIN,
        (_o, x) =>
          `select * from public.crm_relationship_list(${t(x)}, '${ids[x].donorParty}')`,
      ),
    },
  "public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)":
    {
      audience: "staff_directory",
      calls: asStaff(
        (o) =>
          `select public.crm_relationships_page(${t(o)}, null, null, null, false, 0, 200, now()) as r`,
        "any staff",
        staffWorkerNames,
      ),
      cross: crossAs(
        ADMIN,
        (_o, x) =>
          `select public.crm_relationships_page(${t(x)}, null, null, null, false, 0, 200, now()) as r`,
      ),
    },
  "private.crm_note_author_names(uuid,uuid[])": {
    audience: "staff_directory",
    calls: once(
      OWNER,
      (o) =>
        `select * from private.crm_note_author_names(${t(o)}, ${list(loginsOf(o))})`,
      noteAuthorNames,
    ),
  },
  "private.withheld_member_names(uuid)": {
    audience: "staff_directory",
    calls: once(
      GUARD,
      (o) => `select * from private.withheld_member_names(${t(o)})`,
      maskedPublic,
    ),
    cross: crossAs(
      GUARD,
      (_o, x) => `select * from private.withheld_member_names(${t(x)})`,
    ),
  },
  "private.accounting_staff_name(uuid,uuid)": {
    audience: "staff_directory",
    calls: perWorker(
      GUARD,
      (o, l) =>
        `select private.accounting_staff_name(${t(o)}, '${w(o, l).user}') as r`,
      (o, l) => [
        names(o, l).masked ? names(o, l).publicName : names(o, l).loginDisplay,
      ],
    ),
    cross: (org, x) =>
      LEVELS.flatMap((level) =>
        crossAs(
          GUARD,
          () =>
            `select private.accounting_staff_name(${t(x)}, '${w(x, level).user}') as r`,
        )(org, x),
      ),
  },
  "authz.crm_note_author_names()": {
    audience: "staff_directory",
    calls: (org) => [
      ...asStaff(
        () => "select * from authz.crm_note_author_names()",
        "any staff",
        noteAuthorNames,
      )(org),
      ...asWorkers("select * from authz.crm_note_author_names()", () => [])(
        org,
      ),
      ...asDonor(
        () => "select * from authz.crm_note_author_names()",
        () => [],
      )(org),
    ],
  },
  "public.staff_donor_activities(uuid,integer)": {
    audience: "staff_directory",
    calls: asStaff(
      (o) => notesOnRecord(ids[o].donor),
      "any staff",
      noteAuthorNames,
    ),
    cross: crossAs(ADMIN, (_o, x) => notesOnRecord(ids[x].donor)),
  },
  "public.crm_notes_page(uuid,text,text,boolean,integer,integer)": {
    audience: "staff_directory",
    calls: (org) => [
      ...asStaff(
        (o) =>
          `select public.crm_notes_page(${t(o)}, null, 'createdAt', true, 0, 100) as r`,
        "any staff",
        noteAuthorNames,
      )(org),
      ...asWorkers(
        `select public.crm_notes_page(${t(org)}, null, 'createdAt', true, 0, 100) as r`,
        () => [],
      )(org),
    ],
    cross: crossAs(
      ADMIN,
      (_o, x) =>
        `select public.crm_notes_page(${t(x)}, null, 'createdAt', true, 0, 100) as r`,
    ),
  },
  "tenant_guard.read_accounting_fund_mapping(uuid,uuid)": {
    audience: "public",
    calls: asStaff(
      (o) =>
        `select public.read_accounting_fund_mapping(${t(o)}, '${ids[o].entity}') as r`,
      { capability: "accounting.view" },
      (o) => [...unmasked(o, (n) => [n.staff]), ...maskedPublic(o)],
    ),
    cross: (org, x) =>
      [`${t(x)}, '${ids[x].entity}'`, `${t(org)}, '${ids[x].entity}'`].flatMap(
        (args) =>
          crossAs(
            { kind: "staff", role: "finance" },
            () => `select public.read_accounting_fund_mapping(${args}) as r`,
          )(org, x),
      ),
  },
  "tenant_guard.read_field_support_people(uuid,uuid,uuid)": {
    audience: "public",
    calls: asStaff(
      (o) =>
        `select public.read_field_support_people(${t(o)}, '${ids[o].supportAssignment}', null) as r`,
      { capability: "field_accounts.view_assignments" },
      staffWorkerNames,
    ),
    cross: (org, x) =>
      [t(x), t(org)].flatMap((tenant) =>
        crossAs(
          { kind: "staff", role: "finance" },
          () =>
            `select public.read_field_support_people(${tenant}, '${ids[x].supportAssignment}', null) as r`,
        )(org, x),
      ),
  },
  "tenant_guard.read_field_support_sources(uuid,uuid,text,uuid,text,text,uuid)":
    {
      audience: "public",
      calls: asStaff(
        (o) =>
          `select public.read_field_support_sources(${t(o)}, '${ids[o].entity}', 'all', null, null, null, null) as r`,
        { capability: "field_accounts.view_assignments" },
        (o) => [...unmasked(o, (n) => [n.staff]), ...maskedPublic(o)],
      ),
      cross: (org, x) =>
        [
          `${t(x)}, '${ids[x].entity}'`,
          `${t(org)}, '${ids[x].entity}'`,
        ].flatMap((args) =>
          crossAs(
            { kind: "staff", role: "finance" },
            () =>
              `select public.read_field_support_sources(${args}, 'all', null, null, null, null) as r`,
          )(org, x),
        ),
    },
  "private.support_person_name(uuid,uuid)": {
    audience: "public",
    calls: perWorker(
      GUARD,
      (o, l) =>
        `select private.support_person_name(${t(o)}, '${w(o, l).user}') as r`,
      own,
    ),
    cross: (org, x) =>
      LEVELS.flatMap((level) =>
        [t(x), t(org)].flatMap((tenant) =>
          crossAs(
            GUARD,
            () =>
              `select private.support_person_name(${tenant}, '${w(x, level).user}') as r`,
          )(org, x),
        ),
      ),
  },
  "private.support_reply_author(uuid,uuid)": {
    audience: "public",
    calls: perWorker(
      GUARD,
      (o, l) =>
        `select * from private.support_reply_author(${t(o)}, '${w(o, l).user}')`,
      replyAuthorName,
    ),
    cross: (org, x) =>
      LEVELS.flatMap((level) =>
        crossAs(
          GUARD,
          () =>
            `select * from private.support_reply_author(${t(x)}, '${w(x, level).user}')`,
        )(org, x),
      ),
  },
} satisfies Record<string, Reader>;

const NOT_CALLED = {
  "public.checkout_giving_config(text,jsonb,text,uuid)":
    "needs an admitted Site with an active domain; names a worker only through private.worker_published_name, swept here",
  "public.checkout_shown_terms(text,jsonb,uuid)":
    "the website's terms and, with_config, the same public recipient as checkout_giving_config from one read. issue-2681/al695-missionary-words.realstack covers a restricted worker's alias, their Fund and a second organization",
  "private.giving_config_for(uuid,jsonb,uuid,uuid,text)":
    "reached only through checkout_giving_config and the two web_studio readers that return no name; names a worker only through private.worker_published_name, swept here",
  "private.giving_config_for(uuid,jsonb,uuid)":
    "reached only through checkout_giving_config",
  "public.preview_worker_restriction(uuid,text,text,boolean)":
    "needs a live page the restriction would take down; staff who may restrict publication only, with the legal name withheld; issue-2680/restriction-preview.realstack covers two workers and two organizations",
  "public.worker_withdrawn_pages(uuid)":
    "needs a page a restriction took down; staff who may restrict publication only, with the legal name withheld; issue-2680/restriction-preview.realstack covers two workers and two organizations",
  "public.read_public_worker_frame(text,text,uuid)":
    "needs a published Site release admitted for a host; issue-2680/public-frames.realstack covers restricted and high-risk workers",
  "public.read_public_project_frame(text,text,uuid)":
    "needs a published Site release admitted for a host; issue-2680/public-frames.realstack covers restricted and high-risk workers",
  "public.gift_receipt_file_claim(integer,integer)":
    "hands over to the three-argument claim",
  "public.gift_receipt_file_claim(integer,integer,uuid[])":
    "claims from the receipt queue of every tenant",
  "private.receipt_file_projection_proof(uuid,jsonb)":
    "needs a rendered receipt file",
  "private.tenant_posted_lines_page(uuid,uuid,uuid,uuid,date,date,date,uuid,integer,integer)":
    "reached through the posted-line pages swept here",
  "private.tenant_posted_lines_page_rows(uuid,uuid,uuid,uuid,date,date,date,uuid,integer,integer,boolean)":
    "reached through the posted-line pages swept here",
  "private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)":
    "reached through donor_recurring_commitments and donor_live_recurring_commitments, swept here",
  "tenant_guard.donor_recurring_commitments(uuid,integer)":
    "reached through public.donor_recurring_commitments, swept here",
  "tenant_guard.donor_live_recurring_commitments(uuid,integer)":
    "reached through public.donor_live_recurring_commitments, swept here",
  "tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)":
    "reached through public.staff_recurring_commitments, swept here",
  "tenant_guard.list_recurring_destinations(uuid,uuid,text)":
    "reached through public.list_recurring_destinations, swept here",
  "tenant_guard.preview_recurring_change(uuid,uuid,text,uuid,uuid,uuid,date)":
    "needs a monthly gift the provider confirmed; issue-2685/al812-line-controls.realstack covers a restricted worker's alias",
  "private.recurring_line_label(uuid,uuid,uuid)":
    "reached through preview_recurring_change, named here",
  "public.staff_posted_contribution_rows(uuid,uuid[])":
    "serves staff the rows of public.line_based_gift_lines, swept here",
  "tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)":
    "lists the funds a correction can move a gift to, by stored name, for staff who request or apply corrections",
  "tenant_guard.reveal_worker_identity(uuid,uuid,text)":
    "returns a legal name on purpose, to staff with Security Clearance or a live grant for that worker who give a reason, and records it",
  "tenant_guard.read_identity_access(uuid,uuid)":
    "names staff through private.support_person_name and workers through private.worker_public_name_in_tenant; the grant-handler tests cover the restricted alias",
  "tenant_guard.read_sensitive_reads(uuid,text,timestamp with time zone,uuid,uuid)":
    "names the staff who read, only through private.support_person_name, swept here; names a worker by id only",
  "private.withheld_worker_names(uuid)":
    "the withheld names themselves; only its owner may run it, and issue-2671/fund-names.realstack covers what its two callers answer",
  "public.fund_names_to_review()":
    "lists organization funds whose typed name or note holds a withheld name, on purpose, to staff holding safety.restrict_publication; issue-2671/fund-names.realstack covers it",
  "tenant_guard.running_heavy_job(uuid)":
    "needs a running import; names the person who started it, or nobody when that person is restricted or high risk; issue-2571/one-heavy-job.realstack covers both",
  "tenant_guard.read_data_import(uuid,uuid)":
    "needs an import that waits for a running one, or one that stopped because a right is gone; names a person only through tenant_guard.running_heavy_job and tenant_guard.import_person_name, covered in issue-2571/one-heavy-job.realstack and issue-2576/every-end.realstack",
  "tenant_guard.import_person_name(uuid,uuid)":
    "names the person for whom an import ran, or nobody when that person is restricted or high risk; issue-2576/every-end.realstack covers both",
  "authz.post_comment_author_names(uuid)":
    "reached through post_comments_for_reader, swept here",
  "tenant_guard.support_reply_desk(uuid,text)":
    "needs a received email; names nobody but the person who asks, only through private.support_reply_author, swept here; issue-2681/support-reply-review.realstack covers a restricted writer",
  "tenant_guard.support_prepare_reply(uuid,text,uuid,integer,text)":
    "needs a received email and a saved reply; names its writer only through private.support_reply_author, swept here; issue-2681/support-reply-review.realstack covers a restricted writer",
  "tenant_guard.support_admit_reply(uuid,text,uuid,integer,text,jsonb,jsonb)":
    "needs a received email and a reviewed reply; names its writer only through private.support_reply_author, swept here; issue-2681/support-reply-review.realstack covers a restricted writer",
  "private.support_staff(uuid,uuid)":
    "names staff; a worker who is staff too only through private.support_person_name, swept here; issue-2681/support-cover.realstack covers a restricted worker",
  "tenant_guard.read_support_address_setup(uuid,uuid)":
    "names the people who created, changed or activated an address through private.support_staff, swept here",
  "tenant_guard.read_support_address_setups(uuid)":
    "lists the same setup and staff names as read_support_address_setup",
  "tenant_guard.save_support_address_setup(uuid,uuid,uuid,integer,text,text,text,text,text)":
    "returns the setup and staff names of read_support_address_setup",
  "tenant_guard.register_support_address_setup(uuid,uuid,uuid,integer,text)":
    "returns the setup and staff names of read_support_address_setup",
  "tenant_guard.cancel_support_address_setup(uuid,uuid,uuid,integer)":
    "returns the setup and staff names of read_support_address_setup",
  "tenant_guard.read_support_address_review(uuid,uuid)":
    "returns the setup and staff names of read_support_address_setup, and names who covers its inbox through private.support_staff, swept here",
  "tenant_guard.activate_support_address_setup(uuid,uuid,uuid,integer)":
    "returns the setup and staff names of read_support_address_setup",
  "tenant_guard.let_in_older_support_mail(uuid,uuid,uuid,integer,timestamp with time zone,integer)":
    "returns the setup and staff names of read_support_address_setup",
  "tenant_guard.read_support_cover(uuid)":
    "names the staff that private.support_staff answers",
  "tenant_guard.create_support_inbox(uuid,uuid,text,uuid[])":
    "answers what read_support_cover does",
  "tenant_guard.set_support_agent(uuid,uuid,uuid,boolean)":
    "answers what read_support_cover does",
  "tenant_guard.set_support_inbox_cover(uuid,uuid,text,uuid[],uuid[])":
    "answers what read_support_cover does",
  "tenant_guard.assign_support_conversation(uuid,uuid,text,text,text,text)":
    "names the agent who has the conversation only through private.support_person_name, swept here; issue-2681/support-cover.realstack covers a restricted worker with and without a public name",
  "tenant_guard.record_support_request(uuid,uuid,text,text,text,text,text,text,timestamp with time zone,date)":
    "names the agent who records the request as private.support_staff names staff; issue-2681/support-request.realstack covers a restricted worker",
  "tenant_guard.read_submitted_expenses(uuid,uuid)":
    "needs an expense a worker sent under a program; issue-1184/expense-claim.realstack covers a protected worker and another organization",
  "tenant_guard.read_reimbursements(uuid,text,uuid,uuid)":
    "needs an approved expense of a worker; issue-1212/claim-payment-routes.realstack covers a protected worker and another organization",
  "tenant_guard.read_reimbursement_packages(uuid,uuid,uuid)":
    "needs a package with an approved expense of a worker; issue-1212/claim-payment-routes.realstack covers a protected worker and another organization",
} satisfies Record<string, string>;

const SERVES_NO_WORKER_NAME = {
  "tenant_guard.erase_person(uuid,uuid,uuid,text)":
    "Erasure returns status, counts and IDs. The household names to check are identified by the household Party IDs.",
  "public.tenant_support_access(uuid)":
    "names the Asym operator who opened support access, to the organization's administrators only; an operator acts for Asym and not as a worker of the organization (AL-2683)",
  "public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text)":
    "returns only the payment state for an individual checkout, with no names",
  "tenant_guard.count_data_import_people(uuid,uuid,jsonb)":
    "Confirm counts the people a plan can write with the selected fields omitted. It returns counts and uncertainty, with no names.",
  "tenant_guard.confirm_data_import(uuid,uuid,uuid,integer,integer,boolean,jsonb,jsonb)":
    "the import's own record; asks tenant_guard.running_heavy_job only whether an import runs",
  "tenant_guard.end_data_import(uuid,uuid,uuid,text)":
    "the import's own record; asks tenant_guard.running_heavy_job only whether an import runs",
  "private.online_gift_payment(uuid,uuid,bigint)":
    "the amount paid, returned, lost and left in the gift's currency",
  "public.crm_derived_roles(uuid,uuid)":
    "display roles for one party, with dates and sources only (AL-609)",
  "public.crm_duplicate_pair_visible(uuid)":
    "boolean visibility predicate for one open pair; hides every protected donor and survivor (AL-514)",
  "public.crm_duplicate_pairs(uuid,uuid,text[],text[],smallint,timestamp with time zone,uuid,integer)":
    "lists only open pairs whose original and surviving donors are all unprotected; issue-514/visibility.realstack covers protected originals, survivors and cross-org logins",
  "public.crm_duplicate_pair(uuid,uuid)":
    "returns only an open pair whose original and surviving donors are all unprotected; issue-514/visibility.realstack covers protected originals, survivors and cross-org logins",
  "private.crm_relationship_edges(uuid,uuid,integer,text,text,text)":
    "Only relationship labels and party IDs. The checked list supplies both names and is swept here.",
  "tenant_guard.resume_data_import(uuid,uuid,uuid,integer,jsonb)":
    "Returns the import and its dispatch identifiers. The heavy job check returns no names to the caller.",
  "tenant_guard.record_data_import_value(uuid,uuid,uuid,integer,integer,integer,text)":
    "Returns the current import summary without any name of a staff member.",
  "tenant_guard.discard_data_import(uuid,uuid,uuid,integer)":
    "Returns the discarded import summary without a staff name.",
  "tenant_guard.change_remembered_mapping(uuid,uuid,uuid,integer,integer,text,text)":
    "Returns only the outcome of a rename or deletion.",
  "tenant_guard.read_remembered_mappings(uuid,integer,integer,text)":
    "The staff member who last used the mapping is shown through tenant_guard.import_person_name, which withholds protected names.",
  "tenant_guard.rename_data_import(uuid,uuid,uuid,integer,text)":
    "the import's own record with the name it was given; it returns nobody's name",
  "public.worker_public_display_name(text,text,text)":
    "a pure function of the names it is given",
  "public.worker_public_profile(public.missionaries)":
    "returns story, tagline and photo, no name",
  "public.web_studio_address_targets(uuid,uuid,uuid,text,integer)":
    "returns screened titles and paths of eligible ordinary pages, covered by issue-2680/address-repairs.realstack",
  "public.web_studio_old_addresses(uuid,uuid,uuid,integer)":
    "returns screened paths and a count of hidden addresses, covered by issue-2680/address-repairs.realstack",
  "tenant_guard.repair_site_address(uuid,uuid,text,uuid,uuid,uuid)":
    "returns a revision ID after checking the source and listed destination",
  "tenant_guard.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid)":
    "returns the withdrawal receipt with IDs and a revision after checking the destination",
  "public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)":
    "checks an existing parent and returns screened page addresses, covered by issue-2680/publish-endpoint.realstack",
  "tenant_guard.review_site_page_branch(uuid,uuid,uuid,text,text,integer)":
    "compares published page titles and addresses and screens planned destinations, covered by issue-2680/branch-publish.realstack",
  "public.read_public_old_address(text,text)":
    "the admitted address of an ordinary page after screening the old spelling, covered by issue-2680/old-addresses.realstack",
  "public.read_public_page_trail(text,text)":
    "live, listed ancestor paths and titles after withheld-name screening on both path and title, covered by issue-2680/public-page-trail.realstack",
  "public.read_public_site(text)": "a Site's name",
  "public.resolve_donor_account_name(text)": "an organization's label and name",
  "public.site_pages_withdrawn_for_safety()":
    "document ids, a date and whether worker safety still holds the document back",
  "public.web_studio_links_to_page(uuid,uuid,uuid,text[])":
    "the editor's own links to one page, with matching stored former paths screened for withheld names, covered by issue-2680/menu-preview.realstack",
  "public.web_studio_menu_placements(uuid,uuid,uuid)":
    "only the IDs of menus that link to the page",
  "public.web_studio_menu_placements_v2(uuid,uuid,uuid)":
    "the visitor menus that link to the page, with every link to a withheld or unlisted page removed, covered by issue-2680/menu-placements.realstack",
  "public.web_studio_menu_preview(uuid,uuid,jsonb)":
    "a Site's name and address and the menu it was given, with only links the public site would show, covered by issue-2680/menu-preview.realstack",
  "public.web_studio_release_standing(uuid,uuid[])":
    "a release's id and yes or no answers about it; asks private.giving_config_for only whether it answers",
  "public.crm_donor_rows(uuid,text)": "donors' names",
  "public.crm_donors_by_giving(uuid,text,boolean,integer,text,uuid,text,text[],text[],text[],boolean)":
    "donors' names",
  "public.crm_donors_list(uuid)": "donors' names",
  "public.search_crm_donors(uuid,text)": "donors' names",
  "public.search_donor_ids(uuid,text,integer)":
    "the ids of the donors it matched; no name of anyone",
  "public.search_support_tickets(uuid,text,text[],text,text,uuid,integer)":
    "support tickets, with the contact's name as it was given",
  "public.unassigned_support_conversations(uuid,text,text,text[],text,timestamp with time zone,text,integer)":
    "support conversations, with the contact's name as it was given",
  "public.staff_contribution_list(uuid[],uuid[],text[],uuid[],text[],text[],text[],text[],date,date,numeric,numeric,boolean,text,uuid[],text,boolean,text,uuid,integer)":
    "the givers' names; a gift's worker is an id",
  "public.staff_gift_list(uuid[],uuid[],text[],uuid[],text[],text[],text[],text[],date,date,numeric,numeric,boolean,text,uuid[],text,boolean,text,uuid,integer)":
    "the givers' names; a gift's worker is an id",
  "public.decide_follower_request(uuid,text,uuid,text,text)": "a donor's name",
  "tenant_guard.decide_follower_request(uuid,text,uuid,text,text)":
    "a donor's name",
  "public.missionary_own_follower_requests()": "donors' names",
  "public.missionary_own_partners(uuid[],integer,integer)": "donors' names",
  "public.missionary_partner_kinds(uuid[])":
    "legal names of organizations named to the worker",
  "public.missionary_partner_gifts(uuid)":
    "gift ids, dates and amounts; no name of anyone",
  "public.staff_monthly_gifts()":
    "donor and commitment ids, amounts and statuses; no name of anyone",
  "public.missionary_partners_with_gifts(uuid[])":
    "the donor ids it was asked about; no name of anyone",
  "public.missionary_removed_update_readers(uuid[])":
    "the donor ids it was asked about; no name of anyone",
  "public.staff_update_readers(uuid,text,text,uuid,integer)":
    "donors' names; the worker is the id it was asked about",
  "private.staff_update_readers(uuid,uuid,boolean,uuid,text,text,uuid,integer)":
    "donors' names; the worker is the id it was asked about",
  "public.missionary_named_partners(uuid[])": "donors' names",
  "public.missionary_recent_gifts()":
    "gift and donor ids, dates and amounts; no name of anyone",
  "private.worker_posted_gifts(uuid,uuid,date,integer)":
    "gift and donor ids, dates and amounts; only its owner runs it",
  "public.missionary_giving_summary(timestamp with time zone,date)":
    "counts, dates and amounts; no name or id of anyone",
  "public.missionary_monthly_support(uuid[])":
    "counts, amounts and donor ids; no name of anyone",
  "public.missionary_supporters(integer,integer)": "donors' names",
  "public.missionary_supporter_names(uuid[])": "donors' names",
  "public.missionary_supporter_requests()": "donors' names",
  "public.missionary_supporter_gifts(uuid)":
    "gift ids, dates and amounts; no name of anyone",
  "public.missionary_supporter_recent_gifts()":
    "gift and donor ids, dates and amounts; no name of anyone",
  "public.missionary_supporter_summary(timestamp with time zone,date)":
    "counts, dates and amounts; no name or id of anyone",
  "public.missionary_supporter_monthly(uuid[])":
    "counts, amounts and donor ids; no name of anyone",
  "private.worker_named_givers(uuid,uuid,uuid[])":
    "donor ids and dates; no name of anyone",
  "private.worker_seen_donors(uuid,uuid,uuid[])":
    "the donor ids it was asked about; no name of anyone",
  "tenant_guard.change_recurring_destination(uuid,uuid,uuid,uuid,uuid,date,integer,text)":
    "the commitment's id and revision, and a refusal code; no name of anyone",
  "tenant_guard.change_recurring_next_date(uuid,uuid,date,date,integer,text)":
    "the commitment's id and revision, and a refusal code; no name of anyone",
  "tenant_guard.end_recurring_line(uuid,uuid,uuid,date,integer,text)":
    "the commitment's id and revision, and a refusal code; no name of anyone",
  "tenant_guard.set_recurring_last_date(uuid,uuid,uuid,date,date,integer,text)":
    "the commitment's id and revision, and a refusal code; no name of anyone",
  "private.worker_recurring_lines(uuid,uuid)":
    "line and commitment ids; no name of anyone",
  "private.worker_monthly_support_lines(uuid,uuid)":
    "donor and commitment ids, amounts, standings and currencies; only its owner runs it",
  "private.worker_monthly_lines(uuid,uuid)":
    "donor and commitment ids, amounts, standings and currencies; only its owner runs it",
  "public.missionary_own_tasks()": "donors' names",
  "public.missionary_workspace_follower_request_write(uuid,uuid,text,uuid,text,text)":
    "a donor's name",
  "public.missionary_workspace_follower_requests(uuid,uuid)": "donors' names",
  "private.posted_receipt_claim_current(uuid,uuid)":
    "returns a boolean: whether a receipt's stored labels still match the projection",
  "private.extract_screened_entries(text,text,jsonb)": "import column labels",
  "private.walk_screened_json(text,integer,text,jsonb)": "import column labels",
  "private.withheld_folded_names_for_parties(uuid,uuid[])":
    "returns withheld names on purpose, to refuse publication text that contains them; no request role runs it",
  "private.worker_known_names(uuid,uuid[])":
    "returns the names Core holds on purpose, to refuse an alias or publication text that repeats one; only its owner runs it",
  "public.list_public_organization_funds(text)":
    "organization funds' names; an organization fund has no worker (funds_organization_kind_check)",
  "tenant_guard.create_organization_fund(uuid,uuid,text,text,text,text)":
    "an organization fund's name",
  "tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)":
    "an organization fund's name",
  "tenant_guard.close_organization_fund(uuid,uuid,text)":
    "an organization fund's name",
  "tenant_guard.set_organization_fund_visibility(uuid,uuid,text,text)":
    "an organization fund's name",
  "tenant_guard.set_organization_fund_code(uuid,uuid,text)":
    "an organization fund's id and code",
  "tenant_guard.pin_organization_fund(uuid,uuid)": "fund ids",
  "tenant_guard.list_payment_legal_entities(uuid)": "legal entities' names",
  "tenant_guard.deductibility_defaults(uuid)": "legal entities' names",
  "tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)":
    "imports by name, status and counts, and the login name of the staff member who started each, never of one whose own record is restricted or high risk; ministry administrators only (AL-2562)",
  "tenant_guard.read_accounting_books(uuid,uuid)":
    "the preparations of a legal entity's books and the login names of the staff members who prepared and decided each (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_book_check(uuid,uuid)":
    "findings, dates and amounts, with the login names of the staff members who recorded the check and posted the latest entry (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_book_changes(uuid,uuid)":
    "counts and sums by set of books, the legal entity and company names, and the login name of the staff member who decided or connected each set (AL-1051, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.approve_native_books(uuid,uuid,bigint,text,boolean,text,uuid,uuid)":
    "whether the books of a legal entity started, or the one reason why not; it returns no name (AL-3702)",
  "tenant_guard.read_opening_package(uuid,uuid,bigint)":
    "the balances of an opening and what staff wrote about each, the login names of the staff members who saved a version or kept a file, and the names of funds that have no worker (funds_missionary_kind_check); a worker's fund comes back without its name (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_chart(uuid,uuid)":
    "accounts, board designations with the login name of the staff member who recorded each, and the names of funds that have no worker (funds_missionary_kind_check) (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_bank_evidence(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)":
    "a bank's own words about each payment, what staff wrote about the ones confirmed by hand, and the login names of the staff members who recorded each; staff who may open Accounting only (AL-1086, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.preview_settled_payout(uuid,uuid,jsonb)":
    "one step of a payout by date, amount and id, the shares a person gave it, accounts, and the names of funds that have no worker; a worker's fund comes back without its name (AL-3702)",
  "tenant_guard.settle_payout(uuid,uuid,jsonb,text,text,uuid,uuid)":
    "the id and number of the release, and codes for why a payout isn't booked (AL-3702)",
  "tenant_guard.read_processor_money(uuid,uuid)":
    "sums of what the books hold at the payment processor beside its own totals, counts by reason, and the names of funds that have no worker; a worker's fund comes back without its name (AL-3702)",
  "tenant_guard.read_payout(uuid,uuid,text,text,integer)":
    "a payout's movements by provider id and gift id, the names of funds that have no worker (funds_missionary_kind_check), a bank's own words about payments of about the same amount, and the dates of its entries in the books; a worker's lines come back as one sum without a name; staff who may open Accounting only (AL-1081, to be decided with FR-124)",
  "tenant_guard.check_bank_statement(uuid,uuid,uuid,uuid,text,jsonb,integer[],uuid)":
    "rows of the bank statement the caller just gave it",
  "tenant_guard.read_bank_evidence_changes(uuid,uuid,uuid)":
    "bank rows by date, amount and id, why a change was accepted, and the login name of the staff member who accepted it (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_bank_reconciliations(uuid,uuid)":
    "the bank accounts, ledger accounts and reconciliations of a legal entity, and the login name of the staff member who changed each (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_bank_reconciliation(uuid,uuid,uuid)":
    "a reconciliation's sums, a bank's own words about the payments of a proposal, what staff wrote in the lines of the books and about open items, the login names of the staff members who worked on it, and the names of funds that have no worker (funds_missionary_kind_check); staff who may open Accounting only (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_bank_reconciliation_list(uuid,uuid,uuid,text,boolean,bigint,date,date,integer,integer)":
    "a bank's own words about each payment, and what staff wrote in the lines of the books and about open items; staff who may open Accounting only (AL-3702, to be decided with FR-124)",
  "tenant_guard.read_finished_bank_reconciliation(uuid,uuid,uuid,integer,integer,integer)":
    "the dates, amounts and references a finished reconciliation held, what staff wrote in its open entries, the login name of the staff member who finished it, and the names of funds that have no worker (funds_missionary_kind_check) (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)":
    "entries, ids of the gift and release each comes from, and the login name of the staff member who posted each (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_entry(uuid,uuid,uuid)":
    "one entry, ids of the gift and release it comes from, the login name of the staff member who posted it, the names of funds that have no worker (funds_missionary_kind_check), and whether a line is toward a missionary but never which one, which issue-3702/missionary-gifts.realstack covers (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.post_accounting_entry(uuid,uuid,jsonb,text,uuid,uuid)":
    "ids and why an entry would be refused; the names of its accounts and funds only go into the digest it compares",
  "tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)":
    "an entry that is stored nowhere, and the names of funds that have no worker (funds_missionary_kind_check)",
  "tenant_guard.preview_fund_transfer(uuid,uuid,jsonb)":
    "account names and the names of funds that have no worker. The entry preview excludes missionary funds from the name lookup (AL-3702)",
  "tenant_guard.post_fund_transfer(uuid,uuid,jsonb,text,uuid,uuid)":
    "ids and reasons for refusal. Account and fund names only contribute to the preview digest it checks (AL-3702)",
  "tenant_guard.read_accounting_restrictions(uuid,uuid,uuid,integer,integer)":
    "what restrictions hold and what is due, why something is not released with the login name of the staff member who said so, and the names of funds that have no worker (funds_missionary_kind_check); a worker's fund comes back without its name (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_restriction_evidence(uuid,uuid,uuid,uuid,integer)":
    "posted expenses and assets, their accounts, and the names of funds that have no worker (funds_missionary_kind_check); a worker's fund comes back without its name (AL-3702)",
  "tenant_guard.preview_restriction_release(uuid,uuid,jsonb)":
    "a release that is stored nowhere, and the names of funds that have no worker (funds_missionary_kind_check)",
  "tenant_guard.post_restriction_release(uuid,uuid,jsonb,text,uuid,uuid)":
    "ids and why a release would be refused; the names of its accounts and funds only go into the digest it compares",
  "private.native_shared_cost_left(uuid,uuid,bigint,date)":
    "shared costs not yet divided, their accounts, and the names of funds that have no worker (funds_missionary_kind_check); a worker's fund comes back without its name (AL-3702)",
  "tenant_guard.read_accounting_periods(uuid,uuid)":
    "months, the login name of the staff member who closed or reopened each, and the names of funds that have no worker (funds_missionary_kind_check) (AL-3702, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_close(uuid,uuid,date)":
    "what a month still needs, by kind, date, amount and id, and the names of the liability accounts of the books; no fund comes back with a name (AL-3702)",
  "private.accounting_close_content(uuid,uuid,bigint,jsonb,uuid[])":
    "the kept record of a close: ids, counts and the names of funds that have no worker; a fund that serves one worker is kept without its name (AL-3702)",
  "tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)":
    "ids, a day and why a close is refused; the names of the accounts only go into the digest it compares (AL-3702)",
  "tenant_guard.read_accounting_release_review(uuid,uuid,date,uuid)":
    "months, gifts by date, amount and id, accounts, and the names of funds that have no worker; a worker's fund comes back without its name (AL-1062)",
  "tenant_guard.read_accounting_refund_review(uuid,uuid,date,uuid,jsonb)":
    "months, refunds by date, amount and id, accounts, and the names of funds that have no worker; a worker's fund comes back without its name (AL-1091)",
  "tenant_guard.read_accounting_cost_review(uuid,uuid,date,uuid,text)":
    "months, processor costs by date, amount and ID, accounts, and the name of the fund bearing the costs. A worker's fund cannot bear those costs (AL-3702).",
  "tenant_guard.read_accounting_payout_review(uuid,uuid,date,uuid,text)":
    "Payout events, bank accounts and Fund shares. A worker's Fund comes back without its name (AL-3702).",
  "tenant_guard.read_accounting_releases(uuid,uuid,bigint)":
    "releases with their totals, and the login name of the staff member who released each (AL-1063, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_release(uuid,uuid,uuid)":
    "one release: gifts by date, amount and id, their entries by id, accounts, the names of funds that have no worker, and the login name of the staff member who released it (AL-1063, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.read_accounting_report(uuid,uuid,date,date)":
    "figures, accounts, board designations and the names of funds that have no worker (funds_missionary_kind_check); a worker's fund comes back without its name (AL-3702)",
  "tenant_guard.read_accounting_report_lines(uuid,uuid,date,uuid,bigint,date,date,text[],uuid,uuid,text,text,uuid,integer)":
    "entry lines, accounts and the names of funds that have no worker (funds_missionary_kind_check); a worker's fund comes back without its name (AL-3702)",
  "tenant_guard.read_accounting_report_gaps(uuid,uuid,date)": "counts",
  "tenant_guard.agent_can_view_accounting(uuid,bytea,text)":
    "one word: allowed, or why not",
  "tenant_guard.agent_read_accounting_report(uuid,bytea,text,date,date)":
    "for an agent, what read_accounting_report answers its owner: no name of a fund that has a worker (agent-reads.realstack.acceptance.test.ts)",
  "tenant_guard.agent_read_accounting_report_gaps(uuid,bytea,text,date)":
    "for an agent, what read_accounting_report_gaps answers its owner: counts",
  "tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)":
    "ids and a number",
  "tenant_guard.set_gift_line_deductibility(uuid,uuid,jsonb,text)":
    "ids and the answer just saved; it reads only the answers of funds",
  "tenant_guard.read_accounting_connection(uuid,uuid)":
    "a legal entity's name, an outside company's name and the login name of the staff member who connected it (a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)":
    "a legal entity's name, when its company is out of the sign-in's reach",
  "tenant_guard.read_accounting_doorway(uuid,uuid)": "a legal entity's name",
  "tenant_guard.read_field_accounts_doorway(uuid,uuid)":
    "a legal entity's name",
  "tenant_guard.read_field_support_assignments(uuid,uuid)":
    "the names finance staff gave support assignments, for finance staff and administrators only, and legal entities' names",
  "tenant_guard.read_own_support_accounts(uuid)":
    "legal entities' names and currencies of the caller's own support accounts, and the names of givers the caller may see, which issue-1153/recorded-support.realstack covers; no worker's name",
  "tenant_guard.read_field_account_publication(uuid)": "legal entities' names",
  "tenant_guard.read_field_account_cycles(uuid,uuid,text,bigint)":
    "legal entities' names, sums, ids of gifts and the login name of the finance staff member who closed a cycle; one who is also a protected worker shows by public alias, which issue-1148/support-cycle-guard.realstack covers",
  "tenant_guard.read_field_account_close(uuid,uuid,text,bigint,uuid)":
    "the names finance staff gave support assignments, for finance staff only, sums, and who closed the cycle; one who is also a protected worker shows by public alias, which issue-1148/support-cycle-guard.realstack covers",
  "tenant_guard.close_field_account_cycle(uuid,uuid,text,bigint,text,uuid,uuid)":
    "a number, a day and a state",
  "tenant_guard.choose_field_account_cadence(uuid,text,bigint,uuid,uuid)":
    "a number",
  "tenant_guard.read_field_account_integrity(uuid,text,uuid)":
    "legal entities' names, the names finance staff gave support assignments, for finance staff only, days, counts, ids of gifts and whether Asym or staff repaired a problem, never which person",
  "tenant_guard.repair_field_account_integrity_case(uuid,uuid,bigint,uuid,uuid)":
    "a number and why nothing was added",
  "tenant_guard.create_field_support_assignment(uuid,uuid,text,text,bigint,boolean,uuid,uuid)":
    "ids and a currency, never the name it was given",
  "tenant_guard.set_field_support_source(uuid,uuid,uuid,jsonb,uuid,uuid)":
    "ids and a number",
  "tenant_guard.read_expense_program(uuid,uuid)":
    "legal entities' names and the login names of the finance staff who can review expenses; one who is also a protected worker shows by public alias, which issue-1184/expense-program-rights.realstack covers",
  "tenant_guard.save_expense_program(uuid,uuid,bigint,text,date,uuid,text,text,uuid,uuid)":
    "a state, a number and a day",
  "tenant_guard.read_own_expenses(uuid,uuid,boolean)":
    "the caller's own expenses, legal entities' names and the names finance staff gave support assignments; no name of anyone else",
  "tenant_guard.save_expense_claim(uuid,uuid,bigint,uuid,date,text,text,text,bigint,boolean,uuid,uuid)":
    "an id and a number",
  "tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)":
    "ids and a number",
  "tenant_guard.close_expense_draft(uuid,uuid,bigint,uuid,uuid)":
    "an id and a number",
  "tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)":
    "an id, a number and the decision",
  "tenant_guard.record_expense_card_payment(uuid,uuid,uuid,bigint,text,bigint,uuid,uuid)":
    "an id, a number and the decision",
  "tenant_guard.prepare_reimbursement_package(uuid,uuid,uuid[],uuid,uuid)":
    "an id",
  "tenant_guard.release_reimbursement_package(uuid,uuid,text,text,date,text,uuid,uuid)":
    "an id",
  "tenant_guard.record_reimbursement_payment(uuid,text,uuid,jsonb,bigint,date,text,uuid,uuid)":
    "an id and an amount",
  "tenant_guard.read_accounting_placed_gifts(uuid,uuid,uuid,boolean,integer)":
    "organization funds' names and words, and the login name of the staff member who took a payment in, changed a split or decided (a protected member by their public name, AL-2687 FR-124); for a gift toward a missionary it leaves out the fund's name, the words and the reason, which issue-3702/placed-gifts-page.realstack covers",
  "tenant_guard.read_accounting_donor_terms(uuid,uuid)":
    "organization funds' names and words, and the login name of the staff member who decided; it leaves out the name, words and reason of a missionary's fund, which issue-3702/donor-terms.realstack covers",
  "tenant_guard.set_missionary_gift_statement(uuid,uuid,text,integer,text)":
    "a version, or a refusal that names nobody, when the words hold a withheld name; issue-2681/al695-missionary-statement.realstack covers it",
  "tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)":
    "accounting policy versions and the login name of the staff member who confirmed each (develop, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.sealed_care_case(uuid,uuid,integer)":
    "the worker's id, and the login names of the care staff on the case and of the authors of its notes, as every care note names its author",
  "tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)":
    "the login names of the care staff who opened or changed the case",
  "tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)":
    "an id; it stores the login name of who added the file",
  "tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)":
    "the names of the files of a sealed case, as the care staff on it added them, and the login names of who added them",
  "tenant_guard.open_sealed_care_file(uuid,uuid)":
    "the name of one file of a sealed case, for the care staff who can open it",
  "tenant_guard.sealed_care_intake(uuid,uuid,integer)":
    "a sealed conversation as its sender and Support wrote it, and the login names of the staff member who handed it over and of the care staff who can open it",
  "tenant_guard.sealed_care_intakes(uuid,boolean,timestamp with time zone,uuid)":
    "the name and address the sender of a sealed conversation gave, for the care staff who receive it",
  "tenant_guard.sealed_care_receiving(uuid)":
    "the login names of the care staff who can receive conversations from Support and of who chose them",
  "tenant_guard.sealed_care_people(uuid,uuid)":
    "the login names of the care staff a lead can add to the case",
  "tenant_guard.sealed_care_reviews(uuid)":
    "the login name of the care staff member who used emergency access",
  "tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)":
    "an id and a number; it stores the login name of the note's author",
  "tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)":
    "the names administrators gave agents, and the login name of the staff member who owns each; staff who manage members only (AL-2310, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.make_agent(uuid,uuid,text,text[],timestamp with time zone)":
    "ids, rights and the name the caller just gave the agent; it stores no person's name",
  "tenant_guard.set_agent_rights(uuid,uuid,text[],timestamp with time zone,timestamp with time zone)":
    "ids and rights; its audit row carries the agent's name",
  "tenant_guard.stop_agent(uuid,uuid,text)":
    "ids, a time and a cause; its audit row carries the agent's name",
  "tenant_guard.start_agent_connection(uuid,uuid,text,text,text,text,text[],text)":
    "ids, a program's address and name, and the names of the organization's Legal Entities",
  "tenant_guard.check_agent_client(uuid,uuid,text)":
    "the name a program gives itself",
  "tenant_guard.allow_agent_connection(uuid,uuid,uuid,uuid,text[],bytea)":
    "a program's address and a time; its audit row carries the agent's name",
  "tenant_guard.refuse_agent_connection(uuid,uuid)": "a program's address",
  "tenant_guard.end_agent_connection(uuid,uuid)": "an id, a time and a cause",
  "tenant_guard.end_program_connections(uuid,text)": "two numbers",
  "tenant_guard.stop_all_agents(uuid,text)":
    "a number; the audit rows carry the agents' names",
  "tenant_guard.list_agent_connections(uuid,uuid)":
    "programs' names, and the login name of the staff member who allowed each; staff who manage members only (AL-2898, a protected member by their public name, AL-2687 FR-124)",
  "tenant_guard.set_account_brand(uuid,text)": "the organization's brand name",
  "tenant_guard.tenant_site_settings(uuid)": "the organization's brand name",
  "tenant_guard.tenant_site_settings_v2(uuid)": "the organization's brand name",
  "public.update_own_profile(uuid,jsonb,jsonb)": "the caller's own profile",
  "public.update_donor_portal_profile(uuid,jsonb,jsonb)":
    "ids and the caller's own photo",
  "public.donor_own_receipt_file_download(uuid)":
    "a receipt file's state, storage key and digests",
  "public.donor_own_receipt_file_projections(uuid[])": "receipt files' states",
  "public.donor_own_receipt_file_states(uuid[])": "receipt files' states",
  "public.staff_receipt_file_projection(uuid)":
    "a receipt file's state, storage key and digests",
  "public.staff_receipt_delivery_states(uuid[],boolean)":
    "receipt deliveries' states",
  "tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)": "ids",
  "tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text)":
    "ids and the security level",
  "tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)":
    "ids and the security level",
  "tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)":
    "ids and the invitation",
  "tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)":
    "ids and the security level",
  "tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)":
    "ids, the security level and do_not_publish",
  "tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text,boolean)":
    "ids, the security level and do_not_publish",
  "public.worker_alias_warnings()":
    "assignment ids and the kinds of source, never a name",
  "tenant_guard.create_crm_household(uuid,uuid,jsonb)":
    "household id, state or refusal with member ids",
  "tenant_guard.update_crm_household(uuid,uuid,jsonb)":
    "outcome, refusal code and proposed head id",
  "tenant_guard.add_crm_household_member(uuid,uuid,uuid,text,boolean,boolean,timestamp with time zone)":
    "outcome, refusal code and ids only",
  "tenant_guard.end_crm_household_member(uuid,uuid,timestamp with time zone)":
    "outcome, refusal code and whether the head was cleared",
  "tenant_guard.create_crm_organization(uuid,uuid,jsonb)":
    "organization id, state or refusal",
  "tenant_guard.update_crm_organization(uuid,uuid,jsonb)":
    "outcome or refusal code only",
  "tenant_guard.add_crm_organization_contact(uuid,uuid,uuid,timestamp with time zone)":
    "outcome, refusal code and ids only",
  "tenant_guard.end_crm_organization_contact(uuid,uuid,timestamp with time zone)":
    "outcome or refusal code only",
  "tenant_guard.set_crm_party_kind(uuid,uuid[],text,text)":
    "outcomes and codes for the supplied party ids",
  "tenant_guard.scan_crm_duplicates_now(uuid,integer)":
    "only counts, work left or a busy response",
  "tenant_guard.create_crm_person(uuid,uuid,jsonb)":
    "an outcome or a refusal's code, the new person's id and whether they are still there",
  "tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamp with time zone,uuid,text)":
    "ids and the receipt's eligibility and number",
  "tenant_guard.correct_posted_gift(uuid,uuid,integer,uuid,text,jsonb,text,boolean)":
    "an id and a status",
  "tenant_guard.decide_contribution_change_request(uuid,uuid,text,text,boolean)":
    "an id and a status",
  "tenant_guard.request_receipt_resend(uuid,uuid,uuid,uuid,text,text,jsonb)":
    "ids and delivery states",
  "tenant_guard.request_receipt_resends(uuid,text,jsonb,text,text,jsonb,jsonb,jsonb)":
    "ids, counts and delivery states",
  "tenant_guard.request_site_publish(uuid,uuid,uuid,uuid,text,text,uuid,uuid,uuid[],uuid[],uuid,timestamp with time zone,text,text,uuid[],uuid[],text[],text[],jsonb,jsonb,timestamp with time zone,uuid,text,uuid,uuid)":
    "ids, the page path and the resolved reach",
  "tenant_guard.resolve_gift_hold(uuid,uuid,text)":
    "ids and a recheck of the giver's name",
  "tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)":
    "an id and an outcome",
  "private.posted_gift_line_targets":
    "the stored designation, readable by postgres alone; the readers that serve it project it first (posted_gift_current_lines and the posted-line pages, swept here)",
} satisfies Record<string, string>;

const SWEPT_THROUGH_A_COMMAND = {
  "private.posted_change_effect(uuid,uuid,text,jsonb)":
    "says what the donor will see of a correction; reached through public.preview_posted_gift_change as staff:finance in the same test",
  "tenant_guard.preview_posted_gift_change(uuid,uuid,integer,text,jsonb,uuid)":
    "the command behind public.preview_posted_gift_change, asked as staff:finance in the same test",
  "public.preview_posted_gift_change(uuid,integer,text,jsonb,uuid)":
    "asked as staff:finance before each correction in the same test",
  "private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)":
    "writes the corrected receipt facts; reached through public.apply_posted_gift_item as staff:finance in its own test below",
  "private.posted_gift_change_history(uuid,uuid)":
    "shows the correction that command recorded; reached through public.read_contribution_change_approvals as staff:finance in the same test",
} satisfies Record<string, string>;

const CENSUS_SQL = `
  with recursive fn as (
    select p.oid, n.nspname, p.proname, p.prorettype,
           pg_catalog.regexp_replace(p.prosrc, '--[^\\n]*', '', 'g') as src,
           pg_catalog.has_function_privilege('anon', p.oid, 'execute')
             or pg_catalog.has_function_privilege('authenticated', p.oid, 'execute')
             or (p.prosrc ~ '\\mbegin_agent_command\\M'
                 and pg_catalog.has_function_privilege('service_role', p.oid, 'execute')) as request,
           ty.typcategory not in ('B', 'N', 'D')
             and p.prorettype <> all (array['void', 'trigger', 'uuid', 'uuid[]']::regtype[]) as carries_text
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      join pg_catalog.pg_type ty on ty.oid = p.prorettype
     where n.nspname in ('public', 'private', 'tenant_guard', 'authz')
       and p.prokind = 'f'
  ), reach (root, oid) as (
    select oid, oid from fn where request and carries_text
    union
    select r.root, callee.oid
      from reach r
      join fn caller on caller.oid = r.oid
     cross join lateral pg_catalog.regexp_matches(caller.src, '\\m(public|private|tenant_guard|authz)\\.([a-z0-9_]+)\\s*\\(', 'g') as called
      join fn callee on callee.nspname = called[1] and callee.proname = called[2] and not callee.request
  )
  select r.root::regprocedure::text as sig
    from reach r
    join fn on fn.oid = r.oid
   where fn.src ~* '(worker_public_name|donor_worker_label|donor_fund_label|receipt_worker_label|post_author_public_name|worker_published_name|safe_receipt_designation|donor_worker_designation)'
      or fn.src ~* '\\m(display_name|full_name|first_name|last_name|legal_name|public_alias)\\M'
      or (fn.src ~* '\\mfunds\\M' and fn.src ~* '\\mname\\M')
      or fn.src ~* '(to_jsonb?|row_to_json)\\s*\\(\\s*([a-z_]+)\\s*\\).*\\m(parties|party_restricted|profiles|ministry_profile_revisions|funds)\\s+(as\\s+)?\\2\\M'
      or fn.prorettype in (select c.reltype from pg_catalog.pg_class c
                            where c.oid = any (array['public.parties', 'private.party_restricted', 'public.profiles', 'public.ministry_profile_revisions', 'public.funds']::regclass[]))
  union
  select p.oid::regprocedure::text
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private', 'tenant_guard', 'authz')
     and p.prokind = 'f'
     and pg_catalog.pg_get_function_result(p.oid) <> 'trigger'
     and (pg_catalog.pg_get_functiondef(p.oid) ~ '(worker_public_name|donor_worker_label|receipt_worker_label|post_author_public_name|worker_published_name|safe_receipt_designation|donor_worker_designation)'
       or (pg_catalog.pg_get_functiondef(p.oid) ~* '(missionar|worker|ministry_assignment|parties|profiles)'
           and exists (select 1 from unnest(p.proargnames) with ordinality as u(a, i)
                        where p.proargmodes[i] in ('o', 't', 'b') and a ~* '(name|label|designation)')))
  union
  select c.oid::regclass::text
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'private', 'tenant_guard', 'authz')
     and c.relkind in ('v', 'm')
     and pg_catalog.pg_get_viewdef(c.oid) ~* '(missionar|worker|ministry_assignment|parties|profiles)'
     and exists (select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and a.attname ~* '(name|label|designation)')
   order by 1`;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-17 and FR-38: every database reader that names a worker masks a restricted or high-risk worker for the callers it serves (D-411; plan WP5 'one name projection', WP14 'no query open to a donor, a missionary, an anonymous caller or staff without clearance returns a restricted worker's legal name')",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const self: Record<string, string> = {};
    const queryAs = asRole(db, self);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(sweepFixtureSql(ids));

      for (const org of ORGS) {
        const o = ids[org];
        await db.query(
          "update public.parties set party_kind='person',party_kind_source='staff' where id=$1 and party_kind is null",
          [o.donorParty],
        );
        await db.query(
          `insert into public.crm_relationships (tenant_id,from_party_id,to_party_id,relationship_type_id,relationship_role,staff_from)
          select t.tenant_id,$2,w.party_id,t.id,'field_leader',false from public.crm_relationship_types t
          join public.missionaries w on w.tenant_id=t.tenant_id
          where t.tenant_id=$1 and t.key='reports_to'`,
          [o.tenant, o.donorParty],
        );
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1::uuid)", [o.tenant]);

        for (const sql of intakeSql(o)) {
          await db.query(sql);
        }

        await db.query("reset role");
        await db.query("select set_config('app.current_tenant_id', '', true)");

        const staged = await db.query(
          "select id from public.staged_gifts where donation_id = $1::uuid",
          [o.stagedDonation],
        );

        stagedGift[org] = readText(readColumn(staged.rows[0], "id"));

        for (const sql of [
          ...recurringSql(o),
          ...commentSql(o),
          ...supportAgentSql(org, o),
          ...booksSql(o),
          ...supportSql(o),
        ]) {
          await db.query(sql);
        }

        for (const user of [
          o.donorUser,
          ...STAFF_ROLES.map((r) => o.staff[r].user),
          ...loginsOf(org),
        ]) {
          self[user] = user;
        }

        for (const role of STAFF_ROLES) {
          const r = await db.query(
            "select authz.assignment_capabilities($1::uuid) as caps",
            [o.staff[role].membership],
          );

          capabilities[o.staff[role].membership] = readStrings(
            readColumn(r.rows[0], "caps"),
          );
        }
      }

      await db.query("set constraints all immediate");
      await db.query("set constraints all deferred");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const callerOf = (
      org: Org,
      who: Exclude<Who, { kind: "owner" } | { kind: "tenant_guard" }>,
    ) => {
      const o = ids[org];

      const signedIn = (user: string, membership: string) => ({
        role: "authenticated",
        caller: {
          sub: user,
          headers: {
            "x-asym-tenant": o.tenant,
            "x-asym-assignment": membership,
          },
        },
      });

      if (who.kind === "donor") {
        return signedIn(o.donorUser, o.donorMembership);
      }

      if (who.kind === "worker") {
        return signedIn(
          o.workers[who.level].user,
          o.workers[who.level].membership,
        );
      }

      if (who.kind === "staff") {
        return signedIn(o.staff[who.role].user, o.staff[who.role].membership);
      }

      return { role: "service_role", caller: {} };
    };

    const label = (who: Who) => {
      if (who.kind === "worker") {
        return `${who.level} worker`;
      }

      return who.kind === "staff" ? `staff:${who.role}` : who.kind;
    };

    const failureOf = (error: unknown) => {
      const code = isObject(error) && "code" in error ? error.code : undefined;

      const message =
        isObject(error) && "message" in error ? error.message : undefined;

      return {
        code: code === null || code === undefined ? "?" : readText(code),
        message:
          message === null || message === undefined
            ? String(error)
            : readText(message),
      };
    };

    const direct = async (org: Org, call: Call) => {
      await db.query("savepoint sweep_direct");

      try {
        if (call.who.kind === "tenant_guard") {
          await db.query("set local role tenant_guard");
          await db.query("select tenant_guard.enter($1::uuid)", [
            ids[org].tenant,
          ]);
        }

        const r = await db.query(call.sql);

        return { code: null, message: "", text: JSON.stringify(r.rows) };
      } catch (error) {
        return { ...failureOf(error), text: "[]" };
      } finally {
        await db.query("rollback to savepoint sweep_direct");
      }
    };

    const run = async (org: Org, call: Call) => {
      const { who } = call;

      if (who.kind === "owner" || who.kind === "tenant_guard") {
        return await direct(org, call);
      }

      const { role, caller } = callerOf(org, who);
      const r = await queryAs(role, caller, call.sql);

      return { code: r.code, message: r.message, text: JSON.stringify(r.rows) };
    };

    const forbiddenFor = (org: Org, audience: Audience) => {
      const masked = LEVELS.filter((l) => names(org, l).masked).map((l) =>
        names(org, l),
      );

      return [
        ...ORGS.flatMap((o) =>
          LEVELS.flatMap((l) => words(names(o, l).legal)),
        ).map((word) => [word, "a legal name"]),
        ...LEVELS.flatMap((l) => everyWord(names(other(org), l))).map(
          (word) => [word, "the other organization's worker"],
        ),
        ...(audience === "public"
          ? masked.flatMap((n) =>
              maskedWords(n).map((word) => [
                word,
                "a restricted or high-risk worker's non-public name",
              ]),
            )
          : []),
        ...(audience === "staff_directory"
          ? masked.flatMap((n) =>
              loginWords(n).map((word) => [
                word,
                "a restricted or high-risk worker's login name",
              ]),
            )
          : []),
      ];
    };

    const problemsOf = async (reader: string, spec: Reader) => {
      const problems: string[] = [];

      if (
        !ORGS.some((org) =>
          spec.calls(org).some((call) => call.shows.length > 0),
        )
      ) {
        problems.push(
          `${reader}: no caller is expected to see a name, so the sweep would prove nothing for it`,
        );
      }

      for (const org of ORGS) {
        const theirs = other(org);

        const calls = [
          ...spec.calls(org).map((call) => ({
            call,
            forbidden: forbiddenFor(org, spec.audience),
            cross: false,
          })),
          ...(spec.cross?.(org, theirs) ?? []).map((call) => ({
            call,
            forbidden: [
              ...forbiddenFor(org, spec.audience),
              ...LEVELS.flatMap((l) => everyWord(names(theirs, l))).map(
                (word) => [word, "the other organization's worker"],
              ),
            ],
            cross: true,
          })),
        ];

        for (const { call, forbidden, cross } of calls) {
          const ran = await run(org, call);
          let text = ran.text;

          if (spec.showsStoredFundNames && !cross) {
            for (const level of LEVELS) {
              text = text.replaceAll(names(org, level).fund, "");
            }
          }

          const out = { ...ran, text };
          const where = `${reader} · org ${org} · ${label(call.who)}${cross ? ` · given org ${theirs}'s ids` : ""}`;

          if (call.shows.length > 0 && out.code !== null) {
            problems.push(`${where}: refused (${out.code} ${out.message})`);
          }

          for (const [word, why] of forbidden) {
            if (word && out.text.includes(word)) {
              problems.push(`${where}: shows ${word} (${why})`);
            }
          }

          for (const name of call.shows) {
            if (!out.text.includes(name)) {
              problems.push(`${where}: does not show ${name}`);
            }
          }
        }
      }

      return problems;
    };

    const extra = (audience: Audience) => {
      if (audience === "public") {
        return ", no restricted or high-risk worker's staff, login, designation or fund name";
      }

      return audience === "staff_directory"
        ? ", no restricted or high-risk worker's login name"
        : "";
    };

    it.each(
      Object.entries(READERS).map(
        ([reader, spec]): [string, Audience, string, Reader] => [
          reader,
          spec.audience,
          extra(spec.audience),
          spec,
        ],
      ),
    )(
      "%s, %s audience, called as every role it serves in both organizations: no legal name, no other organization's worker%s, and the public name where the rule shows a name",
      async (reader, _audience, _extra, spec) => {
        await expect(problemsOf(reader, spec)).resolves.toEqual([]);
      },
    );

    const monthlyFundLabels = async (org: Org, reader: string) => {
      const { role, caller } = callerOf(org, DONOR);

      const r = await queryAs(
        role,
        caller,
        `select line ->> 'line_id' as id, line ->> 'label' as label
           from jsonb_array_elements(${reader}(${t(org)}, 50)) as gift,
                jsonb_array_elements(gift -> 'lines') as line`,
      );

      expect(r.code, r.message).toBeNull();

      const labels = new Map(
        r.rows.map((row) => [
          readText(readColumn(row, "id")),
          readText(readColumn(row, "label")),
        ]),
      );

      return {
        organization: labels.get(ids[org].recurringOrganizationLine),
        workers: LEVELS.map((l) => labels.get(w(org, l).recurringFundLine)),
      };
    };

    const donorFundLabels = async (org: Org) => {
      const r = await db.query(
        `select public.donor_fund_label(f) as label
           from unnest($1::uuid[]) with ordinality as asked (id, n)
           join public.funds f on f.tenant_id = $2::uuid and f.id = asked.id
          order by asked.n`,
        [LEVELS.map((l) => w(org, l).fund), ids[org].tenant],
      );

      return r.rows.map((row) => readText(readColumn(row, "label")));
    };

    it.each([
      "public.donor_recurring_commitments",
      "public.donor_live_recurring_commitments",
    ])(
      "%s labels a monthly line to a worker's fund by the worker's public name, as public.donor_fund_label does, to a do-not-publish worker's fund 'Missionary support', and to an organization's fund by that fund's name",
      async (reader) => {
        for (const org of ORGS) {
          const organization = organizationFundName(org);

          await expect(donorFundLabels(org)).resolves.toEqual(publicNames(org));
          await expect(monthlyFundLabels(org, reader)).resolves.toEqual({
            organization,
            workers: publicNames(org),
          });

          await db.query("savepoint sweep_do_not_publish");

          try {
            await db.query(
              "update public.parties set do_not_publish = true where id = any($1::uuid[])",
              [LEVELS.map((l) => w(org, l).party)],
            );

            const withheld = LEVELS.map(() => "Missionary support");

            await expect(donorFundLabels(org)).resolves.toEqual(withheld);
            await expect(monthlyFundLabels(org, reader)).resolves.toEqual({
              organization,
              workers: withheld,
            });
          } finally {
            await db.query("rollback to savepoint sweep_do_not_publish");
          }
        }
      },
    );

    const correct = async (
      org: Org,
      level: Level,
      action: CorrectionAction,
    ): Promise<{
      failure: string | null;
      count: number;
      texts: Record<string, string>;
    }> => {
      const o = ids[org];
      const finance = o.staff.finance;
      const gift = randomUUID();
      const line = randomUUID();

      const proposal =
        action === "fund_correction"
          ? { fundId: w(org, level).fund, lineId: line }
          : { designation: names(org, level).designation, lineId: line };

      await db.query("savepoint sweep_correction");

      try {
        await db.query(correctionSql(o, level, gift, line).join(";\n"));

        const session = await fixtureSessionId(
          db,
          "authenticated",
          finance.user,
          o.tenant,
        );

        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: session,
              sub: finance.user,
              role: "authenticated",
            }),
            JSON.stringify({
              "x-asym-tenant": o.tenant,
              "x-asym-assignment": finance.membership,
            }),
          ],
        );

        const previews = await db.query(
          "select public.preview_posted_gift_change($1::uuid, 0, $2, $3::jsonb, null) as preview",
          [gift, action, JSON.stringify(proposal)],
        );

        await db.query(
          "select public.apply_posted_gift_item($1::uuid, gen_random_uuid(), $2, $3::jsonb, 0, 'sweep correction', true)",
          [gift, action, JSON.stringify(proposal)],
        );

        const changes = await db.query(
          "select public.read_contribution_change_approvals($1::uuid, false) -> 'history' as history",
          [gift],
        );

        await db.query("reset role");

        const facts = await db.query(
          "select lines_snapshot from public.gift_receipt_facts where tenant_id = $1::uuid and posted_gift_id = $2::uuid and facts_version = 2",
          [o.tenant, gift],
        );

        return {
          failure: null,
          count: facts.rows.length,
          texts: {
            "receipt facts": JSON.stringify(facts.rows),
            "change history": JSON.stringify(changes.rows),
            "preview for the donor": JSON.stringify(previews.rows),
          },
        };
      } catch (error) {
        const failure = failureOf(error);

        return {
          failure: `${failure.code} ${failure.message}`,
          count: 0,
          texts: {},
        };
      } finally {
        await db.query("rollback to savepoint sweep_correction");
      }
    };

    const correctionProblems = async () => {
      const problems: string[] = [];

      for (const org of ORGS) {
        for (const level of LEVELS) {
          for (const action of CORRECTIONS) {
            const out = await correct(org, level, action);
            const where = `private.write_posted_correction · org ${org} · ${level} worker · ${action} by staff:finance`;

            const shows =
              action === "fund_correction"
                ? [names(org, level).publicName]
                : [labelOf(org, level)];

            if (out.failure !== null) {
              problems.push(`${where}: refused (${out.failure})`);
            } else if (out.count !== 1) {
              problems.push(
                `${where}: wrote ${out.count} corrected receipt facts, not 1`,
              );
            }

            for (const [place, text] of Object.entries(out.texts)) {
              for (const [word, why] of forbiddenFor(org, "public")) {
                if (word && text.includes(word)) {
                  problems.push(`${where}: ${place} shows ${word} (${why})`);
                }
              }

              for (const name of shows) {
                if (!text.includes(name)) {
                  problems.push(`${where}: ${place} does not show ${name}`);
                }
              }
            }
          }
        }
      }

      return problems;
    };

    it("keeps donor moves and their profile fields private to the database operator", async () => {
      const commands = [
        "donor_move_site",
        "finish_donor_reservations",
        "donor_move_plan",
        "lock_donor_move",
        "prepare_donor_move",
        "record_donor_move",
        "change_moving_login",
        "transfer_donor_rights",
        "move_donor_account",
        "move_donor_account_back",
      ];

      const answer = await db.query(
        `SELECT proname FROM pg_proc WHERE pronamespace='private'::regnamespace AND proname=ANY($1::text[])
           AND proowner='postgres'::regrole AND NOT EXISTS (
             SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role','tenant_guard']) AS r
             WHERE has_function_privilege(r,oid,'execute'))`,
        [commands],
      );

      expect(
        answer.rows
          .map((row) => readText(readColumn(row, "proname")))
          .toSorted(),
      ).toEqual(commands.toSorted());
    });

    it("private.write_posted_correction, public audience, reached through public.apply_posted_gift_item as staff:finance in both organizations: the receipt facts a designation correction and a fund transfer write, the change history finance then reads, and the preview finance reads before confirming, show the public name, no legal name, no other organization's worker, no restricted or high-risk worker's staff, login, designation or fund name", async () => {
      await expect(correctionProblems()).resolves.toEqual([]);
    });

    it(`the census: every function that calls a worker-name projection, and every function or view that returns a name, label or designation column and reads workers, is swept or named, as is every function a signed-in or anonymous caller or an agent can run that returns text and reads a person's or a fund's name, itself or in a function it calls; not called for lack of a fixture: ${Object.keys(NOT_CALLED).join(", ")}`, async () => {
      await db.query("savepoint sweep_census");

      try {
        await db.query("set local search_path = ''");

        const found = (await db.query(CENSUS_SQL)).rows.map((row) =>
          readText(readColumn(row, "sig")),
        );

        const known = [
          ...Object.keys(READERS),
          ...Object.keys(NOT_CALLED),
          ...Object.keys(SERVES_NO_WORKER_NAME),
          ...Object.keys(SWEPT_THROUGH_A_COMMAND),
        ];

        const gone = await db.query(
          "select s from unnest($1::text[]) as s where to_regprocedure(s) is null and to_regclass(s) is null order by 1",
          [known],
        );

        expect(
          found.filter((sig) => !known.includes(sig)),
          "readers the sweep does not know: add each to READERS, NOT_CALLED or SERVES_NO_WORKER_NAME",
        ).toEqual([]);
        expect(
          gone.rows.map((row) => readText(readColumn(row, "s"))),
          "names the sweep lists that the catalog no longer has",
        ).toEqual([]);
      } finally {
        await db.query("rollback to savepoint sweep_census");
      }
    });
  },
);
