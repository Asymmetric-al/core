import { readFileSync } from "node:fs";

export const statements = (sql: string) =>
  sql
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);

export const upOf = (file: string) => {
  const sql = readFileSync(file, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

export const transactionBody = (file: string) =>
  upOf(`supabase/migrations/${file}`);

export const downOf = (file: string) => {
  const body =
    /^-- Down begins\n(?:-- BEGIN;\n)?([\s\S]+?)\n(?:-- COMMIT;\n)?-- Down ends$/m
      .exec(readFileSync(file, "utf-8"))?.[1]
      ?.replaceAll(/^-- ?/gm, "");

  if (!body) {
    throw new Error(`${file} has no Down block`);
  }

  return body;
};
