import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import type { OwnExpense } from "../../../../packages/api/src/field-accounts/expenses/claim-answer";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import { linkLogin, supportAssignment } from "../issue-1133/people-harness";
import {
  ZONE,
  claimantFor,
  claimRows,
  decide,
  decisionRows,
  expense,
  ownExpense,
  ownExpenses,
  send,
  sentExpense,
  sentExpenses,
  write,
  written,
} from "../issue-1184/expense-claim-harness";
import {
  dayIn,
  reviewerFor,
  save,
  setZone,
  turningOn,
} from "../issue-1184/expense-program-harness";
import {
  paymentRows,
  paying,
  prepared,
  record,
  reimbursementOf,
  reimbursements,
  release,
  releasing,
} from "../issue-1212/claim-payment-harness";
import { staff } from "../issue-2681/wp8a-rest2a-harness";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";

const ANOTHER_AMOUNT = 17_342;
const ON_THE_RECEIPT = 13_742;

const dollars = (minor: number) => (minor / 100).toFixed(2);

type Answer = { outcome: string; reason?: string; overpaidMinor?: number };

const answerOf = ({ outcome, reason, overpaidMinor }: Answer) =>
  [
    outcome,
    reason,
    overpaidMinor === undefined ? undefined : dollars(overpaidMinor),
  ]
    .filter(Boolean)
    .join(" ");

async function expensesAt(db: Client, { ours, neighbour }: SampleOrganization) {
  const finance = await staff(db, ours, "finance");
  await grantAllEntities(db, finance);
  await setZone(db, ours.entity, ZONE);
  const reviewer = await reviewerFor(db, ours);
  const x = await supportAssignment(db, { ...ours, finance }, "Clinic, Tirana");
  const org = { ...ours, finance, reviewer, x };
  const today = await dayIn(db, ZONE);
  await save(db, finance, turningOn(org, today));
  const claimant = await claimantFor(db, org);
  const neighbourFinance = await staff(db, neighbour, "finance");
  await grantAllEntities(db, neighbourFinance);

  return { ...org, today, claimant, neighbourFinance };
}

const told = (mine: OwnExpense | undefined) => {
  const { owedMinor = null, reimbursement } = mine?.sent?.decision ?? {};

  return owedMinor === null
    ? null
    : {
        owed: dollars(owedMinor),
        stage: reimbursement?.stage,
        recorded: dollars(reimbursement?.coveredMinor ?? 0),
      };
};

type ExpenseOrg = Awaited<ReturnType<typeof expensesAt>>;

async function checkCardPurchase(
  db: Client,
  org: ExpenseOrg,
  otherClaimId: string,
) {
  const other = await claimantFor(db, org);
  const { service } = fieldAccountsFor(db, org.reviewer);

  const declared = await write(
    db,
    other,
    expense(org, { paidByClaimant: false, amountMinor: 13_742 }),
  );

  const claimsBefore = (await ownExpenses(db, other)).expenses.length;

  const claimId = await written(
    db,
    other,
    expense(org, { amountMinor: 13_742 }),
  );

  await send(db, other, claimId, 1);
  const { submissionId } = await sentExpense(db, org.reviewer, claimId);

  const finding = {
    commandId: randomUUID(),
    submissionId,
    claimId,
    version: 1,
    paidBy: "organization_card",
    status: "posted",
    currency: "usd",
    amountMinor: 13_742,
  };

  const wrongPurchase = await service.disputeExpensePayer({
    ...finding,
    claimId: otherClaimId,
  });

  const foreign = await fieldAccountsFor(
    db,
    org.neighbourFinance,
  ).service.disputeExpensePayer(finding);

  const claimant = await fieldAccountsFor(
    db,
    other,
  ).service.disputeExpensePayer(finding);

  const answer = await service.disputeExpensePayer(finding);
  const replay = await service.disputeExpensePayer(finding);
  const approval = await decide(db, org.reviewer, submissionId);
  const own = await ownExpense(db, other, claimId);

  return {
    declared: answerOf(declared),
    claimsBefore,
    wrongPurchase: answerOf(wrongPurchase),
    foreign: answerOf(foreign),
    claimant: answerOf(claimant),
    answer: answerOf(answer),
    replay: answerOf(replay),
    approval: answerOf(approval),
    disposition: own?.sent?.decision?.disposition,
    owedMinor: own?.sent?.decision?.owedMinor,
    decisions: await decisionRows(db, org.tenant),
    otherClaimantCanRead:
      (await ownExpense(db, org.claimant, claimId)) !== undefined,
  };
}

