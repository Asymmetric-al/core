import { normalizeDomain, normalizeMailbox } from "./mailbox";

export interface HeaderField {
  name: string;
  value: string;
}

export interface MailSource {
  fact: "receiving_address" | "sender_domain";
  mailServer: string;
  writtenAs: string;
}

interface ReadAddress {
  address: string | null;
  addressReason: "no_original" | "no_trusted_hop" | "several_addresses" | null;
}

interface ReadSender {
  senderDomain: string | null;
  senderReason: "no_original" | "not_proved" | "source_unqualified" | null;
}

export type MailOrigin = { mailServer: string | null } & ReadAddress &
  ReadSender;

const LINE_END = "\r\n";
const STRAY_SIGNS = ["\0", "\r", "\n"];
const FOLD = /\n(?=[\t ])/gu;
const FIELD = /^([!-9;-~]+)[\t ]*:(.*)$/su;
const UNUSUAL_SIGN = /[^\t\P{C}]|[^ \P{Z}]/u;
const ONE_AUTHOR = /^[^<>,:;@]*<([^<>]+)>$/u;
const DMARC = /^dmarc\s*=/iu;
const AUTHOR_DOMAIN = "header.from=";

const noAddress = (
  addressReason: NonNullable<ReadAddress["addressReason"]>,
): ReadAddress => ({ address: null, addressReason });

const noSender = (
  senderReason: NonNullable<ReadSender["senderReason"]>,
): ReadSender => ({ senderDomain: null, senderReason });

export function headerFields(header: string): HeaderField[] {
  const lines = header.split(LINE_END);

  if (lines.some((line) => STRAY_SIGNS.some((sign) => line.includes(sign)))) {
    return [];
  }

  return lines
    .join("\n")
    .replaceAll(FOLD, "")
    .split("\n")
    .flatMap((line) => {
      const [, name, value] = FIELD.exec(line) ?? [];

      return name === undefined || value === undefined
        ? []
        : [{ name: name.toLowerCase(), value: value.trim() }];
    });
}

const valuesOf = (fields: HeaderField[], wanted: string) =>
  fields.flatMap(({ name, value }) => (name === wanted ? [value] : []));

function withoutRemarks(text: string): string | null {
  let kept = "";
  let depth = 0;
  let isQuoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const sign = text.charAt(index);

    if (sign === "\\") {
      if (depth === 0 && !isQuoted) {
        return null;
      }

      index += 1;
    } else if (isQuoted) {
      isQuoted = sign !== '"';
    } else if (sign === "(") {
      depth += 1;
    } else if (sign === ")") {
      depth -= 1;

      if (depth < 0) {
        return null;
      }

      kept += " ";
    } else if (depth === 0) {
      isQuoted = sign === '"';
      kept += sign;
    }
  }

  return depth === 0 && !isQuoted ? kept : null;
}

function partsOf(line: string | undefined): string[] {
  const text = withoutRemarks(line ?? "") ?? "";

  return UNUSUAL_SIGN.test(text) ? [] : text.split(";");
}

const wordsOf = (text: string) => text.split(/[\t ]+/u).filter(Boolean);

function readArrival(fields: HeaderField[], sources: MailSource[]) {
  const [trace = "", ...ends] = partsOf(valuesOf(fields, "received")[0]);
  const words = wordsOf(trace);

  const after = (clause: string) =>
    words.flatMap((word, index) =>
      word.toLowerCase() === clause ? [words.slice(index + 1)] : [],
    );

  const [server, ...otherServers] = after("by");

  const [source, ...namesakes] = sources.filter(
    ({ fact, writtenAs }) =>
      fact === "receiving_address" && writtenAs === server?.[0],
  );

  return source &&
    ends.length === 1 &&
    otherServers.length + namesakes.length === 0
    ? { mailServer: source.mailServer, recipients: after("for") }
    : null;
}

function readAddress([recipient, ...others]: string[][]): ReadAddress {
  const [written, ...rest] = recipient ?? [];

  if (written === undefined || rest.length + others.length > 0) {
    return noAddress("several_addresses");
  }

  const address = normalizeMailbox(written.replace(/^<(.*)>$/u, "$1"));

  return address === null
    ? noAddress("no_trusted_hop")
    : { address, addressReason: null };
}

function authorDomain(from: string): string | null {
  const text = withoutRemarks(from)?.trim() ?? "";
  const mailbox = normalizeMailbox(ONE_AUTHOR.exec(text)?.[1] ?? text);

  return mailbox?.split("@").at(-1) ?? null;
}

function checkedDomain(checks: string[]): string | null {
  const [check, ...otherChecks] = checks.filter((text) => DMARC.test(text));
  const [verdict, ...details] = wordsOf(check?.toLowerCase() ?? "");

  const [domain, ...otherDomains] = details.filter((detail) =>
    detail.startsWith(AUTHOR_DOMAIN),
  );

  return verdict === "dmarc=pass" &&
    domain !== undefined &&
    otherChecks.length + otherDomains.length === 0
    ? normalizeDomain(domain.slice(AUTHOR_DOMAIN.length))
    : null;
}

function readSender(
  fields: HeaderField[],
  sources: MailSource[],
  server: string,
): ReadSender {
  const source = sources.find(
    ({ fact, mailServer }) => fact === "sender_domain" && mailServer === server,
  );

  if (!source) {
    return noSender("source_unqualified");
  }

  const [result, ...otherResults] = valuesOf(fields, "authentication-results");
  const [from = "", ...otherAuthors] = valuesOf(fields, "from");
  const [writer, ...checks] = partsOf(result).map((part) => part.trim());
  const domain = checkedDomain(checks);

  return writer === source.writtenAs &&
    domain !== null &&
    domain === authorDomain(from) &&
    otherResults.length + otherAuthors.length === 0
    ? { senderDomain: domain, senderReason: null }
    : noSender("not_proved");
}

export function readMailOrigin(
  fields: HeaderField[] | null,
  sources: MailSource[],
): MailOrigin {
  if (!fields) {
    return {
      mailServer: null,
      ...noAddress("no_original"),
      ...noSender("no_original"),
    };
  }

  const arrival = readArrival(fields, sources);

  return arrival
    ? {
        mailServer: arrival.mailServer,
        ...readAddress(arrival.recipients),
        ...readSender(fields, sources, arrival.mailServer),
      }
    : {
        mailServer: null,
        ...noAddress("no_trusted_hop"),
        ...noSender("not_proved"),
      };
}
