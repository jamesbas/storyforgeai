/**
 * The camera height a text states, as opposed to the height of anything else.
 *
 * The words were matched wherever they fell, so "both arms stretched overhead"
 * put the camera overhead, a "hard overhead bulb" did the same, and "no Dutch
 * roll" was read as one. Live, 127 of 1,464 scenes were framed "high angle"
 * for something other than the camera, over shot plans that said eye level.
 */

const HEIGHTS: readonly (readonly [string, RegExp])[] = [
  ["low angle", /\blow(?:[-\s]camera)?[-\s]angle\b|\bworm'?s[-\s]eye\b|\bfrom below\b/gi],
  ["high angle", /\bhigh(?:[-\s]camera)?[-\s]angle\b|\bbird'?s[-\s]eye\b|\bfrom above\b|\boverhead\b|\btop[-\s]down\b/gi],
  ["dutch angle", /\bdutch\b|\bcanted\b/gi],
  ["eye level", /\beye[-\s]level\b/gi],
  ["shoulder height", /\bover[-\s]the[-\s]shoulder\b|\bOTS\b/gi],
  ["chest height", /\bchest[-\s](?:level|height)\b/gi],
  ["waist height", /\b(?:waist|hip)[-\s](?:level|height)\b/gi],
  ["knee height", /\bknee[-\s](?:level|height)\b/gi],
  ["ground level", /\b(?:ground|floor)[-\s](?:level|height)\b/gi],
];

/** A roll and a position around the subject: they add to a height rather than being one. */
const NOT_A_HEIGHT = new Set(["dutch angle", "shoulder height"]);

const CLAUSE_BREAK = /[,;:\u2014\u2192]|->|\.(?=\s|$)/g;
const NEGATED =
  /\b(?:no|not|never|without|nor|avoid(?:s|ing)?|instead of|rather than)\s+(?:(?!(?:at|with|while|and|but|from)\b)[\w-]+\s+){0,4}$/i;
/** "No zoom, arc, or Dutch roll": the last item of a list that opened with the negation. */
const NEGATED_LIST = /(?:^|[,;:.]\s*)\s*(?:no|never|without)\b[^.]*$/i;

const LIGHT = "(?:light(?:s|ing)?|lit|lamps?|bulbs?|fluorescents?|spotlights?|skylights?|sun(?:light)?|moon(?:light)?|noon|glow|shadows?|key|source|beams?|tubes?|strips?|fixtures?)";
const LIT_FROM = new RegExp(`\\b${LIGHT}\\b`, "i");
const BODY =
  /\b(?:arms?|hands?|wrists?|elbows?|fists?|palms?|(?:hand)?cuff\w*|bindings?|ropes?|chains?|bound|tied|pinn\w+|rais\w+|shov\w+|stretch\w*|extend\w*)\b/i;
/** An overhead thing that is not the camera: a lamp, or what hangs from the ceiling. */
const OVERHEAD_THING = `(?!\\s+(?:${LIGHT.slice(3, -1)}|work|rigging|pipes?|rails?|fans?|signs?|cables?|wires?|storage|bins?)\\b)`;

const CAMERA_OVERHEAD = new RegExp(
  "\\b(?:camera|shot|angle|view|crane|drone)\\s+(?:(?:is|sits|hangs|held|placed|positioned|mounted|fixed|locked|moves?|rises?|directly|straight|fully|almost|from|to|high)\\s+)*overhead\\b" + OVERHEAD_THING +
    "|\\boverhead\\s+(?:camera|shot|angle|view|crane|drone|framing|perspective|tilt)\\b",
  "i",
);
/** A clause that is about nothing but the height: "Wide shot, overhead, 35mm". */
const OVERHEAD_CLAUSE = new RegExp(
  "^\\s*(?:(?:starts?|ends?|begins?|from|at|to|near|nearly|almost|directly|straight|fully|slightly|high|low|steep|locked|static|fixed|E?[CWMF][SU]|MWS|MCU|EWS)\\s+)*overhead\\b" + OVERHEAD_THING,
  "i",
);
const NOT_A_THING = new RegExp(`^overhead\\b${OVERHEAD_THING}(?!\\s+stretch)`, "i");

const METRES =
  /\b(?:at|from|to|of|height)\s+(?:(?:about|roughly|around)\s+)?(\d+(?:\.\d+)?)\s?m(?:et(?:re|er)s?)?\b(?!\s*(?:away|back|behind|in front|left|right|forward|from|of|wide|long|apart|across))/gi;
/** Without one of these in the clause, a figure in metres is as likely a distance. */
const HEIGHT_CUE =
  /\b(?:height|high|level|overhead|boom\w*|cran\w+|jib\w*|pedestal|ris\w+|descend\w*|lower\w*|rais\w*|lift\w*|up|down|held|floor|ground)\b/i;

type StatedHeight = { label: string; at: number; end: number };

/** 0.9 to 1.3 m and 1.9 to 2.2 m have no plain word, so the plan's own wording stands. */
function heightOfMetres(metres: number): string | undefined {
  if (metres < 0.9) return "low angle";
  if (metres >= 1.3 && metres <= 1.9) return "eye level";
  return metres > 2.2 ? "high angle" : undefined;
}

function clauseAround(text: string, at: number): { start: number; text: string } {
  let start = 0;
  let end = text.length;
  for (const stop of text.matchAll(CLAUSE_BREAK)) {
    if (stop.index < at) start = stop.index + stop[0].length;
    else { end = stop.index; break; }
  }
  return { start, text: text.slice(start, end) };
}

function isCameraHeight(text: string, phrase: string, at: number, cameraText: boolean): boolean {
  const clause = clauseAround(text, at);
  const before = text.slice(clause.start, at);
  if (NEGATED.test(before)) return false;
  if (/^\s*(?:or|nor)\b/i.test(before) && NEGATED_LIST.test(text.slice(0, clause.start))) return false;
  if (/^from /i.test(phrase)) return !LIT_FROM.test(before);
  if (!/^overhead$/i.test(phrase)) return true;
  if (CAMERA_OVERHEAD.test(clause.text) || OVERHEAD_CLAUSE.test(clause.text)) return true;
  // A shot plan is about the camera unless the clause is about a body or a lamp.
  return cameraText && !BODY.test(before) && !LIT_FROM.test(before) && NOT_A_THING.test(text.slice(at));
}

/**
 * Every camera height a text states, in the order it states them.
 *
 * `cameraText` marks a shot plan or a camera note, where "overhead" and a figure
 * in metres are usually about the camera. In a description of the scene they are not.
 */
function statedHeights(text: string, cameraText: boolean): StatedHeight[] {
  const found: StatedHeight[] = [];
  for (const [label, pattern] of HEIGHTS) {
    for (const match of text.matchAll(pattern)) {
      if (!isCameraHeight(text, match[0], match.index, cameraText)) continue;
      found.push({ label, at: match.index, end: match.index + match[0].length });
    }
  }
  for (const match of cameraText ? text.matchAll(METRES) : []) {
    const label = heightOfMetres(Number(match[1]));
    if (!label || !HEIGHT_CUE.test(clauseAround(text, match.index).text)) continue;
    found.push({ label, at: match.index + match[0].indexOf(match[1]!), end: match.index + match[0].length });
  }
  return found.sort((a, b) => a.at - b.at);
}

/** The height a text opens on, or undefined when it states none. */
export function openingHeight(text: string | undefined, cameraText: boolean): string | undefined {
  const stated = statedHeights(text ?? "", cameraText);
  const first = stated.find((height) => !NOT_A_HEIGHT.has(height.label))?.label;
  if ((!first || first === "eye level") && stated.some((height) => height.label === "dutch angle")) {
    return "dutch angle";
  }
  return first ?? stated[0]?.label;
}

/** Wording that takes the camera from one stated height to the next. */
const ARRIVES = /\u2192|->|\b(?:to|into|then|ends?|ending|finish\w*|settl\w+|lands?|reach\w*)\b/i;
/** Past this a later height word is describing something else in the shot. */
const MOVE_SPAN = 120;

/**
 * The height a shot plan leaves the camera at, when it moves there.
 *
 * A plan that names two heights without a move between them contradicts itself.
 * Taking the second for the closing frame would put a crane move in a shot that
 * holds still, so the opening height stands.
 */
export function closingHeight(shotPlan: string | undefined): string | undefined {
  const text = shotPlan ?? "";
  const heights = statedHeights(text, true).filter((height) => !NOT_A_HEIGHT.has(height.label));
  const last = heights.at(-1);
  const before = heights.filter((height) => height.label !== last?.label).at(-1);
  if (!last || !before) return undefined;
  const between = text.slice(before.end, last.at);
  return between.length <= MOVE_SPAN && ARRIVES.test(between) ? last.label : undefined;
}

/** Whether "overhead" in this text is where the camera is, not where an arm or a lamp is. */
export function cameraIsOverhead(text: string): boolean {
  return [...text.matchAll(/\boverhead\b/gi)].some((match) => isCameraHeight(text, match[0], match.index, false));
}