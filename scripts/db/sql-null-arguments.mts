import ts from "typescript";

export interface TenantIdName {
  name: string;
  reason: string;
}

export interface NullTenantFunction {
  function: string;
  argument: string;
  nullTenant: "intended" | "unintended";
  meaning: string;
}

export interface DecimalTextArgument {
  function: string;
  argument: string;
  reason: string;
}

export interface SqlArgumentRules {
  tenantIds: {
    reason: string;
    suffix: string;
    otherNames: readonly TenantIdName[];
  };
  tenantArgumentsAcceptingNull: readonly NullTenantFunction[];
  bigintArgumentsAcceptingDecimalText: readonly DecimalTextArgument[];
}

interface SqlArgument {
  function: string;
  name: string;
  type: ts.TypeNode;
}

interface ListedArgument {
  function: string;
  argument: string;
}

interface ListedTypes {
  label: string;
  types: readonly ts.TypeNode[];
}

const PARENTHESIZED = new Set([
  ts.SyntaxKind.ConditionalType,
  ts.SyntaxKind.ConstructorType,
  ts.SyntaxKind.FunctionType,
]);

function propertyName(member: ts.PropertySignature): string {
  const { name } = member;

  return ts.isIdentifier(name) || ts.isStringLiteral(name)
    ? name.text
    : name.getText();
}

const ARGUMENT_FREE = new Set(["never", "Record<PropertyKey, never>"]);

function propertyNamed(
  literal: ts.TypeLiteralNode,
  name: string,
): ts.PropertySignature | undefined {
  return literal.members.find(
    (candidate): candidate is ts.PropertySignature =>
      ts.isPropertySignature(candidate) && propertyName(candidate) === name,
  );
}

function typeLiteralNamed(
  literal: ts.TypeLiteralNode,
  name: string,
): ts.TypeLiteralNode | undefined {
  const type = propertyNamed(literal, name)?.type;

  return type && ts.isTypeLiteralNode(type) ? type : undefined;
}

function typedProperties(
  literal: ts.TypeLiteralNode,
  refusal: string,
): { name: string; type: ts.TypeNode }[] {
  return literal.members.map((member) => {
    if (!ts.isPropertySignature(member) || !member.type) {
      throw new Error(`${refusal}: ${member.getText().replace(/;$/, "")}`);
    }

    return { name: propertyName(member), type: member.type };
  });
}

function isNever(type: ts.TypeNode | undefined): boolean {
  return type?.kind === ts.SyntaxKind.NeverKeyword;
}

function isEmptyMappedType(type: ts.TypeNode): boolean {
  return (
    ts.isMappedTypeNode(type) &&
    isNever(type.typeParameter.constraint) &&
    isNever(type.type)
  );
}

function constituents(type: ts.TypeNode): readonly ts.TypeNode[] {
  return ts.isUnionTypeNode(type) ? type.types : [type];
}

function isNull(type: ts.TypeNode): boolean {
  return (
    ts.isLiteralTypeNode(type) &&
    type.literal.kind === ts.SyntaxKind.NullKeyword
  );
}

function declaredFunctions(schema: ts.TypeLiteralNode) {
  const functions = propertyNamed(schema, "Functions")?.type;

  if (!functions) {
    throw new Error("The generated types have no Database.public.Functions");
  }

  if (isEmptyMappedType(functions)) {
    return [];
  }

  if (!ts.isTypeLiteralNode(functions)) {
    throw new Error(
      `Database.public.Functions is typed ${functions.getText()}, which is not an object type`,
    );
  }

  return typedProperties(
    functions,
    "Database.public.Functions has a member that is not a typed property",
  );
}

function functionArguments(
  name: string,
  declared: ts.TypeNode,
): { name: string; type: ts.TypeNode }[] {
  return constituents(declared).flatMap((variant) => {
    if (!ts.isTypeLiteralNode(variant)) {
      throw new Error(
        ts.isUnionTypeNode(declared)
          ? `SQL function ${name} has a variant typed ${variant.getText()}, which is not an object type`
          : `SQL function ${name} is typed ${variant.getText()}, which is not an object type`,
      );
    }

    const args = propertyNamed(variant, "Args")?.type;

    if (!args) {
      throw new Error(`SQL function ${name} has a variant without Args`);
    }

    if (ARGUMENT_FREE.has(args.getText())) {
      return [];
    }

    if (!ts.isTypeLiteralNode(args)) {
      throw new Error(
        `SQL function ${name} has Args typed ${args.getText()}, which is not an object type`,
      );
    }

    return typedProperties(
      args,
      `SQL function ${name} has an argument that is not a typed property`,
    );
  });
}

