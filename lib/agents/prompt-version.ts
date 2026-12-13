/**
 * Stable version tags per prompt family.
 *
 * Recorded on every execution so a run can be tied to the wording that produced
 * it. Bump the tag when a system prompt changes materially; SPEC-003 will own
 * the composer versions for media prompts.
 */
export const PROMPT_VERSIONS = {
  intake: "intake-v1",
  // v2: names the segment the climax belongs at, asks where it was written, and
  // every window reports its continued segments and the climax.
  // v3: a climax the user named is quoted and declared not the model's to
  // change, and a chosen aftermath count replaces the automatic budget.
  // v4: beats say what a lowered or removed garment leaves visible, and keep
  // garments where the pose allows.
  storyArchitect: "story-architect-v4",
  // v3: the concept's stated skin tone or ethnicity for people outside the cast
  // is quoted, required in their descriptions, and asked for again when dropped.
  visualBible: "visual-bible-v3",
  // v2: each batch is handed the wardrobe as it stands after the changes
  // declared so far, and the undressing case is stated as a requirement.
  // v5: wardrobe states say what is now bare, not only where the garment went.
  // v6: each card chooses a dialogue mode and intent and drafts its lines without
  // word targets; the Dialogue Writer develops them. A project without dialogue
  // is told so.
  // v7: a project dialogue depth of full or brief is stated, and holds every
  // card with someone on screen to that mode.
  // v8: per-batch instructions move from the system prompt to the end of the
  // user message (batchInstructions), behind the material every batch shares.
  storyboard: "storyboard-v8",
  // v10: Krea 2 is told its published prompting rules — natural-language
  // paragraph, bound attributes, concrete light and materials, quoted lettering,
  // no quality tags or weighting syntax, and a short task-specific negative.
  // v11: every scene's closing frame is an edit (its own opening where nothing
  // is carried), each frame is given its target framing, and a vague wardrobe
  // state is named so the visible result is written out.
  // v12: a stated skin tone or ethnicity is required beside the name in every
  // frame, and visual-bible characters get the library's appended fallback.
  // v13: a mirror reflection is described as the same person inside the glass
  // and is not counted in the headcount.
  // v14: a frame's target framing is widened to hold everyone in it, and an
  // answer still too tight is widened before the gate and recorded as a repair.
  imagePrompt: "image-prompt-v14",
  // v4: a scene continuing from the one before it is handed its actual opening
  // frame in the payload, not just told about it in the system prompt.
  // v8: story characters are named in the cast line, and Ref2VA binds each
  // person with a phrase that includes a stated skin tone.
  // v9: every spoken line is introduced by its speaker's name, never a pronoun,
  // and LTX's sentence cap covers visual prose only.
  // v10: Ref2VA's identifying phrase is capped at eight words, given once, and
  // no longer restates appearance the reference images carry.
  videoPrompt: "video-prompt-v10",
  variants: "variants-v2",
  // v2: the concept's stated skin tone or ethnicity for people outside the cast
  // is quoted and required wherever they are described.
  worldBible: "world-bible-v2",
  // v2: with dialogue on, each scene intent says whether it is carried by
  // conversation, a brief line or silence.
  // v3: a chosen dialogue depth is stated instead of asking per scene.
  director: "director-v3",
  cinematographer: "cinematographer-v1",
  artDirector: "art-director-v1",
  audio: "audio-v1",
  // v2: handed the appearance of everyone in the scene and the previous scene,
  // both of which it was already asked to judge against.
  qc: "qc-v2",
  conceptReader: "concept-reader-v1",
  // v1: one scene per call, with exact mode targets, the previous scene's lines
  // and the reason any earlier attempt was rejected.
  dialogue: "dialogue-v1",
} as const;

/**
 * Deterministic builders carry their own version, so a fallback is traceable too.
 * v7: on Krea the look follows the framing sentence and a non-explicit audience
 * is left off.
 * v8: visual-bible characters named in a frame get an appended identity, and a
 * stated skin tone is kept beside the name.
 * v9: scene cards carry a dialogue mode and lines long enough for it.
 * v10: a brief project dialogue depth drafts brief cards.
 * v11: a person's mirror reflection is stated to be them, inside the glass.
 */
export const BUILDER_VERSION = "builders-v11";
