/**
 * page-text.ts — the fallback for recipe pages that publish no recipe data.
 *
 * WHAT IT DOES
 *   Many blogs and shop sites show a recipe as plain page text. This finds it
 *   however the page lays it out, in this order (first hit wins):
 *     1. Marked: an "Ingredients" marker (or "What you'll need", "You will
 *        need", "Shopping list") as a heading, a bold line, a line on its
 *        own, or the start of a line ("Ingredients: 2 cups flour, …"). The
 *        steps follow a "Method" marker (or Instructions, Directions,
 *        Preparation, Steps, "How to make"), or, with no such marker, the
 *        next numbered list or paragraphs after the ingredients. Sub-headings
 *        found in both sections ("Hummus", "Labneh") give one recipe each.
 *     2. Unmarked: no ingredients marker anywhere, but a list whose items
 *        read like ingredients (most start with an amount or name a
 *        measurement), preferably after a heading with "recipe" in it.
 *   When neither finds anything, recipeImages() lists pictures that may hold
 *   the recipe (index.ts downloads them; the app reads their text on the
 *   phone).
 *
 *   pageLines(html)                 the page as headings, list items and
 *                                   paragraphs, with menus, scripts, quotes
 *                                   and footers left out
 *   pageTitle(html)                 the page's own title (its first h1)
 *   recipesFromPageText(lines, t)   the recipes found, or []
 *   recipeImages(html, pageUrl)     up to 4 picture addresses worth reading, best first
 *
 * DEPENDS ON
 *   Nothing outside this file: no npm packages, no network. Pure functions,
 *   so they can be tested on saved pages (Node 22+ runs this file as is).
 *
 * DEPENDED ON BY
 *   index.ts (importRecipe), when the page has no schema.org Recipe data.
 *
 * LIMITS (a page can be anything, so everything is capped)
 *   2,000 lines read, 500 characters a line, 6 recipes, 80 ingredients and
 *   60 steps a recipe, 120 characters a name, 4 pictures.
 */

export type Recipe = { name: string; ingredients: string[]; instructions: string[] };
export type Line = { kind: "h" | "li" | "p"; level: number; text: string; list: number };

const MAX_LINES = 2_000;
const MAX_LINE_CHARS = 500;
const MAX_RECIPES = 6;
const MAX_INGREDIENTS = 80;
const MAX_STEPS = 60;
const MAX_NAME_CHARS = 120;
const MAX_IMAGES = 4;
const HEADING_MAX_CHARS = 60;   // longer than this is a sentence, not a heading

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", deg: "°", times: "×",
  frac12: "½", frac14: "¼", frac34: "¾", frac13: "⅓", frac23: "⅔",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…",
  bull: "•", middot: "·", frac18: "⅛", pound: "£", euro: "€", copy: "©",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Decoded, single-spaced, without list bullets drawn into the text ("•500g…"). */
function tidy(raw: string): string {
  return decodeEntities(raw)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[•·▪●○◦‣⁃*–-]\s*/, "")
    .trim()
    .slice(0, MAX_LINE_CHARS);
}

/* Blocks that never hold the recipe: code, page furniture, and quotes (a
   quote under the method is commentary, not a step). Removed with their
   contents before reading. Not <form>: some sites wrap the whole page in one. */
const SKIP_BLOCKS = /<(script|style|noscript|template|svg|iframe|nav|aside|footer|blockquote|button|select|textarea)\b[\s\S]*?<\/\1\s*>/gi;
const BLOCK_TAGS = new Set(["p", "div", "section", "article", "main", "ul", "ol", "table", "tr", "td", "th",
  "dl", "dt", "dd", "figure", "figcaption", "header", "form", "fieldset"]);

/**
 * The page as lines, in reading order. Headings keep their level; list items
 * and paragraphs are their own lines, and list items carry the number of the
 * list they belong to. A line break inside a list item joins with a space (one
 * step wrapped by the page); inside a paragraph it starts a new line (blogs
 * often list ingredients as one paragraph with line breaks). Order matters
 * for speed: page furniture is cut out first, so the tag walk reads less.
 */
