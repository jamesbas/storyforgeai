# StoryForgeAI agents — what they know, where it came from, and what to fix

**Status:** review. No code changed.
**Date:** 2026-07-30
**Scope:** every agent that produces content which reaches a render, plus the flow that carries it
there. Assessment covers the *instructions* (system prompts), the *inputs* they receive, and the
*craft knowledge* encoded in each.

---

## 1. Executive summary

Three findings, in order of importance.

**1. Four of the five Agentic Canvas agents ship with less instruction than the project's own spec
defines.** `video-storyboard-spec.md` §9.10–9.13 gives each a sentence listing what to define. That
sentence was dropped in implementation. The World Builder prompt is now two sentences, one of which
is "Return only valid JSON". This is a regression against an existing written standard, not a design
gap — and it is free to fix (§4.1).

**2. No agent encodes craft vocabulary.** Every prompt is a *checklist of nouns* — "define
characters, locations, props, colour palette". None names a shot size, a lens length, a lighting
setup, a story structure, or a colour-theory relationship. The agents' expertise is therefore
entirely whatever the base model brings unprompted, which on a local 26B model is shallow and
inconsistent. This is the ceiling on output quality — **§5 now provides sourced replacement prompts
for all four canvas agents.**

**3. The canvas agents are asked to plan scenes they have never seen.** All four receive only
`{ project }` — no brief, no story beats, no cast, not even the selected creative variant. Yet the
Director must emit `sceneIntent` keyed by scene, and the Cinematographer `sceneShotPlans`. They are
writing per-scene direction blind (§4.3).

Against that: the prompts that have been **debugged against real failures** are genuinely good, and
measurably better than the spec they came from. The Image Prompt Agent's wardrobe rules, the Story
Architect's segment-length interpolation and the Audio Director's rejection of speech synthesis are
all hard-won and correct. The pattern is clear — **instructions improve where they have been
burned, and stagnate where they have not.**

---

## 2. What actually creates content

Two pipelines. Only the first reaches a render on its own.

### 2.1 The storyboard pipeline (`runStoryboardOrchestrator`)

Runs on **Generate storyboard**. Sequential, and every step feeds the next.

```
Project
  └─ Intake Agent            → CreativeBrief
       └─ Story Architect    → StoryPlan (logline, emotional progression, per-segment beats)
            └─ Visual Bible  → VisualBible (characters, locations, palette, negative rules)
                 └─ Storyboard Agent → SceneDraft[]  (one card per segment)
                      └─ Physics Check       → poseReviews, poseFixes (cards a body could not manage; physics checks only)
                      └─ Scene State Reader  → sceneStates (who is held, who has what; physics checks only)
                      └─ Image Prompt Agent  → startFramePrompt, endFramePrompt, imageNegative
                      └─ Video Prompt Agent  → videoPromptSegment, videoNegative, checklist
                           └─ StoryboardSnapshot (persisted)
                                └─ Physics Check  → the same, for the keyframe prompts
```

The last two run **per scene**, so a 15-scene storyboard is 4 + 30 LLM calls, serialized by
`enqueuePlanning`. With **Physics checks** on, the Scene State Reader adds one call per six cards
(three for 15 scenes). It records what the finished cards say and changes none of them; the prompt
agents are given the state at both ends of their scene, and a restraint or an object's owner that a
keyframe prompt leaves out is put back in code.

**Physics Check** (`pose-review-agent.ts`, `pose-fix-agent.ts`, `pose-settle.ts`) asks seven questions
of every body and every touch: what holds it, can it reach, can joints do it, is there room, is
anything shut in the way, what carries the weight, and can the camera see it. It reads six cards or
six prompts a call. Two readings must agree and quote the words that clash; a third is read only where
they differ. The Fixer returns sentences to replace, never a whole text, and each correction is
reviewed again. One that changes only a pose is made without asking. One that moves, unties or uncovers
somebody, turns the camera, makes a contact sooner or changes what happens is kept on the scene as a
suggestion, as is one where a second call, asked twice, does not say both times that the story is
unchanged (`storyChanges`). An end frame is corrected with the start frame beside it, so the two agree
on who stands where. Where the first two readings disagreed (`sure`), nothing is changed. Cards are settled
before any prompt is written from them. Prompts are settled once the storyboard is saved, so a failure
costs the check and never the storyboard, and before a full-auto run starts rendering. An impossible
card has to be caught as a card: given one, the Image Prompt Agent copies it.

Everything downstream of this reads the *stored prompts*. No agent runs during image or video
generation.

### 2.2 The Agentic Canvas (on demand, optional)

Five independent endpoints. Each writes one plan onto the project record.

