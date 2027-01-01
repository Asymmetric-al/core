import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const PUBLISH_ENDPOINTS = "apps/admin/src/cms/publish-endpoints.ts";
const MEDIA_ENDPOINTS = "apps/admin/src/cms/media-endpoints.ts";
const PAGE_ORDER_ENDPOINT = "apps/admin/src/cms/page-order-endpoint.ts";
const FOLDER_ENDPOINTS = "apps/admin/src/cms/folders/endpoints.ts";

function parse(path: string) {
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf-8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

function boundNames(node: ts.Node) {
  if (!ts.isVariableDeclaration(node)) {
    return [];
  }

  return ts.isObjectBindingPattern(node.name)
    ? node.name.elements.map((element) => element.name.getText())
    : [node.name.getText()];
}

function factoryBindings(path: string, factory: string) {
  const source = parse(path);
  const bindings: { names: string[]; arguments: string[] }[] = [];

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === factory
    ) {
      bindings.push({
        names: boundNames(node.parent),
        arguments: node.arguments.map((argument) => argument.getText(source)),
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return bindings;
}

function objectProperties(path: string, name: string) {
  const source = parse(path);

  const initializer = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find(
      (declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name,
    )?.initializer;

  return initializer && ts.isObjectLiteralExpression(initializer)
    ? Object.fromEntries(
        initializer.properties
          .filter(ts.isPropertyAssignment)
          .map((property) => [
            property.name.getText(source),
            property.initializer.getText(source),
          ]),
      )
    : {};
}

describe("Web Studio's mounted endpoints bind the real ports", () => {
  it("binds publishing and branch review to the signed-in editor's own access and page lookup", () => {
    expect(
      factoryBindings(PUBLISH_ENDPOINTS, "createPublishEndpoints"),
    ).toEqual([
      {
        names: [
          "webStudioAddressesEndpoint",
          "webStudioAddressTargetsEndpoint",
          "webStudioRepairEndpoint",
          "webStudioPublishEndpoint",
          "webStudioPublishResultEndpoint",
          "webStudioWithdrawEndpoint",
          "webStudioHeadsEndpoint",
          "webStudioPageBranchEndpoint",
          "webStudioPrepareBranchEndpoint",
          "webStudioPagePublicationEndpoint",
        ],
        arguments: ["publishPorts"],
      },
    ]);
    expect(objectProperties(PUBLISH_ENDPOINTS, "publishPorts")).toMatchObject({
      audit: "recordPublishCapacity",
      open: "openCoreSession",
      find: "actorFind",
    });
  });

  it("builds the media register and remove endpoints once, from the real record writers", () => {
    expect(factoryBindings(MEDIA_ENDPOINTS, "createMediaEndpoints")).toEqual([
      {
        names: [
          "webStudioMediaRegisterEndpoint",
          "webStudioMediaRemoveEndpoint",
        ],
        arguments: ["registerMediaRecord", "deleteMediaRecord"],
      },
    ]);
  });

  it("binds page ordering to the signed-in editor's page lookup", () => {
    expect(
      factoryBindings(PAGE_ORDER_ENDPOINT, "createPageOrderEndpoint"),
    ).toEqual([
      {
        names: ["webStudioPageOrderEndpoint"],
        arguments: ["pageOrderPorts"],
      },
    ]);
    expect(
      objectProperties(PAGE_ORDER_ENDPOINT, "pageOrderPorts"),
    ).toMatchObject({
      find: "actorFind",
      writeOrders: "writeSitePageOrders",
    });
  });

  it("builds the folder read and command endpoints once, from the real folder service", () => {
    expect(factoryBindings(FOLDER_ENDPOINTS, "createFoldersEndpoints")).toEqual(
      [
        {
          names: [
            "webStudioFoldersReadEndpoint",
            "webStudioFoldersCommandEndpoint",
          ],
          arguments: ["folderPorts"],
        },
      ],
    );
    expect(objectProperties(FOLDER_ENDPOINTS, "folderPorts")).toMatchObject({
      read: "readFoldersState",
      execute: "executeFolderCommand",
    });
  });
});