function sqlFunctions(source: ts.SourceFile) {
  const database = source.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) &&
      statement.name.text === "Database",
  );

  const schema =
    database && ts.isTypeLiteralNode(database.type)
      ? typeLiteralNamed(database.type, "public")
      : undefined;

  if (!schema) {
    throw new Error("The generated types have no Database.public schema");
  }

  const declared = declaredFunctions(schema);

  const sqlArguments = declared.flatMap((declaration): SqlArgument[] =>
    functionArguments(declaration.name, declaration.type).map((argument) => ({
      function: declaration.name,
      name: argument.name,
      type: argument.type,
    })),
  );

  return {
    names: new Set(declared.map((declaration) => declaration.name)),
    sqlArguments,
  };
}

function pairKey(functionName: string, argument: string): string {
  return JSON.stringify([functionName, argument]);
}

function listedPairs(
  list: readonly ListedArgument[],
  purpose: string,
  names: ReadonlySet<string>,
  sqlArguments: readonly SqlArgument[],
): Map<string, ListedTypes> {
  const pairs = new Map<string, ListedTypes>();

  for (const entry of list) {
    const key = pairKey(entry.function, entry.argument);
    const label = `${entry.function}.${entry.argument}`;

    if (pairs.has(key)) {
      throw new Error(`${label} is listed twice to ${purpose}`);
    }

    if (!names.has(entry.function)) {
      throw new Error(
        `${entry.function} is listed to ${purpose}, but the generated types have no such SQL function`,
      );
    }

    const types = sqlArguments.flatMap((argument) =>
      argument.function === entry.function && argument.name === entry.argument
        ? [argument.type]
        : [],
    );

    if (types.length === 0) {
      throw new Error(
        `${entry.function} has no argument ${entry.argument}, which is listed to ${purpose}`,
      );
    }

    pairs.set(key, { label, types });
  }

  return pairs;
}

export function acceptSqlNullArguments(
  text: string,
  rules: SqlArgumentRules,
): string {
  const source = ts.createSourceFile(
    "supabase.generated.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const { names, sqlArguments } = sqlFunctions(source);

  const isTenantId = (name: string) =>
    name.endsWith(rules.tenantIds.suffix) ||
    rules.tenantIds.otherNames.some((other) => other.name === name);

  for (const other of rules.tenantIds.otherNames) {
    if (!sqlArguments.some((argument) => argument.name === other.name)) {
      throw new Error(
        `No SQL function has the argument ${other.name}, which is listed as a tenant id`,
      );
    }
  }

  const nullTenants = listedPairs(
    rules.tenantArgumentsAcceptingNull,
    "accept a null tenant",
    names,
    sqlArguments,
  );

  for (const entry of rules.tenantArgumentsAcceptingNull) {
    if (!isTenantId(entry.argument)) {
      throw new Error(
        `${entry.function}.${entry.argument} is listed to accept a null tenant, but it is not a tenant id`,
      );
    }
  }

  const decimalText = listedPairs(
    rules.bigintArgumentsAcceptingDecimalText,
    "accept decimal text",
    names,
    sqlArguments,
  );

  for (const { label, types } of decimalText.values()) {
    if (
      !types.every((type) =>
        constituents(type).some(
          (member) => member.kind === ts.SyntaxKind.NumberKeyword,
        ),
      )
    ) {
      throw new Error(
        `${label} is listed to accept decimal text, but it is not a number`,
      );
    }
  }

  const edits = sqlArguments.flatMap((argument) => {
    const key = pairKey(argument.function, argument.name);

    if (isTenantId(argument.name) && !nullTenants.has(key)) {
      return [];
    }

    const members = constituents(argument.type);

    const added = [
      ...(decimalText.has(key) &&
      !members.some((member) => member.kind === ts.SyntaxKind.StringKeyword)
        ? ["string"]
        : []),
      ...(members.some(isNull) ? [] : ["null"]),
    ];

    if (added.length === 0) {
      return [];
    }

    const written = argument.type.getText(source);

    return [
      {
        start: argument.type.getStart(source),
        end: argument.type.getEnd(),
        text: [
          PARENTHESIZED.has(argument.type.kind) ? `(${written})` : written,
          ...added,
        ].join(" | "),
      },
    ];
  });

  const pieces: string[] = [];
  let cursor = 0;

  for (const edit of edits) {
    pieces.push(text.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }

  pieces.push(text.slice(cursor));

  return pieces.join("");
}
