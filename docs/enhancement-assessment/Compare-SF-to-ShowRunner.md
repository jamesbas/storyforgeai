# StoryForgeAI compared with Wan2GP's Showrunner

*Research document — 2026-12-11*

**Compared versions**

- **StoryForgeAI 3.17** (this repository).
- **Wan2GP Showrunner**: [`docs/SHOWRUNNER.md`](https://github.com/deepbeepmeep/WanGP/blob/main/docs/SHOWRUNNER.md)
  on `main` as fetched on 2026-12-11, cross-checked against a local WanGP checkout (commit `9dd430f6`, 2026-12-10).

**How to read this**

Section 1 is the short answer. Sections 2–4 compare the two products and list each one's strengths and
weaknesses. Section 5 ranks what StoryForge is missing. Section 6 holds a build plan for each item worth
building. Section 7 lists what was considered and deliberately left out.

Everything said about Showrunner comes from its published guide. Where the guide is silent, this document
says "not documented" rather than guessing.

---

## 1. Summary

The two tools solve the same problem from opposite ends.

- **StoryForge is a planning-and-prompting pipeline.**
  - A visible crew of specialised agents writes the story, the plans and the scene cards.
  - Hundreds of deterministic checks then make sure every keyframe and clip prompt says the right thing:
    who is in frame, their skin tone, their wardrobe, the headcount and the framing.
  - It is strongest *before* the GPU starts, and at keeping a long piece consistent.
- **Showrunner is a production-and-editing environment.**
  - One agent, Deepy, plans, shoots, inspects its own takes, redoes failures and cuts the film on a timeline.
  - It treats sound as first-class: recorded voices, composed songs, lip sync, subtitles and titles.
  - It is strongest *after* the GPU starts: reviewing, fixing, versioning and delivering.

**What StoryForge most lacks**

These are the elements most worth adopting, in priority order:

1. A **draft → final** render ladder that keeps both takes.
2. An **automatic take review** that redoes failed takes before a human looks.
3. **Versions of the cut**, with compare and restore.
4. **Finishing in Assembly**: transitions, titles and cards, and a subtitle track.
5. **Recorded dialogue** (voice synthesis first, with the video lip-synced to it).
6. **Location reference cards**.
7. **Costume "looks"** that carry a picture rather than only words.

Section 5 ranks fourteen gaps in total, with smaller wins after these seven. Each has a build plan in
section 6.

---

## 2. Side-by-side capability matrix

✅ = has it · ◐ = partial · ❌ = missing · — = not applicable

### Planning and story

| Capability | StoryForge | Showrunner |
|---|---|---|
| Idea → plan from a few words | ✅ Expand with AI, Write from images | ✅ Develops a few words |
| Formats with their own planning and cutting rules | ◐ 9 creative modes (film short, microdrama, ad, explainer…) shape the writing, not the edit | ✅ Music video, short film, trailer, ad, illustrated story, remake, anything |
| Specialised, inspectable planning stages | ✅ Story Architect, World Builder, Director, Cinematographer, Art Director, Visual Bible, Storyboard Artist — each an editable artifact | ◐ One planner; outline and sequences visible, no separate per-discipline plans |
| Alternative creative directions before committing | ✅ 3 variants | ❌ Not documented |
| Climax and aftermath control | ✅ | ❌ Not documented |
| Script import with exact lines | ◐ Dialogue authored per scene; no script parser | ✅ `MIA: the words` script format, plan checked against it |
| Long productions in sequences/chapters | ◐ Story arc written in windows; no sequence grouping in the UI | ✅ Sequences on the board, shot sequence by sequence, edit grows after each |
| Per-stage choice of planning model (any OpenAI-compatible server) | ✅ Story, creative plans, prompt writing, vision | ❌ Deepy Prime only (local Qwen or a remote agent) |
| Works with no language model | ◐ Deterministic fallbacks for every agent, but the full flow expects one | ✅ Manual mode: write and render every shot yourself |

### Cast, places and continuity

| Capability | StoryForge | Showrunner |
|---|---|---|
| Reusable cast with reference photos | ✅ Library across projects, up to 4 photos | ✅ Cast per production; can copy from other productions |
| Generated master/reference image in the production's style | ❌ | ✅ Master images, style-matched |
| Costume changes | ✅ Wardrobe timeline (text), incl. unnamed people | ✅ **Looks**: a picture per costume/state, made from the person's reference |
| Recurring **places** with a reference picture | ❌ Text + carried frames only | ✅ Place cards: one picture per set, sent to every shot that lists it |
| Identity enforcement in prompts (skin tone, headcount, wardrobe, framing) | ✅ Prompt gates + deterministic repair | ❌ Not documented (relies on reference pictures and take inspection) |
| Face swap pass per character | ✅ | ❌ Not documented |
| Shot-to-shot continuity | ✅ Reuse end frame, carried-frame edit prompts, continue video | ✅ Start/end on neighbour's frame, "go on from the shot before" |
| Per-character LoRA | ◐ LoRAs per project/scene, not per character | ✅ LoRA on a cast card, applied to that person's shots |
| Lock an element so the agent never changes it | ◐ Hand-edit warnings; manual wardrobe wins over the story | ✅ Lock shots and cast members |

### Shots and generation

| Capability | StoryForge | Showrunner |
|---|---|---|
| Shot duration | ◐ Equal segments, 5–20 s per project; per-scene trims | ✅ Chosen per shot (typically 4–7 s), matched to the model's real lengths |
| Keyframe-first rendering (start + end frame, then clip) | ✅ Core design | ◐ Start/end pictures optional |
| Model-family-aware prompting | ✅ FLUX, Qwen, Krea, Fibo, Wan, LTX, MiniMax H3 FL2VA/Ref2VA | ◐ Per-template user prompt rules |
| User prompt rules per model | ◐ App-wide system prompts per stage | ✅ Per template, in every production |
| Draft resolution, then final at the same seed, both takes kept | ◐ Resolution presets and pinned seeds; no paired take | ✅ Draft / Final switch |
| Multiple takes per shot, choose one | ✅ Attempts + approve | ✅ Takes + A/B compare split view |
| Automatic inspection and retry of takes | ◐ QC agent and Scene check on request; QC off by default | ✅ Every take inspected; failures redone up to twice |
| Render time estimate from measured history | ◐ Static H3 estimates | ✅ From this and other productions' real takes |
| Overnight batch across projects | ✅ **Scheduler** | ❌ Per production |
| Pause that frees the GPU | ✅ Planning model unloaded before renders | ✅ Pause / Resume / Stop |
| Video speed-ups (accelerator profiles, reference compression) | ✅ | ✅ (via WanGP templates) |
| Remake an existing video | ❌ | ✅ Viggle Remake |

### Sound

| Capability | StoryForge | Showrunner |
|---|---|---|
| Voices for dialogue | ◐ Video model speaks; H3 Ref2VA takes a voice sample | ✅ Recorded first in each speaker's voice (TTS from description or sample), video follows |
| Lip sync to supplied audio | ❌ | ✅ Song, recorded line, or your own audio file |
| Music | ✅ Audio cues (ACE-Step, Stable Audio 3), ducking | ✅ Composes songs/scores, voice change, duets |
| Music-driven cutting (beats, sections) | ❌ | ✅ |
| Loudness normalisation | ✅ −14 LUFS | ✅ Delivery loudness + limiter |
| Voice consistency checks | ❌ | ✅ Voices measured against their card |

### Editing and delivery

| Capability | StoryForge | Showrunner |
|---|---|---|
| Timeline editor | ◐ Assembly page: order, trims, paused-frame detection, preview | ✅ Full browser timeline: trims, speed, detach sound, snap to beats |
| Transitions | ❌ Hard cuts | ✅ Cut, dissolve, fade through black/white |
| Titles, lower thirds, chapter/end cards | ❌ | ✅ Text lane, production text design |
| Subtitles | ❌ | ✅ From dialogue automatically, or your SRT |
| Numbered versions of the cut, compare, restore, duplicate | ❌ One current cut | ✅ |
| Fix from playback ("something's wrong here") | ◐ Refine with feedback per scene | ✅ Pause on the problem, shot pre-selected |
| Review of the finished cut | ◐ Per-scene checks; no whole-cut review | ✅ Deep Review: transcript vs script, lips, levels, black/frozen picture |
| Upscale the delivered cut | ❌ | ✅ WanGP upsamplers |
| Another aspect ratio from the same production | ◐ Duplicate project, then re-render by hand | ✅ Make it in another format |
| Export package | ✅ storyboard.json/.md, manifests, final-cut plan | ✅ Production .zip with all media |

### Working with it

| Capability | StoryForge | Showrunner |
|---|---|---|
| Undo / redo | ❌ | ✅ Everything, yours and the agent's |
| Natural-language change requests | ◐ Per scene and multi-scene feedback | ✅ Chat at any time, queued messages |
| Notification when a long task ends | ❌ | ✅ Sound + WanGP notification destinations |
| Keyboard shortcuts | ❌ Not documented | ✅ |
| Provenance (which model wrote what, fallbacks) | ✅ Execution records per artifact | ❌ Not documented |
| Test coverage | ✅ ~3,000 automated tests | Not documented |
| Deployment | Separate Next.js app; talks to WanGP over MCP; local or remote | Inside WanGP (plugin) |

---

## 3. StoryForge — strengths and weaknesses

### Strengths

1. **Prompt correctness is enforced, not hoped for.** Prompt gates check every keyframe and clip for:
   - participants and headcount;
   - skin tone and ethnicity (now including people the concept describes);
   - wardrobe conflicts, mirror reflections and framing.

   They then repair deterministically. Showrunner's own guide calls prompt rules "instructions … not a
   guarantee".
2. **Model-specific prompt writing.** Each render family (Krea, Qwen, H3 FL2VA/Ref2VA, LTX, FLUX, Fibo) gets
   wording, budgets and negative-prompt routing built for it.
3. **A transparent creative crew.** Every plan is its own editable artifact with provenance. Variants,
   climax and aftermath control and dialogue depth shape the story before any scene is written.
4. **Keyframe-first continuity.** Start and end frames, carried frames with edit prompts, imported
   keyframes, a per-character face swap and a wardrobe timeline that covers unnamed people hold a long piece
   together.
5. **Any LLM, per stage.** LM Studio, Ollama or a hosted API, with a different model per stage. As measured
   in this session, that lets each stage run on the model that suits it, such as Inkling for planning and
   Qwen4 for prompt writing.
6. **Unattended scale.** The Scheduler runs storyboards, keyframes and clips across many projects
   overnight. It unloads the planning model so WanGP has the GPU.
7. **Engineering quality.** It is decoupled from WanGP through MCP, with about 3,000 tests, Docker and
   export packages.

### Weaknesses

1. **Sound is the thinnest area.** There's no voice synthesis, no lip sync to supplied audio, no
   music-driven cutting and no subtitles. Dialogue voices depend on the video model, except for H3 Ref2VA's
   voice sample.
2. **Finishing stops at a rough cut.** Assembly has hard cuts only: no titles or cards, one current cut with
   no versions, and no upscaling or reformatting.
3. **Review is manual.** QC is off by default and advisory, so every scene needs a person to approve it.
   Nothing redoes an obviously failed take by itself.
4. **Pacing is coarse.** Equal-length segments (5–20 s) suit narrative scenes but not fast-cut pieces,
   ads or trailers.
5. **No undo.** Hand edits are protected by warnings, but a mistaken regeneration or deletion can't simply
   be reversed.
6. **Locations and costumes are words.** Nothing pictorial anchors a recurring set or a changed outfit
   across scenes. Carried frames help only between neighbouring scenes.
7. **Setup cost.** Three moving parts: the Node app, a planning LLM server and WanGP.

---

## 4. Showrunner — strengths and weaknesses

### Strengths

1. **Brief to delivered video in one place.** It plans, casts, shoots, inspects, redoes, edits and
   delivers, with a "Your turn" prompt whenever a human decision is needed.
2. **Audio-first.**
   - Voices are made once per speaker and lines are recorded first, so the video lip-syncs to them.
   - It composes songs, can re-sing them in a cast member's voice, and supports duets.
   - Music videos are cut on beats and sections. Subtitles and loudness are handled at delivery.
3. **Self-review.** Every take is inspected for picture, motion, cuts, black frames and sound. Failures are
   redone up to twice, then the best take is offered with a note. Deep Review checks the finished cut
   against the script.
4. **A real editor.** The timeline has transitions, speed, detached sound, a text lane (titles, lower
   thirds, cards), a sound lane and snapping to beats.
5. **Safe iteration.** Undo covers everything, versions can be compared and restored, any version can be
   duplicated into a new production, and Draft/Final keeps both takes.
6. **Pictorial consistency.** Cast reference pictures, looks per costume, place cards and master images in
   the production's style.
7. **Flexible shots.** Variable lengths matched to the model, continuing from the previous shot, and start
   or end on a picture. It can also take your own clips and your own audio.

### Weaknesses

1. **Tied to Deepy Prime and WanGP.**
   - The showrunner needs a planner that can follow a long plan: local Qwen with a 64K context, or a
     remote agent.
   - Locally that planner shares the GPU with generation. The guide spends a section warning about context,
     cache and VRAM settings that hold a production back.
2. **One planner does everything.** There are no separate, inspectable plans per discipline. Plan quality
   rests on one model following one long conversation.
3. **No documented prompt-level enforcement.** Consistency comes from reference pictures and take
   inspection. Skin tone, wardrobe and headcount are not guaranteed in the prompt text itself.
4. **Cost of short shots.** Defaults of 4–7 s per shot mean many renders. The guide notes "a two-minute
   video with many cuts takes hours at 720p on one graphics card".
5. **No cross-production batch.** There's no documented equivalent of StoryForge's overnight Scheduler.
6. **Video-model voices vary.** The "From the video model" voice mode varies voice and level from shot to
   shot, and lip sync judged at draft size is poor.

---

## 5. What StoryForge is missing, ranked

Ranking weighs **user value** (time saved, quality gained, frequency of use) against **effort** and **risk to
StoryForge's existing guarantees**. Effort: S ≈ days, M ≈ 1–2 weeks, L ≈ several weeks.

| Rank | Gap | Value | Effort | Build plan |
|---|---|---|---|---|
| 1 | Draft → final render ladder with paired takes | High: biggest GPU-time saver | S–M | [6.1](#61-draft--final-render-ladder) |
| 2 | Automatic take review and retry | High: removes manual triage of obvious failures | M | [6.2](#62-automatic-take-review-and-retry) |
| 3 | Versions of the cut (compare, restore, duplicate) | High: safe iteration | M | [6.3](#63-versions-of-the-cut) |
| 4 | Finishing: transitions, titles/cards, subtitles | High: deliverable output without another editor | M–L | [6.4](#64-finishing-in-assembly-transitions-text-and-subtitles) |
| 5 | Recorded dialogue with lip sync | High for dialogue pieces | L | [6.5](#65-recorded-dialogue-with-lip-sync) |
| 6 | Location reference cards | Medium–High: set consistency | M | [6.6](#66-location-reference-cards) |
| 7 | Costume looks with pictures | Medium | M | [6.7](#67-costume-looks-with-pictures) |
| 8 | Fix from playback | Medium: fast path into existing feedback | S | [6.8](#68-fix-from-playback) |
| 9 | Whole-cut review | Medium | M | [6.9](#69-whole-cut-review) |
| 10 | Undo / redo and scene locks | Medium | M–L | [6.10](#610-undo--redo-and-scene-locks) |
| 11 | Variable scene duration | Medium | M–L | [6.11](#611-variable-scene-duration) |
| 12 | Per-model prompt rules | Medium: low cost | S | [6.12](#612-per-model-prompt-rules) |
| 13 | Measured time estimates and completion notifications | Medium: low cost | S–M | [6.13](#613-measured-time-estimates-and-completion-notifications) |
| 14 | Delivery extras: upscale, reformat, zip export | Low–Medium | S–M | [6.14](#614-delivery-extras-upscale-reformat-zip-export) |

**Suggested order**

- **First wave:** 6.1, 6.12, 6.13, 6.8. Small, independent, immediately useful.
- **Second wave:** 6.2, 6.3, 6.4. Turn the rough cut into a reviewed, versioned deliverable.
- **Third wave:** 6.6, 6.7, 6.5. Pictorial and audio consistency.
- **Later:** 6.9, 6.10, 6.11.

Every build plan below follows the repository rules:
- **Release log:** bump the log and version.
- **Busy guard:** services that mutate scenes call `assertIdle`.
- **GPU guard:** routes that start GPU work call `assertManualRunAllowed`.
- **Prompt composition:** all prompt text appended to keyframes goes through `composeFrameCast`.
- **Render-only fields:** new render-only project fields join `RENDER_ONLY_PROJECT_FIELDS`.

---

## 6. Build plans

### 6.1 Draft → final render ladder

**Goal**

Render a scene cheaply first, judge it, then render the keepers at full size with the same seed and prompt.
Keep both takes and label each with its size.

**Showrunner reference**

Draft / Final switch. "Final renders at the target size with the same prompt, seed and pictures … no
language model runs."

**Today in StoryForge**

- Resolution presets (`draft`/`standard`/`high`) are set per project, and `videoResolutionPreset` can
  differ from the keyframes.
- Seeds are pinned per scene (`sceneSeeds`).
- Changing the preset and re-rendering replaces work rather than pairing with it.

**Design**

- **Data**
  - On `ProjectRecord` attempts, add `renderTier: "draft" | "final"` and `resolution` to each attempt.
  - On `Project`, add `draftResolutionPreset` (optional) beside `resolutionPreset`, and add it to
    `RENDER_ONLY_PROJECT_FIELDS`.
- **Service**
  - New `renderSceneFinal(projectId, sceneId, { scope: "keyframes" | "clip" | "both" })` in
    `media-service.ts`.
  - It reuses the approved (or newest) draft attempt's resolved prompts, seed, LoRAs and reference
    images verbatim. No LLM call and no prompt rebuild.
  - The output is a new attempt with `renderTier: "final"` and `derivedFrom: <draftAttemptId>`.
- **Keyframes**
  - Re-render at the target size from the *same* stored prompts.
  - The carried frame in a final render must come from the *final* render of the previous scene, when one
    exists. Otherwise it falls back to the draft's frame upscaled through WanGP, and the attempt is marked
    `carriedFrom: "draft"`.
- **Scheduler**
  - New item kind `final_renders`, which renders finals for the approved draft scenes of a project.
- **UI**
  - A Draft / Final toggle beside **Generate media** and **Regenerate clip**.
  - Attempt chips show `480p draft` or `720p final`.
  - Assembly reports "N scenes are still drafts".

**Steps**

1. Schema fields and migration-free defaults (absent `renderTier` means `final`, today's behaviour).
2. A `renderSceneFinal` service and route, guarded by `assertManualRunAllowed` and `trackSceneRender`.
3. Carried-frame resolution rule for finals (`seam.ts`, `continuity.ts`).
4. UI toggle and attempt labels; Assembly draft count.
5. Scheduler item kind.

**Tests**

- A final reuses the draft's prompt, seed and LoRAs, with no provider call.
- A final scene inherits the previous scene's final end frame when there is one.
- Assembly counts drafts.
- The scheduler runs finals for approved drafts only.

**Risks**

- **Visual drift:** frames are not identical across resolutions, as Showrunner's guide also notes. Say so
  in the UI.
- **Seam mismatch:** inheriting a draft frame into a final scene can mismatch at the seam. The
  `carriedFrom` flag makes it visible.

**Effort:** S–M.

---

### 6.2 Automatic take review and retry

**Goal**

After each scene renders in a batch:
1. Check the take automatically.
2. Redo it up to N times when it fails.
3. Leave the best take with a verdict note for human approval.

**Showrunner reference**

"Inspects the result … records its verdict … a failed one is marked Redo and shot again, at most twice:
then the best take waits for you with a note."

**Today in StoryForge**

- The QC agent (vision-capable) and Scene check exist, but only on request. QC is off by default.
- Paused-frame detection (`freezedetect`) exists in Assembly.
- Seam and identity checks exist at the prompt stage.

**Design**

- **Verdict**
  - A per-attempt `verdict: { by: "auto" | "user", status: "pass" | "redo" | "best_of_failed", notes,
    checks[] }`.
  - The source list `checks` holds one entry per probe, so the UI can show *why* a take failed.
- **Cheap probes first, no LLM:**
  - black or frozen spans (`blackdetect`, `freezedetect`);
  - a cut inside a clip (scene-change score);
  - clip duration vs target;
  - missing audio when dialogue is expected;
  - a face-swap failure flag.
- **Vision probe second, only when a vision model is configured:**
  - Reuse `qc-agent.ts` with the frame set it already builds.
  - Grade identity, wardrobe and headcount against the scene card. It already does this when asked.
- **Policy** (project settings)
  - `autoReview: "off" | "probes" | "probes_and_vision"`.
  - `autoRetries: 0–3` (default 2).
  - `retryScope: "clip" | "keyframes_and_clip"`.
- **Retry**
  - A new seed, the same prompts.
  - When the vision probe names a prompt-level cause (for example "wrong headcount"), optionally route that
    note through the existing scene-feedback service to correct the prompt *before* the retry. Off by
    default.
- **Scheduler and batch**
  - The phased generation loop calls `reviewTake()` after each clip.
  - Retries are queued inside the same batch item, so a long run does not stop for review.

**Steps**

1. Probe library in `lib/media/probes.ts`. Build on `runProcess` with `stderrLimit`; ffmpeg reports are the
   payload.
2. `reviewTake(attempt)`: probes, then optional QC, then a verdict.
3. Retry orchestration in `generateProjectMediaPhased` and the single-scene path.
4. Verdict badges and notes on scene cards (`scene-card.tsx`), and a filter for "needs review".
5. Settings controls and Help/README sections.

**Tests**

- A frozen clip fails the probes and is retried with a new seed.
- After N failures the best take is kept with `best_of_failed`.
- A user verdict overrides the auto verdict.
- An approved scene is never retried.

**Risks**

- **GPU cost:** retries multiply it. Default to probes only, with 1 retry, and show retries in the batch
  progress.
- **False failures:** the vision verdict is advisory, so a human approval always wins.

**Effort:** M.

---

### 6.3 Versions of the cut

**Goal**

Every **Assemble** produces a numbered, immutable version. Users can compare two versions side by side,
restore one, or start a new project from one.

**Showrunner reference**

Versions with **Compare** (slider split view, list of changes), **Open**/**Bring back**, **Restore this
version** and **Duplicate from this version**.

**Today in StoryForge**

`assembly` holds one current cut. `duplicateProject` exists. Per-scene attempts are kept.

**Design**

- **Data**
  - `cutVersions: CutVersion[]` on the record.
  - Each version holds `{ number, createdAt, file, durationSeconds, resolution, snapshot }`.
  - `snapshot` is a compact manifest: for each scene in order, its `sceneId`, chosen `attemptId`,
    `trim`, transition, the audio cues used and the text overlays used (see 6.4).
  - Store manifests only, never copies of the media.
- **Diff**
  - `diffVersions(a, b)` lists scenes added, removed or reordered, new takes, trims, audio and text.
- **Restore**
  - Re-point each scene's chosen attempt and its trims and cues to the snapshot.
  - Scenes added since stay but leave the cut, matching Showrunner's behaviour.
- **Duplicate from version**
  - Extend `duplicateProject` to accept `{ fromVersion }`, copying the snapshot's chosen attempts as the
    new project's starting takes.
- **UI** (Assembly)
  - A version list with download buttons.
  - A **Compare** player: two `<video>` elements in sync, with a CSS clip-path slider.
  - A change list, and **Restore**.

**Steps**

1. Schema and snapshot creation in `assembly-service.ts`.
2. The diff utility, with unit tests.
3. Restore and duplicate-from-version services.
4. The compare player component, in Assembly's version panel.
5. README and Help.

**Tests**

- Assembling twice yields v1 and v2 with correct snapshots.
- Restoring v1 re-selects v1's attempts and trims.
- The diff names a new take and a reorder.
- Duplicate-from-version copies only that version's chosen takes.

**Risks**

- **Missing media:** deleting attempts can leave a snapshot pointing at missing media. Mark such versions
  "media missing" instead of failing.

**Effort:** M.

---

### 6.4 Finishing in Assembly: transitions, text and subtitles

**Goal**

Make the assembled cut a deliverable:
- dissolve and fade transitions;
- titles, lower thirds, chapter cards and end cards;
- a subtitle track generated from the dialogue.

**Showrunner reference**

Transitions at each cut, the text lane, and subtitles "never burnt into the picture", from dialogue or
the user's SRT.

**Today in StoryForge**

- `scene.transitionIn` and `transitionOut` are planning text. Assembly concatenates with hard cuts.
- Dialogue lines are stored per scene, with speakers.
- Trims and loudness normalisation exist.

**Design**

- **Transitions**
  - `cutTransitions: Record<sceneId, { kind: "cut" | "dissolve" | "fade_black" | "fade_white", seconds }>`
    on the project, defaulting from the scene card's `transitionIn` wording ("dissolve", "fade").
  - Implement in `lib/media/ffmpeg.ts` with the `xfade` filter in the existing filter graph. Audio uses
    `acrossfade`.
  - A dissolve consumes overlap, so the cut gets shorter; the plan reports the new total.
- **Text overlays**
  - `textOverlays: { id, kind: "title" | "lower_third" | "caption" | "card", text, sceneId, offsetSeconds,
    durationSeconds, style }[]`.
  - Anchor overlays to scenes, like audio cues, so retiming never orphans them.
  - Render with `drawtext`, or a pre-rendered PNG overlaid for cards. Full-frame cards are generated
    stills, held for their duration.
  - One "text design" per project: font, colour, position presets.
- **Optional agent**
  - A small "Editor" step proposes a title card, lower thirds for named characters at their first
    appearance, and an end card.
  - Proposals are shown for acceptance and never applied silently.
- **Subtitles**
  - Build SRT/WebVTT from each scene's dialogue lines, timed from the scene's offset in the cut.
  - Optionally refine the timing with WanGP's transcription, where available through Deepy assist.
  - Mux it as a soft subtitle track (`mov_text` in MP4), and include the `.srt` in the export package.
  - The user's own SRT replaces it.
- **UI** (Assembly)
  - A transition marker between scenes in the trim list.
  - A text track editor (list plus timing fields to start; a draggable lane later).
  - A subtitles toggle with a preview.

**Steps**

1. Transitions in ffmpeg and assembly (with the duration math), plus tests on the generated filter graph.
2. Subtitle generation and muxing, plus the export package entry.
3. Text overlay schema, `drawtext` rendering, and UI list editing.
4. The optional Editor agent proposal.
5. README, Help and the release log.

**Tests**

- Filter-graph snapshots for a dissolve and a fade.
- Total duration after overlaps.
- SRT timing across trims.
- Overlays stay attached to their scene after a reorder.
- The user's SRT overrides the generated one.

**Risks**

- **Re-encoding:** transitions force a re-encode, so keep stream-copy when all cuts are hard cuts.
- **Fonts:** `drawtext` font availability on Windows. Ship one bundled font.

**Effort:** M–L. It splits cleanly into three independent deliveries.

---

### 6.5 Recorded dialogue with lip sync

**Goal**

Give each speaking character one voice for the whole film:
1. Synthesise each line first, in the speaker's voice.
2. Render the clip lip-synced to that recording.

**Showrunner reference**

**Voices: Recorded first**, **Speech From Description** / **Speech From Sample**, **Use my recording…**,
and **Video With Speech** templates following the line's audio.

**Today in StoryForge**

- The video model performs the dialogue from the prompt.
- H3 Ref2VA receives a character's voice *sample* as a voice reference.
- `wangp.ts` already records whether a model accepts an audio prompt (`audio.prompt`) or audio references
  (`audio.reference`).
- Audio cues already generate through `wangp_generate` with dedicated audio models.

**Design**

- **Voice per character**
  - The library character gains `voiceDescription` (text) beside `voiceSample`.
  - If there's no sample, generate one once with WanGP's "speech from description" model (Qwen3 TTS
    1.7B in this installation's Deepy settings) and store it as the character's sample.
- **Line recordings**
  - `scene.dialogue[i].recording: { file, voiceVersion, textHash }`.
  - Re-record when the text, the delivery note or the voice changes, the same staleness rule as
    Showrunner.
  - Generate with "speech from sample" (Index TTS 2 in this installation's Deepy settings), with the
    delivery note as the emotion or style input where the model has one.
- **Scene audio**
  - Lay the recordings out in order on the scene's timeline with small gaps. That fixes the scene's minimum
    duration (ties into 6.11), and the clip is lengthened or warned about to fit.
- **Clip render**
  - When the video model accepts an audio prompt (H3 FL2VA "with sound" templates, H3 Ref2VA), send the
    mixed line audio as the driving track.
  - Otherwise keep today's behaviour and warn that the lines will not be lip-synced.
- **Project setting**
  - `dialogueVoices: "video_model" | "recorded_first"`. The default stays `video_model`, so existing
    projects are unchanged.
- **Overrides**
  - **Use my recording…** per line, and **Use my audio…** per scene, which are never re-recorded.
- **Assembly**
  - The clip's own track now carries the dialogue, so audio cues keep ducking against it unchanged.

**Steps**

1. Discover WanGP speech models over MCP (`listModels` with `mainOutput: "audio"`) and add a settings
   picker for "Speech from description" and "Speech from sample".
2. Voice-sample generation for characters without one.
3. Line recording service with staleness hashing, guarded by `assertIdle`.
4. Driving-audio support in the H3 job builders (`h3-reference-prompt.ts`, media-service clip path),
   gated on the model's `audio.prompt` capability.
5. Scene UI: line playback, re-record, use my recording.
6. Scheduler: a "record lines" phase before clips.

**Tests**

- Staleness triggers on a text change but not on an unrelated edit.
- The clip job includes the audio only when the model declares support.
- A user recording is never overwritten.
- A project in `video_model` mode is byte-identical to today's jobs.

**Risks**

- **GPU swaps:** TTS models add VRAM swaps, so schedule all recordings as one phase.
- **Language:** TTS quality varies by language. Keep **Use my recording…** as the escape hatch.
- **Clip length:** lip sync on short clips is weaker. Showrunner groups short shots for the same reason.

**Effort:** L.

---

### 6.6 Location reference cards

**Goal**

Hold a recurring set constant across non-adjacent scenes with a reference picture, not only words.

**Showrunner reference**

**Places**: "Each shot would invent its own set." One picture per place, sent as a reference to every shot
that lists it.

**Today in StoryForge**

- The World Bible and Visual Bible describe locations in text.
- Carried frames keep the set only between neighbouring scenes.
- Concept images inform the look but are not per-location references.

**Design**

- **Data**
  - `project.places: { id, name, description, image, locked }[]`.
  - `scene.placeId`, filled by the Storyboard Artist from the bible's location list (name match), and
    editable on the card.
- **Picture source**
  - An upload, or **Generate master** (a still from the location description with no people, in the
    project's look, using the project's image model).
- **Rendering**
  - For image models that accept references, add the place picture as a reference.
  - Reference capacity is shared with character photos and the carried frame. Order of precedence:
    carried frame, then characters, then place.
  - Add a fixed sentence through `composeFrameCast`: "The setting matches the supplied place reference;
    people come from the scene."
- **Interaction with this session's defaults**
  - New projects default to **Prompt and face swap only**, with no reference images.
  - Place references need a reference-capable image model, so they follow the same opt-in as
    `endFrameReferences`, with a clear note in Project Settings.

**Steps**

1. Schema, and the Storyboard Artist mapping from bible locations to `placeId`.
2. The Places panel (upload or generate), on the Storyboard or Project Settings page.
3. Reference assembly in the keyframe job builder, extending `reference-capacity` logic.
4. Prompt sentence via `composeFrameCast` (keep it idempotent).
5. README and Help.

**Tests**

- A scene with a place gets the place image as a reference, within capacity.
- With no capacity left, the place is dropped before a character.
- The prompt sentence is added once.

**Risks**

- **Over-conditioning:** a reference outranks the prompt, as documented for carried frames, so a place
  picture can override the intended framing. Default to off per scene for close-ups.

**Effort:** M.

---

### 6.7 Costume looks with pictures

**Goal**

When the wardrobe timeline changes a character's outfit, use a reference picture of that character *in that
outfit* for the scenes it covers.

**Showrunner reference**

**Looks**: "its own picture, made from the person's reference so that the face stays, worn in the sequences
the card lists".

**Today in StoryForge**

- The wardrobe timeline is text.
- Face swap restores identity.
- Character photos show the library outfit, which can contradict a scene's wardrobe.

**Design**

- **Data**
  - `characterLooks: Record<characterId, { id, wardrobe, image, createdFrom }[]>` per project.
  - Each look is keyed by the normalised wardrobe string (reuse `restatesOutfit`/`sameOutfitKey` from 3.16,
    so a reworded outfit maps to the same look).
- **Generation**
  - An image edit of the character's reference photo with the prompt "same person, same face, now wearing
    {wardrobe}, neutral background", using the project's image-edit model.
  - Shown for approval.
- **Use**
  - When `useCharacterReferenceImages` is on, the scene's wardrobe state selects the matching look image
    instead of the raw photo.
  - Face swap continues to use the original photo for the face.

**Steps**

1. Look keying and lookup from the wardrobe timeline.
2. The generate-look service and approval UI on the character's project card.
3. Selection in reference assembly.
4. Tests and docs.

**Tests**

- A scene after a wardrobe change uses the look image.
- A restated outfit reuses the existing look.
- Face swap still uses the original photo.

**Risks**

- **Edit-model drift:** image edits can drift the face. Gate on approval and keep face swap as the
  identity backstop.

**Effort:** M.

---

### 6.8 Fix from playback

**Goal**

While watching the cut, pause on a problem, press **Something's wrong here**, and land in the existing
feedback flow with that scene pre-selected and the timestamp noted.

**Showrunner reference**

**Something's wrong here** on the Deliver player.

**Today in StoryForge**

**Refine with feedback** (single scene) and multi-scene feedback exist; they're reached from the Storyboard.

**Design**

- **Mapping**
  - In the Assembly player, map `currentTime` to a scene using the final-cut plan's offsets (trims and
    transitions included).
- **Action**
  - Open the scene feedback panel with `sceneId`, a prefilled note ("At 0:42 (2.3 s into scene 5): "), and a
    still captured at that moment.
  - With a vision model configured, the still is attached to the feedback request so the model can see the
    problem.

**Steps**

1. A time-to-scene mapping helper, unit tested against trims.
2. The button on the Assembly player, and a deep link to the feedback panel.
3. Attach the still to the feedback request.

**Tests**

- The mapping across trims and (later) dissolves.
- The note is prefilled with the right scene.

**Effort:** S.

---

### 6.9 Whole-cut review

**Goal**

A one-click review of the assembled cut that reports faults by timestamp and scene, without changing
anything.

**Showrunner reference**

**Deep Review**: what is said vs the script, subtitles vs words, voices vs their cards, sound level and
silences, black or frozen picture, and each shot against its cast and place pictures.

**Today in StoryForge**

- Scene check and QC run per scene.
- Paused-frame detection.
- Concept fidelity check.

**Design**

- **Probes over the whole file**
  - `blackdetect`, `freezedetect`, `silencedetect`, and a loudness range (`ebur128`).
- **Speech vs script**
  - Where WanGP transcription is available (Deepy assist), transcribe the cut.
  - Align the words with the planned dialogue by scene offsets and report missing or extra lines.
- **Per scene**
  - Optionally run the existing Scene check (quick) on each scene's chosen attempt.
- **Report**
  - A list of `{ time, sceneId, kind: "fault" | "check", message }`. Each entry has **Fix…**, which opens
    6.8's flow.

**Steps**

1. A probe runner over the cut.
2. Transcript alignment (optional; skipped with a note when unavailable).
3. The report UI in Assembly.

**Tests**

- Synthetic clips with black and silent spans are reported at the right scene.
- The alignment flags a missing line.

**Effort:** M.

---

### 6.10 Undo / redo and scene locks

**Goal**

Make every user and agent change to a project reversible, and let a user lock a scene so no regeneration
touches it.

**Showrunner reference**

Ctrl+Z covers "every change, yours and the showrunner's, including a new take". **Lock** on shots and cast.

**Today in StoryForge**

- `history` records actions.
- Hand-edited scenes trigger warnings.
- The record is replaced whole on each update (`repository.update`).

**Design**

- **Journal**
  - In `lib/db`, a bounded per-project journal of record snapshots: the last 50, and JSON patches rather
    than whole copies.
  - Written by the repository's `update`, with a label from the calling service (reuse the `history`
    action names).
- **Undo and redo**
  - Apply the inverse patch.
  - Media files are never deleted by undo; an attempt removed by a change returns with its files.
  - Refuse while a generation is running (`assertIdle`).
- **Locks**
  - `scene.locked: boolean`.
  - Every mutating service (regenerate storyboard, prompt rewrite, feedback, scheduler items, wardrobe
    folding) skips locked scenes and reports them as skipped.

**Steps**

1. A journal in the file repository, with size caps.
2. Undo and redo endpoints, plus a toolbar with Ctrl+Z / Ctrl+Shift+Z.
3. The lock flag, and a skip check in each mutating service (one helper, used everywhere).
4. Tests across representative services.

**Tests**

- Undo reverts a scene card edit and a prompt rewrite.
- Redo reapplies.
- A locked scene survives "Regenerate storyboard" unchanged.
- Undo is refused during a batch.

**Risks**

- **Coverage:** every write path must go through the journal. Enforce it in the repository, not in callers.

**Effort:** M–L.

---

### 6.11 Variable scene duration

**Goal**

Let scenes have different lengths: short cuts for action or an ad, long holds for drama. Durations should
snap to lengths the video model actually produces.

**Showrunner reference**

"Most shots lasting about 4 to 7 seconds … a length their model really makes (with MiniMax H3: 4.46, 5.17,
5.88 s and so on)."

**Today in StoryForge**

- `segmentSeconds` applies to every scene.
- `targetDurationSeconds` exists per scene, but the planner sizes them equally.
- Trims cut the ends of clips.

**Design**

- **Project setting**
  - `sceneLength: { mode: "fixed" | "planned", min, max }`. Fixed is today's behaviour.
- **Story Architect and Storyboard Artist** (planned mode)
  - They receive the allowed range and the model's frame grid.
  - They return a duration per beat, summing to the target. A deterministic fitter adjusts them to the sum
    and snaps each to the model's real lengths (from the WanGP schema's frame count and fps rules).
- **Segmentation**
  - `segmentCount` becomes derived from the plan, not from `ceil(duration / segmentSeconds)`, in planned
    mode only.
- **Downstream**
  - Video prompts already budget motion by `targetDurationSeconds`.
  - Dialogue targets (`sceneSpeechTargets`) already read scene duration.
  - Seam and continuity logic is per scene, so unchanged.

**Steps**

1. A model length grid utility, from the schema.
2. The planned-mode setting; agent directives plus the fitter.
3. Segmentation and storyboard sizing changes behind the mode switch.
4. UI: the duration chip on each card, editable within the range.
5. Broad tests, because segment count is load-bearing in many services.

**Tests**

- The fitter respects the sum and the grid.
- Fixed mode is byte-identical to today.
- Dialogue targets follow the per-scene duration.

**Risks**

- **Load-bearing assumption:** "segment index × seconds" offsets exist in assembly and the scheduler.
  Audit them with grep before starting.

**Effort:** M–L.

---

### 6.12 Per-model prompt rules

**Goal**

Let users attach short rules to a specific image or video model, such as "one action per shot, present
tense" or "always include the trigger word `xyz`". The prompt agents follow them in every project.

**Showrunner reference**

"Your prompt rules for a model": per template, in all productions.

**Today in StoryForge**

- App-wide system prompts per stage (Story, Creative plans, Prompt writing).
- Built-in model directives per family.

**Design**

- **Storage**
  - `projects/library/model-prompt-rules.json`: `{ [modelType]: string }`, edited in Settings next to the
    model pickers.
- **Use**
  - The image and video prompt agents append the rules for the *resolved* model of the job as a directive
    block, after the family directive and before the user's stage system prompt. The user's stage prompt
    still has the last word.
- **Planning**
  - Not sent to planning stages (render-only), per the existing render-only rule.

**Steps**

1. Schema and service, mirroring `system-prompt-settings-service.ts`.
2. The directive in `prompt-agents.ts` keyed by the resolved model.
3. A settings UI field per model, with a lit indicator when rules exist.

**Tests**

- The rules appear only for that model's prompts.
- The rules are absent from planning requests.

**Effort:** S.

---

### 6.13 Measured time estimates and completion notifications

**Goal**

Show "about 40 min" before a batch, based on how long the same models really took on this machine. Notify
the user when a batch or scheduler run ends or fails.

**Showrunner reference**

Estimates from earlier takes of the same models at the same size, and **Tell me when a task ends**.

**Today in StoryForge**

- Static H3 estimates in Project Settings.
- Attempts record `createdAt`, but not render durations per model and resolution.

**Design**

- **Timing log**
  - Record `{ modelType, resolution, frames, steps, seconds }` per render in a small library-level JSON
    (rolling, last 200).
- **Estimator**
  - The median seconds per frame for (model, resolution), falling back to the same model at any
    resolution, scaled by pixel count, then to "estimate after the first render".
- **UI**
  - On **Generate media**, the batch buttons and the Scheduler queue, show an ETA, and remaining time while
    running.
- **Notifications**
  - Settings: browser notification (Notification API, permission on opt-in), an optional sound, and an
    optional webhook URL (for phone push services).
  - Fired by the scheduler and batch completion or failure.

**Steps**

1. The timing log, written in the WanGP job completion path.
2. The estimator, with tests.
3. ETA display.
4. Notification settings and firing.

**Tests**

- Estimator fallbacks.
- Scaling by pixels.
- A notification fires once per batch end.

**Effort:** S–M.

---

### 6.14 Delivery extras: upscale, reformat, zip export

**Goal**

Three small delivery features.

**Showrunner reference**

**Upscale this version**, **Make it in another format**, **Export as .zip** / **Import a .zip…**.

**Design**

- **Upscale**
  - Send the assembled cut to a WanGP upsampler model (discover through MCP by capability).
  - Store the result as a new cut version (6.3) marked `upscaledFrom`.
- **Reformat**
  - "Make a 9:16 version" = `duplicateProject` with a new `aspectRatio`.
  - Rewrite image prompts in bulk (framing changes) and queue a scheduler run.
  - Reuses existing services, plus one orchestration endpoint.
- **Zip export/import**
  - Extend the export package with the media referenced by the chosen attempts, the character photos used
    and the voice samples.
  - Import unpacks into a new project, as import does today, never overwriting.

**Tests**

- Upscale produces a version.
- Reformat duplicates with the new ratio and queues prompts.
- A zip round-trip restores media paths.

**Effort:** S–M, independent pieces.

---

## 7. Considered and not recommended (for now)

| Showrunner feature | Why not now |
|---|---|
| **Music-video format** (song analysis, beat/section cutting, lip sync to a song, song composition, voice change, duets) | A different product direction with large scope: audio analysis, a song-driven timeline, singing-voice conversion. Revisit after 6.5 (recorded dialogue) and 6.11 (variable duration), which it builds on. |
| **Viggle Remake** (recast an existing video) | Depends on Viggle-specific models and a source-video pipeline unrelated to StoryForge's concept → storyboard flow. |
| **Single autonomous showrunner chat** | StoryForge's differentiator is its specialised, inspectable, deterministic stages. The useful parts of chat-driven fixing are covered by 6.8 and the existing per-scene and multi-scene feedback, without giving one agent authority over everything. |
| **Illustrated story format** | Mostly covered by `keyframes_only` generation mode plus 6.4's text and transitions. A "Ken Burns" pan/zoom over stills could be a small follow-up to 6.4. |
| **Working without any language model** | StoryForge already degrades to deterministic builders for every agent. A fully manual "write every shot" mode adds little over editing scene cards and prompts. |
| **Per-character LoRA** | Useful but niche. It can be added later to the character library, filtered by model family, once 6.12 establishes per-model settings. |
| **Keyboard shortcuts** | Worth doing opportunistically alongside 6.10 (undo/redo needs Ctrl+Z anyway). |

---

## 8. What StoryForge should keep doing differently

Showrunner's guide repeatedly works around prompt text that "is not a guarantee". StoryForge's prompt gates,
deterministic repairs and model-specific directives are the part Showrunner does not have. None of the
plans above should route around them:

- New reference images (6.6, 6.7) go through `composeFrameCast`.
- New render settings stay out of planning requests.
- New automation (6.2) only adds takes and verdicts, never silently rewrites prompts.

Combined with the Scheduler, the per-stage choice of planning model and the measured model tuning done
this session, that gives StoryForge a clear identity:

> **The most consistent long-form planner, now with a reviewed, versioned and finished cut.**
