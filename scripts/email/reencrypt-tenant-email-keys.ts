import { invokedDirectly } from "../lib/invoked-directly.mjs";

export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isPrintableCode(code: unknown): code is string {
  return typeof code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(code);
}

function isIntegerStatus(status: unknown): status is number {
  return typeof status === "number" && Number.isInteger(status);
}

function failureDetail(error: unknown): string {
  if (isObject(error)) {
    const code = "code" in error ? error.code : undefined;
    const status = "status" in error ? error.status : undefined;

    if (isPrintableCode(code)) {
      return `code ${code}`;
    }

    if (isIntegerStatus(status)) {
      return `status ${status}`;
    }
  }

  return "no code";
}

const STOPPED = "Re-encryption stopped before any read:";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface ScriptArguments {
  write: boolean;
  projectRef: string | null;
}

function parseArguments(argv: readonly string[]): ScriptArguments | null {
  const parsed: ScriptArguments = { write: false, projectRef: null };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = argv[index + 1] ?? "";

    if (argument === "--write" && !parsed.write) {
      parsed.write = true;
    } else if (
      argument === "--project-ref" &&
      parsed.projectRef === null &&
      /^[a-z0-9]{1,64}$/.test(value)
    ) {
      parsed.projectRef = value;
      index += 1;
    } else {
      return null;
    }
  }

  return parsed;
}

function databaseAddress(databaseUrl: string | undefined): URL | null {
  if (!databaseUrl || !URL.canParse(databaseUrl)) {
    return null;
  }

  const address = new URL(databaseUrl);

  return address.hostname && ["http:", "https:"].includes(address.protocol)
    ? address
    : null;
}

function hostOfProject(host: string, projectRef: string): boolean {
  return projectRef === "local"
    ? LOOPBACK_HOSTS.has(host)
    : host === `${projectRef}.supabase.co`;
}

function targetRefusal(parsed: ScriptArguments, host: string): string | null {
  if (parsed.write && parsed.projectRef === null) {
    return `${STOPPED} --write needs --project-ref <ref>.`;
  }

  if (parsed.projectRef !== null && !hostOfProject(host, parsed.projectRef)) {
    return `${STOPPED} the database host is not the one --project-ref names.`;
  }

  return null;
}

export async function runReencryption(input: {
  argv: readonly string[];
  databaseUrl: string | undefined;
  reencrypt: (options: { write: boolean }) => Promise<ReencryptionReport>;
  write: (line: string) => void;
}): Promise<number> {
  const parsed = parseArguments(input.argv);

  if (parsed === null) {
    input.write(
      `${STOPPED} run with no argument to scan, or with --write --project-ref <ref> to write.`,
    );

    return 1;
  }

  const address = databaseAddress(input.databaseUrl);

  if (address === null) {
    input.write(
      `${STOPPED} NEXT_PUBLIC_SUPABASE_URL is missing or is not an address.`,
    );

    return 1;
  }

  const host = address.hostname;
  input.write(`Database host: ${host}`);

  if (address.protocol !== "https:" && !LOOPBACK_HOSTS.has(host)) {
    input.write(`${STOPPED} a non-loopback database requires HTTPS.`);

    return 1;
  }

  const refusal = targetRefusal(parsed, host);

  if (refusal !== null) {
    input.write(refusal);

    return 1;
  }

  const write = parsed.write;

  try {
    const report = await input.reencrypt({ write });
    input.write(
      JSON.stringify({
        mode: write ? "write" : "scan",
        changed: report.changed,
        skipped: report.skipped,
        conflicted: report.conflicted,
        unreadable: report.unreadable,
      }),
    );

    return report.unreadable > 0 || (write && report.conflicted > 0) ? 1 : 0;
  } catch (error) {
    if (
      isObject(error) &&
      "code" in error &&
      error.code === "MISSING_ROTATION_KEY"
    ) {
      input.write(`${STOPPED} RESEND_ENCRYPTION_KEY is missing.`);

      return 1;
    }

    input.write(
      `Re-encryption stopped: a read or write failed (${failureDetail(error)}).`,
    );

    return 1;
  }
}

const EMAIL_SOURCE = "../../packages/api/src/email";

type KeyRotationModule = {
  reencryptStoredSecrets: (
    load: () => Promise<object>,
    options: { write: boolean },
  ) => Promise<ReencryptionReport>;
};

function isKeyRotationModule(value: unknown): value is KeyRotationModule {
  return (
    isObject(value) &&
    "reencryptStoredSecrets" in value &&
    typeof value.reencryptStoredSecrets === "function"
  );
}

async function reencrypt(options: {
  write: boolean;
}): Promise<ReencryptionReport> {
  const rotation: unknown = await import(`${EMAIL_SOURCE}/key-rotation.ts`);

  if (!isKeyRotationModule(rotation)) {
    throw new Error("key-rotation.ts does not export the re-encryption.");
  }

  return await rotation.reencryptStoredSecrets(async () => {
    const stores: unknown = await import(`${EMAIL_SOURCE}/sender-secrets.ts`);

    if (
      !isObject(stores) ||
      !("storedTenantEmailKeys" in stores) ||
      !("storedReceivingSecrets" in stores)
    ) {
      throw new Error("sender-secrets.ts does not export the stored secrets.");
    }

    return stores;
  }, options);
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runReencryption({
    argv: process.argv.slice(2),
    databaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    reencrypt,
    write: (line) => console.log(line),
  });
}
