export type Cadence = "monthly" | "biweekly";

export interface Choice {
  readonly cadence: Cadence;
  readonly day: string;
}

interface Item {
  readonly account: string;
  readonly amount: number;
  readonly day: string;
}

const MS_A_DAY = 86_400_000;

const dateOf = (time: number) => new Date(time).toISOString().slice(0, 10);

export const plusDays = (day: string, days: number) =>
  dateOf(Date.parse(day) + days * MS_A_DAY);

const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

const nextMonth = (day: string) => monthOf(plusDays(monthOf(day), 31));

const total = (amounts: number[]) =>
  amounts.reduce((sum, amount) => sum + amount, 0);

export function supportCycles(
  from: string,
  accounts: readonly string[],
  choices: readonly Choice[],
) {
  const balance = new Map(accounts.map((account) => [account, 0]));
  let open: Item[] = [];
  let seen = 0;
  let captured = 0;
  let start = from;
  let number = 0;

  const cadenceFrom = (day: string) =>
    choices.findLast((choice) => choice.day < day)?.cadence ?? "monthly";

  return {
    moved(item: Item) {
      open.push(item);
      seen += 1;
    },
    live: () =>
      new Map(
        accounts.map((account) => [
          account,
          (balance.get(account) ?? 0) +
            total(
              open
                .filter((item) => item.account === account)
                .map(({ amount }) => amount),
            ),
        ]),
      ),
    stillOpen: () => open.length,
    close() {
      const end =
        cadenceFrom(start) === "biweekly"
          ? plusDays(start, 14)
          : nextMonth(start);

      const lines = accounts.map((account) => {
        const due = open.filter(
          (item) => item.account === account && item.day < end,
        );

        const late = due.filter(({ day }) => day < start);
        const opening = balance.get(account) ?? 0;
        const amounts = due.map(({ amount }) => amount);

        return {
          account,
          opening,
          increase: total(amounts.filter((amount) => amount > 0)),
          decrease: total(amounts.filter((amount) => amount < 0)),
          closing: opening + total(amounts),
          items: due.length,
          late: late.length,
          late_minor: total(late.map(({ amount }) => amount)),
        };
      });

      for (const { account, closing } of lines) {
        balance.set(account, closing);
      }

      number += 1;

      const closed = {
        number,
        start,
        end,
        month:
          monthOf(end) > start ? monthOf(plusDays(monthOf(end), -1)) : null,
        after: captured,
        upTo: seen,
        lines,
      };

      open = open.filter(({ day }) => day >= end);
      captured = seen;
      start = end;

      return closed;
    },
  };
}
