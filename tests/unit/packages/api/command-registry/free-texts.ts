import { z } from "zod";

const MACHINE_FORMATS = new Set(["date"]);

const MACHINE_PATTERNS = new Map([
  [
    "a calendar date, as in 2026-01-31",
    String.raw`^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))$`,
  ],
  [
    "the number of an account, as the database's own check takes it: digits, dots and dashes",
    String.raw`^\d(?:[\d.-]{0,18}\d)?$`,
  ],
]);

const SAYS_WHAT_IT_TAKES = [
  "type",
  "enum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "$ref",
];

const KNOWN = new Set([
  ...SAYS_WHAT_IT_TAKES,
  "$schema",
  "$defs",
  "description",
  "format",
  "pattern",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "items",
  "prefixItems",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
]);

const nodeSchema = z.record(z.string(), z.unknown());

type Node = z.infer<typeof nodeSchema>;

const partsOf = (value: unknown): unknown[] =>
  value === undefined ? [] : [value].flat();

function isMachineText({ format, pattern, ...node }: Node): boolean {
  if (Object.hasOwn(node, "enum") || Object.hasOwn(node, "const")) {
    return true;
  }

  const known = [
    ...partsOf(format).map((name) => MACHINE_FORMATS.has(String(name))),
    ...partsOf(pattern).map((text) =>
      [...MACHINE_PATTERNS.values()].includes(String(text)),
    ),
  ];

  return known.length > 0 && !known.includes(false);
}

function requireKnownKeywords(node: Node, field: string) {
  const unknown = Object.keys(node).filter((keyword) => !KNOWN.has(keyword));

  if (unknown.length > 0) {
    throw new Error(
      `The check for typed text doesn't know ${unknown.join(", ")} at ${field}. Decide what it lets through first.`,
    );
  }
}

interface Place {
  readonly field: string;
  readonly isWrittenByCore: boolean;
  readonly followed: readonly string[];
}

export function freeTexts(root: unknown): string[] {
  const definitions = nodeSchema.safeParse(
    nodeSchema.safeParse(root).data?.$defs,
  ).data;

  const targets = new Map<unknown, unknown>([
    ["#", root],
    ...Object.entries(definitions ?? {}).map(
      ([name, target]) => [`#/$defs/${name}`, target] as const,
    ),
  ]);

  function search(schema: unknown, place: Place): string[] {
    if (schema === false) {
      return [];
    }

    const node = nodeSchema.safeParse(schema).data;

    if (
      !node ||
      !SAYS_WHAT_IT_TAKES.some((word) => Object.hasOwn(node, word))
    ) {
      return [place.field];
    }

    requireKnownKeywords(node, place.field);

    const types = partsOf(node.type);
    const inside = { ...place, isWrittenByCore: false };

    const isOpen =
      (types.includes("object") &&
        (node.additionalProperties === undefined ||
          (node.additionalProperties !== false &&
            node.propertyNames === undefined))) ||
      (types.includes("array") &&
        node.items === undefined &&
        partsOf(node.prefixItems).length !== node.maxItems);

    const isPlainId =
      place.isWrittenByCore &&
      node.format === undefined &&
      node.pattern === undefined &&
      types.every((type) => type === "string" || type === "null");

    const isTyped =
      types.includes("string") && !isPlainId && !isMachineText(node);

    const references = partsOf(node.$ref).filter(
      (reference) => !place.followed.includes(String(reference)),
    );

    return [
      ...(isOpen || isTyped ? [place.field] : []),
      ...Object.entries(nodeSchema.parse(node.properties ?? {})).flatMap(
        ([field, part]) =>
          search(part, {
            ...place,
            field,
            isWrittenByCore: field.endsWith("Id"),
          }),
      ),
      ...[
        node.items,
        node.prefixItems,
        node.anyOf,
        node.oneOf,
        node.allOf,
        node.propertyNames,
        node.additionalProperties,
      ]
        .flatMap(partsOf)
        .flatMap((part) => search(part, inside)),
      ...references.flatMap((reference) =>
        search(targets.get(reference), {
          ...inside,
          followed: [...place.followed, String(reference)],
        }),
      ),
    ];
  }

  return [
    ...new Set(
      search(root, {
        field: "the whole answer",
        isWrittenByCore: false,
        followed: [],
      }),
    ),
  ];
}

export function requireNoLooseRecord(answer: z.ZodType) {
  z.toJSONSchema(answer, {
    override: ({ zodSchema: { _zod: zod } }) => {
      if (
        zod.def.type === "record" &&
        "mode" in zod.def &&
        zod.def.mode === "loose"
      ) {
        throw new Error(
          "A loose record takes keys that its published schema doesn't show.",
        );
      }
    },
  });
}
