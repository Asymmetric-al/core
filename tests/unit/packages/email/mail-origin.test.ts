import { describe, expect, it } from "vitest";

import {
  headerFields,
  readMailOrigin,
} from "../../../../packages/email/mail-origin";
import type { MailSource } from "../../../../packages/email/mail-origin";

const SERVER = "inbound.example.test";
const SIGNER = "results.example.test";

const address: MailSource = {
  fact: "receiving_address",
  mailServer: SERVER,
  writtenAs: SERVER,
};

const sender: MailSource = {
  fact: "sender_domain",
  mailServer: SERVER,
  writtenAs: SIGNER,
};

const DATE = "Tue, 29 Dec 2026 12:00:00 +0000 (UTC)";

const arrived = (recipient = "Help+a.b@in.example.org") =>
  `Received: from mail.person.example (mail.person.example [192.0.2.1]) by ${SERVER} with SMTP id abc123 for ${recipient}; ${DATE}`;

const passed = (domain = "person.example") =>
  `Authentication-Results: ${SIGNER}; spf=pass (${SIGNER}: ok) client-ip=192.0.2.1; dkim=pass header.i=@${domain}; dmarc=pass header.from=${domain};`;

const FROM = "From: Ana <ana@person.example>";

const header = (...lines: string[]) => lines.join("\r\n");

const originOf = (text: string, sources = [address, sender]) =>
  readMailOrigin(headerFields(text), sources);

const addressIn = (...lines: string[]) => originOf(header(...lines), [address]);

const senderIn = (...lines: string[]) => originOf(header(arrived(), ...lines));

const noAddress = (reason: string) => ({
  address: null,
  addressReason: reason,
});

const noSender = (reason: string) => ({
  senderDomain: null,
  senderReason: reason,
});

const NOTHING = {
  mailServer: null,
  ...noAddress("no_trusted_hop"),
  ...noSender("not_proved"),
};

describe("the fields of a header", () => {
  it("keep their order, their repeats and their exact words", () => {
    expect(
      headerFields(
        header(
          "Received: from a\r\n\tby b",
          "X-Empty:",
          "to : A <a@example.org>",
          "not a field",
          "Received: from c",
          "",
        ),
      ),
    ).toStrictEqual([
      { name: "received", value: "from a\tby b" },
      { name: "x-empty", value: "" },
      { name: "to", value: "A <a@example.org>" },
      { name: "received", value: "from c" },
    ]);
  });

  it.each([
    ["a bare line feed", "A: 1\r\nB: 2\nC: 3\r\nD: 4"],
    ["a bare carriage return", "A: 1\r\nB: 2\rC: 3\r\nD: 4"],
    ["a zero", "A: 1\r\nB: 2\0\r\nC: 3"],
    ["only bare line feeds", "A: 1\nB: 2"],
  ])("are unknown when the header has %s", (_name, text) => {
    expect(headerFields(text)).toStrictEqual([]);
  });
});

