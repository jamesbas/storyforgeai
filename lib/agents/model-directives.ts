import { isMinimaxFamily, type ModelFamily } from "@/lib/wangp/family";
import type { ImagePromptFamily } from "@/lib/wangp/image-capabilities";
import { WORDS_PER_SECOND } from "@/lib/agents/media-prompt-spec";

/**
 * Per-family prompt rules for the Image and Video Prompt Agents.
 *
 * These come from each developer's own published guidance rather than from
 * folklore, because the families disagree on points that matter. FLUX wants
 * exclusions stated positively and treats lighting as the highest-leverage
 * instruction; Qwen wants literal copy quoted and layout named; Wan's official
 * image-to-video formula is motion plus camera and nothing else; LTX wants one
 * flowing present-tense shot and writes the soundtrack from the same text.
 *
 * The family is resolved from the model the project's keyframes render on, and
 * only when the project pins one, so an unpinned project gets no directive at
 * all. That is deliberate: a directive written for FLUX and rendered by Qwen is
 * worse than none. The image families since SPEC-014 M4 are WanGP's finer
 * `ImagePromptFamily` split, each worded from the prompt guidance WanGP ships
 * with the model (`prompt_infos` in its handler).
 */

const QWEN_ORDER =
  "Order the prompt as format, then subject, then layout, then lighting and finish. Any " +
  "lettering that must appear in frame goes in quotation marks exactly as it should read, " +
  "with its position and relative size stated; if no lettering belongs in the shot, say so. ";
const QWEN_MATERIALS =
  "Describe a material only when it distinguishes a subject or matters to the action.";