export function pageLines(html: string): Line[] {
  const bodyAt = html.search(/<body\b/i);
  const page = (bodyAt >= 0 ? html.slice(bodyAt) : html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(SKIP_BLOCKS, " ");
  const lines: Line[] = [];
  let kind: Line["kind"] = "p";
  let level = 0;
  let list = 0;          // which list the current list items belong to
  let lists = 0;
  let buf = "";
  const flush = () => {
    const text = tidy(buf.replace(/<[^>]*>/g, " "));
    buf = "";
    if (text && lines.length < MAX_LINES) lines.push({ kind, level, text, list: kind === "li" ? list : 0 });
  };
  for (const m of page.matchAll(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>|([^<]+)/gi)) {
    if (m[3] !== undefined) { buf += m[3]; continue; }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const h = /^h([1-6])$/.exec(tag);
    if (h) {
      flush();
      if (closing) { kind = "p"; level = 0; } else { kind = "h"; level = Number(h[1]); }
    } else if (tag === "li") {
      flush();
      kind = closing ? "p" : "li";
      level = 0;
    } else if (tag === "ul" || tag === "ol") {
      flush();
      if (!closing) list = ++lists;
      kind = "p";
    } else if (tag === "br") {
      if (kind === "li") buf += " "; else flush();
    } else if (BLOCK_TAGS.has(tag)) {
      flush();
      if (kind !== "h") kind = kind === "li" && !closing ? "li" : "p";
    }
    if (lines.length >= MAX_LINES) break;
  }
  flush();
  return lines;
}

/** The page's own title: its first h1, else <title> without the " - Site name" part. */
export function pageTitle(html: string): string {
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1) { const t = tidy(h1[1].replace(/<[^>]*>/g, " ")); if (t) return t.slice(0, MAX_NAME_CHARS); }
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return title ? tidy(title[1]).replace(/\s+[-|–—]\s+[^-|–—]+$/, "").slice(0, MAX_NAME_CHARS) : "";
}

/* ------------------------------ Markers --------------------------------- */

const INGREDIENT_WORDS = "(?:the\\s+)?(?:ingredients?|what you(?:'|’)?ll need|what you need|you(?:'|’)?ll need|you will need|shopping list)(?:\\s+(?:for|list)\\b[^:]{0,40})?";
const METHOD_WORDS = "(?:method|instructions?|directions?|preparation|steps|how to make(?: it| them)?|cooking instructions|procedure|to make)";
const INGREDIENTS_HEAD = new RegExp(`^${INGREDIENT_WORDS}\\s*:?$`, "i");
const METHOD_HEAD = new RegExp(`^${METHOD_WORDS}\\s*:?$`, "i");
// "Ingredients: 2 cups flour, 1 egg" on one line: the marker, then content.
const INLINE_MARKER = new RegExp(`^(${INGREDIENT_WORDS}|${METHOD_WORDS})\\s*[:–-]\\s*(.+)$`, "i");
// Headings that end the recipe part of a page.
const STOP_HEAD = /^(?:notes?|tips?|nutrition|related|you (?:may|might) also|more recipes|share|comments?|leave a (?:reply|comment)|buy\b|shop\b|reviews?|about the author)/i;

const isMarker = (l: Line, re: RegExp) => l.kind !== "li" && l.text.length <= HEADING_MAX_CHARS && re.test(l.text);

/* Reads like an ingredient: starts with an amount, or names a measurement
   after a number ("Salt, 1 tsp"). Used to spot ingredient lists with no
   heading, and to end an unheaded list. */
const AMOUNT_START = /^(?:\d|[½⅓⅔¼¾⅕⅛⅜⅝⅞]|(?:a|an|one|two|three|four|half|a few|some)\s|(?:pinch|dash|handful|juice|zest)\b)/i;
const NUMBER_UNIT = /\d\s*(?:g|kg|mg|ml|l|cl|oz|lb|lbs|cups?|tbsps?|tsps?|tablespoons?|teaspoons?|grams?|ounces?|pounds?|cloves?|cans?|tins?|litres?|liters?)\b/i;
export function looksLikeIngredient(text: string): boolean {
  return text.length <= 120 && (AMOUNT_START.test(text) || NUMBER_UNIT.test(text));
}