| Agent | Produces | Read by |
|---|---|---|
| Variant Explorer | 3 `CreativeVariant`s | `generateStoryboard` via `selectedVariantId` |
| World Builder | `WorldBible` | Visual Bible, Storyboard, prompt agents; its rules also reach the Story Architect |
| Director | `DirectorialPlan` | as above |
| Cinematographer | `CinematographyPlan` | as above |
| Art Director | `ArtDirectionPlan` | as above |

**The ordering trap:** `generateStoryboard()` reads these at generation time and bakes them into
scene prompts. A plan created *after* the storyboard was written reaches nothing. The Storyboard
screen states this, which is good, but nothing enforces it.

### 2.3 Content-producing agents that do **not** reach a render

- **Audio Director** — plans music and SFX beds. Assembled, never prompted into image or video.
- **QC Agent** — grades finished scenes. Off by default (`project.qcEnabled`).
- **Deepy** — on-demand inspection of one media file.

### 2.4 Deterministic builders behind every agent

Each agent has a `build*()` fallback in `mock-agents.ts` / `mock-canvas.ts`, used when no provider
is configured or the LLM output fails validation. These are *structurally* valid but creatively
mechanical. `agent.fallback` telemetry fires when one is used for the storyboard — worth watching,
because a fallback storyboard looks finished and is not.

---

## 3. Agent-by-agent assessment

Verdict scale: **A** = craft knowledge encoded and debugged · **B** = correct but generic ·
**C** = schema restatement, no domain content.

### 3.1 Intake Agent — **B**

```
You are the Intake Agent for a video storyboard production system. Convert the user's rough
concept into a structured creative brief. Preserve the user's intent. Fill reasonable defaults
when information is missing. Do not generate scene prompts yet. Return only valid JSON matching
the CreativeBrief schema.
```

**Source:** spec §9.1, **verbatim**. **Input:** `{ project }`.

"Preserve the user's intent" and "fill reasonable defaults" are the two rules that matter for an
intake step, and both are present. Nothing here is wrong. Equally, nothing here is expert — it
does not ask *what is this film actually about*, name an audience-first or premise-first framing, or
require the brief to be falsifiable.

### 3.2 Story Architect — **A** *(rewritten 2026-07-30)*

The original was **A−**: it interpolated segment length (a real improvement over the spec's
hard-coded 20 seconds) but gave the arc only an arithmetic constraint — "divide cleanly into the
required number of segments" — with nothing about what makes an arc. Beats read as lists of
tableaux, and `emotionalProgression` could legitimately come back as fifteen entries of "rising
tension" (which is exactly what the deterministic builder emits).

Three things were added.

**The constraint the medium imposes.** Each beat is rendered as one continuous clip from exactly
two keyframes, so it must be *one action, in one place, in one unbroken span of time*. A beat like
"over the following weeks she trains" has no pair of frames that can represent it. The agent had no
way to know this — the only thing it was told about the medium was the segment length.

**Structure scaled to the count.** ≤ 2 segments gets one movement; ≤ 5 gets hook / turn / payoff;
6+ gets a three-act shape with an explicit midpoint turn.

**Beats must change something visible**, and the emotional progression must move.

Verified live on a 6-segment concept:

```
Anticipation -> Intrigue -> Suspense -> Intensity -> Triumph -> Satisfaction   (6 distinct of 6)

1. Elara rises from her dark corner and walks toward the pool table.
2. Elara takes an intentionally clumsy shot at the center of the table.
3. Elara hits a sharp bank shot that makes the men freeze in surprise.   <- midpoint turn
4. Elara chalks her cue while the two men watch with intense focus.
5. Elara strikes the final ball, sending it into the corner pocket.
6. Elara sweeps the cash toward herself and walks back into the shadows.
```

Every beat is one subject, one action, one place, one continuous span — all six are renderable as
written.

**Added 2026-12-22:** the arc is written with the World Bible's rules when there is one, below the
concept, the brief and approved requirements, and a beat in which an attempt fails must show what
stops it.

### 3.3 Visual Bible — **B+**

```
You are the Visual Bible Agent. Create a continuity guide that keeps all generated images and
videos visually consistent. Define characters, locations, props, color palette, lighting, camera
style, and negative rules. Return only valid JSON matching the VisualBible schema.
```

**Source:** spec §9.3, **verbatim**, plus two genuine additions: `castSystemDirective(cast)` and
`precedenceDirective(cast, plans)`. `withPinnedCast()` then *forces* the pinned library description
back in afterwards, so a model that paraphrased a character cannot break identity. That
belt-and-braces treatment is the right instinct.

**Weakness:** "color palette" and "lighting" are asked for as nouns. No colour relationship
(complementary, analogous, monochrome), no lighting vocabulary (key/fill ratio, practical,
motivated, hard vs soft). The model fills these with whatever it associates with the concept.

### 3.4 Storyboard Agent — **A**

