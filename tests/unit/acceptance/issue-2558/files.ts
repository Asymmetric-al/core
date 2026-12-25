export const LETTERS_FILE = [
  "First name,Last name,Email",
  "Zoë,Müller,zoe@example.org",
  "Ana,Reyes,ana@example.org",
  "Søren,Dvo\u0161\u00E1k – “the elder”,",
].join("\r\n");

export const LETTERS = ["Zoë", "Müller", "Søren", "Dvošák – “the elder”"];

const HIGH_1252 = new Map(
  Array.from({ length: 256 }, (_value, byte) => [
    new TextDecoder("windows-1252").decode(new Uint8Array([byte])),
    byte,
  ]),
);

export const windows1252 = (content: string): Uint8Array =>
  Uint8Array.from(content, (letter) => {
    const byte = HIGH_1252.get(letter);

    if (byte === undefined) {
      throw new Error("Windows-1252 has no such letter");
    }

    return byte;
  });

export function utf16(content: string, order: "be" | "le"): Uint8Array {
  const bytes = Buffer.from(`\uFEFF${content}`, "utf-16le");

  return new Uint8Array(order === "be" ? bytes.swap16() : bytes);
}