async function run(db: Client, sample: SampleOrganization) {
  const org = await expensesAt(db, sample);
  const { claimant, reviewer, finance } = org;

  const mine = async (claimId: string) =>
    told(await ownExpense(db, claimant, claimId));

  const reviewed = async () =>
    (await sentExpenses(db, reviewer)).expenses.map(({ amountMinor }) =>
      dollars(amountMinor),
    );

  const confirmed = expense(org, {
    businessPurpose: "Clinic plumbing supplies",
    amountMinor: ON_THE_RECEIPT,
  });

  const claimId = await written(db, claimant, confirmed);

  const beforeSubmission = {
    replay: answerOf(await write(db, claimant, confirmed)),
    changedReplay: answerOf(
      await write(db, claimant, {
        ...confirmed,
        amountMinor: ANOTHER_AMOUNT,
      }),
    ),
    reviewerSees: await reviewed(),
    owed: await decisionRows(db, org.tenant),
  };

  const sent = answerOf(await send(db, claimant, claimId, 1));
  const current = await ownExpense(db, claimant, claimId);

  const onceSent = {
    claims: await claimRows(db, org.tenant),
    version: current?.version,
    claimantSees: current?.amountMinor,
    submitted: current?.sent?.amountMinor,
  };

  const reviewerSees = await reviewed();
  const { submissionId } = await sentExpense(db, reviewer, claimId);

  const claimantApproves = answerOf(await decide(db, claimant, submissionId));
  const colleague = await reviewerFor(db, org);
  await linkLogin(db, org.tenant, colleague.user, claimant.party);

  const claimantApprovesAsStaff = answerOf(
    await decide(db, colleague, submissionId),
  );

  const owedBeforeApproval = await decisionRows(db, org.tenant);
  const cardPurchase = await checkCardPurchase(db, org, claimId);
  const reviewerApproves = answerOf(await decide(db, reviewer, submissionId));

  const reviewerApprovesAgain = answerOf(
    await decide(db, reviewer, submissionId),
  );

  const onceApproved = await mine(claimId);
  const { amounts } = await reimbursements(db, finance, "ready");
  const owed = amounts.find((amount) => amount.claimId === claimId);

  if (!owed) {
    throw new Error("Finance cannot find the approved claim");
  }

  const { amountId } = owed;
  const before = await storedRows(db, [org.tenant]);

  const packageId = await prepared(db, org, [amountId]);
  const whilePrepared = await mine(claimId);

  const handsOver = async () =>
    answerOf(await release(db, finance, releasing(org, packageId)));

  const handedOver = [await handsOver(), await handsOver()];
  const onceHandedOver = await mine(claimId);

  const pays = async (reference: string) =>
    answerOf(
      await record(
        db,
        finance,
        paying(org, { [amountId]: ON_THE_RECEIPT }, { reference }),
      ),
    );

  const payments = [
    await pays("Transfer 1"),
    await pays("Transfer 1"),
    await pays("Transfer 2"),
  ];

  const { section, stage, owedMinor, coveredMinor, overpaidMinor, records } =
    await reimbursementOf(db, finance, amountId);

  const after = await storedRows(db, [org.tenant]);

  const changed = Object.keys(after)
    .filter((table) => after[table] !== before[table])
    .toSorted();

  const neighbourReads = answerOf(
    await fieldAccountsFor(db, org.neighbourFinance).service.listReimbursements(
      { section: "recorded" },
    ),
  );

  return {
    beforeSubmission,
    sent,
    onceSent,
    reviewerSees,
    claimantApproves,
    claimantApprovesAsStaff,
    owedBeforeApproval,
    cardPurchase,
    reviewerApproves,
    reviewerApprovesAgain,
    onceApproved,
    whilePrepared,
    handedOver,
    onceHandedOver,
    payments,
    decisions: await decisionRows(db, org.tenant),
    paymentRows: await paymentRows(db, org.tenant),
    financeSees: {
      readyCount: amounts.length,
      correctPayee: owed.payeeId === claimant.party,
      currency: owed.currency,
      occurrences: records.map(({ kind, amountMinor }) => ({
        kind,
        amountMinor,
      })),
      section,
      stage,
      owed: dollars(owedMinor),
      recorded: dollars(coveredMinor),
      overpaid: dollars(overpaidMinor),
      payments: records.length,
    },
    claimantSees: await mine(claimId),
    neighbourReads,
    paymentsWriteIn: changed,
  };
}