Spec §9.4 verbatim, plus three earned additions: segment-length scoping, `subjectFaceVisible`
guidance (added 2026-07-30), and `creativeModeDirective` + `castSystemDirective` +
`precedenceDirective`. Output passes through `withDerivedTiming()`, which overwrites the timing and
identity fields — because a model under structured output fills every field it is shown, including
ones it has no business setting.

This is the most defensively engineered agent in the system, and it earned that the hard way.

### 3.5 Image Prompt Agent — **A** for continuity, **C** for composition

The shipped prompt adds a large, specific block absent from the spec:

> The start and end frame are the same moment seconds apart: every character must wear identical
> clothing in both … never a vague placeholder such as 'casual attire' … Do not restate the
> project's style or tone; both are appended to every prompt automatically.

Every clause traces to an observed defect — mismatched trousers between frames, doubled style terms
weighting the render. Excellent.

**But it dropped the spec's craft clause.** Spec §9.5 required:

> Each image prompt must describe a single still frame with **composition, subject, setting,
> lighting, style, and camera framing**.

That is gone. The agent is now expert at *continuity* and silent on *composition* — which is a
plausible contributor to the framing failures observed in testing, where an "extreme close-up of
eyes" rendered as a three-quarter shot.

**Composition is restored, and one axis of it was missing from the spec too.** The agent now opens
every prompt with the shot size and camera height. What neither the spec nor the shipped prompt ever
named is where the camera stands *around* the subject — front, three-quarter, profile, rear,
over-the-shoulder. Height is the vertical axis; nothing described the horizontal one, and that is
the axis which decides whether a given side of a body faces the lens.

It does not matter for most shots and decides the shot completely when the frame is about one point
of contact. Live, on a scene whose whole content was one character's hand placed on the far side of
another's body: the prompt named the contact point and the pose, passed every gate check, and opened
"Medium close-up, eye level" with the pair staged facing each other. Both bodies were side-on with
the contact point away from the lens, and the render put the hand on her hip — the only place it could
put a hand it was able to see. A second scene in the same project opened "Medium close-up, low
angle" on a frame about a detail on the far side of the body; low angle is height again. Swept across that
project, 7 of the 10 frames whose beat turned on a rear point of contact never said where the
camera was.

The agent is now told to decide what the frame is about before writing it and put the camera where
that thing is visible, and `focal_point_hidden` in the acceptance gate checks it: `focalSide()`
reads what the beat is about from the scene card, `sideVisibleIn()` reads where the camera is from
the prompt. Deliberately rear-only — one body's front against another's back is plainly visible
from behind, so the mirror rule fired on six correct frames in that same project, including a
rear-facing pose shot from a rear camera.

### 3.6 Video Prompt Agent — **B−**

```
You are the Video Prompt Agent. For each scene, create a WanGP-ready prompt for a
{segmentSeconds}-second video segment focused on motion, camera movement, action, and scene
evolution. Describe only as much action as fits the segment length. Include a negative prompt and
generation notes. Return only valid JSON.
```

Duration scoping is a good addition. **Two valuable spec clauses were dropped**, and both matter for
image-to-video:

> …and **what must remain consistent from the start frame**. **Do not waste tokens re-describing
> details already present in the start image unless they are continuity constraints.**

The second is a real i2v efficiency rule: the model already has the start frame as `image_start`, so
re-describing the subject burns prompt budget that motion description needs. Its absence is visible
in production — video prompts currently repeat the full character description, which in one measured
case was over half the prompt.

### 3.7 Variant Explorer — **C**, now **B** (§4.5 shipped)

Was spec §9.9 verbatim: a list of fields to fill. `VARIANT_TYPES` existed in the schema but was never
explained to the model, so the three "distinct" directions tended to be tonal variations of one idea
rather than genuinely different strategies. The prompt now defines all six axes, requires a different
one per variant, and applies a similarity test; the UI shows the axis on each card. Not an A until
it has been run enough times to show the three stay genuinely apart.

### 3.8 World Builder / Director / Cinematographer / Art Director — **C**

The four core canvas agents, in full:

```
You are the World Builder Agent. Create a World Bible for the selected creative direction.
Return only valid JSON matching the WorldBible schema.

You are the Director Agent. Convert the selected concept and story arc into a directorial plan.
Return only valid JSON matching the DirectorialPlan schema.

You are the Cinematographer Agent. Define the visual camera language for the project.
Return only valid JSON matching the CinematographyPlan schema.

You are the Art Director Agent. Define production design, wardrobe, props, set dressing,
typography, and product placement rules. Return only valid JSON matching the ArtDirectionPlan
schema.
```

**Three separate problems.**

**(a) They are below spec.** Each spec version carries a middle sentence that was dropped:

