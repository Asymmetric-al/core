const MAX_LENGTH = 2048;
const VISIBLE_ASCII = /^[\u0021-\u007E]+$/;

const LOOPBACK =
  /^http:\/\/(?<host>127\.0\.0\.1|\[::1\]|localhost)(?::(?<port>[1-9]\d{0,4}))?(?<rest>[/?].*)?$/;

const WEBSITE = /^https:\/\/[^/?@\\]+(?:[/?]|$)/;
const OUR_FIELDS = ["code", "state", "iss", "error", "error_description"];

function withoutPort(address: string): string | null {
  const { host, port, rest = "" } = LOOPBACK.exec(address)?.groups ?? {};

  return host && Number(port ?? 80) <= 65_535 ? `${host}${rest}` : null;
}

export function isUsableRedirect(address: string): boolean {
  if (
    address.length > MAX_LENGTH ||
    !VISIBLE_ASCII.test(address) ||
    /[#\\]/.test(address) ||
    !URL.canParse(address)
  ) {
    return false;
  }

  if (withoutPort(address) === null && !WEBSITE.test(address)) {
    return false;
  }

  const { searchParams } = new URL(address);

  return OUR_FIELDS.every((name) => !searchParams.has(name));
}

export function redirectMatches(
  listed: readonly string[],
  asked: string,
): boolean {
  if (!isUsableRedirect(asked)) {
    return false;
  }

  const local = withoutPort(asked);

  return listed.some(
    (address) =>
      address === asked || (local !== null && withoutPort(address) === local),
  );
}

export function answerAddress(
  redirectUri: string,
  answer: { state: string | null; iss: string } & (
    | { code: string }
    | { error: string }
  ),
): string {
  const fields = new URLSearchParams(
    "code" in answer ? { code: answer.code } : { error: answer.error },
  );

  if (answer.state !== null) {
    fields.set("state", answer.state);
  }

  fields.set("iss", answer.iss);

  return `${redirectUri}${redirectUri.includes("?") ? "&" : "?"}${fields.toString()}`;
}
