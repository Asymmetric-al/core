import { CATALOG, CLEAR, CODES, ROLES, RUNBOOK, failing } from "./catalog.mts";
import type { Code, Finding, Findings, Role } from "./catalog.mts";
import { makeRecovery, recoveryDue } from "./state.mts";
import type { Incident, State } from "./state.mts";

const HOUR = 3_600_000;
const UNCONFIRMED_AFTER = HOUR / 2;
const RETRY_AFTER = HOUR;

export type Addresses = Record<Role, string>;

type Change = "NEW" | "WORSE" | "STILL OPEN";

type Closing = "RECOVERED" | "NOT WATCHED NOW";

type Notice =
  | { change: Change; code: Code; incident: Incident }
  | { change: Closing; code: Code };

function lastFailure(state: State, role: Role, address: string) {
  const contact = state.contacts[role];

  if (contact?.address !== address || contact.failedAt === null) {
    return null;
  }

  return contact.deliveredAt === null || contact.failedAt >= contact.deliveredAt
    ? contact.failedAt
    : null;
}

function isResting(state: State, role: Role, address: string, now: Date) {
  const failedAt = lastFailure(state, role, address);

  return (
    failedAt !== null &&
    Math.abs(now.getTime() - Date.parse(failedAt)) < RETRY_AFTER
  );
}

export function contactFinding(
  state: State,
  role: Role,
  address: string,
  now: Date,
): Finding {
  const contact = state.contacts[role];

  const [oldest] = state.messages
    .filter(
      (message) =>
        message.role === role &&
        message.address === address &&
        now.getTime() - Date.parse(message.queuedAt) > UNCONFIRMED_AFTER,
    )
    .map(({ queuedAt }) => queuedAt)
    .sort();

  if (oldest !== undefined) {
    return failing(oldest);
  }

  if (contact?.address !== address) {
    return { state: "unknown" };
  }

  const failedAt = lastFailure(state, role, address);

  if (failedAt !== null) {
    return failing(failedAt);
  }

  return contact.deliveredAt === null ? { state: "unknown" } : CLEAR;
}

export const reachesSomebody = (
  state: State,
  addresses: Addresses,
  now: Date,
) =>
  ROLES.some(
    (role) =>
      contactFinding(state, role, addresses[role], now).state === "clear",
  );

function updated(
  earlier: Incident | undefined,
  finding: Exclude<Finding, { state: "clear" | "off" }>,
  now: Date,
): Incident {
  const base = earlier ?? {
    kind: finding.state,
    count: null,
    organizations: null,
    since: null,
    openedAt: now.toISOString(),
    told: {},
  };

  if (finding.state === "unknown") {
    return { ...base, clearOnce: false };
  }

  return {
    ...base,
    kind: "failing",
    count: finding.count,
    organizations: finding.organizations,
    since: finding.since,
    clearOnce: false,
  };
}

function changeFor(
  incident: Incident,
  role: Role,
  address: string,
  now: Date,
  remindAfterHours: number,
): Change | null {
  const told = incident.told[role];

  if (told?.address !== address) {
    return "NEW";
  }

  if (told.kind === "unknown" && incident.kind === "failing") {
    return "WORSE";
  }

  if (
    told.count !== null &&
    incident.count !== null &&
    incident.count >= told.count * 2
  ) {
    return "WORSE";
  }

  return now.getTime() - Date.parse(told.at) >= remindAfterHours * HOUR
    ? "STILL OPEN"
    : null;
}

const isWaiting = (
  state: State,
  role: Role,
  code: Code,
  queuedAt: string | null,
) =>
  state.messages.some(
    (message) =>
      message.role === role &&
      message.queuedAt === queuedAt &&
      message.codes.includes(code),
  );

