const TEXT_NODE = 3;

const LEFT_OUT = new Set(["head", "noscript", "script", "style", "template"]);

const PARAGRAPHS = new Set([
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ol",
  "p",
  "pre",
  "table",
  "ul",
]);

const LINES = new Set([
  "address",
  "article",
  "div",
  "footer",
  "header",
  "hr",
  "section",
  "tr",
]);

function linkTarget(element: Element): string {
  const address = (element.getAttribute("href") ?? "")
    .trim()
    .replace(/^mailto:/i, "");

  return address === "" || element.textContent.includes(address)
    ? ""
    : ` (${address})`;
}

function around(element: Element): [before: string, after: string] {
  switch (element.localName) {
    case "br": {
      return ["\n", ""];
    }

    case "li": {
      return ["\n- ", ""];
    }

    case "a": {
      return ["", linkTarget(element)];
    }

    case "td":
    case "th": {
      return ["", " "];
    }

    default: {
      const gap = PARAGRAPHS.has(element.localName) ? "\n\n" : "\n";

      return gap === "\n\n" || LINES.has(element.localName)
        ? [gap, gap]
        : ["", ""];
    }
  }
}

type Step = { write: string } | { visit: Node };

function htmlToText(html: string): string {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const waiting: Step[] = [{ visit: body }];
  const parts: string[] = [];

  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if ("write" in next) {
      parts.push(next.write);
    } else if (next.visit.nodeType === TEXT_NODE) {
      parts.push((next.visit.textContent ?? "").replaceAll(/\s+/g, " "));
    } else if (
      next.visit instanceof Element &&
      !LEFT_OUT.has(next.visit.localName)
    ) {
      const [before, after] = around(next.visit);
      const inside = [...next.visit.childNodes].reverse();
      parts.push(before);
      waiting.push({ write: after }, ...inside.map((visit) => ({ visit })));
    }
  }

  return parts
    .join("")
    .replaceAll(/[^\S\n]+/g, " ")
    .replaceAll(/ ?\n ?/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}

export function messageText({
  text,
  html,
}: {
  text: string;
  html: string | null;
}): string {
  return text.trim() === "" && html !== null ? htmlToText(html) : text.trim();
}
