import { ChecksTable } from "@/components/shared/checks-table";
import { AppShell } from "@/components/shell/app-shell";
import {
  ASPECT_RATIO_DOCS,
  AUDIENCE_PRESETS,
  AUDIO_TOGGLE_DOCS,
  CREATIVE_MODE_DOCS,
  GENERATION_MODE_DOCS,
  RESOLUTION_DOCS,
  SCENE_CONTINUITY_OPTIONS,
  STYLE_PRESETS,
  TONE_PRESETS,
  type PresetOption,
} from "@/lib/presets";
import { MAX_CONCEPT_CHARACTERS } from "@/lib/types";
import { ESTIMATE_HARDWARE } from "@/lib/wangp/render-estimate";

export const metadata = {
  title: "Help · StoryForgeAI",
  description: "How to use StoryForgeAI, end to end.",
};

type Section = { id: string; title: string };

const TOC: Section[] = [
  { id: "overview", title: "1. What StoryForgeAI does" },
  { id: "concepts", title: "2. Key concepts" },
  { id: "fields", title: "3. Field reference (New Project)" },
  { id: "characters", title: "4. Character library" },
  { id: "conceptimages", title: "5. Concept images" },
  { id: "quickstart", title: "6. Quick start" },
  { id: "workflow", title: "7. The end-to-end workflow" },
  { id: "pages", title: "8. Every screen explained" },
  { id: "agents", title: "9. The creative team (agents)" },
  { id: "systemprompts", title: "10. Custom system prompts" },
  { id: "wangp", title: "11. WanGP & generation" },
  { id: "qc", title: "12. QC, scene check, attempts & approval" },
  { id: "assembly", title: "13. Assembly & exports" },
  { id: "scheduler", title: "14. Scheduler (overnight runs)" },
  { id: "deepy", title: "15. Deepy assist" },
  { id: "flags", title: "16. Modes & feature flags" },
  { id: "faq", title: "17. FAQ & troubleshooting" },
];

function Anchor({ id }: { id: string }) {
  return <span id={id} className="block -mt-24 pt-24" aria-hidden />;
}

/** Option list rendered from the same catalog the New Project form uses. */
function OptionList({ options }: { options: readonly PresetOption[] }) {
  return (
    <dl className="mt-2 space-y-2">
      {options.map((option) => (
        <div key={option.value}>
          <dt className="text-sm font-medium text-slate-100">{option.label}</dt>
          <dd className="text-sm leading-relaxed text-slate-300">{option.description}</dd>
        </div>
      ))}
    </dl>
  );
}

