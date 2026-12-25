import { SaxesParser } from "saxes";

import { blocksInParts } from "../text/blocks";
import { createDecoder } from "../text/encoding";
import type { ImportTextEncoding } from "../text/types";
import type { WorkbookBounds } from "./bounds";
import { WorkbookStopError } from "./stop";
import { longestRawText } from "./text";
import { contentOf } from "./zip";
import type { ZipMember } from "./zip";

export type XmlAttributes = Readonly<Record<string, string>>;

type Qualified = (namespace: string, name: string) => string | undefined;

export interface XmlNode {
  readonly open?: (attributes: XmlAttributes, qualified: Qualified) => void;
  readonly text?: (piece: string) => void;
  readonly close?: () => void;
  readonly children?: Readonly<Record<string, XmlNode>>;
}

interface XmlSchema {
  readonly namespace: string;
  readonly root: Readonly<Record<string, XmlNode>>;
}

type Prefixes = ReadonlyMap<string, string>;

const NAMESPACE_ATTRIBUTE = /^xmlns(?::|$)/u;

const STRICT = "http://purl.oclc.org/ooxml/";

const NO_PREFIXES: Prefixes = new Map([["", ""]]);

const FIVE_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

Object.setPrototypeOf(FIVE_ENTITIES, null);

function prefixesWith(outer: Prefixes, attributes: XmlAttributes): Prefixes {
  const inner = new Map(outer);

  for (const [name, namespace] of Object.entries(attributes)) {
    if (NAMESPACE_ATTRIBUTE.test(name)) {
      inner.set(name.slice(6), namespace);
    }
  }

  return inner;
}

function namesEncoding(declared: string, encoding: ImportTextEncoding) {
  const name = declared.toLowerCase();

  return (
    name === encoding || (name === "utf-16" && encoding.startsWith("utf-16"))
  );
}

function createWalker(schema: XmlSchema, maxDepth: number) {
  const nodes: (XmlNode | undefined)[] = [];
  const scopes: Prefixes[] = [];

  const childOf = (uri: string, local: string): XmlNode | undefined => {
    const siblings = nodes.length === 0 ? schema.root : nodes.at(-1)?.children;

    return siblings !== undefined &&
      uri === schema.namespace &&
      Object.hasOwn(siblings, local)
      ? siblings[local]
      : undefined;
  };

  return {
    current: () => nodes.at(-1),
    open(name: string, attributes: XmlAttributes, declares: boolean) {
      if (nodes.length === maxDepth) {
        throw new WorkbookStopError("xml_unsafe");
      }

      const outer = scopes.at(-1) ?? NO_PREFIXES;
      const prefixes = declares ? prefixesWith(outer, attributes) : outer;

      const colon = name.indexOf(":");
      const uri = prefixes.get(colon === -1 ? "" : name.slice(0, colon));

      if (uri === undefined) {
        throw new WorkbookStopError("workbook_damaged");
      }

      const node = childOf(uri, name.slice(colon + 1));

      if (nodes.length === 0 && node === undefined) {
        throw new WorkbookStopError(
          uri.startsWith(STRICT) ? "workbook_strict" : "workbook_damaged",
        );
      }

      nodes.push(node);
      scopes.push(prefixes);

      node?.open?.(
        attributes,
        (namespace, local) =>
          [...prefixes].flatMap(([prefix, known]) => {
            const value = attributes[`${prefix}:${local}`];

            return prefix === "" || known !== namespace || value === undefined
              ? []
              : [value];
          })[0],
      );
    },
    close() {
      nodes.pop()?.close?.();
      scopes.pop();
    },
  };
}

function createParser(schema: XmlSchema, bounds: WorkbookBounds) {
  const parser = new SaxesParser({
    xmlns: false,
    position: false,
    forceXMLVersion: true,
    defaultXMLVersion: "1.0",
  });

  const walker = createWalker(schema, bounds.workbook.maxXmlDepth);
  const longest = longestRawText(bounds);
  let encoding: ImportTextEncoding = "utf-8";
  let attributes = 0;
  let quiet = 0;
  let declares = false;

  const heard = () => {
    quiet = 0;
  };

  const text = (piece: string) => {
    heard();
    walker.current()?.text?.(piece);
  };

  parser.ENTITIES = FIVE_ENTITIES;

  parser.on("error", () => {
    throw new WorkbookStopError("workbook_damaged");
  });
  parser.on("doctype", () => {
    throw new WorkbookStopError("xml_unsafe");
  });
  parser.on("xmldecl", ({ encoding: declared }) => {
    if (declared !== undefined && !namesEncoding(declared, encoding)) {
      throw new WorkbookStopError("encoding_unknown");
    }
  });
  parser.on("opentagstart", () => {
    heard();
    attributes = 0;
    declares = false;
  });
  parser.on("attribute", ({ name }) => {
    heard();
    declares ||= NAMESPACE_ATTRIBUTE.test(name);
    attributes += 1;

    if (attributes > bounds.workbook.maxXmlAttributes) {
      throw new WorkbookStopError("xml_unsafe");
    }
  });
  parser.on("opentag", ({ name, attributes: found }) => {
    heard();
    walker.open(name, found, declares);
  });
  parser.on("closetag", () => {
    heard();
    walker.close();
  });
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("comment", heard);
  parser.on("processinginstruction", heard);

  return {
    write(content: string, decodedAs: ImportTextEncoding, last: boolean) {
      encoding = decodedAs;
      quiet += content.length;

      const before = quiet;

      parser.write(content);

      if (quiet === before && quiet > longest) {
        throw new WorkbookStopError(
          walker.current()?.text === undefined ? "xml_unsafe" : "cell_exceeded",
        );
      }

      if (last) {
        parser.close();
      }
    },
  };
}

export async function* parseXml(
  member: ZipMember,
  schema: XmlSchema,
  bounds: WorkbookBounds,
): AsyncGenerator<number, void> {
  const parser = createParser(schema, bounds);
  const decode = createDecoder(undefined);

  for await (const block of blocksInParts(contentOf(member))) {
    const decoded = decode(block);

    if (decoded === null) {
      throw new WorkbookStopError("encoding_unknown");
    }

    parser.write(decoded.content, decoded.encoding, block.last);

    yield block.bytes.length;
  }
}

export async function readXml(
  ...given: Parameters<typeof parseXml>
): Promise<void> {
  const blocks = parseXml(...given);
  let block = await blocks.next();

  while (block.done !== true) {
    block = await blocks.next();
  }
}
