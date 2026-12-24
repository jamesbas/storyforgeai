/**
 * Wording rules that keep the planners' bodies, distances and restraints
 * physically possible.
 *
 * Live, one film's World Bible put a chest pocket at eye level, its Director
 * reused a gap measured to one object as the distance to another, its cards
 * reached for that pocket with both arms overhead, and its climax had two hands
 * on the thing with nothing in frame to stop them taking it. Every later agent
 * copied each of these, and the image model drew them.
 *
 * Each agent gets only the rule for what it writes. They cost a sentence or
 * two and no extra call.
 */
export const PHYSICAL_RULES = {
  // Invented measurements were the source of most contradictions: each reads as
  // exact, and nobody checks it against the next one.
  worldBuilder:
    "State heights and distances as relations: above his head, within arm's reach, touching. Give " +
    "a measurement only where the concept or the cast gives one. Before returning, read your rules " +
    "together: every one must be able to be true at the same time for ordinary adult bodies, " +
    "unless the concept gives someone other abilities or a different body.",
  storyArchitect:
    "When an attempt fails, name what stops it and make that visible: a barrier, a restraint, a " +
    "weight, a distance the frame shows. Effort alone is not a cause.",
  // Said only of World Bible facts, so it is stated only when there is one.
  sharedFacts:
    "Where you use a fact from the World Bible, keep it as written: never work out a new height, " +
    "distance or size from it, and never apply a measurement to anything but the thing it was " +
    "given for.",
  storyboard:
    "A hand reaching for something is at that thing's height. \"Arms overhead\" means the hands are " +
    "above the head. Leave room for a body to bend, squat or turn, or have the person step back " +
    "first. If someone is restrained, say what holds them and where it is fixed. " +
    // Tried on ten storyboards each way: impossible acts fell from 8 cards in 30 to 4, and a
    // closed veil was opened before a spoon went to the mouth behind it.
    "Before you write an action, check that each body can do it from where it is. What ties, " +
    "injures, covers or blocks someone goes on stopping it until a card shows it removed. When two " +
    "people touch, say who bends, crouches, sits or rises to bring them together; if neither can, " +
    "have what stops them changed on screen first, or show the attempt fail. Someone lifted or " +
    "leaning far out needs hands or a surface holding them.",
} as const;

/**
 * Looks in which bodies and spaces are not expected to obey physics.
 *
 * `style` is free text, so the presets and a typed "pixar-like" go through the
 * same test. Matching too much only leaves a project with the wording it had
 * before the rules existed; matching too little would tell a cartoon to keep to
 * ordinary adult proportions.
 */
const NON_REALISTIC_STYLE =
  /\b(?:surreal\w*|dream(?:like|scapes?)|impossible|abstract|psychedelic|fantasy|fantastical|fairy[- ]?tales?|storybook|animat(?:ed|ion)|anime|manga|cartoon\w*|cel[- ]shad(?:ed|ing)|claymation|stop[- ]motion|puppet\w*|pixar|disney|ghibli|comics|comic[- ](?:book|strip)|graphic novel|illustrat(?:ed|ion|ions|ive)|watercolou?rs?|(?:oil|hand)[- ]paint(?:ed|ing))\b/i;

export function isRealisticStyle(style: string | undefined): boolean {
  return !NON_REALISTIC_STYLE.test(style ?? "");
}

/** One agent's rule as text to append to its system prompt, or nothing for a non-realistic look. */
export function physicalWordingDirective(
  project: { style?: string },
  rule: keyof typeof PHYSICAL_RULES,
): string {
  return isRealisticStyle(project.style) ? ` ${PHYSICAL_RULES[rule]}` : "";
}