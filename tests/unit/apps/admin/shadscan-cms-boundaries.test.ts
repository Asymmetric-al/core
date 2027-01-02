import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import ts from "typescript";
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

const root = process.cwd();

const previewPath =
  "apps/admin/app/(payload)/web-studio/preview/[collection]/[id]/page.tsx";

const notFoundPath =
  "apps/admin/app/(payload)/web-studio/[[...segments]]/not-found.tsx";

function sourceAt(filePath: string) {
  let kind = ts.ScriptKind.JS;

  if (filePath.endsWith(".tsx")) {
    kind = ts.ScriptKind.TSX;
  } else if (filePath.endsWith(".ts")) {
    kind = ts.ScriptKind.TS;
  }

  return ts.createSourceFile(
    filePath,
    readFileSync(path.resolve(root, filePath), "utf-8"),
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
}

function nodesMatching<T extends ts.Node>(
  rootNode: ts.Node,
  predicate: (node: ts.Node) => node is T,
) {
  const matches: T[] = [];

  function visit(node: ts.Node) {
    if (predicate(node)) {
      matches.push(node);
    }

    ts.forEachChild(node, visit);
  }

  visit(rootNode);

  return matches;
}

function callsTo(source: ts.SourceFile, name: string, owner: ts.Node = source) {
  return nodesMatching(owner, ts.isCallExpression).filter(
    (call) => call.expression.getText(source) === name,
  );
}

function callTo(source: ts.SourceFile, name: string) {
  const matches = callsTo(source, name);
  expect(matches, `Expected one actual ${name} call`).toHaveLength(1);

  const call = matches[0];
  assert.isDefined(call);

  return call;
}

function fields(source: ts.SourceFile, expression: ts.Node | undefined) {
  if (!expression || !ts.isObjectLiteralExpression(expression)) {
    throw new Error("Expected the actual call's options object");
  }

  return Object.fromEntries(
    expression.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) {
        return [
          [property.name.getText(source), property.initializer.getText(source)],
        ];
      }

      if (ts.isShorthandPropertyAssignment(property)) {
        return [[property.name.text, property.name.text]];
      }

      return [];
    }),
  );
}

function guardFor(source: ts.SourceFile, condition: string) {
  const guard = nodesMatching(source, ts.isIfStatement).find(
    (statement) => statement.expression.getText(source) === condition,
  );

  if (!guard) {
    throw new Error(`Missing actual ${condition} guard`);
  }

  return guard;
}

function functionIn(source: ts.SourceFile, name: string) {
  const declaration = nodesMatching(source, ts.isFunctionDeclaration).find(
    (node) => node.name?.text === name,
  );

  assert.isDefined(declaration, `Expected the function ${name}`);

  return declaration;
}

