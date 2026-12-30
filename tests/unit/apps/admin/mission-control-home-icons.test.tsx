import { readFileSync } from "node:fs";

import { DATA_TOOLS_DESTINATION } from "@asym/config/data-tools";
import { tiles } from "@asym/config/tiles";
import { MCProvider } from "@asym/lib/mission-control/context";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, expect, test } from "vitest";

import { getIcon } from "../../../../apps/admin/features/mission-control/components/icon-map";
import { TileCard } from "../../../../apps/admin/features/mission-control/components/tiles/tile-card";
import { icons } from "../../../../apps/admin/node_modules/lucide-react";
import { importClosure } from "../../helpers/import-closure";

test("Home and its local dependencies avoid the dynamic Lucide catalog", () => {
  const files = importClosure(
    [
      "apps/admin/features/mission-control/components/tiles/mission-control-home.tsx",
    ],
    () => true,
  );

  expect(
    files.filter((file) =>
      readFileSync(file, "utf-8").includes("lucide-react/dynamicIconImports"),
    ),
  ).toEqual([]);
});

test("every configured module and shortcut resolves to its Lucide glyph", () => {
  const expected = new Map(Object.entries(icons));
  expected.set("BarChart3", icons.ChartColumn);
  expected.set("CheckSquare", icons.SquareCheckBig);
  expected.set("HelpCircle", icons.CircleQuestionMark);

  for (const tile of [...tiles, DATA_TOOLS_DESTINATION.tile]) {
    expect(getIcon(tile.icon), tile.title).toBe(expected.get(tile.icon));

    for (const action of tile.quickActions) {
      if (!action.icon) {
        continue;
      }

      expect(getIcon(action.icon), action.label).toBe(
        expected.get(action.icon),
      );
    }
  }
});

test("unknown Home icons fall back to Settings", () => {
  expect(getIcon("UnknownModule")).toBe(icons.Settings);
});

test("renders the module and shortcut glyphs in the first Home render", () => {
  const support = tiles.find((tile) => tile.id === "support");
  assert.isDefined(support);

  const html = renderToStaticMarkup(
    <MCProvider>
      <ul>
        <TileCard tile={support} />
        <TileCard tile={DATA_TOOLS_DESTINATION.tile} />
      </ul>
    </MCProvider>,
  );

  expect(html).not.toContain('data-slot="skeleton"');

  for (const Icon of [
    icons.CircleQuestionMark,
    icons.ChartColumn,
    icons.Database,
  ]) {
    expect(html).toContain(renderToStaticMarkup(<Icon aria-hidden="true" />));
  }
});
