/**
 * page-text.ts — the fallback for recipe pages that publish no recipe data.
 *
 * WHAT IT DOES
 *   Many blogs and shop sites show a recipe as plain page text: an
 *   "Ingredients" heading over a list, then a "Method" heading over the
 *   steps. Some pages hold more than one recipe, each under its own
 *   sub-heading in both sections ("Hummus", "Labneh"). This reads that layout
 *   and returns one recipe per sub-heading.
 *
 *   pageLines(html)                 the page as a list of headings, list items
 *                                   and paragraphs, with menus, scripts,
 *                                   quotes and footers left out
 *   pageTitle(html)                 the page's own title (its first h1)
 *   recipesFromPageText(lines, t)   the recipes found, [] when the page has no
 *                                   "Ingredients" heading followed by a list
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
 *   60 steps a recipe, 120 characters a name.
 */

export type Recipe = { name: string; ingredients: string[]; instructions: string[] };
export type Line = { kind: "h" | "li" | "p"; level: number; text: string };

const MAX_LINES = 2_000;
const MAX_LINE_CHARS = 500;
const MAX_RECIPES = 6;
const MAX_INGREDIENTS = 80;
const MAX_STEPS = 60;
const MAX_NAME_CHARS = 120;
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

/* Blocks that never hold the recipe: page furniture, code, forms, and quotes
   (a quote under the method is commentary, not a step). Removed with their
   contents before reading. */
const SKIP_BLOCKS = /<(script|style|noscript|template|svg|iframe|form|nav|aside|footer|blockquote|button|select)\b[\s\S]*?<\/\1\s*>/gi;
const BLOCK_TAGS = new Set(["p", "div", "section", "article", "main", "ul", "ol", "table", "tr", "td", "th",
  "dl", "dt", "dd", "figure", "figcaption", "header", "span-block"]);

/**
 * The page as lines, in reading order. Headings keep their level; list items
 * and paragraphs are their own lines. A line break inside a list item joins
 * with a space (one step wrapped by the page); inside a paragraph it starts a
 * new line (blogs often list ingredients as one paragraph with line breaks).
 * Order matters for speed: page furniture is cut out first, so the tag walk
 * only reads the part that can hold a recipe.
 */
export function pageLines(html: string): Line[] {
  const bodyAt = html.search(/<body\b/i);
  const page = (bodyAt >= 0 ? html.slice(bodyAt) : html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(SKIP_BLOCKS, " ");
  const lines: Line[] = [];
  let kind: Line["kind"] = "p";
  let level = 0;
  let buf = "";
  const flush = () => {
    const text = tidy(buf.replace(/<[^>]*>/g, " "));
    buf = "";
    if (text && lines.length < MAX_LINES) lines.push({ kind, level, text });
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
    } else if (tag === "br") {
      if (kind === "li") buf += " "; else flush();
    } else if (BLOCK_TAGS.has(tag)) {
      flush();
      if (kind !== "h") { kind = kind === "li" && !closing ? "li" : "p"; }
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

const INGREDIENTS_HEAD = /^(?:the\s+)?ingredients?\s*:?$/i;
const METHOD_HEAD = /^(?:method|instructions?|directions?|preparation|steps|how to make(?: it)?)\s*:?$/i;
// Headings that end the recipe part of a page.
const STOP_HEAD = /^(?:notes?|tips?|nutrition|related|you (?:may|might) also|more recipes|share|comments?|leave a (?:reply|comment)|buy\b|shop\b|reviews?)/i;

/** "For the dough:" -> "dough"; "Hummus" -> "hummus". For matching sub-headings across sections. */
function groupKey(text: string): string {
  return text.replace(/:$/, "").replace(/^for (?:the )?/i, "").trim().toLowerCase();
}
/** "For the dough:" -> "Dough"; "Hummus" stays "Hummus". For naming a recipe. */
function groupName(text: string): string {
  const t = text.replace(/:$/, "").replace(/^for (?:the )?/i, "").trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, MAX_NAME_CHARS);
}

/* A sub-heading inside a section: an actual heading, or a short line in bold
   or ending in a colon ("For the sauce:"). Never a list item. */
function isSubHeading(line: Line): boolean {
  if (line.kind === "li" || line.text.length > HEADING_MAX_CHARS) return false;
  return line.kind === "h" || /:$/.test(line.text);
}

type Group = { key: string; name: string; items: string[] };

/* Splits one section into groups by sub-heading. In a section that has list
   items, only list items count (paragraphs there are commentary); in one
   with none, paragraphs are the items. */
function groupsOf(section: Line[]): Group[] {
  const listBased = section.some((l) => l.kind === "li");
  const groups: Group[] = [{ key: "", name: "", items: [] }];
  for (const line of section) {
    if (isSubHeading(line)) {
      groups.push({ key: groupKey(line.text), name: groupName(line.text), items: [] });
      continue;
    }
    if (listBased && line.kind !== "li") continue;
    groups[groups.length - 1].items.push(line.text);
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

/**
 * The recipes in a page's text. Order of the search: find the Ingredients
 * heading (no heading, no recipe: return at once), then the Method heading
 * after it, then where the recipe part ends. Only then are the two sections
 * split by sub-heading and paired by name. One recipe per sub-heading found
 * in both sections; otherwise one recipe with everything, named after the page.
 */
export function recipesFromPageText(lines: Line[], title: string): Recipe[] {
  const ingAt = lines.findIndex((l) => l.kind !== "li" && l.text.length <= HEADING_MAX_CHARS && INGREDIENTS_HEAD.test(l.text));
  if (ingAt < 0) return [];
  let methodAt = -1;
  for (let i = ingAt + 1; i < lines.length; i++) {
    if (lines[i].kind !== "li" && lines[i].text.length <= HEADING_MAX_CHARS && METHOD_HEAD.test(lines[i].text)) { methodAt = i; break; }
  }
  const ingEnd = methodAt >= 0 ? methodAt : lines.length;
  const ingSection = lines.slice(ingAt + 1, ingEnd);
  const ingGroups = groupsOf(ingSection);
  if (!ingGroups.length) return [];

  // The method runs until a heading that isn't one of the recipe's own
  // sub-headings and looks like the page moving on ("Buy ingredients now",
  // "Notes"), or a heading bigger than the Method heading itself.
  const known = new Set(ingGroups.map((g) => g.key));
  const methodLevel = methodAt >= 0 && lines[methodAt].kind === "h" ? lines[methodAt].level : 7;
  const method: Line[] = [];
  if (methodAt >= 0) {
    for (let i = methodAt + 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.kind === "h" && !known.has(groupKey(l.text)) && (STOP_HEAD.test(l.text) || l.level < methodLevel)) break;
      if (l.kind !== "h" && l.kind !== "li" && STOP_HEAD.test(l.text) && l.text.length <= HEADING_MAX_CHARS) break;
      method.push(l);
    }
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
  // Otherwise one recipe. Group names stay as lines in the steps ("Sauce:")
  // and are dropped from the ingredients, which hold ingredients only.
  return [{
    name: (title || groupName(ingGroups[0].name) || "Recipe").slice(0, MAX_NAME_CHARS),
    ingredients: ingGroups.flatMap((g) => g.items).slice(0, MAX_INGREDIENTS),
    instructions: joinWrapped(methodGroups.flatMap((g) => (g.name && methodGroups.length > 1 ? [`${g.name}:`, ...g.items] : g.items))).slice(0, MAX_STEPS),
  }];
}
