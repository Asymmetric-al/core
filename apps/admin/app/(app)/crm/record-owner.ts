import { z } from "zod";

import type { CrmDonorDetailResponse, CrmGridRow } from "@asym/database/types";

export type CrmOwnerRead = {
  source: "grid" | "detail";
  updatedAt: string | null;
  ownerAssignmentId: string | null;
  assignedMissionaryName: string | null;
};

const timestamp = z.iso.datetime({ offset: true });

function fraction(value: string) {
  return value.match(/\.(\d+)/)?.[1]?.replace(/0+$/, "") ?? "";
}

function isNewer(candidate: string | null, baseline: string | null) {
  if (
    !candidate ||
    !baseline ||
    !timestamp.safeParse(candidate).success ||
    !timestamp.safeParse(baseline).success
  ) {
    return false;
  }

  const delta = Date.parse(candidate) - Date.parse(baseline);

  return delta === 0 ? fraction(candidate) > fraction(baseline) : delta > 0;
}

export function gridOwnerRead(row: CrmGridRow): CrmOwnerRead {
  return {
    source: "grid",
    updatedAt: row.updatedAt,
    ownerAssignmentId: row.ownerAssignmentId ?? null,
    assignedMissionaryName: row.assignedMissionaryName,
  };
}

export function resolveCrmOwnerRead(
  row: CrmGridRow | undefined,
  donor: CrmDonorDetailResponse["donor"] | undefined,
  previous: CrmOwnerRead | undefined,
): CrmOwnerRead | undefined {
  let owner = row ? gridOwnerRead(row) : previous;

  if (row && previous && isNewer(previous.updatedAt, row.updatedAt)) {
    owner = previous;
  }

  if (
    donor &&
    (!owner ||
      isNewer(donor.updatedAt, owner.updatedAt) ||
      (owner.source === "detail" &&
        (owner.updatedAt === donor.updatedAt ||
          !timestamp.safeParse(owner.updatedAt).success)))
  ) {
    return {
      source: "detail",
      updatedAt: donor.updatedAt,
      ownerAssignmentId: donor.ownerAssignmentId ?? null,
      assignedMissionaryName: donor.missionaryName ?? null,
    };
  }

  return owner;
}
