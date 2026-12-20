export const mailboxHeaders = [
  ['"Evil <other@example.org>" <real@example.org>', "real@example.org"],
  ["Evil <other@example.org> <Real@Example.org>  ", "real@example.org"],
  ["Name <real@example.org>", "real@example.org"],
  ["Real@Example.org", "real@example.org"],
  ["  real@example.org\t", "real@example.org"],
] as const;

export const invalidMailboxHeaders = [
  "Evil <other@example.org> real@example.org",
  "<other@example.org> trailing",
  "real@example.org, other@example.org",
  "Name <not an address>",
  "Name <>",
  "real@localhost",
  "",
  "   ",
] as const;

export const invalidDomainCharacters = [
  "user@exämple.org",
  "user@exam!ple.org",
  "user@exa_mple.org",
  "user@sub.example。org",
  "us。er@example.org",
  "us‍er@example.org",
  "user⁠@example.org",
  "​user@example.org",
  "user@example.org​",
] as const;

export const validDomainLabels = [
  "user@xn--exmple-cua.org",
  "user@sub-1.example.org",
  "user@123.example.org",
] as const;

export const invalidBareMailboxes = [
  "x<blocked@example.com>",
  "<blocked@example.com>",
  "blocked@example.com>",
  "Name blocked@example.com",
  "a,b@example.com",
  "blocked@example.com,other@example.com",
  "a;b@example.com",
  '"a"@example.com',
  '"a b"@example.com',
  "a(b)@example.com",
  "a:b@example.com",
  "a\\b@example.com",
  "a[b]@example.com",
  " blocked@example.com",
  "blocked@example.com\n",
  "a\tb@example.com",
  "a\u0000b@example.com",
  "a\u007Fb@example.com",
  "a\u00A0b@example.com",
  "x@y@example.com",
  "@example.com",
  "blocked@",
  "blocked",
  "blocked@example",
  "blocked@.com",
  "blocked@example.",
  "",
] as const;

export const validBareMailboxes = [
  "blocked@example.com",
  "Donor@Example.org",
  "o'brien@example.com",
  "a.b+c@sub.example.org",
  "a*b@example.test",
  "a%b@example.test",
  "a_b@example.test",
  "josé@example.org",
] as const;

export const nonNormalizedMailboxes = [
  "ｕser@example.test",
  "ﬁle@example.test",
  "user@ｅxample.test",
  "user⁵@example.test",
  "josé@example.org",
] as const;

export const nonTextHeaders = [42, null, ["real@example.org"]] as const;

export const inboundMailboxSpellings = [
  ...mailboxHeaders.map(([value]) => value),
  ...invalidMailboxHeaders,
  ...invalidDomainCharacters,
  ...validDomainLabels,
  ...invalidBareMailboxes,
  ...validBareMailboxes,
  ...nonNormalizedMailboxes,
  ...nonTextHeaders,
] as const;
