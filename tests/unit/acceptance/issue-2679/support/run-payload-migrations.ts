import { isRecord } from "../../../../../packages/api/src/shared/json-coerce.ts";
import path from "node:path";

const count = Number(process.argv[2]);
const adminDir = path.resolve(import.meta.dirname, "../../../../../apps/admin");

process.chdir(adminDir);

process.env.PAYLOAD_DISABLE_SCHEMA_PUSH = "1";

const { getPayload, readMigrationFiles } =
  await import("../../../../../apps/admin/node_modules/payload/dist/index.js");

const { default: config } =
  await import("../../../../../apps/admin/payload.config.ts");

const { migrations } =
  await import("../../../../../apps/admin/src/migrations/index.ts");

const payload = await getPayload({ config, importMap: {} });
let code = 0;

try {
  const selected = Number.isInteger(count)
    ? migrations.slice(0, count)
    : migrations;

  const files = await readMigrationFiles({ payload });

  const steps = selected.map(({ name, up, down }) => {
    const file = files.find((entry) => entry.name === name);

    if (!file || file.up !== up || file.down !== down) {
      throw new Error(`Payload migration differs from the registry: ${name}`);
    }

    return file;
  });

  await (process.argv[2] === "down"
    ? payload.db.migrateDown()
    : payload.db.migrate({ migrations: steps }));

  process.stdout.write("MIGRATED\n");
} catch (error) {
  code = 1;
  process.stdout.write(
    `MIGRATION_ERROR ${JSON.stringify(String(isRecord(error) ? (error.message ?? error) : error))}\n`,
  );
} finally {
  await payload.destroy().catch(() => undefined);
}

process.exit(code);