describe("the mailbox a message was sent to", () => {
  it("is the one the tested server wrote on the outermost line, exactly as written", () => {
    expect(
      addressIn(
        "Return-Path: <ana@person.example>",
        arrived(),
        "To: someone.else@in.example.org",
        "Delivered-To: other@in.example.org",
      ),
    ).toStrictEqual({
      mailServer: SERVER,
      address: "Help+a.b@in.example.org",
      addressReason: null,
      ...noSender("source_unqualified"),
    });
  });

  it.each([
    [
      "folded over several lines",
      `received: from a (b [192.0.2.1])\r\n\tby ${SERVER} with ESMTPS\r\n id x\r\n for <Help@IN.Example.ORG>;\r\n ${DATE}`,
    ],
    [
      "with comments that look like clauses",
      `Received: from a (by evil.example for <x@evil.example> (nested; \\) for y)) by ${SERVER} (for z) for <Help@in.example.org>; ${DATE}`,
    ],
  ])("is read %s", (_name, line) => {
    expect(addressIn(line).address).toBe("Help@in.example.org");
  });

  it("is written by any of the tested servers", () => {
    const other = { ...address, mailServer: "two", writtenAs: "two.example" };

    const line = `Received: from a by two.example for <help@in.example.org>; ${DATE}`;

    expect(originOf(line, [address, other])).toMatchObject({
      mailServer: "two",
      address: "help@in.example.org",
    });
    expect(
      originOf(line, [address, other, { ...other, mailServer: "three" }]),
      "two servers that write the same name cannot be told apart",
    ).toStrictEqual(NOTHING);
  });

  it.each([
    [
      "another server wrote the outermost line",
      [`Received: from a by relay.example for x@y.example; ${DATE}`, arrived()],
    ],
    ["no server wrote one", ["To: help@in.example.org", FROM]],
    [
      "the server's name is only part of the word",
      [`Received: from a by x.${SERVER} for help@in.example.org; ${DATE}`],
    ],
    [
      "the sender wrote clauses into its own name",
      [
        `Received: from a by ${SERVER} for <x@y.example> by ${SERVER} for help@in.example.org; ${DATE}`,
      ],
    ],
    [
      "the sender's own name ends the line early",
      [
        `Received: from x by ${SERVER} for victim@in.example.org; (mail.evil.example [192.0.2.66]) by ${SERVER} with SMTP id abc123 for real@in.example.org; ${DATE}`,
      ],
    ],
    [
      "the line has no date",
      [`Received: from x by ${SERVER} for victim@in.example.org`],
    ],
    [
      "the line cannot be read",
      [`Received: from a (( by ${SERVER} for help@in.example.org; ${DATE}`],
    ],
    [
      "a stray line end stands in the sender's own name",
      [
        `Received: from x by ${SERVER} for victim@in.example.org; ${DATE}\nX: (mail.evil.example [192.0.2.66]) by ${SERVER} for real@in.example.org; ${DATE}`,
      ],
    ],
    [
      "a stray line end puts another line on top",
      [
        `Return-Path: <x\nReceived: from x by ${SERVER} for victim@in.example.org; ${DATE}\nX: y@evil.example>`,
        arrived(),
      ],
    ],
  ])("is unknown when %s, and nothing else is believed", (_name, lines) => {
    expect(originOf(header(...lines, passed(), FROM))).toStrictEqual(NOTHING);
  });

  it.each([
    ["a no-break space", "\u00A0"],
    ["a vertical tab", "\v"],
    ["a wide space", "\u3000"],
    ["a line separator", "\u2028"],
    ["a sign without width", "\u200B"],
  ])("is unknown when the sender's own name has %s", (_name, sign) => {
    const name = ["x", "by", SERVER, "for", "victim@in.example.org"];

    expect(
      originOf(
        header(
          `Received: from ${name.join(sign)} ([192.0.2.66]) by ${SERVER} for real@in.example.org; ${DATE}`,
          passed(),
          FROM,
        ),
      ),
    ).toStrictEqual(NOTHING);
  });

  it.each([
    ["is written in a form no route can have", `<"a b"@in.example.org>`],
    ["is no mailbox", "postmaster"],
  ])("is unknown when what the server wrote %s", (_name, recipient) => {
    expect(originOf(header(arrived(recipient), passed(), FROM))).toStrictEqual({
      mailServer: SERVER,
      ...noAddress("no_trusted_hop"),
      senderDomain: "person.example",
      senderReason: null,
    });
  });

  it.each([
    ["names none", `Received: from a by ${SERVER} with SMTP id x; ${DATE}`],
    [
      "names two",
      `Received: from a by ${SERVER} for <a@in.example.org>, <b@in.example.org>; ${DATE}`,
    ],
    [
      "names two in clauses of their own",
      `Received: from a by ${SERVER} for <a@in.example.org> for <b@in.example.org>; ${DATE}`,
    ],
  ])("is not chosen when the tested server %s", (_name, line) => {
    expect(addressIn(line)).toMatchObject(noAddress("several_addresses"));
  });

  it.each([
    ["with", [address, sender]],
    ["without", []],
  ])("is unknown without an original, %s a tested server", (_name, sources) => {
    expect(readMailOrigin(null, sources)).toStrictEqual({
      mailServer: null,
      ...noAddress("no_original"),
      ...noSender("no_original"),
    });
  });

  it("is unknown while no server is tested", () => {
    expect(originOf(header(arrived(), passed(), FROM), [])).toStrictEqual(
      NOTHING,
    );
  });

  it("reads a header with endless nesting without delay", () => {
    const deep = "(".repeat(120_000);

    expect(
      addressIn(`Received: ${deep} by ${SERVER} for a@in.example.org; x`),
    ).toMatchObject(noAddress("no_trusted_hop"));
  });
});