| Agent | Dropped from spec |
|---|---|
| World Builder | "Define the universe, story rules, recurring locations, character relationships, motifs, visual anchors, and contradictions to avoid." |
| Director | "Define creative thesis, pacing, emotional arc, performance guidance, and scene-level intent." |
| Cinematographer | "Specify shot types, lens/framing rules, camera movements, lighting approach, and transition language." |
| Art Director | "texture, color" and "brand/" (partial drop) |

**(b) They see almost nothing.** All four are called as
`generateJson(SYSTEM, JSON.stringify({ project }), schema)`. No brief. No story plan. No cast. **Not
even the selected variant** — despite the World Builder prompt beginning "for the selected creative
direction", which it is never given. The Director's prompt says "convert the selected concept **and
story arc**"; there is no story arc in its input.

**(c) They plan scenes that do not exist.** `directorialPlanSchema.sceneIntent` and
`cinematographyPlanSchema.sceneShotPlans` are `Record<string, string>` keyed by scene. The canvas
runs *before* the storyboard, so at canvas time there are no scenes — only a segment count. The best
either agent can do is key by segment number and guess what happens there. `sceneEntry()` in
`creative-context.ts` gamely accepts `"3"`, `"scene 3"`, `"Scene 3"` and the scene id, which is
sound defensive coding around a structurally impossible request.

Partly addressed since: the story plan **is** now persisted and handed to the canvas, so the beats
at least exist. What the agents still lack is scene cards.

**(c.2) And they plan them all in one call, which is where they run out.** Asking for a
`Record<string, string>` covering every segment means a model that tires part way down leaves the
remaining scenes with no direction at all — `sceneIntent` covering 18 of 24 segments was the
observed case, correctly detected by `segmentGap()` and reported as `short_collection` while nothing
acted on it. `withSegmentGapsFilled()` now follows up, asking only for the missing segment numbers
and carrying `alreadyWritten` so the model does not repeat itself. It asks for at most eight
segments per call — a single call for the whole shortfall is the same over-ask that failed the first
time — and stops early when a round adds nothing, because a model with nothing to say about scene 19
will keep having nothing to say. A surviving gap is still reported honestly rather than padded.

The Story Architect goes one step further and does not wait to run out: a piece longer than eight
segments has its first call capped to the opening eight, told plainly that the rest will be
requested. Live, a 27-segment arc came back with sixteen beats and sixteen emotional values and
stopped; a model that believes it is writing the whole film into the segments it was given resolves
the story there and leaves nothing for the ones that follow.

Note the follow-up requests `{ entries: Record<string, string> }` rather than the whole plan. A
second full-plan call would re-roll `cameraLanguage` and the rest of the fields that were already
fine — the gap fill must not be able to change anything except the gap.

What partially rescues these agents is `withSchemaHint()`, which appends the schema's key names and
types to every system prompt. The model therefore learns *what fields exist* even when the prompt
does not say. That is why the output is coherent at all — but a field list is not direction.

### 3.9 Audio Director — **A**

The one prompt that **deliberately and correctly departs from the spec.** Spec §9.14 asks for
narration, dialogue and lip-sync planning. The shipped version says:

> Dialogue and narration are performed by the video model from each scene's prompt, so do not plan
> speech synthesis.

That is architecturally right for this build — LTX-2 renders speech from the scene prompt — and
following the spec here would have produced a plan nothing could execute. Good judgement, and worth
citing as the model for how the other prompts should be revised.

### 3.10 QC Agent — **A** (rewritten 2026-07-30)

Now two prompts chosen by whether `OPENAI_VISION_MODEL` is configured: a visual grading prompt when
keyframes are attached, and an explicitly limited text-only prompt when they are not. The previous
single prompt told the model to spot visual artifacts while handing it file paths, and models
responded by inventing verdicts about renders they had never seen.

### 3.11 Not implemented

- **WanGP Settings Agent** (spec §9.7) — implemented as deterministic code
  (`buildSettingsManifest`, `resolveSteps`, `resolveResolution`) rather than an agent. **Correct
  call.** Settings are a schema-constrained mapping problem; an LLM adds latency and failure modes
  for no gain.
- **Platform Repurposing Agent** (spec §9.15) — absent entirely.

---

## 4. Recommendations

### 4.1 Restore the dropped spec clauses *(free, do first)*

Four one-line prompt edits bring the canvas agents back to their own written standard, and one each
restores the Image and Video Prompt agents' lost craft clauses. No schema change, no new inputs, no
risk. This is the highest value-per-effort item in the document.

Highest priority of the six: the Video Prompt Agent's *"do not re-describe details already present
in the start image"*. It reduces prompt bloat on every video job in the system.

### 4.2 Give the agents real craft vocabulary

The single largest quality lever. Each agent should name the concepts a practitioner would use, so
the model has something specific to reason with instead of a noun list.

**§5 now contains drop-in replacement prompts for the four canvas agents**, each grounded in a cited
source. The remaining agents, in brief:

