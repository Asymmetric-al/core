const REVEALED =
  /<div hidden id="S:([\da-f]+)">((?:(?!<\/div><script>)[\s\S])*)<\/div><script>(?:\$RB=\[\];\$RV=(?:(?!<\/script>)[\s\S])*?)?\$RC\("B:\1","S:\1"\)<\/script>/g;

const TIMER =
  "<script>requestAnimationFrame(function(){$RT=performance.now()});</script>";

const PLACE =
  /<!--\$\?--><template id="B:([\da-f]+)"><\/template>((?:(?!<!--\/?[$&])[\s\S])*)<!--\/\$-->/g;

const PIECE = /<[^>]*>|[^<]+/g;

function onlyAddsTo(first: string, late: string) {
  const pieces: string[] = late.match(PIECE) ?? [];
  let next = 0;

  return (first.match(PIECE) ?? []).every((piece) => {
    next = pieces.indexOf(piece, next) + 1;

    return next > 0;
  });
}

export function lateInPlace(html: string) {
  let page = html.replace(TIMER, "");

  for (const [part, id, content = ""] of html.matchAll(REVEALED)) {
    const [place, , first = ""] =
      [...page.matchAll(PLACE)].find((found) => found[1] === id) ?? [];

    if (place && onlyAddsTo(first, content)) {
      page = page
        .replace(part, "")
        .replace(place, () => `<!--$-->${content}<!--/$-->`);
    }
  }

  return page;
}
