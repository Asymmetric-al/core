# Vendored ReUI components

This folder holds ReUI registry components vendored into `@asym/ui`. ReUI is
the shadcn-compatible registry at <https://reui.io>. Treat each file as
upstream output that has been adapted once to Core's `base-maia` contract.
Do not restyle these files in place. Compose around them instead.

## `data-grid/`

| Field              | Value                                                                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registry item      | `@reui/data-grid` (base-maia build)                                                                                                                                                                               |
| Retrieved with     | `bunx --bun shadcn@4.22.1 add @reui/data-grid --dry-run --view <file>` from `packages/ui`                                                                                                                         |
| Engine             | TanStack Table v9 (`@tanstack/react-table`, already a `packages/ui` dependency; nothing new installed)                                                                                                            |
| Files vendored     | `data-grid`, `data-grid-i18n`, `data-grid-table`, `data-grid-table-virtual`, `data-grid-pagination`, `data-grid-column-header`, `data-grid-column-filter`, `data-grid-column-visibility`, `data-grid-scroll-area` |
| Files not vendored | Row and column drag-and-drop (`data-grid-table-dnd*`, which need `@dnd-kit`) and cell selection, because no Core surface needs them                                                                               |
| Reference example  | `c-data-grid-22` (a CRUD admin grid in a Card), as composed by `components/data-grid-panel`                                                                                                                       |

### Local adaptations

These are the only intentional differences from the registry output.
Everything else is Prettier and ESLint `--fix` import ordering.

1. **Imports.** The registry aliases were rewritten to package-relative paths:
   - `cn` → `@asym/ui/lib/utils`
   - `@/components/shadcn/*` → `../../shadcn/*`
   - `@/components/reui/badge` → `../../shadcn/badge`
   - `@/components/reui/data-grid/*` → `./*`
2. **Semantic tokens instead of palette colours** (design-system lint
   `shadcn/no-raw-colors`):
   - `amber-500` → `warning`
   - `green-500` → `success`
   - `var(--color-amber-500)` → `var(--warning)`
   - `var(--color-green-500)` → `var(--success)`
   - The `rgba(...)` row shadows → `color-mix(in_oklab,var(--foreground)_3%|6%,transparent)`
3. **Static class strings.** The pagination button classes were made static
   (`shadcn/require-static-classes`).
4. **Type hygiene.** Unused bindings were renamed or removed: `rowId: _rowId`,
   the unused `table` prop on the skeleton row, and the unused `<TData>`
   generics on `DataGridTableHeader` and `DataGridTable`.

5. **Base UI menu items.** The column visibility and header menus passed a
   Radix-era `onSelect={(event) => event.preventDefault()}` to
   `DropdownMenuCheckboxItem` to keep the menu open. Base UI has no
   `onSelect`, and its checkbox items already default to
   `closeOnClick={false}`, so the line was removed. The repository contract
   `tests/unit/packages/ui/base-ui-menu-item-handlers.test.ts` enforces this.

6. **Column filter slot.** The header menu rendered the optional `filter`
   control as a `DropdownMenuLabel` in a group of its own. A Base UI group
   label names a group of items, so a control there is not a label; it now
   sits in a padded `data-slot="data-grid-column-filter"` container. The
   contract `tests/unit/packages/ui/base-ui-overlay-consumers.test.ts`
   enforces label placement.

7. **Named column filter.** `DataGridColumnFilter`'s popover is a dialog
   with no name, and its search box was labelled only by a placeholder set
   to the filter title. The popover is now named "Filter by {title}", and
   the search box has an `aria-label` ("Search {title} options") with a
   "Search {title}…" placeholder.

8. **Real filter controls.** `DataGridColumnFilter` rendered each option and
   Clear as a `div role="button" tabIndex={0}` with its own Enter and Space
   handler. They are now the shared ghost `Button` (`type="button"`, options
   with `aria-pressed`), so the browser presses them with Enter and Space.
   `filterRowClassName` undoes the Button's geometry and ring to keep the
   menu-row look, and Clear moves focus to the search box before it
   unmounts. `tests/unit/packages/ui/data-grid-column-filter.test.tsx` covers
   it.