**Story Architect** — should name a beat structure appropriate to the duration: a three-act shape
for longer pieces, a hook/turn/payoff for short-form, with an explicit midpoint or turn for anything
above ~6 segments. The current instruction is purely arithmetic. A story beat is defined in
screenwriting practice as *"a structural element of a narrative that's used to mark an intentional
shift in tone"* — the agent is currently asked for beats without being told that a beat must
*change* something.

**Image Prompt Agent** — restore the composition clause, and go further: require an explicit shot
size and camera height per frame, and state that the *first clause of the prompt sets the framing*.
Diffusion models weight early tokens heavily, and the observed close-up failure is consistent with
framing being buried mid-prompt.

**A shared vocabulary directive** would avoid repetition. `castSystemDirective` and
`precedenceDirective` already establish the pattern of composable directives appended to several
agents; a `craftDirective(kind)` alongside them fits the existing architecture.

### 4.3 Fix what the canvas agents can see — **shipped**

Ordered by value:

1. ~~**Pass the selected variant** to all four.~~ **Done.** Each agent now receives the direction's
   substance — name, hook, angle, visual style and risks — rather than nothing.
2. ~~**Persist the story plan.**~~ **Done.** `projectRecordSchema.storyPlan` holds it. Running the
   **Director** generates one when the project has none, since its prompt is the one that names the
   story arc; `generateStoryboard` then reuses it via `OrchestratorDeps.storyPlan` rather than
   paying twice, and persists a fresh one through `onStoryPlan`.

   **With one correction that took a while to find.** Reuse was unconditional, so a plan the Story
   Architect had *failed* to write — a numbered template, `"Advance beat 7 of the narrative"` — was
   cached as permanently as a real one. Every regeneration afterwards rebuilt the scene cards on it
   and could not improve them, because the thing that was wrong was never re-run. Worse, the canvas
   path recorded no provenance for the call at all, so nothing downstream could distinguish the two
   cases. `withStoryPlan` now collects executions, and `storyPlanNeedsWriting()` rewrites any plan
   whose provenance is not `llm`/`hybrid` — including absent provenance — whenever a planning
   provider exists. Nothing is rewritten without a provider, since that would only re-emit the same
   template.

   The general rule this is an instance of: **a cache of an artifact that has a fallback must cache
   which one it got.** Otherwise the first bad result is the last result.
3. ~~**Pass the cast** to the Art Director.~~ **Done**, and to the World Builder and Director too.
4. ~~**Chain the canvas agents.**~~ **Done.** `canvasContext()` hands each agent the plans already
   approved, so the Cinematographer lights the Director's intent instead of inventing a second mood.

### 4.4 Make the ordering safe — **already built (correction)**

This section originally claimed the ordering rule was "documentation" only. That was wrong, and the
result of not reading `components/storyboard/creative-plans-panel.tsx` before writing it.

`planStates()` already derives staleness from the history — comparing each plan's
`*_plan.generated` entry against the last `storyboard.generated` — and the panel renders an amber
banner reading *"N plans changed after this storyboard was written"* with a **Regenerate storyboard
to apply** button. It also handles the inverse case, telling a user with no storyboard yet to run
the plans first.

That is a better implementation than the warning proposed here. Nothing to do.

The one idea in the original list still unbuilt is **regenerate prompts only** — re-running the two
prompt agents against existing scene cards, so a late plan applies without rewriting the story.
Worth considering only if regenerating whole storyboards proves annoying in practice.

### 4.5 Give the Variant Explorer something to vary — **shipped**

`VARIANT_TYPES` had been in the schema since the beginning, never explained to the model and never
shown to the user. The prompt now defines all six axes — `story`, `concept`, `visual_style`, `hook`,
`scene`, `platform_cut` — requires a different one per variant, and gives the model a cheap
self-check: *if two directions would produce similar images, they are the same direction described
twice.* Risks must name what the direction gives up rather than listing production caveats, which is
what makes that field worth reading. The card in `variant-review.tsx` now shows the axis as a plain
label ("different look", "different opening") and renames the risks line to **Gives up**, so three
options read as three choices instead of three moods.

### 4.6 Watch `agent.fallback` — **shipped**

The event alone was not enough: it goes to the log, and the storyboard it describes is schema-valid,
complete, and indistinguishable from a considered one on screen. `AgentContext` now carries a
`fallbacks` array, the storyboard agent pushes `{agent, reason}` onto it, and the orchestrator writes
it into `storyboardSnapshotSchema.fallbacks` so the fact is *stored*, not just logged. The Storyboard
screen renders an amber banner — *this storyboard was not written by the planning model* — with the
reason in plain words (`scene_count_mismatch` → "wrong number of scenes returned") and a **Regenerate
storyboard** button. The cost of missing this is measured in GPU hours spent rendering placeholder
writing, which is why it needed to be visible rather than discoverable.

