# StoryForgeAI

*Designed and built by [JabAI Solutions](https://www.jabaisolutions.com/).*

A **local-first agentic creative studio** that turns a single video concept into a
complete storyboard and generation package. StoryForgeAI orchestrates a team of
specialized AI agents to produce a creative brief, story arc, visual bible, scene
cards, image/video prompts, WanGP generation settings, and a final assembled cut.

It is **TypeScript-first** (Next.js App Router) and runs **fully offline in demo
mode**: every external integration (LLM, WanGP/Wan2GP MCP, ffmpeg, Deepy,
PostgreSQL) sits behind a feature flag + swappable interface + deterministic mock,
so nothing cloud is required to run, test, or demo the app.

> This application integrates with WanGP/Wan2GP as a local media generation
> backend. WanGP is developed by DeepBeepMeep and is subject to its own license and
> terms. Review the license for each model used inside WanGP, as individual models
> and checkpoints can carry separate commercial-use restrictions.

![StoryForgeAI business infographic showing the path from business intent through the AI creative crew, storyboard, Wan2GP generation, and human-approved media package](docs/presentations/generated/StoryForgeAI-Business-Infographic.png)

*The business view: creative planning, generation, and approval stay connected in
one production record. An [editable PowerPoint version](docs/presentations/generated/StoryForgeAI-Business-Infographic.pptx)
is included for stakeholder presentations.*

![A finished scene card: the objective and shot description the agents wrote, the start and end keyframes, and the clip generated between them](public/screenshots/storyboard.png)

*One scene from a finished project. Everything above the images was written by the
agent crew; everything below was rendered by WanGP from those prompts.*

---

## Update log

The current release is shown in the app's footer, so you can tell at a glance
whether what you are running matches what is described here. Only the five most
recent updates are kept below — every release ever made is in
[CHANGELOG.md](CHANGELOG.md).

| Version | Date | What changed |
| --- | --- | --- |
| **3.67** | 2026-12-24 | **Physics checks now read how each scene plays, not only its card and its two pictures, and treat every problem on its own.** **How a scene plays:** each scene's card is read beside both keyframe prompts, the end-frame edit and the clip prompt. That finds what no single prompt shows: a touch given to the wrong person, a tied hand used before it is untied, someone speaking while drinking, or an edit that leaves one person in two places. Nothing found this way is changed for you. Where a fix was found it waits under **Physics** on the scene, and **Use all suggested fixes** includes it. A clip you rewrite on its own is checked too. **One problem at a time:** two problems in one card or prompt could be taken for one, so fixing or keeping the first hid the second. Each is now listed, fixed, kept and undone separately. **More of the card is read:** something said only in what we see, such as a wall right behind someone or a wrist tied to a chair, now counts, both for what a body can do and for who is held and who has what. **Opening pictures:** where a card brings two people together only at its end, the opening is no longer rewritten to show them together already. **Everyday scenes:** ordinary words such as *riding* a bicycle or *mounted* on a wall, and exclusions such as *pixelated*, could add instructions meant for a different kind of scene to a picture or clip. They no longer do. **Clips** are written in the order things can happen, and nobody is given a line while their mouth is busy. Existing projects show their scenes as *not checked yet* until you press **Physics check**, which reads only the new part and keeps what was already found. A check takes about five minutes for every six scenes, up from three. |
| **3.66** | 2026-12-24 | **MiniMax H3 Image keyframes keep your project's shape at every quality.** At Draft, Standard and High, a 16:9 project came out as 3:2 (2496×1664) and a 9:16 project as 2:3. H3 Image offers only certain sizes, and StoryForge chose by the number of pixels alone. It now matches the shape first, so all three make 2720×1536 at 16:9 and 1536×2720 at 9:16. The three are the same because H3 Image offers nothing smaller. Native was already right, at 5472×3072. The buttons in Project Settings now show the size the chosen image model really makes. Keyframes you already have stay as they are; regenerate them to get the right shape. Clips are not affected. |
| **3.65** | 2026-12-24 | **Keyframe prompts for Qwen Image 2.1, MiniMax H3 Image and FLUX 3 now follow each maker's own advice.** All three ask to be told what kind of picture it is before anything else, and StoryForge's prompts opened on the shot size instead. They now open with, for example, "The image is a horizontal cinematic photograph, a medium shot at eye level, of …", taken from the project's style and shape. If a prompt does not open that way, because you typed it or it was written for another model, the opening is added as the keyframe is rendered; your saved prompt is not changed. **Qwen Image 2.1** also follows its makers' order: background, the frame from left to right, lighting, then the composition. **H3 Image** is told that the picture contains no text when nothing in the scene could carry any. **FLUX 3** says where each person is when there are several. Rewrite the prompts for the model you render with to get the whole benefit. Krea 2, the other image models and clips are written as before. |
| **3.64** | 2026-12-24 | **You can change a project's audience, tone and style after creating it.** They were chosen on the New project page and could not be changed again, so a project left on *General audience* by mistake had to be started over. They are now in **Story settings**, the first card in Project Settings, with the same lists and room for your own wording. Whatever is written from then on uses the new choice; scene cards, prompts, pictures and clips you already have stay as they are. To use it in the pictures and clips, rewrite the prompts and render again. To change the story as well, run the Agentic canvas again, then regenerate the storyboard. |
| **3.63** | 2026-12-24 | **Scene cards on the storyboard open and close, and an outfit that is only moved is no longer recorded as gone.** Every scene card now starts closed, like the cards in Project Settings: press its heading to open it, or use **Open all** and **Close all**. The labels for what needs you, and a scene that is rendering, show on a closed card too, and any link or label that leads to a scene opens it. **Wardrobe:** when a card pushed an outfit out of place but kept it on, StoryForge could record that the outfit was gone, and carry that to every later scene. The prompts then said both, and pictures did not match their cards. There were two causes, and both are fixed: the storyboard's own note of how the clothes had moved was mistaken for a repeat of the old outfit, and a phrase about part of the outfit was read as all of it. This could happen in any project with one character from the library. A project that already has the mistake is put right the next time you rewrite any of its keyframe or clip prompts; rewrite the scenes from there on, then render their keyframes again. An outfit you typed yourself is never changed. |

---

## Features

- **Concept → storyboard** in equal-length segments. **Clip length is set per project**
  on the New Project form — anywhere from **5 to 20 seconds**, defaulting to 20 — and
  the scene count follows from it (`segmentCount = ceil(duration / segmentSeconds)`).
  Shorter segments mean more scenes, more keyframes and finer control over pacing.
- **Agentic Canvas** — a visible creative crew: Intake Producer, Story Architect,
  World Builder, Director, Cinematographer, Art Director, Storyboard Artist,
  Image/Video Prompt Engineers, WanGP Producer, Audio Director, and Creative Critic.
  **Run core agents** executes the plan agents in dependency order and then the
  storyboard, which is what makes those plans reach the render.
- **Variant exploration** — generate 3 creative directions and pick one before
  committing to a storyboard.
- **Concept requirements** — the facts your film must keep, each quoting your
  concept and approved by you; every planning agent then treats them as more
  important than any other plan. See [Concept requirements](#concept-requirements).
- **Animatic** — previsualize pacing and captions before expensive video generation.
- **WanGP MCP integration** — automatic v1/v2 contract detection, model discovery,
  schema/default settings retrieval, settings-manifest generation, and synchronous
  or submit/poll/cancel generation.
- **Media generation** — per-scene start/end keyframes + a clip of the project's
  segment length, scene attempts
  with retry/regeneration, QC results, and human approval.
- **Keyframe and clip quality** — set separately in Project Settings. Draft, Standard
  and High are 848×480, 1280×720 and 1920×1088 at 16:9; MiniMax H3 Image has nothing
  that small, so all three render at its smaller 16:9 size, 2720×1536. Keyframes also offer
  **Native**, the size the rendering image model works best at where one has been
  measured: 5472×3072 (about 16 MP) on MiniMax H3 Image in about 40 seconds text-only
  on an RTX 5070 Ti, 2752×1536 on Qwen Image 2.1 (about 150 seconds), and 2048×1152
  on FLUX 3 Klein at 16:9 or 9:16. Any other model or shape renders at High, and the
  settings screen says which applies before you choose. Keyframe checks and storyboard
  thumbnails use a 1536-pixel copy of a Native frame and clips receive one of at most
  4 MP, while frames at the other qualities are used exactly as before. Clips never
  render at Native: choosing it keeps them at the quality they had. A new project
  starts at Native when its image model has a native size for its shape (the default,
  FLUX 3 Klein, does at 16:9 and 9:16), with clips at Standard; the New Project form's
  **automatic** choice does this, and any other choice is kept as made.
- **Imported keyframes** — a scene's start or end frame can be supplied as an image
  file instead of rendered, for a picture you already have or a render you edited
  outside the app. The clip, the end-frame reference (when enabled) and the next scene's
  carried-over start frame all read the imported image. Regenerating a scene's media
  re-renders both frames and discards it; rebuilding only the clip keeps it.
- **Character library** — reusable cast with up to four reference images each,
  a separable facial description that steps aside for a photo, and an optional
  face-swap pass over generated keyframes. Description, photograph and face swap
  apply only to scenes a character is in. New projects use **Description and face
  swap only** for keyframes. With **Reference photograph** enabled in Project
  Settings, keyframes use the selected character's saved photos up to the resolved
  model's capacity, reserving capacity for a carried frame when one is supplied.
  The carried frame uses the model's Control Image input when available, separate
  from the character photos; reference-only models receive it as their first reference.
  An optional voice sample gives the character the same voice in every MiniMax H3
  reference-mode clip they speak in.
- **Wardrobe timeline** — costume is a starting outfit rather than a constant.
  Changes are declared at the scene where they happen and carry forward, having no
  outfit is a wardrobe state rather than an outfit itself, and people who were never pinned to the
  library can be dressed by name ("the two men").
- **Scene continuity you can override** — a scene can start from the previous scene's
  end frame. New projects use **Prompt and face swap only**, so this join doesn't
  require sending the frame back to the image model. Enable **Show it the carried
  frame** in Project Settings to use that frame as a reference for the closing render
  and help wardrobe, location and lighting carry across the seam. Scene 1 and a
  scene after a cut can edit their own start frame instead, including one you import,
  when the image model accepts a source image. The reference outranks the
  prompt, though, so **Match the carried-over frame** should be cleared on any scene
  whose end frame has to show something the reference does not already contain — a
  different part of the set, or a person who is not in it. Asked to walk two
  characters from a doorway to the far side of the room, a conditioned end frame returned the doorway;
  the same prompt and seed with the reference withheld obeyed it.
- **Live batch progress** — keyframes are written to the storyboard as each scene
  renders them rather than at the end of the phase, so a long run visibly fills in,
  cancelling keeps what has already been paid for, and the per-scene chips name the
  phase each scene is in. A panel above them shows the image being rendered now: its
  model, size, steps, CFG, prompt length in words and tokens, and progress. Each
  finished keyframe keeps those details, with the exact prompt it was sent, on its
  scene card.
- **Scheduler** — line up storyboard, keyframe and video runs across any number of
  projects, press **Start**, and go to bed. Items run one at a time, back to back,
  including behind a run you already started by hand. See [Scheduler](#scheduler).
- **Model-aware prompting** — prompts are written for the family that will render
  them (FLUX, FLUX 3, Qwen, Qwen Image 2.1, Krea, MiniMax H3 Image, Z-Image,
  Ideogram, HiDream, Wan, LTX, MiniMax H3 FL2VA/Ref2VA), and keyframe prompts are
  kept within what the rendering model reads, with a storyboard flag and a rewrite
  button for scenes written for a model that reads longer ones. Exclusions are routed at render time, so a
  model with no negative prompt gets them folded into the positive prompt instead
  of silently discarding them. On a current WanGP the routing follows the
  Guidance (CFG) each keyframe runs at, so models that run with guidance off
  (Qwen Image 2.1 Turbo, Z-Image Turbo) fold too, and guided ones such as FLUX.2
  Klein Base get a real negative prompt. CFG can be set per model.
- **Audience-aware directives** — the planning and prompt agents are told the
  project's audience rating and tone plainly, using the same wording the settings
  screen shows.
- **LoRA selection** — pick LoRAs for the whole storyboard or override them per
  scene, filtered to those installed for the pinned image/video model, with
  per-LoRA strengths. Search either catalog by label, filename or trigger word.
  Trigger words are read from WanGP's sidecar metadata and appended to prompts
  automatically when missing.
- **Video and image speed-ups** — apply WanGP's own accelerator profiles whole:
  AnyFlow 2.0, HyperFlow, DMAD and pi-H3 for clips, and Viggle Turbo, Pruna and
  pDMD for keyframes, each keyframe profile labelled from StoryForge's own tests.
  Turn on MiniMax H3 reference compression for up to about twice as fast
  reference-mode clips, wherever WanGP offers it. See
  [Video speed-ups](#video-speed-ups) and [Model selection](#model-selection).
- **Editable scene cards and prompts** — correct a scene's objective, beat, visual,
  action or camera, then rewrite just that scene's prompts. Two model calls rather
  than the whole storyboard, with every other scene and its hand edits untouched.
  You are warned before a regeneration overwrites hand-edited scenes. Every canvas
  plan is editable too, including the Story Architect's arc — the beat for each
  segment, which segments continue the one before, and where the climax lands.
- **Human-guided prompt refinement** — describe what is wrong on a scene with
  **Refine with feedback**. Preview coordinated keyframe, end-frame edit and video
  corrections before accepting; existing media stays untouched until you regenerate it.
  For a correction that spans several scenes, add feedback under **Rewrite prompts for
  selected scenes** and it is applied directly to the start frame, end frame or video
  prompts you tick, or, with **Also correct the scene cards**, previewed as card and
  wardrobe corrections that the prompts are then rewritten from.
- **Builder-written scenes, named and rewritable** — when the planning model's reply
  for a batch of scene cards cannot be used, the built-in builder writes those scenes
  so the storyboard is still complete. The storyboard banner and each such card now say
  which scenes they are, and **Rewrite cards** (under **Rewrite prompts for selected
  scenes**, with **Pick the builder's scenes**) has the Storyboard Agent write just
  those cards again, each handed the card before it, for you to review and accept.
  Before a batch reaches the builder, a malformed reply is asked for once more, keys
  missing their quotes or a trailing comma are repaired, and ids, numbering, timing
  and status are no longer asked of the model, since StoryForgeAI sets them itself.
- **Project import** — restore a deleted project from its `project.json` record or
  a `storyboard.json` export. Import always creates a new project, so it can never
  overwrite one.
- **Project deletion** — remove a project and, optionally, its generated media,
  behind an explicit confirmation.
- **Assembly** — final-cut plan from approved clips, ffmpeg rough-cut, head/tail
  clip trims (project-wide or per scene, with paused-frame detection and a trimmed
  preview), optional loudness normalization, and an export
  package (`storyboard.json`, `storyboard.md`, `generation-manifest.json`,
  `animatic-plan.json`, `final-cut-plan.json`).
- **Deepy assist** — optional media helper actions (inspect, extract frame,
  transcribe, suggest regeneration).
- **Stakeholder presentation package** — an editable overview deck plus dedicated
  [business and technical infographics](docs/presentations/README.md), with PNG
  exports and a reusable PowerPoint generator.

---

## Tech stack

| Layer | Technology |
|---|---|
| Language | TypeScript (strict) |
| Web framework | Next.js 16 (App Router) + React 19 |
| Styling | Tailwind CSS |
| Validation | Zod (at every trust boundary) |
| Persistence | Swappable repository — JSON files (default) · in-memory (tests) · Prisma + PostgreSQL (scaffolded, not yet wired) |
| AI orchestration | In-process orchestrator + registry; optional OpenAI adapter |
| Media backend | WanGP MCP client (mock + live) · ffmpeg (mock + native) |
| Tests | Vitest + Testing Library (unit/integration/component) · Playwright (E2E) |
| Runner | `tsx` (scripts) |
| Packaging | Multi-stage Dockerfile + docker-compose |

---

## Getting started

### Prerequisites

- Node.js 20.9+ (enforced by `engines`; built and verified on Node 24)
- npm 10+

LM Studio is optional and is needed only for live AI planning; demo mode uses the
deterministic agents. If you already run WanGP, you may not need LM Studio at all:
planning can run on WanGP's own language-model engine, using models WanGP has
already downloaded and several times faster on a single consumer GPU — see
[WanGP's engine as the planning model](#wangps-engine-as-the-planning-model).
Otherwise, for live planning, install LM Studio (or another compatible
OpenAI-style local server) and load an instruction-tuned model that can reliably
produce structured JSON. There is no fixed GPU or VRAM minimum: the machine needs
enough combined VRAM/RAM for the chosen model, quantization, and context window.
CPU-only inference can work but may be slow. If LM Studio and WanGP share one GPU,
leave enough headroom for generation or configure the LM Studio unload support
described under [Local LLM](#local-llm-lm-studio-ollama-llamacpp). Planning requests
are written a few scenes at a time, so their size grows only slightly with project length.
A storyboard request carries the project's plans and visual bible (roughly 20–28k tokens),
then the model's reasoning, then about 2k tokens per scene card it writes. With a
4096-token reasoning budget and the default of four cards per request, load the model with
about 48k of context; `STORYBOARD_CARDS_PER_CALL=2` or `3` lowers that and gives each card
more of the reasoning budget. Keep `OPENAI_MAX_TOKENS` around 24000. Keyframe and video
prompt requests are smaller — about 16k at most — so a model used only for those needs far
less. Give a 100-scene project more if the storyboard reports a request rejected for
exceeding the context.

### Install & run

```bash
npm install
npm run dev
# open http://localhost:3200
```

The app boots in **demo mode** with an empty environment — no API keys, no database,
no WanGP server required. Deterministic mock agents and a mocked WanGP client back
every flow.

### Environment

Copy `.env.example` to `.env` and adjust as needed. All integrations default to
off/local:

```bash
STORYFORGE_PERSISTENCE=file          # "file" (default) or "memory"; "prisma" is
                                     # accepted but falls back to file — no
                                     # Prisma repository exists yet
DATABASE_URL=postgresql://storyforge:storyforge@localhost:5432/storyforge
DEFAULT_SEGMENT_SECONDS=20           # the form's starting value; each project
                                     # picks its own between 5 and 20
AI_PLANNING_ENABLED=false            # + OPENAI_API_KEY to enable the LLM path
WANGP_MCP_ENABLED=false              # + WANGP_MCP_URL to reach a live WanGP server
DEEPY_ASSIST_ENABLED=false
ANIMATIC_ASSEMBLY_ENABLED=false
PLATFORM_DERIVATIVES_ENABLED=false
```

Two further flags are implemented but **off pending validation against real
hardware**. All change behaviour that only a live render can judge, so none
is enabled by default:

| Flag | What it does | What it is waiting for |
| --- | --- | --- |
| `MEDIA_PROMPT_COMPOSER_V2` | Rebuilds deterministic prompts around a shared semantic contract | Fixed-seed renders compared per model family (`npm run prompts:preview` shows the diff) |
| `DURABLE_TASKS` | Persists queue state so a restart reconciles instead of losing or resubmitting work | One interrupted live WanGP render resumed by polling |

`H3_NATIVE_PROMPT_FORMAT` is enabled by default. It sends MiniMax H3 the labelled
frame/video alignment, timeline, soundscape and score structure from Wan2GP's
guide; set it to `false` only as a prompt-format rollback.

MiniMax H3 FastH3 Omni and Omni NVFP4 use the **Reference mode** workflow,
including character photographs and reference prompts. Although Omni supports
both FL2VA and Ref2VA, StoryForge treats it as reference-capable H3 and keeps
native first/last-frame inputs when Wan2GP exposes them.

The About page always shows which flags are currently enabled.

---

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start the dev server on **port 3200** |
| `npm run dev:e2e` | Dev server on port 3100 (used by the E2E suite) |
| `npm run build` | Production build (standalone output) |
| `npm run start` | Run the production build on **port 3200** |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint flat config (`eslint .`) |
| `npm test` | Vitest unit + integration + component |
| `npm run test:wangp-llm` | Unit tests of the WanGP LLM server (Python, no GPU needed) |
| `npm run test:e2e` | Playwright E2E (boots its own dev server on 3100) |
| `npm run smoke` | `tsx` full-pipeline smoke (create → storyboard → media → assemble) |
| `npm run storyboard:health` | Report where a project's prompts came from — model, hybrid or fallback — and which scenes carry gate codes |
| `npm run image:ab -- <test>` | Developer tool: render side-by-side image comparisons on WanGP (`negative-pairs`, `steps`, `long-prompt`, `bakeoff`, `native`, `reference`, `handoff`, `profiles`, `token-boundary`) with hand-built settings, appending timings to `<STORYFORGE_DATA_DIR>/image-ab/results.jsonl`. `reference` and `handoff` take `--carried`, `--photo` and `--prompt-file` (a stored end-frame edit prompt for `handoff`, which sends each model the frame the way StoryForge does). Uses the GPU; refuses to start within 3 minutes of another render. `--help` lists the tests, `--dry-run` shows the settings without rendering |
| `npm run prompts:token-audit` | Read-only: count every stored keyframe prompt in exact tokens with the tokenizer at `PROMPT_TOKENIZER_PATH` (or `-- --tokenizer <path>`) and compare with the word estimate, per image model |
| `npm run docs:screenshots` | Recapture the screenshots in this README and `docs/architecture.md` |
| `npm run audit:prod` | Dependency audit, runtime only, fails on high/critical |
| `npm run audit:all` | Dependency audit across the whole graph |
| `npm run prisma:generate` | Generate the Prisma client |
| `npm run prisma:seed` | Idempotent demo seed |

First E2E run downloads the browser: `npx playwright install chromium`.

Scripts that read configuration run under `tsx --env-file-if-exists=.env.local`,
because **`tsx` does not load `.env.local` — only Next does.** Without it a
diagnostic reports the built-in defaults while appearing to report yours, which is
worse than reporting nothing. If you add a script that touches `lib/config.ts`,
add the flag.

The E2E server builds into `.next-e2e`, not `.next`, so it is safe to run the
suite while the app itself is running. They shared a build directory once, and
the consequence was not obvious: `next start` resolves a route's compiled module
the first time something asks for it, so the dev server rewriting `.next`
mid-session left the running app unable to find routes nothing had touched yet.
Media assets were the casualty every time, because nothing requests them until a
render has finished — the app looked fine for hours, then served broken images.

`npm run build` still writes `.next`, so that one does need the app stopped.

### Documentation screenshots

`npm run docs:screenshots -- --project <projectId>` photographs a running app and
writes `public/screenshots`. Point it at a project that has been taken all the way
through — canvas, storyboard, media, assembly — because the screenshots are of its
work: a half-finished project photographs empty cards and dead players.

It needs the real app (`npm start` or `npm run dev` on 3200), not the E2E server,
which runs in demo mode against an empty in-memory store. Videos are seeked a
little way in before the shutter, since a `<video>` that has never played paints
nothing and every clip would otherwise be a black rectangle.

### Ports

| Purpose | Port |
|---|---|
| App (dev &amp; production) | **3200** |
| E2E test server | 3100 |
| WanGP LLM server (`WANGP_LLM_URL`, loopback) | 7868 |
| PostgreSQL (docker-compose) | 5432 |

To use a different port for a one-off run, invoke Next directly:
`npx next dev -p 4000` (or `npx next start -p 4000`). To change it permanently,
edit the `dev` / `start` scripts in `package.json`, the `EXPOSE`/`PORT`/healthcheck
values in the `Dockerfile`, and the port mapping in `docker-compose.yml`.

---

## Typical workflow

1. **New Project** — enter a concept, duration, style, tone, and toggles.
   Optionally attach reference images (with the concept left empty, **Write
   from images** drafts one from them), and name the **climax** your story builds
   to and how many scenes follow it — otherwise the Story Architect decides. Tick
   **List the facts the film must keep** and the project opens on the Agentic
   Canvas with your [concept requirements](#concept-requirements) ready to review and
   approve.

   ![The new project form: concept, duration, style, tone and generation toggles](public/screenshots/new-project.png)

2. **Variant Review** — generate 3 directions and select one (optional). Choosing a
   different one after the story arc is written replans the arc the next time the
   storyboard is generated, unless you have edited its beats.
3. **Storyboard** — generate the brief, visual bible, and scene cards.
   References are read automatically if they have not been already.
4. **Agentic Canvas** — approve the concept requirements, run World Builder /
   Director / Cinematographer / Art Director / Audio Director; view artifacts,
   status, and decision history. The Story Architect plans around the World
   Bible's rules, so an arc written before the World Bible needs regenerating to
   use them.

   ![The agentic canvas: one card per agent showing its plan, the model that wrote it, and a decision history of the whole run](public/screenshots/agentic-canvas.png)

5. **Generation Console** — inspect WanGP models and job status.

   ![The generation console: resolved WanGP models, job status and queue state](public/screenshots/generation-console.png)

6. Per scene — **Generate media** (start/end frame + the scene's clip), run **QC** or a
   **Scene check** on the scenes you are unsure of, and **Approve**.
7. **Assembly** — trim the held beats at the ends of clips, assemble a rough cut and
   export the package.

   ![Assembly: approval state, the assembled rough cut, its source clips and the export package](public/screenshots/assembly.png)

> Screenshots are captured from a real finished project with
> `npm run docs:screenshots -- --project <projectId>`, against a locally running
> app. See [Scripts](#scripts).

---

## Project structure

```
app/                    # Next.js routes (UI pages + API route handlers)
components/             # UI grouped by surface (shell, intake, storyboard, ...)
lib/
  config.ts             # Centralized feature flags + env
  types.ts              # Union-type enums (single source of truth)
  schemas/              # Zod schemas (intake, storyboard, canvas, audio, wangp, ...)
  agents/               # Orchestrator, registry, agents, mock builders, LLM adapter
  services/             # Business logic (project, wangp, media, assembly)
  wangp/                # WanGP MCP client interface + mock + model router + settings
  media/                # ffmpeg builders/runner + final-cut assembly
  deepy/                # Deepy assist
  db/                   # Repository interface + in-memory store
  telemetry/            # Structured JSON logging
prisma/                 # schema.prisma + seed
scripts/                # smoke script
wangp-llm-server/       # Python sidecar: WanGP's LLM engine behind an OpenAI-compatible API
tests/                  # Vitest suites
e2e/                    # Playwright specs
public/screenshots/     # Screenshots used by this README, docs/, and the Help page
docs/                   # Architecture, specs and reference notes
Dockerfile, docker-compose.yml
```

See [architecture.md](docs/architecture.md) — the single architecture reference,
covering the agent roster and interconnections, where planning runs (LM Studio or
WanGP's engine), prompt precedence, LoRA and
character-identity conditioning, the face-swap pipeline, the continuity seam, the
data model, the API surface, and the flag/mock strategy.

---

## Docker

```bash
docker compose up --build
# app on http://localhost:3200, PostgreSQL on 5432
```

The image is a multi-stage build producing a self-contained Next.js standalone
server with a `/api/health` healthcheck. It defaults to in-memory demo mode; set
`STORYFORGE_PERSISTENCE=prisma` to use the bundled Postgres service.

Both services publish to `127.0.0.1` only. Without that prefix Docker opens the
port on every interface *and* bypasses the host firewall while doing it. The
container itself binds `0.0.0.0`, which is its own network namespace — the
boundary is the publish address. To reach the container from another device, add
that hostname to `STORYFORGE_ALLOWED_HOSTS` and change the publish address
deliberately.

---

## Testing & quality

Testing is a first-class part of every build phase. Quality gates:

```bash
npm run typecheck && npm run lint && npm test && npm run test:e2e && npm run smoke
```

- Every external dependency has a deterministic mock injected via dependency
  injection — no test needs cloud credentials or a running WanGP server.
- `/api/health` returns `200 ok`.

---

## Security

### Dependency audit policy

```bash
npm run audit:prod   # runtime dependencies only — must stay clean
npm run audit:all    # whole graph, including build and test tooling
```

- **`npm run audit:prod` must pass.** It audits runtime dependencies only and
  exits non-zero on any high or critical advisory. Treat a failure as a release
  blocker, not a warning.
- **`npm run audit:all` is expected to pass too**, and does today, but a build or
  test-only advisory is a lower priority than a runtime one — a vulnerable test
  runner is not reachable by a request.
- Run both after any dependency change and before cutting a release.

### Fixing an advisory

1. Prefer upgrading the direct dependency to the fixed version.
2. If the vulnerable package is transitive, check whether its parent already
   allows the fixed range. Several do, and npm simply picked the lowest
   satisfying version — an `overrides` entry then resolves it properly rather
   than needing an exception. The `overrides` block in `package.json` exists for
   exactly this and every entry is compatible with what its parent declares.
3. Only if neither works, record an exception with the advisory ID, why the code
   path is unreachable, the mitigation, an owner and an expiry date.
4. **Do not run `npm audit fix --force`.** It performs unreviewed major upgrades
   across the graph. Stage upgrades by blast radius instead — tooling first,
   framework last — and validate the gates after each group.

### Deployment

The app is built to run on a machine you control. Two settings define where it
listens and which requests it will honour.

| Variable | Default | Purpose |
| --- | --- | --- |
| `STORYFORGE_BIND_HOST` | `127.0.0.1` | The interface to listen on |
| `STORYFORGE_ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | `Host` values the app answers to |

Out of the box the app serves your workstation only. Left unset, Next would bind
every interface, including whatever LAN you happen to be attached to.

**Reaching it from a phone over Tailscale.** `-H` takes one address, so there is
a trade-off to make deliberately:

*Tailnet only* — the desktop must then use the tailnet name too, because binding
to one interface stops `localhost` being served:

```env
STORYFORGE_BIND_HOST=100.64.0.10               # this machine's tailnet address
STORYFORGE_ALLOWED_HOSTS=box.tailnet.ts.net
```

*Loopback and tailnet together* — the only way to have both, since Next cannot
bind two specific addresses. The allowlist is doing the work here, so name the
hosts exactly:

```env
STORYFORGE_BIND_HOST=0.0.0.0
STORYFORGE_ALLOWED_HOSTS=localhost,127.0.0.1,box.tailnet.ts.net
```

With `0.0.0.0` the socket is open on your LAN as well, and a request arriving
there is refused by the `Host` check rather than by the network. That is a
weaker boundary than the first option — prefer it only if you need both, and
keep a host firewall in front. Allowlist entries match with and without the
port. The app **refuses to start** if you bind wider than loopback without
naming the allowlist, so the unsafe combination is a startup error rather than
something discovered later by whoever finds the open port.

**What this does and does not do:**

- The `Host` allowlist blocks **DNS rebinding** — a hostile domain re-resolving
  to `127.0.0.1`, which the browser then treats as same-origin, so CORS stops
  applying and the `Host` header is all that still gives it away.
- Cross-site `POST`/`PUT`/`PATCH`/`DELETE` requests are refused. This matters
  even on pure localhost: a cross-origin HTML form POST needs no CORS preflight,
  and several routes here take no request body at all, so any page you visit
  could otherwise trigger generation or unload your planning model.
- Requests carrying neither `Sec-Fetch-Site` nor `Origin` are allowed, which is
  how `npm run smoke` and the `wangp:*` scripts keep working. They are not
  browsers, and this guards against your browser being used against the app.
- There is **no login**, deliberately. Tailscale ACLs decide which devices may
  connect; these settings decide which requests are honoured once they do.
- There is **no rate limiting** and **no content moderation** anywhere.

> **Exposing the app publicly — Tailscale Funnel, a public reverse proxy, port
> forwarding — is out of scope for this design and needs real authentication
> first.** See `docs/build-specs/SPEC-007-network-trust-boundary.md`.

- Secrets live in `.env.local`, which is gitignored. Nothing is logged from it —
  telemetry records event names and IDs, never prompts or credentials.
- API responses that reflect mutable state send `Cache-Control: no-store`, so a
  browser cannot serve stale project state after a change.

---

## Prompt crafting

Every WanGP prompt is built from the scene's own content — visual description,
action, story beat, camera move, and dialogue. Dialogue is quoted inline in the
prose (`Lead says, "..."`), which is the format LTX-2 expects and how spoken
audio reaches the clip; nothing is synthesized separately.

Every scene has a **dialogue mode**. A **Full** scene talks through most of the
clip: **34-42 words for 20 seconds**, with a **30-word estimated minimum** and a
50-word capacity, which leaves room for pauses between turns so the last line is
not clipped. A **Brief** scene has a short line or exchange (about 6-18 words for
20 seconds, at most 23) and is never asked to pad it. A **Silent** scene has
none. Targets scale with the scene's final duration, including a trimmed last
scene; a voice-over takes its share of the clip first, and stage directions such
as "(whispers)" do not count as speech. Characters continue their physical task
while speaking; the conversation is not a separate pause after the action. Someone whose mouth
is busy, drinking or kissing for example, speaks just before or just after instead.

The Storyboard Agent chooses each scene's mode and a one-line **dialogue intent**
from the beat (and the Director's scene intent, when there is one) and drafts the
lines. The **Dialogue Writer** then develops any speaking scene whose draft is
empty, the wrong length for its mode, or given to someone not in the shot: one
scene per call, in scene order, with the previous scene's finished lines and the
next scene's beat, so a conversation carries across the cut without repeating or
racing ahead. It may give lines to anyone visible in the scene, is told exactly
why a rejected attempt fell short, and gets three attempts; if none fits, it keeps
the closest usable attempt rather than the short draft. It may turn a Full scene
into a Brief or Silent one when the action leaves no room to talk, but never the
other way. Scenes still out of range keep nonblocking warnings in the scene editor
and video-prompt panel. These checks estimate speech at 2.5 words per second; they
do not measure the rendered audio. A project created with **Dialogue** unchecked is
silent throughout.

With **Dialogue** ticked, a new project also has a **Dialogue depth** (editable
later in the project's Settings, for the next storyboard generation). **Auto** is
the behaviour above. **Full** or **Brief** holds every scene with someone on screen
to that mode — the storyboard is told so, and the Dialogue Writer neither scales a
scene down nor leaves one silent unless nobody is in it. With **Full**, the writer
also rewrites drafts that only clear the minimum, so every speaking scene is
written toward its target during the build instead of needing a later pass.

Existing saved storyboards are unchanged. To lengthen or rethink what a scene
says without touching its keyframes, use **Rewrite dialogue** on its scene card, or
**Rewrite dialogue for selected scenes** on the storyboard (which can also **Fill
short speaking scenes**), optionally updating the video prompts too. Rewriting
video prompts alone preserves the existing script rather than expanding it.

Deterministic builders always produce a complete prompt. When `AI_PLANNING_ENABLED`
is set, an LLM refines each artifact and falls back to the builder on any failure.

### Composition before embellishment

Image prompts put brief framing first, then who is where, the visible pose and
the essential contact or object relationship. Video prompts start with what
changes from the accepted opening frame; their writer receives both keyframe
prompts, including the preceding end frame when the opening is inherited.
Each important constraint is stated once in plain, positive language. The writers
are told to check roles, hand/object ownership, compatible poses and physical
layout before answering; this is guidance, not a guarantee of model adherence.

The generated-image ceilings are **120 words**, or **140 for Qwen**. Video visual
prose scales with duration up to **90 words for Wan**, **160 for LTX**, and
**140 for other families including H3**. These are ceilings, not length targets.
Attributed dialogue is additional and stays verbatim. Length acceptance includes
automatic appearance/continuity suffixes. An oversized model answer gets one
rewrite attempt; an answer that still fails uses the deterministic builder and
records a degraded execution rather than silently cutting constraints or speech.
The builder preserves essential scene text even when it cannot fit the ceiling;
it cannot semantically repair a contradictory scene card.

Fallback clips omit repeated appearance, look and raw planning blocks. Plans
still inform the scene cards, framing and lighting; complete plans remain inputs
to the AI writers rather than text pasted onto every render. Stills keep their
identity and wardrobe information, omitting duplicate inline descriptions where
recognised. The optional `MEDIA_PROMPT_COMPOSER_V2` path also puts physical frame
state before secondary detail and reserves critical sentences before trimming
optional clauses.

Saved prompts, hand edits and running generation jobs are not migrated. Rewrite
the desired image/video passes to apply this policy, then regenerate the affected
keyframes and clips when ready. No Wan2GP setting or server change is required.

### Written for the model that renders it

The image and video families disagree about what a good prompt is, so the prompt
agents are told which one they are writing for. For keyframes, that is the model the
frames will actually render on — the project's pin, or the model StoryForgeAI switches
to when the pin cannot take the reference photos the project sends — asked of WanGP
when the prompts are written, and read from the pin's name when WanGP is not running.
With no pin, no family guidance is given, because a prompt written for one model and
rendered by another is worse than a neutral one; the prompts are still kept within
what the model chosen for them reads.

- **FLUX** (FLUX.1 and FLUX.2) prompts write exclusions as the thing to render instead,
  with one short lighting clause, since the model may not receive a negative prompt. At
  render, the distilled checkpoints (FLUX.2 Klein, FLUX 3 Klein) still take them that
  way; the Base checkpoints sample with guidance and also receive them as a negative
  prompt, which they act on strongly.
- **FLUX 3** is written as one complete scene caption that names the kind of picture
  first ("A horizontal cinematic photograph, medium shot at eye level, of …"), then the
  subject, the background, and light by its source and effect, saying where each person
  is when there are several — and never with a line starting `#`, which its text encoder
  skips; a stray heading marker is removed at render so its words still reach the model.
- **Qwen** is literal about structure: lettering is quoted exactly, and material
  detail is used only when it matters to the scene. **Qwen Image 2.1** follows its
  makers' own order: the kind of picture and its framing, the background, the frame from
  left to right, the lighting, then one sentence on the composition. Quoted text is kept
  short, since longer lettering renders unreliably, and a scene without any does not
  mention it.
- **MiniMax H3 Image** reads a long prompt to its end, so it is written as one complete
  paragraph that opens with what the image is ("The image is a horizontal cinematic
  photograph, a medium shot at eye level, of …") and places every subject, with lettering
  quoted. When nothing in the scene could carry lettering, the job ends by saying the
  image contains no text, as MiniMax advises.
- On those three, a prompt that does not open with the kind of picture — one you typed,
  or one written for another model — has it added as the keyframe is rendered, from the
  project's style and shape. The saved prompt is not changed.
- **Z-Image**, **Ideogram** and **HiDream** each get their WanGP prompt guidance:
  Z-Image puts the essentials first because it reads only 512 tokens; Ideogram follows
  its trained caption order (the whole image, its style, the background, then each
  element) in plain prose; HiDream names the most important requirements first.
- **Krea 2** is written as one natural-language description of the visible result:
  attributes tied to their subject, light by source and direction, quoted lettering,
  and no quality tags or weighting syntax. The project style follows the framing.
  Turbo ignores negative prompts, so its exclusions are folded in as the thing to
  render instead; RAW and RAW Edit sample with guidance (CFG above 0) and receive
  theirs directly. Each person's action and point of contact is written before their
  appearance so the important part comes early.
- **Every keyframe prompt is kept within what its model reads.** Krea 2, FLUX.2,
  FLUX.1, Z-Image and Ming read about the first 507 tokens of a prompt (roughly 370
  words) and silently drop the rest, so their image prompts are held to 350 words by
  default, whatever the other prompt length settings allow — set **Short-context image
  models** under Settings → Prompt length limits to try longer ones anyway. Qwen-Image
  20B reads about 1,000 tokens (a 700-word ceiling); FLUX 3, Qwen Image 2.1, Fibo,
  Ideogram and H3 Image read long prompts and have no ceiling of their own. The limit
  covers the whole finished prompt, including the cast and wardrobe lines added after
  the agent writes it; when the text added to repair a frame is what pushes it over,
  that is trimmed first, then clothing the prompt already states, then lighting. The
  headcount and the sentence describing each person are always kept. A keyframe that
  shows someone without describing them is flagged **person_undescribed**. One still
  longer than the model that renders it reads — checked at render, after any switch of
  model — is flagged **prompt_too_long** on its scene, because its end would never
  reach the render. With `PROMPT_TOKENIZER_PATH` set,
  that check counts exact tokens on Krea 2, FLUX.2 Klein and Z-Image rather than
  estimating from words. With reference photos, Krea 2 reads
  past that point but follows the extra text only weakly, so there the flag is the
  advisory **prompt_long_with_references** instead.
- **Prompts written for a model that reads longer ones are flagged.** Each scene
  records the model family and the length ceiling its keyframe prompts were written
  under. When the model the project now renders on reads less than some scenes'
  keyframe prompts hold — a storyboard written for Qwen Image 2.1 and rendered on
  Krea 2, say — the storyboard says how many, with **Rewrite keyframe prompts**, which
  rewrites only those scenes' image prompts for the current model.
- **Every image prompt names only what its shot can hold, and what is there rather
  than what is missing.** A close-up that also mentions the lamp above it or the rest
  of the room comes back as a wide shot, and "a mask with no eye holes" comes back
  with eye holes, so the agents are told to describe the light by its effect and a
  feature by what replaces it. Where the model receives a negative prompt (Krea 2 RAW,
  Qwen and others), any "with no …" left in a keyframe is moved there instead of
  being sent in the description.
- **Wan** asks for motion and camera and little else, so its clip prompts are short.
- **LTX** wants one flowing present-tense paragraph, and writes its own soundtrack
  from that prompt, so ambience and dialogue belong in it.
- **H3** keeps its native reference/anchor and audio formatting, but no longer
  requires a minimum word count. Reference photos define facial identity;
  anchored frames or continued video define pose and clothing, so library
  descriptions cannot overwrite those established states. In reference mode a
  speaking character's voice sample is bound as `<Audio N>` beside their lines.

### Five rules that decide whether a shot comes out right

These are the ones worth knowing before writing a character, because the app can
only compensate so far.

**Keep descriptions short, and keep the people in a shot roughly equal.** An image
model divides its attention by how much is written about each person. A character
described at four times the length of everyone else gets rendered twice while
somebody else is dropped from the frame. Render prompts trim each person to a
share of a fixed budget — generous for a two-hander, terse for a crowd — and the
trim cuts at a sentence boundary, so put the identifying details first.

**Say what is there, never what is absent.** A text encoder has no operator for
"no": it embeds the phrase whole and the noun does the work by accident. "No sharp
edges" draws sharp edges. A robot described as having no mouth renders with one.
Absent garments are rewritten to bare skin for you where nothing else covers that
part of the body — "black trousers, no shirt" becomes a bare chest, while "only a
bikini, no shirt" simply drops the absence, because the bikini top already says what
covers her. Anything still phrased as an absence is copied into the negative prompt
where a sampler can act on it — but writing it positively in the first place is more
reliable. The wardrobe appended to a render prompt states garments only: hair, skin
and similar body detail in a stored outfit is left to the character's description,
so the appended text stays within the prompt's word budget.

**A negative prompt has no addressee.** "Dark skin for <character name>" aims
nothing at that character; the sampler sees "dark skin" and steers the whole frame
away from it,
including the character who is supposed to have it. Terms written that way are
dropped from any shot holding more than one person.

**Stage everyone in a shot at the same height.** At 16:9 a standing figure and
seated figures cannot share a keyframe with every head in view. The model anchors
the framing on whoever dominates and crops the outlier at the neck — and a head
missing from a frame the next scene inherits is a person deleted from that scene,
wardrobe and all. Neither a lower camera nor a wider shot size fixed it under
test; seating everyone did. Sit the odd one down, or choose a wide or full shot
that can hold them head to foot. The prompt panel warns when a frame stages mixed
heights in a shot too tight for them.

**Hold the act in a keyframe.** The video model animates toward the end frame, and
with carried continuity that frame also opens the next scene. An act that starts
and finishes inside one segment, such as a hand reaching out and then letting go,
is in neither keyframe, so the clip has to invent it. The Storyboard Artist ends a
card on its key physical act held at its clearest moment (the handshake still
clasped, the hand still on what it holds) and lets the release begin the next card. The
image prompt writer's end frame shows that moment with the contact in view, not
the moment after it.

Wardrobe is bound into the sentence describing the person who wears it rather than
stated afterwards, for the same reason: an outfit on its own is an attribute with
nothing holding it to a body, and on a crowded shot it lands on whoever can wear
it.

Because the model is only known for certain at render time — a pin can be missing
and fall through to the router — the exclusion is routed again on the way out. If
the resolved model cannot use a negative prompt, its terms are folded into the
positive prompt rather than dropped. On a WanGP that publishes its model
definitions (Wan2GP 21.33), a keyframe's routing comes from the model's own
settings and the Guidance (CFG) the job runs at: a negative prompt only acts with
guidance on (CFG above 1, or above 0 on Krea 2) or NAG above 1. Measured: Qwen
Image 2.1 Turbo (CFG 1) and Z-Image Turbo (guidance-free) render identically with
and without a negative, so theirs are folded; FLUX.2 Klein Base at CFG 4 acts on
one strongly, so it receives it. A CFG set per model under **Denoising steps**
moves a model between the two. Clips, and keyframes on MCP v1, are routed by
model family as before. Every keyframe logs its CFG, where it came from, and
whether its exclusions were sent, folded or lost (`wangp.image_settings.resolved`).

### Negative prompts are term lists

A negative prompt is a weighted list of things to steer away from, not a sentence.
The text encoder has no operator for "no", so `no watermarks` embeds the whole
phrase and the negation does nothing while the noun does the work by accident.
Prompts are stored as plain term lists — `watermark, distorted anatomy, low
quality` — and character negative terms are stripped the same way. Projects written
before this can be repaired in place from the Storyboard screen.

### Mature content

For adult-rated projects, the planning and prompt agents receive the audience
rating and tone directly, so they write direct descriptions an image model can
render rather than euphemisms. The app applies no content filtering of its own,
and some planning models or WanGP checkpoints may refuse or soften such prompts.
You are responsible for using lawful content and for the licence and
acceptable-use terms of every model you run.

### One take or an edit

A segment boundary exists because the video model renders only so much footage at a
time — up to about twenty seconds, which is why that is the ceiling on the project's
clip length. It is a **technical join, not a cut** — and the planning agents are told
which, from the project's scene-continuity setting.

On the continuing modes (`reuse_end_frame`, `continue_video`) the Cinematographer
holds the shot size, lens and camera height across boundaries and takes its
variety from movement instead — push-in, pull-out, orbit, arc, pan, tilt,
tracking. A push-in that ends tight is how the piece reaches a close-up; cutting
to one is not on the table. The Storyboard and Image Prompt agents get the
matching rule, and the Image Prompt Agent is handed the previous scene's
end-frame prompt so it can describe that same frame rather than opening a new
one.

On `cut`, the Cinematographer is told the opposite: vary shot sizes deliberately,
because contrast between framings is what signals which moments matter in an
edit. **To cut inside a continuous piece, say so in the concept text.**

Rendering enforces this independently. If a scene does cut to a different shot
size, or its transition names a cut, dissolve, fade or wipe, it renders its own
start frame even on a continuing mode. Without that rule the scene's start-frame
prompt was never sent to the image model at all — the clip opened on the previous
framing while its own prompt argued for a different one. When a frame *is*
inherited the scene card says so, since the Prompts panel would otherwise show a
start-frame prompt that had no effect on the image.

### Local LLM (LM Studio, Ollama, llama.cpp)
```
AI_PLANNING_ENABLED=true
OPENAI_BASE_URL=http://127.0.0.1:1234/v1
OPENAI_MODEL=<model id from the server>
OPENAI_API_KEY=lm-studio
```

**Settings → AI planning models** lets you choose the text model without editing
`.env.local` or restarting StoryForgeAI. **Planning model** is the default for every
stage; leave it on *Use environment default* to follow `OPENAI_MODEL` (or `gpt-4o-mini`
if unset). Three more dropdowns pick a different model for one stage — *Story and
storyboard* (brief, story arc, visual bible, scene cards), *Creative plans* (world bible,
director, cinematographer, art direction) and *Prompt writing* (image and video prompts
and the prompt tools); a stage left on *Same as planning model* follows it. For example,
a larger model for the story and a smaller one for the many short prompt calls. LM Studio
loads each model as its stage begins, which costs time and VRAM, so a split is worth it
only when the difference in quality is.

Every dropdown lists the text models LM Studio reports (when it is reachable) and a few
presets (Gemma 4 26B balanced MTP, Qwen 3.5 9B aggressive, Qwen 3.8 9B NVFP4 in Q4_K_M
and Q8_0, Huihui Qwen 3.8 27B abliterated, Qwen 3.8 27B Heretic Ara 16 GB MTP). Nothing is
hard-coded as a limit: choose *Other model id…* to type one that is not listed, such as a
model released after this version, and a saved id that is in neither list is shown that
way. Ids may contain letters, digits and `. _ @ : / + -` and may not start with a dash.
The choices are saved in
`<STORYFORGE_DATA_DIR>/library/planning-model-settings.json` and apply to future text
planning calls in every project, including subsequent calls in a running batch. Saving
does not install or load weights, and existing artifacts and in-flight requests are not
changed. The storyboard's **Load for planning** button loads the planning model, not a
stage's. `AI_PLANNING_ENABLED` still controls live planning. Environment defaults are
read at startup, so changing the environment itself still requires a restart.

**Vision model**, in the same section, picks the model that is sent images: reference
images (the Concept Reader, **Expand with AI** and **Write from images**), keyframes
for QC, and Deep scene checks. Leave it on *Use environment default* to follow
`OPENAI_VISION_MODEL`. Its list shows only the models LM Studio marks as
vision-capable, and if the model in use — saved or from the environment — is not on
the server, the section says so. That is the usual cause of LM Studio answering "No
models loaded" to an image request: the id names a model it does not have. When the
vision model differs from the planning model, reference images are described by the
vision model and the story is written by the planning model.

**Settings → Prompt length limits** sets the word ceilings for the prompts the
planner writes, for every project, saved in
`<STORYFORGE_DATA_DIR>/library/prompt-budget-settings.json` and applied to prompts
written from then on. Limits are in words, not tokens. The image ceiling for one
person is the model's default (120, or 140 for Qwen) unless you set it, grows by
*extra words per additional person* for each further person in the frame (20 by
default, so 140 for two and 160 for three), and never exceeds the maximum (200 by
default). It counts the style, cast and wardrobe text StoryForgeAI appends after
the model's answer. The video limit, when set, replaces each model's own
length formula for every clip length; spoken dialogue is not counted against it.
A prompt over the image ceiling is shortened by removing optional sentences rather than replaced.
The maximum is a cap, not the allowance for every scene: with a 200-word base,
50 extra words per person and a 500-word maximum, three people get 300 words.
Supporting names and recognized person groups are recovered from the existing
scene cards and visual bible, rather than counting only pinned characters.
The first request reserves room for automatic additions. Trimming protects
people, body positions and contact relationships before optional visual detail;
if those protected details or automatic additions cannot fit, the prompt is kept
with an unresolved budget warning rather than silently deleting them.
**Short-context image models** is a further ceiling for the models whose text encoder
reads about 512 tokens — Krea 2, FLUX.2, FLUX.1, Z-Image and Ming — and applies while
one of them is the model the project's keyframes render on: empty means 350, about
what they read before they drop the rest of a prompt. (A value saved in the older
**Krea 2 image words** box is read here until you save over it.) The other limits
still apply beneath it, so setting it to 600 lets them decide alone; setting it lower
makes those prompts shorter still. Qwen-Image 20B is held under 700 words, which the
limits above never reach, and the long-context models (FLUX 3, Qwen Image 2.1, Fibo,
Ideogram, H3 Image) only by the limits above.

With `PROMPT_TOKENIZER_PATH` set (see `.env.example`), the **prompt_too_long** check
on Krea 2, FLUX.2 Klein and Z-Image counts tokens exactly with the tokenizer those
models share, instead of estimating from words: a prompt is flagged when it is longer
than the model reads (507 tokens on Krea 2, 509 on FLUX.2 Klein and Z-Image), whatever
its word count. The token counts in a keyframe's render details are exact on those
models too, and are marked ~ wherever they are estimated. Budgets, these limits and
the Storyboard's length notice stay in words. Unset, everything estimates from words
as before.

To apply prompt-writing fixes to an existing project, restart the app and use
**Rewrite all image prompts**. This reuses the scene cards, visual bible and
creative plans; it does not require rerunning the Agentic Canvas. Correct a card
first if its people or action are wrong. For video projects, rewrite video prompts
afterward so they connect the corrected keyframes. Existing rendered images and
clips are unchanged until re-rendered. Count and explicit pose/owned-limb checks
are text safeguards, not a complete anatomy or physics validator.

Use an instruction-tuned model with enough context for the project and support for
structured output. StoryForgeAI defaults to a 12,000-token completion budget and a
240-second timeout; smaller/slower models may need the corresponding
`OPENAI_MAX_TOKENS` and `OPENAI_TIMEOUT_MS` settings adjusted. For adult-rated
projects, the loaded model must be willing to follow mature-content instructions.

For a thinking model in LM Studio, set a **Reasoning Budget** and also a **Reasoning
Budget Message** in the model's load settings — something like `... I've reasoned
enough. Now I'll write the final JSON answer.` Without the message the budget cuts
reasoning off mid-word, and some models answer that by starting to reason again, which
can run a request until the context is full. About 4096 tokens suits the storyboard and
about 3072 the keyframe and video prompts; a larger budget made these prompts slower
without making them better. Before the storyboard's batches, StoryForgeAI sends the
material they all share once with a one-token answer, so LM Studio can reuse it for every
batch instead of reading it again (`OPENAI_PRIME_PROMPT_CACHE`, on by default for a local
server).

The response format is negotiated at runtime down a ladder — `json_schema`,
then `json_object`, then plain text — and a rung is abandoned only when the
server actually rejects it. Whether a given schema can be expressed as JSON
Schema is decided per call, so one unconvertible schema no longer demotes every
later agent. LM Studio accepts `json_schema` or `text` and refuses
`json_object`, which the ladder discovers once per model and then skips.
Negotiated format failures are kept per model, so switching to another model
does not inherit the previous model's limitations.

Every failure is logged as `agent.llm.failed` with a reason — `format_unsupported`,
`schema_mismatch`, `unparseable_json`, `request_failed`. **Watch for these.**
A silent fallback to the deterministic builder looks like success but means the
LLM contributed nothing — and because a built storyboard is schema-valid and
complete, the Storyboard screen shows an amber banner naming the reason rather
than leaving it to the log.

**Fibo 2.0:** new or rewritten image prompts are saved as reviewable VGL JSON.
Dev supports generation and editing; Edit Turbo requires a source image and uses
four steps. Both use native sizes near one megapixel rather than treating the
High preset as a reason to render far above the trained size. See the
[Fibo prompting guide](docs/fibo-prompting.md) for conversion, reference ordering,
negative conditioning, reproducibility limits and verified sources.

WanGP's own `prompt_enhancer` is explicitly disabled on every request. Several
models ship with it on (LTX-2 22B defaults to `"T"`), and it would rewrite the
crafted prompt with a local model that knows nothing about the visual bible or
scene continuity.

**Planning calls are serialized against a local server.** LM Studio and its peers
serve one request at a time, so overlapping structured-output calls are slower at
best and exhaust VRAM at worst — and a storyboard issues `4 + 2N` of them. Every
call goes through one chain whenever `OPENAI_BASE_URL` is set or WanGP's engine is
enabled, which also covers the Agentic Canvas firing several agents and a second
browser tab. Hosted APIs have no such limit and are left to run in parallel.

### WanGP's engine as the planning model

WanGP runs its own language models — the ones behind Deepy and its prompt
enhancer — on a harness built for one consumer GPU: the experts a mixture-of-experts
model actually uses stay in VRAM, the rest stream from pinned RAM, on kernels
written for the model. Measured on an RTX 5070 Ti (16 GB) with Qwen4 35B-A3B
IQ4_XS, it wrote about 140–170 tokens a second against LM Studio's 35 (about 70
after tuning LM Studio's offload settings), and read long prompts five to six times
faster. WanGP has no API for it, so `wangp-llm-server/` puts an OpenAI-compatible
one in front of it.

It also simplifies the setup. WanGP is already required for rendering, so this
path needs **no separate LM Studio install**, and it runs the weights WanGP has
already downloaded for Deepy and its prompt enhancer instead of a **second copy of
a 20–30 GB model** in LM Studio's own library. The trade-off is that it follows
WanGP's internal code rather than a published API, so a WanGP update can break it
until `wangp-llm-server/engine.py` is adjusted; switching **Planning engine** back
to LM Studio is the fallback. How it is built is described in
[architecture.md §3.5a](docs/architecture.md#35a-where-planning-runs-an-openai-compatible-server-or-wangps-engine).

```
AI_PLANNING_ENABLED=true
WANGP_LLM_ENABLED=true
# Optional; these are the defaults:
WANGP_LLM_APP_DIR=C:\pinokio\api\wan.git\app   # WanGP's folder with wgp.py
WANGP_LLM_ENGINE=qwen4_35b_a3b                   # or qwen38_27b, inkling2_mini, ...; "wangp" follows WanGP
WANGP_LLM_QUANTIZATION=gguf_iq4_xs               # empty uses WanGP's prompt_enhancer_quantization
WANGP_LLM_URL=http://127.0.0.1:7868
```

Then pick **WanGP engine** under **Settings → AI planning models → Planning engine**
(or set `PLANNING_ENGINE=wangp` to make it the default). The model must already be
downloaded — select it once in WanGP under *Configuration → Deepy / Prompt
Enhancer*, or the first load downloads it.

- **Starting and stopping.** StoryForgeAI starts the server with WanGP's own Python
  the first time planning needs it, or when you press **Load for planning**, and
  waits until the model is loaded — about 30 seconds from a warm disk; the first
  answer takes another 20 while CUDA graphs are captured. **Unload to free GPU**,
  and every render, end the process, because only process exit returns everything
  it held (measured: 14.6 GB of VRAM back to the 1.5 GB idle baseline). LM Studio is
  emptied before WanGP's engine loads and the other way round, and both are
  emptied before a render, whichever engine is selected. Once the keyframe checks that
  follow a render are done, the engine is ended too, unless planning work still needs
  it. The server also exits on its own after 20 minutes unused
  (`WANGP_LLM_IDLE_EXIT_SECONDS`).
- **Restarting it.** Stopping StoryForgeAI does *not* stop the engine — it runs in
  its own process so a restart of StoryForgeAI keeps a loaded model. To restart
  it, press **Unload to free GPU** on the Storyboard's planning-model panel, then
  **Load for planning** (or just run any planning step, which starts it). A render
  stops it the same way, after the planning call in progress has finished; the
  engine ends that call cleanly before exiting, and one that still does not exit
  within 30 seconds is killed with its launcher. If it ever looks stuck — the
  speed meter sits on *Waiting for the model…* while the GPU shows busy — end the
  `python.exe` running `wangp_llm_server.py` in Task Manager; the next planning
  call starts a fresh one.
- **One model, for text and images.** Every AI call in StoryForgeAI goes to the
  engine's model while it is selected — story, plans, scene cards, dialogue,
  prompts, feedback, scene checks and QC. The Planning, stage and Vision model
  pickers apply only to LM Studio, so Settings hides them while WanGP's engine is
  selected; your choices are kept and return when you switch back. The model is a
  vision-language model, so while it is selected it is also the vision model: it
  grades keyframes for QC, runs Deep scene checks and reads reference images. An
  image request goes through WanGP's vision path (the one Deepy's visual inspector
  uses), which answers one question per call, decodes greedily and never thinks;
  a request with images takes about 11–13 seconds (measured on a 16 GB card),
  and the next text call about 3 seconds more while the engine rebuilds its
  speculative decoding, which WanGP cannot use on an image prompt.
- **No schema-constrained output.** The engine cannot hold decoding to a JSON
  schema, so it refuses `json_schema` and the format ladder settles on
  `json_object` after one refused call. Answers are still validated against the
  schema. One that cannot be used is asked for again once with thinking off, and
  only then falls back like any other `schema_mismatch`, after the repairs and the
  one retry described under *Builder-written scenes*.
- **No repetition penalty.** WanGP penalises tokens it has already written
  (1.05, when Deepy's repetition penalty is on in WanGP's settings). A JSON answer
  repeats the same quotes, keys and braces hundreds of times, and under that
  penalty the model started writing keys without their quotes partway through a
  scene card. The server turns it off for its own requests only, leaving WanGP's
  setting alone; measured on the same storyboard batches, malformed replies went
  from 1 in 12 to none in 24. Start the server with `--repetition-penalty wangp`
  to apply WanGP's setting instead.
- **Thinking**, chosen under **Settings → AI planning models → Thinking (WanGP
  engine)**: Off, or 1,024 to 8,192 tokens per call (environment default
  `WANGP_LLM_THINKING_BUDGET`, off unless set). Beneath it, **Story and storyboard
  thinking**, **Creative plans thinking** and **Prompt writing thinking** give a
  stage its own budget, or follow the one above. Prompt writing makes two calls
  per scene, so thinking costs most there: at 4,096 tokens each prompt took about
  30 seconds instead of 5 to 10, where the story and plans are fewer, longer calls.
  Like LM Studio's Reasoning Budget:
  when the budget runs out, WanGP tells the model its planning is complete and to
  write the answer, so a call cannot think until it runs out of room. WanGP's own
  words ask for "the finished prompt", and about 1 prompt answer in 15 then came back
  as a bare prompt, or as more thinking, instead of the JSON that was asked for. The
  server asks for the JSON object instead, for its own requests only: none in 96
  test calls since. StoryForgeAI also takes the finished object from an answer that thinks aloud
  first. At 1,024 tokens nearly every prompt runs out. At
  4,096, 9 of 12 image prompts still did and no clip prompts, and an image prompt took
  about 23 seconds instead of 12. The budget
  travels with every request, so a change applies from the next call without
  restarting the engine. Without a budget WanGP would size it itself, at least as
  large as the whole answer. Thinking adds time to every call; the reasoning is
  not part of the answer StoryForgeAI receives. `max_tokens` is capped at
  `WANGP_LLM_MAX_TOKENS` (16384), which with the thinking budget sizes the
  engine's KV cache. Prompt-cache priming is skipped: the engine keeps no prompt
  cache between calls.
- **Live speed.** WanGP's engine runs out of sight, so the tokens-per-second LM
  Studio shows in its own window appears in StoryForgeAI instead: beside
  **Running…** on an Agentic Canvas agent, and beside **Generating…** on the
  Storyboard while any planning work runs. It reads *Warming up the engine…* on the
  first call after loading, *Reading N-token prompt…* until the first token, then
  the live writing speed and tokens written, and between the calls of a run the
  totals of the one that just finished (hover for the prompt-reading speed). It
  polls once a second only while something runs, and shows nothing for LM Studio.
- **It follows WanGP's code, not a published API.** The server loads the engine the
  way `wgp.py` loads its prompt enhancer. If a WanGP update renames something it
  uses, loading fails, the Storyboard panel shows the Python error, and the log at
  `%TEMP%\storyforge-wangp-llm.log` (`WANGP_LLM_LOG`) has the traceback. Run
  `wangp-llm-server\Start-WanGP-LLM-Server.cmd` to watch it load by hand.

The server listens on loopback only, refuses requests whose `Host` is not this
machine, and accepts only `application/json` posts, so a web page cannot drive it.
`npm run test:wangp-llm` runs its unit tests without WanGP or a GPU.

### App-wide system prompts

**Settings → LM Studio system prompts** can add standing instructions to future AI
planning calls, in three separate scopes: **Agentic Canvas** (Variant Explorer,
World Builder, Director, Cinematographer, Art Director), **Storyboard** (Expand
with AI on the New Project form, Intake, Story Architect, Visual Bible, Storyboard
Artist) and **Render prompts** (the
Image and Video Prompt agents). The scopes exist because those workflows want
contradictory instructions: the Storyboard agents are told *not* to write render
prompts, so a scene-graph rule aimed at keyframes makes them answer the wrong
question. All three are required together, and clearing all three returns every
agent to the built-in prompts. Changes apply to future model calls in every
project and never rewrite artifacts that already exist.

StoryForgeAI already sends a `system` message on each OpenAI-compatible inference
request. Its built-in text is also the artifact contract: it names required JSON
fields, continuity rules, and the output shape validated after generation. A
custom prompt is therefore added as the leading creative instruction rather than
replacing that contract. Leaving the settings empty preserves StoryForgeAI's
current request exactly; it does not remove the app's system message in favor of
a separate default configured in LM Studio — a system prompt saved in LM Studio's
own Config Presets governs its chat window and never reaches these calls.
Image requests omit the obsolete stock instruction "Do not restate a supplied
character's appearance. It is appended automatically, and describing someone
twice renders them twice." It contradicts the current inline-appearance rule:
describe each visible person once, with their pose, and append the canonical
appearance only as a fallback. Other custom instructions and saved settings are
unchanged; video prompts still rely on the supplied keyframe for appearance.

Instructions written for the wrong scope degrade output without raising an error,
so Help § 10 covers the four common mistakes — render rules in a planning scope,
describing a character's appearance that the prompt agents already write inline
from the character library, redefining a schema field such as `charactersPresent`,
and writing so much that it crowds the model's context on all ~50 calls of a
24-scene run.

## Default models and LoRAs for new projects

**Settings → Default models & LoRAs** holds the image model, video model, step
counts and LoRA stacks a newly created project starts from. It exists for the
LoRAs: a stack is a dozen deliberate choices, each with a strength and a trigger
word, and rebuilding it for every project is the tax this removes.

Three rules make it safe to change at any time.

**Existing projects are never touched.** The defaults are read once, when a
project is created, and copied onto it. Nothing consults them afterwards, so
editing them cannot re-pin a storyboard part-way through a render.

**An explicit choice still wins.** Precedence is what you chose for this project,
then these defaults, then the `DEFAULT_IMAGE_MODEL` environment pin — oldest and
weakest, since it cannot be changed without a restart.

**A LoRA stack is checked against the model the project actually lands on.** A
catalogue belongs to one model family, so a stack chosen for the default image
model is meaningless on a project pinned to a different one. Anything the new
model does not have is dropped at creation and logged, rather than riding along
as names that resolve to nothing. If WanGP cannot be reached the selection is
carried over untouched — an unreachable server is not evidence that a LoRA is
wrong.

Each project can still be set differently under **Project → Settings**, exactly
as before. The New Project form says in one line what the project will start
with, so it is not a surprise discovered later.

**Step counts are per model.** The image steps box applies to the default image
model chosen above; leave it empty to use that model's recipe as WanGP publishes
it. A count is remembered for its model only, so a preference such as 12 steps
on Krea 2 Turbo follows you into new projects without ever reaching Qwen 2.1,
which keeps its own 40. **Remembered step counts** lists every model with a
count, each with **Remove**. A single count saved before 3.42 becomes an ordinary
entry as the defaults load: under the default image model it was saved with, or,
with none, under the model new projects used when it was saved (Krea 2 Turbo Edit
before 3.46, or `DEFAULT_IMAGE_MODEL`), so it never reaches the new default. A
project saved before 3.42 is brought up to date the same way as it loads: its count
becomes the entry for the model it was pinned to, and a count saved with no pinned
model, which applied to whatever rendered, is dropped and noted in the log. Projects work the same
way: the **Image steps** box under **Denoising steps** shows what *Auto* resolves
to for the model that will render (for example `Auto · 16 (FLUX 3 Klein recipe)`)
and edits that model's count only, with **Reset to recommended** to go back to
the recipe. When an image speed-up profile is chosen for that model (see
[Model selection](#model-selection)), the box shows the profile's count instead,
marked *set by* the profile, and your count is kept for when you turn it off.
Profiles are chosen per project; these defaults do not set one. On a WanGP older
than 21.33, whose defaults may be saved UI state
rather than the recipe, keyframes keep the earlier rule: the model's count when
something is accelerating it, otherwise a floor that scales with quality.

## Concept requirements

The facts your film must keep — who is in it, where it happens, which objects
matter, where people are relative to each other and what happens — listed from
your concept and approved by you. Once approved, every planning agent treats them
as more important than any other plan: the Story Architect, Visual Bible,
Storyboard Artist, World Builder, Director, Cinematographer and Art Director all
receive them and are told that nothing they write may contradict a hard one.

**Finding them.** Tick **List the facts the film must keep** on the New Project form
and the project opens on the Agentic Canvas, which reads your concept straight away.
It is off by default, because reading a long concept can take a local model a couple
of minutes. Or press **Find requirements** in the **Concept requirements** panel there
at any time. It needs a planning model; without one the panel starts empty for you to
fill in by hand. **Your concept as typed**, in the same panel, shows the words the
requirements were drawn from — and, if you accepted an **Expand with AI** suggestion,
the concept as it was saved after it — so you can compare them with what the film
became.

**Every requirement quotes your words.** The reader must cite the words each fact
rests on, and anything whose quotation is not in your concept is discarded before you
see it. Facts drawn from what you typed are listed under **Must keep**. If you
accepted an **Expand with AI** suggestion, facts found only in what the suggestion
added are listed separately and apply only if you **Keep** them. Details the concept
leaves open (**Free to decide**) and things it leaves unclear (**Worth settling**) are
listed too, so neither is mistaken for a requirement. The reader merges facts that
restate each other, says when a state lasts only part of the film ("stays parked until
they drive away"), and keeps two requirements from contradicting each other.

**Settling what the concept leaves open.** Each open item has **Suggest**, which asks
the planning model for two or three ready-made requirements that would settle it, each
with a proposed **Hard** or **Soft**. **Suggest for all** asks for every open item in one
request, which is quicker on a local model and keeps the answers consistent with each
other. Change the strength if you like and press **Use** to add one to **Must keep**,
where you can still edit it; the item then leaves its list. Suggestions never
contradict a requirement, including edits you have not saved yet, and an item a
requirement already settles says which one, so you can simply remove it. **Make
requirement** copies an item into **Must keep** for you to write your own answer.
Suggestions are kept with the project and change nothing until you use one and
approve.

**Nothing applies until you approve.** Edit a statement, mark it hard or soft, remove
it or add your own, then press **Approve**. **How closely the agents follow them**
decides what a soft requirement means: under **Strict** it holds like a hard one,
under **Balanced** it may give way where the story needs it, and under
**Exploratory** it is a preference. A hard requirement holds in every mode.
**Withdraw approval** stops the agents following them without losing the lists.
Saving, finding them again or asking for suggestions waits while a storyboard, crew
run, scene check or media batch is running on the project, because that run would
overwrite the change. Once approved, the panel closes to a one-line summary — counts
and status — so the crew below stays in view; click its title to open or close it,
and the choice is remembered for the project in this browser.

**Changing them replans the story.** The arc records which approved requirements it
was planned for. Approving changed requirements marks it out of date on the Story
Architect card, and generating the storyboard rewrites it first, unless you edited its
beats yourself. Approving the same requirements again, or withdrawing and restoring
them, changes nothing.

**They reach the image and video prompts.** Once the storyboard's cards exist, one
request to the planning model reads them and decides where each requirement applies.
Facts that hold for the whole film — who someone is, where they sit, the place, the
car, what they wear — go to every scene. Something that happens, or a state that
starts or ends at a point, goes only to the scenes that show it, so a closing moment
never reaches the opening shot. Each scene's image and video prompt writers are then
given exactly its requirements and told they outrank the card's wording. The car, the
place and who sits where are sent to every scene even if that reading fails. The
reading is kept with the project and done again only when a card changes or you
approve changed requirements. Where a scene's card has someone seated or a vehicle in
it, the prompt writers also name each seat by its role — the driver's seat, the front
passenger seat — because an image model reads "the right-hand seat" as the right side
of the picture. A scene with no seat or vehicle is never given that rule, so a story
without a car is not handed one.

**Written prompts are checked against them.** After a scene's keyframe prompts are
written, StoryForge checks the parts a word can settle. Where the car is in the
frame, it must be named by what makes it that car (the make or the model, not just
"the car"). The place must be the most specific one the requirement names (the lot,
not only the trail it sits on), except in a close-up. Wherever a seated person is
named, their seat must be named by role, and no sentence may put them in another
seat. A prompt that names a seat as "the right-hand seat" is caught too. A frame that
fails gets the scene's one retry, told exactly which requirements it missed. If the
retry misses them too, a short sentence stating each missing one is added, such as
"The setting is a trailhead parking lot." A frame that puts someone in the wrong
seat is never patched, since it would then state both seats; it is recorded on the
run and shown as a prompt warning. An extreme close-up on a detail is not asked to
name the car or the seat. When a prompt is trimmed to fit its word limit, the first
sentence carrying each requirement is kept. People are not checked by name, because a story
names them its own way, and adding someone to a frame because a nickname is missing
is how a frame ends up with a duplicate. Prompts you edit by hand get the same
check as a warning only, and are never rewritten.

**Scene check and QC read them too.** Once requirements are approved, a Scene
check is handed the ones bound to the scene, told they outrank the card, and
reports a prompt or card that leaves one out or contradicts it under a separate
**concept** category. Its quick rules report the same written-prompt check as
above, and **Fix** on a missing car, place or seat adds the sentence that states
it, ahead of the appended cast and wardrobe text, without a model call. A frame
review looks for a frame that visibly contradicts one. QC's verdict after a batch
is given them too, and **Refine with feedback** keeps them unless your feedback
asks to change one. A project without approved requirements is checked exactly as
before, and its existing Scene check results stay current.

**What they do not do yet.** Events, states and anything not settled by naming
something are not checked in the written prompt by a rule. Rendered keyframes are
checked against the requirements once they have rendered where [Check keyframes after
they render](#scene-check) is on — by default for a project with approved requirements —
but nothing checks a rendered clip against them. A correct prompt can still render
someone in the wrong seat; the keyframe check is what catches it.

## Concept images

A project can hold up to six images that describe the piece rather than a
character in it. They live under **Project → Settings → Concept images**, and are
entirely optional: the typed concept leads, and a project with no images behaves
exactly as it does today.

Each image carries the kind it was uploaded as, and the kind decides what it may
do.

### Reference images

Pictures from outside the project whose look you want — a set, a palette, a
jacket, a quality of light. The Concept Reader writes a single description of
setting, lighting, mood, subjects, wardrobe, palette and details, and the
planning agents read that. The images themselves never reach the image
generator.

The Intake Producer, Visual Bible, World Builder, Art Director and Variant
Explorer all receive it. The Storyboard Artist does not — not an oversight: it
already carries the longest prompt in the app, and it reads the Visual Bible, so
the look reaches it there rather than as another directive competing for
attention.

**What a reference cannot do is change the story.** The reading records setting,
lighting, palette, wardrobe and mood, and has no field for an event — the
Concept Reader is explicitly forbidden from guessing at what happens. So a
reference steers how the film looks, not what occurs in it. The one place that
is not true is **Expand with AI** (and its **Write from images** mode), below.

**There is no order to remember.** Generating a storyboard, exploring directions,
or running any canvas agent reads the references first if they have not been read
or the images have changed since. Currency is decided by which files a reading
came from, not by a timestamp, so adding or removing an image invalidates it
exactly when it should. The settings panel says which state you are in — unread,
out of date, or read from exactly these files.

You can also add references on the New Project form. They are uploaded once the
project exists, since the upload is keyed by project id.

**Expand with AI keeps the people as you described them.** A skin tone or ethnicity
your concept gives someone — "two Black robbers" — is quoted to the model as
something to keep. An expansion that drops it is asked for once more, and if the
trait is still missing it is put back beside your own word for those people. Where
you only wrote "man" or "woman", which does not say who in the expansion is meant,
the status line tells you instead of guessing.

**Your own wording is kept.** Accepting a suggestion replaces the text in the concept
box, but the project also records what you had typed before the first suggestion you
accepted — or that you typed nothing, for a concept written from images — so your
words can always be told apart from what the suggestion added.

### Letting a picture shape the story

**Expand with AI reads any reference images you have attached.** This is the only
place an image can influence what happens rather than how it looks, and it works
because of *when* it runs: the concept is still being written, so a photograph
can suggest a place, a period, weather or a situation you had not yet decided,
and the result lands in the concept box as ordinary text you edit or reject.

The pictures are encoded for that one request and never stored — the project they
would belong to does not exist yet. Your typed note still leads: where an image
suggests something the note rules out, the note wins. The status line reports how
many images were actually read, and says so plainly when none were because no
vision model is configured, rather than handing back prose that reads as though
they had been.

**You can also start from the pictures alone.** Leave the concept box empty,
attach reference images, and the button becomes **Write from images**. The
model finds a premise, characters and an arc in the pictures — several images
are connected into one film rather than one being picked — sized to the running
time, style, tone and format you have set. It is a suggestion like any other:
nothing changes until you press **Use this**. This mode needs a vision model;
without one it refuses rather than inventing a story from nothing.

**Which model writes it.** If the vision model (Settings → AI planning models →
**Vision model**, or `OPENAI_VISION_MODEL`) is a different model from
your planning model (Settings → AI planning models, or `OPENAI_MODEL`), the work is
split, for both **Write from images** and **Expand with AI** with images: the
vision model only describes the pictures — people, action, setting, period,
light, mood — and the planning model writes the concept from that description.
A small, fast vision model therefore never writes your story. When one model
does both, it sees the pictures directly, which keeps detail a description would
lose. The status line says which happened.

### When a reference disagrees with your concept

The concept wins, and winning means the contested detail **never reaches the
agent at all**.

Each contradiction names the field it is about, and that whole field is dropped
from the payload — the agent writes it from the concept alone. Merely annotating
it would hand the model both values and ask it to arbitrate, which is precisely
the judgement it should not be making. Contradictions are shown on the settings
screen and again on the Agentic Canvas, so a silent withholding is never a
surprise.

Requires a vision model (`OPENAI_VISION_MODEL` or Settings → AI planning models). Without it the reader falls back to the typed
concept and says so in an amber banner rather than pretending it looked.

### Concept fidelity check

Frames this project generated, compared against **what you originally typed**.
Press **Check against concept** and you get findings only — the image, what the
concept asks for, and what the frame actually shows.

Nothing written about these frames is fed back into the pipeline, and that is
enforced by the schema rather than by a rule: `conceptFidelitySchema` has no
palette, wardrobe, mood or lighting field to leak. A render records what the
pipeline *settled for*, not what was asked for. Describing one back into the
Visual Bible would teach each generation the last one's compromises — a scene
written with a strong mature tone and rendered cautiously reads back as milder,
and the drift is always in the direction of less.

Because nothing in the pixels distinguishes a reference from a render, the kind
is chosen at upload and never guessed.

### How it differs from QC

Both look at rendered frames with a vision model, so the overlap is real. The
difference is the yardstick.

| | QC agent | Concept fidelity check |
|---|---|---|
| Measured against | The scene card | The typed concept |
| Scope | One scene's keyframes | Any frames, in one call |
| Catches drift in the card | No | Yes |
| Cross-scene continuity | No | Yes |
| When | Automatic, during generation | On demand |
| Output | Verdict + regeneration instructions | Findings only |

QC grades a render against its scene card. The scene card is itself written by
the Storyboard Artist *from* the concept, and can lose what you asked for before
a single pixel exists. A card written without the men in shot, rendered
faithfully, **passes QC** — correctly, because the render matches the card. The
concept is the only place the original intent survives, and nothing else in the
pipeline looks back at it. Approved [concept requirements](#concept-requirements)
narrow that gap: once you approve them, QC and Scene check are also handed the
requirements bound to the scene and told they outrank the card, so a card that
moved the couple out of the car can be reported against them. Without approved
requirements both work exactly as before.

QC also only ever sees one scene's frames, so it cannot notice that scene 1 has three
men and scene 3 has four. It is told what the previous scene's closing frame was meant
to show, but never shown it. The fidelity check receives the frames together.

Use QC to catch bad execution. Use the fidelity check to catch a plan that
drifted before rendering started.

## Scene check

An on-demand review of the scenes you pick — from a scene card's **Scene check**
panel, or **Check selected scenes** above the scene list. Quick and Deep never run on
their own: not storyboard generation, not the agentic canvas, not a render batch. The
keyframe check is the one exception, described below, and only where it is on.

- **Quick** reads the start, end, edit and clip prompts against the scene card, the
  appearance of each person in the scene and their wardrobe: a skin tone left out, an
  action dropped or given to the wrong person, someone appearing with no entrance, a
  hand doing two things in one still frame.
- **Deep** adds the story beat, the director's intent and shot plan, the scenes either
  side, a closer look at staging, and — with `OPENAI_VISION_MODEL` set — the rendered
  keyframes, or a keyframe preview waiting to be kept.
- **Check keyframes** looks only at the rendered keyframes, with the vision model, and
  asks five things of each: is everyone in the seat or position the requirements and
  the prompt give them (judged from the vehicle, such as which side the steering wheel
  is on, not from the side of the picture), are exactly the expected people in frame
  with nobody missing, extra or drawn twice, is it the right place, is everyone in the
  right clothes, and is the scene's key action shown — the one contact, handover or pose
  the moment is about, not where a hand rests or which way a head is turned. A start
  frame carried in from the previous scene was checked there and is not reported again.
  The other checks are given the prompt that carried-in frame was drawn from.
  With **Physics checks** on it also asks whether whoever should be held still is, and
  whether an object it can see is with the right person.
  Without a vision model it says so and finds nothing.

**Physics checks** (Project → Settings → Scene check; on for new projects, off for
existing ones) looks for things a body could not do: a kiss between someone seated and
someone standing straight, a hand in two places, a person in the air with nothing holding
them, a hand reaching through something shut, or a detail the camera could not see. An
image model never refuses these. It draws a gap, a floating object or an extra arm.

Scene cards are checked before any prompt is written from them, and keyframe prompts once
they are written. Two readings have to agree on the same problem and quote the words that
clash, so two problems in one card or prompt are listed, fixed and undone separately.

Each scene is then read as it plays: its card beside both keyframe prompts, the end-frame
edit and the clip prompt. That finds what no single prompt shows: a touch given to the wrong
person, a tied hand used before it is untied, someone speaking with their lips on a glass, or
an edit that leaves one person in two places. These are never changed for you. Each waits
with a fix ready to use where one was found. A clip rewritten on its own is read this way too.

- **Corrected for you:** where only a pose has to change (someone kneels, turns or steps
  closer, or a hand holds them up). The new text is checked again, and the correction is
  listed under **Physics** on the scene with what it replaced and an **Undo**.
- **Left for you, with a fix ready to use:** moving or untying someone, opening clothing,
  someone else doing it, or a different outcome. It never stops a run. Each suggestion has
  passed the same check and says what it changes.
- **Only noted:** what the first two readings disagreed on. It may not be a problem.
- **Never changed for you:** text you edited yourself. It is checked and reported.

**Physics check** on the storyboard page checks everything, the rest, or the scenes you
choose, at any time, and changes nothing. A scene with something unread has just that read;
one that is up to date is read again in full. Then, in the same place:

1. **Fix … for me** looks for a fix to each problem, about two minutes each. It makes
   the ones that only change a pose, in the card and its prompts together, and keeps the
   others, and any for a clip or an edit, as suggestions. Every fix is saved as it is made,
   so you can stop at any point.
2. **Use all suggested fixes** makes the rest in one go. Untick any scene you want to leave.
3. **Re-render keyframes** redraws the scenes whose prompts have changed since their pictures
   were made. The two steps before it never touch a keyframe.

On a scene, **Suggest ways to fix it** offers up to three, or you can say what you want in
your own words ("have him kneel instead").

The setting decides how much is done without asking. *Fix poses, ask me about the rest* is
the usual choice. *Fix everything it can* also moves, unties or uncovers someone, as long as
the same people still do the same thing. *Only tell me* changes nothing. It is not always
right, most often in long prompts with several people touching, and a correct prompt can still
be drawn wrongly, so look at the frame too.

The same setting keeps track of who is held and by what, who has each object and where the
hands are, carried from scene to scene: a scene that continues from the last one opens where
it ended, and a real cut starts bodies afresh but keeps who has what. It is used in three
places:
- A keyframe prompt that leaves out a restraint, or the owner of an object someone carries,
  has it added in at most 40 words. Close-ups are left alone, since they cannot show it.
- The clip prompt is told where everyone starts, where they end and what changes between.
- Scene check warns about `restraint_lost`, `object_moved`, `hand_conflict`,
  `reach_mismatch`, `state_seam_conflict` and `state_missing_in_prompt`. All are warnings,
  so none holds a render.

**Check keyframes** compares the rendered frame with the same record, not with the prompt, so
a prompt that lost someone's handcuffs cannot be satisfied by a picture without them. It
reports `restraint_broken` and `object_misplaced`, only for what the picture shows: a key
that is out of sight in a pocket is never a fault. Physics checks do not switch this
on: run it by hand, or set **Check keyframes after they render**. Projects that draw each
closing frame from text alone also get a note in their settings, since walls and fixtures may then change between frames.

**Turned on for a storyboard already written?** Press **Physics check** on the storyboard page.
A scene check you start also checks anything left before it; a check that follows a render
does not. Each result says whether the physical checks were included, in full or in part, and
marks their findings *physical*.

Correct a reading on the scene card's **Physical state** row, or press **Read the card
again**. Whatever a card does not say stays *unstated* and is never checked. Animated,
fantasy and surreal styles are not tracked.

**Seeing what needs you, and what is running.** Scene cards start closed; press a heading, or
**Open all**. Open or closed, each one has labels under its heading for whatever
is worth a look on it: prompts or a card written by the built-in builder, prompt warnings,
physics to settle, keyframe problems, and keyframes older than their prompts. Press one to go
to it. **Scenes worth a look**, above the scenes, lists the same for the whole board. While
a long job runs, a panel at the top of the page says which step and scene it is on, how many
are done and about how long is left, and stays in view as you scroll. **Stop** ends a physics
job after its current step and keeps what it has done.

**Keyframes are checked after they render.** With **Check keyframes after they render**
on (Project → Settings → Scene check), the check runs once a run's keyframes exist, never
between renders: where WanGP and the vision model share one GPU, every switch between
them is a model load, so the vision model loads once per run rather than once per scene.

- **A full generation batch** (the phased run used when a cast member has face swap on)
  renders every scene's keyframes, then checks them all back to back, before the face
  swap and the clips — so a wrong frame is never animated. With **Check and re-render
  once**, every failing frame is then rendered again on a new seed (all together), the
  changed scenes are checked again (all together), and each scene keeps whichever version
  has fewer problems — the original on a tie. A kept end frame is carried into the next
  scene, and an end frame that was rendered as an edit of that start is rendered again to
  follow it. A kept re-render's seed becomes the scene's seed.
- **Keyframes you render for selected scenes, one scene's generation, or a preview** are
  checked once that run finishes. Under **Check and re-render once**, a keyframe rerun of
  selected scenes — which makes no clip — is treated like the batch: failing scenes are
  rendered again on new seeds together, checked again together, and each keeps whichever
  version has fewer problems. A scene in the rerun that opens on a re-rendered end frame
  is rendered again to follow it, and goes back with it if that frame is not kept; going
  back restores the scene's attempts, seed, approval and check exactly. Where the run has
  already made a clip from the frames — one scene's generation in a video project, or a
  preview — the check only flags, because replacing the frame would leave the clip showing
  the old one.
- **Cancelling a run cancels its checks.** The scenes a cancelled run had already rendered
  are not checked afterwards, and cancelling while those checks or the re-renders are under
  way stops them, putting back any frame that was rendered again but not yet checked. Run
  **Check keyframes** by hand when you want them looked at.
- **The vision model is let go afterwards.** With WanGP's engine as the planning engine,
  it is ended once the checks are done, unless an agent, a canvas run or another check
  still needs it, so it does not keep the GPU and about 15 GB of its memory until its
  20-minute idle timeout.

**A wrong frame from a right prompt.** A finding about a rendered frame offers **Re-render
on a new seed**, which takes a new seed for the scene and queues its keyframes; they are
checked again when they finish. **Preview fix** on such a finding asks for a prompt change,
and when the prompt already asks for the right thing it says so and points you to the
re-render instead.

**Check and flag** records what is wrong on the scene's Scene check panel, under
**Keyframes**. A check that cannot run never stops a batch. It is on, as **Check and
flag**, by default for a project with approved [concept requirements](#concept-requirements),
and off for any other project until you choose it.

Every finding quotes the text it rests on, and one whose quotation is not in the scene
is discarded. A finding about a rendered frame quotes what was expected instead, since
the picture itself cannot be quoted. Each can be **accepted as intentional** or fixed with **Preview fix**: the
smallest change to the one field involved, shown as a before-and-after and applied only
when you say so, like a hand edit. To fix several, tick them and press **Fix selected**:
each is previewed in turn against the text the fix before it left, and you apply, skip
or stop as you go. A scene reads *Out of date* the moment its card, prompts, cast or
frames change — but while the only changes are fixes applied from its own findings, the
rest stay fixable, so you re-run the check once at the end rather than after every fix.

**Fix issues across scenes**, under **Check selected scenes** on the Storyboard, fixes
findings from every scene in one step. It lists every open finding grouped by scene;
tick them (**Select all**, **Errors only**, or scene by scene) and press **Fix N issues
and re-render**. Starting it is your approval: each fix is made exactly as an applied
**Preview fix** would be — against the text the fix before it left, and left out if it
would add a new problem — without stopping to show it. The last scene is fixed first, so
an end frame carried into the next scene's opening never puts that scene's findings out
of date. A finding about a rendered frame whose prompt already asks for the right thing
is rendered again on a new seed instead. Then the keyframes of every scene that changed
are rendered again, with any scene that opens on a changed end frame, and checked again —
by this run, or by **Check keyframes after they render** if it is on. The panel shows
progress, can be cancelled, and ends with a summary of what was fixed and why anything
was not.

**Check first**, beside the keyframe and clip reruns for selected scenes, checks those
scenes before rendering and holds any with an error. It is off by default; the project
settings screen sets the default.

## Refine a scene with feedback

Open **Refine with feedback** on a Storyboard scene when you know what looks wrong
or what you want the result to be. This complements **Scene check**: you supply the
creative judgment instead of asking the reviewer to infer the problem.

1. Choose **Both keyframes**, **Start keyframe only**, **End keyframe only**, or
   **Video prompt only**. Save any manual prompt edits first; feedback reads the
   saved prompts, not unsaved text boxes.
2. Describe the correction in plain English, for example: "The closing frame leaves
   the cup on the table. She should be holding it in her left hand."
3. Press **Preview changes**. The configured planning model (including LM Studio)
   reads the scene card, current prompts, people, wardrobe, story and neighbouring
   scenes. This is **text-only**: it receives your observations, not the rendered images.
4. Review the complete current and proposed wording and each change's explanation.
   Keyframe feedback also reviews whether the video's motion, intent and destination
   still fit; a necessary video correction is included in the same proposal. Existing
   end-frame edit prompts are reviewed too, so the render cannot keep the old destination.
   A continuous next scene's carried opening is shown before it is updated; its other
   prompts are left alone, with an advisory to review that scene before regenerating it.
5. **Accept changes** saves the coordinated proposal together, through the same path
   as manual prompt edits. **Discard** saves nothing. Preview again if project inputs
   changed in the meantime.

Only the selected scene's prompts and the normal carried opening are edited. The
scene card, negative prompts, generation settings, seeds and existing media are not
rewritten. Video-only feedback leaves both keyframes alone; keyframe feedback never
rewrites the opposite frame outside the chosen scope. Soundscape and score remain
separate where the video model uses them.

Advisories identify differences from the existing card or continuity constraints;
they are not an automatic veto of your creative decision. Change the card or wardrobe
timeline separately if the correction should also become the source for future prompt
rewrites. A pinned or inherited opening image is still that image: changing a prompt
cannot replace it. The preview calls this out when relevant.

**Nothing is rendered automatically.** Regenerate the affected keyframes, then the
video, when you are ready. AI planning must be enabled and its planning connection
configured. Wait for an active generation, planning run or scene check to finish first.

When you start a live keyframe preview or another WanGP render, StoryForge checks
LM Studio and unloads its resident models before submitting the job. The model can
stay loaded while you iterate on feedback; the handoff happens when generation
actually begins, not while you are reading or accepting the proposal. This uses the
existing automatic-unload policy: `LLM_UNLOAD_BEFORE_BATCH=false` or
`LLM_RUNTIME_CONTROL_ENABLED=false` leaves model residency under your control.
An attempted unload that fails, or cannot be confirmed, stops the new job with an
error. Demo keyframe previews do not contact LM Studio.

## Scheduler

An overnight render leaves the GPU idle once it finishes. The **Scheduler** tab
lines up runs across projects — or several runs of one project — and plays them
one at a time, back to back:

- **Storyboard (Agentic Canvas)** — the crew with the Storyboard Artist, exactly
  as *Run the crew*. On a *Full auto* project the automatic media start is
  skipped; add a Video item to render it.
- **Keyframes generation** — frames only. All scenes renders the scenes without
  keyframes by default (or *Re-render every scene*); picked scenes re-render
  exactly those.
- **Video generation** — *Generate all media*: a full pass where there are no
  keyframes, the clip alone where there are, finished scenes skipped unless
  *Redo finished scenes* is ticked. Picked scenes on *Continue from previous clip*
  extend forward, as they do on the Storyboard screen.

Press **Start** — while a run you started by hand is still going, if you like:
the first item waits for it. While a scheduled item runs, every other run button
is refused with a message naming the item, so two jobs never share the GPU. A
failed item skips only its own project's later items. Before a storyboard that
follows a render, the Scheduler restarts a launcher-managed WanGP
(`wan2gp-mcp-launcher`, v1.5 adds `-NoClipboard`) so the planning model has room;
one started from Pinokio is left alone, with a warning.

The batch runs inside the StoryForge server: the browser tab can be closed, but
`run-storyforge-ai.bat` must keep running and the PC must stay awake. The plan is
saved to `library/run-schedule.json`; after a restart a running schedule comes
back **paused** with the interrupted item marked, and nothing resumes until you
press **Resume**. A requeued Video item skips the scenes that already finished.
Keyframe items, and Video items with *Redo finished scenes*, are not available
with `DURABLE_TASKS` on yet.

## Regenerating only the clips

Changing a video prompt or a motion LoRA does not change the keyframes, but a
full regeneration re-renders both of them anyway — two image jobs per scene,
discarded, to arrive back where you started.

**Regenerate all video** on the Storyboard screen rebuilds every clip from the
frames already on the record. A collapsed *Regenerate video for selected scenes*
panel underneath does the same for a subset.

The frames come from each scene's chosen attempt, so a face swap or a
hand-swapped frame is what the new clip is built on.

**Generate all media** does this by itself where it applies. A scene that banked
its keyframes and never got a clip — a batch that died, a project switched from
*Keyframes only* to *Video segments*, a run you cancelled — is queued for the
clip alone rather than being re-rendered from scratch. It is still unfinished, so
skipping it would strand it one step short; but redoing the frames would cost two
image jobs to arrive back where it started, and would push a face swap or a
hand-edited frame into a superseded attempt. **Regenerate all** is the explicit
ask for a redo, and still redoes everything.

### Continuity, and why a subset is not always a subset

The frame-chained modes — **cut** and **continue from previous end frame** —
chain keyframes, and a clip rerun does not touch those. The selection is honoured
exactly as given.

**Continue from previous clip** is different: each clip is built from the
previous scene's *rendered clip*. Rebuilding one in the middle would leave every
scene after it continuing from something that no longer exists, so the selection
is extended forward from the earliest scene you picked, and the screen says so.
Refusing outright would leave that mode with no way to do this at all; honouring
the selection literally would break the chain silently, which is worse than
either.

## Regenerating only the keyframes

The mirror image. Changing an image prompt, a scene's seed or an image LoRA
moves the frames and nothing else — and the clip is the longest job in the
scene to spend rendering from frames nobody has looked at yet.

**Regenerate all keyframes** on the Storyboard screen re-renders every scene's
frames and stops there. A collapsed *Regenerate keyframes for selected scenes*
panel underneath does the same for a subset, which is the usual case: three
shots came back wrong and the other seventeen are fine.

The new attempts deliberately carry no clip. Copying the old one forward would
claim a video built from frames that no longer exist; leaving it empty is both
true and useful, because **Generate all media** already recognises that state —
frames banked, clip outstanding — and finishes those scenes for the price of the
clip alone. So the working order is: fix the frames, look at them, then let
*Generate all media* fill in the clips.

Under **continue from previous end frame**, a scene's start frame is a copy of
the one before it's end frame, taken when it was rendered. Re-rendering scene 3
therefore leaves scene 4 showing a picture of a frame that exists nowhere — and
scene 4 still looks finished, so the screen names it. It is not swept into the
selection the way a broken clip chain is: a clip chain breaks outright when a
link goes missing, whereas an inherited frame merely goes stale, and re-rendering
seventeen scenes to fix three is not a trade the app should make on your behalf.

## Character identity

Holding one face across independently rendered scenes is the hardest part of the
pipeline, and the app uses several mechanisms that compound.

**Only the scenes they are in.** The description, the photograph and the face swap
all instruct the image model to put that person in the picture, so each applies
only to the scenes the character actually appears in. The Storyboard Artist records
who is visible in each shot; where it has not, presence is read from the scene card
by name. A scene naming nobody from the cast gets no description, no reference
image and no face swap — which is the right answer for a table of four men in a
story whose pinned character is elsewhere.

**Reference images.** Up to two per character, sent to the image model as
`image_refs` with the activating prompt-type letter. A second angle measurably
helps; two is the ceiling of the reference-capable models in use. The background
behind the subject is stripped (`remove_background_images_ref`), so the setting in
the photo does not become part of the reference — disable with
`WANGP_REMOVE_REFERENCE_BACKGROUND=false`.

A photograph conditions the **whole frame** rather than one figure in it, so on a
shot with several people the model can apply the likeness to more than one of them.
The project's Settings screen therefore offers the alternative: **description and
face swap only**, which sends no photograph, lets any image model be pinned, and
leaves the likeness to the written description corrected afterwards by the swap.
A swap targets one face in a finished frame; a reference image conditions the
entire generation, which is exactly the difference. Projects created before this
setting existed keep sending the photograph.

**Withholding the written face.** A character has an optional `facialDescription`
separate from its main description, withheld from a render prompt when a reference
image exists or when the shot does not show a face. A written face and a photograph
are competing conditioning signals, and under classifier-free guidance the text
wins — backwards, when the photo was supplied to fix the likeness. Removing those
sentences measurably improved identity in testing. Planning agents still receive
it, having no photo to work from, and the main description keeps carrying build,
hair and anything a headshot cannot show.

**Scaled to the shot.** On a close-up or tighter, a head-to-toe description is
mostly out of frame, and naming hair, jewellery and nails on a shot that cannot
show them pushes the model to widen the framing until it can. Where a character has
a reference photograph, the sheet is cut to their name and wardrobe for those shots.
Where there is none it stays whole, because then text is the only thing holding the
face together.

**Clips get names, stills get identity detail.** Stills describe each person inline;
a compact sheet is appended only where the inline description is insufficient. A
clip is rendered *from* that frame, which already fixes the face, wardrobe and
lighting — so the clip prompt gets the character's name and one instruction to hold
them steady. Repeating the description there spends the prompt on appearance the
model can already see, at the cost of the motion it cannot.

**People the story introduces get the same fallback, and skin tone is never
optional.** A person the Visual Bible describes but the library does not — a lover, a
stranger — has their unchanging traits appended when a frame names them without
describing them. A stated skin tone or ethnicity is required for everyone: a prompt
that describes someone by build and age alone has it placed beside the name, because
an image model fills an unstated skin tone with its own default. A frame still missing
it is flagged `identity_missing`, and **Repair prompts** fixes older projects.
The concept is where such traits usually start: "two Black robbers" is quoted to the
World Builder and Visual Bible, which must keep it in each robber's description. The
Visual Bible is asked once more if it drops it, and a character named or described
with the concept's own word ("Robber 1") gets it added.

**A mirror reflection is the same person.** A keyframe that shows someone's reflection
gets a sentence after its headcount saying the reflection is that person inside the
mirror's glass, with the same face, hair and clothing. Without it, Krea drew the
reflection as a second, different person standing in the room.

**Face swap.** Optional per character. After each keyframe renders, an image-edit
pass replaces the head in the generated frame with the head from the character's
first reference image — seconds rather than the minutes a keyframe costs.

Two engines can do it, chosen per character in Settings:

| Method | What it is | When to use it |
|---|---|---|
| **Krea Identity Edit (Turbo)** | A checkpoint built for identity transfer, run bare with no LoRAs. The default. | First choice. Tests better on likeness. |
| **Qwen Image Edit + head LoRA** | The original recipe: a head-swap LoRA on a 4-step Lightning schedule. | Worth trying where Krea drifts on a difficult face. |

Both take the same reference photo, but not the same wording — Qwen wants a long
transplant instruction addressed to "Picture 1" and "Picture 2", Krea a short edit
addressed to "the first image" and "the 2nd reference image", and a prompt tuned
for one does measurably worse on the other. A character therefore stores **both
prompts**, and the app sends whichever matches the selected engine. Switching is a
click, and neither wording is lost.

The defaults also name the character as a **woman** or a **man**, chosen per
character, so a male character no longer starts from wording that has to be
corrected in four places.

Each engine also carries its own **step count**, left empty to use that engine's
default. This is the only numeric dial worth turning: Krea's contract publishes
no guidance, solver, mask or reference-boost control at all, so the prompt and
the step count are the whole tuning surface. Raising Krea's from 8 favours
keeping the original composition. Qwen's 4 is not a free number — the head LoRA
expects the accelerator's four-step schedule — so changing that one is an
experiment rather than a tuning, which is why the two are stored separately and
neither follows the character onto the other engine.

It is synchronous, and the ordering is the point:

```
start frame → swap → end frame (rendered against the SWAPPED start) → swap → clip
```

The end frame is conditioned on the start frame and the clip is rendered from
both, so a swap arriving afterwards would be overwritten by the frames it was
meant to correct. A failed swap keeps the original frame rather than failing the
scene.

A swapped frame comes back at about 1 MP (1360×768 at 16:9) whatever size it was
rendered at, since the swap job runs at the engine's default size, so a swapped
**Native** keyframe is not 16 MP. The frame as rendered is kept beside it. The swap
takes about as long on a 16 MP frame as on a 4 MP one (19 s with Qwen and 33 s with
Krea, measured on an RTX 5070 Ti), so it runs on the full frame. Each swap logs the
frame's size and its time.

Requires a reference image and the chosen model installed in WanGP — the Qwen
method additionally needs both face-swap LoRAs in WanGP's `loras/qwen` folder.
If the chosen model is not installed the swap is skipped rather than run on the
other engine, since the two produce visibly different faces and a silent
substitution would read as the character changing appearance. Disable globally
with `FACE_SWAP_ENABLED=false`; change the checkpoints with `FACE_SWAP_MODEL`
and `FACE_SWAP_KREA_MODEL`.

**More than one character in a frame.** Each opted-in character gets its own pass
and the passes chain, the second editing the first one's output, so both faces end
up corrected at the cost of two passes per keyframe.

Which head each pass takes is the part that needs care. A character's **face-swap
prompt** is a template serving every scene they will ever appear in, so it has to
name its target generically — and a generic name can be ambiguous in a particular
shot. Naming "the white woman" looked precise and failed in a frame where the
other man wore a white polo and faced the camera while she lay in profile: the
pass took his head and gave him her face.

So the discriminator comes from the scene rather than the template. Each pass
carries a sentence built from that frame, naming the target by what separates them
from the other people actually in it — wardrobe first, since that settles nearly
every shot, falling through to hair colour where wardrobe does not tell two people apart. That
sentence is phrased for the engine running the pass, since "Picture 1" means
nothing to Krea. It also
tells the pass to leave everyone else alone, which matters because the passes
chain and a later one could otherwise undo an earlier correction. A shot holding
one person gets no such sentence and uses the template exactly as written.

Write the template generically and let the app do the pointing: describing a pose
or a position there will be wrong in every other scene.

**Which shots get swapped.** The pass is unconditional once it runs: its prompt
says to replace "the head of the woman", so on a close-up of hands it grafts one
on rather than declining. Two things gate it: whether the subject is in the scene
at all, and `subjectFaceVisible` — set by the Storyboard Agent from the framing it
planned and shown as a **Face in frame** tick box. Clear it and that scene's frames
keep their originals. The manual **Swap face on** buttons are deliberately not
gated, being an explicit instruction rather than an inference.

Under `reuse_end_frame` one file is both a scene's end frame and the next scene's
start frame, so a shared frame is swapped only when **every** scene using it wants
the swap. A missing correction can be applied by hand afterwards; a face invented
in a frame nobody asked for cannot be taken back out.

**When used as a reference, a carried frame has to show everyone's head.** It is
the only picture the next scene has of these people. An edit model carries forward
a person it can see while quietly deleting one it cannot — a man cropped at the
neck in a carried frame was dropped from the scene that inherited him, and his stated wardrobe
arrived on somebody else. The face swap cannot rescue that, since it can only
correct a face that is in shot. So an end frame the next scene will inherit is
asked for a frame wide enough to hold everyone, with every head inside it and
faces unobstructed, background players included. Heads rather than whole bodies:
requiring head-to-feet would forbid every close-up the storyboard is entitled to
ask for. The clause follows the opening shot description rather than trailing the
prompt, because appended after the cast sheet it was ignored. A scene with **Face
in frame** cleared is exempt, being framed without a face on purpose.

A character arriving does **not** break the seam. Someone walking into shot is not
a cut, and rendering a fresh start frame with them already standing in it would be
a teleport. The seam working normally is what depicts an entrance: the start frame
is the frame before they arrive, the clip carries them in, and the end frame has
them settled — which is what the agents are told to write.

**Repairing one frame.** The flag is decided before anything is drawn, and a
render does not always match its prompt. `POST /scenes/{id}/face-swap` with
`{ "purpose": "start_frame" | "end_frame" }` — the **Swap face on** buttons on the
scene card — applies the swap to a stored frame after the fact, and `DELETE` with
`?purpose=` undoes it.

The attempt keeps `startImageSourcePath` / `endImageSourcePath`: the keyframes as
rendered, before any swap. A manual swap always works from those, so re-running
one redoes the swap instead of stacking a second head on the first, and a swap is
always reversible. What it does *not* do is touch anything already built from the
frame — the end frame, the next scene's start, the clip — which stays as it was
until regenerated.

**Scene continuity.** `reuse_end_frame` (the default) starts each scene from the
previous scene's end frame, so a corrected face propagates forward rather than
being re-synthesised per scene. It yields to a planned cut — see below.

> Face swap corrects keyframes. The clip between them is model-interpolated, so
> identity can still drift mid-motion; the endpoints of every scene are the frames
> it fixes.

## Model selection

WanGP exposes ~200 models and publishes **no quality ranking**, so automatic
selection cannot tell a general text-to-image model from an inpainting, editing,
or avatar variant. Left to itself it picked an image *editor* for keyframes and a
lip-sync avatar model for video.

A new project therefore starts pinned to **`flux3_klein_nvfp4`** (FLUX 3 Klein) for
images, with its keyframes at **Native** (2048×1152 at 16:9; Standard for square
projects, which have no measured native size) and its clips at Standard. The choice
comes from side-by-side tests on this machine's RTX 5070 Ti:

| Model | Text-only prompt adherence | Edit of a carried frame (pose and camera) | Time per keyframe |
|---|---|---|---|
| **FLUX 3 Klein** at 2048×1152 | 9 of 10 | good on most seeds | about 14 s; about 42 s with a carried frame and a photo |
| MiniMax H3 Image at 5472×3072 | 8.5 | good on most seeds; the only model that also replaces a mismatched person | about 40 s; 85–100 s with a carried frame and a photo |
| Krea 2 Turbo Edit (the default before 3.46) | 6.5 at 1280×720 | the best of the five | 10–19 s |
| Qwen Image 2.1 | 9 | mostly kept the frame as it was | about 34 s at 1280×720 |

FLUX 3 Klein reads long prompts in full and renders legible lettering and small
props at its native size, at a speed that suits drafting with a character LoRA.
H3 Image gives the most detailed, photographic frames. That is a starting value and
nothing more: saved **Default models** win, the project's Settings screen lists every
usable model, and a project keeps whatever you set. Change the built-in default with
`DEFAULT_IMAGE_MODEL`, or set it to an empty string to go back to automatic selection.
MCP v1 identifies missing weights; MCP v2 does not expose installation state, so its
full catalog remains visible and a selection may download before it renders.

LoRAs belong to one model family, so a change of model leaves them behind: Krea 2
LoRAs (WanGP's `loras/krea2` folder) do not load on FLUX 3 Klein (`loras/flux3_klein`),
Qwen Image 2.1 (`loras/qwen21`) or H3 Image (`loras/minimax_h3`, shared with H3 video). A project's
selection is checked against the model it lands on, and anything the model does not
have is dropped and logged.

**Image speed-ups.** Where WanGP offers accelerator profiles for the model that
renders keyframes, the project's **Settings** screen lists them under **Image
speed-ups**, and a choice is stored for that model only. A profile is WanGP's own
recipe for running the model fast: accelerator LoRAs, a step count, a CFG and a
sampler, applied whole. While one is chosen, the **Image steps** and **Guidance
(CFG)** boxes show its values (`6 (set by Viggle Turbo v0.2.1 6 Steps)`), and your
own numbers for that model are kept for when you go back to **None**. Most
profiles run at CFG 1, where a negative prompt has no effect, so a keyframe's
exclusions are written into its prompt instead. Accelerator LoRAs among the
project's image LoRAs give way to the profile's own, which WanGP downloads the
first time a keyframe uses them. "(Reset)" profiles are not listed, because
**None** already renders the model's own recipe. Each profile is labelled from
side-by-side keyframe tests on the same RTX 5070 Ti, and those labels replace
WanGP's own suggestion, which is shown only for a profile not yet tested:

| Model | Profile | Label | At Native, against the model's recipe |
|---|---|---|---|
| Qwen Image 2.1 | Viggle Turbo v0.2.1 6 Steps | recommended for keyframes | about 8× faster (18 s against 143 s) |
| Qwen Image 2.1 | Viggle Turbo v0.2 5 Steps | recommended for keyframes | about 9× faster |
| Qwen Image 2.1 | Viggle Turbo 4 Steps | fastest; small text softens | about 11× faster |
| Qwen Image 2.1 | Pruna v0.1 8 Steps, Pruna v0.1 5 Steps | draft only (WanGP suggests the 8-step one) | about 7× and 10× faster |
| MiniMax H3 Image | pDMD 4 Steps | recommended at Native | about 1.3× faster (28 s against 36 s) |
| MiniMax H3 Image | pDMD 2 Steps | draft only; avoid below Native, where it leaves a mesh texture | about 2× faster |

Qwen Image 2.1 Turbo, a separate distilled model, is about as fast as the best
Qwen 2.1 profile at similar quality; a profile is for staying on the standard
model and its LoRAs. FLUX 3 Klein and Krea 2 Turbo Edit offer no profiles. Profiles
need MCP v2.

The current default MCP API v2.1 is supported alongside v1 and v2. Its compact
Gallery-based results are resolved back to final media paths, so a completed
render can be attached to its scene even when WanGP omits `generated_files`.
StoryForgeAI still needs shared filesystem access: enable WanGP filesystem reads
and set `WANGP_OUTPUT_DIR` to the accessible output folder. See the
[MCP compatibility notes](docs/wan2gp-mcp-v2-migration.md) for progress, permissions
and restart behavior.

Pin models globally, for every project regardless of its own setting:

```
WANGP_VIDEO_MODEL=ltx2_22B_distilled_1_1
WANGP_IMAGE_MODEL=flux_krea
WANGP_AUDIO_MODEL=stable_audio3_small
```

The resolved model is logged as `wangp.model.selected` with a `pinned` flag.

## LoRAs & trigger words

StoryForgeAI discovers LoRAs by reading WanGP's own folder, including the sidecar
metadata and trigger words that the MCP catalog does not provide. Point at it to
enable the feature:

```
WANGP_LORA_ROOT=C:\path\to\wan.git\app\loras
# Optional. Defaults to the `loras_metadata` folder beside WANGP_LORA_ROOT.
WANGP_LORA_METADATA_ROOT=
```

A model is mapped to its folder by testing `base_model_type`, then `family`, then
`model_type` against the directories that actually exist. `family` is the reliable
key — `base_model_type` can disagree with it, and decoy folders exist (a model
reporting `ltx2_22B` belongs in `loras/ltx2`, not `loras/old_ltx2_22B`). Only
immediate `.safetensors` and `.sft` files are offered; `.lset` files are WanGP
presets rather than weights.

Select LoRAs for the whole storyboard in project **Settings**, or override them for
a single scene from its card on the Storyboard screen. An override *replaces* the
storyboard-wide selection rather than adding to it, and starts from the
storyboard's LoRAs so you can add or swap one and keep the rest; **Pull in
storyboard LoRAs** re-adds any the scene's list is missing. Image and video LoRAs are
chosen separately, because the pinned image and video models have disjoint
catalogues.

**Trigger words.** Many LoRAs are inert unless a trained word appears in the
prompt. Where `loras_metadata/<family>/<name>.json` carries `trainedWords`, those
words are appended to the prompt at generation time — but only the ones the prompt
does not already contain, matched case-insensitively on word boundaries, and never
added to negative prompts. That keeps hand-written prompts free of duplicates. Set
`LORA_APPEND_TRIGGER_WORDS=false` to manage them yourself.

**Multi-concept LoRAs.** Trigger words are not always additive — one file can pack
several mutually exclusive behaviours selected by which word you use, so applying
them all would ask for contradictory output. The rule:

| Trigger words offered | Behaviour |
|---|---|
| One | Used automatically |
| Several | **None** used until you pick, via toggles in the LoRA panel |
| Deselected entirely | Remembered as a deliberate "none" |

Choosing several at once is allowed where a LoRA genuinely wants them together. A
choice the LoRA no longer offers is discarded rather than sent.

Sidecars come from whichever tool downloaded the LoRA, so some have none. Those
LoRAs still work; they simply show their filename and contribute no trigger words.

**Reproducibility note.** `activated_loras` is written on every job, including as
an empty list. WanGP's published default settings were its own saved UI state
before 21.33 (current versions publish the model's pristine recipe), so a client
that copies them — which a complete settings payload requires — could otherwise
inherit whichever LoRAs were last selected in the WanGP window, and the same
project would render differently for no visible reason.

## Video speed-ups

The project's **Settings** screen offers two of WanGP's own speed-ups for the
video model, under **Video speed-ups**. Both are read from WanGP for the model
that will actually render, so the section shows only what that model offers —
on an older WanGP it shows neither, and renders behave exactly as before.
Keyframes have their own profiles, under **Image speed-ups** (see
[Model selection](#model-selection)).

**Accelerator profile.** WanGP publishes per-model recipes for running fast:
accelerator LoRAs, a step count and sampler settings that only work together
(HyperFlow, DMAD, pi-H3 and, from WanGP v21.01, AnyFlow 2.0's four-step MiniMax
H3 profiles). A chosen profile is applied whole, exactly as WanGP publishes it —
including multipliers that switch a LoRA on and off from one step to the next
(`1,0,0,0`), which a LoRA strength cannot express. The project's style and
character LoRAs still apply after the profile's own; LoRAs whose names mark them
as accelerators (Lightning, Lightx2v, Turbo and the like) are left out while a
profile is chosen, so two accelerators never stack, and the **Video steps**
setting is not used. A profile belongs to one model: changing the video model
clears it, and a render is refused, with a message naming the profile, if WanGP
stops offering it. Profiles need MCP v2.

**Compress reference pictures** (MiniMax H3 reference mode, WanGP v21.10+)
leaves the flat and unchanging parts of the character photographs and frames
sent to H3 out of its input, for up to about twice as fast clips. Character
photographs reach H3 with their backgrounds removed, which is exactly what it
drops. WanGP downloads a small LoRA the first time it is used, and it cannot be
combined with step skipping, so StoryForge turns WanGP's step skipping off for
those clips. When the model offers the setting, StoryForge always writes it —
off included — so a value left selected in WanGP's own window cannot change a
project's renders. Fine detail in busy photographs can soften; render one
scene both ways before committing a long batch.

## Editing a scene

Each scene card exposes two panels.

**Scene card** — objective, story beat, visual description, action, camera and
**dialogue**. This is the text every prompt for that scene is written from, so it is
where you change *what the shot contains*. Rewriting the prompts of a card that
describes the wrong thing produces the wrong shot again, however many times you ask.
**Save and rewrite prompts** does both in one step.

Dialogue is the only source of speech in a clip: LTX speaks it word for word out of
the prompt, quoted inline in the prose the way its own model defaults do, and
nothing is synthesised separately. Choose the scene's **Dialogue mode** — Full,
Brief or Silent — and its **Dialogue intent**. The editor estimates speech at 2.5
words per second and shows the words, seconds and share of the clip against the
mode's target: 34-42 words for a twenty-second Full scene, with a warning below 30
words or above the 50-word capacity, and no length warning for a Brief line.
Targets use the final trimmed scene duration less any voice-over. Choosing Silent
clears the lines (**Revert** brings them back), and adding a line to a silent scene
makes it Brief. **Rewrite dialogue** asks the Dialogue Writer for new lines in the
chosen mode, with optional guidance, and can update the video prompt in the same
step; keyframes and image prompts are not touched. These are writing estimates,
not measurements of the finished audio; warnings do not prevent saving
deliberately short lines or wordless scenes.

**Prompts** — start frame, end frame, motion, and both negative prompts, exactly as
sent to WanGP. Edits apply to that scene only. **Regenerate these prompts** asks the
prompt agents to write that one scene again from its existing card: two model calls
rather than the whole storyboard, with the card, the other scenes and their hand
edits untouched. It still reads the scenes before it, because wardrobe carries
forward and a seam is matched against the prompt that precedes it.

To do several at once without doing all of them, **Rewrite prompts for selected
scenes** above the scene list takes a tick-box selection with **Select all** and
**Clear all**, the same shape as the clip queue beside it. Fixing five scenes by
reaching for the all-scenes button is how the hand edits on the other thirteen get
thrown away. Tick which prompts to rewrite — **Start frame**, **End frame**,
**Video**, or any combination — and only those change; the frame you leave unticked
keeps its wording, hand edits included.

The same panel has an optional **Refine with feedback** box: the per-scene
[feedback refinement](#refine-a-scene-with-feedback) swept across the selection, for
when the storyboard artist got the same thing wrong in several places. Describe the
correction once ("Mara wears her glasses in every shot"), and the planning model edits
each picked scene's ticked prompts to follow it and **saves straight away — there is
no preview**. Scenes are refined in story order. Only the ticked prompts change: a
keyframe correction does not also rewrite the video prompt unless **Video** is ticked,
and a note says whether the clip may now need attention. Other scenes are left alone,
apart from the normal carried opening of a continuous next scene. A scene the model
cannot refine consistently is listed as unchanged and the rest still save. Leave the
box empty to rewrite from the cards as before. This needs AI planning and its
planning connection, and renders nothing.

When the mistake is in the cards themselves, such as the wrong action, the wrong
person in the shot, a wrong line or the wrong clothes, tick **Also correct the scene
cards** under the feedback box. Feedback that only fixes prompts would be undone the
next time those scenes are rewritten from their cards. The button becomes **Preview
card changes**. For each picked scene in story order, the planning model corrects the
card (title, objective, story beat, visual description, action, camera, who is visible
in each frame, and dialogue) and the wardrobe changes set at that scene. Each scene
sees the corrections made before it. Unlike prompt refinement, **card changes are
previewed**, because every later rewrite reads the card: review the current and
corrected text, then **Accept and rewrite prompts** or **Discard**. Accepting saves the
cards and wardrobe changes together, then rewrites the ticked prompts of those scenes
from the corrected cards with the prompt agents. A scene whose card needs no change
still has its ticked prompts rewritten; a scene the model could not correct is left
out entirely. Wardrobe changes carry forward to later scenes exactly as a hand-set
change does. The preview names any later scenes they reach, and the storyboard's
**Repair prompts** banner then updates their appended wardrobe. If the project
changes after the preview, accepting is refused and nothing is saved. If the cards
save but the prompt rewrite fails, you are told so and can rerun it with the box empty.

Two additional tools sit beside those batch controls:

- **Add text to image prompts** appends or prepends your literal text on a new
  line, without consulting an AI model. Choose all or selected scenes, and start
  frames, end frames or both. An empty selection never means all scenes.
- **Simplify image and video prompts** shortens the *saved wording*, rather than
  regenerating from scene cards. Choose all or selected scenes, image/video/both,
  and which image frames to include. Your configured planning model leads with
  people, positions and actions, states critical constraints once and positively,
  removes repeated continuity, wardrobe, lighting, mood and lens detail, and
  preserves video direction, start/end states and dialogue. It does not invent
  characters, actions or camera moves. This is especially useful for Krea 2 Turbo,
  which ignores negative prompts.

Simplification requires AI planning to be enabled and a configured LLM connection.
It shows each original beside its proposed replacement and word counts; nothing is
saved yet. Only results shorter in both words and characters are offered, with one
retry if needed. Failed prompts show an error instead of a pretend simplification.
Uncheck any results you do not want, then **Apply selected prompts**, or **Discard
preview** to keep everything. A scene changed since preview must be previewed again;
the application refuses the whole save rather than overwriting newer edits. Keep
the page open while a preview runs; navigating away discards the unsaved review.

Both tools preserve scene cards, negative prompts, soundscape/score fields,
seeds, and generated media. They count as prompt edits in the storyboard's
regeneration warning. Regenerate keyframes or clips separately when you are ready
to render the new wording. Bulk prompt tools are unavailable during an active
generation or planning run.

Regenerating the whole storyboard rewrites every prompt. You are told how many
scenes carry hand edits before it runs, and can back out or export first.

Two mechanical repairs are offered on the Storyboard screen when they apply, and
neither runs a model: rewriting negative prompts as term lists, and rebuilding cast
sheets for scenes describing a character who is not in them. They are recorded under
their own history action, so they do not count as hand edits.

## Wardrobe

Costume is set per project rather than per character, since the same character
wears different clothes in different stories. It is a **starting** outfit, not a
constant: a change is declared on the scene where it happens and carries forward,
so you set it once.

A change can be **already done** when the scene opens — both frames show the new
outfit, and no render has to depict a garment mid-transition — or **on screen**,
which puts the old outfit in the start frame and the new one in the end frame so
the clip shows it happening. On a continuous take there is no cut for an off-screen
change to hide in, and you are warned.

An absence of clothing is held as a wardrobe state rather than as an outfit, because
phrasing it as `Wearing exactly: …` hands the model a garment to act on when there
is none. The Storyboard Artist records a change to no outfit as a wardrobe change in
its own right; for storyboards written before that, the Storyboard screen lists any
scene whose action requires it while the wardrobe still says otherwise. Being
partly dressed is not an absence of clothing: a card that leaves part of an outfit
off never records a change to wearing nothing — that would erase the garments still
worn — and such a scene is listed only against an outfit that covers what the card
leaves uncovered.

People who were never pinned to the library can be dressed the same way, by the
name a prompt would use them under — "the two men". Without that they were locked
into identical clothing across a scene's two frames with no way to declare a
change, while nothing at all held their outfit steady between scenes.

## Importing a project

`Import a project file` on the Projects screen restores from a `project.json`
record, which carries everything, or a `storyboard.json` export, which carries the
scenes and prompts but no creative plans. Import always creates a new project, so
it can never overwrite one, and the result reports which plans it could not carry
and how many media files no longer exist.

## Repointing mocks at real systems

| Integration | How to enable |
|---|---|
| LLM (OpenAI) | `AI_PLANNING_ENABLED=true` + `OPENAI_API_KEY`; add the `openai` package |
| WanGP MCP | Start the WanGP MCP server, then set `WANGP_MCP_ENABLED=true` + `WANGP_MCP_URL`. MCP v1 and v2 are detected automatically; default v2 servers return a resumable job after 30 seconds, while `--mcp-async` returns it immediately |
| ffmpeg | Install ffmpeg + ffprobe, then set `FFMPEG_ENABLED=true` (override binaries with `FFMPEG_PATH` / `FFPROBE_PATH`) |
| Database | `STORYFORGE_PERSISTENCE=prisma` + `DATABASE_URL`, run migrations, add a Prisma-backed repository |

## Media playback

Generated media is served through `/api/projects/{projectId}/media/{assetId}` with
HTTP range support. Asset ids are opaque app identifiers (`scene~{sceneId}~{attemptId}~{role}`,
`rough-cut`, `final-cut`); the browser never receives a filesystem path. Every
resolved path is checked against the approved roots (`STORYFORGE_DATA_DIR` and
`WANGP_OUTPUT_DIR`) before any read, so set `WANGP_OUTPUT_DIR` to the WanGP
outputs folder or generated clips will not be servable. For a Pinokio install
that is usually `C:\pinokio\api\wan.git\app\outputs`.

## Audio

Speech is not synthesized. Dialogue and narration are performed by the video
model from each scene's prompt (WanGP's LTX-2 renders a soundtrack with the
video), so `VoiceProfile` is casting direction that shapes prompt wording rather
than a TTS configuration. The one exception is MiniMax H3 reference mode: a
library character's optional voice sample is sent as a voice reference for the
scenes they speak in, so H3 performs their lines in that voice.

Music and SFX are generated separately as **audio cues** and mixed over the cut:

- A cue is anchored to a scene (`sceneId` + `startSeconds`) and resolved to an
  absolute timeline offset at assembly, so re-trimming or regenerating another
  scene never invalidates it.
- `duckNativeDb` is the single mixing control: `0` mixes on top of the clip's own
  audio (SFX), `-12` pushes it under a music bed, `-60` is an effective replace.
- Cues are generated through the same `wangp_generate` tool as video, routed to a
  dedicated audio model (ACE-Step, Stable Audio 3).
- Assembly runs a second pass over the rough cut with `-c:v copy`, so iterating on
  music never re-encodes picture. The un-scored rough cut is kept alongside the
  scored `final-cut.mp4`.

Only cues that are both generated and approved are mixed in.

---

## License & disclosure

StoryForgeAI is built and maintained by
**[JabAI Solutions](https://www.jabaisolutions.com/)**, an AI consulting and
development company.

Licensed under the **StoryForgeAI Community License 1.0** — see [LICENSE](LICENSE).
It is modelled on, and deliberately aligned with, the
[WanGP Community License 2.0](https://github.com/deepbeepmeep/Wan2GP/blob/main/LICENSE.txt),
because StoryForgeAI exists to drive WanGP and it would be unhelpful for the two
to grant rights on different terms.

- **Free to use, including inside a company.** Personal, hobby, research,
  educational, internal business, studio, agency and client work are all covered.
  Modify it, deploy it privately, redistribute it free of charge.
- **The video you make is yours.** Sell it, licence it, publish it. Credit is
  asked for only when you sell an Output directly — *"Made with StoryForgeAI"* is
  enough — and not for client work, internal use, or free publication.
- **You may charge for your own labour.** Installation, customisation,
  consulting, support, training and integration work are all fine, as long as you
  are not charging for access to the software itself.
- **Selling the software itself needs a conversation.** Reselling StoryForgeAI,
  white-labelling it, embedding it in a paid product, or offering paid
  API/SaaS/hosted access requires a separate written licence from JabAI
  Solutions.

> **If you commercialise a service built on this, you will likely need a
> commercial licence from the WanGP authors too.** Exposing WanGP to third
> parties for consideration is Restricted Commercialization under *their* terms,
> and complying with ours does not satisfy theirs.

StoryForgeAI integrates with WanGP/Wan2GP (by DeepBeepMeep) as a local generation
backend, subject to its own license and terms. It is an independent project, **not
affiliated with or endorsed by** the WanGP/Wan2GP project. Review the license of
each model or checkpoint used inside WanGP for commercial-use restrictions. See
the in-app **About** page for the current disclosure and feature-flag status.