export function imagePromptDirective(family: ImagePromptFamily): string {
  switch (family) {
    case "fibo":
      return (
        " This frame renders on Fibo 2.0. Describe visible subjects, count, placement, materials, " +
        "background, lighting direction, camera angle and one coherent style. Avoid vague quality " +
        "tags such as masterpiece, ultra-detailed and 8K. State intended lettering exactly in " +
        "quotes with its placement and typography; do not invent lettering or placeholder text. " +
        "For a source-frame edit, describe the desired local result, not a long inventory of " +
        "everything that must remain unchanged. Write prose here: StoryForge converts the accepted " +
        "frame into validated VGL JSON after cast and continuity checks."
      );
    case "flux":
      // Only the Base checkpoints run with guidance, so a negative reaches the
      // distilled ones only as wording in the prompt (SPEC-014 M3).
      return (
        " This scene renders on FLUX, which may not receive a negative prompt: anything you want " +
        "kept out of the frame must be written into the prompt as the thing to render instead. Write " +
        '"crisp subject detail" rather than "no blur", "a sparse, uncluttered setting" rather ' +
        'than "no clutter". Give lighting one short clause naming its source and quality. ' +
        "Where a colour must be exact, give the name and its hex value."
      );
    case "flux3":
      // flux3_handler.py prompt_infos: "write a complete scene caption"; BFL's
      // guide opens on the type and medium and has no exclusions. Its text
      // encoder drops any line starting with # (flux3/text_encoder.py).
      return (
        " This scene renders on FLUX 3. Write each prompt as one complete scene caption in " +
        "natural language. Open by naming the kind of picture, taken from the project's style, " +
        "with its framing, as in 'A horizontal cinematic photograph, medium shot at eye level, " +
        "of' — this replaces opening on the bare shot size. Then give the subject and what they " +
        "are doing, the background, the light and the palette. Where several people share the " +
        "frame, say where each one is: left, centre or right, nearer or farther. Describe light " +
        "by its source and the effect it has on the scene rather than with a mood word. FLUX 3 " +
        "takes no exclusions, so describe what is there: 'an empty street', not 'no cars'. Put " +
        "any lettering that must appear in double quotes exactly as it should read. Never begin " +
        "a line with #: FLUX 3 skips every such line."
      );
    case "qwen":
      return (
        " This scene renders on Qwen-Image, which is unusually literal about structure and text. " +
        QWEN_ORDER +
        QWEN_MATERIALS
      );
    case "qwen21":
      // Qwen's own prompt writer for 2.1 (Qwen-Image-2.1-PE-T2I,
      // system_prompt.txt), in its order. qwen21_handler.py prompt_infos:
      // "Text-rendering quality is moderate. Prefer short quoted text".
      return (
        " This scene renders on Qwen Image 2.1. Write each prompt as its makers do: one paragraph " +
        "observing a finished picture, never instructing. Open with one sentence naming the kind " +
        "of picture, its framing, its subject, and the setting and main colours behind them, as in " +
        "'The image is a horizontal cinematic photograph, a medium shot at eye level, of' — this " +
        "replaces opening on the bare shot size, and the word for the kind of picture, taken from " +
        "the project's style, is never left out. Then describe the background. Then cross the " +
        "frame from left to right, opening about every third sentence on a position, such as 'On " +
        "the left'; where one person fills the frame, go instead from pose and placement to face " +
        "and hair, each garment, what the hands touch, and the edges of the frame. Give the light " +
        "one sentence of its own, beginning 'The lighting is', and close with a single sentence " +
        "on the overall composition. Give each colour a modifier and name each material. Any " +
        "lettering that must appear goes in straight double quotes with its position. Keep quoted " +
        "text short: longer lettering renders unreliably. When there is none, do not mention " +
        "lettering at all."
      );
    case "h3_image":
      // h3_image.py H3_IMAGE_PROMPT_INFOS and MiniMax's h3-image-prompt-writing
      // skill: one detailed paragraph describing the whole image, starting with
      // what it is; long prompts read to the end. The sentence saying a picture
      // has no text is added as the job is built (picture-opening.ts).
      return (
        " This scene renders on MiniMax H3 Image, which reads a long prompt to its end. Write one " +
        "complete paragraph describing the whole image. Always open with what the image is and " +
        "its framing, as in 'The image is a horizontal cinematic photograph, a medium shot at eye " +
        "level, of', taking the kind of picture from the project's style; this replaces opening on " +
        "the bare shot size. Then place every subject — centre, left, upper right — before giving " +
        "their details, with materials and light by source and direction. Quote any visible " +
        "lettering exactly and say where it sits. Use no hype words such as stunning or " +
        "masterpiece."
      );
    case "z_image":
      // z_image_handler.py prompt_infos; its text encoder stops at 512 tokens
      // (pipeline_z_image.py).
      return (
        " This scene renders on Z-Image. Write each prompt as a natural-language description of " +
        "the finished image: after the framing, the subject and what they are doing, then the " +
        "composition, background, lighting, colours and medium. Z-Image reads only its first 512 " +
        "tokens, about 370 words, and drops the rest, so put the important details first. Spell " +
        "any visible lettering exactly, in double quotes."
      );
    case "ideogram":
      // ideogram4/prompt_enhancer.py: trained on captions ordered overview,
      // style, background, then elements; plain text works.
      return (
        " This scene renders on Ideogram, which follows a caption in the order it was trained on. " +
        "After the framing, give one or two sentences describing the whole image, then its style — " +
        "mood, lighting and medium — then the background, then each subject or object in turn with " +
        "its place in the frame. Write every visible word in double quotes exactly as it should " +
        "read and say where it sits. Write plain prose, never JSON."
      );
    case "hidream":
      // WanGP's shared IMAGE_PROMPT guidance, which the HiDream handler uses.
      return (
        " This scene renders on HiDream. After the framing, name the subject and what they are " +
        "doing, then the composition, the setting, the lighting, the colours and the medium, with " +
        "the most important requirements first. Quote any visible writing exactly, in double " +
        "quotes, and say where it belongs."
      );
    case "krea":
      // Krea 2's published prompting guide and expansion instructions: natural
      // language describing a visible result, attributes bound to their
      // subject, concrete light and materials, quoted lettering, essentials
      // early, and none of the tag syntax other tools taught.
      return (
        " This scene renders on Krea 2. Write each prompt as one natural-language paragraph " +
        "describing the visible result — not a tag list, and never instructions to the model. " +
        "After the framing, lead with the subject and what they are doing, then placement and " +
        "spatial relationships, then the setting, then light, then materials and palette; keep " +
        "anything essential early. Krea reads only about the first 380 words and silently drops " +
        "the rest, so in each person's sentence give their name, then what they are doing and " +
        "what they touch, then where they are, and only then how they look: the frame's key " +
        "action and point of contact belong in the first third of the prompt, never after a " +
        "long appearance description. Place each person once; a position stated twice can be " +
        "drawn as a second person. " +
        "Bind every attribute to the person or object it belongs to, " +
        "so it is clear who wears which colour and who holds what. Describe light by its source, " +
        "direction and visible effect — a window on the left casting soft highlights across one " +
        "cheek — rather than a mood word, and name materials by how they look, such as brushed " +
        "steel, rough linen or glazed ceramic. The project's look is placed beside the framing " +
        "automatically: do not stack competing style labels. Put any lettering that must appear " +
        "in double quotes exactly as it should read and name the surface carrying it, such as a " +
        "sign or label; never invent visible text, logos or branding. Do not use quality tags " +
        "such as masterpiece, best quality or 8K, weighting syntax such as (subject:1.3), " +
        "aspect-ratio flags such as --ar, or <lora:…> tags; Krea reads them as words. Remove " +
        "contradictions before answering: a tight close-up cannot also show a full body, and an " +
        "overhead view cannot also be eye level. State exclusions as the thing to render " +
        "instead — 'an empty, uninterrupted wall' rather than 'no clutter'. Keep the negative " +
        "prompt to a few terms aimed at a failure this frame is genuinely at risk of, not a " +
        "generic quality or anatomy list."
      );
    default:
      return "";
  }
}

