import type { fixtureIds } from "../issue-2675/harness";

type FixtureIds = ReturnType<typeof fixtureIds>;

type MembershipIds = FixtureIds & {
  TA: string;
  TB: string;
  UFC: string;
  UDON: string;
  mAdm: string;
  mB: string;
  mCare: string;
  mDev: string;
  mDonA: string;
  mDonB: string;
  mFin: string;
};

function isMembershipIds(ids: FixtureIds): ids is MembershipIds {
  return (
    typeof ids.TA === "string" &&
    typeof ids.TB === "string" &&
    typeof ids.UFC === "string" &&
    typeof ids.UDON === "string" &&
    typeof ids.mAdm === "string" &&
    typeof ids.mB === "string" &&
    typeof ids.mCare === "string" &&
    typeof ids.mDev === "string" &&
    typeof ids.mDonA === "string" &&
    typeof ids.mDonB === "string" &&
    typeof ids.mFin === "string"
  );
}

export function readMembershipIds(ids: FixtureIds) {
  if (!isMembershipIds(ids)) {
    throw new TypeError("Expected tenant, user and membership fixture IDs");
  }

  return ids;
}
