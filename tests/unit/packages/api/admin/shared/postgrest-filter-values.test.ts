import { describe, expect, it } from "vitest";

import {
  likeContainsPattern,
  postgrestQuoted,
  postgrestTextArray,
} from "../../../../../../packages/api/src/admin/shared/postgrest-filter-values";

describe("likeContainsPattern: a term as a LIKE pattern that matches it literally anywhere (AL-2681)", () => {
  it.each([
    ["plain", "alice", "%alice%"],
    [
      "an underscore is escaped, never one-character wildcard",
      "a_b",
      "%a\\_b%",
    ],
    ["a percent sign is escaped, never a wildcard", "100%", "%100\\%%"],
    ["a backslash is escaped, never the LIKE escape", "a\\b", "%a\\\\b%"],
    ["a double quote is left to the quoting step", 'a"b', '%a"b%'],
    ["a comma is ordinary", "a,b", "%a,b%"],
    ["an opening parenthesis is ordinary", "a(b", "%a(b%"],
    ["a closing parenthesis is ordinary", "a)b", "%a)b%"],
    ["a dot is ordinary", "a.b", "%a.b%"],
    ["a colon is ordinary", "a:b", "%a:b%"],
    [
      "an asterisk is left as it is: PostgREST reads it as % and gives no escape for it",
      "a*b",
      "%a*b%",
    ],
    ["a mix of every special character", '_%\\",().:*', '%\\_\\%\\\\",().:*%'],
    [
      "a term of only spaces is kept as it is (trimming is the caller's concern)",
      "   ",
      "%   %",
    ],
  ])("%s", (_title, term, pattern) => {
    expect(likeContainsPattern(term)).toBe(pattern);
  });
});

describe("postgrestQuoted: a value as a PostgREST double-quoted literal for or(...) and in.(...) (AL-2681)", () => {
  it.each([
    ["plain", "alice", '"alice"'],
    ["an underscore is ordinary inside quotes", "a_b", '"a_b"'],
    ["a percent sign is ordinary inside quotes", "100%", '"100%"'],
    ["a backslash is escaped with a backslash", "a\\b", '"a\\\\b"'],
    ["a double quote is escaped with a backslash", 'a"b', '"a\\"b"'],
    ["a comma is held inside the quotes", "a,b", '"a,b"'],
    ["an opening parenthesis is held inside the quotes", "a(b", '"a(b"'],
    ["a closing parenthesis is held inside the quotes", "a)b", '"a)b"'],
    ["a dot is held inside the quotes", "a.b", '"a.b"'],
    ["a colon is held inside the quotes", "a:b", '"a:b"'],
    ["an asterisk is held inside the quotes", "a*b", '"a*b"'],
    ["a mix of every special character", '_%\\",().:*', '"_%\\\\\\",().:*"'],
    ["a term of only spaces", "   ", '"   "'],
    ["an empty value", "", '""'],
    [
      "a filter injection attempt stays one value",
      "x),or(tenant_id.neq.0",
      '"x),or(tenant_id.neq.0"',
    ],
  ])("%s", (_title, value, quoted) => {
    expect(postgrestQuoted(value)).toBe(quoted);
  });

  it("quotes a LIKE pattern so PostgREST unquotes it to the exact pattern: backslashes double once more", () => {
    expect(postgrestQuoted(likeContainsPattern('a_\\"'))).toBe(
      '"%a\\\\_\\\\\\\\\\"%"',
    );
  });
});

describe("postgrestTextArray: a text[] array literal quoted for PostgREST or(...) filters (AL-2681)", () => {
  it.each([
    ["plain element", ["receipt"], String.raw`"{\"receipt\"}"`],
    ["literal null stays a string element", ["null"], String.raw`"{\"null\"}"`],
    ["literal NULL stays a string element", ["NULL"], String.raw`"{\"NULL\"}"`],
    ["underscore and percent", ["a_b%c"], String.raw`"{\"a_b%c\"}"`],
    ["backslash", ["a\\b"], String.raw`"{\"a\\\\b\"}"`],
    ["double quote", ['a"b'], String.raw`"{\"a\\\"b\"}"`],
    ["comma and braces", ["a,b{c}d"], String.raw`"{\"a,b{c}d\"}"`],
    [
      "filter injection attempt",
      ['vip},subject.eq."pwn'],
      String.raw`"{\"vip},subject.eq.\\\"pwn\"}"`,
    ],
    [
      "multiple elements",
      ["vip", "year-end"],
      String.raw`"{\"vip\",\"year-end\"}"`,
    ],
  ])("%s", (_title, values, literal) => {
    expect(postgrestTextArray(values)).toBe(literal);
  });
});
