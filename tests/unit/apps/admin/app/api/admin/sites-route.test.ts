import { readFileSync } from "node:fs";
import ts from "typescript";
import { createAuthRequests } from "../../../../../auth/next-auth-request";
import { createSitePost, GET, POST } from "@asym/api/admin/sites/settings";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

function sitePostBindings(path: string) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf-8"),
    ts.ScriptTarget.Latest,
    true,
  );

  const bindings: string[][] = [];

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ["createSitePost", "createAdminSitePost"].includes(node.expression.text)
    ) {
      bindings.push([
        ts.isVariableDeclaration(node.parent)
          ? node.parent.name.getText(source)
          : "",
        node.expression.text,
        ...node.arguments.map((argument) => argument.getText(source)),
      ]);
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return bindings;
}

describe("AL-2679 WP6 rest: Mission Control's Sites route", () => {
  it("creates through the package's handler with the admin app's CMS step, and reads through the package's GET", async () => {
    const route =
      await import("../../../../../../../apps/admin/app/api/admin/sites/route.ts");

    const { presentCreatedSite } =
      await import("../../../../../../../apps/admin/src/cms/site-created.ts");

    const { adminSitePost, createAdminSitePost } =
      await import("../../../../../../../apps/admin/lib/sites-route");

    const factory = vi.fn(createSitePost);
    const post = createAdminSitePost(factory);
    expect(
      sitePostBindings("apps/admin/lib/sites-route.ts"),
      "The mounted handler must use the same constructor and the package factory exactly once",
    ).toEqual([["adminSitePost", "createAdminSitePost", "createSitePost"]]);
    expect(sitePostBindings("apps/admin/app/api/admin/sites/route.ts")).toEqual(
      [],
    );
    expect(route.GET).toBe(GET);
    expect(route.POST).toBe(adminSitePost);
    expect(route.POST).not.toBe(POST);
    expect(factory).toHaveBeenCalledExactlyOnceWith(presentCreatedSite);
    expect(post).toBe(factory.mock.results[0]?.value);
    expect(presentCreatedSite).toEqual(expect.any(Function));

    const requests = createAuthRequests();

    const network = vi.fn(async (): Promise<never> => {
      throw new Error("Unexpected Sites request");
    });

    vi.stubGlobal("fetch", network);

    try {
      for (const method of ["GET", "POST"] satisfies ("GET" | "POST")[]) {
        const handle = route[method];

        const request = new NextRequest(
          "https://app.asymmetric.al/api/admin/sites",
          { method },
        );

        const response = await requests.inRequest(request, () =>
          handle(request),
        );

        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-asym-route-refusal")).toBe("1");
      }

      expect(network).not.toHaveBeenCalled();
    } finally {
      await requests.settle().finally(() => {
        vi.unstubAllGlobals();
      });
    }
  });
});
