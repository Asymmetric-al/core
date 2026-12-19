import path from "node:path";

const FRAMEWORK_PACKAGES = new Set(["vitest", "@jest/globals"]);

const FRAMEWORK_EXPORTS = new Set(["vi", "vitest", "jest"]);

const MOCK_METHODS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "unstable_mockModule",
  "mockObject",
  "importMock",
]);

function hasSequenceWrapper(node) {
  let current = node;

  while (current) {
    if (
      current.type === "ChainExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "ParenthesizedExpression"
    ) {
      current = current.expression;
      continue;
    }

    return current.type === "SequenceExpression";
  }

  return false;
}

function unwrap(node) {
  let current = node;

  while (current) {
    if (
      current.type === "ChainExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "ParenthesizedExpression"
    ) {
      current = current.expression;
      continue;
    }

    if (
      current.type === "SequenceExpression" &&
      current.expressions.length > 0
    ) {
      current = current.expressions.at(-1);
      continue;
    }

    return current;
  }

  return null;
}

function staticPropertyName(property, computed) {
  if (!property) {
    return null;
  }

  if (!computed) {
    return property.type === "Identifier" ? property.name : null;
  }

  if (property.type === "Literal" && typeof property.value === "string") {
    return property.value;
  }

  if (
    property.type === "TemplateLiteral" &&
    property.expressions.length === 0 &&
    property.quasis.length === 1
  ) {
    return property.quasis[0]?.value?.cooked ?? null;
  }

  return null;
}

function collectPatternNames(pattern, names) {
  if (!pattern) {
    return;
  }

  if (pattern.type === "Identifier") {
    names.push(pattern.name);

    return;
  }

  if (pattern.type === "AssignmentPattern") {
    collectPatternNames(pattern.left, names);

    return;
  }

  if (pattern.type === "RestElement") {
    collectPatternNames(pattern.argument, names);

    return;
  }

  if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) {
      collectPatternNames(element, names);
    }

    return;
  }

  if (pattern.type === "ObjectPattern") {
    for (const prop of pattern.properties) {
      if (prop.type === "RestElement") {
        collectPatternNames(prop.argument, names);
      } else {
        collectPatternNames(prop.value, names);
      }
    }
  }
}