/** The edit rules both source kinds share: what to change and what to keep. */
const EDIT_FIELD_RULES =
  "Also return endFrameEditPrompt: a self-contained image-edit instruction beginning " +
  "'Edit the supplied reference frame'. ";

const EDIT_CONTENT_RULES =
  "specify the concrete changes to each named person's pose, expression, contact, " +
  "placement and props. State the resulting shot size, angle and headcount; describe one final " +
  "still, never a movement sequence. Preserve faces, hair, wardrobe, setting, lighting and style " +
  "unless this scene explicitly changes them; spell out any directed wardrobe or camera change. " +
  "Additional character photographs are identity references for those same people, not extra " +
  "people to insert or a scene to copy. Describe an arriving person's appearance and outfit " +
  "from this scene's own cast and wardrobe, never copy an existing person's clothing onto them. " +
  "The destination's geography and camera position come from this scene's plan, not the source. " +
  "Focus on what changes rather than recreating the whole " +
  "image or repeating an inventory of unchanged details. The framing-first rule applies to the " +
  "creation fields, not this edit field: lead with the edit. Keep endFramePrompt as a standalone " +
  "creation description of the same final state, for renders where no source frame is available. " +
  "Full appearance and style-description rules apply to the creation fields only; for the edit, " +
  "name the affected people and preserve unchanged details from the source rather than restating " +
  "them. Describe appearance and clothing only for an arrival or a directed change. ";

export const CARRIED_FRAME_EDIT_DIRECTIVE =
  " This scene's closing image is an edit of the supplied carried frame, not a new image. " +
  EDIT_FIELD_RULES +
  "Compare carriedFrame.shows with the intended closing state and " +
  EDIT_CONTENT_RULES +
  "startFramePrompt remains a description of the inherited opening, not an edit. StoryForge " +
  "copies that opening from the preceding accepted closing-frame prompt automatically; do not " +
  "reset its framing, people, wardrobe or pose to match this scene's destination.";

