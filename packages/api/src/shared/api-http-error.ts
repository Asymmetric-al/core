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

  constructor(
    status: number,
    message: string,
    /** Response headers the answer carries, such as a refused scope's (JB1). */
    headers?: Readonly<Record<string, string>>,
    code?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.status = status;
    this.headers = headers;
    this.code = code;
    this.name = "ApiHttpError";
  }
}

export class ApiResponseContractError extends ApiHttpError {}

export class ApiOperatorRefusal extends ApiHttpError {}