---

## 5. Sourced craft practice and drop-in prompts

Each subsection states the practice, cites where it comes from, says why it matters *for this
system specifically*, and gives a complete replacement prompt. The spec's own dropped sentence is
retained as the opening of each, so §4.1 and §5 can ship together.

**Sources**

- StudioBinder, *Guide to Camera Shots: Every Shot Size Explained* — shot-size taxonomy and the
  role of contrast
- StudioBinder, *Types of Camera Movements in Film* — movement vocabulary and motivation
- Wikipedia, *Three-point lighting* — key / fill / backlight and the four-point extension
- StudioBinder, *What is a Color Script* — colour as a narrative instrument
- StudioBinder, *What is Production Design in Film* — design as narrative information
- StudioBinder, *What Does a Director Do* — the director's role across departments
- StudioBinder, *What is a Story Beat in a Screenplay* — a beat as a deliberate shift in tone
- Wikipedia, *Bible (screenwriting)* and *Continuity (fiction)* — the bible as continuity record

### 5.1 Cinematographer

**Practice.** Shot size is a named, standardised vocabulary — EWS, WS, FS, MWS, cowboy, MS, MCU,
CU, ECU — abbreviated on every shot list and storyboard in the industry. Crucially, meaning comes
from *contrast*: StudioBinder puts it directly — *"If you don't use all of the different types of
camera shots in film, how can you signal anything to your viewer without shot size contrast?"* Shot
size also drives lens choice, camera placement and staging, not just framing.

Camera movement is expected to be **motivated**, never decorative: pans are *"often motivated by a
character's actions"*, and of handheld work — *"the random movement should always serve the story"*.
Each move has a conventional meaning: push-in for intimacy or a decision forming; pull-out for
isolation or reveal; arc for unease; boom for scale; roll/Dutch for disorientation; zoom is
described as *"artificial or even unnatural"* because it has no equivalent in human vision.

Lighting has a standard three-point grammar: the key, whose *"strength, color and angle… determines
the shot's overall lighting design"*; the fill, *"usually softer and less bright than the key, up to
half the amount"*, whose absence produces deliberate chiaroscuro or low-key; and the backlight,
which *"separates the subject from the background and highlights contours"*.

**Why it matters here.** This is the agent whose output most directly shapes a render, and its
`sceneShotPlans` feed each scene's prompt. A plan that says "cinematic and moody" gives the Image
Prompt Agent nothing to convert into framing — which is consistent with the observed failure where
a scene specified as an extreme close-up rendered as a three-quarter shot.

**Correction, same day.** The first version of this prompt also carried StudioBinder's shot-contrast
advice as an unconditional instruction — *"vary sizes deliberately across the storyboard… a run of
identical framings has no emphasis"*. That is craft guidance for an **edited film**, and this system
mostly does not make one. A segment boundary here exists because the video model renders about
twenty seconds at a time; it is a technical join, not a cut. Told to vary sizes, the Cinematographer
turned a continuous sixty-second piece into a three-shot edit nobody asked for, and `reuse_end_frame`
then reused the frame across the invented cut — so the next segment's start-frame prompt was
discarded and its clip opened on the wrong framing.

The shot-contrast advice now applies only when `sceneContinuity` is `cut`. On the continuing modes
the agent is told the segments are one take: hold shot size, lens and camera height across
boundaries, and get variety from movement instead. Verified live on the same project — continuous
returned MWS → MWS → MCU on one 35mm lens at eye level throughout, reaching the close-up *through* a
push-in, where `cut` returned WS → MCU → CU across three lenses. The general lesson is that sourced
craft practice still has to be checked against what the system actually builds.

> You are the Cinematographer Agent. Define the visual camera language for the project. Specify
> shot types, lens/framing rules, camera movements, lighting approach, and transition language.
>
> Use the standard shot-size vocabulary and name exactly one per scene: extreme wide (EWS), wide
> (WS), full (FS), medium wide (MWS), cowboy, medium (MS), medium close-up (MCU), close-up (CU),
> extreme close-up (ECU).
>
> Give lens choices in millimetres with the reason: wide lenses (18–35mm) exaggerate depth and
> proximity; long lenses (85mm+) compress and isolate. State camera height per scene — eye level,
> low, high or overhead.
>
> Every camera move must be motivated by story, and you must state the motivation. Use the standard
> vocabulary and respect its meaning: static (lets performance carry; best for dialogue), push-in
> (rising intimacy, or a decision forming), pull-out (isolation, or revealing context), pan and tilt
> (following action, or revealing scale), tracking (travelling with a subject), arc (unease or
> heightened energy), boom or crane (scale, establishing), handheld (raw and immediate), roll or
> Dutch (disorientation), zoom (deliberately artificial — it has no equivalent in human vision).
> Where a scene needs no movement, say static and say why.
>
> Lighting rules must state key direction, key-to-fill ratio, hard or soft quality, colour
> temperature, and whether sources are practical (visible in frame) or motivated (implied by the
> world). Name low-key explicitly when you want deep shadow and high contrast, and specify the
> backlight or rim separately — it is what separates a subject from the background.

