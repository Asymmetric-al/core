import { createBudget } from "./bounds";
import type { Budget, WorkbookBounds } from "./bounds";
import { holdFile } from "./file";
import { WorkbookStopError } from "./stop";
import { MAIN_NAMESPACE } from "./tables";
import { detached, unescapeText } from "./text";
import type {
  ImportWorkbookBytes,
  ImportWorkbookContents,
  ImportWorkbookSheet,
} from "./types";
import { readXml } from "./xml";
import { foldPath, openArchive } from "./zip";
import type { ZipArchive, ZipMember } from "./zip";

const SCHEMAS = "http://schemas.openxmlformats.org/";
const TYPES_NAMESPACE = `${SCHEMAS}package/2006/content-types`;
const RELATIONS_NAMESPACE = `${SCHEMAS}package/2006/relationships`;
const OFFICE_RELATION = `${SCHEMAS}officeDocument/2006/relationships`;
const STRICT_RELATION = "http://purl.oclc.org/ooxml/";

const WORKBOOK_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";

const BINARY_TYPE = /sheet\.binary\.macroEnabled\.main$/iu;
const MACRO_TYPE = /ms-excel\.[a-z]+\.macroEnabled\.main\+xml$/iu;
const MACRO_PART = /macrosheet|vbaProject/iu;
const MACRO_FILE = /(?:^|\/)vbaProject\.bin$/iu;

const ENTRY_BYTES = 128;
const MAX_SHEET_NAME_CHARACTERS = 255;

const ZIP_START = Buffer.from("PK\u0003\u0004");
const COMPOUND_START = Buffer.from("D0CF11E0A1B11AE1", "hex");

