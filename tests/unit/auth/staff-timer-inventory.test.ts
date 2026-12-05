import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

const reviewed = {
  "background transport": [
    "apps/admin/app/(app)/settings/eve/admin-memory-panel.tsx#EveAdminMemoryPanel refetchInterval",
    "apps/admin/app/(app)/settings/eve/approval-budget-panel.tsx#EveApprovalBudgetPanel refetchInterval",
    "apps/admin/app/(app)/settings/eve/engineering-monitors-panel.tsx#EveEngineeringMonitorsPanel refetchInterval",
    "apps/admin/app/(app)/settings/eve/launch-readiness-panel.tsx#EveLaunchReadinessPanel refetchInterval",
    "apps/admin/app/(app)/settings/eve/model-policy-panel.tsx#EveModelPolicyPanel refetchInterval",
    "apps/admin/app/(app)/settings/eve/notifications-panel.tsx#EveNotificationsPanel refetchInterval",
    "apps/admin/app/(app)/settings/eve/page-client.tsx#EveGovernancePage refetchInterval",
    "apps/missionary/app/donors/use-donors-page-view.tsx#useDonorsPageView useAskAgainWhile",
    "apps/missionary/app/feed/use-worker-feed-page-view.ts#useWorkerFeedPageView useAskAgainWhile",
    "packages/lib/hooks/use-ask-again-while.ts#useAskAgainWhile setInterval",
    "packages/lib/hooks/use-tasks.ts#useTasks useAskAgainWhile",
  ],
  "outside Core's staff proxy": [
    "apps/factory-console/src/components/console.tsx#Workspace refetchInterval",
    "apps/factory-console/src/components/data.ts#useChat refetchInterval",
    "apps/factory-console/src/components/data.ts#useConversation refetchInterval",
    "apps/factory-console/src/components/data.ts#useIssue refetchInterval",
    "apps/factory-console/src/components/data.ts#useLedger refetchInterval",
    "apps/factory-console/src/components/data.ts#usePerformance refetchInterval",
    "apps/factory-console/src/components/data.ts#useRun refetchInterval",
  ],
  "makes no request": [
    "apps/admin/app/(app)/care/directory/[id]/page-client.tsx#subscribe setInterval",
    "apps/admin/features/support-hub/lib/now.tsx#SupportNowProvider setInterval",
    "apps/admin/features/support-hub/lib/report-state.ts#subscribeToToday setInterval",
    "apps/factory-console/src/components/console.tsx#useClock setInterval",
    "packages/database/document-scope.tsx#BrowserSessionDocument setInterval",
    "packages/lib/hooks/use-time-ago.tsx#useNow setInterval",
  ],
};

function timerSites(file: string, source: string) {
  const sites: string[] = [];
  if (!/setInterval|useAskAgainWhile|refetchInterval/.test(source))
    return sites;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    let kind: string | undefined;
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.getText(tree)
        : node.expression.getText(tree);
      if (name === "setInterval" || name === "useAskAgainWhile") kind = name;
    } else if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      node.name.getText(tree).replace(/["'\[\]]/g, "") === "refetchInterval"
    ) {
      kind = "refetchInterval";
    }
    if (kind) {
      let owner = "<module>";
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (
          (ts.isFunctionDeclaration(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isFunctionExpression(parent)) &&
          parent.name
        ) {
          owner = parent.name.getText(tree);
          break;
        }
        if (
          ts.isVariableDeclaration(parent) &&
          parent.initializer &&
          (ts.isArrowFunction(parent.initializer) ||
            ts.isFunctionExpression(parent.initializer))
        ) {
          owner = parent.name.getText(tree);
          break;
        }
      }
      sites.push(file + "#" + owner + " " + kind);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return sites;
}

function sourceFiles(): string[] {
  return execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "apps",
      "packages",
    ],
    { encoding: "utf8", maxBuffer: 8_000_000 },
  )
    .split("\0")
    .filter(
      (p) =>
        /\.[cm]?[jt]sx?$/.test(p) &&
        !/(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./.test(p),
    );
}

it("classifies every timer in app and package sources", () => {
  const actual = sourceFiles()
    .flatMap((p) => timerSites(p, readFileSync(p, "utf8")))
    .sort();
  expect(actual).toEqual(Object.values(reviewed).flat().sort());
});

it("never lets a person's control re-run a timer's background read", () => {
  const sites = sourceFiles().flatMap((p) => {
    const source = readFileSync(p, "utf8");
    if (!source.includes("backgroundApiFetch")) return [];
    return source
      .split("\n")
      .flatMap((line, index) =>
        /\.refetch\(\)/.test(line) ? [`${p}:${index + 1}`] : [],
      );
  });
  expect(sites).toEqual([]);
});