const noMockEvasion = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow aliased vi/jest module mocking, namespace vitest mocking, and vi.spyOn on module namespace imports (MK-1).",
    },
    schema: [],
    messages: {
      aliasedMock:
        "Do not bypass module-mock detection through an aliased or destructured vi/jest binding. Inject dependencies through a real interface or boundary double.",
      namespaceFrameworkMock:
        "Do not bypass module-mock detection through a namespace import of vitest/@jest/globals. Inject dependencies through a real interface or boundary double.",
      namespaceSpyOn:
        "Do not mock or intercept a module namespace import with spyOn. Drive the real module through injected dependencies or a boundary test double.",
    },
  },
  create(context) {
    const scopes = [];

    function currentScope() {
      return scopes.at(-1);
    }

    function pushScope() {
      scopes.push(new Map());
    }

    function popScope() {
      scopes.pop();
    }

    function define(name, kind) {
      const scope = currentScope();

      if (scope) {
        scope.set(name, kind);
      }
    }

    function lookup(name) {
      for (let index = scopes.length - 1; index >= 0; index -= 1) {
        const scope = scopes[index];

        if (scope && scope.has(name)) {
          return scope.get(name);
        }
      }

      return null;
    }

    function updateBinding(name, kind) {
      for (let index = scopes.length - 1; index >= 0; index -= 1) {
        const scope = scopes[index];

        if (scope && scope.has(name)) {
          if (kind === "other" && index < scopes.length - 1) {
            return;
          }

          scope.set(name, kind);

          return;
        }
      }

      define(name, kind);
    }

    function classifyExpression(rawNode) {
      const node = unwrap(rawNode);

      if (!node) {
        return "other";
      }

      if (node.type === "Identifier") {
        const bound = lookup(node.name);

        if (bound !== null) {
          return bound;
        }

        if (FRAMEWORK_EXPORTS.has(node.name)) {
          return "framework-direct";
        }

        return "other";
      }

      if (node.type === "AwaitExpression") {
        const awaited = unwrap(node.argument);

        if (awaited && awaited.type === "ImportExpression") {
          const source = staticPropertyName(awaited.source, true);

          if (source && FRAMEWORK_PACKAGES.has(source)) {
            return "framework-namespace";
          }

          return "module-namespace";
        }

        if (awaited && awaited.type === "CallExpression") {
          const awaitedCallee = unwrap(awaited.callee);

          if (awaitedCallee && awaitedCallee.type === "MemberExpression") {
            const prop = staticPropertyName(
              awaitedCallee.property,
              awaitedCallee.computed,
            );

            const objKind = classifyExpression(awaitedCallee.object);

            if (
              prop === "importActual" &&
              (objKind === "framework-direct" ||
                objKind === "framework-alias" ||
                objKind === "framework-namespace-member")
            ) {
              return "module-namespace";
            }
          }
        }

        return "other";
      }

      if (node.type === "MemberExpression") {
        const obj = unwrap(node.object);
        const prop = staticPropertyName(node.property, node.computed);

        if (!prop) {
          return "other";
        }

        if (
          obj &&
          obj.type === "Identifier" &&
          obj.name === "globalThis" &&
          FRAMEWORK_EXPORTS.has(prop)
        ) {
          return "framework-alias";
        }

        const objKind = classifyExpression(obj);

        if (objKind === "framework-namespace" && FRAMEWORK_EXPORTS.has(prop)) {
          return "framework-namespace-member";
        }

        if (
          objKind === "framework-direct" ||
          objKind === "framework-alias" ||
          objKind === "framework-namespace-member"
        ) {
          if (MOCK_METHODS.has(prop)) {
            return "extracted-mock";
          }

          if (prop === "spyOn") {
            return "extracted-spyon";
          }
        }
      }

      return "other";
    }

    function bindPatternFromKind(rawPattern, initKind, setter = define) {
      const pattern =
        rawPattern && rawPattern.type === "AssignmentPattern"
          ? rawPattern.left
          : rawPattern;

      if (!pattern) {
        return;
      }

      if (pattern.type === "Identifier") {
        if (
          initKind === "framework-direct" ||
          initKind === "framework-alias" ||
          initKind === "framework-namespace-member"
        ) {
          setter(pattern.name, "framework-alias");

          return;
        }

        if (
          initKind === "framework-namespace" ||
          initKind === "module-namespace" ||
          initKind === "extracted-mock" ||
          initKind === "extracted-spyon"
        ) {
          setter(pattern.name, initKind);

          return;
        }

        setter(pattern.name, "other");

        return;
      }

      if (pattern.type === "ObjectPattern") {
        for (const prop of pattern.properties) {
          if (prop.type === "RestElement") {
            const names = [];

            collectPatternNames(prop.argument, names);

            for (const name of names) {
              setter(name, "other");
            }

            continue;
          }

          const keyName = staticPropertyName(prop.key, prop.computed);

          const target =
            prop.value.type === "AssignmentPattern"
              ? prop.value.left
              : prop.value;

          let propertyKind = "other";

          if (
            initKind === "framework-namespace" &&
            keyName &&
            FRAMEWORK_EXPORTS.has(keyName)
          ) {
            propertyKind = "framework-alias";
          } else if (
            (initKind === "framework-direct" ||
              initKind === "framework-alias" ||
              initKind === "framework-namespace-member") &&
            keyName &&
            MOCK_METHODS.has(keyName)
          ) {
            propertyKind = "extracted-mock";
          } else if (
            (initKind === "framework-direct" ||
              initKind === "framework-alias" ||
              initKind === "framework-namespace-member") &&
            keyName === "spyOn"
          ) {
            propertyKind = "extracted-spyon";
          }

          bindPatternFromKind(target, propertyKind, setter);
        }

        return;
      }

      const names = [];

      collectPatternNames(pattern, names);

      for (const name of names) {
        setter(name, "other");
      }
    }

    function bindPatternFromExpression(pattern, initExpr, setter = define) {
      bindPatternFromKind(pattern, classifyExpression(initExpr), setter);
    }

    const promiseCallbackKinds = new WeakMap();

    function promiseImportKind(rawNode) {
      const node = unwrap(rawNode);

      if (!node) {
        return null;
      }

      if (node.type === "ImportExpression") {
        const source = staticPropertyName(node.source, true);

        return source && FRAMEWORK_PACKAGES.has(source)
          ? "framework-namespace"
          : "module-namespace";
      }

      if (node.type === "CallExpression") {
        const callee = unwrap(node.callee);

        if (callee && callee.type === "MemberExpression") {
          const prop = staticPropertyName(callee.property, callee.computed);
          const objKind = classifyExpression(callee.object);

          if (
            prop === "importActual" &&
            (objKind === "framework-direct" ||
              objKind === "framework-alias" ||
              objKind === "framework-namespace-member")
          ) {
            return "module-namespace";
          }
        }
      }

      return null;
    }

    function enterFunction(node) {
      if (node.type === "FunctionDeclaration" && node.id) {
        define(node.id.name, "other");
      }

      pushScope();

      if (node.type === "FunctionExpression" && node.id) {
        define(node.id.name, "other");
      }

      const firstParamKind = promiseCallbackKinds.get(node) ?? null;

      for (let index = 0; index < node.params.length; index += 1) {
        const param = node.params[index];

        if (index === 0 && firstParamKind) {
          bindPatternFromKind(param, firstParamKind, define);
          continue;
        }

        const names = [];

        collectPatternNames(param, names);

        for (const name of names) {
          define(name, "other");
        }
      }
    }

    function registerImportDeclaration(node) {
      const source =
        node.source && typeof node.source.value === "string"
          ? node.source.value
          : "";

      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          define(
            specifier.local.name,
            FRAMEWORK_PACKAGES.has(source)
              ? "framework-namespace"
              : "module-namespace",
          );
        } else if (specifier.type === "ImportSpecifier") {
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;

          let kind = "other";

          if (
            FRAMEWORK_PACKAGES.has(source) &&
            FRAMEWORK_EXPORTS.has(imported)
          ) {
            kind =
              specifier.local.name === imported
                ? "framework-direct"
                : "framework-alias";
          }

          define(specifier.local.name, kind);
        } else if (specifier.type === "ImportDefaultSpecifier") {
          define(specifier.local.name, "other");
        }
      }
    }

    function prescanStatements(statements) {
      for (const stmt of statements) {
        if (stmt.type === "ImportDeclaration") {
          registerImportDeclaration(stmt);
        }
      }

      for (const stmt of statements) {
        const decl =
          stmt.type === "ExportNamedDeclaration" && stmt.declaration
            ? stmt.declaration
            : stmt;

        if (decl.type === "VariableDeclaration") {
          for (const declarator of decl.declarations) {
            if (declarator.init) {
              bindPatternFromExpression(declarator.id, declarator.init);
            }
          }
        }
      }
    }

    function checkInvocation(node) {
      const callee = unwrap(node.callee);

      if (!callee) {
        return;
      }

      if (callee.type === "Identifier") {
        const calleeKind = lookup(callee.name);

        if (calleeKind === "extracted-mock") {
          context.report({ node, messageId: "aliasedMock" });
        } else if (
          calleeKind === "extracted-spyon" &&
          classifyExpression(node.arguments[0]) === "module-namespace"
        ) {
          context.report({ node, messageId: "namespaceSpyOn" });
        }

        return;
      }

      if (callee.type !== "MemberExpression") {
        return;
      }

      const prop = staticPropertyName(callee.property, callee.computed);

      if (!prop) {
        return;
      }

      if (prop === "then" && node.arguments[0]) {
        const importKind = promiseImportKind(callee.object);
        const callback = unwrap(node.arguments[0]);

        if (
          importKind &&
          callback &&
          (callback.type === "ArrowFunctionExpression" ||
            callback.type === "FunctionExpression")
        ) {
          promiseCallbackKinds.set(callback, importKind);
        }
      }

      const receiverKind = classifyExpression(callee.object);

      if (
        receiverKind === "extracted-mock" &&
        (prop === "call" || prop === "apply" || prop === "bind")
      ) {
        context.report({ node, messageId: "aliasedMock" });

        return;
      }

      if (
        receiverKind === "extracted-spyon" &&
        (prop === "call" || prop === "bind") &&
        classifyExpression(node.arguments[1]) === "module-namespace"
      ) {
        context.report({ node, messageId: "namespaceSpyOn" });

        return;
      }

      if (receiverKind === "extracted-spyon" && prop === "apply") {
        const argList = unwrap(node.arguments[1]);

        if (
          argList &&
          argList.type === "ArrayExpression" &&
          classifyExpression(argList.elements[0]) === "module-namespace"
        ) {
          context.report({ node, messageId: "namespaceSpyOn" });

          return;
        }
      }

      if (
        (receiverKind === "framework-alias" ||
          (receiverKind === "framework-direct" &&
            (callee.computed ||
              hasSequenceWrapper(node.callee) ||
              hasSequenceWrapper(callee.object)))) &&
        MOCK_METHODS.has(prop)
      ) {
        context.report({ node, messageId: "aliasedMock" });

        return;
      }

      if (
        receiverKind === "framework-namespace-member" &&
        MOCK_METHODS.has(prop)
      ) {
        context.report({ node, messageId: "namespaceFrameworkMock" });

        return;
      }

      if (
        (receiverKind === "framework-direct" ||
          receiverKind === "framework-alias" ||
          receiverKind === "framework-namespace-member") &&
        prop === "spyOn" &&
        classifyExpression(node.arguments[0]) === "module-namespace"
      ) {
        context.report({ node, messageId: "namespaceSpyOn" });
      }
    }

    return {
      Program(node) {
        pushScope();
        prescanStatements(node.body);
      },
      "Program:exit"() {
        popScope();
      },
      BlockStatement(node) {
        pushScope();
        prescanStatements(node.body);
      },
      "BlockStatement:exit"() {
        popScope();
      },
      FunctionDeclaration: enterFunction,
      "FunctionDeclaration:exit"() {
        popScope();
      },
      FunctionExpression: enterFunction,
      "FunctionExpression:exit"() {
        popScope();
      },
      ArrowFunctionExpression: enterFunction,
      "ArrowFunctionExpression:exit"() {
        popScope();
      },
      CatchClause(node) {
        pushScope();

        if (node.param) {
          const names = [];

          collectPatternNames(node.param, names);

          for (const name of names) {
            define(name, "other");
          }
        }
      },
      "CatchClause:exit"() {
        popScope();
      },
      ForStatement() {
        pushScope();
      },
      "ForStatement:exit"() {
        popScope();
      },
      ForInStatement() {
        pushScope();
      },
      "ForInStatement:exit"() {
        popScope();
      },
      ForOfStatement() {
        pushScope();
      },
      "ForOfStatement:exit"() {
        popScope();
      },
      ImportDeclaration(node) {
        registerImportDeclaration(node);
      },
      VariableDeclarator(node) {
        bindPatternFromExpression(node.id, node.init);
      },
      AssignmentExpression(node) {
        if (node.operator !== "=") {
          return;
        }

        if (
          node.left.type === "Identifier" ||
          node.left.type === "ObjectPattern" ||
          node.left.type === "ArrayPattern"
        ) {
          bindPatternFromExpression(node.left, node.right, updateBinding);
        }
      },
      CallExpression: checkInvocation,
      NewExpression: checkInvocation,
    };
  },
};

