export interface Change {
  event: "refund" | "refund_returned";
  cents: number;
  of: number;
  monthsBack: number;
  day: number;
}

export interface History {
  kind: "income" | "conditional" | "agent";
  total: number;
  gone: number;
  changes: Change[];
}

function numbersFrom(seed: number) {
  let state = seed;

  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;

    return state % below;
  };
}

const KINDS = ["conditional", "agent", "conditional", "income"] as const;

export function madeHistories(count: number, seed = 428): History[] {
  const pick = numbersFrom(seed);

  return Array.from({ length: count }, (_, place) => {
    const kind = KINDS[place % KINDS.length] ?? "income";
    const total = 10_000;
    const gone = kind === "income" ? 0 : (2 + pick(6)) * 1000;
    const changes: Change[] = [];
    const standing = new Set<number>();
    let left = total;
    const wanted = 3 + pick(3);

    for (let made = 0; made < wanted; made += 1) {
      const when = { monthsBack: 1 + pick(3), day: 12 + pick(12) };
      const [failing] = [...standing].slice(pick(standing.size || 1));
      const refund = failing === undefined ? undefined : changes[failing];

      if (failing !== undefined && refund && (left < 1000 || pick(5) < 2)) {
        standing.delete(failing);
        left += refund.cents;
        changes.push({
          event: "refund_returned",
          cents: refund.cents,
          of: failing,
          ...when,
        });
      } else {
        const cents = Math.min(left, (1 + pick(6)) * 1000);
        standing.add(changes.length);
        left -= cents;
        changes.push({ event: "refund", cents, of: -1, ...when });
      }
    }

    return { kind, total, gone, changes };
  });
}

type Taken = readonly [owed: number, income: number];

export function bookedInGivingsOrder({ kind, total, gone, changes }: History) {
  let owed = kind === "income" ? 0 : total - gone;
  let income = 0;

  if (kind === "income") {
    income = total;
  } else if (kind === "conditional") {
    income = gone;
  }

  const booked = new Map<number, Taken>();

  const goesIn = ({ event, cents, of }: Change): Taken | null => {
    if (event === "refund_returned") {
      const [ofOwed, ofIncome] = booked.get(of) ?? [null, null];

      return ofOwed === null || ofIncome === null ? null : [-ofOwed, -ofIncome];
    }

    const fromOwed = Math.min(owed, cents);

    return cents - fromOwed > income ? null : [-fromOwed, fromOwed - cents];
  };

  for (;;) {
    const place = changes.findIndex(
      (change, at) => !booked.has(at) && goesIn(change) !== null,
    );

    const change = changes[place];
    const taken = change && goesIn(change);

    if (!taken) {
      break;
    }

    owed += taken[0];
    income += taken[1];
    booked.set(place, taken);
  }

  return [...booked]
    .map(([place, [fromOwed, fromIncome]]) =>
      JSON.stringify([changes[place]?.event, fromOwed + 0, fromIncome + 0]),
    )
    .toSorted((one, other) => one.localeCompare(other));
}
