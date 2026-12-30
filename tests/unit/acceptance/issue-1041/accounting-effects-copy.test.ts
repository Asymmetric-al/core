import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

const neighbour = "al1053_0123456789ab";

async function exercise(failOn?: "create" | "install" | "installAndDrop") {
  const commands: string[] = [];
  vi.stubEnv(
    "TENANT_GUARD_IT_ADMIN_DATABASE_URL",
    "postgresql://127.0.0.1:1/fixture",
  );
  vi.spyOn(Client.prototype, "connect").mockReturnValue(undefined);
  vi.spyOn(Client.prototype, "end").mockReturnValue(undefined);

  const driver: {
    query: (sql: string) => Promise<{ rows: { name: string }[] }>;
  } = Client.prototype;

  vi.spyOn(driver, "query").mockImplementation((sql) => {
    commands.push(sql);

    if (sql.includes("pg_database")) {
      return Promise.resolve({ rows: [{ name: neighbour }] });
    }

    if (failOn === "installAndDrop" && sql.startsWith("DROP DATABASE")) {
      throw new Error("Fixture cleanup failed");
    }

    if (
      (failOn === "create" && sql.startsWith("CREATE DATABASE")) ||
      ((failOn === "install" || failOn === "installAndDrop") &&
        sql.includes("CREATE OR REPLACE FUNCTION"))
    ) {
      throw new Error("Fixture setup failed");
    }

    return Promise.resolve({ rows: [] });
  });

  const { copyWithBooksOwner } = await import("./accounting-effects-harness");

  return {
    commands,
    drops: () => commands.filter((sql) => sql.startsWith("DROP DATABASE")),
    copyWithBooksOwner,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("accounting database fixtures on a shared server", () => {
  it("leaves an older copy alone and drops its own copy on request", async () => {
    const { copyWithBooksOwner, drops } = await exercise();
    const copy = await copyWithBooksOwner();
    expect(drops()).toStrictEqual([]);
    const name = new URL(copy.url).pathname.slice(1);
    await copy.drop();
    expect(drops()).toStrictEqual([`DROP DATABASE ${name} WITH (FORCE)`]);
  });

  it("releases the new copy if installing the owner fails", async () => {
    const { copyWithBooksOwner, commands, drops } = await exercise("install");
    await expect(copyWithBooksOwner()).rejects.toThrow("Fixture setup failed");
    const create = commands.find((sql) => sql.startsWith("CREATE DATABASE"));
    const name = create?.split(" ")[2];
    expect(name).toMatch(/^al1053_[a-f0-9]{12}$/);
    expect(drops()).toStrictEqual([`DROP DATABASE ${name} WITH (FORCE)`]);
  });

  it("reports both failures when the new copy cannot be released after setup fails", async () => {
    const { copyWithBooksOwner, drops } = await exercise("installAndDrop");
    await expect(copyWithBooksOwner()).rejects.toMatchObject({
      name: "AggregateError",
      errors: [
        { message: "Fixture setup failed" },
        { message: "Fixture cleanup failed" },
      ],
    });
    expect(drops()).toHaveLength(1);
  });

  it("does not drop anything when the database creation fails", async () => {
    const { copyWithBooksOwner, drops } = await exercise("create");
    await expect(copyWithBooksOwner()).rejects.toThrow("Fixture setup failed");
    expect(drops()).toStrictEqual([]);
  });
});