/**
 * The same edit, sourced from this scene's own opening frame.
 *
 * Scene 1 and the scene after a real cut inherit nothing, so their opening is
 * either rendered from startFramePrompt or a photograph the user supplies in
 * its place. Writing the closing frame as an edit of that opening is what keeps
 * a supplied first frame's person, wardrobe and set in the rest of the piece.
 */
export const OWN_START_EDIT_DIRECTIVE =
  " This scene's closing image is an edit of its own opening image, not a new image: StoryForge " +
  "renders the start frame — or uses a photograph the user supplies in its place — and then edits " +
  "it into the closing frame. " +
  EDIT_FIELD_RULES +
  "Compare your startFramePrompt with the intended closing state and " +
  EDIT_CONTENT_RULES +
  "startFramePrompt is a full creation prompt for the opening and follows every creation rule.";

/** A carried frame fixes identity, not the destination shot's geography. */
export const CARRIED_FRAME_MATCH_INSTRUCTION = {
  inherited:
    " Edit the supplied reference frame into this shot: its location, framing, camera position" +
    " and action come from this scene's own description, not from the reference frame." +
    " The named characters' faces, wardrobe, hair and styling are exactly as in the supplied" +
    " reference frame; identical clothing on them." +
    " Anyone else is dressed and styled only as this scene's own description says, and never" +
    " takes clothing from a person in the reference frame." +
    " Integrate every change naturally and alter nothing else.",
  inheritedChangingWardrobe:
    " Edit the supplied reference frame into this shot: its location, framing, camera position," +
    " action and clothing come from this scene's own description, not from the reference frame." +
    " The named characters' faces, hair and styling are exactly as in the supplied reference" +
    " frame." +
    " Integrate every change naturally and alter nothing else.",
} as const;

export function buildCarriedFrameEditPrompt(endPrompt: string, wardrobeChange = false): string {
  const instruction = wardrobeChange
    ? CARRIED_FRAME_MATCH_INSTRUCTION.inheritedChangingWardrobe
    : CARRIED_FRAME_MATCH_INSTRUCTION.inherited;
  return `${instruction.trim()} Desired final still state: ${endPrompt}` +
    " Use any additional character photographs only as identity references, not as extra people.";
}

export type VideoDirectiveOptions = {
  segmentSeconds: number;
  /** Whether the model writes its own soundtrack from this prompt. */
  nativeAudio: boolean;
};

/**
 * Allow a short progression of the same action, not a growing list of events.
 */
function actionBeats(segmentSeconds: number): string {
  const beats = Math.min(3, Math.max(1, Math.floor(segmentSeconds / 4)));
  return beats === 1 ? "one beat" : `${beats} beats`;
}