/** "For the dough:" -> "dough"; "Hummus" -> "hummus". For matching sub-headings across sections. */
function groupKey(text: string): string {
  return text.replace(/:$/, "").replace(/^for (?:the )?/i, "").trim().toLowerCase();
}
/** "For the dough:" -> "Dough"; "Hummus" stays "Hummus". For naming a recipe. */
function groupName(text: string): string {
  const t = text.replace(/:$/, "").replace(/^for (?:the )?/i, "").trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, MAX_NAME_CHARS);
}

/* A sub-heading inside a section: an actual heading, or a short line ending
   in a colon ("For the sauce:"). Never a list item. */
function isSubHeading(line: Line): boolean {
  if (line.kind === "li" || line.text.length > HEADING_MAX_CHARS) return false;
  return line.kind === "h" || /:$/.test(line.text);
}

type Group = { key: string; name: string; items: string[] };

/* Splits one section into groups by sub-heading. In a section that has list
   items, only list items count (paragraphs there are commentary); in one
   with none, paragraphs are the items, one per line. */
function groupsOf(section: Line[]): Group[] {
  const listBased = section.some((l) => l.kind === "li");
  const groups: Group[] = [{ key: "", name: "", items: [] }];
  for (const line of section) {
    if (isSubHeading(line)) {
      groups.push({ key: groupKey(line.text), name: groupName(line.text), items: [] });
      continue;
    }
    if (listBased && line.kind !== "li") continue;
    // "2 cups flour, 1 egg, 1 tsp salt" on one line after "Ingredients:": one item each.
    const parts = !listBased && line.text.includes(",") && line.text.split(",").every((p) => looksLikeIngredient(p.trim()))
      ? line.text.split(",").map((p) => p.trim()) : [line.text];
    groups[groups.length - 1].items.push(...parts);
  }
  return groups.filter((g) => g.items.length);
}

/* Steps a page wrapped onto two lines become one: a line that starts in
   lower case after one that doesn't end a sentence. */
function joinWrapped(steps: string[]): string[] {
  const out: string[] = [];
  for (const s of steps) {
    const prev = out[out.length - 1];
    if (prev && !/[.!?:)]$/.test(prev) && /^[a-z(]/.test(s)) out[out.length - 1] = `${prev} ${s}`;
    else out.push(s);
  }
  return out;
}

/* "Ingredients: 2 cups flour" -> a marker line, then the content line. */
function splitInlineMarkers(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) {
    const m = l.kind !== "li" ? INLINE_MARKER.exec(l.text) : null;
    if (m && m[2].trim()) {
      out.push({ kind: l.kind === "h" ? "h" : "p", level: l.level || 6, text: m[1].trim(), list: 0 });
      out.push({ kind: "p", level: 0, text: m[2].trim(), list: 0 });
    } else out.push(l);
  }
  return out;
}

/* With no Method marker: the steps are the next list after the ingredients
   whose items read like sentences, or else the paragraphs that follow, until
   a heading. */
function stepsAfter(lines: Line[], from: number): Line[] {
  const steps: Line[] = [];
  let i = from;
  while (i < lines.length && lines[i].kind === "p" && lines[i].text.length < 25) i++;   // short captions in between
  if (i < lines.length && lines[i].kind === "li") {
    const list = lines[i].list;
    for (; i < lines.length && lines[i].kind === "li" && lines[i].list === list && steps.length < MAX_STEPS; i++) steps.push(lines[i]);
    const avg = steps.reduce((n, s) => n + s.text.length, 0) / Math.max(steps.length, 1);
    return avg >= 25 ? steps : [];   // a list of short items isn't steps (a "related recipes" list)
  }
  for (; i < lines.length && lines[i].kind === "p" && steps.length < MAX_STEPS; i++) {
    if (STOP_HEAD.test(lines[i].text)) break;
    steps.push(lines[i]);
  }
  return steps;
}

