import { isInteger, readRow } from "../../../fixtures/pg-results";

function isPartnerCounts(row: ReturnType<typeof readRow>): row is {
  parties: number;
  donors: number;
  logs: number;
  links: number;
  memberships: number;
} {
  return (
    isInteger(row.parties) &&
    isInteger(row.donors) &&
    isInteger(row.logs) &&
    isInteger(row.links) &&
    isInteger(row.memberships)
  );
}

export function readPartnerCounts(value: unknown) {
  const row = readRow(value);

  if (!isPartnerCounts(row)) {
    throw new TypeError("Expected partner counts from PostgreSQL");
  }

  return row;
}

function isWorkerCounts(row: ReturnType<typeof readRow>): row is {
  parties: number;
  workers: number;
  identities: number;
  audits: number;
} {
  return (
    isInteger(row.parties) &&
    isInteger(row.workers) &&
    isInteger(row.identities) &&
    isInteger(row.audits)
  );
}

export function readWorkerCounts(value: unknown) {
  const row = readRow(value);

  if (!isWorkerCounts(row)) {
    throw new TypeError("Expected worker counts from PostgreSQL");
  }

  return row;
}

function isWorkspaceCounts(
  row: ReturnType<typeof readRow>,
): row is { donors: number; posts: number; logs: number } {
  return isInteger(row.donors) && isInteger(row.posts) && isInteger(row.logs);
}

export function readWorkspaceCounts(value: unknown) {
  const row = readRow(value);

  if (!isWorkspaceCounts(row)) {
    throw new TypeError("Expected workspace counts from PostgreSQL");
  }

  return row;
}

function isLinkCounts(
  row: ReturnType<typeof readRow>,
): row is { links: string; memberships: string } {
  return typeof row.links === "string" && typeof row.memberships === "string";
}

export function readLinkCounts(value: unknown) {
  const row = readRow(value);

  if (!isLinkCounts(row)) {
    throw new TypeError("Expected link counts from PostgreSQL");
  }

  return row;
}
