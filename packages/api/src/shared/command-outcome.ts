const ROLLED_BACK = new Set(["40001", "40P01", "55P03", "57014"]);

const STATEMENT_CLASS = /^(22|23|42|P0)[0-9A-Z]{3}$/;

export function provesRollback(code: string | null | undefined): boolean {
  return !!code && (ROLLED_BACK.has(code) || STATEMENT_CLASS.test(code));
}
