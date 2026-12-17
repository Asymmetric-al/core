import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { expect, test } from "vitest";

const source = (path: string) =>
  readFileSync(nodePath.resolve("apps/admin/app/(app)/support", path), "utf-8");

test("keeps metadata in server route wrappers", () => {
  for (const route of [
    "page.tsx",
    "reports/agents/page.tsx",
    "reports/inbox/page.tsx",
    "reports/overview/page.tsx",
    "reports/labels/page.tsx",
    "reports/teams/page.tsx",
    "contacts/page.tsx",
    "knowledge/page.tsx",
    "tickets/page.tsx",
    "tickets/new/page.tsx",
    "tickets/[id]/page.tsx",
  ]) {
    expect(source(route)).not.toMatch(/^"use client"/);
    expect(source(route)).toContain("export const metadata");
  }
});

test("loads the current compact four-metric inbox geometry", () => {
  expect(source("loading.tsx")).toContain("SupportInboxSkeleton");

  const skeleton = readFileSync(
    nodePath.resolve(
      "apps/admin/features/support-hub/components/SupportInboxSkeleton.tsx",
    ),
    "utf-8",
  );

  expect(skeleton).toContain('role="status"');
  expect(skeleton).toContain("length: 4");
  expect(skeleton).not.toContain("length: 6");
  expect(skeleton).toContain("@lg:grid-cols-2 @5xl:grid-cols-4");
  expect(skeleton).not.toContain("lg:w-90");
});

test("uses the settings navigation label as the page heading and leaves breadcrumbs to the app shell", () => {
  const shell = readFileSync(
    nodePath.resolve(
      "apps/admin/features/support-hub/components/workspace/SupportWorkspaceShell.tsx",
    ),
    "utf-8",
  );

  expect(shell).toContain("supportPageLabel(pathname)");
  expect(shell).toContain('title={section === "settings" ? leafLabel : title}');
  expect(shell).not.toContain("breadcrumbs=");
  expect(shell).toContain('className="flex min-w-0 flex-1 flex-col gap-4"');
  expect(shell).not.toContain("first-letter:uppercase");
});

test("leaves ticket breadcrumbs to the app shell and keeps one section navigation per page branch", () => {
  for (const route of [
    "tickets/page.tsx",
    "tickets/new/page.tsx",
    "tickets/[id]/page.tsx",
  ]) {
    expect(source(route)).not.toContain("breadcrumbs=");
  }

  expect(
    source("tickets/[id]/page.tsx").match(/<SupportSubNav section="tickets"/g),
  ).toHaveLength(2);
});
