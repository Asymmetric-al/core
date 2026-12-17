import { isRecord } from "../../../../../packages/api/src/shared/json-coerce.ts";
import path from "node:path";

const count = Number(process.argv[2]);
const adminDir = path.resolve(import.meta.dirname, "../../../../../apps/admin");

process.chdir(adminDir);

process.env.PAYLOAD_DISABLE_SCHEMA_PUSH = "1";

const { getPayload } =
  await import("../../../../../apps/admin/node_modules/payload/dist/index.js");

const { default: config } =
  await import("../../../../../apps/admin/payload.config.ts");

const { migrations } = await import(
  path.join(adminDir, "src", "migrations", "index.ts")
);

const payload = await getPayload({ config, importMap: {} });
let code = 0;

try {
  const selected = Number.isInteger(count)
    ? migrations.slice(0, count)
    : migrations;

  await payload.db.migrate({ migrations: selected });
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
