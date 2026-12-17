export function likeContainsPattern(term: string): string {
  return `%${term.replaceAll(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

export function postgrestQuoted(value: string): string {
  return `"${value.replaceAll(/[\\"]/g, (character) => `\\${character}`)}"`;
}

export function postgrestTextArray(values: readonly string[]): string {
  return postgrestQuoted(
    `{${values.map((value) => postgrestQuoted(value)).join(",")}}`,
  );
}