### 5.2 Art Director

**Practice.** Production design *"serves to provide the narrative with visual information that is
as important as dialogue or characterization."* Costume tells the audience *"where they come from,
their social status, their personality, and their profession"*, and props reveal character through
use: *"the placement of the prop and how the actor interacts with it can say a lot about a
character… and even reveal their backstory or motivations."* Sets must *"establish the location and
the era."*

Colour is handled as a **colour script** — *"a visual roadmap of a film's story, told through the
strategic use of colour"*, used for *"conveying emotional arc, establishing narrative rhythm,
visualizing scene transitions."* Pioneered by Pixar on *A Bug's Life* (1998). Temperature carries
meaning: *"cool colors like blue can create a sense of calm or sadness, while warm colors like red
can convey anger or love."*

**Why it matters here.** `artDirectionPlan` reaches the Storyboard Agent whole, as one of the plans
every batch shares, so its choices shape every scene card. The render-prompt agents do not receive
it, and nothing appends it to a render prompt. Vague adjectives here are
multiplied across every card. A colour script is also the natural fit for a storyboard already
divided into ordered segments.

> You are the Art Director Agent. Define production design, wardrobe, props, set dressing, texture,
> colour, typography, and brand/product placement rules.
>
> Production design carries narrative information as directly as dialogue does. Every choice should
> say something about who these people are and where they are. Anchor the world first: state the
> period, the geography and the economic register, because those three decide most of the rest.
>
> Give the project a colour script rather than a palette. Name the relationship (complementary,
> analogous, split-complementary, triadic, or monochrome with one accent), give the dominant and
> accent hues, and say how colour shifts across the storyboard as the emotional arc moves. Cool hues
> read as calm, distance or sadness; warm hues as intimacy, appetite or anger. State colour
> temperature explicitly so the palette and the lighting plan do not fight each other.
>
> Wardrobe must convey social status, profession and self-image through specific named garments,
> fabrics and colours — never a generic register such as "casual clothing". Choose props for what
> they reveal: name the object and what it says about its owner. Set dressing should show evidence
> of use — what is worn, repaired, cherished or neglected. Name surfaces and materials; texture
> carries as much as colour.

### 5.3 World Builder

**Practice.** A bible is a *"reference document used by screenwriters for information on characters,
settings, and other elements"*, kept as a live continuity record — the *Frasier* bible was
*"scrupulously maintained"*, with anything established on screen written back into it so it could
*"serve as a resource for writers to keep everything within the series consistent."*

Continuity matters most because film is shot out of order: *"scenes are rarely shot in the order in
which they appear in the final film"*, which is why a script supervisor keeps photographs and notes
*"so that all related shots can match, even though filming has been split up over months on
different sets and locations."* The failure modes are catalogued — visual errors where *"items of
clothing change colors, shadows get longer or shorter, items within a scene change place or
disappear"* — and they matter because they *"affect the audience's suspension of disbelief."*

**Why it matters here.** This is the closest real-world analogue to what StoryForgeAI actually does.
Every scene is generated independently, out of order, by a model with no memory of the last one —
the extreme case of the problem a script supervisor exists to solve. The bible should therefore be
weighted towards *checkable physical facts*, not lore. `forbiddenContradictions` reach the planning
agents as part of the World Bible; they are not appended to any render or negative prompt, so each
should read as a rule a planner can check a scene against.

> You are the World Builder Agent. Create a World Bible for the selected creative direction. Define
> the universe, story rules, recurring locations, character relationships, motifs, visual anchors,
> and contradictions to avoid.
>
> A bible is a continuity reference, not an essay. Every entry must be a fact a later agent can
> check a scene against — prefer short, checkable statements to description.
>
> Scenes are generated independently and out of order, exactly as a film is shot out of sequence, so
> this document does the job a script supervisor does on set: it is the record that makes unrelated
> shots match. Weight it towards what would visibly differ between two separately generated images —
> recurring locations and their fixed features, time of day and weather, what each character
> habitually wears and carries, and the physical details that must not drift.
>
> Visual anchors must be concrete and repeatable: a specific object, colour, texture or light source
> that can recur across scenes and bind them together.
>
> Forbidden contradictions are read by the agents that plan the scenes, so state each as a short,
> checkable rule naming what must never happen or appear.

### 5.4 Director

**Practice.** The director *"manages the creative aspects of the production… by visualizing the
script while guiding the actors and technical crew"*, and owns tone across departments: *"a film's
tone should be thoroughly considered and discussed before the first shot is taken. The film director
has the final say."*