export const testSeams = [
  {
    name: "createAuthContextReader",
    file: "packages/auth/context.ts",
    does: "builds an auth reader over stand-in cookies, headers and sessions",
    instead:
      "getAuthContext from @asym/auth/context, which reads the request itself",
  },
  {
    name: "createTenantServerReader",
    file: "packages/auth/tenant-server.ts",
    does: "builds a tenant and document-scope reader over stand-in headers and session signals",
    instead:
      "the readers @asym/auth/tenant-server exports, such as readDocumentScope and tenantHref, which read the request itself",
  },
  {
    name: "runWithSupportRouteServices",
    file: "packages/api/src/admin/support-hub/route-services.ts",
    does: "swaps the auth reader and the data adapter of every Support Hub route for a whole async context",
    instead:
      "requireSupportHubAccess and withSupportHubAccess, which use getAuthContext and the Supabase adapter",
  },
  {
    name: "runWithSupportHubTenant",
    file: "packages/api/src/admin/support-hub/request-context.ts",
    does: "binds any tenant for every Support Hub read and write in a whole async context",
    instead:
      "withSupportHubAccess, which binds the tenant that requireSupportHubAccess authenticated",
  },
  {
    name: "runWithOperationResources",
    file: "packages/api/src/shared/with-operation.ts",
    does: "swaps the service-role client and the audit logger of every withOperation and withPlatformOperation route for a whole async context",
    instead:
      "withOperation and withPlatformOperation as they are, with getAdminClient and createAuditLogger",
  },
  {
    name: "runWithMediaReads",
    file: "packages/api/src/media/route.ts",
    does: "swaps the storage reads of the media route for a whole async context",
    instead:
      "the media route as it is, which reads storage through readMediaVariant and readPublicMediaVariant",
  },
  {
    name: "runWithOwnMediaUploads",
    file: "packages/api/src/media/own-upload.ts",
    does: "swaps the storage upload functions of the own-media upload routes for a whole async context",
    instead:
      "the own-media upload routes as they are, which call issueSignedUpload and finalizeMediaUpload",
  },
];

