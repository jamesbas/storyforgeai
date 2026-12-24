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
  // v5: an approved Concept Contract's requirements are supplied and stated
  // as the highest authority; the arc records the direction and contract
  // revision it was written for.
  // v6: a failed attempt names what visibly stops it, and the World Bible's
  // rules are supplied, below the concept, the brief and approved requirements.
  storyArchitect: "story-architect-v6",
  // v3: the concept's stated skin tone or ethnicity for people outside the cast
  // is quoted, required in their descriptions, and asked for again when dropped.
  // v4: approved concept requirements are supplied and outrank every plan.
  // v5: garments, accessories and features are described by what is there,
  // never as an absence an image model would draw.
  visualBible: "visual-bible-v5",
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
  // v9: approved concept requirements ride in the shared prefix and outrank
  // every plan.
  // v10: a card with a physical act ends on that act held, and the release
  // begins the next card, so the closing keyframe shows it.
  // v11: ids, numbering, timing and status are no longer asked of the model;
  // they were always derived, and a card that omitted one lost its batch.
  // v12: hands are at the height of what they reach for, a body has room to
  // move, and a restraint says where it is fixed (realistic styles only).
  // v13: each act is checked against what holds, covers or blocks the body doing it,
  // and a touch says who moves to make it (realistic styles only).
  storyboard: "storyboard-v13",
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
  // v15: given the scene's approved concept requirements, and told to name a
  // seat by its role rather than as a side of the car or a depth in the cabin.
  // v16: the seat rule only for a scene whose card has a seat or a vehicle.
  // v17: the end frame holds a physical act at its clearest instant; a frame
  // that leaves out or contradicts an approved requirement is retried, then
  // repaired; on Krea, each person's action comes before their appearance and
  // the prompt is held under what Krea reads.
  // v18: a frame names only what its shot size can hold, and describes
  // garments and features by what is there rather than as absences.
  // v19: written for the model the keyframes render on, not the pin by name
  // (SPEC-014 M4): a directive each for FLUX 3, Qwen Image 2.1, MiniMax H3
  // Image, Z-Image, Ideogram and HiDream, FLUX's "no negative prompt" becomes
  // "may not receive one", and every 512-token model is held under what it reads.
  // v20: the framing to open with takes its camera height from the shot plan
  // first and is never read from raised arms or a lamp, and a retry names anyone
  // the frame shows without describing.
  // v21: Qwen Image 2.1, MiniMax H3 Image and FLUX 3 open by naming the kind of
  // picture, and Qwen 2.1 follows its makers' own order.
  imagePrompt: "image-prompt-v21",
  // v4: a scene continuing from the one before it is handed its actual opening
  // frame in the payload, not just told about it in the system prompt.
  // v8: story characters are named in the cast line, and Ref2VA binds each
  // person with a phrase that includes a stated skin tone.
  // v9: every spoken line is introduced by its speaker's name, never a pronoun,
  // and LTX's sentence cap covers visual prose only.
  // v10: Ref2VA's identifying phrase is capped at eight words, given once, and
  // no longer restates appearance the reference images carry.
  // v11: given the scene's approved concept requirements and the seat rule.
  // v12: the seat rule only for a scene whose card has a seat or a vehicle.
  // v13: movement is told in the order it can happen, and nobody speaks aloud
  // while their mouth is busy.
  videoPrompt: "video-prompt-v13",
  variants: "variants-v2",
  // v2: the concept's stated skin tone or ethnicity for people outside the cast
  // is quoted and required wherever they are described.
  // v3: forbidden contradictions are described as rules the planners read, not
  // as negative prompts (nothing appends them to one); approved concept
  // requirements are supplied and outrank every plan.
  // v4: heights and distances are relations unless the concept or cast measures
  // them, and the rules must all hold at once (realistic styles only).
  worldBible: "world-bible-v4",
  // v2: with dialogue on, each scene intent says whether it is carried by
  // conversation, a brief line or silence.
  // v3: a chosen dialogue depth is stated instead of asking per scene.
  // v4: approved concept requirements are supplied and outrank every plan.
  // v5: World Bible facts are kept as written, never re-derived.
  director: "director-v5",
  // v2: approved concept requirements are supplied and outrank every plan.
  // v3: World Bible facts are kept as written, never re-derived.
  cinematographer: "cinematographer-v3",
  // v2: the production design summary is no longer described as appended to
  // every render prompt (nothing appends it); approved concept requirements
  // are supplied and outrank every plan.
  artDirector: "art-director-v2",
  audio: "audio-v1",
  // v2: handed the appearance of everyone in the scene and the previous scene,
  // both of which it was already asked to judge against.
  qc: "qc-v2",
  conceptReader: "concept-reader-v1",
  // v1: one scene per call, with exact mode targets, the previous scene's lines
  // and the reason any earlier attempt was rejected.
  dialogue: "dialogue-v1",
  // v1: lists the facts the concept must keep, each quoting the typed concept,
  // with entities, details left open and questions for the writer.
  // v2: merges facts that restate each other, says when a temporary state ends,
  // and leaves no two requirements contradicting each other.
  conceptContract: "concept-contract-v2",
  // v1: two or three ready-made requirements per open item, or the requirement
  // that already settles it.
  conceptOptions: "concept-options-v1",
  // v1: which requirements hold throughout and which belong to the scenes that
  // show them.
  requirementBinding: "requirement-binding-v1",
  // v1: where each body and object is at both ends of a scene, and what changes.
  // v2: also read from what a card says we see, and a second unnamed hand is the
  // left one rather than the right again.
  sceneState: "scene-state-v2",
  // v3: cards are read with what they say we see, and each scene is also read as
  // it plays: the card against both pictures, the edit and the clip.
  poseReview: "pose-review-v3",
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
