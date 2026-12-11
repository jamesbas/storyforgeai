import {
  ETHNICITY,
  PERSON_NOUN,
  SKIN_COLOUR,
  complexionOf,
  conveysComplexion,
  hasComplexion,
  type Complexion,
} from "@/lib/agents/identity";
import type { Character } from "@/lib/schemas/character";

/**
 * Skin tone and ethnicity the concept states for people outside the cast.
 *
 * Live, a concept's "Two black robbers" reached the World Bible as "Two
 * robbers" and the Visual Bible as two named men described by build, hair and
 * clothing. Every keyframe is written from the bible, and the complexion
 * checks downstream only enforce what a description states, so nothing held
 * the trait and both men rendered white.
 *
 * Read only from a trait word sitting beside a word for a person. Nothing is
 * inferred.
 */
export type ConceptPeople = {
  /** As the concept wrote it: "Two black robbers". */
  phrase: string;
  /** "Black", or "dark-skinned". */
  trait: string;
  /** The word for the people, singular and lowercase: "robber". */
  role: string;
  /** How many the phrase states, where it states a number. */
  count?: number;
  complexion: Complexion;
};

/**
 * Words for people that `PERSON_NOUN` lacks. A concept introduces people by what
 * they do — robbers, guards, bartenders — far more often than as "a man".
 */
const ROLES = [
  "robber", "burglar", "thief", "intruder", "mugger", "gangster", "thug", "criminal", "attacker",
  "assailant", "kidnapper", "captor", "prisoner", "inmate", "convict", "officer", "cop",
  "policeman", "policewoman", "detective", "agent", "guard", "bodyguard", "bouncer", "soldier",
  "sailor", "pilot", "worker", "laborer", "labourer", "builder", "plumber", "electrician",
  "mechanic", "driver", "trucker", "courier", "neighbor", "neighbour", "friend", "coworker",
  "colleague", "boss", "manager", "landlord", "landlady", "tenant", "roommate", "bartender",
  "barman", "waiter", "waitress", "chef", "cook", "maid", "nurse", "doctor", "priest", "pastor",
  "preacher", "nun", "monk", "teacher", "student", "coach", "trainer", "boxer", "fighter",
  "wrestler", "player", "athlete", "dancer", "singer", "musician", "photographer", "artist",
  "farmer", "hunter", "fisherman", "sheriff", "deputy", "firefighter", "fireman", "paramedic",
  "lawyer", "judge", "businessman", "businesswoman", "executive", "client", "customer", "guest",
  "visitor", "tourist", "hitchhiker", "drifter", "janitor", "cleaner", "gardener", "handyman",
  "repairman", "contractor", "carpenter", "mover", "youth", "kid", "child", "children", "teen",
  "couple", "family", "people", "doorman", "cowboy", "warrior", "king", "queen",
] as const;

const ROLE_NOUN =
  `(?:${ROLES.map((role) => role.replace(/man$/, "m[ae]n").replace(/f$/, "(?:f|ves)")).join("|")})(?:e?s)?`;

/** "-skinned" with a colour in it: "dark-skinned", "olive-skinned". */
const SKINNED = "[\\p{L}]+(?:-[\\p{L}]+)*-skinned";

/**
 * A trait word, up to two words, then a word for a person. "Black hair" and
 * "white tank top" never reach a person, so they are not read as one.
 */
const PEOPLE = new RegExp(
  `(?<![\\p{L}-])(${ETHNICITY}|${SKINNED})(?!-?(?:hair|haired|eyes|eyed))\\s+` +
    `((?:[\\p{L}][\\p{L}-]*\\s+){0,2}?)(${PERSON_NOUN}|${ROLE_NOUN})(?![\\p{L}-])`,
  "giu",
);

/**
 * Words between a colour and a person that make the colour their clothing:
 * "black masked robbers" are robbers in black masks.
 */
const WORN_BETWEEN = /^(?:masked|hooded|clad|suited|uniformed|gloved|leather|denim|cloaked|robed|jacketed|helmeted|balaclava)$/i;

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, both: 2, couple: 2,
};

const PERSON_ONLY = new RegExp(`^${PERSON_NOUN}$`, "iu");

