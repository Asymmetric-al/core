/**
 * #2708: sorts the select sweep's failures against known-defects.ts. Pure, so
 * the matching rules are unit-tested without a stack.
 */
import type { KnownSelectDefect } from "./known-defects";
import type { SelectSite } from "./select-inventory";
import type { SessionReadSelect } from "./session-read-selects";

export type ResolvedSelectSite = SelectSite & { table: string; select: string };

/** One distinct select (all its call sites) that PostgREST refused. */
export type SelectFailure = {
  sites: [ResolvedSelectSite, ...ResolvedSelectSite[]];
  code: string;
  message: string;
  details: string;
};

export type FailureTriage = {
  /** Failures no entry explains: the sweep fails on these. */
  unexpected: SelectFailure[];
  /** Failures explained by exactly one entry: reported, not failed. */
  known: { entry: KnownSelectDefect; failure: SelectFailure }[];
  /** Entries no failure matches any more: their fix landed; delete them. */
  stale: KnownSelectDefect[];
  /** Entries matching more than one distinct select: too broad, a failure. */
  ambiguous: { entry: KnownSelectDefect; failures: SelectFailure[] }[];
};

export const compactSelect = (select: string) =>
  select.replaceAll(/\s+/g, " ").trim();

/**
 * An entry explains a failure when the file, table and PostgREST code agree,
 * PostgREST's message contains the entry's `message` fragment, and its `match`
 * text occurs in that select string or in the message. So a second, different
 * select in the same file is never covered by it, and neither is a different
 * failure of the same select.
 */
function matches(
  entry: KnownSelectDefect & { whole?: boolean },
  failure: SelectFailure,
): boolean {
  if (entry.code !== failure.code) {
    return false;
  }

  if (entry.match.trim() === "" || entry.message.trim() === "") {
    return false;
  }

  if (!failure.message.includes(entry.message)) {
    return false;
  }

  const site = failure.sites.find(
    (candidate) =>
      candidate.file === entry.file && candidate.table === entry.table,
  );

  if (!site) {
    return false;
  }

  const select = compactSelect(site.select ?? "");

  if (entry.whole) {
    return select === entry.match;
  }

  return select.includes(entry.match) || failure.message.includes(entry.match);
}

export function triageFailures(
  failures: readonly SelectFailure[],
  entries: readonly KnownSelectDefect[],
): FailureTriage {
  const triage: FailureTriage = {
    unexpected: [],
    known: [],
    stale: [],
    ambiguous: [],
  };

  const tooBroad = new Set<KnownSelectDefect>();

  for (const entry of entries) {
    const matched = failures.filter((failure) => matches(entry, failure));

    if (matched.length === 0) {
      triage.stale.push(entry);
    }

    if (matched.length > 1) {
      tooBroad.add(entry);
      triage.ambiguous.push({ entry, failures: matched });
    }
  }

  for (const failure of failures) {
    const explaining = entries.filter((entry) => matches(entry, failure));

    if (explaining.some((entry) => tooBroad.has(entry))) {
      continue;
    }

    const [entry] = explaining;

    if (entry && explaining.length === 1) {
      triage.known.push({ entry, failure });
    } else {
      triage.unexpected.push(failure);
    }
  }

  return triage;
}

export type SelectProbeError = Omit<SelectFailure, "sites">;

export async function verifySessionSelects(
  serviceFailures: readonly SelectFailure[],
  entries: readonly SessionReadSelect[],
  runAsUser: (site: ResolvedSelectSite) => Promise<SelectProbeError | null>,
) {
  const triage = triageFailures(
    serviceFailures,
    entries.map((e) => ({
      ...e,
      code: "42501",
      message: "permission denied",
      defect: e.reason,
    })),
  );

  const failures = [...triage.unexpected];
  const verified: SelectFailure["sites"][] = [];

  for (const { failure } of triage.known) {
    const error = await runAsUser(failure.sites[0]);

    if (error) {
      failures.push({ sites: failure.sites, ...error });
    } else {
      verified.push(failure.sites);
    }
  }

  return {
    failures,
    verified,
    stale: triage.stale,
    ambiguous: triage.ambiguous,
  };
}
