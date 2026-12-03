export interface ReencryptionReport {
  changed: number;
  skipped: number;
  conflicted: number;
  unreadable: number;
}

export async function runReencryption(input: {
  reencrypt: () => Promise<ReencryptionReport>;
  write: (line: string) => void;
}): Promise<number> {
  try {
    const report = await input.reencrypt();
    input.write(
      JSON.stringify({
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
    ) => Promise<ReencryptionReport>;
  };
  const settings = (await import(`${EMAIL_SOURCE}/settings-store.ts`)) as {
    storedTenantEmailKeys: unknown;
  };
  process.exitCode = await runReencryption({
    reencrypt: () =>
      rotation.reencryptStoredTenantEmailKeys(settings.storedTenantEmailKeys),
    write: (line) => console.log(line),
  });
}