function DocList({ docs }: { docs: Readonly<Record<string, string>> }) {
  return (
    <dl className="mt-2 space-y-2">
      {Object.entries(docs).map(([key, description]) => (
        <div key={key}>
          <dt className="text-sm font-medium text-slate-100">
            <code>{key}</code>
          </dt>
          <dd className="text-sm leading-relaxed text-slate-300">{description}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A screen, as it actually looks.
 *
 * Served from `public/screenshots`, the same files README.md and
 * docs/architecture.md embed, so there is one set to keep current rather than two.
 * Recapture with `npm run docs:screenshots`.
 */
function Screenshot({ src, alt }: { src: string; alt: string }) {
  return (
    <figure className="mt-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/screenshots/${src}`}
        alt={alt}
        loading="lazy"
        className="w-full rounded-md border border-white/10 bg-black"
      />
      <figcaption className="mt-1 text-xs text-slate-500">{alt}</figcaption>
    </figure>
  );
}

export default function HelpPage() {
  const card = "rounded-lg border border-white/10 bg-panel/40 p-5";
  const h2 = "text-xl font-semibold";
  const h3 = "mt-4 font-semibold text-slate-100";
  const p = "mt-2 text-sm leading-relaxed text-slate-300";
  const li = "text-sm leading-relaxed text-slate-300";

  return (
    <AppShell>
      <div className="space-y-8">
        <header>
          <h1 className="text-3xl font-semibold">Help &amp; user guide</h1>
          <p className="mt-2 text-sm text-slate-400">
            Everything you need to take a single idea all the way to an assembled video —
            explained step by step. StoryForgeAI runs fully offline in demo mode, so you can
            explore every feature without any setup.
          </p>
        </header>

        {/* Table of contents */}
        <nav className={card} aria-label="Contents">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Contents</h2>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {TOC.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="text-sm text-accent underline underline-offset-2">
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        {/* 1. Overview */}
        <section className={card}>
          <Anchor id="overview" />
          <h2 className={h2}>1. What StoryForgeAI does</h2>
          <p className={p}>
            StoryForgeAI is a local-first <strong>agentic creative studio</strong>. You give it a
            concept and a target duration; it plans a full production the way a small studio would —
            a creative brief, story arc, visual style guide, scene-by-scene storyboard, image and
            video prompts, generation settings, and finally an assembled cut.
          </p>
          <p className={p}>
            Instead of sending one big prompt to a video model, it builds a structured, editable
            plan first, then uses that plan to drive generation. You stay in control with review and
            approval steps along the way.
          </p>
        </section>

        {/* 2. Concepts */}
        <section className={card}>
          <Anchor id="concepts" />
          <h2 className={h2}>2. Key concepts</h2>
          <h3 className={h3}>Segment length</h3>
          <p className={p}>
            Every video is planned as a series of <strong>equal-length scenes</strong>. Clip length is
            set per project, from 5 to 20 seconds, and the number of scenes is{" "}
            <code>ceil(duration ÷ clip length)</code>. If your target isn&apos;t an exact multiple of
            the clip length, the final scene is marked with a trim so the finished video matches your
            requested length. Example: a 90-second video at 20s clips → 5 scenes (100s generated),
            with the last scene trimmed by 10 seconds. The 20-second ceiling is the video model&apos;s
            native window; longer clips would need sliding-window generation.
          </p>
          <h3 className={h3}>Project</h3>
          <p className={p}>
            A project holds everything for one video: your inputs, the creative artifacts each agent
            produces, generated media attempts, the assembly, and a decision history.
          </p>
          <h3 className={h3}>Agents &amp; artifacts</h3>
          <p className={p}>
            Each agent is a specialist that produces one artifact (e.g. the Story Architect produces
            the story arc). You can regenerate any artifact at any time.
          </p>
          <h3 className={h3}>Demo mode</h3>
          <p className={p}>
            Out of the box the app uses deterministic mock agents and a mocked generation backend, so
            it works with no API keys, no database, and no WanGP server. Turning on real integrations
            is a configuration change (see <a href="#flags" className="text-accent underline underline-offset-2">Modes &amp; feature flags</a>).
          </p>
        </section>

        {/* 3. Field reference */}
        <section className={card}>
          <Anchor id="fields" />
          <h2 className={h2}>3. Field reference (New Project)</h2>
          <p className={p}>
            Every field on the New Project form changes what the agents plan and, for most of them,
            what text is sent to the generation models. This section defines each option.
          </p>

          <h3 className={h3}>Concept</h3>
          <p className={p}>
            Your idea in plain language. It is the seed for the creative brief, the story arc and
            every scene description, so a sentence with a subject, a setting and a change works far
            better than a single noun.
          </p>
          <p className={p}>
            A full scene-by-scene treatment is welcome — the box counts its length against a limit
            of {MAX_CONCEPT_CHARACTERS.toLocaleString("en-GB")} characters as you type. The limit
            exists because every planning agent is handed the whole concept: one long enough to
            overrun your planning model&apos;s context makes each of them fall back to a generic
            plan, which reads as a poor film rather than an error.
          </p>
          <p className={p}>
            <strong>Expand with AI</strong>, above the box on the New Project form, offers a fuller
            version of what you have typed. It sends your words together with the running time,
            style, tone, audience and creative format set beside them. The model must preserve every
            concrete choice and intensity level, then add an opening state, causal developments,
            escalation or a turn, and a visibly changed ending sized to the running time. It may add
            compatible connective details, but not names, brands, dialogue, a separate subplot,
            moral, camera direction or a new outcome. A short paraphrase is rejected rather than
            offered as an expansion. A skin tone or ethnicity you give someone — &ldquo;two Black
            robbers&rdquo; — is quoted to the model as something to keep. If the expansion drops it,
            the model is asked once more, and if it is still missing it is put back beside your own
            word for those people. Where you only wrote &ldquo;man&rdquo; or &ldquo;woman&rdquo;,
            which does not say who in the expansion is meant, you are told instead. The result appears underneath as a suggestion: nothing changes
            until you press <em>Use this</em>, and <em>Keep mine</em> discards it. It needs a planning
            model configured; without one the button says so rather than failing quietly.
          </p>
          <p className={p}>
            <strong>Attach reference images before you press it and they are read too.</strong> This
            is the one place a picture can shape what <em>happens</em> rather than only how it looks:
            everywhere else in the pipeline the images are turned into a description of setting,
            palette and light, which by design carries no events. Here they are read alongside your
            words while the concept is still being written, so a photograph can suggest a place, a
            period, weather, or a situation you had not yet decided. Your typed note still leads —
            where a picture suggests something the note rules out, the note wins. The status line
            afterwards says how many images were actually read, and tells you plainly when none were
            because no vision model is configured.
          </p>
          <p className={p}>
            <strong>Or start from the pictures alone.</strong> Leave the concept box empty, attach one
            or more reference images, and the button becomes <em>Write from images</em>. The model
            then finds a story in the pictures: it draws the premise, the people and the world from
            what they show, connects several pictures into one film rather than picking one, and
            gives it an opening, a turn and an ending sized to the running time and format you have
            set. It will not name anyone it thinks it recognises. The result is a suggestion like any
            other, so <em>Use this</em> puts it in the box to edit. This needs a vision model —
            without one there is nothing to write from, so the button says so instead of inventing
            a story.
          </p>
          <p className={p}>
            <strong>Which model writes it.</strong> When the vision model (Settings → AI planning
            models → Vision model, or <code>OPENAI_VISION_MODEL</code>) is a
            different model from your planning model, both buttons split the work: the vision model
            only describes the pictures — people, action, setting, period, light and mood — and the
            planning model writes the concept from that description. A small, fast vision model
            therefore never writes the story. When one model does both, it sees the pictures
            directly, which keeps detail a description would lose. The status line says which
            happened.
          </p>
          <p className={p}>
            <strong>What you typed is kept.</strong> Pressing <em>Use this</em> replaces the text in
            the box, but the project also records what you had typed before the first suggestion you
            accepted. Tick <strong>List the facts the film must keep</strong>, at the foot of the
            form, and the new project opens on the Agentic Canvas and reads your concept for its
            requirements: facts from your own words are listed as requirements, and anything only
            the suggestion added is offered separately for you to keep or dismiss. It is off by
            default, so the form goes straight to the storyboard; you can find them later from the
            canvas.
          </p>

          <h3 className={h3}>Duration &amp; clip length</h3>
          <p className={p}>
            Duration is the runtime you want. Clip length is how long each generated segment is, from
            5 to 20 seconds. Scene count is <code>ceil(duration ÷ clip length)</code>. Shorter clips
            give you more cuts and tighter control but multiply render time; longer clips cover more
            ground per render but drift more within a shot.
          </p>
          <p className={p}>
            Clip length stays editable on the project settings screen, because the video model does
            too and a model pinned later can want a different length. Changing it after the
            storyboard exists retimes every scene without adding or removing any, so the finished
            piece gets shorter or longer rather than being re-planned. Some models also have a
            length past which they stop rendering a clip in one pass and start stitching it together
            from overlapping passes internally — settings names that boundary for whichever model you
            have pinned, because a seam inside a clip is one StoryForgeAI can neither tune nor see.
          </p>

          <h3 className={h3}>Climax &amp; scenes after the climax</h3>
          <p className={p}>
            Optional. <strong>Climax</strong> is the one event your story builds to, in a line — for
            example <em>Marcus drops Dale with one punch</em>. Left blank, the Story Architect decides
            for itself which moment that is, and on a concept with several big moments that is a
            guess. Name something the concept already describes: if the two disagree, the model tends
            to follow the concept.
          </p>
          <p className={p}>
            <strong>Scenes after the climax</strong> is how many closing scenes follow it, from 0
            (end on the climax) to 3. Automatic allows one below ten scenes and two from ten up. The
            form shows which scene that puts the climax in for your runtime; everything before it is
            setup and build, which is where the time goes. It is stored as a count from the end, so
            it still means the same thing if you change the runtime later.
          </p>
          <p className={p}>
            Both stay editable under <strong>Story climax</strong> in the project settings. Changing
            either after the arc is written marks the arc out of date on the Agentic Canvas; it takes
            effect when you regenerate the Story Architect.
          </p>

          <h3 className={h3}>Aspect ratio</h3>
          <p className={p}>
            The shape of the frame. Together with the resolution preset it decides the exact size
            sent to WanGP — a 9:16 project renders portrait, not a cropped landscape. If the model
            publishes a list of sizes it accepts, the one closest to your project&apos;s shape is
            used, then the closest in size; a portrait project is never snapped to a landscape size.
          </p>
          <DocList docs={ASPECT_RATIO_DOCS} />

          <h3 className={h3}>Style</h3>
          <p className={p}>
            The visual look. It reaches generation directly: <code>&quot;&lt;style&gt; style&quot;</code>{" "}
            is appended to every start-frame, end-frame and video prompt after the prompt agent has
            written it, so it lands whether or not the agent thought to mention it. A term the
            prompt already contains is not repeated — a duplicated word in a diffusion prompt
            carries double the weight. Pick <em>Custom…</em> to type your own wording; it is used
            verbatim.
          </p>
          <p className={p}>
            The style also decides whether the planners are told to keep bodies, distances and
            restraints physically possible. Animated, illustrated, fantasy and surreal styles are
            not, whether picked from the list or typed.
          </p>
          <OptionList options={STYLE_PRESETS} />

          <h3 className={h3}>Tone</h3>
          <p className={p}>
            The emotional register, appended alongside the style as{" "}
            <code>&quot;&lt;tone&gt; mood&quot;</code>. Also used to write the music cue prompts and
            the narrator voice profile.
          </p>
          <OptionList options={TONE_PRESETS} />

          <h3 className={h3}>Audience</h3>
          <p className={p}>
            Who the piece is for. Shapes vocabulary, pacing and content limits in the creative brief
            and the story arc, and is appended to each render prompt as{" "}
            <code>&quot;Intended audience: …&quot;</code> — except on Krea 2 image prompts, where
            only an adult audience is stated, since nothing else is visible in a frame.
          </p>
          <p className={p}>
            StoryForgeAI applies no content filtering of its own — there is no moderation step, no
            blocklist and no age gate anywhere in the pipeline. What you can actually produce is
            decided by the planning model you have configured and by the licence of each WanGP model
            you generate with; several carry their own restrictions. Setting an adult audience tells
            the planning agents not to soften the material, nothing more.
          </p>
          <OptionList options={AUDIENCE_PRESETS} />
          <p className={p}>
            <strong>Changing these later.</strong> Audience, tone and style are in the{" "}
            <strong>Story settings</strong> card of the project&apos;s Settings page. A listed choice
            saves as you pick it; wording of your own has a button. Whatever is written from then on
            uses the new choice, and what you already have stays as it is. To use it in the pictures
            and clips, rewrite the prompts and render again. To change the story as well, run the
            Agentic canvas again, then regenerate the storyboard.
          </p>

          <h3 className={h3}>Resolution</h3>
          <p className={p}>
            Quality sets the frame size. At 16:9 that is 848×480, 1280×720 and 1920×1088. A few
            image models offer only certain sizes. MiniMax H3 Image has nothing that small, so
            Draft, Standard and High all render keyframes at its smaller 16:9 size, 2720×1536. The
            settings screen shows the size each button really makes.
          </p>
          <p className={p}>
            <strong>Native</strong> is a fourth keyframe quality: the size the rendering image
            model works best at, where one is known. MiniMax H3 Image renders 5472×3072 at 16:9
            (about 16 MP; 3072×5472 at 9:16, 4096×4096 square) in about 40 seconds text-only on an
            RTX 5070 Ti, little more than it spends at the smaller sizes, because it always works on
            a canvas of at least 4 MP. Qwen Image 2.1 renders 2752×1536 at its native 2K, about 150
            seconds; FLUX 3 Klein 2048×1152 at 16:9 or 9:16. Any other model, or aspect ratio,
            renders at High, and the settings screen says so beside the button. Reference images (a
            carried frame, character photographs) add time: an H3 Image keyframe with both took
            about 100 seconds. A 16 MP frame is about 5 MB on disk. Keyframe checks and the
            storyboard thumbnails use a 1536-pixel copy, and clips receive a copy of at most 4 MP, so
            neither has to handle the full frame. Clips never render at Native: choosing it for
            keyframes keeps the clips at the quality they had. A new project left on the New
            Project form&apos;s <em>automatic</em> quality starts at Native when its image model has
            a native size for its shape (the default image model, FLUX 3 Klein, does at 16:9 and
            9:16), with clips at Standard; otherwise it starts at Standard. A face swap returns a
            frame of about 1 MP at any quality, so a face-swapped Native keyframe is not 16 MP; the
            frame as rendered is kept beside it.
          </p>
          <p className={p}>
            Keyframes and clips are set separately on the project settings screen. They are different
            budgets: a video model can be slow enough that large clips are impractical, while the
            keyframes — which are what fix identity, wardrobe and set — have no reason to be rendered
            small. A video model can be held at a maximum whatever you pick if it is impractical
            above it; where that applies, StoryForgeAI also asks WanGP for the upscale rather than
            leaving it to whatever was last selected there. No model is currently held: MiniMax H3
            renders at all three sizes, snapped to its 32-pixel grid (832×480, 1280×704,
            1920×1088 at 16:9), and is much slower at the larger two.
          </p>
          <p className={p}>
            <strong>Denoising steps</strong> are set per model on the project settings screen. Left
            blank, a keyframe runs the step count WanGP publishes as the rendering model&apos;s
            recipe, at every quality: a distilled model such as FLUX.2 Klein keeps its 4 steps,
            which is faster and looks better than forcing 30. A number you type is remembered for
            that model only, so switching to another model uses its own recipe and switching back
            brings your number back; <strong>Reset to recommended</strong> removes it. A step count
            named in an accelerator LoRA&apos;s filename (<code>Lightning-8steps</code> → 8) still
            wins. Clips, and keyframes on a WanGP older than 21.33 (which may report its saved UI
            settings rather than the recipe), are decided from the model and its LoRAs with a floor
            that scales with quality. A step count you set before 3.42 becomes that model&apos;s own
            setting when the project loads, for the model the project was pinned to; one set on a
            project with no pinned model applied to whatever rendered, and is dropped. Below the
            step boxes,{" "}
            <strong>Guidance (CFG)</strong> appears when the rendering model has a CFG setting: blank
            uses StoryForge&apos;s value for that model (standard Qwen 2.1 4, Fibo 5) or else
            WanGP&apos;s own, and a number is remembered for that model only, within the range the
            model publishes.
          </p>
          <p className={p}>
            <strong>Image speed-ups</strong>, below the step boxes, appear when WanGP offers
            accelerator profiles for the model that renders keyframes (Qwen Image 2.1 and MiniMax H3
            Image; FLUX 3 Klein and Krea 2 offer none). A profile is WanGP&apos;s own recipe for
            running that model fast — accelerator LoRAs, a step count, a CFG and a sampler — applied
            whole and remembered for that model only. While one is chosen, the step and CFG boxes
            show its values, marked <em>set by</em> the profile, and a number you typed for that
            model is kept for when you go back to <strong>None</strong>. Most profiles run at CFG 1,
            where a negative prompt does nothing, so a keyframe&apos;s exclusions are written into
            its prompt instead. Accelerator LoRAs in the image LoRA list give way to the
            profile&apos;s own, which WanGP downloads the first time a keyframe uses them. Each
            profile is labelled from StoryForge&apos;s side-by-side keyframe tests: on Qwen Image
            2.1, Viggle Turbo v0.2.1 (6 steps) and v0.2 (5 steps) matched the 40-step recipe about
            8–9× faster at Native, Viggle Turbo 4 is fastest but softens small text, and both Pruna
            profiles are for drafts, including the one WanGP suggests; on H3 Image, pDMD 4 matches
            the recipe a little faster at Native, and pDMD 2 is for drafts and leaves a mesh texture
            below Native. WanGP&apos;s own suggestion is shown only for a profile StoryForge has not
            tested. Qwen Image 2.1 Turbo, a separate distilled model, is about as fast as the best
            Qwen 2.1 profile; a profile is for staying on the standard model and its LoRAs.
          </p>
          <p className={p}>
            <strong>Video speed-ups</strong>, also on the project settings screen, appear only when
            WanGP offers them for the video model. An <em>accelerator profile</em> is WanGP&apos;s own
            recipe — accelerator LoRAs, step count and sampler — applied whole, so its step count
            replaces both the floor and any video step override, and accelerator LoRAs in your list
            give way to its own while your style and character LoRAs still apply.{" "}
            <em>Compress reference pictures</em> (MiniMax H3 reference mode, WanGP v21.10+) drops
            the flat, unchanging parts of the photographs H3 is shown, for up to about twice as fast
            clips, and turns WanGP&apos;s step skipping off for them because WanGP cannot combine the
            two.
          </p>
          <DocList docs={RESOLUTION_DOCS} />

          <h3 className={h3}>Changing the video model after the storyboard exists</h3>
          <p className={p}>
            Clip prompts are written for a specific model family, at the moment the prompt agents
            run. LTX wants four to eight sentences; MiniMax H3 wants 350 to 500 words, its own
            camera vocabulary, and the soundtrack split into ambience and score. Swap the pinned
            video model afterwards and every existing prompt is still phrased for the old one.
          </p>
          <p className={p}>
            Nothing fails when that happens, which is the problem — the clip renders, it is just
            worse than it should be. So the Storyboard screen watches for it: when the prompts were
            written for a different family than the project now renders on, it says so and offers{" "}
            <strong>Rewrite all scenes&apos; video prompts</strong>. That re-runs the video prompt
            agent against the scene cards you already have, so the story, the shot list, the cards
            and the start and end frame prompts all survive and only the clip wording changes. Clip
            prompt text you typed by hand is replaced.
          </p>
          <p className={p}>
            Only the clip prompt is rewritten because only the clip prompt went stale — a video
            model has nothing to say about how a still frame should be described. That halves the
            model calls: one per scene rather than two. When you do want both — after editing scene
            cards, or changing the image model as well — <strong>Rewrite all prompts</strong> sits
            beside it above the scene list.
          </p>
          <p className={p}>
            <strong>Rewrite all image prompts</strong> is the mirror image, and exists for the
            reverse situation: keyframes that came out wrong while the clips are fine. Wardrobe that
            contradicts itself, a character described where they should have been named, a swap
            preset changed after the fact — all of it lives in the two still prompts and none of it
            in the clip. Rewriting both halves would discard working video prompts to fix something
            they had no part in, so this one leaves them exactly as they are.
          </p>
          <p className={p}>
            A single scene can be done on its own with <strong>Regenerate these prompts</strong> in
            the scene card&apos;s Prompts panel. One thing the rewrite does not touch is clip
            length: if the new model renders shorter clips than the old one, set that on the
            project settings screen, which retimes every scene.
          </p>

          <h3 className={h3}>How MiniMax H3 is given the shot</h3>
          <p className={p}>
            H3 comes in two variants that share a name and almost nothing else, and the project
            settings screen offers them as a choice when both are installed.
          </p>
          <p className={p}>
            <strong>First and last frame</strong> is the default. The two keyframes are pinned to
            the opening and closing moments and the model generates the path between them. It is
            the faster of the two and it can render longer clips. What it cannot do is stop a face
            drifting <em>between</em> those two points: a character can leave the start frame
            correct, deform through the middle of the shot, and arrive correct again at the end.
            Swapping the face on the keyframes does not help, because the keyframes were never the
            problem.
          </p>
          <p className={p}>
            <strong>Reference mode</strong> is the lever against exactly that. It hands the model
            the same two frames as references rather than as anchors, alongside one photograph of
            each character in the shot, and the likeness holds for the whole clip. It costs roughly
            three times as much time — about 20 minutes for one character, and five more for each
            additional one. Fourteen seconds remains the practical default; longer requests use
            Wan2GP sliding windows and cost proportionally more. An anchored clip needs both
            keyframes: with only one, there is nothing holding the composition and the shot is
            refused rather than rendered from the prompt alone. Continue-from-previous-clip mode
            instead takes its opening state from the source video and needs no keyframe anchors.
            Scenes are limited to three referenced characters, and a fourth is reported rather
            than quietly dropped.
          </p>
          <p className={p}>
            Both variants accept LoRAs, including when reference mode&apos;s schema omits the generic
            LoRA fields. Accelerator LoRAs also change the denoising schedule: the 4-step turbo LoRA
            takes a first-and-last-frame clip from about 17 minutes to about 6 with little visible
            loss. One measured reference-mode run finished in four minutes but scattered the
            referenced face onto several people, so check identity carefully when choosing that
            speed and quality tradeoff.
          </p>
          <p className={p}>
            <strong>Character voices.</strong> Reference mode can also hold a character&apos;s{" "}
            <em>voice</em>. Upload a voice sample for the character in the character library, and
            every reference-mode clip in which that character has a line sends the recording to H3
            as a voice reference. The words still come from the storyboard; the recording supplies
            only how they sound, which is what keeps a character from sounding different in every
            clip. It is sent only when the character also has a reference photo in that clip and
            only for scenes where they speak, and at most three voices fit in one scene. H3 keeps
            at most 15 seconds of reference audio per clip, read from the start of each recording
            and split evenly: 15 seconds for one speaker, 7.5 each for two, 5 each for three — so
            put the cleanest speech first. First-and-last-frame mode has no voice input and ignores
            the recording. Lip sync and voice likeness are not guaranteed; listen to the result.
            The voice is tied to the character&apos;s lines from the scene card. A line you have
            reworded in the video prompt still counts as long as most of its words survive, and
            H3 says your version. If a line has been rewritten beyond recognition or left out, or
            the prompt quotes speech that is not on the scene card, the voice is left out of that
            clip and the attempt shows a warning saying so, rather than letting H3 make up speech
            in that voice. Edit the scene&apos;s dialogue or the video prompt so they agree, then
            render the video again.
          </p>
          <p className={p}>
            <strong>Copying dialogue from the video prompt.</strong> The scene card&apos;s dialogue,
            not the video prompt, decides which quoted words are spoken as dialogue, who says each
            line and whose voice sample is used. If you changed what someone says in a video prompt,
            copy it back: open a scene&apos;s <strong>Prompts</strong> and use{" "}
            <strong>Copy dialogue from the video prompt to the scene card</strong>, or do every scene
            at once from the project&apos;s Settings page, in the <strong>Dialogue</strong> card. Both
            show a preview first — the card now, the card afterwards, which lines were reworded,
            which are new and which would be removed — with each speaker editable and every guess
            marked. A scene whose prompt quotes no speech at all is not ticked in the project-wide
            copy, because that usually means the prompt left a line out. Nothing is saved until you
            apply it, and the prompts themselves are never changed.
          </p>
          <p className={p}>
            Every time quoted above was measured on {ESTIMATE_HARDWARE} at 848×480, and yours will
            differ — a faster card moves all of them together. What travels between machines is the
            ratio: reference mode costs roughly three times first-and-last-frame, and each extra
            character adds about a third again.
          </p>

          <h3 className={h3}>Creative mode</h3>
          <p className={p}>
            The format you are making. Its definition below is handed to the Story Architect and
            Storyboard agents as a hard instruction, so it shapes act structure, pacing and shot
            selection — a microdrama gets a cliffhanger per scene where a film short gets a
            three-act shape.
          </p>
          <DocList docs={CREATIVE_MODE_DOCS} />

          <h3 className={h3}>Generation mode</h3>
          <p className={p}>
            How far the pipeline is allowed to run. It is a ceiling, enforced in the services rather
            than only in the buttons: a mode that renders no video never loads the video model.
            Editable at any time from the <strong>Storyboard</strong> screen, so you can plan first
            and decide to render later.
          </p>
          <DocList docs={GENERATION_MODE_DOCS} />

          <h3 className={h3}>Frame visibility and prompt warnings</h3>
          <p className={p}>
            The scene card has separate opening- and closing-frame visibility lists. Include every
            visible person or role, even people outside the character library, using the same names
            as the card. Once either list is edited, an empty list means no people in that frame.
            A scene can hold two people while a closing close-up shows just one. These lists also
            control continuity additions, reference photographs and face swaps; an unrecognized
            identity no longer adds the whole cast. Under continuity that reuses the previous end
            frame, a scene that continues without a cut opens on that frame, so when its prompts are
            written its opening list is set to the previous scene&apos;s closing list. Anyone the card
            had appearing at the opening is moved to the closing list instead — they arrive during
            the scene rather than between scenes.
          </p>
          <p className={p}>
            Current wardrobe and declared changes are authoritative. Prompt generation retries
            contradictions with targeted instructions rather than adding people. The exception is a
            shot size too tight for the people a frame holds: the shot plan often asks for one, and
            the model follows it every time it is asked again, so the frame is widened to the
            smallest size that holds everyone — a medium close-up for two people, a medium shot for
            three, a medium wide shot for four or more — and shown under Prompts as a repaired
            framing. Final prompts are checked after composition and again after model formatting,
            including video actions and dialogue speakers. A speaker may be named with a short
            description first (&quot;Leroy, in black jeans, answers…&quot;). When the model
            introduces one of the card&apos;s lines with &quot;she says&quot; or &quot;he says&quot;, the
            line&apos;s speaker is named in place of the pronoun automatically; a line with no
            speaker the card can settle is still flagged. The video warnings that a person&apos;s
            action may be missing or unrelated compare wording only, so they are shown for review
            but never trigger a rewrite on their own. Findings appear under Prompts and on
            rendered attempts. Generation remains allowed even with unresolved warnings, so review
            them before spending GPU time. These are conservative text checks: they cannot prove
            physical correctness or guarantee what an image or video model draws.
          </p>

          <h3 className={h3}>Qwen Image 2.1 keyframes</h3>
          <p className={p}>
            Standard Qwen Image 2.1 uses <strong>INT8 KV Cache</strong>,{" "}
            <strong>Guidance (CFG) 4</strong>, and <strong>FlowMatch Euler</strong> for keyframes
            and previews, unless you set a CFG value under <strong>Denoising steps</strong>. 4 is
            Wan2GP&apos;s own recipe; it rendered as well as the 5 used before 3.43, and 1 turns
            guidance off, which garbles lettering and drops the negative prompt. StoryForge sends
            these values explicitly: changing them in Wan2GP&apos;s
            UI does not override this preset, and MCP may return shipped defaults rather than the
            values last selected in that UI. FlowMatch Euler is named <code>default</code> in MCP,
            and the cache value is <code>custom_settings.qwen21_kv_cache = INT8</code>.
            Unsupported settings cause an error before submission. RGBA and other custom settings
            are left as returned by MCP. Turbo retains its own guidance and sampler defaults;
            older Qwen models and face swaps do not use this preset. Qwen 2.1 LoRAs are read from
            the <code>qwen21</code> folder under the configured LoRA root.
          </p>

          <h3 className={h3}>Narration, dialogue, music &amp; SFX</h3>
          <DocList docs={AUDIO_TOGGLE_DOCS} />

          <h3 className={h3}>Scene continuity (set on the Storyboard screen)</h3>
          <p className={p}>
            Each scene is rendered as an independent job, so by default nothing ties one clip to the
            next beyond the prompt. This control decides what a scene inherits from the one before
            it, trading render cost against continuity at the seam. It applies to scenes generated
            from that point on — no regeneration needed — and scene 1 always renders its own frames.
            If a scene&apos;s predecessor has not been generated yet, it falls back to a cut.
          </p>
          <OptionList options={SCENE_CONTINUITY_OPTIONS} />
          <p className={p}>
            <strong>This setting also drives the planning.</strong> A segment boundary exists because
            the video model renders only so many seconds at a time — it is a technical join, not a
            creative cut. On the two continuing modes the Cinematographer is told the
            piece is one continuous take: it holds the shot size, lens and camera height across
            boundaries and gets its variety from <em>movement</em> instead — push-in, pull-out,
            orbit, arc, pan, tilt, tracking. A push-in that ends tight is how the piece reaches a
            close-up; cutting to one is not on the table. The Storyboard and Image Prompt agents are
            told the same thing, so each segment&apos;s start frame describes the previous
            segment&apos;s end frame rather than opening a new framing.
          </p>
          <p className={p}>
            <strong>To cut, say so in the concept.</strong> Write it into the project description —
            &ldquo;cut to her friend watching from across the room&rdquo; — and the agents will plan the
            change of framing. Choosing <strong>Cut between scenes</strong> switches the whole piece
            to separate shots, and the Cinematographer is then told to vary shot sizes deliberately,
            because contrast between framings is what signals which moments matter in an edit.
          </p>
          <p className={p}>
            <strong>Rendering respects a planned cut regardless.</strong> If a scene does cut to a
            different shot size, or its <em>transition in</em> names a cut, dissolve, fade or wipe,
            that scene renders its own start frame even on a continuing mode. Without that rule the
            scene&apos;s start-frame prompt was never sent to the image model at all: the clip began
            on the previous framing while its video prompt argued for a different one. When a frame
            <em> is</em> inherited the scene card says so, because the Prompts panel would otherwise
            show a start-frame prompt that had no effect on the image.
          </p>

          <h3 className={h3}>Batch generation (Storyboard screen)</h3>
          <p className={p}>
            <strong>Generate all media</strong> queues every scene that has no media yet;{" "}
            <strong>Regenerate all</strong> re-runs the whole storyboard. Scenes are generated one
            at a time and strictly in order, for two reasons: WanGP runs a single job at a time, and
            the continuity modes above read the previous scene&apos;s finished attempt, so overlapping
            them would quietly degrade them to plain cuts.
          </p>

          <h3 className={h3}>What a keyframe is rendered with (Storyboard screen)</h3>
          <p className={p}>
            While an image renders, a panel above the scene chips shows its image model, size, steps,
            CFG, and the length of its prompt in words and tokens, with the current step and the time
            so far. The scene&apos;s own card shows the same panel, which is where to look after{" "}
            <strong>Generate media</strong> or a one-frame preview. Clicking a chip jumps to that
            scene. Face swaps appear here with their own model and steps; clips do not.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Waiting for the GPU</strong> means another render, or the planning model, still
              has it. <strong>Loading the model</strong> can take longer than the render itself.
            </li>
            <li className={li}>
              <strong>Prompt tokens</strong> are shown against what the model reads, where that is
              known. A <strong>~</strong> marks an estimate from the word count. Counts are exact on
              Krea 2, FLUX.2 Klein and Z-Image when <code>PROMPT_TOKENIZER_PATH</code> is set.
            </li>
            <li className={li}>
              <strong>CFG … (off)</strong> means guidance has no effect at that value on this model,
              which is normal for Turbo and other distilled models.
            </li>
            <li className={li}>
              <strong>More details</strong> says where the steps and CFG came from, and lists the
              seed, LoRAs, reference images, and what happened to the negative prompt.
            </li>
            <li className={li}>
              <strong>Prompt sent to the model</strong> is the exact text. It differs from the scene
              card because reference notes, LoRA trigger words and exclusions are added at render time.
            </li>
          </ul>
          <p className={p}>
            Each finished keyframe keeps these under <strong>Start frame render details</strong> and{" "}
            <strong>End frame render details</strong> on its card. A frame carried over from the
            previous scene, imported, or rendered before version 3.55 has none, and a face-swapped
            frame shows the render underneath the swap. The step is read from WanGP about every 3
            seconds, so a fast render skips some.
          </p>
          <p className={p}>
            Only the pictures in use keep their details, so rendering again replaces them and a scene
            never has more than four: its start and end frames, and a preview of each.{" "}
            <strong>Remove these details</strong>, inside one, deletes it after asking. The picture
            stays.
          </p>

          <h3 className={h3}>Rearranging the running order (Storyboard screen)</h3>
          <p className={p}>
            Each scene card carries <strong>Move up</strong> and <strong>Move down</strong> at the
            top. They change the order of the piece and nothing else: every rendered frame, pinned
            seed, LoRA choice, wardrobe change and audio cue belongs to the scene rather than to the
            position, so it all travels with the scene. <strong>Nothing is ever re-rendered</strong>
            {" "}as a result of a move.
          </p>
          <p className={p}>
            What a move <em>can</em> invalidate is anything that depended on which scene came
            before. Under <em>Continue from previous end frame</em> a scene opens on its
            predecessor&apos;s last frame, so a scene that has been moved — or one whose neighbour
            has — is now opening on a different picture than the one it was rendered against. The
            confirmation lists exactly which scenes that affects, and offers to rewrite their
            opening prompts for you. That offer is off by default, because those prompts may have
            been written by hand; ticking it replaces them. Re-rendering the frames is left to you.
          </p>
          <p className={p}>
            The consequence most people do not expect is <strong>wardrobe</strong>. Costume changes
            are a timeline — a scene wears whatever the most recent change before it established —
            so moving a scene across a change means the characters in it are dressed differently
            from then on. Nothing is lost, but the piece may not look the way it did. The
            confirmation calls this out separately when it applies.
          </p>
          <p className={p}>
            Scenes cannot be rearranged while a batch is running: the queue holds work it has
            already planned against the current order. Wait for it to finish, or cancel it.
          </p>

          <h3 className={h3}>Adding a scene (Storyboard screen)</h3>
          <p className={p}>
            <strong>Insert before</strong> and <strong>Insert after</strong> sit beside the move
            controls. They add one scene anywhere in the running order — before the first, between
            any two, or after the last — without regenerating the storyboard, which is what used to
            be the only way to change the scene count and cost you every rendered frame in the
            project. <em>Insert after scene 3</em> and <em>Insert before scene 4</em> are two names
            for the same gap.
          </p>
          <p className={p}>
            A title, a visual and an action are required; everything else is optional. The piece
            gets <strong>one segment longer</strong> rather than the other scenes getting shorter,
            and if you add to the end, the final trim moves with it instead of cutting your old
            last scene in half.
          </p>
          <p className={p}>
            Prompts are written for the new scene immediately by the deterministic builders, so the
            card is usable straight away at no cost. Tick <strong>Write the prompts with the
            planning model</strong> to spend a model call on better ones instead — and you can
            always regenerate them from the card later. The new scene has no media, so the next{" "}
            <strong>Generate all media</strong> renders it and nothing else.
          </p>
          <p className={p}>
            Under <em>Continue from previous end frame</em>, the scene that now follows the new one
            was written and rendered to open on a different neighbour. The form says so and offers
            to rewrite its opening prompt; its frame is never re-rendered or re-pointed behind your
            back, and the card carries a reminder until you deal with it.
          </p>

          <h3 className={h3}>Removing a scene (Storyboard screen)</h3>
          <p className={p}>
            <strong>Delete</strong> sits at the right-hand end of the same row, apart from the
            others because it is the only one that cannot be undone. The scenes after it move up
            and the piece gets one segment shorter; every other scene keeps everything it has.
          </p>
          <p className={p}>
            The scene&apos;s card, prompts, seed, LoRA choices and any audio cues anchored to it go
            with it. <strong>Its rendered frames and clips are not erased from disk</strong> — they
            stay in the project folder, exactly as deleting a whole project leaves its media, on
            the grounds that renders are expensive to reproduce. What they stop being is reachable
            from the app, so recovering one means going to the folder yourself.
          </p>
          <p className={p}>
            A storyboard cannot be emptied: the last remaining scene has its Delete control
            disabled. If you want to start the scene list again, regenerate the storyboard.
          </p>

          <h3 className={h3}>Regenerating only the clips</h3>
          <p className={p}>
            Changing a video prompt or a motion LoRA does not change the keyframes, but a full
            regeneration re-renders both of them anyway — two image jobs per scene, thrown away, to
            arrive back where you started.
          </p>
          <p className={p}>
            <strong>Regenerate all video</strong> rebuilds every clip from the frames already on the
            record. The collapsed <em>Regenerate video for selected scenes</em> panel underneath does
            the same for a subset. The frames come from each scene&apos;s chosen attempt, so a face
            swap — or a frame you swapped by hand — is what the new clip is built on.
          </p>
          <p className={p}>
            <strong>One exception on continuity.</strong> Cut and{" "}
            <em>continue from previous end frame</em> chain keyframes, which a clip rerun does not
            touch, so your selection is used exactly as given. But{" "}
            <em>continue from previous clip</em> builds each clip from the previous scene&apos;s
            rendered clip — so rebuilding one in the middle is extended forward to every scene after
            it, and the screen tells you it did. Leaving them alone would have left them continuing
            from a clip that no longer exists.
          </p>

          <h3 className={h3}>Regenerating only the keyframes</h3>
          <p className={p}>
            The mirror image. Changing an image prompt, a scene&apos;s seed or an image LoRA moves
            the frames and nothing else — and the clip is the longest job in the scene to spend
            rendering from frames nobody has looked at yet.
          </p>
          <p className={p}>
            <strong>When a new seed is worth taking.</strong> Each scene&apos;s seed is pinned, so a
            preview predicts the keyframe it stands in for. The same seed only reproduces the same
            image when everything else matches too: the image model, the prompt, the step count, the
            resolution and the image LoRAs. Change any of those — switching Krea 2 Raw to Krea 2
            Turbo, say — and the frame changes on its own, with no new seed needed; keeping the seeds
            then makes the old and new renders a like-for-like comparison. Take a new seed when
            nothing else has changed and you want a different attempt at the same shot. The{" "}
            <em>New seeds for selected scenes</em> panel does it for as many scenes as you tick, or
            all of them, and then ticks the same scenes under{" "}
            <em>Regenerate keyframes for selected scenes</em>, because a new seed changes nothing
            until the frames are rendered again.
          </p>
          <p className={p}>
            <strong>Regenerate all keyframes</strong> re-renders every scene&apos;s frames and stops
            there. The collapsed <em>Regenerate keyframes for selected scenes</em> panel underneath
            does the same for a subset, which is the usual case: three shots came back wrong and the
            other seventeen are fine.
          </p>
          <p className={p}>
            The new attempts deliberately carry no clip. Copying the old one forward would claim a
            video built from frames that no longer exist; leaving it empty is what lets{" "}
            <strong>Generate all media</strong> finish those scenes for the price of the clip alone,
            since that is already how it treats a scene with frames banked and no clip. So the
            working order is: fix the frames, look at them, then let <em>Generate all media</em>{" "}
            fill in the clips.
          </p>
          <p className={p}>
            <strong>One note on continuity.</strong> Under{" "}
            <em>continue from previous end frame</em> a scene&apos;s start frame is a copy of the
            one before it&apos;s end frame, taken when it was rendered — so re-rendering scene 3
            leaves scene 4 showing a picture of a frame that exists nowhere, while still looking
            finished. The screen names those scenes rather than adding them to the run: a clip chain
            breaks outright when a link goes missing, but an inherited frame merely goes stale, and
            re-rendering seventeen scenes to fix three is not a trade the app should make for you.
          </p>
          <p className={p}>
            The queue runs on the server, so closing the page does not abandon it. A scene that fails
            is marked and skipped rather than stopping the rest, and{" "}
            <strong>Cancel remaining</strong> abandons everything that has not started (the scene
            already in flight finishes).
          </p>
          <p className={p}>
            Two things protect a long run. Starting a batch <strong>unloads the planning model</strong>{" "}
            first, because a local LLM and the image/video models cannot share one consumer GPU —
            overlapping them makes WanGP thrash while swapping models and scenes die partway with
            CUDA errors. And a scene that fails with a transient GPU fault (a CUDA error, or an
            out-of-memory) is <strong>retried automatically</strong> after a pause; a chip showing
            &quot;try 2&quot; means the first attempt hit one. Errors that a retry cannot fix, such as
            an unsupported reference image, fail immediately instead.
          </p>

          <h3 className={h3}>Planning model (set on the Storyboard screen)</h3>
          <p className={p}>
            When planning runs on a local LLM, that model and the image/video models compete for the
            same GPU. LM Studio keeps its model resident long after planning finishes — its default
            idle timeout is an hour — so on a single-card machine the next render can fail with an
            out-of-memory message from WanGP.
          </p>
          <p className={p}>
            The Storyboard screen therefore shows the planning model&apos;s state with{" "}
            <strong>Load for planning</strong> and <strong>Unload to free GPU</strong> buttons. The
            working order is: load, generate or regenerate the storyboard, unload, then generate
            media. The panel appears only when a local OpenAI-compatible server is configured via{" "}
            <code>OPENAI_BASE_URL</code>, and it drives LM Studio through its <code>lms</code> CLI,
            which the LM Studio installer puts on your PATH.
          </p>

          <h3 className={h3}>WanGP&apos;s engine as the planning model</h3>
          <p className={p}>
            WanGP runs its own language models (the ones behind Deepy and its prompt enhancer) on a
            harness tuned for one consumer GPU, and on a 16 GB card it writes several times faster than
            LM Studio running the same weights. With <code>WANGP_LLM_ENABLED=true</code>,{" "}
            <strong>Settings → AI planning models → Planning engine</strong> can send planning calls
            there instead. StoryForgeAI starts the small server in <code>wangp-llm-server</code> with
            WanGP&apos;s own Python the first time planning needs it (the first load takes about half
            a minute, the first answer a little longer while it warms up), and ends it before every
            render, which is what returns all of its memory. The panel above then reads{" "}
            <strong>Planning model (WanGP engine)</strong> and its buttons start and end that server.
            While it works, a small meter beside <strong>Running…</strong> on the Agentic Canvas and
            beside <strong>Generating…</strong> on the Storyboard shows its live tokens per second —
            the figure LM Studio shows in its own window.
          </p>
          <p className={p}>
            Every stage uses the one model the engine serves, and it reads images too, so it is
            also the vision model while it is selected: it grades keyframes, runs Deep scene checks
            and reads reference images. <strong>Thinking (WanGP engine)</strong>, in the same
            section, lets it reason for up to a set number of tokens before each answer, like LM
            Studio&apos;s Reasoning Budget, and each stage — story and storyboard, creative plans,
            prompt writing — can have its own budget; image questions never think. It cannot hold answers to a
            schema the way LM Studio can, so a call
            that comes back in the wrong shape is repaired where it can be and asked for once more,
            and only then falls back to the built-in builder, which the storyboard names scene by
            scene. The server also switches off WanGP&apos;s repetition penalty for its own requests:
            with it on, the model would eventually drop the quotes JSON needs around every key.
          </p>
        </section>

        {/* 4. Character library */}
        <section className={card}>
          <Anchor id="characters" />
          <h2 className={h2}>4. Character library</h2>
          <p className={p}>
            Each scene is rendered as an independent job, so nothing inherently stops a face from
            changing between clips. The character library is how you stop it: describe a character
            once, then reuse that exact description in every project that features them.
          </p>

          <h3 className={h3}>Where it lives</h3>
          <p className={p}>
            Under <strong>Settings</strong> in the top navigation. It is global, not per-project, and
            available whether or not you have a project open. Descriptions are saved to disk, so they
            survive a restart.
          </p>

          <h3 className={h3}>What a character holds</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Name</strong> — how the character is referred to in scene cards, dialogue
              attribution and continuity notes.
            </li>
            <li className={li}>
              <strong>Physical description</strong> — the text injected into prompts. Write it as
              prompt-ready prose (age, build, hair, face, skin, distinguishing features) rather than a
              biography; it is concatenated verbatim, so backstory only dilutes it.{" "}
              <strong>Keep it short, and keep your characters roughly equal in length.</strong> An
              image model divides its attention by how much is written about each person: a character
              described at four times the length of everyone else gets drawn twice while somebody
              else is left out of the shot entirely. Render prompts trim each description to a share
              of a fixed budget, so a two-hander gets generous descriptions and a crowd gets terse
              ones — but the trim cuts at a sentence boundary, so the first sentence or two is what
              survives. Put the identifying details first.
            </li>
            <li className={li}>
              <strong>Say what is there, never what is absent.</strong> A text encoder has no
              operator for &quot;no&quot;: it embeds the phrase whole, and the noun does the work by
              accident. &quot;No sharp edges&quot; draws sharp edges; a robot described as having no
              mouth renders with one. Write &quot;smooth rounded casing&quot; and &quot;a smooth
              featureless face&quot; instead. Anything phrased as an absence is now also copied into
              the negative prompt, where a sampler can act on it, but the positive text is still
              yours to get right.
            </li>
            <li className={li}>
              <strong>Default wardrobe</strong> — optional, and usually best left blank. Costume
              belongs to the story rather than the person, so it is normally set{" "}
              <em>per project</em> when you pick the cast. Fill this in only for a character whose
              outfit never changes, such as a uniform or a mascot costume.
            </li>
            <li className={li}>
              <strong>Negative prompt terms</strong> — traits to actively suppress for this character,
              appended to the negative prompt of every scene they appear in.{" "}
              <strong>A negative prompt has no addressee.</strong> Writing &quot;dark skin for
              &lt;character name&gt;&quot; does not aim anything at that character; the sampler sees
              &quot;dark skin&quot; and steers the whole frame away from it, including the character
              who is supposed to have it. Terms written that way are dropped from any shot holding
              more than one person, and kept with the name stripped where only one person is in
              frame. State traits plainly, and remember they apply to everybody in the picture.
            </li>
            <li className={li}>
              <strong>Facial description</strong> — optional, and the field to use for eyes, nose,
              jaw, skin and expression. It is <em>withheld from image and video prompts once a
              reference image exists</em>, because a written face and a photograph are competing
              instructions and the text tends to win — which is backwards when you supplied the photo
              precisely to fix the likeness. Removing these sentences measurably improved likeness in
              testing. Planning agents still receive it, since they have no photo to work from.
            </li>
            <li className={li}>
              <strong>Reference images</strong> — up to four pictures, most representative first.
              Keyframes automatically send as many saved photos of the selected character as the
              resolved image model can accept. A carried scene frame counts toward the total:
              it uses the Control Image input when supported, otherwise the first reference slot.
              Character photos use the separate people-reference list in their saved order. Published
              numeric limits take priority. When Wan2GP supplies no numeric maximum, StoryForge uses
              known model limits: Qwen Image 2.1 allows the tested combination of one carried frame
              plus four photos, while Krea 2 allows two total images. Other multiple-reference models
              default to four total; single-reference models get one. Extra photos are identified
              as angles of the same person, not additional people, and named only when the prompt
              uses that character&apos;s name. Reference-to-video settings and
              face-swap photo handling are separate and unchanged. Requires an
              image model that accepts reference images; if the pinned model cannot, StoryForgeAI
              substitutes one that can. The background behind the subject is stripped automatically,
              so the setting in the photo does not become part of the reference.
            </li>
            <li className={li}>
              <strong>Face swap generated frames</strong> — optional. See below.
            </li>
          </ul>

          <h3 className={h3}>Face swap</h3>
          <p className={p}>
            Reference conditioning gets identity close but not exact — the model is still synthesising
            a face rather than transplanting one. Ticking <strong>Face swap generated frames</strong>
            {" "}runs a dedicated pass after each keyframe renders, replacing the head in the generated
            frame with the head from the character&apos;s first reference image.
          </p>
          <p className={p}>
            It runs automatically as part of generation, not as a background task, and that ordering
            is deliberate: the end frame is rendered <em>against</em> the start frame and the clip is
            rendered from both, so a swap arriving afterwards would be overwritten by the very frames
            it was meant to correct. The swap therefore sits between renders — start frame, swap, end
            frame, swap, then the clip. What you see on the storyboard is the swapped frame, because
            it is the frame everything downstream uses.
          </p>
          <p className={p}>
            The pass costs seconds rather than the minutes a keyframe takes. With{" "}
            <em>Continue from previous end frame</em> continuity you pay for roughly one swap per
            scene. If it fails, the original frame is kept and the scene still completes — a lost
            improvement, not a lost render.
          </p>
          <p className={p}>
            <strong>Which engine does it</strong> is a per-character choice, shown once you tick the
            box. <strong>Krea Identity Edit (Turbo)</strong> is a checkpoint built for identity
            transfer, run bare with no LoRAs, and is the default because it tests better on likeness.{" "}
            <strong>Qwen Image Edit + head LoRA</strong> is the original recipe — a head-swap LoRA on
            a four-step Lightning schedule — and is worth trying where Krea drifts on a difficult
            face. They want different wording, so a character stores a prompt for each and the app
            sends whichever matches the selected engine: switching back and forth is a click, and
            neither version is lost.
          </p>
          <p className={p}>
            The character needs a reference image, and WanGP needs the chosen model installed — the
            Qwen method additionally needs its two face-swap LoRAs. If the chosen model is missing the
            swap is skipped rather than run on the other engine, because the two produce visibly
            different faces and quietly substituting one would look like the character changing
            appearance for no reason. Beyond that there is no limit on how many characters can use it.
          </p>
          <p className={p}>
            <strong>More than one character in a frame.</strong> Each opted-in character gets its own
            pass, and the passes chain — the second edits the first one&apos;s output — so both faces
            end up corrected. Two characters therefore cost two passes per keyframe.
          </p>
          <p className={p}>
            Because the passes chain, each one needs to say <em>which</em> person it is replacing.
            The defaults name the character as a woman or a man — set which in the character library
            — but that is not enough when two women share a frame, so a character can edit either{" "}
            <strong>face-swap prompt</strong> freely. Qwen&apos;s reads the rendered frame as{" "}
            <strong>Picture 1</strong> and the reference photo as <strong>Picture 2</strong>;
            Krea&apos;s reads them as <strong>the first image</strong> and{" "}
            <strong>the 2nd reference image</strong>, and wants a much shorter instruction. Clear
            either box to fall back to that engine&apos;s default. Only the wording is yours —
            whatever else the engine needs is a matched recipe and stays as it is.
          </p>
          <p className={p}>
            <strong>Steps.</strong> Each engine also carries its own step count, under its prompt,
            left empty to use that engine&apos;s default. It is the only numeric dial worth turning:
            Krea publishes no guidance, solver, mask or reference-boost control at all, so the prompt
            and the step count are the whole tuning surface. Raising Krea&apos;s from 8 favours
            keeping the original composition. Qwen&apos;s 4 is not a free number — its head LoRA
            expects the accelerator&apos;s four-step schedule — so changing that is an experiment
            rather than a tuning. They are kept apart so a count that suits one engine never follows
            the character onto the other.
          </p>
          <p className={p}>
            <strong>Write that prompt generically, and let the app do the pointing.</strong> It is a
            template for every scene the character ever appears in, so it cannot describe a pose or a
            position. It also should not lean on a trait that another person might share: naming
            &quot;the white woman&quot; looked precise and failed in a shot where the other man wore
            a white polo and faced the camera while she lay in profile — the pass took his head and
            gave him her face. StoryForgeAI now appends a sentence built from the frame itself,
            naming the target by what separates them from the other people actually in it: wardrobe
            first, since that settles nearly every shot, falling through to hair colour where
            wardrobe does not tell two people apart. That sentence also tells the pass to leave everyone else alone,
            which matters because the passes chain and a later one could otherwise undo an earlier
            correction. A shot holding one person gets no such sentence and uses your template
            exactly as written.
          </p>
          <p className={p}>
            Where a frame is shared between two scenes — which is what{" "}
            <em>Reuse previous end frame</em> does — it is swapped only for the characters both
            scenes agree are in shot, and skipped entirely if either scene has{" "}
            <strong>Face in frame</strong> cleared. A missing correction can be fixed from the{" "}
            <em>Swap face</em> button on the card; a face invented in a shot nobody asked for cannot.
          </p>
          <p className={p}>
            The pass is <strong>unconditional once it runs</strong>. Its prompt instructs the model
            to replace &quot;the head of the woman&quot; in the frame, so given a close-up of hands
            or a shot from behind it will graft a head onto the composition rather than decline.
            Every scene therefore carries a <strong>Face in frame</strong> tick box, set by the
            Storyboard Agent from the shot it planned and overridable on the scene card. Clear it
            and that scene&apos;s frames skip the swap and keep their originals.
          </p>
          <p className={p}>
            Under <em>Continue from previous end frame</em> one file is both a scene&apos;s end
            frame and the next scene&apos;s start. Such a frame is swapped if <em>either</em> scene
            shows the face, since the one that does still needs it corrected.
          </p>

          <h3 className={h3}>Swapping a frame by hand</h3>
          <p className={p}>
            The automatic pass is decided <strong>before anything is drawn</strong>, from the shot
            the Storyboard Agent planned — and a render does not always match its prompt. A scene
            written as a close-up of hands can come back framing the face, and then the tick box was
            wrong.
          </p>
          <p className={p}>
            The swap cannot simply be deferred to the end, because each frame feeds the next: the
            end frame is rendered against the start frame, the next scene inherits the end frame
            under <em>reuse end frame</em>, and the clip is built from both. A swap applied
            afterwards would arrive too late for all three.
          </p>
          <p className={p}>
            So the scene card offers <strong>Swap face on: Start frame / End frame</strong> as a
            repair. It edits the stored frame in place and takes seconds.
          </p>
          <p className={p}>
            <strong>When to use it.</strong> A scene marked <em>Face in frame</em> off whose render
            turned out to show the face after all — swap the frame rather than re-running the whole
            scene. Or a swap that failed because the model was not yet installed in WanGP.
          </p>
          <p className={p}>
            <strong>How to use it.</strong> Generate the scene, look at the frames on the card, then
            press the button for the frame that needs it. A <strong>✓</strong> on the button means
            that frame is already swapped, and an <strong>undo</strong> appears next to it — the
            frame as originally rendered is kept, so a swap is always reversible and re-running one
            works from that original rather than stacking a second pass on the first.
          </p>
          <p className={p}>
            The one thing to watch: if the attempt already has a clip, that clip was built from the
            old frames, so regenerate the media to bring the video back in line. The card warns you
            when a clip exists.
          </p>
          <p className={p}>
            To decide before spending a full render, use <strong>Start frame only</strong> under
            <em> Preview one frame</em>: one image, no clip, not part of an attempt. Check the
            framing, set the tick box, then generate properly — or, if the preview is the picture
            you wanted, <strong>Keep start frame</strong> puts it straight onto the attempt.
          </p>

          <h3 className={h3}>Using it in a project</h3>
          <p className={p}>
            On the New Project form, tick <em>Use saved character descriptions</em> and select the
            characters that appear in this story. Leave it off and nothing changes — the agents invent
            their own cast as before.
          </p>
          <p className={p}>
            Each selected character gets a <strong>wardrobe</strong> box for that project. Name
            specific garments, colours and materials: clothing is the detail that drifts hardest,
            because a scene&apos;s start and end frames are separate renders and an unstated outfit
            gets reinvented each time. Vague wording such as &quot;casual attire&quot; is the same as
            saying nothing. The same character can wear something entirely different in your next
            project, and wardrobe stays editable afterwards from the project&apos;s Settings screen.
          </p>
          <p className={p}>
            <strong>Name garments, not gaps.</strong> &quot;Black silk trousers, no shirt&quot; puts
            the word <em>shirt</em> in front of the model and it draws one — a man written that way
            came back in a maroon polo, and because the next frame is rendered against the last, the
            invented shirt then moved onto a different character. Absences are rewritten to the skin
            for you where nothing else covers it (&quot;no shirt&quot; becomes &quot;bare
            chest&quot;, &quot;no other garments&quot; becomes &quot;and nothing else&quot;), and
            dropped where something does — &quot;a bikini, no shirt&quot; keeps the bikini top on
            rather than calling her chest bare. The wardrobe added to a render prompt names
            garments only; hair and skin are left to the character&apos;s description. The shortest
            path to a reliable render is still to write it that way yourself. The one exception is{" "}
            <code>nude</code>, which is recognised as a wardrobe state rather than an outfit.
          </p>
          <p className={p}>
            That wardrobe is a <em>starting</em> outfit, not a fixed one. It is repeated into every
            prompt, so on its own it would make a costume change impossible — the appended text would
            contradict the scene and win. To change clothes, open a scene card on the Storyboard
            screen and use <strong>Wardrobe change</strong>. It applies from that scene onward, so
            you only set it once, and you can choose whether the change is already done when the
            scene opens or happens on screen within it. The Storyboard Artist will also propose one
            when the story clearly calls for it; anything you set by hand takes precedence and a
            regeneration will not overwrite it. A proposal that only restates the outfit already
            worn — the same garments, no colour stated differently, no garment moved or removed — is
            not recorded, so it cannot lift the rule that both frames wear the same clothes. If a card
            says outright that your one library character is wearing nothing, StoryForge records that
            for you. A card that only moves some of their clothing leaves the outfit on.
          </p>
          <p className={p}>
            <strong>Already changed</strong> is the safer setting: both frames show the new outfit
            and nothing has to render a garment mid-transition, which video models handle badly.{" "}
            <strong>Changes on screen</strong> puts the old outfit in the start frame and the new one
            in the end frame so the clip shows it happening — and for that one scene the usual rules
            about identical clothing across both frames are lifted. On a continuous take there is no
            cut to hide an off-screen change in, so you will be warned if you ask for one.
          </p>
          <p className={p}>
            The same panel handles <strong>people who are not in the character library</strong>.
            Describe them the way a prompt should — &quot;the two men&quot;, &quot;the
            bartender&quot; — and give what they are left wearing. This matters in both directions:
            unnamed people had no way to change clothes at all, because a scene&apos;s two frames are
            held to identical wardrobe and only pinned characters could declare an exception; and
            nothing carried their outfit between scenes, so a grey shirt could quietly become a blue
            one. Establishing an outfit here fixes both — it holds until something changes it, and
            a change applies from that scene on rather than being undone by the next render.
          </p>

          <h3 className={h3}>What it actually changes</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              The <strong>Visual Bible</strong> is seeded with your characters, and the library
              description wins if the model tries to paraphrase or rename them.
            </li>
            <li className={li}>
              The <strong>Storyboard Artist</strong> is told the cast is locked, so scene cards refer
              to characters by name and continuity notes point back to the library.
            </li>
            <li className={li}>
              The <strong>Image and Video Prompt agents</strong> append the canonical description to
              the start frame, end frame and motion prompt <em>of the scenes that character is
              in</em>, and merge their negative terms into the negative prompt.
            </li>
            <li className={li}>
              Any <strong>reference images</strong> are sent to the image model when rendering the two
              keyframes of the scenes they appear in. The video clip is generated from those frames,
              so the likeness carries into the motion without a second reference pass.
            </li>
          </ul>

          <h3 className={h3}>Reference photograph, or description and face swap</h3>
          <p className={p}>
            A photograph is the strongest likeness available, but it conditions the{" "}
            <em>whole frame</em> rather than one figure in it. On a shot with several people the
            model can apply that likeness to more than one of them — a woman&apos;s face arriving on
            the men sitting beside her. It also constrains model choice, since only some image models
            accept references at all.
          </p>
          <p className={p}>
            The project&apos;s Settings screen offers the alternative:{" "}
            <strong>description and face swap only</strong>. No photograph is sent, so nothing can
            bleed onto anyone else and any image model can be pinned. The likeness comes from the
            written description and is corrected afterwards by the face swap, so it needs a character
            with face swap enabled to hold up — the swap targets one face in a frame rather than
            conditioning all of it, which is exactly the difference.
          </p>
          <p className={p}>
            Projects created before this setting existed keep sending the photograph, which is what
            they always did.
          </p>
          <p className={p}>
            Descriptions are read at generation time, not at project creation. Editing a character and
            regenerating the storyboard picks up the new wording.
          </p>

          <h3 className={h3}>Mature content</h3>
          <p className={p}>
            When the project&apos;s audience or tone is set for adult viewers, the Image and Video
            Prompt agents are told so directly, using the same wording the settings screen showed
            you. Without it they wrote euphemism, because the only signal was a style label added
            after they had finished writing. An image model has nothing to draw from an
            implication, so the agents are instructed to describe the staging directly: who is
            where, what is in contact and what is visible.
          </p>
          <p className={p}>
            The <strong>Director</strong> and <strong>Storyboard Artist</strong> get the same
            instruction in a form suited to planning: say plainly what happens rather than cutting
            away from it. They write the card the render prompt is built from, so an action
            described obliquely there cannot be recovered later — a prompt agent can only describe
            what the card says happened.
          </p>
          <p className={p}>
            <strong>Being unclothed is a wardrobe state.</strong> Set a wardrobe change to{" "}
            <code>nude</code> (there is a shortcut on the panel) and the prompt states it plainly
            rather than ending with an instruction to keep the clothes on — which is what a stated
            outfit is, and it sits in the last and strongest position in the prompt. Partial states
            still read as outfits: &quot;robe, worn open&quot; works as written.
          </p>
          <p className={p}>
            You should rarely have to set that by hand. The Storyboard Artist is told that a change
            out of clothing is a wardrobe change and records it on the scene where it happens. For
            storyboards written before that, the Storyboard screen reads the scene cards and lists
            any whose action implies a wardrobe change the wardrobe does not yet record,
            with one click to set them. It reports rather than decides — which scenes those are is a
            judgement, and the list shows exactly what will change before you press it.
          </p>
          <p className={p}>
            On a <strong>close-up or tighter</strong>, a head-to-toe character description is mostly
            out of frame, and describing hair, jewellery and nails on a shot that cannot show them
            pushes the model to widen the framing until it can. Where a character has a reference
            photograph, the sheet is cut to their name and wardrobe for those shots and the
            photograph carries the likeness. Where there is no photograph the full description
            stays, because then text is the only thing holding the face together.
          </p>

          <h3 className={h3}>Who counts as being in a scene</h3>
          <p className={p}>
            A description, a reference photograph and a face swap all instruct the image model to put
            that person in the picture, so they are applied only to the scenes the character is
            actually in. The Storyboard Artist records who is visible in each shot; where it has not
            (any storyboard generated before this existed), presence is read from the scene card —
            a character is in the shot if the card names them in its title, objective, beat, visual
            description, action or dialogue. New projects use <strong>Description and face swap
            only</strong> for keyframes. Choose <strong>Reference photograph</strong> in Project
            Settings to send character photos to the image model. This does not change the separate
            character photo settings for reference-mode video.
          </p>
          <p className={p}>
            A scene naming nobody from the cast gets no character description, no reference image and
            no face swap. That is the intended answer for, say, a table of four men in a story whose
            pinned character is elsewhere — previously she was described in full on every one of
            those prompts, with her photograph attached, which is a reliable way to get her into a
            shot she was never written into.
          </p>
          <p className={p}>
            If a scene loses a character it should have, name them in the scene card and regenerate,
            or edit the prompt by hand. The manual <strong>Swap face</strong> button on a rendered
            frame is unaffected and still works anywhere — it is an explicit instruction rather than
            an inference.
          </p>

          <h3 className={h3}>Keeping a scene consistent with itself</h3>
          <p className={p}>
            A scene&apos;s start and end frames are two independent renders, so without help the model
            reinvents anything the prompt does not pin down. With <strong>Show it the carried
            frame</strong> enabled, the end frame can use its start frame as an edit source. This
            carries wardrobe, styling, location and lighting across while the prompt still drives
            the change in framing and action. The <strong>Image Prompt agent</strong> is instructed to
            name specific garments and repeat that wording in both frames rather than writing a vague
            placeholder. And a character&apos;s <strong>wardrobe</strong> field states the outfit
            outright.
          </p>
          <p className={p}>
            When enabled, the reference is usually a frame carried over from the scene before. A
            scene that renders or imports its <em>own</em> start frame — scene 1, or the scene after
            a cut — is shown it only with that scene&apos;s edit prompt and on an image model that
            accepts a source image. Shown its own start under the old &ldquo;match this frame&rdquo;
            instruction, an edit model handed the picture straight back and both keyframes came out
            identical; the edit prompt names what changes instead. If a pair still comes back too
            similar, clear the scene&apos;s end-frame option and the closing frame is drawn from its
            prompt alone.
          </p>
          <p className={p}>
            <strong>The reference outranks the prompt.</strong> It holds props as firmly as it holds
            wardrobe, so a glass that the scene&apos;s own action should set down stays in the
            character&apos;s hand — and it holds the <em>location</em> just as firmly. Asked for a
            medium shot of two characters walking away from a doorway toward the far side of the room, a conditioned end
            frame returned the doorway, unchanged; the same prompt at the same seed with the
            reference withheld obeyed it. So clear <strong>Match the carried-over frame</strong> on
            any scene whose end frame has to show something the reference does not already
            contain — a different part of the set, a person who is not in it, or a prop in a
            different state. Conditioning is safe when the end frame is the same people in the same
            place, framed differently. The instruction sent with the reference now asks for the
            edit rather than only listing what to preserve, and says outright that the location and
            framing come from the scene — the earlier version asked nothing of the composition, so
            the composition was preserved along with everything else. Treat that as an improvement,
            not a guarantee: withholding the frame is still the only reliable lever.
          </p>
          <p className={p}>
            <strong>A carried frame is an edit source, not a character photo.</strong> Qwen and
            other models declaring a Control Image input receive it in <code>image_guide</code>;
            character photos alone go in <code>image_refs</code>. StoryForge selects Control Image,
            Whole Frame, and Reference Images Are People or Objects: <code>image_mode = 1</code>{" "}
            and <code>video_prompt_type = IV</code>, or <code>V</code> with no character photos.
            No mask is sent. Reference-only models such as Krea and Fibo instead keep their
            ordered-reference contract, with the source frame first. The carried-image feature
            still confines the project to
            image models marked <span className="font-semibold">✓ refs</span> — a pin that accepts
            none renders the first scene and is quietly substituted for every scene after it, taking
            its LoRAs with it. Project settings therefore offers the same choice for the whole
            project: <strong>Show it the carried frame</strong>, or{" "}
            <strong>Prompt and face swap only</strong>, the default for new projects, which keeps
            your pinned model and its LoRAs on every scene. The join is unaffected either way —
            a scene&apos;s end frame is still the next scene&apos;s start frame. The trade-off is
            less exact matching of set and wardrobe in exchange for keeping the look of your model.
          </p>
          <p className={p}>
            With <strong>Show it the carried frame</strong>, new or rewritten image prompts include
            a scene-specific edit prompt for every closing frame: what changes from the source image
            and what stays consistent. The source is the carried image, or — for scene 1 and any
            scene after a cut — the scene&apos;s own start frame, so a first frame you supply carries
            its person, wardrobe and set into the rest of the piece. Each inherited opening keeps
            the preceding accepted closing-frame prompt exactly, even if this scene&apos;s card
            describes a different shot. New framing belongs in the closing frame rather than
            resetting the opening. Editing a closing-frame prompt by hand — in the scene&apos;s
            prompt panel, with the prompt tools, or by rewriting just that scene — updates the
            next scene&apos;s opening to match, so there is nothing to copy across; a planned cut
            keeps its own opening. The edit is sent only when its source frame is actually
            supplied; disabling references, the scene&apos;s own opt-out, the no-clip arrival
            safeguard, or a pinned model that accepts no source image uses the stored creation
            prompt instead. Existing storyboards need <strong>Rewrite all image prompts</strong> to
            adopt this.
          </p>
          <p className={p}>
            <strong>Watch for a head cropped out of a carried frame.</strong> That frame is the only
            picture the next scene has of these people, and an edit model carries forward a person it
            can see while quietly deleting one it cannot — a man cut off at the neck was dropped from
            the scene that inherited him, and the outfit his prompt described turned up on somebody
            else. The face swap cannot repair it either, since it can only correct a face that is in
            shot. An end frame the next scene will inherit is therefore asked for a frame wide
            enough to hold everyone, with every head inside it and faces unobstructed, background
            players included. Heads rather than whole bodies, so a close-up is still allowed, and it
            asks for the wider frame rather than only for the heads — a medium shot at eye level
            holding a seated figure in front has nowhere to put a standing one&apos;s head. A scene
            with <strong>Face in frame</strong> cleared is exempt. If a carried frame still comes
            back with someone cropped, widen the shot size in <em>that</em> scene&apos;s end-frame
            prompt before touching the scene after it — a shot size that cannot contain the staging
            is not something wording will talk the model out of.
          </p>
          <p className={p}>
            End-frame conditioning needs an image model that accepts reference images; it is skipped
            automatically when continuity is set to continue from the previous clip, since no frames
            are rendered then. Set <code>END_FRAME_REFERENCES_START_FRAME=false</code> to turn it off
            for every project at once. That is worth considering for a storyboard that reframes in
            every scene: conditioning is built for an end frame that is the same setup a moment
            later, and a project whose every scene pushes, pulls or relocates the camera is asking it
            to do the one thing it cannot.
          </p>
        </section>

        {/* 5. Concept images */}
        <section className={card}>
          <Anchor id="conceptimages" />
          <h2 className={h2}>5. Concept images</h2>
          <p className={p}>
            A project can hold up to six images that describe <em>the piece</em> rather than a
            character in it. They live on <strong>Project → Settings</strong>, and they are
            entirely optional — the concept you typed leads, and a project with no images behaves
            exactly as it always has.
          </p>
          <p className={p}>
            Each image carries the kind it was uploaded as, and the kind decides what it is allowed
            to do. Nothing in the pixels tells the two apart, so you choose at upload and the app
            never guesses.
          </p>

          <h3 className={h3}>Reference images</h3>
          <p className={p}>
            Pictures from <em>outside</em> the project whose look you want — a set, a palette, a
            jacket, a quality of light. The Concept Reader writes one description covering setting,
            lighting, mood, subjects, wardrobe, palette and details, and the planning agents read
            that. The images themselves are never sent to the image generator.
          </p>
          <p className={p}>
            <strong>There is no order to remember.</strong> Generating a storyboard, or running any
            canvas agent, reads your references first if they have not been read yet or the images
            have changed since. You can add them on the New Project form or from settings at any
            point, before or after planning.
          </p>
          <p className={p}>
            Where a reference disagrees with what you typed, <strong>your concept wins</strong> —
            and winning means the contested detail never reaches the agent at all. The whole field
            is withheld and written from your concept alone, rather than handed to the model
            alongside a note asking it to choose. Disagreements are listed here and again on the
            Agentic Canvas, so nothing is withheld silently.
          </p>
          <p className={p}>
            Needs a vision model (<code>OPENAI_VISION_MODEL</code> or Settings → AI planning models). Without it the reader works from your typed
            concept alone and says so in an amber banner, rather than pretending it looked.
          </p>
          <p className={p}>
            Needs a vision model (<code>OPENAI_VISION_MODEL</code> or Settings → AI planning models). Without it the reader works from your typed
            concept alone and says so in an amber banner, rather than pretending it looked.
          </p>

          <h3 className={h3}>Concept fidelity check</h3>
          <p className={p}>
            Frames this project generated, compared against{" "}
            <strong>what you originally typed</strong>. Press <em>Check against concept</em> and you
            get findings only: the image, what the concept asks for, and what the frame actually
            shows.
          </p>
          <p className={p}>
            Nothing written about these frames is ever fed back into the pipeline. A render records
            what the pipeline <em>settled for</em>, not what was asked for — a scene written with a
            strong mature tone and rendered cautiously reads back as milder. Describing one back
            into the Visual Bible would teach the next generation the last one&apos;s compromises,
            with the drift always in the direction of less. The report has no palette, wardrobe,
            mood or lighting field, so there is nothing to leak.
          </p>

          <h3 className={h3}>How this differs from QC</h3>
          <p className={p}>
            Both look at rendered frames with a vision model, so the overlap is real. The difference
            is what the frame is measured against.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-slate-400">
                  <th className="py-1 pr-4 font-medium" />
                  <th className="py-1 pr-4 font-medium">QC agent</th>
                  <th className="py-1 font-medium">Concept fidelity check</th>
                </tr>
              </thead>
              <tbody className="text-slate-300">
                {[
                  ["Measured against", "The scene card", "The typed concept"],
                  ["Scope", "One scene's keyframes", "Any frames, in one call"],
                  ["Catches drift in the card", "No", "Yes"],
                  ["Cross-scene continuity", "No", "Yes"],
                  ["When", "Automatic, during generation", "On demand"],
                  ["Output", "Verdict + regeneration notes", "Findings only"],
                ].map(([label, qc, fidelity]) => (
                  <tr key={label} className="border-t border-white/5">
                    <td className="py-1 pr-4 text-slate-400">{label}</td>
                    <td className="py-1 pr-4">{qc}</td>
                    <td className="py-1">{fidelity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={p}>
            QC grades a render against its scene card. But the scene card is itself written by the
            Storyboard Artist <em>from</em> your concept, and it can lose what you asked for before a
            single pixel exists. A card written without the men in shot, rendered faithfully,{" "}
            <strong>passes QC</strong> — correctly, because the render matches the card. Your
            concept is the only place the original intent survives.
          </p>
          <p className={p}>
            QC also only ever sees one scene, so it cannot notice that scene 1 has three men and
            scene 3 has four — those frames are never in the same call. The fidelity check receives
            them together.
          </p>
          <p className={p}>
            Use QC to catch bad execution. Use the fidelity check to catch a plan that drifted
            before rendering started.
          </p>
        </section>

        {/* 6. Quick start */}
        <section className={card}>
          <Anchor id="quickstart" />
          <h2 className={h2}>6. Quick start</h2>
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            <li className={li}>
              Open <strong>New project</strong> from the header. Enter a concept and a duration, then
              click <em>Create Storyboard</em>.
            </li>
            <li className={li}>
              On the <strong>Storyboard</strong> screen, click <em>Generate storyboard</em> to plan
              your scenes.
            </li>
            <li className={li}>
              For any scene, click <em>Generate media</em>, then <em>Approve attempt</em> once you are
              happy with it.
            </li>
            <li className={li}>
              Open <strong>Assembly</strong>, click <em>Assemble rough cut</em>, and download the
              export package.
            </li>
          </ol>
          <p className={p}>
            That&apos;s the shortest path. The full workflow below adds variant exploration, the
            creative canvas, and an animatic preview.
          </p>
        </section>

        {/* 6. Workflow */}
        <section className={card}>
          <Anchor id="workflow" />
          <h2 className={h2}>7. The end-to-end workflow</h2>
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            <li className={li}><strong>New project</strong> — describe the idea and settings, and optionally attach reference images.</li>
            <li className={li}><strong>Variant Review</strong> (optional) — generate 3 creative directions, each changing a different thing, and select one.</li>
            <li className={li}><strong>Storyboard</strong> — generate the brief, visual bible, and 20s scene cards; edit and approve.</li>
            <li className={li}><strong>Agentic Canvas</strong> — run the World Builder, Director, Cinematographer, Art Director, and Audio Director; review each artifact.</li>
            <li className={li}><strong>Animatic</strong> (optional) — preview pacing and captions before spending time on video.</li>
            <li className={li}><strong>Generation Console</strong> — check the WanGP connection and available models.</li>
            <li className={li}><strong>Per scene</strong> — generate start/end keyframes + the 20s video, run QC, and approve the best attempt.</li>
            <li className={li}><strong>Assembly</strong> — assemble a rough cut and export the package.</li>
          </ol>
          <p className={p}>
            Steps are not strictly linear — you can jump between screens using the buttons in each
            screen&apos;s header. Variants, plans, and the animatic are optional; the minimum path is
            storyboard → media → assemble.
          </p>
        </section>

        {/* 7. Pages */}
        <section className={card}>
          <Anchor id="pages" />
          <h2 className={h2}>8. Every screen explained</h2>

          <h3 className={h3}>Home</h3>
          <p className={p}>
            What StoryForgeAI is, the four stages of the pipeline, and the projects you touched most
            recently. Use <strong>Projects</strong> in the header to see every project; the tab stays
            highlighted while you are inside one, so it is always the way back.
          </p>

          <h3 className={h3}>New project</h3>
          <p className={p}>
            Collects your concept, duration, clip length, aspect ratio, resolution, style, tone,
            audience, creative mode, generation mode, the narration/dialogue/music/SFX toggles, and
            whether to pin characters from the{" "}
            <a href="#characters" className="text-accent underline underline-offset-2">
              character library
            </a>
            . Every option is defined in the{" "}
            <a href="#fields" className="text-accent underline underline-offset-2">
              field reference
            </a>
            . Submitting creates the project and opens its storyboard.
          </p>
          <Screenshot
            src="new-project.png"
            alt="New project: concept, duration, aspect ratio, style, tone, audience and the generation toggles"
          />
          <p className={p}>
            <strong>Deleting a project.</strong> Hover a project on the Projects screen and use the{" "}
            <span aria-hidden>✕</span> to remove it. You are asked to confirm first, and the
            deletion cannot be undone — the storyboard, prompts, attempts and history all go.
            Generated images and video are removed with it by default, since once the project is
            gone that folder is unreachable from the app; tick{" "}
            <em>Keep generated images and video on disk</em> if the clips are worth more than the
            project that produced them. Any queued scenes for that project are cancelled first.
          </p>

          <h3 className={h3}>Settings (global)</h3>
          <p className={p}>
            Reachable from the top navigation at any time, with or without an open project. Holds the
            character library and links through to each project&apos;s model pins.
          </p>

          <h3 className={h3}>Storyboard Review</h3>
          <p className={p}>
            The heart of the app. Shows the project title, logline, synopsis, duration summary, and one
            card per scene. The cards start closed: press a scene&apos;s heading to open or close it, or
            use <strong>Open all</strong> and <strong>Close all</strong>. A link or label that leads to a
            scene opens it for you. Each scene card includes its objective, visual description, camera
            movement, and expandable prompts. From here you can generate/regenerate the storyboard,
            generate media per scene, approve attempts, and export. Header buttons jump to Variant
            Review, Agentic Canvas, and the Generation Console.
          </p>
          <Screenshot
            src="storyboard.png"
            alt="A scene card: the objective and shot description, the collapsible scene card and prompts, the start and end keyframes, the generated clip, the pinned seed and the approve action"
          />
          <p className={p}>
            A <strong>Creative plans</strong> panel sits near the top. It lists the four canvas plans
            that shape rendering and marks each one <em>in this storyboard</em>, <em>not applied
            yet</em>, or <em>not generated</em>. &quot;Not applied yet&quot; means the plan was
            generated <em>after</em> the current storyboard, so none of its direction is reaching
            your images or video until you regenerate — see{" "}
            <a href="#agents" className="text-accent underline underline-offset-2">The creative team</a> for why.
          </p>
          <p className={p}>
            If an amber banner appears saying <strong>this storyboard was not written by the planning
            model</strong>, take it seriously. It means the planning model was unreachable or returned
            something unusable, and the scenes you are looking at were assembled by a built-in
            fallback that splits your concept evenly across the runtime. They are structurally valid
            and will render, but they carry none of the story judgement you asked for — no arc, no
            escalation, generic visual descriptions. Fix the model connection (see{" "}
            <a href="#fields" className="text-accent underline underline-offset-2">Planning model</a>) and click{" "}
            <strong>Regenerate storyboard</strong> in the banner rather than proceeding to media, or
            you will spend GPU hours rendering placeholder writing.
          </p>
          <p className={p}>
            The banner also tells you <strong>how many prompts the model wrote</strong> — because a
            fallback storyboard does not always mean fallback prompts. The scene cards and the prompts
            are written by different agents in separate calls, so a model that was unreachable for
            one may have been fine for the other. Rather than guess, the banner counts what actually
            happened and reports it: all of them, some of them, or none. Where it says the model wrote
            them, the prompts are worth keeping and only the cards beneath them need redoing.
          </p>

          <p className={p}>
            An amber banner about the <strong>story arc</strong> is a deeper version of the same
            problem, and worth understanding because it does not look like a failure. The narrative
            beats are written once, before the scene cards, and every later step builds on them. If
            that step falls back, the Storyboard Artist gets a numbered outline instead of a story —
            and rather than failing it invents an arc as it goes, then runs out of invention and
            starts repeating itself. The tell is several late scenes with near-identical titles while
            the storyboard reports itself as model-written, because it was: it just had nothing to
            work from. Regenerating with a working planning model rewrites the arc first, which is
            why it fixes the cards too.
          </p>

          <h3 className={h3}>Seeing which scenes need you</h3>
          <p className={p}>
            Under its title, open or closed, each scene card has a label for anything worth a look on it. Press one to
            go to the part of the card that deals with it. <strong>Scenes worth a look</strong>, above
            the scenes, lists the same for the whole board.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Written by the built-in builder</strong> — the planning model&apos;s answer could
              not be used, so the card or its prompts are placeholder writing.
            </li>
            <li className={li}>
              <strong>Prompt warnings</strong>, <strong>Physics to settle</strong> and{" "}
              <strong>Keyframe problems</strong> — what the checks found and nobody has dealt with. The
              prompt ones are written out in plain words under <strong>Prompts</strong>, and go when the
              prompt is changed. None of them stops a render.
            </li>
            <li className={li}>
              <strong>Keyframes older than their prompts</strong> — the words have changed since the
              picture was made.
            </li>
          </ul>
          <p className={p}>
            Next to a plan or storyboard, <em>From the model · something to review</em> means the model
            wrote all of it and a check has a note about it, shown underneath. <em>Tidied by
            StoryForge</em> means the wording was put right for you. Only <em>the rest from the
            built-in builder</em> means the model did not write all of it.
          </p>

          <h3 className={h3}>Seeing what StoryForge is doing</h3>
          <p className={p}>
            While a long job runs, a panel at the top of the page names it and shows the step and scene
            it is on, how many are done and about how long is left. It stays in view as you scroll, and
            is there again if you leave the page and come back. <strong>Stop</strong>, where there is
            one, ends the job after its current step and keeps what it has done. Images have their own
            panel, described under{" "}
            <a href="#wangp" className="text-accent underline underline-offset-2">WanGP &amp; generation</a>.
          </p>

          <p className={p}>
            Each scene card also carries two panels of its own. <strong>Prompts</strong> is editable —
            it holds the exact text sent to WanGP, so you can fix a phrase or add a LoRA trigger word
            for one shot without regenerating anything. <strong>LoRAs</strong> lets a scene override
            the storyboard-wide selection. Both are covered in{" "}
            <a href="#wangp" className="text-accent underline underline-offset-2">WanGP &amp; generation</a>.
          </p>

          <h3 className={h3}>Importing a keyframe instead of rendering one</h3>
          <p className={p}>
            Once a scene has an attempt, its card offers <strong>Import an image in place of a
            rendered frame</strong> for the start frame, the end frame, or both. Use it when the
            picture already exists — a photograph, a still from elsewhere, or one of StoryForge&apos;s
            own renders taken into an image editor and fixed by hand. Re-rolling a seed until the
            model reproduces something you already have is not a realistic way to get there.
          </p>
          <p className={p}>
            The image is copied into the project and replaces the frame on the latest attempt, so
            everything that reads a frame reads the new one: the end-frame reference, the clip, and —
            where the project carries end frames forward — the next scene&apos;s start frame, which is
            replaced along with it. The card tells you when that has happened.
          </p>
          <p className={p}>
            Two consequences worth knowing before you use it. The scene&apos;s <strong>pinned seed no
            longer describes that frame</strong>; it describes what a regeneration would render in its
            place. And <strong>Regenerate media re-renders both keyframes</strong>, which throws the
            imported image away — to rebuild the clip and keep the image, use <strong>Regenerate video
            for selected scenes</strong> at the top of the Storyboard screen. Until you do, the clip
            still shows the frame that was replaced.
          </p>

          <h3 className={h3}>Keeping a preview as the frame</h3>
          <p className={p}>
            <em>Preview one frame</em> renders a single still so a prompt, model or LoRA change can
            be judged without paying for a whole scene. When one comes back right,{" "}
            <strong>Keep start frame</strong> or <strong>Keep end frame</strong> puts it onto the
            scene&apos;s latest attempt as the real frame. It is the same result as downloading the
            preview and importing it back, without the round trip.
          </p>
          <p className={p}>
            Everything downstream follows as it does for an import, including carrying a kept end
            frame into the next scene&apos;s start frame and leaving an existing clip out of date.
            The one difference is the seed: a preview was rendered here, from the scene&apos;s pinned
            seed against its current prompt, so the seed still describes it — which an imported
            picture&apos;s never did. Once kept, the image is no longer listed as a preview.
          </p>

          <h3 className={h3}>Variant Review</h3>
          <p className={p}>
            Generates 3 distinct creative directions (hook, story angle, visual style, strengths,
            risks, best-fit platform). Select one to steer the storyboard, or regenerate for new ideas.
          </p>
          <p className={p}>
            Each card carries a small grey label — <em>different premise</em>, <em>different story</em>,
            <em> different look</em>, <em>different opening</em>, <em>different moments</em>,
            <em> different platform</em> — naming what that direction changes relative to the other two.
            Three options are only a real choice if they differ on something, so the agent is required
            to move a different lever in each one. If two labels ever come back the same, or the three
            read as one idea in three moods, regenerate.
          </p>
          <p className={p}>
            <strong>Read the &ldquo;Gives up&rdquo; line.</strong> Every direction sacrifices something,
            and that line is where the agent has to say what. It is usually more useful for choosing
            between three good-sounding options than the strengths are.
          </p>

          <h3 className={h3}>Agentic Canvas</h3>
          <p className={p}>
            A creative-team view. Each agent appears as a card with its role, current status
            (pending/ready), a summary of its latest output, and a Generate/Regenerate action. A
            decision history logs what happened and when. This is where you run the World Builder,
            Director, Cinematographer, Art Director, Audio Director, and Animatic.
          </p>
          <Screenshot
            src="agentic-canvas.png"
            alt="Agentic Canvas: one card per agent with its status, summary and the model that wrote it, above the decision history"
          />
          <p className={p}>
            <strong>Concept requirements.</strong> The panel above the crew lists the facts your film
            must keep, each quoting the words of your concept it rests on — a quotation that is not
            in your concept is discarded before you see it. Edit them, mark each hard or soft, add
            your own, and choose how closely the agents follow them: <em>Strict</em> holds soft
            requirements as firmly as hard ones, <em>Balanced</em> lets a soft one give way where the
            story needs it, and <em>Exploratory</em> treats soft ones as preferences. Nothing applies
            until you press <em>Approve</em>. From then on every planning agent — Story Architect,
            Visual Bible, Storyboard Artist, World Builder, Director, Cinematographer and Art
            Director — is told the requirements outrank every other plan. Approving changed
            requirements marks the arc out of date, and the next storyboard rewrites it unless you
            edited its beats. The image and video prompt writers are given each scene&apos;s own
            requirements too: the facts that hold for the whole film — the place, the car, who sits
            where, what people wear — and whatever that scene shows happening. One request to the
            planning model reads the cards to decide which is which, and is made again only when a
            card or the approved requirements change. Written prompts and rendered frames are not
            yet checked against them.
          </p>
          <p className={p}>
            <strong>Settling what the concept leaves open.</strong> Items under <em>Free to
            decide</em> and <em>Worth settling</em> each have <em>Suggest</em>, which offers two or
            three ready-made requirements with a proposed hard or soft; <em>Suggest for all</em>{" "}
            asks for every item in one request. Press <em>Use</em> on one to add it to{" "}
            <em>Must keep</em>, or <em>Make requirement</em> to write your own answer. An item a
            requirement already settles says which, so it can go. Once approved, the panel closes
            to a one-line summary; click its title to open it again. <em>Your concept as typed</em>{" "}
            shows the words the requirements came from, and the saved concept too when an{" "}
            <em>Expand with AI</em> suggestion changed it.
          </p>
          <p className={p}>
            <strong>View or edit what an agent wrote.</strong> Once an agent has produced something,
            its card grows a <em>View or edit</em> panel holding the full plan — premise, rules,
            per-scene shot plans, the lot. These documents steer every render, so being able to read
            them matters: a wrong premise or an unwanted shot size is otherwise only visible in the
            finished images. Click <strong>Edit</strong> to change any of it by hand.
          </p>
          <p className={p}>
            Lists are edited one item per line, and per-scene entries as{" "}
            <code>1: the text for segment 1</code>, one per line — so there is no JSON to get wrong,
            and the server re-checks the shape before saving either way. Some fields are deliberately
            read-only: generated audio cues carry file paths and approval state, and editing those by
            hand would strand real media on disk.
          </p>
          <p className={p}>
            <strong>An edit only reaches your renders after you regenerate the storyboard.</strong>{" "}
            Plans are folded in when the storyboard runs and never read again, so the Storyboard
            screen will mark an edited plan <em>not applied yet</em> until you do — the same warning
            it gives for a plan you regenerated late.
          </p>
          <p className={p}>
            <strong>The Story Architect&apos;s arc is editable too</strong> — title, logline, the beat
            for every segment, the emotional progression, which segments continue the one before,
            and the climax segment. Beats are the account of <em>what happens</em> in each scene, so
            they are the place to fix a fight finished in one scene or an ending padded with
            aftermath; the Director&apos;s scene intents shape how a beat is directed, not what it is.
            Beats are written <code>1: what happens in segment 1</code>, and the number decides the
            segment, not the line — so the arc must keep one entry for every segment, and a missing
            or empty one is refused by name rather than shifting the rest. Editing the beats marks
            the Director, Cinematographer, Art Director and storyboard as written against an older
            arc, exactly as regenerating it does.
          </p>
          <p className={p}>
            <strong>Rewriting the prompts is not a substitute.</strong> A plan shapes two things:
            the scene cards — the beats, the shot list, the wardrobe — and the prompts written from
            them. <em>Rewrite all prompts</em> re-runs only the second half, so the new direction
            reaches the wording while the shot list it was meant to reshape stays as the old plan
            left it. The two actions read alike, which is why the warning says so; only regenerating
            the storyboard does both, and it rewrites the prompts as part of the job.
          </p>
          <p className={p}>
            <strong>Run core agents</strong> does the whole sequence for you: World Builder →
            Director → Cinematographer → Art Director, one at a time, then the storyboard if you
            leave that option ticked. Order is the point — the storyboard folds in whichever plans
            exist <em>at the moment it runs</em>, so running it last is what makes the plans reach
            your renders. Progress is shown as it goes, and <strong>Stop after this one</strong>
            halts cleanly at the next boundary. If an agent fails the run stops there rather than
            continuing, since a later plan built on a missing earlier one is not what you asked for.
          </p>
          <p className={p}>
            <strong>The run belongs to the server, not to this page.</strong> Once you start it you
            can refresh, navigate away, close the tab or shut the browser entirely — it carries on,
            and reopening the canvas shows you where it got to. That matters because the whole
            sequence is many minutes of work on a local model. (It does not survive restarting
            StoryForgeAI itself, unless durable tasks are enabled.)
          </p>
          <p className={p}>
            Variant Explorer is deliberately not part of that run: choosing a direction is your
            decision, and generating variants nobody selects changes nothing downstream.
          </p>
          <p className={p}>
            <strong>Agent calls are queued.</strong> A local model serves one request at a time, so
            overlapping calls are slower at best and can exhaust VRAM at worst. Every planning call
            is serialised server-side when a local server is configured — including the ones the
            storyboard makes per scene — so nothing collides even if you start something else from
            another tab. Buttons also lock while any agent is running. Hosted APIs are left to run
            in parallel, where there is no such limit.
          </p>

          <h3 className={h3}>Animatic Review</h3>
          <p className={p}>
            Builds an animatic from the storyboard: ordered frames, captions, per-scene timing, and
            transitions. Use it to approve pacing and story flow before spending time on video
            generation. You can export the animatic plan.
          </p>

          <h3 className={h3}>Generation Console</h3>
          <p className={p}>
            Shows the WanGP connection status and mode, the available image and video models, and a
            job queue. You can submit a test job and refresh its status. This is the window into the
            generation backend.
          </p>
          <Screenshot
            src="generation-console.png"
            alt="Generation Console: WanGP connection status, the resolved image and video models, and the job queue"
          />

          <h3 className={h3}>Assembly</h3>
          <p className={p}>
            Combines approved scene clips into a rough cut, trims the held beats at each clip&apos;s
            start and end, shows the final-cut plan (clips, durations, total runtime), offers per-clip
            Deepy inspection, and lists the downloadable export package.
          </p>
          <Screenshot
            src="assembly.png"
            alt="Assembly: approval state, the assembled rough cut, its source clips and the export package"
          />

          <h3 className={h3}>About</h3>
          <p className={p}>
            Shows the WanGP disclosure and the current feature-flag configuration and mode.
          </p>
        </section>

        {/* 8. Agents */}
        <section className={card}>
          <Anchor id="agents" />
          <h2 className={h2}>9. The creative team (agents)</h2>
          <p className={p}>Each agent produces one artifact you can review and regenerate:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>Intake Producer</strong> — turns your idea into a structured creative brief: logline, synopsis, narrative arc, visual style, tone, audience and constraints.</li>
            <li className={li}><strong>Story Architect</strong> — builds the narrative arc: title, logline, emotional progression, and one story beat per segment. Plans around the World Bible&apos;s rules when there is one.</li>
            <li className={li}><strong>Variant Explorer</strong> — proposes three distinct creative directions (hook, story angle, visual style, strengths, risks, best-fit platform) before you commit.</li>
            <li className={li}><strong>World Builder</strong> — a World Bible for continuity across a series: premise, universe and timeline rules, locations, character relationships, recurring motifs, and the contradictions that are forbidden.</li>
            <li className={li}><strong>Director</strong> — the creative thesis, pacing strategy, emotional arc, performance direction and per-scene intent. Answers &quot;what is this scene <em>for</em>&quot;.</li>
            <li className={li}><strong>Cinematographer</strong> — the camera language: lens and framing rules, movement rules, lighting rules, per-scene shot plans and transition grammar.</li>
            <li className={li}><strong>Art Director</strong> — production design, wardrobe, props, set dressing, typography and product-placement rules.</li>
            <li className={li}><strong>Visual Bible</strong> — the continuity guide that binds it together: characters, locations, props, colour palette, lighting, camera style and negative rules. Seeded from the character library when a project pins a cast.</li>
            <li className={li}><strong>Storyboard Artist</strong> — one scene card per segment: objective, story beat, visual description, action, camera movement, transitions and continuity notes.</li>
            <li className={li}><strong>Physics Check</strong> — with <em>Physics checks</em> on, reads the finished cards and then the finished keyframe prompts, each twice, for poses, contacts and holds a body could not manage. It then reads each scene as it plays, card, pictures, edit and clip together, for a step out of order or a touch given to the wrong person. A <strong>Fixer</strong> corrects the ones where only the pose has to change and leaves suggestions for the rest.</li>
            <li className={li}><strong>Scene State Reader</strong> — with <em>Physics checks</em> on, reads the finished scene cards once, six at a time, for where each person and object is when a scene opens and ends. The prompts and the Scene Check use it, and you can correct it on the scene card.</li>
            <li className={li}><strong>Image &amp; Video Prompt Engineers</strong> — turn each scene card into start/end frame prompts and the motion prompt actually sent to the model, plus negative prompts.</li>
            <li className={li}><strong>Audio Director</strong> — the project audio plan: music and SFX beds anchored to a scene with an offset, duration and prompt. Dialogue and narration are performed by the video model from the scene prompt, not synthesised separately.</li>
            <li className={li}><strong>WanGP Producer</strong> — selects models and builds valid generation settings.</li>
            <li className={li}><strong>Creative Critic / QC</strong> — reviews generated media and flags issues with regeneration notes.</li>
            <li className={li}><strong>Scene Check</strong> — on demand only, for the scenes you pick: reviews prompts against the card, the cast and (deep) the story beat, neighbouring scenes and rendered frames, and proposes fixes you approve.</li>
          </ul>
          <p className={p}>
            The World Builder, Director, Cinematographer and Art Director run on demand from the
            Agentic Canvas rather than as part of the storyboard pipeline — run them in any order, or
            not at all. Whichever plans exist when you generate the storyboard are folded into it:
            the plan documents go to the Visual Bible and Storyboard agents in full, while each
            scene&apos;s prompts receive only that scene&apos;s directorial intent and shot plan plus a
            short art-direction summary. Render prompts are kept deliberately tight, because a prompt
            that buries the subject and action behind pages of world-building produces worse video,
            not better.
          </p>
          <p className={p}>
            The World Bible&apos;s rules also go to the Story Architect when it writes an arc, below
            your concept, the brief and any approved concept requirements. An arc written before the
            World Bible does not have them until you regenerate it.
          </p>
          <p className={p}>
            When two sources disagree — say the Art Director specifies one wardrobe and a pinned
            library character specifies another — precedence is fixed:{" "}
            <strong>character library, then Visual Bible, then the canvas plans</strong>. An
            explicitly pinned character is the strongest statement of intent you can make, so it
            wins. Regenerate the storyboard after changing a plan to pick up the new direction.
          </p>

          <h3 className={h3}>How a plan reaches a rendered frame</h3>
          <p className={p}>
            Worth being precise about, because the failure mode is silent. The chain is:
          </p>
          <p className="mt-2 rounded-md border border-white/10 bg-canvas/60 p-3 font-mono text-xs text-slate-400">
            canvas plans → storyboard generation → each scene&apos;s prompts → WanGP
          </p>
          <p className={p}>
            The plans are read <strong>only at the moment the storyboard is generated</strong>. Their
            content is baked into <code>startFramePrompt</code>, <code>endFramePrompt</code>,{" "}
            <code>videoPromptSegment</code> and the negative prompts. Media generation later reads
            nothing but those prompt strings — it never looks at a plan again.
          </p>
          <p className={p}>
            So <strong>order matters more than anything else in this app</strong>. A plan generated
            after the storyboard has no effect whatsoever until you regenerate. The Agentic canvas
            will still show it as &quot;ready&quot;, because it exists — it simply was not in scope
            when the scene prompts were written. The Storyboard screen flags this for you: any plan
            newer than the current storyboard is marked <em>not applied yet</em>.
          </p>

          <h3 className={h3}>Recommended order</h3>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li className={li}><strong>Variant Explorer</strong> — optional; pick a creative direction first, since it steers everything after it.</li>
            <li className={li}><strong>World Builder</strong> — premise, locations, motifs, forbidden contradictions.</li>
            <li className={li}><strong>Director</strong> — per-scene intent.</li>
            <li className={li}><strong>Cinematographer</strong> — per-scene shot plans and camera rules.</li>
            <li className={li}><strong>Art Director</strong> — production design, wardrobe, props, set dressing.</li>
            <li className={li}><strong>Storyboard Artist last</strong> — this is what folds every plan above into the scene prompts.</li>
            <li className={li}><strong>Then generate media.</strong> Audio Director and Animatic can run any time after the storyboard exists.</li>
          </ol>
          <p className={p}>
            Steps 2 to 6 are exactly what <strong>Run core agents</strong> on the Agentic Canvas does
            in one click, in that order.
          </p>
          <p className={p}>
            Regenerating is cheap in the sense that matters: scene ids are deterministic, so an
            existing scene keeps its generated media, attempts and LoRA selections as long as the
            scene count does not change.
          </p>

          <h3 className={h3}>What does <em>not</em> affect image and video</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>Audio Director</strong> — feeds the audio plan, cues and assembly. It never reaches an image or video prompt.</li>
            <li className={li}><strong>Animatic</strong> — a previsualisation assembled from stills you have already generated.</li>
            <li className={li}><strong>Variant Explorer</strong> — influences rendering only indirectly, through the storyboard generated after a variant is selected.</li>
          </ul>
          <p className={p}>
            Two details worth knowing when judging whether a plan &quot;worked&quot;. Only about one
            clause is taken from each rule list — a twenty-line Art Direction plan contributes a
            sentence, deliberately, because rules that bury the subject and action cost adherence
            rather than buying it. And with AI planning enabled the plans are given to the prompt
            agent as context and the model writes the prompt, so adherence depends on the model; with
            AI planning off the plan text is concatenated mechanically and always appears. Either
            way, expanding <strong>Prompts</strong> on a scene card shows the exact text sent to
            WanGP, which is the only reliable way to confirm what landed.
          </p>
        </section>

        {/* 10. Custom system prompts */}
        <section className={card}>
          <Anchor id="systemprompts" />
          <h2 className={h2}>10. Custom system prompts</h2>
          <p className={p}>
            <strong>Settings → LM Studio system prompts</strong> lets you add your own standing
            instructions to every AI planning call, for all projects. It is optional. Left empty,
            StoryForgeAI sends exactly what it always sent.
          </p>

          <h3 className={h3}>A system prompt saved inside LM Studio does not reach these calls</h3>
          <p className={p}>
            LM Studio&apos;s Config Presets apply to its own chat window. StoryForgeAI talks to the
            server over the OpenAI-compatible API and supplies its own conversation, so a system
            prompt you typed into the LM Studio UI is not part of it. This settings page is where
            that instruction now belongs. To see exactly what the model received, run{" "}
            <code>lms log stream</code> in a terminal and trigger one agent.
          </p>

          <h3 className={h3}>Your text is added to StoryForgeAI&apos;s, never instead of it</h3>
          <p className={p}>
            Each call carries one system message, assembled in this order: your custom instructions
            first, then StoryForgeAI&apos;s built-in agent contract, then the JSON schema the answer
            is validated against. That contract is not decoration — it names the required fields,
            the continuity rules and the output shape. So you never need to paste StoryForgeAI&apos;s
            own wording in, and where the two disagree about structure, the built-in contract wins.
          </p>
          <p className={p}>
            Image prompts describe each visible character once, inline with their pose. The
            canonical appearance is appended only as a fallback. The obsolete stock instruction
            saying not to restate a supplied character&apos;s appearance because it is always
            appended is omitted from image requests; your saved custom text is not changed.
            To apply prompt-writing fixes, restart the app and use <strong>Rewrite all image
            prompts</strong>. The existing scene cards and creative plans are reused, so you do
            not need a new Agentic Canvas. Correct any wrong scene card first, rewrite video
            prompts afterward if needed, and re-render existing media to see the result.
          </p>

          <h3 className={h3}>Three scopes, because the workflows want different things</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Agentic Canvas</strong> — Variant Explorer, World Builder, Director,
              Cinematographer, Art Director. Planning only. These agents never write render prompts.
            </li>
            <li className={li}>
              <strong>Storyboard</strong> — Expand with AI on the New Project form, Intake, Story
              Architect, Visual Bible, Storyboard Artist. Writes the expanded concept, the brief,
              the arc, the continuity guide and the scene cards. It is explicitly told <em>not</em>{" "}
              to write image or video prompts yet.
            </li>
            <li className={li}>
              <strong>Render prompts</strong> — Image Prompt and Video Prompt agents. The only scope
              that writes the text actually sent to the image and video models.
            </li>
          </ul>
          <p className={p}>
            All three are required together. That is deliberate: a half-configured policy is the
            state where one workflow behaves differently from the others for no visible reason.
            Clearing all three returns every agent to the built-in prompts.
          </p>

          <h3 className={h3}>Four ways to get this wrong</h3>
          <p className={p}>
            None of these produce an error. They produce worse output, which is harder to notice.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Render rules in a planning scope.</strong> Telling the Storyboard scope to
              &quot;write start and end stills&quot; contradicts the instruction those agents
              already carry, and they start producing prompts instead of the scene card.
            </li>
            <li className={li}>
              <strong>Describing a character&apos;s appearance.</strong> The prompt agents are given
              each character&apos;s library description and write it inline, once, beside the
              words that place that person in the shot; the canonical description is appended only
              when that inline description is missing. Writing appearance into a system prompt
              adds a second description, and a subject described twice renders twice — duplicated
              or deformed people. Physical detail belongs in the character library, not here.
            </li>
            <li className={li}>
              <strong>Redefining a JSON field.</strong> <code>charactersPresent</code> means the
              supplied cast visible in that shot, not everyone in the room;{" "}
              <code>forbiddenContradictions</code> are world and continuity rules, not one
              character&apos;s body negatives. Redefining either leaves two contradictory
              definitions in the same message.
            </li>
            <li className={li}>
              <strong>Writing too much.</strong> A storyboard issues roughly <code>4 + 2N</code>{" "}
              model calls plus retries — about fifty on a 24-scene project — and your text rides on
              every one. It competes with the story, the plans and the cast for the model&apos;s
              context window. Aim for 100 to 150 words per scope.
            </li>
          </ul>

          <h3 className={h3}>What StoryForgeAI already sends, so you need not repeat it</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>&quot;Return only valid JSON&quot;, plus the expected keys.</li>
            <li className={li}>
              On adult-rated projects: that the material should be described directly rather than
              implied, using both everyday and clinical vocabulary, because any given checkpoint
              was trained on one vocabulary or the other.
            </li>
            <li className={li}>
              For keyframes: open with shot size and camera height, state an explicit headcount,
              give each person their own sentence, choose a shot size that can hold everyone, and
              anchor every named body part to the body it belongs to. A mirror reflection is not
              counted; it is described as the same person inside the glass, and a sentence saying
              so follows the headcount.
            </li>
            <li className={li}>
              The project style and tone, appended automatically at render time, and each present
              character&apos;s description and wardrobe, written inline by the prompt agent from
              the character library.
            </li>
          </ul>

          <h3 className={h3}>What a good custom prompt looks like</h3>
          <p className={p}>
            Standing policy that is true of every project: precedence, discipline, house style. Not
            facts about one character, one scene or one shot — those belong on the project, the
            character library and the scene card, where they are already scoped correctly.
          </p>
          <p className={p}>
            After saving, generate one scene and expand <strong>Prompts</strong> on the scene card.
            That is the text that will be sent to WanGP, and it is the only reliable way to confirm
            your instructions helped rather than crowded something out.
          </p>
        </section>

        {/* 9. WanGP */}
        <section className={card}>
          <Anchor id="wangp" />
          <h2 className={h2}>11. WanGP &amp; generation</h2>
          <p className={p}>
            StoryForgeAI generates media through WanGP/Wan2GP. It is <strong>discovery-first</strong>:
            it lists available models, prefers ones that support start frames (for scene continuity),
            fetches each model&apos;s default settings, then changes only validated fields. Video length
            is derived from frame rate (<code>fps × clip length + 1</code> frames, aligned to an
            8-frame boundary).
          </p>
          <p className={p}>
            In demo mode a built-in mock backend returns a catalog of example models and simulates job
            progress, so you can explore the whole flow. To use a real WanGP server, enable it in the
            configuration (see below).
          </p>

          <h3 className={h3}>LoRAs</h3>
          <p className={p}>
            A LoRA is a small add-on trained onto a base model to push it toward a particular look,
            subject or motion. You can select them at two scopes, with a shortcut for repeating a
            scene-level choice:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>Whole storyboard</strong> — in <em>Settings</em> for the project. Applies to every scene.</li>
            <li className={li}><strong>One scene</strong> — the <em>LoRAs</em> panel on any scene card. Choose &quot;Override for this scene&quot; and the scene uses your selection <em>instead of</em> the storyboard-wide one, not in addition to it. The override starts from the storyboard&apos;s LoRAs, so you can add one, swap one out or change a strength and keep the rest. <em>Pull in storyboard LoRAs</em> adds back any storyboard LoRA the scene&apos;s list is missing, without touching the ones it already has.</li>
            <li className={li}><strong>Copied from the scene before it</strong> — when the preceding scene has its own override, a third choice, &quot;Copy previous scene&apos;s LoRAs&quot;, fills this scene&apos;s image and video lists from it. It is a one-time copy you can edit before saving; changing the earlier scene later does not change this one.</li>
          </ul>
          <p className={p}>
            Image and video LoRAs are chosen separately, because a project pins an image model and a
            video model independently and their catalogues have nothing in common — an LTX-2 motion
            LoRA means nothing to Flux. Each list is filtered to the LoRAs actually installed for the
            model you have pinned, so changing a model pin can drop selections that do not exist for
            the new one. Each LoRA has a <strong>strength</strong> (default 1.0); up to eight can be
            stacked, though VRAM and coherence both suffer long before that.
          </p>
          <p className={p}>
            Both the project-level picker and each scene override have their own search box. Search
            matches the readable LoRA label, its on-disk filename and any known trigger word without
            regard to case. It filters only the list waiting to be added: LoRAs already selected stay
            visible with their strength and trigger controls, and clearing the search restores the
            full catalog for that image or video model.
          </p>
          <p className={p}>
            WanGP&apos;s MCP server publishes no LoRA inventory, so the list is read directly from
            your WanGP <code>loras</code> folder. Set <code>WANGP_LORA_ROOT</code> to that folder to
            turn the feature on. If the picker is empty it will tell you why rather than showing a
            blank list.
          </p>

          <h3 className={h3}>Trigger words</h3>
          <p className={p}>
            Many LoRAs do nothing at all unless a specific word appears in the prompt. That makes
            &quot;I selected a LoRA and nothing changed&quot; the most common way to conclude a LoRA
            is broken when it is merely dormant.
          </p>
          <p className={p}>
            Where WanGP&apos;s <code>loras_metadata</code> folder holds a record for a LoRA,
            StoryForgeAI reads its trained words and <strong>appends any that the prompt does not
            already contain</strong>, automatically, at generation time. Only missing words are
            added, so a prompt you wrote yourself that already names the trigger is left alone and
            editing a prompt never produces duplicates. Matching ignores case and respects word
            boundaries, so &quot;concatenate&quot; does not count as containing &quot;cat&quot;.
          </p>
          <p className={p}>
            <strong>Multi-concept LoRAs.</strong> Trigger words are not always additive. One file can
            pack several mutually exclusive behaviours, selected by which word you use — applying
            them all would ask for contradictory output in a single shot. StoryForgeAI cannot tell
            those apart from a style LoRA whose words belong together, so it follows a simple rule:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>One trigger word</strong> — used automatically; there is nothing to decide.</li>
            <li className={li}><strong>Several</strong> — <em>none</em> are used until you pick. The LoRA panel lists them as toggles; click the ones you want. Choosing several deliberately is allowed.</li>
            <li className={li}><strong>Explicitly none</strong> — deselecting everything is remembered as a decision, not treated as &quot;not chosen yet&quot;.</li>
          </ul>
          <p className={p}>
            A LoRA awaiting a choice is flagged in the panel, and a choice that a LoRA no longer
            offers is dropped rather than sent, so replacing a LoRA cannot leave a stale word behind.
          </p>
          <p className={p}>
            Trigger words are shown in the picker before you select a LoRA and beneath it afterwards,
            and each prompt field on a scene card lists the words that will be appended to it. They
            are never added to negative prompts. Set{" "}
            <code>LORA_APPEND_TRIGGER_WORDS=false</code> to manage them by hand instead.
          </p>
          <p className={p}>
            Not every LoRA has a record — sidecars come from the tool you downloaded the LoRA with.
            Where one is missing, the LoRA still works and still appears in the picker; it simply
            shows its filename and contributes no trigger words, so check the LoRA&apos;s own
            documentation and add the word to the prompt yourself.
          </p>

          <h3 className={h3}>Editing the scene card</h3>
          <p className={p}>
            Expand <strong>Scene card</strong> on any scene to correct its objective, story beat,
            visual description, action or camera. This is the text every prompt for that scene is
            written from, so it is where you change <em>what the shot contains</em> — rewriting the
            prompts of a card that describes the wrong thing produces the wrong shot again, however
            many times you ask.
          </p>
          <p className={p}>
            <strong>Save and rewrite prompts</strong> does both in one step, which is usually what you
            want. <strong>Save card only</strong> leaves the existing prompts in place, so they will
            still describe the old shot until rewritten. Either way, regenerating the whole storyboard
            replaces the card.
          </p>
          <p className={p}>
            The card also holds the scene&apos;s <strong>dialogue</strong>, which is the only source
            of speech in a clip — the video model speaks it word for word from the prompt, and
            nothing is synthesised separately. Each scene has a <strong>dialogue mode</strong>:
            <strong> Full</strong> scenes talk through most of the clip, about 34-42 words per 20
            seconds with a 30-word minimum estimate, leaving room for pauses between turns;
            <strong> Brief</strong> scenes have a short line or exchange and are never asked to pad
            it; <strong>Silent</strong> scenes have none. A voice-over takes its share of the clip
            first, and stage directions in brackets do not count as speech. Dialogue should respond
            to the scene&apos;s action and stakes, not simply narrate the picture or pause it for a
            conversation.
          </p>
          <p className={p}>
            The storyboard chooses each scene&apos;s mode and a one-line <strong>dialogue
            intent</strong> from the beat, and drafts the lines. The <strong>Dialogue
            Writer</strong> then develops any speaking scene whose draft is short, overlong or given
            to someone not in the shot — one scene at a time, in order, continuing the previous
            scene&apos;s conversation. If it still misses the target, the closest attempt is kept and
            a warning asks you to review it; generation is not blocked. A project created with
            <strong> Dialogue</strong> unchecked is silent throughout. The editor estimates speech at
            2.5 words per second, shows the share of the clip it fills, and adjusts its targets for
            a trimmed final scene. These are writing estimates, not checks of the finished audio.
          </p>
          <p className={p}>
            With <strong>Dialogue</strong> ticked, the new-project form also asks for a
            <strong> Dialogue depth</strong>. <strong>Auto</strong> lets each scene decide as
            described above. <strong>Full</strong> or <strong>Brief</strong> holds every scene with
            someone on screen to that mode during the build, leaving only scenes with nobody in them
            silent; with Full, every speaking scene is written toward its full length, so no second
            Dialogue Writer pass is needed. Change it later in the project&apos;s Settings — it
            applies the next time the storyboard is generated.
          </p>
          <p className={p}>
            In the scene card, change the <strong>Dialogue mode</strong> or the intent, or press
            <strong> Rewrite dialogue</strong> — with optional guidance such as &ldquo;make it
            tenser&rdquo; — to have the Dialogue Writer write new lines in that mode. Tick
            <strong> Also update the video prompt</strong> to rewrite the clip prompt in the same
            step; keyframes and image prompts are not touched. Choosing Silent clears the lines, and
            <strong> Revert</strong> brings them back. On the storyboard, <strong>Rewrite dialogue for
            selected scenes</strong> does several scenes at once, and <strong>Fill short speaking
            scenes</strong> picks out every scene whose dialogue is short for its mode. Existing saved
            scripts are not rewritten automatically. Rewriting video prompts alone keeps the existing
            words.
          </p>

          <h3 className={h3}>Editing prompts by hand</h3>
          <p className={p}>
            The prompts on a scene card are editable. Expand <strong>Prompts</strong> on any scene to
            change the start-frame, end-frame or motion prompt, or either negative prompt, then save.
            The change affects that scene only and takes effect on its next generation — useful for
            adding a trigger word yourself, fixing a clumsy phrase, or steering one shot without
            touching the other twenty.
          </p>
          <p className={p}>
            Edits live in the storyboard, which keeps a useful guarantee: what the Prompts panel shows
            is what gets sent. The trade-off is that <strong>regenerating the storyboard rewrites
            them</strong>, so make hand edits after you are happy with the plans rather than before.
            You will be told how many scenes are affected before a regeneration runs, and can back
            out or export first — but if you go ahead, the wording is gone.
          </p>
          <p className={p}>
            To fix one clumsy shot without that cost, use{" "}
            <strong>Regenerate these prompts</strong> in the same panel. It asks the prompt agents to
            write that scene&apos;s start frame, end frame and motion prompt again from its existing
            card — two model calls rather than the whole storyboard. The card itself is untouched, as
            are every other scene and any hand edits you have made to them.
          </p>
          <p className={p}>
            It still reads the scenes before it, because wardrobe carries forward and a seam is
            matched against the prompt that precedes it. What it does not do is rewrite them.
          </p>
          <p className={p}>
            For several scenes at once without doing all of them, open{" "}
            <strong>Rewrite prompts for selected scenes</strong> above the scene list. It takes a
            tick-box selection with <strong>Select all</strong> and <strong>Clear all</strong>, the
            same shape as <em>Regenerate video for selected scenes</em> beside it, and rewrites only
            what you pick. Reaching for the all-scenes button to fix five scenes is how the hand
            edits on the other thirteen get thrown away. Tick <strong>Start frame</strong>,{" "}
            <strong>End frame</strong> and/or <strong>Video</strong> to choose which prompts are
            rewritten; an unticked frame keeps its wording.
          </p>
          <p className={p}>
            The same panel has an optional <strong>Refine with feedback</strong> box for a mistake
            the storyboard artist made in several scenes. Describe the correction once and the
            planning model edits each picked scene&apos;s ticked prompts to follow it, saving
            straight away with no preview. Only the ticked prompts change — a keyframe fix leaves
            the video prompt alone unless <strong>Video</strong> is ticked — and a scene it cannot
            refine is listed as unchanged while the rest still save. Leave the box empty to rewrite
            from the cards instead.
          </p>
          <p className={p}>
            When the mistake is in the cards themselves (the action, who is in the shot, a line of
            dialogue or the clothes), tick <strong>Also correct the scene cards</strong>. The
            planning model corrects each picked scene&apos;s card and the wardrobe changes set at
            it, and you review those card changes before anything is saved.{" "}
            <strong>Accept and rewrite prompts</strong> saves them, then rewrites the ticked
            prompts from the corrected cards, so the next rewrite cannot bring the mistake back.
            Wardrobe changes carry forward to later scenes as they do when set by hand; the preview
            names those scenes, and <strong>Repair prompts</strong> updates their wardrobe.
          </p>
          <p className={p}>
            A scene card the built-in builder wrote — because the planning model&apos;s reply for
            its batch could not be used — is labelled on the card and named in the storyboard&apos;s
            banner. <strong>Pick the builder&apos;s scenes</strong> selects them all, and{" "}
            <strong>Rewrite cards</strong> has the Storyboard Agent write the picked cards again
            from their story beats, each handed the card before it, as a storyboard run would. You
            review the new cards the same way; accepting saves them, clears the label and rewrites
            the ticked prompts from them.
          </p>
          <p className={p}>
            The panel lints what you type and shows warnings under the field — a repeated sentence,
            a prompt that does not open with shot size and camera height, dialogue missing from a
            motion prompt. One is worth knowing about in advance:{" "}
            <strong>don&apos;t stand one person up while the others are sitting down.</strong> At
            16:9 a standing figure and seated figures cannot share a keyframe with every head in
            view; the model anchors the framing on whoever dominates and crops the odd one out at
            the neck. That is not cosmetic, because the next scene inherits the frame and a person
            it cannot see there gets deleted from the shot, wardrobe and all. Under test neither a
            lower camera nor a wider shot size fixed it — seating everyone did, first attempt. So
            sit the odd one down, or pick a wide or full shot that can hold them head to foot. A
            shot already framed wide is not flagged.
          </p>

          <h3 className={h3}>How prompts are written for each model</h3>
          <p className={p}>
            The image and video models do not want the same kind of prompt, so the prompt agents are
            told which family they are writing for. For keyframes that is the model the frames will
            actually render on — the project&apos;s pin, or the model used instead when the pin
            cannot take the reference photos the project sends — asked of WanGP when the prompts are
            written, and read from the pin&apos;s name when WanGP is not running. With no pin, no
            family guidance is given, because a prompt written for one model and rendered by another
            is worse than a neutral one; the prompt is still kept within what the chosen model reads.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>FLUX</strong> (FLUX.1 and FLUX.2) prompts write exclusions as the thing to
              render instead, since the model may not receive a negative prompt, and lighting is
              stated in full because it moves the render further than anything else. At render, the
              distilled FLUX checkpoints (FLUX.2 Klein, FLUX 3 Klein) still take exclusions that way,
              while the Base checkpoints sample with guidance and also receive them as a real
              negative prompt, which they act on strongly.
            </li>
            <li className={li}>
              <strong>FLUX 3</strong> is written as one complete scene caption that names the kind of
              picture first — &ldquo;A horizontal cinematic photograph, medium shot at eye level, of
              …&rdquo; — then the subject, background, and light by its source and effect. With several
              people, it says where each one is. Its text encoder skips any line that
              starts with <code>#</code>, so the agent is told never to write one, and a stray
              heading marker is removed at render so the words still arrive.
            </li>
            <li className={li}>
              <strong>Qwen</strong> is literal about structure. Any lettering that must appear is
              quoted exactly, with its position and size, and materials are described at two scales.{" "}
              <strong>Qwen Image 2.1</strong> follows its makers&apos; own order: the kind of picture
              and its framing, the background, the frame from left to right, the lighting, then one
              sentence on the composition. Quoted text is kept short, because longer lettering renders
              unreliably, and a scene with no lettering does not mention it.
            </li>
            <li className={li}>
              <strong>Krea 2</strong> is one natural-language description of the visible result:
              each person&apos;s action before their appearance, light by source and direction,
              quoted lettering, and no quality tags or weighting syntax.
            </li>
            <li className={li}>
              <strong>MiniMax H3 Image</strong> reads a long prompt to its end, so it gets one
              complete paragraph that opens with what the image is — &ldquo;The image is a horizontal
              cinematic photograph, a medium shot at eye level, of …&rdquo; — and places every subject
              in the frame. When nothing in the scene could carry lettering, the job ends by saying
              the image contains no text, as MiniMax advises.
            </li>
            <li className={li}>
              On FLUX 3, Qwen Image 2.1 and H3 Image, the kind of picture comes from the
              project&apos;s style and shape. If a prompt does not open with it — one you typed, or one
              written for another model — StoryForge adds it as the keyframe is rendered. The saved
              prompt is not changed; the render details show what was sent.
            </li>
            <li className={li}>
              <strong>Z-Image</strong>, <strong>Ideogram</strong> and <strong>HiDream</strong> each
              follow the prompt guidance WanGP ships with them: Z-Image puts the essentials first
              because it reads only 512 tokens, Ideogram follows its trained caption order (the whole
              image, its style, the background, then each element) in plain prose, and HiDream names
              the most important requirements first.
            </li>
            <li className={li}>
              <strong>Wan</strong> asks for motion and camera and little else, so its clip prompts are
              short: one dominant action with a stated pace, one camera move, nothing decorative.
            </li>
            <li className={li}>
              <strong>LTX</strong> wants one flowing present-tense paragraph, feeling conveyed through
              what the body does rather than named, and the camera&apos;s final framing stated. LTX
              also writes its own soundtrack from that prompt, so ambience and any spoken line are
              described there. Your audio cues still mix over the top.
            </li>
            <li className={li}>
              <strong>MiniMax H3</strong> generates the motion between a first and a last frame, so
              its prompts describe the journey rather than the endpoints — the two keyframes already
              fix how the shot starts and finishes. It writes its own soundtrack too, so ambience,
              Foley and quoted dialogue are described in the same prompt.
            </li>
          </ul>
          <p className={p}>
            Because the model is only known for certain at render time, the exclusion is routed again
            on the way out: if the resolved model cannot use a negative prompt, its terms are folded
            into the positive prompt rather than dropped. On a current WanGP that is decided from the
            model&apos;s own settings and the Guidance (CFG) the keyframe runs at: a negative prompt
            only does anything with guidance on (CFG above 1, or above 0 on Krea 2) or with NAG
            active, so Qwen Image 2.1 Turbo and Z-Image Turbo, which run with guidance off, have
            their exclusions folded in, and FLUX.2 Klein Base and FLUX 3 Klein Base, which run with
            it on, receive a real negative prompt. An image speed-up profile&apos;s CFG counts the same
            way, so at its CFG 1 the exclusions are folded in. Setting a model&apos;s CFG under{" "}
            <strong>Denoising steps</strong> moves it between the two. Clips, and keyframes on MCP
            v1, are routed by model family as before.
          </p>
          <p className={p}>
            Keyframe prompts are also kept within what the rendering model reads. Krea 2, FLUX.2,
            FLUX.1, Z-Image and Ming read about the first 507 tokens (roughly 370 words) and silently
            drop the rest — which is where the headcount and the appended cast and wardrobe lines
            sit — so their prompts are written to 350 words unless you raise{" "}
            <strong>Short-context image models</strong> under Settings → Prompt length limits.
            Qwen-Image 20B stops at about 740 words; FLUX 3, Qwen Image 2.1, Fibo, Ideogram and H3
            Image read long prompts. At render the prompt is checked against the model that actually
            runs, and one too long is flagged <strong>prompt_too_long</strong> on its scene; with
            reference photos Krea 2 reads past its window but follows the rest weakly, so there it is
            the advisory <strong>prompt_long_with_references</strong>. With{" "}
            <code>PROMPT_TOKENIZER_PATH</code> set to the tokenizer Krea 2, FLUX.2 Klein and Z-Image
            share, that check counts the prompt&apos;s tokens exactly on those three models instead of
            estimating from words; budgets and Prompt length limits stay in words. Each scene records what its
            keyframe prompts were written for, and when the project now renders on a model that reads
            less than some of them hold, the Storyboard names how many with a{" "}
            <strong>Rewrite keyframe prompts</strong> button that rewrites only those scenes&apos;
            image prompts.
          </p>

          <h3 className={h3}>Why negative prompts have no &ldquo;no&rdquo;</h3>
          <p className={p}>
            A negative prompt is a weighted list of things to steer away from, not a sentence. The
            text encoder has no operator for &ldquo;no&rdquo;, so writing{" "}
            <code>no watermarks</code> embeds the whole phrase and the negation does nothing while the
            noun does the work by accident. Prompts are stored as plain term lists —{" "}
            <code>watermark, distorted anatomy, low quality</code> — and character negative terms are
            stripped the same way, so <code>no glasses</code> becomes <code>glasses</code>.
          </p>
          <p className={p}>
            Projects created before this carry the older phrasing. The Storyboard screen offers to
            rewrite them, and the offer disappears once there is nothing left to fix. Rendering
            normalises them either way, so the repair changes what you see rather than what you get.
          </p>

          <h3 className={h3}>Why the cast is described in stills but named in clips</h3>
          <p className={p}>
            A start frame has nothing but its prompt to establish a face, so the full character
            description is appended to every image prompt. A clip is rendered <em>from</em> that
            frame, which already fixes the face, wardrobe and lighting — so the clip prompt gets the
            character&apos;s name and one instruction to hold them steady. Repeating the description
            there would spend the prompt on appearance the model can already see, at the cost of the
            motion it cannot, and a second written description of a subject already in the image is
            one way a clip ends up rendering that subject twice.
          </p>

          <h3 className={h3}>People the story introduces</h3>
          <p className={p}>
            The planning agents often add people who are not in your character library — a friend,
            a stranger, a waiter. The Visual Bible records what they look like, and the prompt
            agents are told to describe them in every frame. When a frame names one of them without
            describing them, their Visual Bible appearance is appended the same way a library
            character&apos;s is — the traits that do not change, never their clothing or anything
            the story does to them later.
          </p>
          <p className={p}>
            A stated skin tone or ethnicity is treated as required, for library and story
            characters alike. A prompt that describes someone by build and age but leaves it out
            has it placed beside the person&apos;s name — &ldquo;Leroy (a Black man with dark
            espresso-brown skin)&rdquo; — because an image model fills an unstated skin tone with
            its own default. A frame that still lacks it, after a hand edit say, is flagged{" "}
            <code>identity_missing</code>, and the <em>Repair prompts</em> offer on the Storyboard
            screen adds it to older projects without a model call.
          </p>
          <p className={p}>
            Those traits usually start in the concept. Where it gives people outside the cast a
            skin tone or ethnicity — &ldquo;two Black robbers&rdquo; — the phrase is quoted to the
            World Builder and Visual Bible, which must keep it in each of those people&apos;s
            descriptions. If the Visual Bible drops it, it is asked once more. A character named or
            described with the concept&apos;s own word for them (&ldquo;Robber 1&rdquo;) gets it
            added if the second answer still leaves it out.
          </p>
        </section>

        {/* 8. QC */}
        <section className={card}>
          <Anchor id="qc" />
          <h2 className={h2}>12. QC, scene check, attempts &amp; approval</h2>
          <p className={p}>
            Generating media for a scene creates an <strong>attempt</strong> — a start frame, an end
            frame, and a video clip.
          </p>
          <p className={p}>
            Three checks can run by themselves. Each is switched on or off under{" "}
            <strong>Scene check</strong> in the project&apos;s settings.
          </p>
          <div className="mt-3">
            <ChecksTable />
          </div>
          <p className={p}>
            <strong>QC is off by default</strong>, per project, on the settings screen. It is a full
            LLM round-trip per scene after rendering finishes, on the same GPU that just did the
            work, so on a local model it adds minutes to a batch. Turn it on when you want the
            second opinion; leave it off when you are reviewing the frames yourself.
          </p>
          <p className={p}>
            What it can tell you depends on the vision model (<code>OPENAI_VISION_MODEL</code> or Settings → AI planning models). With one set, the
            rendered keyframes are attached to the request and QC grades what it can actually see —
            continuity breaks, subject drift, anatomy, artifacts, framing. Without one it says so
            and reviews the prompt text alone, checking the start-frame, end-frame and video prompts
            against each other and the scene card. It will not guess at how a render looks.
          </p>
          <p className={p}>
            Either way the verdict is pass/fail with a severity, and any issues appear on the scene
            card with regeneration notes. A flagged scene is marked <em>needs review</em>; it is
            never regenerated automatically. QC is given the appearance of everyone in the scene and
            the scene before it, so it can tell a man rendered with the wrong skin tone from one who
            merely looks different from the card&apos;s wording.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>Regenerate</strong> to create a new attempt (attempt numbers increment; history is kept).</li>
            <li className={li}><strong>Approve</strong> the attempt you want to use — this marks the scene approved and selects that clip for assembly.</li>
          </ul>

          <h3 className={h3} id="scene-check">Scene check</h3>
          <p className={p}>
            QC grades what was rendered. <strong>Scene check</strong> reviews a scene whenever you
            ask — before rendering, after, or after an edit — and only the scenes you choose. It is
            never run across the storyboard by storyboard generation, the agentic canvas or a
            render batch. Use the <strong>Scene check</strong> panel on a scene card, or{" "}
            <strong>Check selected scenes</strong> above the scene list to pick several.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Quick</strong> — one model call. Reads the start, end, edit and clip prompts
              against the scene card, the appearance of each person in the scene and their wardrobe:
              a skin tone or age left out, an action dropped or given to the wrong person, someone
              who appears with no entrance, a hand doing two things in one still frame.
            </li>
            <li className={li}>
              <strong>Deep</strong> — adds the scene&apos;s story beat, the director&apos;s intent
              and the shot plan, the closing frame of the scene before and the opening of the one
              after, a closer look at staging (what each hand holds, what carries each person&apos;s
              weight), and — with <code>OPENAI_VISION_MODEL</code> set — the rendered keyframes, or
              a keyframe preview if one is waiting to be kept.
            </li>
          </ul>
          <p className={p}>
            Every finding quotes the text it rests on; one whose quotation is not in the scene is
            discarded before you see it. Each can be <strong>accepted as intentional</strong>, or
            fixed with <strong>Preview fix</strong>, which proposes the smallest change to the one
            field involved and shows it as a before-and-after. Nothing is written until you apply
            it, and it is applied like a hand edit — the next scene&apos;s carried opening follows.
            A missing skin tone is fixed mechanically, with no model call. A fix that would raise a
            new warning is not offered.
          </p>
          <p className={p}>
            <strong>person_undescribed</strong> is an error: the frame shows someone its prompt only
            names, counts or uses to place the camera, so the image model invents what they look like
            and what they are doing. Add a sentence saying who they are, where they stand and what
            holds or touches them. A long prompt is shortened without losing that sentence: clothing
            it already states goes first, then lighting.
          </p>
          <p className={p}>
            <strong>Physics checks</strong> (project settings, under Scene check) looks for things a
            body could not do: a kiss between someone seated and someone standing straight, a hand in
            two places, a person in the air with nothing holding them, a hand reaching through
            something shut, or a detail the camera could not see. An image model never refuses these.
            It draws a gap, an object floating in the air or an extra arm. It is on for new projects
            and off for existing ones.
          </p>
          <p className={p}>
            Cards are checked before any prompt is written from them, and the keyframe prompts once
            they are written. Where only a pose has to change — someone kneels, turns or steps closer,
            or a hand holds them up — StoryForge corrects the text, checks it again and carries on.
            Moving or untying someone, opening clothing, someone else doing it or a different outcome
            is your decision: it waits under <strong>Physics</strong> on the scene, with a fix ready to
            use, and never stops a run. One its readings disagreed on is only a note there, and may not
            be a problem at all. Clothing that is described two ways and a wrong number of people are
            left to the checks that already look for them.
          </p>
          <p className={p}>
            Each scene is then read as it plays: its card beside both keyframe prompts, the end-frame
            edit and the clip prompt. That finds what no single prompt shows — a touch given to the
            wrong person, a tied hand used before it is untied, someone speaking with their lips on a
            glass, or an edit that leaves one person in two places. These are never changed for you;
            each waits with a fix ready to use where one was found.
          </p>
          <p className={p}>
            The setting decides how much is done without asking. <em>Fix poses, ask me about the
            rest</em> is the usual choice. <em>Fix everything it can</em> also moves, unties or
            uncovers someone, as long as the same people still do the same thing. <em>Only tell
            me</em> changes nothing.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Physics check</strong> on the storyboard page checks the whole board, the rest of
              it, or the scenes you choose, at any time. <strong>Check this scene</strong> does one.
              A scene with something unread has just that read; one that is up to date is read again in
              full. Checking changes nothing.
            </li>
            <li className={li}>
              <strong>Fix … for me</strong> looks for a fix to each problem, about two minutes each. It makes the ones the setting allows, in the card and its prompts together, and
              keeps the others as suggestions. Each is saved as it is made, so you can stop at any
              point.
            </li>
            <li className={li}>
              <strong>Use all suggested fixes</strong> makes the rest in one go. Each one says what it
              changes. Untick a scene to leave it out.
            </li>
            <li className={li}>
              Neither touches a keyframe. <strong>Re-render keyframes</strong> redraws the scenes whose
              prompts have changed since their pictures were made.
            </li>
            <li className={li}>
              On a scene, <strong>Suggest ways to fix it</strong> offers up to three, each already
              checked. <strong>Use this</strong> changes the card or prompt and brings the scene&apos;s
              other prompts with it. <strong>Leave it as it is</strong> stops it being raised until the
              text changes.
            </li>
            <li className={li}>
              Or say what you want in your own words, such as <em>have him kneel instead</em>, for the
              card, either frame, the end-frame edit or the clip. It works with nothing wrong as well.
            </li>
            <li className={li}>
              Every correction is listed on its scene with what it replaced, and <strong>Undo</strong>{" "}
              puts it back. Text you edit yourself is checked but never changed for you.
            </li>
          </ul>
          <p className={p}>
            It reads carefully but is not always right, most often in a long prompt with several people
            touching. A corrected prompt can still be drawn wrongly, so look at the frame too.
          </p>
          <p className={p}>
            The same setting keeps track of who is held and by what, who has each object and where the
            hands are. Each card is read once, and again only if it changes. A scene that carries on
            from the last one opens where that one ended; a real cut starts bodies afresh and keeps who
            has what. Every scene check says whether the physical checks were included, and their
            findings are marked <em>physical</em>.
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              A keyframe prompt that leaves out what holds someone, or who has an object they carry,
              has it added as a short sentence. A close-up is left alone, because it cannot show it.
            </li>
            <li className={li}>
              Scene check then warns about <strong>restraint_lost</strong> and{" "}
              <strong>object_moved</strong> (something changes and the card gives no reason),{" "}
              <strong>hand_conflict</strong> (a tied hand holds something, or one hand holds two
              things), <strong>reach_mismatch</strong> (raised hands reach something at chest height
              or below), <strong>state_seam_conflict</strong> (a continuing scene opens differently
              from how the last one ended) and <strong>state_missing_in_prompt</strong>. They are
              advice: none is an error, so none holds a render.
            </li>
            <li className={li}>
              <strong>Check keyframes</strong> looks at the rendered frame for the same facts:{" "}
              <strong>restraint_broken</strong> (someone who should be held is visibly free) and{" "}
              <strong>object_misplaced</strong> (an object is visibly with somebody else, or with
              nobody). What the picture does not show is never reported. Physics checks do not make
              it run by itself: press it on a scene, or set{" "}
              <em>Check keyframes after they render</em> in the project settings.
            </li>
            <li className={li}>
              Open <strong>Physical state</strong> on a scene card to see and correct what was read.
              Leave anything the card does not say as <em>unstated</em>; it is never checked. Your
              correction is never read over. If the card changes it is marked and no longer used
              until you save it again or press <strong>Read the card again</strong>.
            </li>
          </ul>
          <p className={p}>
            Animated, illustrated, fantasy and surreal styles are not tracked, because their bodies
            and objects need not follow everyday physics.
          </p>
          <p className={p}>
            To fix several findings, tick them and press <strong>Fix selected</strong>. Each is
            previewed in turn, against the text the fix before it left, and you{" "}
            <strong>Apply</strong>, <strong>Skip</strong> or <strong>Stop</strong> as you go. Applying
            a fix puts the check out of date — it has not read the new text — but while the only
            changes are fixes applied from its own findings, the others stay fixable and the fixed
            ones are marked <em>fix applied · re-check to confirm</em>. Run the check again once you
            are done. Any other edit to the scene ends this, since the old findings no longer
            describe it.
          </p>
          <p className={p}>
            <strong>Fix issues across scenes</strong>, under <em>Check selected scenes</em>, does
            the same for every scene at once and without stopping: tick the findings (or{" "}
            <strong>Select all</strong>, <strong>Errors only</strong>) and press{" "}
            <strong>Fix N issues and re-render</strong>. Starting it is your approval. Each fix is
            proposed and applied as above, last scene first so a carried end frame never puts the
            next scene&apos;s findings out of date; a fix that would add a problem is left out, and a
            frame whose prompt already asks for the right thing is rendered again on a new seed.
            Then the changed keyframes are rendered again, with any scene that opens on a changed
            end frame, and checked again. You can cancel it, and it ends with a summary of what was
            fixed and why anything was not.
          </p>
          <p className={p}>
            Each scene shows <em>Not checked</em>, <em>Passed</em>, <em>Issues</em>,{" "}
            <em>Incomplete</em> (the review did not finish, or the frames could not be looked at) or{" "}
            <em>Out of date</em> — any change to the card, prompts, cast or, for a deep check, the
            rendered frames, after which the old result says nothing about the scene.
          </p>
          <p className={p}>
            <strong>Check first</strong>, beside <em>Regenerate keyframes</em> and{" "}
            <em>Regenerate video</em> for selected scenes, checks those scenes before rendering,
            queues the ones that pass, and holds any with an error until you fix it or choose to
            render it anyway. The default is set on the project settings screen and is off.
          </p>
        </section>

        {/* 9. Assembly */}
        <section className={card}>
          <Anchor id="assembly" />
          <h2 className={h2}>13. Assembly &amp; exports</h2>
          <p className={p}>
            Assembly builds a final-cut plan from your approved clips and produces a rough cut. The last
            scene&apos;s trim is applied automatically so the total runtime matches your request, less
            any clip trims you set (see below).
          </p>
          <p className={p}>
            The cut is named for the project and the moment it was assembled —{" "}
            <code>Swing Deep-2026-09-22-1005-rough-cut.mp4</code> — so a folder of finished pieces is
            readable, and so is whatever your browser saves when you download one. Where approved
            audio cues exist, a second pass lays them over the picture and produces a matching{" "}
            <code>-final-cut.mp4</code> beside it; the rough cut stays as the un-scored reference.
            Re-assembling replaces the previous cut rather than leaving it behind, so the folder
            holds only the current one.
          </p>

          <h3 className="mt-4 text-sm font-semibold text-slate-200">Clip trims</h3>
          <p className={p}>
            Generated clips often hold still for a beat as they start or before they end, so a cut of
            them stutters at every join. <strong>Clip trims</strong> on the Assembly page cut up to
            one second from the start and from the end of a clip, in 0.05-second steps:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>Every scene</strong> — the project trim applies to each clip.</li>
            <li className={li}><strong>Trim this scene</strong> — a scene&apos;s own trim <em>replaces</em> the project trim for that scene; set it to zero to leave one scene untouched.</li>
            <li className={li}><strong>Detect paused frames</strong> — scans each clip with ffmpeg for frames that barely change at the start and end and suggests a trim for each scene. <em>Normal</em> suits most WanGP renders; <em>Loose</em> also catches very slow movement, <em>Strict</em> only near-frozen frames. Nothing changes until you apply a suggestion and save. Needs <code>FFMPEG_ENABLED=true</code>.</li>
            <li className={li}><strong>Preview</strong> — plays only the part of the clip that will be kept.</li>
          </ul>
          <p className={p}>
            Each row shows the scene&apos;s length before and after trimming. A clip is never trimmed
            below half a second. Trims apply the next time you assemble; the Assembly page flags a
            cut made with older settings. A scene&apos;s own trim belongs to the take it was set on:
            re-rendering the scene resets it, and the new take uses the project trim until you
            trim it — run the scan again to check it. The project trim applies to every take.
          </p>
          <p className={p}>
            <strong>Normalize loudness</strong> brings the cut&apos;s audio to −14 LUFS, the level
            YouTube and most streaming services play at, so your pieces sit at a consistent level and
            a loud mix is not turned down on upload. It applies to both the rough and final cut when
            they have audio.
          </p>
          <p className={p}>The export package includes:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><code>storyboard.json</code> and <code>storyboard.md</code> — the full storyboard.</li>
            <li className={li}><code>generation-manifest.json</code> — per-scene status, chosen attempt, and media paths.</li>
            <li className={li}><code>animatic-plan.json</code> — the animatic (once generated).</li>
            <li className={li}><code>final-cut-plan.json</code> — the assembled cut plan (once assembled).</li>
          </ul>
          <p className={p}>
            Items appear as active links on the Assembly page once they are available.
          </p>

          <h3 className="mt-4 text-sm font-semibold text-slate-200">Restoring a project</h3>
          <p className={p}>
            The Projects screen has an <strong>Import a project file</strong> button, for when a project
            was deleted by accident. Import always creates a new project, so it can never overwrite an
            existing one. Two files are accepted, and they do not restore the same amount:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <code>project.json</code>, from a project&apos;s folder on disk — the complete record.
              Creative plans, variants, attempts, audio, assembly and history all come back.
            </li>
            <li className={li}>
              <code>storyboard.json</code>, from the export package — the brief, visual bible, scenes
              and prompts only. <strong>No creative plans</strong>, no attempts, no assembly. The import
              result lists exactly which plans were missing so you can regenerate them.
            </li>
          </ul>
          <p className={p}>
            Media files are not part of either file. Deleting a project removes its media unless you tick
            &quot;keep generated images and video&quot;, so a restore usually points at files that are
            gone; the import result counts how many. References are kept rather than stripped, so if you
            put the media back in place it will resolve again.
          </p>
        </section>

        {/* Scheduler */}
        <section className={card}>
          <Anchor id="scheduler" />
          <h2 className={h2}>14. Scheduler (overnight runs)</h2>
          <p className={p}>
            The <a href="/scheduler" className="text-accent underline underline-offset-2">Scheduler</a> tab
            lines up runs across any number of projects — or several runs of the same project — and
            plays them one at a time, back to back. A render that finishes at 3 AM is followed by the
            next item instead of an idle GPU. You press <strong>Start</strong>; nothing starts by itself.
          </p>
          <h3 className={h3}>What each run does</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}>
              <strong>Storyboard (Agentic Canvas)</strong> — the same as <em>Run the crew</em> with the
              Storyboard Artist included: World Builder, Director, Cinematographer, Art Director, then
              the Storyboard Artist. It replaces the project&apos;s plans and scene cards, so adding one
              for a project that already has a storyboard asks first. On a <em>Full auto</em> project
              the automatic media start is skipped — add a Video item to render it.
            </li>
            <li className={li}>
              <strong>Keyframes generation</strong> — frames only, no clips, like{" "}
              <em>Regenerate keyframes</em>. On all scenes it renders only the scenes without keyframes
              by default; <em>Re-render every scene</em> redoes them all. On picked scenes it re-renders
              exactly those.
            </li>
            <li className={li}>
              <strong>Video generation</strong> — the same as <em>Generate all media</em>: a scene
              with no keyframes gets a full pass, a scene with keyframes but no clip gets its clip, and
              a finished scene is skipped unless <em>Redo finished scenes</em> is ticked.
            </li>
          </ul>
          <p className={p}>
            Picked scenes can&apos;t follow a Storyboard item for the same project, because that run
            replaces the scenes they name. An item that ends up there after a reorder is marked
            invalid, and Start stays disabled until you move it, switch it to All scenes, or remove it.
          </p>
          <h3 className={h3}>Queueing behind a run that is already going</h3>
          <p className={p}>
            Press <strong>Start</strong> while a run you started by hand is still going: the first item
            waits for it to finish. That is the usual way to use it — start a render at bedtime, add a
            storyboard for another project and keyframes for a third, press Start, and go to bed.
          </p>
          <p className={p}>
            While a scheduled item is running, run buttons elsewhere are refused with a message naming
            the item, so two jobs never share the GPU. Pause the schedule to run something by hand.
          </p>
          <h3 className={h3}>Keep StoryForge running and the PC awake</h3>
          <p className={p}>
            The batch runs inside StoryForge itself. You can close the browser tab, but the{" "}
            <code>run-storyforge-ai.bat</code> window must stay open until the batch finishes, and the PC
            must not sleep (Windows <em>Settings → System → Power</em>). If StoryForge restarts
            mid-batch, the schedule comes back paused with the interrupted item marked; requeue it and
            press Resume. A requeued Video item skips the scenes that already finished.
          </p>
          <h3 className={h3}>When an item fails</h3>
          <p className={p}>
            The project&apos;s later items are skipped — a keyframe run would otherwise render a
            storyboard that does not exist — and every other project carries on. A media run in which
            only some scenes failed counts as <em>completed with errors</em> and skips nothing.
          </p>
          <h3 className={h3}>Freeing GPU memory between renders and storyboards</h3>
          <p className={p}>
            WanGP can keep its last model in memory after a render batch, which leaves no room for the
            planning model. Before a Storyboard item that follows a Keyframes or Video item, the
            Scheduler restarts WanGP and waits for it to come back. This only works when WanGP was
            started with <code>wan2gp-mcp-launcher</code>; one started from Pinokio is left running,
            with a warning on the item. The restart ends any WanGP job started outside StoryForge, and
            with a launcher older than v1.5 (no <code>-NoClipboard</code>) it also overwrites your
            clipboard with the MCP URL. Set <code>SCHEDULER_WANGP_RESTART=false</code> to turn it off —
            then put storyboard runs first.
          </p>
        </section>

        {/* 10. Deepy */}
        <section className={card}>
          <Anchor id="deepy" />
          <h2 className={h2}>15. Deepy assist</h2>
          <p className={p}>
            Deepy is an optional media helper. On the Assembly page you can &quot;Ask Deepy&quot; about a
            clip to inspect it, extract the final frame, transcribe audio, suggest why a generation
            struggled, or propose a regeneration prompt. When Deepy is disabled, responses are clearly
            labeled as simulated so the UI stays useful in demo mode.
          </p>
        </section>

        {/* 11. Flags */}
        <section className={card}>
          <Anchor id="flags" />
          <h2 className={h2}>16. Modes &amp; feature flags</h2>
          <p className={p}>
            Every external integration is off by default. An administrator can enable them via
            environment variables (see the project README and the <a href="/about" className="text-accent underline underline-offset-2">About</a> page for current status):
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li className={li}><strong>AI planning</strong> — use a real LLM for the agents (otherwise deterministic mocks).</li>
            <li className={li}><strong>WanGP MCP</strong> — connect to a live WanGP generation server.</li>
            <li className={li}><strong>Deepy assist</strong> — enable the real Deepy helper.</li>
            <li className={li}><strong>Animatic assembly</strong> — build a rough preview video for the animatic.</li>
            <li className={li}><strong>Platform derivatives</strong> — YouTube/Shorts/social output variants.</li>
            <li className={li}><strong>Media prompt composer v2</strong> — rebuilds deterministic prompts around a shared semantic contract. Off pending fixed-seed comparison per model family.</li>
            <li className={li}><strong>Durable tasks</strong> — persists queue state so a restart reconciles instead of losing or resubmitting work. Off pending live validation.</li>
            <li className={li}><strong>Persistence</strong> — files on disk (default), or in-memory for throwaway runs. Projects are written to <code>projects/&lt;id&gt;/project.json</code> as they change, so a restart keeps your work.</li>
          </ul>
          <p className={p}>
            The <a href="/about" className="text-accent underline underline-offset-2">About</a> page always shows which flags are currently enabled.
          </p>
        </section>

        {/* 12. FAQ */}
        <section className={card}>
          <Anchor id="faq" />
          <h2 className={h2}>17. FAQ &amp; troubleshooting</h2>

          <h3 className={h3}>Why are all my scenes 20 seconds?</h3>
          <p className={p}>
            By design — equal-length segments keep generation consistent and continuity manageable.
            Clip length is configurable from 5 to 20 seconds per project.
            The final scene is trimmed so the finished video matches your requested duration.
          </p>

          <h3 className={h3}>My requested length isn&apos;t a multiple of 20. What happens?</h3>
          <p className={p}>
            The app rounds up the number of scenes and trims the last one. For 90 seconds you get 5
            scenes with the final clip trimmed by 10 seconds.
          </p>

          <h3 className={h3}>&quot;Generate media&quot; or &quot;Assemble&quot; is unavailable or errors.</h3>
          <p className={p}>
            Generate a storyboard first. Media generation needs scenes; assembly needs at least one
            approved (or generated) clip per scene.
          </p>

          <h3 className={h3}>The connection shows &quot;mock&quot; in the Generation Console.</h3>
          <p className={p}>
            That&apos;s expected in demo mode — the app is using the built-in mock backend. Enable the
            WanGP integration to connect to a real server.
          </p>

          <h3 className={h3}>Every scene fails with &quot;direct filesystem paths are disabled&quot;.</h3>
          <p className={p}>
            WanGP refuses to read files from disk unless it was started with{" "}
            <code>--mcp-allow-read-file-system</code>. StoryForgeAI hands it a path for almost every
            job — a character photograph, a reference image, or the end frame carried into the next
            scene — so without that flag a whole batch fails rather than a single scene. Restart
            WanGP with the flag; nothing needs changing on this side.
          </p>
          <p className={p}>
            You do not have to fail a render to find out. The Generation Console and the project
            settings screen both check when they load and warn beforehand, because a batch that dies
            on scene one after an hour of queueing is an expensive way to learn it.
          </p>

          <h3 className={h3}>The image or video model picker is empty, or says my pinned model is missing.</h3>
          <p className={p}>
            Read that as a question rather than an answer: it means the model was not in the list
            WanGP returned, which is not the same as it not being installed. WanGP sends its
            catalogue ten models at a time, so an older version of this app — or a connection that
            drops partway through the pages — sees only the beginning of an alphabetical list and
            concludes everything after it is gone. Reload the settings screen first. If the list is
            still short, check the WanGP server is reachable and up to date before repinning
            anything.
          </p>

          <h3 className={h3}>Are my projects saved permanently?</h3>
          <p className={p}>
            In demo mode projects live in memory for the current server session. Switch persistence to
            PostgreSQL for durable, shared storage.
          </p>

          <h3 className={h3}>Can I edit an artifact after it&apos;s generated?</h3>
          <p className={p}>
            You can regenerate any artifact (storyboard, plans, variants, media) at any time. Approvals
            and history are preserved.
          </p>

          <h3 className={h3}>Where can I learn more?</h3>
          <p className={p}>
            See the project README and <code>docs/architecture.md</code> for design detail, and the
            <a href="/about" className="text-accent underline underline-offset-2"> About</a> page for licensing and
            configuration.
          </p>
        </section>
      </div>
    </AppShell>
  );
}
