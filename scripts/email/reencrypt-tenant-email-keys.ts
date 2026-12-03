export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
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
      `Re-encryption stopped: ${error instanceof Error ? error.message : "unknown error"}`,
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
