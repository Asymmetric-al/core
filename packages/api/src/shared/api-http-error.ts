export interface SafeOutcome {
  readonly code: string;
  readonly nextStep: string;
  readonly present?:
    | Readonly<
        Record<
          string,
          string | number | boolean | readonly string[] | readonly number[]
        >
      >
    | undefined;
}

export interface ApiHttpErrorOptions extends ErrorOptions {
  readonly safeOutcome?: SafeOutcome;
}

/**
 * Browser-safe HTTP error type.
 *
 * Kept free of `next/server` (and any other server-only import) so modules
 * that only need to throw typed HTTP errors — capability predicates, policy
 * helpers, preference resolution — can be pulled into client component
 * bundles without dragging server runtime modules along. Response
 * normalization stays in `./http-errors`, which re-exports this class for
 * server-side consumers.
 */
export class ApiHttpError extends Error {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly code?: string;
  readonly safeOutcome?: SafeOutcome;

  constructor(
    status: number,
    message: string,
    /** Response headers the answer carries, such as a refused scope's (JB1). */
    headers?: Readonly<Record<string, string>>,
    code?: string,
    options?: ApiHttpErrorOptions,
  ) {
    super(message, options);
    this.status = status;
    this.headers = headers;
    this.code = code;
    this.safeOutcome = options?.safeOutcome;
    this.name = "ApiHttpError";
  }
}
