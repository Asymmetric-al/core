const REVEALED =
  /<div hidden id="S:([\da-f]+)">((?:(?!<\/div><script>)[\s\S])*)<\/div><script>(?:\$RB=\[\];\$RV=(?:(?!<\/script>)[\s\S])*?)?\$RC\("B:\1","S:\1"\)<\/script>/g;

const TIMER =
  "<script>requestAnimationFrame(function(){$RT=performance.now()});</script>";

const PLACE =
  /<!--\$\?--><template id="B:([\da-f]+)"><\/template>((?:(?!<!--\/?[$&])[\s\S])*)<!--\/\$-->/g;

const PIECE = /<[^>]*>|[^<]+/g;

type Part = { piece: string; inside: Part[] };

function partsOf(html: string) {
  const whole: Part = { piece: "", inside: [] };
  const open = [whole];

  for (const [piece] of html.matchAll(PIECE)) {
    const around = open.at(-1);

    if (!around) {
      return null;
    }

    if (piece.startsWith("</")) {
      open.pop();
      continue;
    }

    const part = { piece, inside: [] };
    around.inside.push(part);

    if (/^<[a-z]/i.test(piece) && !piece.endsWith("/>")) {
      open.push(part);
    }
  }

  return open.length === 1 ? whole.inside : null;
}

function onlyAddsTo(first: Part[] | null, late: Part[] | null): boolean {
  if (!first || !late) {
    return false;
  }

  let next = 0;

  return first.every(({ piece, inside }) => {
    next =
      late.findIndex(
        (part, place) =>
          place >= next &&
          part.piece === piece &&
          onlyAddsTo(inside, part.inside),
      ) + 1;

    return next > 0;
  });
}

export function lateInPlace(html: string) {
  let page = html.replace(TIMER, "");

  for (const [part, id, content = ""] of html.matchAll(REVEALED)) {
    const [place, , first = ""] =
      [...page.matchAll(PLACE)].find((found) => found[1] === id) ?? [];

    if (
      place &&
      !first.includes("<script") &&
      onlyAddsTo(partsOf(first), partsOf(content))
    ) {
      page = page
        .replace(part, "")
        .replace(place, () => `<!--$-->${content}<!--/$-->`);
    }
  }

  return page;
}