A story beat is *"a structural element of a narrative that's used to mark an intentional shift in
tone"* — writers use beats *"to structure their narratives and control emotional arcs."* In the Save
the Cat model each beat *"is meant to move the story forward in a new and meaningful way."*

**Why it matters here.** `sceneIntent` is the Director's only per-scene output that reaches the
render-prompt agents: the Image and Video Prompt Agents receive that scene's entry as `sceneIntent`
when they write its prompts, and it is not appended to the prompt text. If the intent restates the
visual description, it adds tokens and no information. And because this system renders images
rather than directing actors, performance notes are only useful if they are *visible*.

> You are the Director Agent. Convert the selected concept and story arc into a directorial plan.
> Define creative thesis, pacing, emotional arc, performance guidance, and scene-level intent.
>
> The creative thesis is the argument the piece makes — one sentence, specific enough that someone
> could disagree with it. Everything else serves it.
>
> A beat marks a deliberate shift in tone, not a description of events. Each scene's intent must
> therefore state what *changes*: who wants what, what is in the way, and what is different by the
> end. "She plays pool in a bar" is not an intent; "she is being watched and pretends not to notice"
> is. Never restate the scene's visual description as its intent.
>
> The emotional arc must move. Name the value at each step (for example curiosity → confidence →
> exposure → resolve) and identify the turn, the point where the piece changes direction. Do not
> repeat the same emotional register in consecutive scenes.
>
> Performance direction must be physical and playable: posture, gesture, eyeline, tempo, and where
> the character's attention is. This system renders images, so direction that cannot be seen cannot
> be executed — "conflicted" is not directable; "holds eye contact a beat too long, then looks away
> first" is.

### 5.5 What these prompts assume — **resolved**

When written, all four prompts depended on input fixes that had not been made. Those are now in
place (§4.3), so the prompts run on real material:

- **5.1 and 5.4 write per-scene maps** against the persisted story plan's beats, and are told to key
  them by segment number so `sceneEntry()` resolves them.
- **5.2's colour script** has its own `colorScript` field, kept out of `productionDesign`. The Art
  Direction plan reaches the Storyboard Agent whole; neither field is appended to render prompts.
- **5.3's "selected creative direction"** is now supplied.

Shipped and verified live: the Cinematographer returns *"WS, 35mm (exaggerates depth to establish
bar scale), eye level, static to emphasize the quiet stillness of the room"* where it previously
returned mood adjectives.

---

## 6. Where the instructions came from

| Origin | Agents | Quality |
|---|---|---|
| **`video-storyboard-spec.md` §9.x, verbatim** | Intake, Visual Bible, Storyboard, Variant Explorer | Adequate. Field checklists. |
| **Spec, abbreviated in implementation** | World Builder, Director, Cinematographer, Art Director, Image Prompt, Video Prompt, Story Architect | **Below spec.** See §4.1. |
| **Debugged against observed production failures** | Image Prompt (wardrobe), Story Architect (segment length), Storyboard (timing, face visibility), QC (vision) | **Best in the system.** |
| **Deliberate, reasoned departure from spec** | Audio Director | Correct — spec was wrong for this architecture. |
| **External craft references** | *none yet* — proposed in §5 | **The gap.** |

No prompt in the system currently cites cinematography, screenwriting or production-design
practice. Every instruction is either a schema field list or a patch for a specific past failure.
That is a defensible way to have got here — the failures were real and the fixes work — but it means
the system's creative ceiling is the base model's unprompted instincts.

The agents that were burned are good. The agents that were not are placeholders. §5 is the first
material in this system sourced from outside it.

---

## 7. Suggested sequence

§4.1, §4.2/§5, §4.3, §4.5 and §4.6 are **shipped**, as is the Story Architect rewrite (§3.2). §4.4
turned out to be **already built**. What remains:

1. **Intake** (§3.1) is still a field checklist — the last unimproved agent. Lowest value of the
   original list: its output feeds the Story Architect, which now has enough structure of its own to
   compensate for a thin brief.
2. **Regenerate prompts only** (§4.4) — re-run the two prompt agents against existing scene cards so
   a late plan applies without rewriting the story. Worth building only if regenerating whole
   storyboards proves annoying in practice.

A note on measuring this: the prompt-agent output is stored, so the effect of §5 is directly
inspectable. Generate a storyboard before and after on the same concept and seed, and compare the
stored `startFramePrompt` values — the sourced prompts should produce an explicit shot size and
camera height where the current ones produce mood adjectives.

Structured output is now reliable (see the format-ladder fix of 2026-07-30), so richer prompts and
larger schemas are a safer bet than they were when this system was first assembled. That was the
main technical reason to keep instructions thin, and it no longer applies.
