export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
}

function failureDetail(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const { code, status } = error as { code?: unknown; status?: unknown };
    if (typeof code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(code))
      return `code ${code}`;
    if (typeof status === "number" && Number.isInteger(status))
      return `status ${status}`;
  }
  return "no code";
}

export async function runReencryption(input: {
  argv: readonly string[];
  reencrypt: (options: { write: boolean }) => Promise<ReencryptionReport>;
  write: (line: string) => void;
}): Promise<number> {
  const write = input.argv.includes("--write");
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
    return report.unreadable > 0 ? 1 : 0;
  } catch (error) {
    input.write(
      `Re-encryption stopped: a read or write failed (${failureDetail(error)}).`,
    );
    return 1;
  }
}

const EMAIL_SOURCE = "../../packages/api/src/email";

if (import.meta.main) {
  const rotation = (await import(`${EMAIL_SOURCE}/key-rotation.ts`)) as {
    reencryptStoredTenantEmailKeys: (
      store: unknown,
      options: { write: boolean },
    ) => Promise<ReencryptionReport>;
  };
  const settings = (await import(`${EMAIL_SOURCE}/settings-store.ts`)) as {
    storedTenantEmailKeys: unknown;
  };
  process.exitCode = await runReencryption({
    argv: process.argv.slice(2),
    reencrypt: (options) =>
      rotation.reencryptStoredTenantEmailKeys(
        settings.storedTenantEmailKeys,
        options,
      ),
    write: (line) => console.log(line),
  });
}
