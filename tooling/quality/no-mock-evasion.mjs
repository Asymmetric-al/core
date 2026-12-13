const FRAMEWORK_PACKAGES = new Set(["vitest", "@jest/globals"]);

const FRAMEWORK_EXPORTS = new Set(["vi", "jest"]);

const MOCK_METHODS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "unstable_mockModule",
  "mockObject",
  "importMock",
]);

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

    function bindPatternFromExpression(pattern, initExpr) {
      const initKind = classifyExpression(initExpr);

      if (pattern.type === "Identifier") {
        if (
          initKind === "framework-direct" ||
          initKind === "framework-alias" ||
          initKind === "framework-namespace-member"
        ) {
          define(pattern.name, "framework-alias");

          return;
        }

        if (
          initKind === "framework-namespace" ||
          initKind === "module-namespace" ||
          initKind === "extracted-mock" ||
          initKind === "extracted-spyon"
        ) {
          define(pattern.name, initKind);

          return;
        }

        define(pattern.name, "other");

        return;
      }

      if (pattern.type === "ObjectPattern") {
        for (const prop of pattern.properties) {
          if (prop.type === "RestElement") {
            const names = [];

            collectPatternNames(prop.argument, names);

            for (const name of names) {
              define(name, "other");
            }

            continue;
          }

          const keyName = staticPropertyName(prop.key, prop.computed);

          const target =
            prop.value.type === "AssignmentPattern"
              ? prop.value.left
              : prop.value;

          if (target.type !== "Identifier") {
            const names = [];

            collectPatternNames(target, names);

            for (const name of names) {
              define(name, "other");
            }

            continue;
          }

          if (
            initKind === "framework-namespace" &&
            keyName &&
            FRAMEWORK_EXPORTS.has(keyName)
          ) {
            define(target.name, "framework-alias");
          } else if (
            (initKind === "framework-direct" ||
              initKind === "framework-alias" ||
              initKind === "framework-namespace-member") &&
            keyName &&
            MOCK_METHODS.has(keyName)
          ) {
            define(target.name, "extracted-mock");
          } else if (
            (initKind === "framework-direct" ||
              initKind === "framework-alias" ||
              initKind === "framework-namespace-member") &&
            keyName === "spyOn"
          ) {
            define(target.name, "extracted-spyon");
          } else {
            define(target.name, "other");
          }
        }

        return;
      }

      const names = [];

      collectPatternNames(pattern, names);

      for (const name of names) {
        define(name, "other");
      }
    }

    function enterFunction(node) {
      if (node.type === "FunctionDeclaration" && node.id) {
        define(node.id.name, "other");
      }

      pushScope();

      if (node.type === "FunctionExpression" && node.id) {
        define(node.id.name, "other");
      }

      for (const param of node.params) {
        const names = [];

        collectPatternNames(param, names);

        for (const name of names) {
          define(name, "other");
        }
      }
    }

    return {
      Program() {
        pushScope();
      },
      "Program:exit"() {
        popScope();
      },
      BlockStatement() {
        pushScope();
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
      },
      VariableDeclarator(node) {
        bindPatternFromExpression(node.id, node.init);
      },
      AssignmentExpression(node) {
        if (node.operator !== "=" || node.left.type !== "Identifier") {
          return;
        }

        const rhsKind = classifyExpression(node.right);

        if (
          rhsKind === "framework-direct" ||
          rhsKind === "framework-alias" ||
          rhsKind === "framework-namespace-member"
        ) {
          updateBinding(node.left.name, "framework-alias");
        } else if (
          rhsKind === "framework-namespace" ||
          rhsKind === "module-namespace" ||
          rhsKind === "extracted-mock" ||
          rhsKind === "extracted-spyon"
        ) {
          updateBinding(node.left.name, rhsKind);
        }
      },
      CallExpression(node) {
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

        const receiverKind = classifyExpression(callee.object);

        if (
          (receiverKind === "framework-alias" ||
            (receiverKind === "framework-direct" && callee.computed)) &&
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
      },
    };
  },
};

export default {
  meta: { name: "core-testing" },
  rules: { "no-mock-evasion": noMockEvasion },
};
