export interface Told {
  of: "refund" | "dispute";
  name: number;
  status:
    | "succeeded"
    | "failed"
    | "needs_response"
    | "won"
    | "lost"
    | "prevented";
  cents: number;
  monthsBack: number;
  day: number;
}

export interface DisputeHistory {
  kind: "income" | "conditional";
  lines: number[];
  told: Told[];
}

export function numbersFrom(seed: number) {
  let state = seed;

  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;

    return state % below;
  };
}

const LINES = [[10_000], [6000, 4000], [3333, 3334, 3333], [9999, 1]];

const NEXT = {
  needs_response: ["won", "lost", "prevented", "lost", "prevented"],
  lost: ["won"],
  prevented: ["needs_response", "lost", "needs_response", "lost", "won"],
  won: [],
} as const;

export const STEPS_IN_TURN = [
  "called_off, lost",
  "called_off, opened",
  "called_off, won",
  "lost, lost_more",
  "lost, won_after_loss",
  "lost_more, lost_more",
  "lost_more, won_after_loss",
  "opened, called_off",
  "opened, lost",
  "opened, won",
];

type Standing = keyof typeof NEXT;

const isStanding = (status: Told["status"]): status is Standing =>
  Object.hasOwn(NEXT, status);

export function madeDisputes(count: number, seed = 5): DisputeHistory[] {
  const pick = numbersFrom(seed);

  return Array.from({ length: count }, (_, place) => {
    const lines = LINES[place % LINES.length] ?? [10_000];
    const total = lines.reduce((sum, cents) => sum + cents, 0);
    const told: Told[] = [];
    const last = new Map<number, Told>();
    let refundable = total;

    for (let made = 0; made < 4 + pick(4); made += 1) {
      const when = { monthsBack: 1 + pick(3), day: 12 + pick(12) };

      const open = [...last.values()].filter(
        ({ status }) => status !== "failed" && status !== "won",
      );

      const calledOff = open.find(({ status }) => status === "prevented");

      const again =
        calledOff && pick(4) > 0 ? calledOff : open[pick(open.length + 2)];

      let next: Told | null = null;

      if (again?.of === "refund") {
        next = { ...again, ...when, status: "failed" };
      } else if (again && isStanding(again.status)) {
        const ways = NEXT[again.status];
        const status = ways[pick(ways.length)];
        next = status ? { ...again, ...when, status } : null;
      } else if (pick(3) === 0 && refundable >= 100) {
        next = {
          of: "refund",
          name: told.length,
          status: "succeeded",
          cents: 1 + pick(Math.floor(refundable / 2)),
          ...when,
        };
        refundable -= next.cents;
      } else {
        next = {
          of: "dispute",
          name: told.length,
          status: pick(6) === 0 ? "lost" : "needs_response",
          cents: 1 + pick(total + 2000),
          ...when,
        };
        refundable = Math.max(refundable - next.cents, 0);
      }

      if (next) {
        told.push(next);
        last.set(next.name, next);
      }
    }

    return { kind: pick(3) === 0 ? "conditional" : "income", lines, told };
  });
}

export function madeLateTakes(count: number, seed = 11): DisputeHistory[] {
  const pick = numbersFrom(seed);

  return Array.from({ length: count }, (_, place) => {
    const lines = LINES[place % LINES.length] ?? [10_000];
    const total = lines.reduce((sum, cents) => sum + cents, 0);
    const when = () => ({ monthsBack: 1 + pick(3), day: 12 + pick(12) });

    const refunds = [0, 1].map((name): Told => ({
      of: "refund",
      name,
      status: "succeeded",
      cents: 1 + pick(Math.floor(total / 2) - 1),
      ...when(),
    }));

    const dispute = (status: Told["status"]): Told => ({
      of: "dispute",
      name: refunds.length,
      status,
      cents: total,
      ...when(),
    });

    return {
      kind: place % 3 === 2 ? "conditional" : "income",
      lines,
      told: [
        ...refunds,
        ...(place % 2 === 0 ? [dispute("needs_response")] : []),
        dispute("lost"),
        ...refunds.map((refund): Told => ({
          ...refund,
          status: "failed",
          ...when(),
        })),
        ...(place % 4 < 2 ? [dispute("won")] : []),
      ],
    };
  });
}