export function decide(
  state: State,
  findings: Findings,
  {
    addresses,
    now,
    remindAfterHours,
  }: { addresses: Addresses; now: Date; remindAfterHours: number },
) {
  const incidents: State["incidents"] = {};
  const recoveries = { ...state.recoveries };
  const notices: Record<Role, Notice[]> = { responsible: [], backup: [] };

  const reachable = ROLES.filter(
    (role) => !isResting(state, role, addresses[role], now),
  );

  const tellClosed = (
    change: Closing,
    code: Code,
    incident: Incident | undefined,
  ) => {
    const owed = { ...recoveries[code] };

    for (const role of ROLES) {
      const address = addresses[role];
      const known = owed[role]?.address === address ? owed[role] : undefined;

      const pending = incident
        ? state.messages
            .filter(
              (message) =>
                message.role === role &&
                message.address === address &&
                message.queuedAt >= incident.openedAt &&
                message.codes.includes(code),
            )
            .map((message) => message.id)
        : [];

      const reached =
        incident?.reached?.[role] === address ||
        (incident?.told[role]?.address === address && pending.length === 0);

      if (reached) {
        owed[role] = makeRecovery(address, null, {
          awaiting: [...new Set([...(known?.awaiting ?? []), ...pending])],
          due: true,
        });
      } else if (pending.length > 0) {
        owed[role] = makeRecovery(address, known?.queuedAt ?? null, {
          awaiting: [...new Set([...(known?.awaiting ?? []), ...pending])],
          due: known ? recoveryDue(known) : false,
        });
      }

      const recovery = owed[role];

      if (
        recovery?.address === address &&
        recoveryDue(recovery) &&
        reachable.includes(role) &&
        !isWaiting(state, role, code, recovery.queuedAt)
      ) {
        notices[role].push({ change, code });
        owed[role] = makeRecovery(address, now.toISOString(), {
          awaiting: recovery.awaiting,
        });
      }
    }

    if (Object.keys(owed).length > 0) {
      recoveries[code] = owed;
    }
  };

  for (const code of CODES) {
    const finding = findings.get(code) ?? { state: "unknown" as const };
    const earlier = state.incidents[code];

    if (finding.state === "off") {
      tellClosed("NOT WATCHED NOW", code, earlier);

      continue;
    }

    if (finding.state === "clear") {
      if (earlier && !earlier.clearOnce) {
        incidents[code] = { ...earlier, clearOnce: true };
      } else {
        tellClosed("RECOVERED", code, earlier);
      }

      continue;
    }

    const incident = updated(earlier, finding, now);
    const told = { ...incident.told };

    for (const role of reachable) {
      const change = changeFor(
        incident,
        role,
        addresses[role],
        now,
        remindAfterHours,
      );

      if (change !== null) {
        notices[role].push({ change, code, incident });
        told[role] = {
          address: addresses[role],
          at: now.toISOString(),
          kind: incident.kind,
          count: incident.count,
        };
      }
    }

    incidents[code] = { ...incident, told };
  }

  return { incidents, recoveries, notices };
}

const several = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function facts({ kind, count, organizations, since }: Incident) {
  if (kind === "unknown") {
    return "This could not be checked. Treat it as a problem.";
  }

  return [
    ...(count === null ? [] : [several(count, "record")]),
    ...(organizations !== null && organizations > 0
      ? [`in ${several(organizations, "organization")}`]
      : []),
    ...(since === null ? [] : [`since ${since}`]),
  ].join(" ");
}

export function incidentLines(code: Code, incident: Incident) {
  const said = facts(incident);

  return [
    `${CATALOG[code].title} [${code}]`,
    ...(said === "" ? [] : [`  ${said}`]),
    `  Next: ${CATALOG[code].action}`,
  ];
}

export function render(
  environment: string,
  role: Role,
  notices: readonly Notice[],
  now: Date,
) {
  const over = notices.filter(
    ({ change }) => change === "RECOVERED" || change === "NOT WATCHED NOW",
  ).length;

  const open = notices.length - over;

  const subject = `[Core ${environment}] ${[
    ...(open > 0 ? [several(open, "problem")] : []),
    ...(over > 0 ? [`${over} closed`] : []),
  ].join(", ")}`;

  const text = [
    role === "responsible"
      ? "You are the responsible person for these alerts. The backup person gets them too."
      : "You are the backup person. Act when the responsible person does not.",
    `Checked at ${now.toISOString()}.`,
    ...notices.flatMap((notice) =>
      "incident" in notice
        ? [
            "",
            ...incidentLines(notice.code, notice.incident).map((line, index) =>
              index === 0 ? `${notice.change}: ${line}` : line,
            ),
          ]
        : [
            "",
            `${notice.change}: ${CATALOG[notice.code].title} [${notice.code}]`,
          ],
    ),
    "",
    `Runbook: ${RUNBOOK}, the section with the name in brackets.`,
  ].join("\n");

  return { subject, text, codes: notices.map(({ code }) => code) };
}