9. **One list after another.** Upstream remembers only the row count when it
   asks for more, so a new sort or filter with as many rows never loaded its
   next page, and the new list opened where the old one was scrolled to.
   `DataGridTableVirtual` takes two optional props for this:
   - `listKey` names the list whose rows are shown. While the old rows stay
     up for a new sort or filter, keep the old key. When it changes, the table
     scrolls to its first row. Do not use a React `key` for this: the clicked
     column header would lose keyboard focus.
   - `dataUpdatedAt` is the time of the last successful answer (TanStack
     Query's field of that name).

   `onFetchMore` is called once for each combination of the two, the row
   count and the last row's id. So Refresh allows another try even when it
   returns the same rows, and a failed page, which changes none of them, is
   not asked for in a loop. The table also waits while the rendered rows are
   still below the scroll position, as they are just after a jump to the top.
   It reports that jump with a `scroll` event of its own. The browser's comes a
   frame later, too late for a reader who scrolls straight back down.
   `tests/unit/packages/ui/data-grid-panel.test.tsx` covers it.

10. **Shared table headers.** When refreshing the grid, keep
    `DataGridTableColumnHeaders` shared between the standalone header and
    the regular table. The virtual table renders only the visible columns
    and keeps its own header.

### Lint exception

The files keep upstream's class-heavy styling, inline CSS variables and
`@tanstack/react-table` imports. A narrow, explicit exception in
`tooling/eslint-config/design-system-exceptions.mjs` allows this. It lists
the files, and the exact allowed arbitrary values, in
`tooling/eslint-config/reui-data-grid-exceptions.mjs`. If a refresh brings
in a new arbitrary value, the exception makes lint fail. Review the value
before you add it.

## `stepper` (kept in `../primitives/stepper.tsx`)

| Field         | Value                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------ |
| Registry item | `@reui/stepper` (free item, `base-maia` build)                                             |
| Reviewed with | `bunx --bun shadcn@latest view @reui/stepper` from `packages/ui`, 23 December 2026         |
| Engine        | Base UI `useRender` and `mergeProps` (already a `packages/ui` dependency; nothing new)     |
| Kept          | The round step marker, the title with text under it, and the arrow, Home and End key moves |

The component was rewritten for Core, so a refresh is a review, not a copy.
It differs from the registry output on purpose:

1. **Meaning.** A named `nav` with an ordered list of buttons and
   `aria-current="step"`, instead of `tablist` and `tab` roles that pointed at
   panel ids which may not exist. The panel parts are left out.
2. **State.** The caller gives each step its state and the words for it. The
   original counted a step as completed because its number was lower, which is
   wrong when a person goes back.
3. **Keys.** Steps have string keys, so a page can leave a step out, and two
   lists on one page do not share ids.
4. **Tab stop.** One Tab stop that is right in the server markup and stays when
   a step is added or taken away.
5. **A step that is not open.** `aria-disabled`, does nothing, and shows its
   reason in text beside it. It is never a link.
6. **Layout.** It stacks in a narrow container.

## How apps use the grid

Apps do not import from this folder directly, except for the column helpers
listed below. They use the Core composition at
`@asym/ui/components/data-grid-panel`. It provides:

- **`DataGridPanel`:** the Card shell, toolbar row, selection bar, error and
  empty states, mobile row list, virtual and paginated bodies, and row
  keyboard navigation.
- **Toolbar parts:** `DataGridSearch`, `DataGridViewOptions`,
  `DataGridViewToggle` (table or card view), `DataGridResetFilters` and
  `DataGridSelectionBar`.
- **`createDataGridSelectionColumn`:** a select-all header and one checkbox
  per row, named after its record.
- **`DataGridRowPrimary`:** the single named control for each row.
- **The engine boundary** `data-grid-engine.ts`: `useTable`, `filterFn_*`
  and the typed aliases bound to `dataGridFeatures`.

The column helpers apps may import from here are `DataGridColumnHeader`,
`DataGridColumnFilter` and `DataGridTableRowSelect(All)`. Tests live in
`tests/unit/packages/ui/data-grid-panel.test.tsx`.

## Refreshing from upstream

1. Stage the new registry output outside the repo, for example with
   `--dry-run --view`.
2. Diff the staged output against these files, and reapply the adaptations
   listed above.
3. Run `node tooling/eslint-config/lint.mjs components/reui/data-grid/*.tsx`
   from `packages/ui`, then the panel tests.
4. Check the CRM, Contributions and Web Studio grids in the browser. Their
   capture harness is `docs/qa/admin-workspaces-hillclimb/`.