const IGNORED = [
  ["active_x", /activeX|controlproperties/iu],
  ["charts", /drawingml\.chart\+xml$|chartex\+xml$/iu],
  ["connections", /\.connections\+xml$/iu],
  [
    "embedded_objects",
    /oleObject|officedocument\.package|macroEnabled\.12$|^application\/vnd\.openxmlformats-officedocument\.[a-z]+\.(?:sheet|document|presentation)$/iu,
  ],
  ["external_links", /\.externalLink\+xml$/iu],
  ["notes", /comments\+xml$/iu],
  ["pictures", /^image\//iu],
  ["pivot_tables", /pivot/iu],
  ["query_tables", /queryTable/iu],
] as const;

interface Relation {
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

interface Relations {
  readonly source: string;
  readonly byId: ReadonlyMap<string, Relation>;
}

export interface OpenSheet extends ImportWorkbookSheet {
  readonly member: ZipMember | null;
}

export interface OpenWorkbook {
  readonly sheets: readonly OpenSheet[];
  readonly ignored: ImportWorkbookContents["ignored"];
  readonly from1904: boolean;
  readonly strings: ZipMember | undefined;
  readonly styles: ZipMember | undefined;
  readonly budget: Budget;
}

function damaged(): never {
  throw new WorkbookStopError("workbook_damaged");
}

function checkLengths(
  { workbook }: WorkbookBounds,
  ...names: readonly string[]
): void {
  if (names.some(({ length }) => length > workbook.maxNameLength)) {
    throw new WorkbookStopError("xml_unsafe");
  }
}

async function readTypes(
  archive: ZipArchive,
  bounds: WorkbookBounds,
  budget: Budget,
) {
  const member = archive.find("[Content_Types].xml");
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();

  if (member === undefined) {
    throw new WorkbookStopError("not_a_workbook");
  }

  const add =
    (known: Map<string, string>, key: "Extension" | "PartName") =>
    ({ ContentType: type, [key]: name }: Readonly<Record<string, string>>) => {
      if (type === undefined || name === undefined) {
        damaged();
      }

      checkLengths(bounds, type, name);

      const folded = foldPath(name.replace(/^\//u, ""));

      budget.take(ENTRY_BYTES + (type.length + name.length) * 2);

      if (known.has(folded)) {
        damaged();
      }

      known.set(detached(folded), detached(type));
    };

  await readXml(
    member,
    {
      namespace: TYPES_NAMESPACE,
      root: {
        Types: {
          children: {
            Default: { open: add(defaults, "Extension") },
            Override: { open: add(overrides, "PartName") },
          },
        },
      },
    },
    bounds,
  );

  return (path: string) => {
    const folded = foldPath(path);

    return (
      overrides.get(folded) ??
      defaults.get(folded.slice(folded.lastIndexOf(".") + 1)) ??
      ""
    );
  };
}

function resolveTarget(from: string, target: string): string {
  const segments = target.startsWith("/") ? [] : from.split("/").slice(0, -1);

  for (const segment of target.replace(/^\//u, "").split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) {
        damaged();
      }
    } else if (segment !== ".") {
      segments.push(segment);
    }
  }

  return segments.join("/");
}

async function readRelations(
  archive: ZipArchive,
  source: string,
  bounds: WorkbookBounds,
  budget: Budget,
): Promise<Relations> {
  const folder = source.slice(0, source.lastIndexOf("/") + 1);

  const member = archive.find(
    `${folder}_rels/${source.slice(folder.length)}.rels`,
  );

  const relations = new Map<string, Relation>();

  if (member === undefined) {
    return damaged();
  }

  await readXml(
    member,
    {
      namespace: RELATIONS_NAMESPACE,
      root: {
        Relationships: {
          children: {
            Relationship: {
              open: ({
                Id: id,
                Type: type,
                Target: target,
                TargetMode: mode,
              }) => {
                if (
                  id === undefined ||
                  type === undefined ||
                  target === undefined ||
                  relations.has(id)
                ) {
                  damaged();
                }

                checkLengths(bounds, id, type, target);

                budget.take(
                  ENTRY_BYTES + (id.length + type.length + target.length) * 2,
                );

                if (type.startsWith(STRICT_RELATION)) {
                  throw new WorkbookStopError("workbook_strict");
                }

                relations.set(detached(id), {
                  type: detached(type),
                  target: detached(target),
                  external: mode === "External",
                });
              },
            },
          },
        },
      },
    },
    bounds,
  );

  return { source, byId: relations };
}

const targetOf = (
  { source }: Relations,
  { target, external }: Relation,
): string => (external ? damaged() : resolveTarget(source, target));

function onlyTarget(relations: Relations, kind: string): string | undefined {
  const found = [...relations.byId.values()].filter(
    ({ type }) => type === `${OFFICE_RELATION}/${kind}`,
  );

  const [first] = found;

  if (found.length > 1) {
    damaged();
  }

  return first && targetOf(relations, first);
}

function refuseOtherFormats(
  { members }: ZipArchive,
  types: readonly string[],
): void {
  if (types.some((type) => BINARY_TYPE.test(type))) {
    throw new WorkbookStopError("workbook_binary");
  }

  if (types.some((type) => MACRO_TYPE.test(type))) {
    throw new WorkbookStopError("workbook_macros");
  }

  if (!types.includes(WORKBOOK_TYPE)) {
    throw new WorkbookStopError("not_a_workbook");
  }

  if (
    types.some((type) => MACRO_PART.test(type)) ||
    members.some(({ path }) => MACRO_FILE.test(path))
  ) {
    throw new WorkbookStopError("workbook_macros");
  }
}

function visibilityOf(
  state: string | undefined,
): ImportWorkbookSheet["visibility"] {
  if (state === undefined || state === "visible") {
    return "visible";
  }

  if (state === "hidden") {
    return "hidden";
  }

  return state === "veryHidden" ? "very_hidden" : damaged();
}

async function readSheets(
  archive: ZipArchive,
  path: string,
  member: ZipMember,
  bounds: WorkbookBounds,
  budget: Budget,
) {
  const relations = await readRelations(archive, path, bounds, budget);
  const sheets: OpenSheet[] = [];
  const used = new Set<ZipMember>();
  let from1904 = false;

  const memberOf = (relation: Relation): ZipMember => {
    const found = archive.find(targetOf(relations, relation));

    if (found === undefined || used.has(found)) {
      return damaged();
    }

    used.add(found);

    return found;
  };

  await readXml(
    member,
    {
      namespace: MAIN_NAMESPACE,
      root: {
        workbook: {
          children: {
            workbookPr: {
              open: ({ date1904 }) => {
                from1904 = date1904 === "1" || date1904 === "true";
              },
            },
            sheets: {
              children: {
                sheet: {
                  open: ({ name, state }, qualified) => {
                    const relation = relations.byId.get(
                      qualified(OFFICE_RELATION, "id") ?? "",
                    );

                    if (name === undefined || relation === undefined) {
                      damaged();
                    }

                    const selectable =
                      relation.type === `${OFFICE_RELATION}/worksheet`;

                    budget.take(ENTRY_BYTES + name.length * 2);

                    const sheetName = detached(unescapeText(name));
                    const characters = sheetName.match(/./gsu)?.length ?? 0;

                    if (
                      characters === 0 ||
                      characters > MAX_SHEET_NAME_CHARACTERS
                    ) {
                      damaged();
                    }

                    sheets.push({
                      ordinal: sheets.length + 1,
                      name: sheetName,
                      visibility: visibilityOf(state),
                      selectable,
                      member: selectable ? memberOf(relation) : null,
                    });
                  },
                },
              },
            },
          },
        },
      },
    },
    bounds,
  );

  const partOf = (kind: string) => {
    const target = onlyTarget(relations, kind);

    return target === undefined
      ? undefined
      : (archive.find(target) ?? damaged());
  };

  return {
    sheets: sheets.length === 0 ? damaged() : sheets,
    from1904,
    strings: partOf("sharedStrings"),
    styles: partOf("styles"),
  };
}

export async function openWorkbook(
  source: ImportWorkbookBytes,
  bounds: WorkbookBounds,
): Promise<OpenWorkbook> {
  const bytes = await holdFile(source, bounds.workbook.maxFileBytes);

  if (bytes.subarray(0, COMPOUND_START.length).equals(COMPOUND_START)) {
    throw new WorkbookStopError("workbook_old_or_encrypted");
  }

  if (!bytes.subarray(0, ZIP_START.length).equals(ZIP_START)) {
    throw new WorkbookStopError("not_a_workbook");
  }

  const archive = await openArchive(bytes, bounds.workbook, source.checkpoint);
  const budget = createBudget(bounds.workbook.maxHeldBytes, "tables_exceeded");
  const typeOf = await readTypes(archive, bounds, budget);

  const found = archive.members.map(({ path }) => typeOf(path));

  refuseOtherFormats(archive, found);

  const path = onlyTarget(
    await readRelations(archive, "", bounds, budget),
    "officeDocument",
  );

  const member = path === undefined ? undefined : archive.find(path);

  if (
    path === undefined ||
    member === undefined ||
    typeOf(path) !== WORKBOOK_TYPE
  ) {
    return damaged();
  }

  return {
    ...(await readSheets(archive, path, member, bounds, budget)),
    ignored: IGNORED.flatMap(([kind, pattern]) =>
      found.some((type) => pattern.test(type)) ? [kind] : [],
    ),
    budget,
  };
}