const owing = (stage: string) => ({ owed: "137.42", stage, recorded: "0.00" });

tellStory({
  title: "an expense of 137.42 that is sent, approved and paid once",
  expected: {
    beforeSubmission: {
      replay: "exact_replay",
      changedReplay: "semantic_conflict command_reused",
      reviewerSees: [],
      owed: [0, 0, 0],
    },
    sent: "applied",
    onceSent: {
      claims: [1, 1, 1, 1, 0],
      version: 1,
      claimantSees: 13_742,
      submitted: 13_742,
    },
    reviewerSees: ["137.42"],
    claimantApproves: "not_permitted_or_not_found",
    claimantApprovesAsStaff: "blocked own_expense",
    owedBeforeApproval: [0, 0, 0],
    cardPurchase: {
      declared: "invalid",
      claimsBefore: 0,
      wrongPurchase: "not_permitted_or_not_found",
      foreign: "not_permitted_or_not_found",
      claimant: "not_permitted_or_not_found",
      answer: "applied",
      replay: "exact_replay",
      approval: "stale",
      disposition: "rejected",
      owedMinor: null,
      decisions: [1, 0, 0],
      otherClaimantCanRead: false,
    },
    reviewerApproves: "applied",
    reviewerApprovesAgain: "stale",
    onceApproved: owing("ready"),
    whilePrepared: owing("ready"),
    handedOver: ["applied", "stale"],
    onceHandedOver: owing("waiting"),
    payments: [
      "applied",
      "blocked already_recorded",
      "blocked more_than_owed 137.42",
    ],
    decisions: [2, 1, 1],
    paymentRows: [1, 1, 1, 1, 1, 1],
    financeSees: {
      readyCount: 1,
      correctPayee: true,
      currency: "usd",
      occurrences: [{ kind: "payment", amountMinor: 13_742 }],
      section: "recorded",
      stage: "recorded",
      owed: "137.42",
      recorded: "137.42",
      overpaid: "0.00",
      payments: 1,
    },
    claimantSees: { owed: "137.42", stage: "recorded", recorded: "137.42" },
    neighbourReads: "not_permitted_or_not_found",
    paymentsWriteIn: [
      "private.external_payment_occurrences",
      "private.reimbursement_execution_claims",
      "private.reimbursement_handoff_coverage",
      "private.reimbursement_package_items",
      "private.reimbursement_packages",
      "private.reimbursement_payment_coverage",
      "public.audit_logs",
    ],
  },
  run,
  fault: "the claimant's amount is lost and 173.42 is saved",
  plant: async (db) => {
    await db.query(`
      create function private.planted_amount() returns trigger
      language plpgsql security invoker set search_path = '' as $$
      begin
        new.amount_minor := ${ANOTHER_AMOUNT};
        return new;
      end $$;
      create trigger aa_planted_amount before insert on private.expense_claim_versions
        for each row when (new.business_purpose = 'Clinic plumbing supplies')
        execute function private.planted_amount()`);
  },
  expectedWithFault: {
    onceSent: { claimantSees: 17_342, submitted: 17_342 },
    reviewerSees: ["173.42"],
    onceApproved: { owed: "173.42" },
    payments: [
      "applied",
      "blocked already_recorded",
      "blocked more_than_owed 101.42",
    ],
    financeSees: {
      section: "waiting",
      stage: "partly_paid",
      owed: "173.42",
      recorded: "137.42",
    },
    claimantSees: { owed: "173.42", stage: "partly_paid", recorded: "137.42" },
  },
});
