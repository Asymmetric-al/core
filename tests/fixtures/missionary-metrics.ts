type Gift = {
  amountCents: number;
  date: string;
  donorId: string | null;
  status: string | null;
};

function middle(cents: number[]) {
  const sorted = cents.toSorted((a, b) => a - b);
  const upper = sorted[Math.floor(sorted.length / 2)] ?? null;
  const lower = sorted[Math.ceil(sorted.length / 2) - 1] ?? null;

  return upper === null || lower === null
    ? null
    : Math.round((lower + upper) / 2);
}

export function givingLastYear(gifts: readonly Gift[], now: Date) {
  const between = (from: number, to: number) => {
    const start = new Date(now.getFullYear(), now.getMonth() + from, 1);
    const end = new Date(now.getFullYear(), now.getMonth() + to, 1);

    return gifts.filter(
      ({ date, status }) =>
        status === "completed" &&
        new Date(date) >= start &&
        new Date(date) < end,
    );
  };

  const partners = (given: readonly Gift[]) =>
    new Set(given.flatMap(({ donorId }) => donorId ?? []));

  const last = between(-11, 1);
  const before = partners(between(-23, -11));
  const lately = partners(last);

  return {
    giftCount: last.length,
    medianGiftCents: middle(last.map(({ amountCents }) => amountCents)),
    priorPartners: before.size,
    retainedPartners: [...before].filter((id) => lately.has(id)).length,
  };
}

export function metricsPath(missionaryId: string) {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");

  return `/api/missionaries/${missionaryId}/metrics?months=25&month=${now.getFullYear()}-${month}`;
}