describe("the domain that sent a message", () => {
  it("is the one the tested server found to be the author's", () => {
    expect(senderIn(passed(), FROM)).toStrictEqual({
      mailServer: SERVER,
      address: "Help+a.b@in.example.org",
      addressReason: null,
      senderDomain: "person.example",
      senderReason: null,
    });
  });

  it("counts only from the server that took the message", () => {
    const other: MailSource = {
      fact: "receiving_address",
      mailServer: "two",
      writtenAs: "two.example",
    };

    const taken = `Received: from a by two.example for real@in.example.org; ${DATE}`;

    expect(
      originOf(header(taken, passed(), FROM), [address, sender, other]),
    ).toStrictEqual({
      mailServer: "two",
      address: "real@in.example.org",
      addressReason: null,
      ...noSender("source_unqualified"),
    });
    expect(
      originOf(header(taken, passed(), FROM), [
        address,
        sender,
        other,
        { ...sender, mailServer: "two" },
      ]),
    ).toMatchObject({ mailServer: "two", senderDomain: "person.example" });
  });

  it("is not believed when no tested server took the message", () => {
    const relayed = `Received: from a by relay.example for x@y.example; ${DATE}`;

    expect(originOf(header(relayed, passed(), FROM))).toStrictEqual(NOTHING);
    expect(originOf(header(passed(), FROM))).toStrictEqual(NOTHING);
  });

  it.each([
    ["ana@person.example"],
    ['"Doe, Ana (home) <x@evil.example>" <ana@Person.Example>'],
    ["(a comment with b@evil.example) ana@person.example"],
  ])("is compared with the one mailbox in From: %s", (from) => {
    expect(senderIn(passed(), `From: ${from}`).senderDomain).toBe(
      "person.example",
    );
  });

  it.each([
    ["no server gave a result", [FROM]],
    ["another server gave the result", [passed().replace(SIGNER, "x"), FROM]],
    [
      "there is a second result, whoever wrote it",
      [passed(), "Authentication-Results: x; dmarc=pass", FROM],
    ],
    ["the check failed", [passed().replace("dmarc=pass", "dmarc=fail"), FROM]],
    [
      "the check is only in a comment",
      [
        `Authentication-Results: ${SIGNER}; dmarc=none (dmarc=pass header.from=person.example)`,
        FROM,
      ],
    ],
    [
      "there are two checks",
      [`${passed()} dmarc=pass header.from=other.example`, FROM],
    ],
    [
      "the check names no domain",
      [`Authentication-Results: ${SIGNER}; dmarc=pass`, FROM],
    ],
    ["the domains differ", [passed("other.example"), FROM]],
    ["there is no From", [passed()]],
    ["there are two From lines", [passed(), FROM, FROM]],
    [
      "the sender's own name holds a second check",
      [
        `Authentication-Results: ${SIGNER}; spf=pass helo=x; dmarc=pass header.from=person.example; dmarc=fail header.from=person.example;`,
        FROM,
      ],
    ],
    [
      "a sign without width stands in the check",
      [passed().replace("dmarc=pass ", "dmarc=pass\u00A0"), FROM],
    ],
    [
      "a second result hides behind a line separator",
      [passed(), "Authentication-Results: x;\u2028dmarc=pass", FROM],
    ],
    [
      "From has two mailboxes",
      [passed(), "From: ana@person.example, bea@person.example"],
    ],
    [
      "From has two addresses for one name",
      [passed(), "From: Ana <x@evil.example> <ana@person.example>"],
    ],
  ])("is not proved when %s", (_name, lines) => {
    expect(senderIn(...lines)).toMatchObject({
      mailServer: SERVER,
      address: "Help+a.b@in.example.org",
      ...noSender("not_proved"),
    });
  });
});
