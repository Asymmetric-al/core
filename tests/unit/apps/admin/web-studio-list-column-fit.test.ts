import { describe, expect, it } from "vitest";

import {
  chooseColumnFit,
  dropOptionalColumns,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/list-column-fit";

const PAGE_COLUMNS = [
  { id: "select", size: 44 },
  { id: "title", size: 152 },
  { id: "_status", size: 100 },
  { id: "slug", size: 152 },
  { id: "createdAt", size: 128 },
  { id: "updatedAt", size: 172 },
  { id: "_libraryFolder", size: 160 },
  { id: "_rowActions", size: 52 },
];

const FOLDER = new Set(["_libraryFolder"]);

const fitIn = (room: number | null, visibility: Record<string, boolean> = {}) =>
  chooseColumnFit({
    columns: PAGE_COLUMNS,
    optional: FOLDER,
    visibility,
    room,
  });

describe("which columns of the pages list fit beside the folders", () => {
  it.each([
    { place: "before the width is known", room: null, fit: "all" },
    { place: "at 1280 pixels with the folders closed", room: 998, fit: "all" },
    { place: "where only the folder is too much", room: 900, fit: "needed" },
    { place: "at 1280 pixels with the folders open", room: 742, fit: "tight" },
    { place: "where even narrow columns do not fit", room: 600, fit: "needed" },
  ])("chooses “$fit” $place", ({ room, fit }) => {
    expect(fitIn(room)).toBe(fit);
  });

  it("counts only the columns that are shown", () => {
    expect(fitIn(850)).toBe("needed");
    expect(fitIn(850, { slug: false })).toBe("all");
  });

  it("leaves the folder out, and narrows the address and the dates only where it is tight", () => {
    const widths = (isTight: boolean) =>
      dropOptionalColumns(PAGE_COLUMNS, FOLDER, isTight).map(
        ({ id, size }) => `${id} ${size}`,
      );

    expect(widths(false)).toEqual([
      "select 44",
      "title 152",
      "_status 100",
      "slug 152",
      "createdAt 128",
      "updatedAt 172",
      "_rowActions 52",
    ]);
    expect(widths(true)).toEqual([
      "select 44",
      "title 152",
      "_status 100",
      "slug 96",
      "createdAt 128",
      "updatedAt 128",
      "_rowActions 52",
    ]);
  });
});
