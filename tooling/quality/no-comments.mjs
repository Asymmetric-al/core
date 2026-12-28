import { noCommentsPlugin } from "../eslint-config/no-comments.mjs";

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
    function report(node) {
      context.report({ node, messageId: "useGuid" });
    }

    return {
      "MemberExpression[object.name='z'][property.name='uuid']": report,
      "MemberExpression[object.callee.object.name='z'][object.callee.property.name='string'][property.name='uuid']":
        report,
    };
  },
};

export default {
  ...noCommentsPlugin,
  rules: { ...noCommentsPlugin.rules, "prefer-guid": preferGuid },
};