export function videoPromptDirective(
  family: ModelFamily,
  { segmentSeconds, nativeAudio }: VideoDirectiveOptions,
): string {
  switch (family) {
    case "wan":
      return (
        " This clip renders on Wan, whose published image-to-video formula is motion plus camera " +
        "movement and nothing more. Keep the prompt short and literal: one thing that happens with " +
        "its direction and speed, at most one smaller movement alongside it, then the camera. " +
        "Qualify every " +
        'movement with pace — "slowly turns", "takes one cautious step" — because an unqualified ' +
        "verb renders as an average of every speed it could mean. If the camera is locked, say " +
        '"fixed camera, unchanged framing" rather than leaving it unsaid.'
      );
    case "ltx":
      return (
        " This clip renders on LTX. Write one flowing paragraph in the present tense, with " +
        "six short visual and motion sentences at most, and fewer for a held shot; spoken lines " +
        "are additional and are kept whole and verbatim, however many turns there are. Convey feeling " +
        "through what the body does — a jaw tightening, a gaze dropping — never through an " +
        "emotional label, which the model cannot render. State the camera move relative to the " +
        "subject and say what the framing settles on at the end, so the movement has somewhere " +
        "to finish. Avoid signs, logos and readable text: this model does not hold them steady. " +
        // LTX asks for the action as a sequence flowing from beginning to end,
        // which the general one-action limit would cut short. Anchoring is not
        // density: there is still one thing the clip is about, stated first.
        `Write the action as a chronological sequence rather than one isolated movement — at ` +
        `most ${actionBeats(segmentSeconds)}, the first being what the clip is about and any ` +
        "that follow leading on from the same primary action, not independent new actions. " +
        // Newer LTX checkpoints can cut inside a single generation. Every clip
        // here opens on a keyframe that is already rendered and joins the next
        // segment at a seam decided elsewhere, so a cut is never wanted.
        "Keep it to one continuous take. LTX can cut between shots inside a single clip and this " +
        "one must not: it opens on a keyframe that is already rendered, and it is one segment of " +
        "a longer piece whose joins are decided elsewhere, so a cut invents a shot the storyboard " +
        "never planned and breaks the join to the next segment. Do not name a transition of any " +
        'kind — no "cut to", "a hard cut", "match cut" or "dissolve". ' +
        // Chaotic motion is where the model still produces artifacts.
        "Prefer motion that is plausible and simply described; highly chaotic movement renders " +
        "with artifacts." +
        (nativeAudio
          ? " LTX writes the soundtrack from this same prompt. Describe the ambience and any " +
            "Foley, and put every spoken line in quotation marks with the delivery named. Name " +
            "the language and the accent whenever a line is not spoken in unaccented English. " +
            `About ${Math.round(segmentSeconds * WORDS_PER_SECOND)} words of speech fill ` +
            `${segmentSeconds} ` +
            "seconds at a natural pace. This is capacity, not a target: keep the authored lines " +
            "verbatim rather than padding, shortening or replacing them. Place the speech " +
            "alongside the ongoing physical action, not in a pause after it."
          : "")
      );
    case "minimax":
    case "minimax_ref2va":
      return (
        // The two variants take their conditioning in opposite ways, and the
        // prompt is the only thing that tells Ref2VA what its pictures are.
        (family === "minimax_ref2va"
          ? " This clip renders on MiniMax H3 in reference mode. The opening frame, the closing " +
            "frame and a photograph of each character are handed to the model as reference " +
            "images, and none of them is positional: the model knows what a picture is only " +
            "because the prose says so. Both frames are named for it separately, so do not " +
            "re-describe the opening composition in your own words — a sentence describing the " +
            "opening differently from the frame that was rendered is what the model builds " +
            "instead of the frame. Open at the state the start-frame prompt describes, in the " +
            "same pose and framing, and let the first thing you write be the first thing that " +
            "changes. Name each character exactly as the scene card names them and describe how " +
            "they look, because that description is what binds a photograph to a person in the " +
            "shot; without it the likeness lands on whoever the model chooses. "
          : " This clip renders on MiniMax H3 in first-and-last-frame mode: the two keyframes " +
            "are pinned to the opening and closing moments and the model generates the path " +
            "between them. Describe that path, not the endpoints — the frames already fix how " +
            "the shot opens and closes, so write only the visible changes in " +
            "the order they happen, then how the differences narrow until the closing frame is " +
            "reached. ") +
        "Keep " +
        "it to one continuous shot with no cuts. Begin with the first change from the opening " +
        "frame, then give one thing that happens and at most one smaller movement alongside " +
        "it, each qualified with its pace. " +
        // MiniMax publishes a controlled camera vocabulary and asks for the move
        // to be written as an action inside the shot rather than appended as
        // labels. Amplitude and speed are stated only when not ordinary.
        "Write the camera as a single move inside the action, in MiniMax's own terms — push in, " +
        "pull out, zoom in, zoom out, pan left or right, truck left or right, tilt up or down, " +
        "pedestal up or down, arc shot, tracking shot, static shot — qualified only where it is " +
        'not ordinary: "with small amplitude" or "with large amplitude", "at slow speed" or ' +
        '"at fast speed". A locked camera holds a static shot, and say so rather than leaving ' +
        "it unsaid. " +
        // Verified against a live WanGP schema: minimax_h3_fl2va declares no
        // negative_prompt field, so an exclusion sent as one never arrives.
        "This model has no negative prompt, so anything that must stay out of the clip has to " +
        "be written as the thing to show in its place. " +
        "Keep the visual prose short and concrete. There is no minimum length: never pad the " +
        "prompt with repeated composition, wardrobe, anatomy or cinematic language. Preserve " +
        "the frame's roles and positions while describing the action's visible changes." +
        (nativeAudio
          ? " H3 writes the soundtrack from this same prompt, and it keeps three layers apart. " +
            "Ambience and physical sound — weather, traffic, footsteps, fabric, impacts, " +
            "breathing — are the scene's continuous soundscape and should be tied to things " +
            "visibly happening. Score that only the audience can hear is described by its " +
            "instrumentation, tempo and how it builds or fades, never by the mood it is meant " +
            "to produce, which the model cannot render. Speech is the third: name who speaks " +
            "and establish them once — age, whether they are on or off screen, pitch and pace " +
            "— and keep the delivery outside the quotation marks with only the spoken words " +
            "inside, word for word. " +
            `About ${Math.round(segmentSeconds * WORDS_PER_SECOND)} words of speech fill ${segmentSeconds} ` +
            "seconds at a natural pace. This is capacity, not a target: keep the authored lines " +
            "verbatim rather than padding, shortening or replacing them. Place the speech " +
            "alongside the ongoing physical action, not in a pause after it. " +
            // H3 fields the three layers separately, so they are returned
            // separately: `videoSoundscape` for ambience and physical sound,
            // `videoScore` for the audience-only music.
            "Return the ambience as `videoSoundscape` — one to four sentences covering weather, " +
            "room tone, footsteps, fabric, impacts and breathing, but never the dialogue or the " +
            "score. Return the audience-only music as `videoScore`, one to three sentences of " +
            "instrumentation, tempo and how it develops; write `N/A` where the scene should " +
            "carry no score. Keep the spoken lines in the clip prompt itself."
          : "")
      );
    case "flux":
    case "qwen":
    case "krea":
    default:
      return "";
  }
}