const repository = path.resolve(import.meta.dirname, "../..");

const seamsByName = new Map(testSeams.map((seam) => [seam.name, seam]));

function moduleExportName(node) {
  return node.type === "Identifier" ? node.name : node.value;
}

const noTestSeam = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow the test seams that build a stand-in reader or swap a resource for a whole async context only in tests and in the file that defines each.",
    },
    schema: [],
    messages: {
      testSeam:
        "Only tests may use {{name}}: it {{does}}. Production uses {{instead}}.",
    },
  },
  create(context) {
    const file = path
      .relative(repository, context.filename)
      .split(path.sep)
      .join("/");

    function check(node, name) {
      const seam = seamsByName.get(name);

      if (seam && seam.file !== file) {
        context.report({ node, messageId: "testSeam", data: seam });
      }
    }

    return {
      ImportSpecifier(node) {
        check(node, moduleExportName(node.imported));
      },
      ExportSpecifier(node) {
        check(node, moduleExportName(node.local));
      },
      MemberExpression(node) {
        check(node, staticPropertyName(node.property, node.computed));
      },
      JSXMemberExpression(node) {
        check(node, node.property.name);
      },
      ObjectPattern(node) {
        for (const property of node.properties) {
          if (property.type === "Property") {
            check(
              property,
              staticPropertyName(property.key, property.computed),
            );
          }
        }
      },
    };
  },
};

export default {
  meta: { name: "core-testing" },
  rules: { "no-mock-evasion": noMockEvasion, "no-test-seam": noTestSeam },
};
