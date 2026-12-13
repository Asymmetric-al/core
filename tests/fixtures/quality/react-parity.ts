const gridSeed = (dependencies: string) => `import * as React from "react";

declare function useDataTableVirtualization(options: {
  count: number;
  scrollElementRef: React.RefObject<HTMLDivElement | null>;
}): { isEnabled: boolean; virtualItems: number[] };

export function DataGrid({ table }: { table: { getRowModel: () => { rows: string[] } } }) {
  const parentRef = React.useRef<HTMLDivElement>(null);
  const [selectedCells, setSelectedCells] = React.useState<number[]>([]);
  const { rows } = table.getRowModel();

  const { isEnabled, virtualItems } = useDataTableVirtualization({
    count: rows.length,
    scrollElementRef: parentRef,
  });

  const virtualRows = isEnabled ? virtualItems : rows.map((_, index) => index);

  const selectCell = React.useCallback((rowIndex: number) => {
    setSelectedCells([rowIndex]);
  }, ${dependencies});

  return <div ref={parentRef}><button type="button" onClick={() => selectCell(0)}>{virtualRows.length} {selectedCells.length}</button></div>;
}
`;

export const oneTimeReactCases: {
  rule: string;
  workspaces: string[];
  twin: string;
  violation?: string;
}[] = [
  {
    rule: "react/refs",
    workspaces: ["packages/ui", "packages/missionary"],
    twin: "export function Field({ value }: { value: number }) {\n  return <p>{value}</p>;\n}\n",
  },
  {
    rule: "react/purity",
    workspaces: ["packages/lib"],
    twin: "export function Clock({ now }: { now: number }) {\n  return <p>{now}</p>;\n}\n",
  },
  {
    rule: "react/preserve-manual-memoization",
    workspaces: ["packages/ui"],
    violation: gridSeed("[]"),
    twin: gridSeed("[setSelectedCells]"),
  },
  {
    rule: "react/use-memo",
    workspaces: ["packages/ui"],
    twin: 'import { useMemo } from "react";\n\nexport function Label({ text }: { text: string }) {\n  const upper = useMemo(() => text.toUpperCase(), [text]);\n\n  return <p>{upper}</p>;\n}\n',
  },
  {
    rule: "react/set-state-in-effect",
    workspaces: [
      "packages/ui",
      "packages/lib",
      "packages/auth",
      "packages/database",
      "tests",
    ],
    twin: "export function Loader({ ready }: { ready: boolean }) {\n  return <p>{String(ready)}</p>;\n}\n",
  },
  {
    rule: "react/immutability",
    workspaces: ["packages/ui", "tests"],
    twin: "export function Title(props: { title: string }) {\n  return <h1>{props.title}</h1>;\n}\n",
  },
  {
    rule: "react/exhaustive-deps",
    workspaces: ["tests"],
    twin: 'import { useEffect } from "react";\n\nexport function useTitle(value: string) {\n  useEffect(() => {\n    document.title = value;\n  }, [value]);\n}\n',
  },
  {
    rule: "react/static-components",
    workspaces: ["packages/database"],
    twin: "function Inner() {\n  return <p>inner</p>;\n}\n\nexport function Outer() {\n  return <Inner />;\n}\n",
  },
  {
    rule: "react/globals",
    workspaces: ["packages/database", "tests"],
    violation:
      "let renders = 0;\n\nexport function Counter() {\n  renders += 1;\n\n  return <p>{renders}</p>;\n}\n",
    twin: "export function Counter({ renders }: { renders: number }) {\n  return <p>{renders}</p>;\n}\n",
  },
];
