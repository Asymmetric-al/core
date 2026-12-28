import { noCommentsPlugin } from "../eslint-config/no-comments.mjs";

const strictIds = new Set(["uuid", "uuidv4", "uuidv6", "uuidv7"]);

const preferGuid = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      useGuid:
        "Use z.guid() for ids. Core writes PostgreSQL UUIDs without fixed version or variant bits.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        const name = node.computed ? node.property.value : node.property.name;

        if (!strictIds.has(name)) {
          return;
        }

        let root = node.object;

        while (
          root.type === "MemberExpression" ||
          root.type === "CallExpression"
        ) {
          root = root.type === "CallExpression" ? root.callee : root.object;
        }

        if (root.type === "Identifier" && root.name === "z") {
          context.report({ node, messageId: "useGuid" });
        }
      },
    };
  },
};

export default {
  ...noCommentsPlugin,
  rules: { ...noCommentsPlugin.rules, "prefer-guid": preferGuid },
};
