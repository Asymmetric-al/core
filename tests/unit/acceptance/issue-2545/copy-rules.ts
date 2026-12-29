import { FIXED_TERMS, GIFT_FILE_COPY, RATIFIED_COPY } from "./copy-allowlist";
import { read } from "./harness";

export const GLOSSARY = "docs/features/imports-migration/CONTEXT.md";

export interface DataToolsString {
  readonly text: string;
  readonly about?: string;
}

export interface AvoidEntry {
  readonly words: string;
  readonly headword: string;
  readonly qualifier?: string;
}

const REFUSED_ANYWHERE = new Set(["Data tools", "dry run"]);

const REFUSED_BARE = ["run", "batch", "map", "dedupe", "upsert"];

const ONE_CONCEPT = new Set([
  "alias",
  "blocked",
  "census",
  "deadline",
  "default",
  "defaults",
  "done",
  "ended",
  "error",
  "extension",
  "failed",
  "preview",
  "quarantine",
  "reversal",
  "snapshot",
  "staging",
  "transfer",
]);

function splitAlternatives(line: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (const character of line) {
    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      if (character === "(") {
        depth += 1;
      } else if (character === ")") {
        depth -= 1;
      }

      current += character;
    }
  }

  return [...parts, current].map((part) => part.trim());
}

export function readGlossary(text = read(GLOSSARY)) {
  const headwords: string[] = [];
  const avoid: AvoidEntry[] = [];

  for (const line of text.split("\n")) {
    const headword = /^\*\*(.+)\*\*:$/.exec(line)?.[1];
    const alternatives = /^_Avoid_: (.+)$/.exec(line)?.[1];

    if (headword !== undefined) {
      headwords.push(headword);
    }

    if (alternatives !== undefined) {
      const owner = headwords.at(-1);

      if (owner === undefined) {
        throw new Error("The glossary has an Avoid line before any term");
      }

      for (const alternative of splitAlternatives(alternatives)) {
        const [, phrase = alternative, qualifier] =
          /^(.*?)\s*\((.*)\)$/.exec(alternative) ?? [];

        const words = phrase.replaceAll(/["“”`]/g, "").replace(/^bare /, "");

        avoid.push(
          qualifier === undefined
            ? { words, headword: owner }
            : { words, headword: owner, qualifier },
        );
      }
    }
  }

  return { headwords, avoid };
}

export type AvoidScope = "anywhere" | "outside the allowlist" | "its own term";

export function scopeOf({ words, qualifier }: AvoidEntry): AvoidScope {
  if (REFUSED_ANYWHERE.has(words)) {
    return "anywhere";
  }

  if (ONE_CONCEPT.has(words.toLowerCase())) {
    return "outside the allowlist";
  }

  if (qualifier !== undefined) {
    return "its own term";
  }

  return /\s/.test(words) ? "anywhere" : "outside the allowlist";
}

const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .replaceAll(/[’‘]/g, "'")
    .replaceAll("\u00AD", "")
    .replaceAll(/[\u2010-\u2013\u2043\u2212]/g, "-")
    .replaceAll(/\s+/g, " ")
    .trim();

function without(text: string, phrases: readonly RegExp[]): string {
  let left = text;

  for (const phrase of phrases) {
    left = left.replaceAll(phrase, "|");
  }

  return left;
}

function phrasePattern(words: string, flags: string): RegExp {
  const body = normalize(words)
    .split(/[\s-]+/)
    .map((word) => word.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
    .join(String.raw`[\s-]+`);

  return new RegExp(
    String.raw`(?<![\p{L}\p{N}])${body}(?:s|es)?(?![\p{L}\p{N}])`,
    flags,
  );
}

const FIXED_SPELLINGS = FIXED_TERMS.map((term) => ({
  term,
  pattern: phrasePattern(term, "giu"),
}));

const barePattern = (word: string) =>
  new RegExp(
    String.raw`(?<![\p{L}\p{N}])${word}(?:s|es|d|ed|ped)?(?![\p{L}\p{N}])`,
    "iu",
  );

export function ratifiedCopy(headwords: readonly string[]): string[] {
  return [...headwords, ...Object.values(RATIFIED_COPY).flat()];
}

export function copyProblems(
  strings: readonly DataToolsString[],
  glossary = readGlossary(),
): string[] {
  const ratified = ratifiedCopy(glossary.headwords).map(normalize);
  const labels = new Set(ratified);

  const phrases = ratified
    .filter((label) => label.includes(" "))
    .sort((a, b) => b.length - a.length)
    .map((label) => phrasePattern(label, "giu"));

  return strings.flatMap(({ text: given, about }) => {
    const text = normalize(given);

    const allowed =
      about === GIFT_FILE_COPY.about
        ? without(
            text.replaceAll(GIFT_FILE_COPY.sentence, "|"),
            GIFT_FILE_COPY.contexts,
          )
        : text;

    const remaining = labels.has(text) ? "" : without(allowed, phrases);

    const refused = new Set<string>();

    for (const { term, pattern } of FIXED_SPELLINGS) {
      for (const [written] of text.matchAll(pattern)) {
        if (written !== term && written !== `${term}s`) {
          refused.add(`says "${written}" instead of "${term}"`);
        }
      }
    }

    if (about !== undefined && !glossary.headwords.includes(about)) {
      refused.add(`names ${about}, which is not a glossary term`);
    }

    for (const word of REFUSED_BARE) {
      if (barePattern(word).test(remaining)) {
        refused.add(`uses a bare "${word}"`);
      }
    }

    for (const entry of glossary.avoid) {
      const scope = scopeOf(entry);
      const flags = entry.words === "Data tools" ? "u" : "iu";
      const pattern = phrasePattern(entry.words, flags);

      const terms = glossary.headwords
        .filter((headword) => pattern.test(headword))
        .map((headword) => phrasePattern(headword, "giu"));

      const searched = scope === "anywhere" ? without(text, terms) : remaining;

      if (
        (scope !== "its own term" || about === entry.headword) &&
        pattern.test(searched)
      ) {
        const qualifier = entry.qualifier ? ` (${entry.qualifier})` : "";
        refused.add(
          `uses "${entry.words}"${qualifier}, avoided for ${entry.headword}`,
        );
      }
    }

    return [...refused].map((reason) => `${JSON.stringify(given)} ${reason}`);
  });
}