function singular(word: string): string {
  const lower = word.toLocaleLowerCase();
  if (lower === "children") return "child";
  if (lower === "people") return "person";
  if (/men$/.test(lower)) return lower.replace(/men$/, "man");
  if (/ves$/.test(lower)) return lower.replace(/ves$/, "f");
  if (/(?:ss|sh|ch|x)es$/.test(lower)) return lower.slice(0, -2);
  return lower.replace(/s$/, "");
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The role word in either number: "robber" or "robbers", "thief" or "thieves". */
function roleMention(role: string): RegExp {
  const stem = escape(role).replace(/man$/, "m[ae]n").replace(/f$/, "(?:f|ve)");
  return new RegExp(`(?<![\\p{L}-])${stem}(?:e?s)?(?![\\p{L}-])`, "iu");
}

/**
 * The traits the concept gives people outside the cast.
 *
 * A phrase in apposition to a cast member's name ("TLBr3f, a white woman") is
 * hers, and her library description is the authority on her.
 */
export function conceptPeople(concept: string | undefined, castNames: readonly string[] = []): ConceptPeople[] {
  if (!concept?.trim()) return [];
  const found: ConceptPeople[] = [];
  for (const match of concept.matchAll(PEOPLE)) {
    const [, rawTrait, between = "", noun] = match;
    const trait = rawTrait!;
    if (between.trim().split(/\s+/).some((word) => WORN_BETWEEN.test(word))) continue;
    if (/-skinned$/i.test(trait) &&
      !trait.toLocaleLowerCase().split("-").some((part) => SKIN_COLOUR.has(part))) continue;

    const before = concept.slice(0, match.index);
    if (castNames.some((name) => name.trim() &&
      new RegExp(`${escape(name.trim())}\\s*(?:,|\\(|\\u2014|-|\\bis\\b|\\bwas\\b)\\s*(?:a|an|the)?\\s*$`, "iu")
        .test(before))) continue;

    // The word before the trait, or the one before that when an adjective sits
    // between: "a Black man", "Two tall black robbers".
    const preceding = before.trimEnd().split(/\s+/).slice(-2).map((word) => word.replace(/[^\p{L}]/gu, ""));
    const at = [preceding.length - 1, preceding.length - 2]
      .find((index) => index >= 0 && COUNT_WORDS[preceding[index]!.toLocaleLowerCase()] !== undefined);
    const count = at === undefined ? undefined : COUNT_WORDS[preceding[at]!.toLocaleLowerCase()];
    const quantity = at === undefined ? "" : `${preceding.slice(at).join(" ")} `;
    const role = singular(noun!);
    const shown = /-skinned$/i.test(trait) ? trait.toLocaleLowerCase() : trait[0]!.toLocaleUpperCase() + trait.slice(1);
    const complexion = complexionOf(/-skinned$/i.test(trait) ? shown : `${shown} person`);
    if (!hasComplexion(complexion)) continue;
    if (found.some((person) => person.role === role && person.trait.toLocaleLowerCase() === shown.toLocaleLowerCase())) {
      continue;
    }
    found.push({
      phrase: `${quantity}${match[0]}`.replace(/\s+/g, " ").trim(),
      trait: shown,
      role,
      ...(count !== undefined && role !== "couple" ? { count } : {}),
      complexion,
    });
  }
  return found;
}

/** The payload entry: what the concept says, in its own words. */
export function conceptPeoplePayload(people: readonly ConceptPeople[]): string[] | undefined {
  return people.length ? people.map((person) => person.phrase) : undefined;
}

/** What a planning agent is told about the traits it must carry. */
export function conceptPeopleDirective(people: readonly ConceptPeople[]): string {
  if (!people.length) return "";
  const quoted = people.map((person) => `"${person.phrase}"`).join(", ");
  return (
    `\n\nPEOPLE THE CONCEPT DESCRIBES. \`conceptPeople\` quotes what the concept says about the ` +
    `skin tone or ethnicity of people who are not in the supplied cast: ${quoted}. That trait is ` +
    "part of who they are. Wherever you describe one of these people, state it in their own " +
    "description, beside the word for the person — 'a Black man with a shaved head', never only " +
    "'a tall man with a shaved head'. Giving someone a name does not replace the trait, and it is " +
    "never dropped to shorten a description."
  );
}

/** The concept phrases no non-cast character in the bible carries yet. */
export function missingConceptPeople(
  people: readonly ConceptPeople[],
  characters: readonly { name: string; description: string }[],
  cast: readonly Pick<Character, "name">[],
): ConceptPeople[] {
  const pinned = new Set(cast.map((c) => c.name.trim().toLocaleLowerCase()));
  const others = characters.filter((c) => !pinned.has(c.name.trim().toLocaleLowerCase()));
  return people.filter((person) => {
    const carrying = others.filter((c) => conveysComplexion(c.description, person.complexion)).length;
    return carrying < Math.min(person.count ?? 1, Math.max(1, others.length));
  });
}

/** Appended for the one retry when the bible dropped a trait the concept states. */
export function conceptPeopleRepairDirective(missing: readonly ConceptPeople[]): string {
  const quoted = missing.map((person) => `"${person.phrase}"`).join(", ");
  return (
    `\n\nThe previous answer dropped what the concept states about ${quoted}: no character ` +
    "description says it. Rewrite the answer so every character who is one of those people states " +
    "that trait in their own description, beside the word for the person — for example 'a Black " +
    "man with a shaved head'. Change nothing else."
  );
}

const PRONOUN_MAN = /\b(?:he|him|his|himself)\b/i;
const PRONOUN_WOMAN = /\b(?:she|her|hers|herself)\b/i;

/**
 * Put the trait into a description that leaves it out.
 *
 * Beside the first word for the person, so the description reads as one
 * person — "Tall thin Black man with a shaved head". With no such word, a short
 * lead sentence names one, chosen from the description's own pronouns.
 */
function withTrait(description: string, person: ConceptPeople): string {
  if (conveysComplexion(description, person.complexion)) return description;
  const noun = new RegExp(`(?<![\\p{L}-])(${PERSON_NOUN})(?![\\p{L}-])`, "iu").exec(description);
  if (noun) {
    return `${description.slice(0, noun.index)}${person.trait} ${description.slice(noun.index)}`;
  }
  const word = PRONOUN_MAN.test(description) ? "man" : PRONOUN_WOMAN.test(description) ? "woman" : "person";
  const lead = /-skinned$/i.test(person.trait)
    ? `A ${person.trait} ${word}.`
    : `${/^[aeiou]/i.test(person.trait) ? "An" : "A"} ${person.trait} ${word}.`;
  return `${lead} ${description}`.trim();
}

/**
 * Restore a trait the model still left out, where the bible says who it belongs to.
 *
 * Only for a character whose name or description uses the concept's own role
 * word — "Robber 1", "the taller of the two robbers". A generic word such as
 * "man" or "woman" identifies nobody, so that case is left to the directive
 * and the retry rather than guessed.
 */
export function withConceptPeople<B extends { characters: { name: string; description: string }[] }>(
  bible: B,
  people: readonly ConceptPeople[],
  cast: readonly Pick<Character, "name">[],
): B {
  const missing = missingConceptPeople(people, bible.characters, cast);
  if (!missing.length) return bible;
  const pinned = new Set(cast.map((c) => c.name.trim().toLocaleLowerCase()));
  let changed = false;
  const characters = bible.characters.map((character) => {
    if (pinned.has(character.name.trim().toLocaleLowerCase())) return character;
    if (hasComplexion(complexionOf(character.description))) return character;
    const person = missing.find((p) => !PERSON_ONLY.test(p.role) &&
      roleMention(p.role).test(`${character.name} ${character.description}`));
    if (!person) return character;
    changed = true;
    return { ...character, description: withTrait(character.description, person) };
  });
  return changed ? { ...bible, characters } : bible;
}

const sameTrait = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/**
 * The concept's phrases a rewrite of the concept no longer carries.
 *
 * Kept when the rewrite gives anyone the same trait beside a word for a person
 * — "two Black robbers" may come back as "two Black men" — or states the same
 * skin colour in its own words.
 */
export function droppedConceptPeople(people: readonly ConceptPeople[], text: string): ConceptPeople[] {
  if (!people.length) return [];
  const now = conceptPeople(text);
  return people.filter((person) =>
    !now.some((kept) => sameTrait(kept.trait, person.trait)) &&
    !(person.complexion.skin && conveysComplexion(text, { ...person.complexion, ethnicity: undefined })));
}

/**
 * Put a dropped trait back beside the first mention of the concept's own word
 * for those people: "two robbers" becomes "two Black robbers".
 *
 * Only for a role word. "Man" or "woman" does not say which person in the
 * rewrite the concept meant, so those are returned as still missing.
 */
export function restoreConceptPeople(
  text: string,
  people: readonly ConceptPeople[],
): { text: string; missing: ConceptPeople[] } {
  let next = text;
  const missing: ConceptPeople[] = [];
  for (const person of droppedConceptPeople(people, text)) {
    const mention = PERSON_ONLY.test(person.role) ? null : roleMention(person.role).exec(next);
    if (!mention) {
      missing.push(person);
      continue;
    }
    next = `${next.slice(0, mention.index)}${person.trait} ${next.slice(mention.index)}`;
  }
  return { text: next, missing };
}