/** Strategy 1: an ingredients marker. */
function fromMarkers(lines: Line[], title: string): Recipe[] {
  const ingAt = lines.findIndex((l) => isMarker(l, INGREDIENTS_HEAD));
  if (ingAt < 0) return [];
  let methodAt = -1;
  for (let i = ingAt + 1; i < lines.length; i++) if (isMarker(lines[i], METHOD_HEAD)) { methodAt = i; break; }

  // Where the ingredients end: at the Method marker; with none, after the last
  // ingredient line (a list, sub-headings over lists, or paragraphs that read
  // like ingredients), so the rest of the page isn't swept in.
  let ingEnd = methodAt;
  if (ingEnd < 0) {
    // A list item belongs if it's in the list already being read, or reads
    // like an ingredient (a new list that is the steps, or a "more recipes"
    // list, doesn't). A sub-heading belongs only if an ingredient follows it.
    let i = ingAt + 1, seen = false, list = -1;
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (l.kind === "li" && (l.list === list || looksLikeIngredient(l.text))) { seen = true; list = l.list; continue; }
      if (l.kind === "p" && looksLikeIngredient(l.text)) { seen = true; continue; }
      if (isSubHeading(l) && lines[i + 1] && looksLikeIngredient(lines[i + 1].text)) continue;
      if (!seen && l.kind === "p" && l.text.length < 25) continue;
      break;
    }
    ingEnd = i;
  }
  const ingGroups = groupsOf(lines.slice(ingAt + 1, ingEnd));
  if (!ingGroups.length) return [];

  // The method runs until a heading that isn't one of the recipe's own
  // sub-headings and looks like the page moving on ("Buy ingredients now",
  // "Notes"), or a heading bigger than the Method heading itself.
  const known = new Set(ingGroups.map((g) => g.key));
  let method: Line[] = [];
  if (methodAt >= 0) {
    const methodLevel = lines[methodAt].kind === "h" ? lines[methodAt].level : 7;
    for (let i = methodAt + 1; i < lines.length && method.length < MAX_STEPS * 2; i++) {
      const l = lines[i];
      if (l.kind === "h" && !known.has(groupKey(l.text)) && (STOP_HEAD.test(l.text) || l.level < methodLevel)) break;
      if (l.kind !== "h" && l.kind !== "li" && STOP_HEAD.test(l.text) && l.text.length <= HEADING_MAX_CHARS) break;
      method.push(l);
    }
  } else {
    method = stepsAfter(lines, ingEnd);
  }
  const methodGroups = groupsOf(method);
  const stepsFor = (key: string) => joinWrapped(methodGroups.filter((g) => g.key === key).flatMap((g) => g.items));

  // Several named groups whose names also head the method: one recipe each.
  const named = ingGroups.filter((g) => g.key && methodGroups.some((m) => m.key === g.key));
  if (ingGroups.length > 1 && named.length === ingGroups.filter((g) => g.key).length && named.length > 1) {
    return named.slice(0, MAX_RECIPES).map((g) => ({
      name: g.name,
      ingredients: g.items.slice(0, MAX_INGREDIENTS),
      instructions: stepsFor(g.key).slice(0, MAX_STEPS),
    }));
  }
  // Otherwise one recipe, named after the page. Group names stay as lines in
  // the steps ("Sauce:"); the ingredients hold ingredients only.
  return [{
    name: (title || groupName(ingGroups[0].name) || "Recipe").slice(0, MAX_NAME_CHARS),
    ingredients: ingGroups.flatMap((g) => g.items).slice(0, MAX_INGREDIENTS),
    instructions: joinWrapped(methodGroups.flatMap((g) => (g.name && methodGroups.length > 1 ? [`${g.name}:`, ...g.items] : g.items))).slice(0, MAX_STEPS),
  }];
}

