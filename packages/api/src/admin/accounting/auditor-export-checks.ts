import { createHash } from "node:crypto";

import { AUDITOR_EXPORT_FAULTS } from "./auditor-export-answer";
import { figureKey, restrictedAt } from "./auditor-export-book";

import type { AuditorExportFault } from "./auditor-export-answer";
import type { YearPages } from "./auditor-export-files";
import type {
  EntryRow,
  ExportedYear,
  HeldFigure,
  LineRow,
  StartFigure,
} from "./auditor-export-rows";

interface Sides {
  debits: number;
  credits: number;
}

const WITH = "with_donor_restrictions";

function sums() {
  const held = new Map<string, Sides>();

  return {
    held,
    add(key: string, { debits, credits }: Sides) {
      const sides = held.get(key) ?? { debits: 0, credits: 0 };
      held.set(key, {
        debits: sides.debits + debits,
        credits: sides.credits + credits,
      });
    },
  };
}

type Sums = ReturnType<typeof sums>;

const balanced = ({ held }: Sums) =>
  [...held.values()].every(({ debits, credits }) => debits === credits);

function agree(one: Sums, other: Sums) {
  const nothing = { debits: 0, credits: 0 };

  return [...new Set([...one.held.keys(), ...other.held.keys()])].every(
    (key) => {
      const left = one.held.get(key) ?? nothing;
      const right = other.held.get(key) ?? nothing;

      return left.debits === right.debits && left.credits === right.credits;
    },
  );
}

const sidesOf = ({ debit, credit }: LineRow): Sides => ({
  debits: debit ?? 0,
  credits: credit ?? 0,
});

function entriesInLines() {
  const seen = createHash("sha256");
  let open = { id: "", debits: 0, credits: 0 };
  const funds = sums();
  let everyFund = true;
  let equal = true;

  const settle = () => {
    if (open.id !== "") {
      seen.update(`${open.id} ${open.debits}\n`);
      equal &&= open.debits === open.credits;
      everyFund &&= balanced(funds);
      funds.held.clear();
    }
  };

  return {
    add(line: LineRow) {
      const { debits, credits } = sidesOf(line);

      if (line.entry_id !== open.id) {
        settle();
        open = { id: line.entry_id, debits: 0, credits: 0 };
      }

      funds.add(line.fund_id, { debits, credits });
      open = {
        id: open.id,
        debits: open.debits + debits,
        credits: open.credits + credits,
      };
    },
    balancedFunds: () => everyFund,
    digest() {
      settle();

      return equal ? seen.digest("hex") : null;
    },
  };
}

async function* passing<Row>(
  pages: AsyncIterable<readonly Row[]>,
  see: (row: Row) => void,
) {
  for await (const rows of pages) {
    for (const row of rows) {
      see(row);
    }

    yield rows;
  }
}

function balancesOf<Figure extends StartFigure>(
  figures: readonly Figure[],
  balance: (figure: Figure) => number,
) {
  const held = sums();

  for (const figure of figures) {
    held.add(figureKey(figure), { debits: balance(figure), credits: 0 });
  }

  return held;
}

const endOf = ({ before, debits, credits }: HeldFigure) =>
  before + debits - credits;

function restrictedBy(year: ExportedYear) {
  const restrictions = sums();
  const netAssets = sums();

  for (const row of year.restrictions) {
    restrictions.add(row.fund_id, { debits: restrictedAt(row), credits: 0 });
  }

  for (const figure of year.figures) {
    if (figure.donor_restriction === WITH) {
      netAssets.add(figure.fund_id, {
        debits: figure.credits - figure.debits - figure.before,
        credits: 0,
      });
    }
  }

  return { restrictions, netAssets };
}

export function bookChecks(
  year: ExportedYear,
  nextYear: readonly StartFigure[],
) {
  const said = createHash("sha256");
  const entries = entriesInLines();
  const lines = sums();
  const placed = sums();

  const seeEntry = ({ id, amount }: EntryRow) => {
    said.update(`${id} ${amount}\n`);
  };

  const seeLine = (line: LineRow) => {
    const sides = sidesOf(line);
    entries.add(line);
    lines.add(figureKey(line), sides);

    if (line.region !== null) {
      placed.add(line.region, sides);
    }
  };

  function passed(): Record<AuditorExportFault, boolean> {
    const figures = sums();
    const regions = sums();
    const { restrictions, netAssets } = restrictedBy(year);

    for (const figure of year.figures) {
      figures.add(figureKey(figure), figure);
    }

    for (const region of year.regions) {
      regions.add(region.region, {
        debits: region.debits - region.withheld_debits,
        credits: region.credits - region.withheld_credits,
      });
      regions.add("withheld", {
        debits: region.withheld_debits,
        credits: region.withheld_credits,
      });
    }

    const entriesMatch = entries.digest() === said.digest("hex");

    return {
      entries_differ: entriesMatch,
      lines_differ: agree(lines, figures),
      funds_unbalanced: entries.balancedFunds(),
      next_year_differs: agree(
        balancesOf(year.figures, endOf),
        balancesOf(nextYear, ({ before }) => before),
      ),
      restrictions_differ: agree(restrictions, netAssets),
      regions_differ: agree(placed, regions),
    };
  }

  return {
    watching: (pages: YearPages): YearPages => ({
      ...pages,
      entries: () => passing(pages.entries(), seeEntry),
      lines: () => passing(pages.lines(), seeLine),
    }),
    faults() {
      const answer = passed();

      return AUDITOR_EXPORT_FAULTS.filter((fault) => !answer[fault]);
    },
  };
}
