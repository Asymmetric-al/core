import path from "node:path";

export class SourceFormatError extends Error {
  readonly kind: "formatter" | "source";

  constructor(
    message: string,
    options?: ErrorOptions & { kind?: "formatter" | "source" },
  ) {
    super(message, options);
    this.name = "SourceFormatError";
    this.kind = options?.kind ?? "formatter";
  }
}

export async function formatSource(
  file: string,
  source: string,
  profile: "trusted" | "managed",
): Promise<string> {
  if (profile !== "trusted" && profile !== "managed") {
    throw new SourceFormatError("Unknown formatter profile");
  }

  const filename = path.resolve(
    import.meta.dirname,
    "../..",
    path.basename(file),
  );

  let result;

  try {
    const { format } = await import("oxfmt");
    const { trustedOptions } = await import("./format-options.mts");

    const options =
      profile === "managed"
        ? { ...trustedOptions, sortPackageJson: false }
        : trustedOptions;

    result = await format(filename, source, options);
  } catch (error) {
    throw new SourceFormatError(
      `Oxfmt failed for ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const { code, errors } = result;

  if (
    profile === "managed" &&
    errors.length === 1 &&
    errors[0]?.message.startsWith("Unsupported file type: ")
  ) {
    return source;
  }

  if (errors.length) {
    throw new SourceFormatError(
      `Oxfmt failed for ${file}: ${errors.map((error) => error.message).join("; ")}`,
      { kind: "source" },
    );
  }

  return code;
}