describe("Shadscan CMS boundary evidence", () => {
  it("keeps preview and its auth shell explicitly blocking rather than flushing a loading response", () => {
    for (const filePath of [
      previewPath,
      "apps/admin/app/(payload)/layout.tsx",
    ]) {
      const source = sourceAt(filePath);

      const blockingDeclaration = source.statements.find(
        (statement) =>
          ts.isVariableStatement(statement) &&
          statement.modifiers?.some(
            (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
          ) &&
          statement.declarationList.declarations.some(
            (declaration) =>
              declaration.name.getText(source) === "instant" &&
              declaration.initializer?.kind === ts.SyntaxKind.FalseKeyword,
          ),
      );

      expect(
        blockingDeclaration,
        `${filePath} must explicitly choose Block`,
      ).toBeDefined();
      expect(callTo(source, "connection").parent.kind).toBe(
        ts.SyntaxKind.AwaitExpression,
      );
    }

    const preview = sourceAt(previewPath);

    const suspendedContent = nodesMatching(
      preview,
      ts.isJsxOpeningElement,
    ).some((element) => element.tagName.getText(preview) === "Suspense");

    expect(suspendedContent).toBe(false);
  });

  it.each([
    {
      collection: "pages",
      reader: "actorPreviewPage",
      missing: "!doc",
      render: "buildWebStudioPreviewModel",
    },
    {
      collection: "navigation",
      reader: "actorPreviewMenu",
      missing: "!menu",
      render: "previewSavedMenu",
    },
  ])(
    "authenticates before reading the current draft in $collection and resolves redirect/not-found before rendering (D-18: it runs the strategies with no request, as the layout does, F2)",
    ({ collection, reader, missing, render }) => {
      const source = sourceAt(previewPath);
      const authenticate = callTo(source, "executeAuthStrategies");
      const read = callTo(source, reader);
      expect(authenticate.parent.kind).toBe(ts.SyntaxKind.AwaitExpression);
      expect(read.parent.kind).toBe(ts.SyntaxKind.AwaitExpression);
      const unauthenticated = guardFor(source, "!auth.user");
      // Through the tenant helper, the plain redirect outside the segment
      // (council round 1, A10).
      const redirect = callsTo(source, "redirectInTenant", unauthenticated)[0];
      assert.isDefined(redirect);
      expect(authenticate.getStart()).toBeLessThan(unauthenticated.getStart());
      expect(unauthenticated.end).toBeLessThan(read.getStart());
      expect(redirect.arguments[0]?.getText(source)).toContain("/login?next=");
      expect(redirect.arguments[0]?.getText(source)).toContain(
        "encodeURIComponent",
      );

      expect(
        read.arguments.map((argument) => argument.getText(source)),
      ).toEqual(["authedReq", "id"]);

      const port = sourceAt("apps/admin/src/cms/ports/actor-port.ts");

      const drafts = callsTo(
        port,
        "req.payload.findByID",
        functionIn(port, reader),
      );

      expect(drafts).toHaveLength(1);
      expect(fields(port, drafts[0]?.arguments[0])).toMatchObject({
        collection: `"${collection}"`,
        id: "id",
        draft: "true",
        overrideAccess: "false",
        req: "req",
        user: "req.user",
      });

      const authenticatedRequest = nodesMatching(
        source,
        ts.isVariableDeclaration,
      ).find((declaration) => declaration.name.getText(source) === "authedReq");

      assert.isDefined(authenticatedRequest);

      const createRequest = callsTo(
        source,
        "createPayloadRequest",
        authenticatedRequest,
      )[0];

      expect(fields(source, createRequest?.arguments[0])).toMatchObject({
        payload: "payload",
        user: "auth.user",
      });
      const missingRecord = guardFor(source, missing);
      expect(missingRecord.thenStatement.getText(source)).toMatch(
        /^\{\s*return await showMissingDocument\(access, collection, id\);\s*\}$/,
      );
      expect(
        callsTo(source, "notFound", functionIn(source, "showMissingDocument")),
      ).toHaveLength(1);
      expect(read.getStart()).toBeLessThan(missingRecord.getStart());
      expect(missingRecord.end).toBeLessThan(callTo(source, render).getStart());
    },
  );

  it("gives the flagged route recovery links, and Payload's own for people outside Web Studio", () => {
    const route = sourceAt(notFoundPath);
    expect(route.text).toContain(
      'from "@/src/cms-ui/web-studio/flows/WebStudioNotFoundView";',
    );
    expect(route.text).toMatch(/return <WebStudioNotFoundView \/>;/);

    const view = sourceAt(
      "apps/admin/src/cms-ui/web-studio/flows/WebStudioNotFoundView.tsx",
    );

    // Staff get links back to Web Studio and Mission Control.
    expect(view.text).toMatch(
      /<Link href="\/web-studio"[^>]*>\s*Back to Web Studio\s*<\/Link>/,
    );
    // Mission Control's is a full document load (AL-2675, council C12;
    // web-studio-mission-control-links.test.tsx clicks it).
    expect(view.text).toMatch(
      /<MissionControlLink\b[^>]*>\s*Back to Mission Control\s*<\/MissionControlLink>/,
    );
    // Everyone else gets Payload's installed NotFoundClient, checked below.
    expect(view.text).toMatch(
      /import \{[^}]*\bNotFoundClient\b[^}]*\} from "@payloadcms\/ui";/,
    );
    expect(view.text).toContain("return <NotFoundClient />;");

    const requireAdmin = createRequire(
      path.join(root, "apps/admin/package.json"),
    );

    const viewsPath = requireAdmin.resolve("@payloadcms/next/views");

    const uiServerPath = requireAdmin.resolve(
      "@payloadcms/ui/views/NotFound/page",
    );

    const server = sourceAt(uiServerPath);
    expect(
      callsTo(server, "_jsx").some(
        (call) => call.arguments[0]?.getText(server) === "NotFoundClient",
      ),
    ).toBe(true);

    const client = sourceAt(
      path.join(path.dirname(uiServerPath), "index.client.js"),
    );

    const recovery = callsTo(client, "_jsx").find(
      (call) => call.arguments[0]?.getText(client) === "Button",
    );

    expect(recovery).toBeDefined();
    const options = fields(client, recovery?.arguments[1]);
    expect(options.el).toBe('"link"');
    expect(options.to).toBe("adminRoute");
    expect(options.children).toContain("general:backToDashboard");
    expect(client.text).toMatch(/admin:\s*adminRoute/);

    const config = sourceAt("apps/admin/payload.config.ts");

    const routes = nodesMatching(config, ts.isPropertyAssignment).find(
      (property) => property.name.getText(config) === "routes",
    );

    expect(fields(config, routes?.initializer).admin).toBe('"/web-studio"');

    const installed = z
      .object({ version: z.string() })
      .parse(
        JSON.parse(
          readFileSync(
            path.resolve(path.dirname(viewsPath), "../../package.json"),
            "utf-8",
          ),
        ),
      );

    const manifest = z
      .object({ dependencies: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          readFileSync(path.join(root, "apps/admin/package.json"), "utf-8"),
        ),
      );

    expect(manifest.dependencies["@payloadcms/next"]).toBe(installed.version);
  });
});