/** Strategy 2: no marker, but a list that reads like ingredients. */
function fromIngredientLikeList(lines: Line[], title: string): Recipe[] {
  // Each list, with how ingredient-like it is. Lists after a heading that
  // says "recipe" come first; then the most ingredient-like.
  type Cand = { start: number; end: number; items: string[]; score: number; recipeHeading: string };
  const cands: Cand[] = [];
  let lastHeading = "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.kind === "h") { lastHeading = l.text; continue; }
    if (l.kind !== "li") continue;
    const start = i, list = l.list, items: string[] = [];
    for (; i < lines.length && lines[i].kind === "li" && lines[i].list === list; i++) items.push(lines[i].text);
    i--;
    const score = items.filter(looksLikeIngredient).length / items.length;
    if (items.length >= 3 && score >= 0.6) {
      cands.push({ start, end: i + 1, items, score, recipeHeading: /recipe/i.test(lastHeading) ? lastHeading : "" });
    }
  }
  if (!cands.length) return [];
  cands.sort((a, b) => (Number(!!b.recipeHeading) - Number(!!a.recipeHeading)) || (b.score - a.score) || (a.start - b.start));
  const best = cands[0];
  // Its heading names the recipe unless it's generic ("Recipe", "The recipe").
  const heading = best.recipeHeading.replace(/^(?:the\s+)?recipe\s*:?\s*/i, "").replace(/\s*recipe$/i, "").trim();
  const steps = stepsAfter(lines, best.end).map((s) => s.text);
  return [{
    name: (heading || title || "Recipe").slice(0, MAX_NAME_CHARS),
    ingredients: best.items.slice(0, MAX_INGREDIENTS),
    instructions: joinWrapped(steps).slice(0, MAX_STEPS),
  }];
}

/**
 * The recipes in a page's text: strategy 1 (an ingredients marker), else
 * strategy 2 (an ingredient-looking list). [] when neither finds one with at
 * least one ingredient.
 */
export function recipesFromPageText(rawLines: Line[], title: string): Recipe[] {
  const lines = splitInlineMarkers(rawLines);
  const marked = fromMarkers(lines, title).filter((r) => r.ingredients.length);
  if (marked.length) return marked;
  return fromIngredientLikeList(lines, title).filter((r) => r.ingredients.length);
}

/* ------------------------------- Pictures -------------------------------- */

const IMG_TAG = /<img\b[^>]*>/gi;
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "").trim() : "";
};
const RECIPE_WORDS = /recipe|ingredient|method|instruction|card/i;
const NOT_CONTENT = /logo|icon|avatar|sprite|badge|award|button|banner|pixel|spinner|placeholder|emoji|flag|social|share|payment|gravatar/i;

/**
 * Pictures that may hold the recipe, best first: ones whose description,
 * file name or caption mentions a recipe or ingredients, then (only on a page
 * that talks about a recipe or ingredients) other pictures in the article.
 * Logos, icons and badges are skipped. Addresses are made absolute against
 * the page; only http(s) are kept. index.ts checks each again before
 * downloading.
 */
export function recipeImages(html: string, pageUrl: string): { url: string; alt: string }[] {
  const bodyAt = html.search(/<body\b/i);
  const body = (bodyAt >= 0 ? html.slice(bodyAt) : html).replace(/<(script|style|noscript|nav|footer|header)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const article = /<(article|main)\b[\s\S]*?<\/\1\s*>/i.exec(body)?.[0] ?? body;
  const talksRecipe = RECIPE_WORDS.test(article.replace(/<[^>]*>/g, " "));
  const strong: { url: string; alt: string }[] = [];
  const weak: { url: string; alt: string }[] = [];
  const seen = new Set<string>();
  for (const m of article.matchAll(IMG_TAG)) {
    const tag = m[0];
    const srcset = attr(tag, "srcset") || attr(tag, "data-srcset");
    // The largest entry of a srcset ("a.jpg 400w, b.jpg 1200w") reads best.
    const fromSet = srcset ? srcset.split(",").map((s) => s.trim().split(/\s+/)).sort((a, b) => (parseInt(b[1] || "0") - parseInt(a[1] || "0")))[0]?.[0] ?? "" : "";
    const src = fromSet || attr(tag, "data-src") || attr(tag, "data-lazy-src") || attr(tag, "src");
    if (!src || src.startsWith("data:")) continue;
    let url: URL;
    try { url = new URL(src, pageUrl); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const alt = tidy(attr(tag, "alt") || attr(tag, "title")).slice(0, 120);
    const said = `${alt} ${url.pathname}`;
    if (NOT_CONTENT.test(said)) continue;
    const w = parseInt(attr(tag, "width") || "0", 10);
    if (w && w < 200) continue;    // thumbnails and icons are too small to read
    if (RECIPE_WORDS.test(said)) strong.push({ url: url.href, alt });
    else if (talksRecipe) weak.push({ url: url.href, alt });
  }
  return [...strong, ...weak].slice(0, MAX_IMAGES);
}
