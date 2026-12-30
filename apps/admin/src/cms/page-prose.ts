import { SECOND_VIDEO, videoNode } from "@asym/database/cms-video";
import { isJsonBodyArray, isJsonBodyRecord } from "../../lib/value-guards";
import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";
import type { FieldRefusal } from "./tenancy/refusal";
import type { DocumentRule } from "./tenancy/tenant-scoped";

export function proseProblem(value: JsonBodyValue) {
  const root = isJsonBodyRecord(value) ? value.root : null;
  const pending = [{ node: root ?? value, topLevel: false }];
  let found = false;

  while (pending.length) {
    const entry = pending.pop();

    if (!entry || !isJsonBodyRecord(entry.node)) {
      continue;
    }

    const { node, topLevel } = entry;

    if (node.type === "video") {
      if (!topLevel || !videoNode.safeParse(node).success) {
        return "Add the video again with a YouTube or Vimeo link, a title and a choice about captions.";
      }

      if (found) {
        return SECOND_VIDEO;
      }

      found = true;
    } else if (isJsonBodyArray(node.children)) {
      for (const child of node.children) {
        pending.push({
          node: child,
          topLevel: node === root && node.type === "root",
        });
      }
    }
  }

  return null;
}

export function pageProseRefusals(doc: JsonBodyObject): FieldRefusal[] {
  const errors: FieldRefusal[] = [];

  function check(path: string, value: JsonBodyValue) {
    const message = proseProblem(value);

    if (message) {
      errors.push({ path, message });
    }
  }

  check("content", doc.content);

  if (isJsonBodyArray(doc.layout)) {
    for (const [index, section] of doc.layout.entries()) {
      if (isJsonBodyRecord(section) && section.blockType === "rich-text") {
        check(`layout.${index}.body`, section.body);
      }
    }
  }

  return errors;
}

export const pageProseRule: DocumentRule = ({ merged }) =>
  pageProseRefusals(merged);
