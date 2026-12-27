export function mapFundAndTaxErrorStatus(code: string | undefined): number {
  if (code === "42501") {
    return 403;
  }

  if (code === "P0002") {
    return 404;
  }

  if (code === "22023" || code === "22P02") {
    return 400;
  }

  if (
    code === "40001" ||
    code === "23505" ||
    code === "23514" ||
    code === "55000"
  ) {
    return 409;
  }

  return 500;
}

export function mapPaymentAndSourceCodeErrorStatus(
  code: string | undefined,
): number {
  if (code === "42501") {
    return 403;
  }

  if (code === "P0002") {
    return 404;
  }

  if (code === "22023") {
    return 400;
  }

  if (code === "23505" || code === "23503") {
    return 409;
  }

  return 500;
}
