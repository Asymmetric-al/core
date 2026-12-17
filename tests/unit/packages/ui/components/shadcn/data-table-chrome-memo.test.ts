import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, describe, expect, it } from "vitest";

import {
  areChromeTablePropsInterchangeable,
  areDataTableChromeActionsEqual,
} from "../../../../../../packages/ui/components/shadcn/data-table/data-table-chrome-memo";

import {
  dataTableFeatures,
  useTable,
} from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";
import type {
  ColumnDef,
  Table,
} from "../../../../../../packages/ui/components/shadcn/data-table/tanstack";

type Person = { id: string; name: string };

function makeTable(options: {
  data: Person[];
  columns: ColumnDef<Person>[];
  pageCount?: number;
  rowCount?: number;
}) {
  const tables: Table<Person>[] = [];

  function TableFixture() {
    const table = useTable({ features: dataTableFeatures, ...options });
    tables.push(table);

    return null;
  }

  renderToStaticMarkup(createElement(TableFixture));
  const [table] = tables;
  assert.isDefined(table);

  return table;
}

describe("areChromeTablePropsInterchangeable", () => {
  it("treats fresh wrappers as interchangeable when atoms and option inputs match", () => {
    const data: Person[] = [];
    const columnDefs = [{ id: "name" }];

    const previous = makeTable({
      columns: columnDefs,
      data,
      pageCount: 2,
      rowCount: 10,
    });

    const next = { ...previous, options: { ...previous.options } };

    expect(areChromeTablePropsInterchangeable(previous, next)).toBe(true);
  });

  it("returns false when columns change without a new atoms map", () => {
    const data: Person[] = [];
    const previous = makeTable({ columns: [{ id: "name" }], data });

    const next = {
      ...previous,
      options: { ...previous.options, columns: [{ id: "email" }] },
    };

    expect(areChromeTablePropsInterchangeable(previous, next)).toBe(false);
  });
});

describe("areDataTableChromeActionsEqual", () => {
  it("compares action contents instead of array identity", () => {
    const onClick = () => {};
    const previous = [{ label: "Archive", onClick }];
    const next = [{ label: "Archive", onClick }];

    expect(areDataTableChromeActionsEqual(previous, next)).toBe(true);
  });

  it("returns false when action handlers differ", () => {
    const previous = [{ label: "Archive", onClick: () => {} }];
    const next = [{ label: "Archive", onClick: () => {} }];

    expect(areDataTableChromeActionsEqual(previous, next)).toBe(false);
  });

  it("returns false when hideOnMobile differs", () => {
    const onClick = () => {};
    const previous = [{ label: "Archive", onClick, hideOnMobile: true }];
    const next = [{ label: "Archive", onClick, hideOnMobile: false }];

    expect(areDataTableChromeActionsEqual(previous, next)).toBe(false);
  });
});