/**
 * Whether this video model writes audio from the prompt.
 *
 * Family-derived rather than read from WanGP's `returns_audio` capability,
 * because prompts are written without a WanGP round trip and must work in demo
 * mode. Adding a family here is the cost of that.
 */
export function hasNativeAudio(family: ModelFamily): boolean {
  return family === "ltx" || isMinimaxFamily(family);
}

/**
 * What to say when a scene opens on the frame the previous one ended with.
 *
 * Under `reuse_end_frame` continuity the start frame is not rendered from this
 * scene's start-frame prompt — it *is* the previous scene's end frame. Left
 * unsaid, the agent writes an opening from its own start-frame prompt and the
 * two describe different shots: one clip was told to hold a picture of a woman
 * leaning over a table while its prose opened on a close-up of a man reading
 * cards. Both cannot be first, and prose wins.
 */
export function inheritedOpeningDirective(previousEndFramePrompt: string | undefined): string {
  const shows = (previousEndFramePrompt ?? "").replace(/\s+/g, " ").trim();
  if (!shows) return "";
  return (
    " This clip does not open on its own start-frame prompt. It continues straight out of the " +
    `previous scene, whose final frame is: "${shows}" — that image is the first frame of this ` +
    "clip. Do not describe the opening: begin at what that frame already shows and write only " +
    "what changes from there. An opening you describe differently is what gets rendered instead " +
    "of the frame."
  );
}
