# StoryForgeAI — Architecture & Agent Process

The single architecture reference for **StoryForgeAI**: how it is put together and,
in particular, how its **agent team** is wired — which agents exist, what each one
consumes and produces, how artifacts flow between them, and where the hand-offs to
media generation, audio, and assembly happen.

- **Style:** modular monolith — a single Next.js App Router deployable, plus
  optional sidecars (WanGP MCP server, the WanGP LLM server, Deepy, ffmpeg,
  PostgreSQL).
- **Guiding principle:** every external integration sits behind a feature flag and
  a swappable interface. The app boots and runs a complete pipeline with an empty
  environment; real systems are attached by configuration, not by rewriting logic.
- **Agent parity rule:** every agent has a deterministic builder *and* an optional
  LLM path, and both must emit the **same artifact shape**. A missing, disabled, or
  misbehaving LLM degrades to the deterministic builder — it never fails a request.

![StoryForgeAI technical infographic showing the Next.js experience, TypeScript control plane, validated creative artifacts, Wan2GP MCP adapter, media engine, and per-scene context resolution](presentations/generated/StoryForgeAI-Technical-Infographic.png)

*The solution view: StoryForgeAI owns orchestration and project state while
Wan2GP remains the independent media engine. An
[editable PowerPoint version](presentations/generated/StoryForgeAI-Technical-Infographic.pptx)
is included with the architecture assets.*

---

## 1. System context

```mermaid
flowchart TB
    user([Creator])

    subgraph app["StoryForgeAI — Next.js modular monolith"]
        ui["UI surfaces<br/>app/ + components/"]
        api["API route handlers<br/>app/api/**"]
        svc["Service layer<br/>lib/services"]
        agents["Agent layer<br/>lib/agents"]
        data[("Project store<br/>lib/db")]
    end

    subgraph sidecars["External systems — all optional, flag-gated"]
        llm["OpenAI-compatible LLM<br/>OpenAI · LM Studio · Ollama"]
        wllm["WanGP LLM server<br/>wangp-llm-server/ · WanGP's own LLM engine"]
        wangp["WanGP MCP server<br/>image / video / audio models"]
        deepy["Deepy media assistant"]
        ffmpeg["ffmpeg / ffprobe"]
        pg[("PostgreSQL")]
    end

    user -->|HTTP| ui --> api --> svc
    svc --> agents
    svc --> data
    agents -.->|AI_PLANNING_ENABLED| llm
    agents -.->|"WANGP_LLM_ENABLED<br/>+ Planning engine"| wllm
    wllm -. "imports WanGP's modules,<br/>shares its weights" .-> wangp
    svc -.->|WANGP_MCP_ENABLED| wangp
    svc -.->|DEEPY_ASSIST_ENABLED| deepy
    svc -.->|FFMPEG_ENABLED| ffmpeg
    svc --> disk[/"Local filesystem<br/>./projects/:projectId/"/]
    data -. "scaffolded, not wired" .-> pg

    classDef opt stroke-dasharray: 5 5;
    class llm,wllm,wangp,deepy,ffmpeg,pg opt;
```

Dashed edges are **off by default**. Each is replaced by an in-process
deterministic mock so the whole product is exercisable with zero dependencies.
Project state is written to the local filesystem as JSON, alongside the rendered
media — see [§7.1](#71-where-data-actually-lives). Planning goes to one of two
runtimes: an OpenAI-compatible server, or WanGP's own language-model engine run
in a process of its own — see [§3.5a](#35a-where-planning-runs-an-openai-compatible-server-or-wangps-engine).

---

## 2. Layered architecture

Business logic lives only in the service layer. Route handlers resolve params,
validate with Zod, call a service, and return JSON.

```mermaid
flowchart TD
    subgraph UI["UI — app/, components/"]
        pages["New Project · Storyboard · Agentic Canvas ·<br/>Variant Review · Animatic · Generation Console ·<br/>Assembly · Settings · Help · About"]
    end

    subgraph API["API — app/api/**"]
        routes["Thin handlers:<br/>resolve params → Zod validate → service → JSON"]
    end

    subgraph SVC["Services — lib/services"]
        psvc["project-service<br/>lifecycle + all planning agents"]
        msvc["media-service<br/>scene generation + QC"]
        asvcAudio["audio-service<br/>music / SFX cues"]
        asvc["assembly-service<br/>rough cut, final cut, exports"]
        wsvc["wangp-service<br/>manifests + job queue"]
        lsvc["llm-runtime-service · wangp-llm-service<br/>planning runtime load / unload"]
    end

    subgraph CORE["Domain & adapters — lib/"]
        orch["agents/orchestrator<br/>storyboard pipeline"]
        aglayer["agents/*<br/>specialists + mock builders + registry"]
        provider["agents/llm/provider<br/>PlanningProvider · schema-hint"]
        wangp["wangp/<br/>client · factory · model-router · settings"]
        media["media/<br/>assembly · audio-mix · ffmpeg · refs · path-policy"]
        deepy["deepy/"]
        repo["db/ repository<br/>file ↔ in-memory"]
        schemas["schemas/ — Zod trust boundaries"]
        tel["telemetry/"]
        cfg["config.ts — feature flags"]
        exp["export/serialize"]
    end

    pages --> routes --> SVC
    psvc --> orch
    psvc --> aglayer
    psvc --> repo
    msvc --> wsvc
    msvc --> aglayer
    msvc --> repo
    asvcAudio --> wsvc
    asvcAudio --> repo
    asvc --> media
    asvc --> repo
    asvc --> exp
    wsvc --> wangp
    msvc --> lsvc
    provider --> lsvc
    orch --> aglayer
    aglayer --> provider
    SVC --> schemas
    SVC --> tel
    CORE --> cfg
```

| Layer | Responsibility | Rule |
|---|---|---|
| UI components | Presentation and interaction | No data access, no business rules |
| Route handlers | HTTP boundary, validation, delegation | Thin; validate then call a service |
| Services | All business logic and orchestration | Dependency-injected, testable |
| Agents | Creative reasoning, artifact production | Deterministic builder + optional LLM |
| Adapters | External systems behind an interface | Always paired with a mock |
| Cross-cutting | Config, schemas, telemetry | Imported everywhere; no upward deps |

### 2.1 Source layout

```mermaid
flowchart LR
    root["storyforge-ai/"]
    root --> app["app/ (routes + api)"]
    root --> comp["components/ (by surface)"]
    root --> lib["lib/"]
    root --> prisma["prisma/"]
    root --> scripts["scripts/ (smoke, probes)"]
    root --> wls["wangp-llm-server/ (Python sidecar)"]
    root --> tests["tests/ (Vitest)"]
    root --> e2e["e2e/ (Playwright)"]

    lib --> l1["config.ts · types.ts · presets.ts"]
    lib --> l2["schemas/"]
    lib --> l3["agents/ + agents/llm"]
    lib --> l4["services/"]
    lib --> l5["wangp/"]
    lib --> l6["media/"]
    lib --> l7["lora/ · deepy/"]
    lib --> l8["db/ · telemetry/ · export/"]
```

---

## 3. The agent team

Two distinct agent groups operate on a project, plus supporting agents on the
media path.

The canvas is where the first group becomes visible: one card per agent, each
holding the artifact it produced and the model that produced it, with the whole
run's decision history underneath. The five that run in dependency order are the
subject of §3.2.

![The agentic canvas, showing each agent's card, its artifact, the LLM that wrote it, and the decision history for the run](../public/screenshots/agentic-canvas.png)

### 3.1 Roster

| # | Agent | Module | Consumes | Produces | Schema | Invoked by |
|---|---|---|---|---|---|---|
| 1 | **Variant Explorer** | `canvas-agents.ts` | `Project` | 3 creative directions, each on a different `variantType` axis | `creativeVariantSchema[]` | `POST /generate-variants` |
| 2 | **World Builder** | `canvas-agents.ts` | `Project` + variant + cast + story plan (+ reference look) | World Bible | `worldBibleSchema` | `POST /generate-world-bible` |
| 3 | **Director** | `canvas-agents.ts` | `Project` + variant + cast + story plan + plans (+ explicitness directive) | Directorial plan | `directorialPlanSchema` | `POST /generate-directorial-plan` |
| 4 | **Cinematographer** | `canvas-agents.ts` | `Project` (incl. continuity mode) + variant + story plan + plans | Camera plan | `cinematographyPlanSchema` | `POST /generate-cinematography-plan` |
| 5 | **Art Director** | `canvas-agents.ts` | `Project` + variant + cast + story plan + plans (+ reference look) | Art direction plan | `artDirectionPlanSchema` | `POST /generate-art-direction-plan` |
| 6 | **Intake Producer** | `intake-agent.ts` | `Project` (+ selected variant) (+ reference look) | Creative brief | `creativeBriefSchema` | Orchestrator, step 1 |
| 7 | **Story Architect** | `story-architect-agent.ts` | `Project` + brief + the World Bible's rules, when there is one | Story plan, 1 beat per segment | `storyPlanSchema` | Orchestrator, step 2 |
| 8 | **Visual Bible** | `visual-bible-agent.ts` | `Project` + brief (+ reference look) | Continuity guide | `visualBibleSchema` | Orchestrator, step 3 |
| 9 | **Storyboard Artist** | `storyboard-agent.ts` | `Project` + brief + story plan + visual bible (+ explicitness directive) | Scene drafts, incl. `charactersPresent`, `wardrobeChanges`, `dialogueMode`, `dialogueIntent` and a dialogue draft | `sceneDraftSchema[]` | Orchestrator, step 4 |
| 9a | **Dialogue Writer** | `dialogue-agent.ts` | One scene card + mode targets (after voice-over) + allowed speakers + previous scene's finished lines + next scene's beat (+ Director's scene intent, creator's note) | That scene's `dialogueMode` and `dialogue` | `dialogueAnswerSchema` | Orchestrator, step 4a, when `dialogueRequired` (with a project `dialogueDepth` of `full`/`brief`, that mode is locked on every scene with someone in it, and `full` also rewrites in-range drafts); `POST /dialogue/rewrite` |
| 9b | **Scene State Reader** | `scene-state-agent.ts` | Up to six finished cards (title, beat, action, visibility, transition) + the state the scene before them ended in | Per scene: people, hands, restraints and objects at both ends, and quoted changes, on `ProjectRecord.sceneStates` | `sceneStateAnswerSchema` | `ensureSceneStates` before every prompt pass, only where `physicalChecksOn(project)` and only for cards whose fingerprint moved; `POST /scenes/{id}/state` for one card |
| 9c | **Physics Check** | `pose-review-agent.ts`, `pose-fix-agent.ts`, `pose-settle.ts` | Up to six cards, or six scenes' keyframe prompts, with the cards they carry on from; to correct one, that text and its card | Quoted clashes on `ProjectRecord.poseReviews`; corrections, with the text each replaced, on `poseFixes` | `pose-review.ts` | Only where `physicalChecksOn(project)`: the orchestrator settles cards before the prompt pass; `checkWhatWasWritten` settles prompts once they are saved; `POST /physics` and `POST /physics/{sceneId}` by hand — see [4.2b](#42b-scene-check) |
| 10 | **Image Prompt Engineer** | `prompt-agents.ts` | `Project` + scene draft + **previous end-frame prompt** + visual bible + **this scene's cast** + plan slices + wardrobe state | Start/end frame prompts + negative | subset of `scenePromptsSchema` | Orchestrator, step 5 |
| 11 | **Video Prompt Engineer** | `prompt-agents.ts` | as above, but the cast arrives as **names only** — the start frame already carries the likeness | Motion prompt + negative + checklist | subset of `scenePromptsSchema` | Orchestrator, step 5 |
| 12 | **Audio Director** | `audio-agents.ts` | `Project` + scene refs | Audio plan, music/SFX cues | `audioPlanSchema` | `POST /generate-audio-plan` |
| 13 | **Creative Critic (QC)** | `qc-agent.ts` | `Scene` + `SceneAttempt` + the people in the scene and the previous scene (`review-context.ts`) (+ keyframes when `OPENAI_VISION_MODEL` is set) | Pass/fail, severity, regen notes | `qcResultSchema` | `media-service`, only when `project.qcEnabled` |
| 13a | **Scene Check** | `scene-check.ts`, `scene-check-fix.ts` | Card, prompts, people, wardrobe, rule findings (+ deep: story beat, intent, shot plan, neighbouring frames, rendered keyframes) | Quoted findings; a single-field fix on request | `sceneCheckSchema`, `modelCheckSchema` | `POST /scene-checks`, on demand only — see [4.2b](#42b-scene-check) |
| 14 | **Concept Reader** | `concept-reader.ts` | `Project` + uploaded **reference** images | Written description of the look | `conceptVisualsSchema` | `POST /read-concept-images`, and automatically by `resolveConceptVisuals` when stale |
| 15 | **Concept Fidelity Check** | `concept-fidelity.ts` | `Project.concept` + uploaded **render** frames | Findings only, no description | `conceptFidelitySchema` | `POST /concept-fidelity`, on demand |
| — | **Concept Expander** | `concept-enhancer.ts` | `Project.concept` as typed, plus running time, style, tone, audience, creative mode | A fuller concept, returned as a suggestion — never written back on its own | `{ concept: string }` | `POST /api/concept/enhance`, from the New Project form |
| — | **Deepy assistant** | `deepy/deepy.ts` | Media path + action | Inspection/suggestion text | — | `POST /scenes/{id}/deepy` |
| — | **Animatic builder** | `mock-audio.ts` | Storyboard snapshot | Animatic plan | `animaticPlanSchema` | `POST /generate-animatic` |

`lib/agents/registry.ts` is the declarative roster surfaced in the UI; it also
carries `wangp_settings` (WanGP Producer) as a phase-3 descriptor whose behaviour
is currently implemented directly by `wangp-service` + `lib/wangp/settings.ts`
rather than as a standalone agent module.

**Schemas sent to a local model must not carry string length bounds.** llama.cpp
compiles the JSON schema into a GBNF grammar to constrain decoding, and
`minLength`/`maxLength` have no grammar: LM Studio answers `400 Failed to
initialize samplers: failed to parse grammar`, which names neither the schema nor
the field and reads as a dead server. Check length after the answer arrives
instead. `scenePromptsSchema`, which the prompt agents send, carries no bounds;
the `.max()` variants in `scenePromptsPatchSchema` validate hand edits over HTTP
and never reach a model.

### 3.1.1 Concept images: two kinds, two agents, one of them isolated

A project can hold up to six images that describe the piece rather than a
character in it. Each carries the kind it was uploaded as, and the kind decides
what the image is allowed to do.

| Kind | What it is | Read by | Reaches a prompt |
|---|---|---|---|
| `reference` | A picture from outside the project whose look you want | Concept Reader | Yes, via `conceptVisuals` |
| `render` | A frame this pipeline produced | Concept Fidelity Check | **No** |

`conceptVisuals` reaches the Intake Producer, Visual Bible, World Builder and
Art Director, via `conceptVisualsDirective` and `conceptVisualsPayload` in
`lib/agents/concept-visuals.ts`. It deliberately does **not** reach the
Storyboard Artist: that prompt already stacks five directives on a 93-line base,
and the artist reads the Visual Bible, so the look arrives through the bible
rather than as a sixth. A test asserts `storyboard-agent.ts` never mentions it.

`resolveConceptVisuals` in `project-service.ts` reads the references whenever a
storyboard or canvas agent runs and the stored reading is missing or came from a
different set of files. Currency is decided by `conceptVisuals.sources` rather
than a timestamp: no clocks, and adding or removing an image invalidates the
reading exactly when it should. This is why there is no ordering rule for the
creator to learn — an undocumented "visit Settings first" requirement would be a
defect, not a workflow.

**Precedence.** Where a reference disagrees with the concept, the concept wins,
and the contested field is removed from the payload entirely rather than
annotated. `conceptContradictionSchema` therefore tags each disagreement with
the field it concerns; matching prose against values to infer that would fail
quietly, and in the direction of letting the contested value through. A
contradiction that cannot be attributed (`field: "other"`, which is what legacy
prose parses to) scrubs nothing, because guessing would withhold the wrong one.

The distinction was not in the original design. It was added after pointing the
Concept Reader at the project's own frames and reading what came back: a `mood`
noticeably softer than the concept asks for, and a `wardrobe` reading that
describes more coverage than the concept specifies.

Both readings were accurate. That is the problem. **A render records what the
pipeline settled for, not what was asked for.** Feeding a description of one into
the Visual Bible starts the next generation from the last one's retreat — every
step small, defensible, and always in the direction of less.

So the two paths do not share an agent, and `conceptFidelitySchema` has no
`palette`, `wardrobe`, `mood`, `lighting`, `setting` or `subjects` field. The
isolation is structural rather than a directive somebody has to remember: there
is nothing in the report to route. A test asserts those fields stay absent.

Nothing in the pixels tells a reference from a render, so the kind is required
at upload and never inferred. A bare filename stored before the split existed is
read as a `render` — the conservative direction, since being wrong that way
costs a missing detail rather than a corrupted look.

### 3.1.2 Concept Fidelity Check vs the QC agent

They overlap on execution defects and differ on the thing that matters: what the
frame is measured against.

| | QC agent | Concept Fidelity Check |
|---|---|---|
| Measured against | The scene card | The typed concept |
| Scope | One scene's keyframes | Any frames, in one call |
| Catches drift in the card | No — the card is its yardstick | Yes |
| Cross-scene continuity | No | Yes |
| When | Automatic, during generation | On demand |
| Output | Verdict + regeneration instructions | Findings only |
| Feeds the pipeline | Yes, drives regeneration | No |

QC's prompt says *"judge what you can actually see in them against the scene
card and prompts"*. The scene card is a downstream artefact, written by the
Storyboard Artist from the concept, and it can lose what was asked for before a
single pixel exists. A card written without the men in shot, rendered
faithfully, **passes QC** — correctly, because the render matches the card. Only
the concept still holds the original intent, and nothing else in the pipeline
ever looks back at it.

The second gap is structural. QC sees one scene, so it cannot notice that scene
1 has three men and scene 3 has four, however good the model is: the two frames
are never in the same call. The fidelity check receives them together.

### 3.2 Full agent interconnection map

This is the complete picture of who feeds whom. Solid edges are **artifact
dependencies enforced in code**; dotted edges carry a *gate* rather than content —
the thing at the arrowhead is withheld unless the source says otherwise. The canvas
plans were originally advisory (read by a creator, never threaded into a callee's
payload); they are now threaded into the storyboard pipeline, whole for the planning
agents and sliced per scene for the prompt agents.

The **amber band** is the part that most often surprises people: by the time a
prompt agent runs, a good deal of its input has been resolved *for that one scene*
— who is in it, what they are wearing at each end of it, and which model family the
prompt is being written for. None of that is visible in the agent roster, because
none of it is an agent.

```mermaid
flowchart TB
    P["Project record<br/>concept · duration · style · tone · audience ·<br/>segmentCount · model pins · flags"]
    CAST["Character library<br/>pinned cast · descriptions ·<br/>reference photos · face-swap opt-in"]

    subgraph CANVAS["Agentic Canvas — independent, project-scoped, re-runnable"]
        VE["1 Variant Explorer<br/>→ CreativeVariant[]"]
        SEL{{"Creator selects<br/>one direction"}}
        WB["2 World Builder<br/>→ WorldBible"]
        DIR["3 Director<br/>→ DirectorialPlan"]
        CIN["4 Cinematographer<br/>→ CinematographyPlan"]
        ART["5 Art Director<br/>→ ArtDirectionPlan"]
    end

    subgraph PIPE["Storyboard Orchestrator — single sequential transaction"]
        IN["6 Intake Producer<br/>→ CreativeBrief"]
        SA["7 Story Architect<br/>→ StoryPlan"]
        VB["8 Visual Bible<br/>→ VisualBible"]
        SB["9 Storyboard Artist<br/>→ SceneDraft[]<br/>incl. charactersPresent · wardrobeChanges · dialogueMode"]
        DW["9a Dialogue Writer<br/>→ dialogue per scene, in order"]
        FOLD["foldWardrobeChanges<br/>→ project.wardrobeChanges"]
        IP["10 Image Prompt Engineer<br/>→ start/end frame prompts"]
        VP["11 Video Prompt Engineer<br/>→ motion prompt + checklist"]
        SNAP["storyboardSnapshotSchema.parse<br/>brief + visualBible + scenes"]
    end

    subgraph PER["Per-scene context — resolved inside attachScenePrompts"]
        SC["charactersInScene()<br/>→ who is in THIS shot"]
        WT["wardrobeTimeline()<br/>→ outfit at each frame"]
        FAM["familyOf(model pin)<br/>→ per-family directive"]
        EXP["explicitnessDirective()<br/>→ from audience + tone"]
    end

    subgraph POST["Downstream consumers"]
        AD["12 Audio Director<br/>→ AudioPlan + cues"]
        AN["Animatic builder<br/>→ AnimaticPlan"]
        GEN["media-service<br/>→ SceneAttempt"]
        QC["13 Creative Critic / QC<br/>→ QCResult"]
        ASM["assembly-service<br/>→ FinalCutPlan + cut"]
    end

    P --> VE --> SEL
    P --> WB
    P --> DIR
    P --> CIN
    P --> ART
    CAST -->|"locked descriptions"| WB
    CAST --> DIR
    CAST --> ART

    SEL -->|"selectedVariant.name appended<br/>to brief.constraints"| IN
    P --> IN
    IN -->|CreativeBrief| SA
    IN -->|CreativeBrief| VB
    P --> SA
    P --> VB
    IN --> SB
    CAST -->|"full cast sheet"| SB
    SA -->|"segmentBeats[i] → scene.storyBeat<br/>emotionalProgression[i]"| SB
    VB -->|"continuity + negative rules"| SB
    SB --> FOLD
    SB -->|"dialogueMode · draft lines"| DW
    DW -->|"finished dialogue"| VP
    FOLD -->|"declared changes persisted<br/>before any prompt is written"| WT
    SB -->|SceneDraft| SC
    CAST --> SC
    P -->|"audience · tone"| EXP
    P -->|"imageModel · videoModel"| FAM
    P -->|"characterWardrobe"| WT

    SC -->|"this scene's cast only"| IP
    SC -->|"names only"| VP
    WT -->|"wardrobeAt.start / .end<br/>appended last"| IP
    WT -->|"change clause, if depicted"| VP
    FAM --> IP
    FAM --> VP
    EXP --> DIR
    EXP --> SB
    EXP --> IP
    EXP --> VP
    SB -->|SceneDraft| IP
    SB -->|SceneDraft| VP

    IP --> SNAP
    VP --> SNAP
    IN --> SNAP
    VB --> SNAP

    SNAP -->|"scene ids + durations"| AD
    SNAP -->|"prompts + transitions"| AN
    SNAP -->|"scene.prompts"| GEN
    SC -.->|"gates reference photos<br/>and the face swap"| GEN
    CAST -.->|"image_refs, unless<br/>useCharacterReferenceImages is false<br/>(video: videoCharacterReferences)"| GEN
    GEN -->|"attempt paths"| QC
    QC -->|"pass → generated<br/>fail → needs_review"| GEN
    GEN -->|"approved clips"| ASM
    AD -->|"approved music/SFX cues"| ASM

    WB -->|"locations · continuity constraints<br/>forbidden contradictions"| VB
    DIR -->|"sceneIntent[n] → scene.sceneObjective"| SB
    CIN -->|"sceneShotPlans[n] → scene.cameraMovement<br/>lighting + camera language"| VB
    ART -->|"production design · wardrobe · props"| VB
    DIR -->|"sceneIntent[n] (per-scene slice)"| IP
    DIR -->|"sceneIntent[n] (per-scene slice)"| VP
    CIN -->|"sceneShotPlans[n] (per-scene slice)"| IP
    CIN -->|"sceneShotPlans[n] (per-scene slice)"| VP
    ART -->|"capped global style suffix"| IP
    ART -->|"capped global style suffix"| VP

    classDef canvas fill:#12202e,stroke:#38bdf8,color:#e2e8f0;
    classDef pipe fill:#1f2937,stroke:#6366f1,color:#e5e7eb;
    classDef post fill:#1e1b2e,stroke:#a78bfa,color:#e5e7eb;
    classDef per fill:#2a1f12,stroke:#f59e0b,color:#f5f5f4;
    class VE,WB,DIR,CIN,ART canvas;
    class IN,SA,VB,SB,FOLD,IP,VP,SNAP pipe;
    class SC,WT,FAM,EXP per;
    class AD,AN,GEN,QC,ASM post;
```

**Key structural facts this diagram encodes:**

1. **Only the storyboard pipeline threads shared state.** `AgentContext` in
   `lib/agents/types.ts` carries `project`, `selectedVariant`, `cast`, `plans`,
   `brief`, `storyPlan`, `visualBible`, `sceneDrafts` and is mutated in place as
   each agent completes. Later agents read what earlier agents wrote.
2. **Canvas agents are deliberately independent to *produce*, but their output is
   consumed.** World Builder, Director, Cinematographer, and Art Director can be
   run in any order, any number of times, and never block one another — none of
   them reads another's output directly. They do receive the pinned cast, the
   selected variant and whatever plans already exist, so a later run sees more
   than an earlier one. Whatever is on the `ProjectRecord` at `generateStoryboard`
   time is threaded into the pipeline by `lib/agents/creative-context.ts`. The
   Story Architect gets one thing from the canvas: the World Bible's
   `universeRules`, `continuityConstraints` and `forbiddenContradictions`, as
   `worldRules` (`lib/agents/world-rules.ts`). They rank below the concept, the
   brief and approved requirements, and a rule naming a numbered segment is left
   out, because it restates the arc the bible was written beside.
3. **Plan context is budgeted, not dumped.** Planning agents (Visual Bible,
   Storyboard Artist) receive the plan documents whole — they run once and emit
   prose. Prompt agents receive only `sceneIntent[n]` and `sceneShotPlans[n]` for
   their own scene plus a capped global style suffix, because a render prompt
   that buries the subject and action behind pages of world-building loses
   adherence. This is what the per-scene maps in `directorialPlanSchema` and
   `cinematographyPlanSchema` exist for.
4. **The prompt agents work per scene, not per project.** The amber band is the
   part most easily missed: what a prompt agent receives is resolved *for that one
   scene* before the call. `charactersInScene` decides who the scene carries, and
   `charactersInFrame` narrows that again to the people a *given frame* names —
   because a card and a frame disagree constantly, and a description appended for
   somebody the shot excludes hands their clothes to whoever is in it. The same
   narrowing gates the reference photograph and the face swap. `wardrobeTimeline`
   supplies the outfit at each frame, which is written **inside the clause
   describing that person** rather than stated after them: an outfit on its own is
   an attribute with no anchor, and on a three-person shot it lands on whichever
   body can wear it. `familyOf` makes the system prompt depend on the *pinned
   model*, so two projects send different instructions to the same agent. Only the
   image prompt gets the cast sheet; the clip prompt gets names, because it renders
   from a frame that already carries the likeness.
5. **Description length is rationed, and the ration belongs to the shot.** A model
   divides its attention roughly by how much is written about each person. One
   character described at four times the length of the subject was rendered twice
   while another was dropped from the frame entirely, and the same shot with
   compact descriptions came back correct first time. `castSheet` therefore trims
   each person to a share of a fixed budget — generous for a two-hander, terse for
   a crowd, with a floor below which nobody would be identifiable. Planning agents
   are exempt: they are writing the record of what a character looks like.
6. **Nothing in a render prompt states an absence.** A text encoder has no
   operator for "no", so "black silk trousers, no shirt" embeds *shirt* and the
   render produces one. `positiveGarments` rewrites absent garments as bare skin,
   drops any other absence a wardrobe line states ("with no eye holes, no
   stitching"), and anything still phrased as an absence is copied into the
   negative prompt by `withNegatedTraits`, where a sampler can act on it. Where
   that negative actually reaches the render (`negativePromptReaches`),
   `routeNegative` also takes the matching "with no …" phrases out of a
   keyframe's positive text (`withoutNegatedModifiers`): live, a mask written
   "with no eye holes" rendered eye holes in frame after frame even with "eye
   holes" in the negative. Headcount sentences ("No people are in frame") and
   verbs ("without moving") are left alone. The same rule explains why
   character-scoped exclusions are stripped: a negative prompt has no addressee,
   so "dark skin for <character>" suppresses dark skin for everybody in the frame.
   Things that stay on a bare body — a mask, a hood, a collar — are a nude state
   with detail (`keptOnOnly`), so a visual-bible man "naked but for a plain black
   leather mask" carries the mask through the timeline and gets
   "<name> is nude except for …" when a frame leaves it out; before, a mask was
   not an outfit and "naked" read as a change of clothes, and the timeline held
   nothing.
7. **Some state flows backwards.** `foldWardrobeChanges` lifts costume changes the
   Storyboard Artist declared onto the project *before* any prompt is written,
   because a change carries forward to every later scene and so cannot live on the
   scene that declared it. Anything already set by hand wins.
8. **Conflicts resolve by stated precedence.** Pinned character library entries
   beat the Visual Bible, which beats the Art Direction, Cinematography and World
   Bible plans. `precedenceDirective()` states this in the system prompt and the
   deterministic builders apply the same order, so the resolution does not vary
   scene to scene.
9. **The selected variant carries its substance.** `selectVariant` sets
   `selectedVariantId`; `generateStoryboard` looks the variant up and the
   orchestrator appends its name, summary, hook, story angle, visual style and
   risks to `brief.constraints`. Every later agent reads the brief, so the chosen
   direction propagates throughout.
10. **Prompt agents fan out per scene.** `attachScenePrompts` loops the drafts and
   makes *two* provider calls per scene — image then video — so a project with
   N segments issues up to `4 + 2N` LLM calls for one storyboard run. A single
   scene can be rewritten on its own (`regenerateScenePrompts`) for two calls: the
   loop still walks every scene, because wardrobe carries forward and a seam is
   matched against the prompt before it, but only the named scene is rewritten.
11. **QC forms the only feedback loop.** Its verdict sets scene status, which gates
   whether the creator regenerates or approves; approval gates assembly.
12. **Plan influence is bound at storyboard-generation time, not at render time.**
   This is the most important temporal property in the system and the easiest to
   miss. `generateStoryboard` reads `record.worldBible`, `record.directorialPlan`,
   `record.cinematographyPlan` and `record.artDirectionPlan` *once*, and their
   content is baked into `scene.prompts.*`. `media-service` then reads nothing but
   those prompt strings — it never dereferences a plan. The practical consequence:

   ```
   canvas plans ──(read once, at generateStoryboard)──▶ scene.prompts.* ──▶ WanGP
   ```

   A plan generated *after* the storyboard therefore has **zero effect on rendering**
   until the storyboard is regenerated, even though the Agentic Canvas shows it as
   `ready`. Because this is a silent no-op, `components/storyboard/creative-plans-panel.tsx`
   compares the newest `*_plan.generated` / `world_bible.generated` history entry
   against the newest `storyboard.generated` entry and marks any plan that post-dates
   the storyboard as *not applied yet*, with a regenerate action. Scene ids are
   deterministic (`<projectId>-scene-NNN`), so regenerating preserves attempts,
   media and per-scene LoRA overrides when the scene count is unchanged.
13. **Not every canvas agent reaches a rendered frame.** Audio Director feeds the
    audio plan, cues and assembly only. The Animatic builder consumes stills that
    already exist. Variant Explorer influences rendering only indirectly, via the
    brief constraints of a storyboard generated after selection. Among the canvas
    agents only World Builder, Director, Cinematographer and Art Director alter
    image and video prompts — though the character library, the wardrobe timeline,
    the audience and tone, and the pinned model all do so as well, without being
    agents at all.
14. **Planning calls are serialized against a local provider.** `getPlanningProvider()`
    wraps every call in a process-wide promise chain when `OPENAI_BASE_URL` is set
    or WanGP's engine is enabled.
    A local model serves one request at a time, so overlapping calls are slower at
    best and exhaust VRAM at worst — and the canvas previously disabled only the
    button that was clicked, so four agents could be started at once. Wrapping at
    the composition boundary rather than inside the provider serializes every
    consumer by construction, including `attachScenePrompts`' `2N` fan-out and a
    second browser tab. A hosted API has no session limit and would only be slowed,
    so the chain is skipped there. A predecessor's rejection is swallowed so one
    failed agent cannot strand everything queued behind it.

    The canvas's **Run core agents** control queues the four plan agents in
    dependency order, then optionally the storyboard, in `lib/services/canvas-queue.ts`.
    It was a loop in the browser until it became clear what that cost: every agent
    is minutes of work on a local model, so a refresh or a navigation abandoned
    every agent that had not started — silently, while the one in flight finished
    server-side and kept the screen looking busy. Same shape as the scene queue now:
    one worker pinned to `globalThis.__storyforgeCanvasQueue`, and clients polling
    `GET /api/projects/{id}/canvas-run`. Survives navigation and browser restarts,
    not a Node restart.

    With `DURABLE_TASKS=true` the run instead goes through
    `lib/services/canvas-task-queue.ts` onto the SPEC-008 task file, which does
    survive a Node restart. Exactly one of the two owns a project: the legacy
    queue refuses to enqueue while the flag is on.

    A failure stops that project's remaining agents rather than pressing on, since
    a later plan written against a missing earlier one is not what was asked for.

### 3.3 Orchestrator sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as Creator
    participant API as POST /generate-storyboard
    participant PS as project-service
    participant OR as orchestrator
    participant IN as Intake Producer
    participant SA as Story Architect
    participant VB as Visual Bible
    participant SB as Storyboard Artist
    participant PR as Image + Video Prompt Agents
    participant LLM as PlanningProvider
    participant DB as repository

    U->>API: POST
    API->>PS: generateStoryboard(id)
    PS->>PS: look up selectedVariantId in record.variants
    PS->>OR: runStoryboardOrchestrator(project, {selectedVariant})
    OR->>OR: getPlanningProvider() → provider or null
    Note over OR: logEvent agent.run · mode = ai:providerName or mock

    OR->>IN: intakeAgent(ctx, provider)
    IN->>LLM: generateJson(INTAKE_SYSTEM, {project})
    LLM-->>IN: CreativeBrief or null → deterministic fallback
    IN-->>OR: ctx.brief
    OR->>OR: append "Selected direction: X" to brief.constraints

    OR->>SA: storyArchitectAgent(ctx, provider)
    SA->>LLM: generateJson(system(segmentSeconds, segmentCount), {project, brief})
    Note right of SA: long pieces: opening window only,<br/>then continuations until every<br/>segment has a beat and an emotion
    SA-->>OR: ctx.storyPlan

    OR->>VB: visualBibleAgent(ctx, provider)
    VB->>LLM: generateJson(VISUAL_BIBLE_SYSTEM, {project, brief})
    VB-->>OR: ctx.visualBible

    OR->>SB: storyboardAgent(ctx, provider)
    Note right of SB: throws if brief, storyPlan,<br/>or visualBible are missing
    loop every STORYBOARD_CARDS_PER_CALL scenes (default 4)
        SB->>LLM: generateJson(system, {shared project, brief, visual bible, plans,<br/>then this batch's beats, scene intents, shot plans,<br/>previous scene, batchInstructions})
        Note right of SB: a card the batch omits is filled<br/>from the builder, not the whole batch
    end
    SB-->>OR: ctx.sceneDrafts

    opt project.dialogueRequired
        loop each scene, in order — skipped when silent or the draft already fits
            OR->>LLM: generateJson(dialogueWriterSystem, {scene, targets, allowedSpeakers,<br/>previousSceneDialogue, nextSceneBeat, revisionNeeded?})
            Note right of OR: up to 3 attempts, each told why the last failed;<br/>closest usable attempt kept, else the draft
        end
    end

    OR->>OR: foldWardrobeChanges(project, drafts, cast)
    Note right of OR: costume changes the story called for<br/>reach the project before prompts are written

    loop for each scene draft
        OR->>PR: attachScenePrompts(project, drafts, provider, {cast, plans, only?, existing?})
        PR->>PR: charactersInScene(draft, cast) · wardrobeTimeline.get(draft.id)
        PR->>LLM: generateJson(composed system, {project, scene, sceneCast, wardrobe, plan slices})
        PR->>PR: gateImagePrompt → one retry with the reason, then repair
        PR->>LLM: generateJson(composed video system, same payload)
        PR-->>OR: Scene = draft + prompts
    end

    OR->>OR: storyboardSnapshotSchema.parse(brief, visualBible, scenes)
    OR-->>PS: StoryboardSnapshot
    PS->>DB: update record · status = storyboard_ready · history entry
    API-->>U: ProjectRecord
```

### 3.4 Agent contracts in detail

| Agent | System prompt constant | Provider result accepted when | Deterministic fallback |
|---|---|---|---|
| Intake Producer | `INTAKE_SYSTEM` | parses as `creativeBriefSchema` | `buildCreativeBrief` |
| Story Architect | `storyArchitectSystem(segmentSeconds, segmentCount)` + directives ‡ | parses, **and** `segmentBeats.length === segmentCount` *after* the continuation rounds | `buildStoryPlan` |
| Visual Bible | `VISUAL_BIBLE_SYSTEM` | parses as `visualBibleSchema` | `buildVisualBible` |
| Storyboard Artist | `storyboardSystem(segmentSeconds, dialogueRequired)` + directives † | parses, per batch of `STORYBOARD_CARDS_PER_CALL`; a dialogue mode it cannot read is dropped and inferred, not rejected | `buildSceneDrafts`, per missing card |
| Dialogue Writer | `dialogueWriterSystem(project, targets, speakers, lockMode)` | every speaker resolves to someone in the scene, the mode is an allowed demotion (never a promotion, never when the creator locked it), and `lintDialogue` passes for that mode | the closest usable attempt (`hybrid`), else the storyboard's draft |
| Image Prompt | `IMAGE_PROMPT_SYSTEM` + directives † | parses the picked subset of `scenePromptsSchema` **and** clears the acceptance gate ([§4.3](#43-the-prompt-acceptance-gate)) | `buildImagePrompts` |
| Video Prompt | `videoPromptSystem(segmentSeconds)` + directives † | parses the picked subset | `buildVideoPrompts` |
| Variant Explorer | `VARIANT_EXPLORER_SYSTEM` | parses **and** returns at least one variant; duplicate axes are repaired rather than rejected | `buildVariants` |
| World Builder | `WORLD_BUILDER_SYSTEM` | parses as `worldBibleSchema` | `buildWorldBible` |
| Director | `DIRECTOR_SYSTEM` + directives ‡ | parses as `directorialPlanSchema` | `buildDirectorialPlan` |
| Cinematographer | `CINEMATOGRAPHER_SYSTEM` + directives ‡ | parses as `cinematographyPlanSchema` | `buildCinematographyPlan` |
| Art Director | `ART_DIRECTOR_SYSTEM` | parses as `artDirectionPlanSchema` | `buildArtDirectionPlan` |
| Audio Director | `AUDIO_DIRECTOR_SYSTEM` | parses **and** `sceneAudioCues.length === scenes.length` | `buildAudioPlan` |
| QC | `QC_SYSTEM` | parses as `qcResultSchema` | `evaluateQc` |

† The prompt agents no longer have a single system constant. Theirs is composed at
call time from the base prompt plus `explicitnessDirective`, `wardrobeChangeDirective`,
`imagePromptDirective`/`videoPromptDirective` (which depend on the *pinned model
family*), `seamDirective`, `castSystemDirective` and `precedenceDirective`. Two
projects therefore send materially different system prompts to the same agent.

‡ The three windowed agents — Story Architect, Director, Cinematographer — compose
theirs from a shared base plus `firstWindowDirective` and, on every continuation,
`windowPlacementDirective` and `windowBeatsDirective`
([§3.7](#37-long-per-segment-artifacts-are-written-a-window-at-a-time)). The base
carries `dontRestateDirective` so the continuations inherit it too.

**Realistic projects get physical wording rules.** `physicalWordingDirective()`
(`lib/agents/physical-wording.ts`) appends one rule each to the World Builder
(relations rather than invented measurements), Story Architect (a failed attempt
shows its cause), Storyboard Artist (a hand is at the height of what it reaches
for) and, when there is a World Bible, the Director and Cinematographer (repeat
its facts, never rework them). `isRealisticStyle()` decides from the free-text
`style`, so an animated, illustrated, fantasy or surreal project is left alone.

**Three image models are told what kind of picture it is first.** Qwen Image 2.1,
MiniMax H3 Image and FLUX 3 ask for that in their makers' guides, and their directives
now say so. Asking was not enough before (6 of 36 saved Qwen 2.1 prompts did it), so
`withPictureOpening()` (`lib/agents/picture-opening.ts`) adds it in `buildImageManifest`
from the project's `style` and `aspectRatio` when it is missing. It is never stored: a
scene that inherits the previous closing prompt compares it byte for byte. An edit still
opens on the edit, a style that could be any medium gets no opening, and the render-time
checks read the prompt without it because they take the camera angle from the first
words. `withLetteringRule()` adds MiniMax's "contains no text" sentence on H3 Image, after
the exclusions are routed, since a "text" exclusion would otherwise rewrite it. MiniMax's
`<Subject N>` format for reference photos and FLUX 3's position boxes were rendered side by
side (two seeds each) and left out: neither was clearly better.

**Counts are reached, not demanded.** Three of these used to reject a whole
artifact for being short, which on the arc meant discarding the logline, the
progression and every beat the model *did* write. The count is now a last check
after the agent has been given the chance to finish: the arc and the two per-scene
plan maps are written a window at a time, the storyboard is batched with per-card
fallback, and a variant set with duplicate axes is repaired in place. Whatever
shortfall survives is still reported as `short_collection` with the real remaining
count rather than papered over.

Segment length is **interpolated into the prompt** rather than hard-coded, because
telling a model "20-second segments" for an 8-second project produces beats with
far more action than the rendered clip can hold.

### 3.5 How an agent actually executes

Every agent follows the identical shape, which is what makes the parity rule
enforceable:

```mermaid
flowchart TD
    A["agentFn(ctx, provider)"] --> B{"provider present?"}
    B -->|"no — AI_PLANNING_ENABLED off,<br/>or no key and no base URL"| Z["deterministic builder"]
    B -->|yes| C["withSchemaHint(system, schema)<br/>append literal key list"]
    C --> D["chat.completions.create<br/>response_format from ladder"]
    D --> E{"HTTP ok?"}
    E -->|"format rejected"| F["step down ladder<br/>json_schema → json_object → text"]
    F --> D
    E -->|"other failure"| Y["logEvent agent.llm.failed<br/>reason=request_failed"] --> Z
    E -->|ok| G{"content present?"}
    G -->|"no"| Y2["empty_response<br/>+ finish_reason + reasoning chars"] --> Z
    G -->|yes| H["extractJsonObject<br/>strip &lt;think&gt;, unwrap code fence,<br/>slice outermost braces"]
    H --> I{"parsed?"}
    I -->|no| Y3["unparseable_json<br/>hint: raise OPENAI_MAX_TOKENS"] --> Z
    I -->|yes| J["schema.safeParse"]
    J -->|fail| Y4["schema_mismatch<br/>+ first 5 issue paths"] --> Z
    J -->|pass| K{"agent-specific<br/>invariant, e.g. count"}
    K -->|fail| Z
    K -->|pass| L["typed artifact"]
    Z --> L
```

Notable design points:

- **Schema hint injection** (`agents/llm/schema-hint.ts`) renders a compact,
  lossy key list from the Zod schema and appends it to the system prompt. Agent
  prompts name schemas the model has never seen; without the hint, small local
  models return plausible JSON with the wrong keys.
- **Response-format ladder** — `json_schema` → `json_object` → `text`. The rung is
  negotiated once per process and steps down permanently when a server rejects a
  format or accepts it but returns no content. `resetResponseFormat()` restores it.
- **Repair before rejection.** Without a grammar (`json_object`, `text`) a model can
  drop the quotes around a key or leave a trailing comma. `extractJsonObject` tries
  `repairJson` — string-aware: a bare identifier is quoted only where a key belongs,
  a comma before `}`/`]` is dropped — before calling the reply unparseable, and logs
  `agent.llm.json_repaired` when it does.
- **The storyboard asks the model only for what it authors.** Ids, numbering,
  timing and status are derived from the project's segmentation after every batch,
  so the model-facing card schema omits them; a card that left one out used to
  reject its whole batch. A batch whose reply was `unparseable_json` or
  `schema_mismatch` is requested once more (`storyboard.batch_retried`) — never one
  that timed out. Scenes still written by the builder are recorded by id on
  `storyboard.fallbacks[].scenes`, which the Storyboard banner and the scene cards
  read, and `rewriteSceneCards` writes chosen cards again with the same requests,
  previewed through the card-feedback flow (`POST /cards/rewrite`, accepted with
  `rewritten: true`, which clears the flag).
- **Every failure is logged with a reason** (`sdk_missing`, `request_failed`,
  `format_unsupported`, `empty_response`, `unparseable_json`, `schema_mismatch`)
  so a silent fallback is diagnosable rather than looking like success.
- **The SDK is a guarded dynamic import**, so a missing `openai` package degrades
  to deterministic output instead of crashing the build.

### 3.5a Where planning runs: an OpenAI-compatible server, or WanGP's engine

The provider above speaks one protocol — OpenAI chat completions — to one of two
runtimes, chosen per call:

| | **Server** (default) | **WanGP engine** |
|---|---|---|
| What it is | `OPENAI_BASE_URL`: LM Studio, Ollama, llama.cpp, or OpenAI | WanGP's own LLM harness (the one behind Deepy and its prompt enhancer), wrapped by `wangp-llm-server/` |
| Install | A separate app and its own copy of every model | Nothing beyond WanGP; reuses the weights WanGP already downloaded |
| Speed (RTX 5070 Ti, Qwen4 35B-A3B IQ4_XS) | ~35 tok/s as configured, ~70 tuned | ~130–170 tok/s; prompt reading 5–6× faster |
| Models | Any; one per stage | One, for every stage |
| Images | Through the vision model | The same model, through WanGP's vision path: one question per call, greedy, no thinking |
| Thinking | LM Studio's Reasoning Budget, set in LM Studio | `thinking_budget` per request, from Settings |
| Structured output | `json_schema` (grammar-constrained) | `json_object`; answers still schema-validated |
| Unload | `lms unload --all` | End the process |
| Contract | A published API | WanGP's internal Python modules |

**Why the speed differs.** LM Studio's llama.cpp places mixture-of-experts weights
by whole layer, and every expert left on the CPU is computed there for every token.
WanGP keeps the experts a model actually uses on the GPU *from every layer*, streams
the rest from pinned RAM, and runs model-specific kernels with CUDA graphs and
speculative decoding. On a 16 GB card that is the difference between a model that
mostly runs from system RAM and one that mostly runs from VRAM.

**Selection.** `planning-model-settings-service.getPlanningEngine()` resolves the
saved `engine` (Settings → AI planning models → Planning engine), else
`PLANNING_ENGINE`, and answers `wangp` only while `WANGP_LLM_ENABLED` is set —
so a saved choice cannot strand planning on a machine where the engine was
switched off. Like the model, it is read **per call**: switching applies to the next
call of a running batch without a restart. With `wangp` selected the view reports
the engine's single model for every stage *and* as the vision model, so
`visionIsSeparateModel()` is false and callers send images straight to the
planning model. `getWangpThinkingBudget(stage)` — the stage's own budget, else the
saved default, else `WANGP_LLM_THINKING_BUDGET` — rides on every request to the
engine as `thinking_budget`; the stage is the call's `systemPromptScope`, as it is
for the per-stage model.

```mermaid
sequenceDiagram
    participant A as Agent
    participant P as provider.generate
    participant S as wangp-llm-service
    participant W as wangp_llm_server.py<br/>(WanGP's Python)
    participant E as WanGP engine<br/>(shared.prompt_enhancer)

    A->>P: system, user, schema
    P->>P: getPlanningEngine() = wangp
    P->>S: startWangpLlm()
    alt not running
        S->>W: spawn detached --app --engine --quantization
        W->>W: bind 127.0.0.1:7868 first
        W->>E: prepare(): WanGP's CUDA/VRAM allocator startup
        W->>E: load_prompt_enhancer_runtime + offload.profile(profile 0)
        loop until ready / failed / timeout
            S->>W: GET /health
        end
    end
    P->>W: POST /v1/chat/completions (json_schema)
    W-->>P: 400 response_format json_schema is not supported
    P->>W: POST /v1/chat/completions (json_object)
    W->>E: generate_messages([messages], thinking per thinking_budget)
    W-->>P: choices[0].message.content, finish_reason, usage
    P->>P: extractJsonObject → schema.safeParse
```

**The server** (`wangp-llm-server/`, Python standard library only on top of WanGP):

- `protocol.py` — the OpenAI contract, importable without WanGP or torch, which is
  what the unit tests exercise. Merges system/developer messages into the single
  leading system message Qwen's chat template accepts; maps `json_object` to an
  instruction; refuses `json_schema`, streaming and tools with a 400 whose
  wording the provider's format ladder recognises; caps `max_tokens`; maps the
  decoder's `max_tokens` / `thought_budget_exhausted` / `context_limit` stop
  reasons to `finish_reason: "length"` so truncation is reported as truncation.
  Accepts inline (`data:`) images only — it never fetches a URL — at most eight,
  in a single user message, and hands them on with the text that came before
  each one. Reads a non-OpenAI `thinking_budget` (0 = no thinking).
- `engine.py` — the one file that touches WanGP internals. It reproduces
  `wgp.ensure_prompt_enhancer_loaded`: `apply_startup_settings` before CUDA
  initialises (WanGP's VRAM allocator — without it the same model measured 28
  tok/s instead of 138), checkpoint paths and KV-cache quantization from
  `wgp_config.json`, `load_prompt_enhancer_runtime`, then `offload.profile` with the
  kwargs `wgp.init_pipe` gives an LLM on MMGP's engine. It then sets the model's
  `_prompt_enhancer_repetition_penalty` to 1.0: WanGP applies 1.05 whenever Deepy's
  repetition penalty is on, and over a JSON answer — the same quote, key and brace
  tokens hundreds of times — that penalty made the model start writing unquoted
  keys mid-card (1 malformed batch in 12; none in 24 with it off). The attribute
  is read per request, so WanGP's own setting is untouched;
  `--repetition-penalty wangp` restores it.
  Two further adaptations. **Thinking budget:** WanGP sizes the budget itself in
  `qwen35_text._prompt_thinking_budget` — at least the whole answer's `max_tokens`.
  `engine.py` wraps that module function (it is looked up by name at each call) so
  a request's `thinking_budget` applies, keeping WanGP's margin. When the budget runs
  out WanGP injects `qwen35_prompt_decode.THOUGHT_BUDGET_UPDATE`, which asks for "only
  the finished prompt": 24 of 362 prompt answers after it were unusable, against none of
  the 197 without it. For a `json_object` request `_use_answer_notice` swaps that text
  for `protocol.json_answer_notice`, which keeps WanGP's markup and asks for the object
  (none of 96 unusable). Two safeguards sit in `provider.ts`: `lastJsonObject` takes the
  object an answer ends with when thinking or a draft comes before it, and an answer that
  still cannot be used is asked for once more with `thinking_budget: 0`
  (`agent.llm.retried_without_thinking`), unless it was cut short or read images.
  **Images:** a
  request with images goes to `runtime.image_caption_model.generate_image_captions`
  with a `vision` dict (system message as `instructions`, text after the last image
  through `{{request}}`) and one `ImageContext` whose labels are the text before
  each image — the path Deepy's visual inspector uses. WanGP's DFlash2 draft model
  cannot take an embedded image prompt (its context cache is bfloat16, the prompt
  float32: `index_copy_` fails on the first pass), so speculation is switched off
  for the image call via `_prompt_enhancer_speculative_decoding`; that leaves the
  engine without a draft cache, so the next text request drops the engine
  (`_unload_prompt_enhancer_text_runtime`) and WanGP rebuilds it, about 3 s.
  Measured: 11–13 s per keyframe question.
- `wangp_llm_server.py` — `ThreadingHTTPServer` with one engine thread that loads
  and generates, so requests run one at a time on the thread that owns the CUDA
  context. Binds the port before loading, so a second copy fails in milliseconds
  rather than after reading 20 GB; `/health` reports `loading` / `ready` / `failed`
  with the Python error. Exits after `WANGP_LLM_IDLE_EXIT_SECONDS` unused.
  `/health` also carries `activity` — the completion in progress, updated from the
  engine's stream callback (about three times a second): phase (`reading` until the
  first token, then `writing`), prompt and completion tokens, tokens per second,
  and `warmingUp` on the first call after loading — and `last`, the totals of the
  previous completion. `GET /api/llm/throughput` relays them, and
  `components/shared/llm-throughput-meter.tsx` polls it once a second, only while an
  agent or prompt tool is running, to stand in for the speed readout LM Studio
  shows in its own window.

**Lifecycle** (`lib/services/wangp-llm-service.ts`). The process is spawned
**detached** with WanGP's virtual-environment Python, logging to
`%TEMP%\storyforge-wangp-llm.log`, so restarting StoryForgeAI neither kills nor
orphans a loaded model — the next status call simply finds it on its port.
Concurrent callers share one start. **Unloading is process exit**: MMGP holds
experts in VRAM and more in pinned RAM through its own allocators, and only ending
the process returns all of it (measured: 14.6 GB in use back to the 1.5 GB idle
baseline in about a second). `stopWangpLlm()` posts `/shutdown` and then waits on
the **pid**, not the port, because a server that has stopped answering may still
hold the card; it throws rather than report a GPU it cannot confirm is free.
**Shutting down mid-answer.** Live, a render stopped the engine while a storyboard
call was generating; the process, exiting with CUDA graphs and speculative-decoding
kernels in flight, never finished exiting and held the port, 15 GB of VRAM and the
GPU at 100% until its launcher was killed — and every planning call meanwhile waited
the full start timeout on a process StoryForgeAI still thought was "starting". Three
guards now: the server's `/shutdown` sets a `stopping` flag the engine polls between
steps (`stop_requested`), refuses new requests with 503, and exits only once the
engine thread is idle; `unloadPlanningModelForGeneration` runs its stop inside
`enqueuePlanning`, behind any call in flight; and `stopWangpLlm` kills the engine
and its launcher (`taskkill /T /F`) when it has not exited 30 s after being asked,
while `start()` treats a child of its own that is alive but silent as stuck and
replaces it rather than waiting on it.

**GPU hand-off** (`llm-runtime-service.ts`). The two runtimes are treated as one
resource:

- `unloadPlanningModelForGeneration()` — called before every live render and batch —
  ends WanGP's engine *and* empties LM Studio, whichever is selected, since
  switching engines can leave the other holding memory.
- `loadPlanningModel()` empties the other runtime first: two planning models do not
  fit beside each other on one card.
- `releasePlanningEngineWhenIdle()` ends WanGP's engine after the work that loaded it
  last. Since 3.35 the engine is also the vision model, so the keyframe checks that
  follow a render load it straight back, and it then held the card (about 15 GB) for
  its whole idle timeout. The scene-check queue calls it when a drain that included
  post-render checks (`afterRender` entries) finishes, and the scene queue's worker
  when it exits. It is queued on `enqueuePlanning` and stands down if another call is
  waiting (`planningCallsPending() > 1`) or `isGenerationBusy()` reports an agent,
  canvas run or check still going, so it never costs a running agent a reload.
  Cancelling a render run also skips the checks of the scenes it already rendered,
  and stops a "check and re-render once" pass part-way (`shouldCancel`), putting back
  any frame that was rendered again but not yet checked.
- `getLlmRuntimeStatus()` describes the selected runtime (`engine`, and for WanGP
  `state` and `detail`), which drives the Storyboard panel and the Scheduler's
  `loading_planning_model` preparation step.

**Security.** Loopback by default; every request must carry a loopback `Host` (or
the configured bind host), which defeats DNS rebinding; POSTs must be
`application/json`, which forces a CORS preflight the server never grants, so a web
page cannot reach `/shutdown` or spend the GPU. The engine name and quantization
reach the command line as an argument array with no shell, and are validated so
that neither can be read as a flag.

**The dependency risk, and where to look.** WanGP publishes no API for its LLM, so
`engine.py` follows its code. A WanGP update that renames something it uses makes
the load fail; the failure is contained — `/health` reports `failed` with the Python
error, the Storyboard panel shows it, planning calls fall back to the deterministic
builders with `request_failed`, and switching the engine back to LM Studio restores
planning with no other change. After updating WanGP, compare `engine.py` with
`wgp.ensure_prompt_enhancer_loaded`, `wgp.init_pipe` and
`shared.prompt_enhancer.loader.load_prompt_enhancer_runtime`, then load once by
hand with `wangp-llm-server\Start-WanGP-LLM-Server.cmd`. The engine ids
(`qwen4_35b_a3b`, `qwen38_27b`, `inkling2_mini`, …) come from
`shared.remote_llm.config.LOCAL_ENGINE_TO_ENHANCER_ID`; `WANGP_LLM_ENGINE=wangp`
follows whichever engine WanGP's own settings name.

### 3.6 The story plan is written once and reused — which makes its failure structural

The narrative arc (`record.storyPlan`) is generated on whichever path reaches it
first and then **reused by everything after it**. The canvas needs it because the
Director writes `sceneIntent` keyed by scene number and the canvas runs before
any storyboard exists; `generateStoryboard` then reuses it rather than paying for
it twice. That caching is correct — and it is also why a single failure here is
the most expensive failure in the system.

```mermaid
flowchart TD
    A["canvas run or generateStoryboard"] --> B{"storyPlanNeedsWriting?"}
    B -->|"no stored plan"| C["storyArchitectAgent"]
    B -->|"stored, provenance llm/hybrid"| K["reuse it"]
    B -->|"stored, provenance deterministic<br/>or none recorded"| D{"planning provider?"}
    D -->|no| K
    D -->|yes| C
    C --> E{"model answered<br/>with segmentCount beats?"}
    E -->|yes| F["real beats → storyboardAgent"]
    E -->|no| G["buildStoryPlan template<br/>'Advance beat N of the narrative'"]
    F --> H["persist + record story_plan provenance"]
    G --> H
```

**Why this matters more than any other fallback.** The Storyboard Artist writes
cards in batches of four by default (`STORYBOARD_CARDS_PER_CALL`), each batch handed the beats for its
own slice. Given template beats it has no story to divide, so it invents one as
it goes — and by the last batch of a long project it has run out of invention and
repeats itself. Observed live on a 24-scene project: five consecutive scenes
titled "The Aftermath", with the storyboard itself recorded as `llm (ok)`,
24 of 24 cards model-written. The cards were not the fault. The arc beneath them
was template text.

**Slicing the beats is not enough on its own.** The batch payload also carried
the Agentic Canvas plans, and `sceneIntent` and `sceneShotPlans` are keyed by
segment across the whole project — so a call writing scenes 5 to 8 received four
beats and all twenty-seven of the Director's intents. Live, scene 8 came back as
intents 8, 11 and 12 merged into a single card: four later scenes' worth of
action compressed into one twenty-second shot, with the scenes that should have
carried it left with nothing to do. `planningPayloadForSegments()` now cuts those
two maps down to the batch's own segments while leaving the project-level fields
— thesis, pacing, camera language, lighting rules — whole, since those are meant
to apply everywhere. The batch also receives `beatsBySegment`, the same beats
keyed by number, so a card cannot be written against the wrong one by miscounting
two parallel arrays.

**The shared material leads, so a local server can cache it.** The project, brief,
Visual Bible and project-wide plans are about 85% of every batch and identical
from one batch to the next. `splitPlansForSegments()` keeps the scoped
`sceneIntent` and `sceneShotPlans` apart from the shared plans, the user payload
puts the shared part first, and the per-batch directives travel as the payload's
last field, `batchInstructions`, rather than being appended to the system prompt.
Every batch therefore opens with the same bytes, and llama.cpp-based servers such
as LM Studio can reuse the prefix they already processed instead of re-reading
~20K tokens per batch. On models whose cache can only resume from a checkpoint
near the end of the previous prompt (the Inkling 2 build measured here, architecture
`inkling2_loop`, is one), that
reuse never happens between batches, because each diverges at the cast a few
thousand tokens before its end. So before the first batch the agent calls the
provider's `prime()` with the shared payload serialized minus its closing brace —
a strict prefix of every batch — and a one-token answer; the checkpoint it leaves
is what later batches resume from. Measured on Inkling: ~2.6 s per batch's prompt
instead of 10–20 s. `OPENAI_PRIME_PROMPT_CACHE=false` turns it off; it never runs
against a hosted API. A reasoning model with a capped thinking budget spreads that
budget across every card in the batch; `STORYBOARD_CARDS_PER_CALL=2` gives each
card twice the share and halves the answer length, at the cost of more calls.

Two rules follow, and both are enforced in `project-service.ts`:

- **The Story Architect's provenance is always collected.** `withStoryPlan` used
  to call it without an `onExecution` collector, so a project could carry zero
  `story_plan` records and nothing could tell a real arc from a template one.
- **A builder-written arc is not permanent.** `storyPlanNeedsWriting` rewrites it
  the next time a planning model is available. Absent provenance counts as
  suspect and is rewritten once. Without a provider nothing is rewritten, because
  that would only re-emit the same template.

Diagnosing it: `storyPlan.segmentBeats` matching `/Advance beat \d+ of the
narrative/` is the template, whatever the storyboard's own provenance says.

### 3.7 Long per-segment artifacts are written a window at a time

Three artifacts carry one entry per segment: the arc's `segmentBeats` (with
`emotionalProgression` beside it), `directorialPlan.sceneIntent` and
`cinematographyPlan.sceneShotPlans`. All three were written in **one call for the
whole project**, and all three failed the same way on a long piece.

`z.record(z.string())` and `z.array(z.string())` both parse when short, so the
shortfall was structurally invisible — live, `sceneIntent covers 18 of 24
segments`, detected by `segmentGap()` and reported honestly while nothing acted
on it.

`withSegmentGapsFilled()` now wraps the primary call:

```
plan call → segmentsMissingFrom(map, segmentCount)   (and the companion map, if any)
          → follow-up asking only for the next SEGMENTS_PER_FOLLOW_UP (8) of them
            (payload carries alreadyWritten + writeOnlyTheseSegments)
          → merge, normalising "Scene 19" → "19" via planEntryFor
          → repeat until covered; bounded at ceil(segmentCount / 8) + 1 rounds,
            stop early if a round adds nothing
```

Bounded on both sides deliberately. The follow-up requests only
`{ entries: Record<string, string> }` rather than the whole plan, so a second
call cannot re-roll `cameraLanguage` and the rest. A round that adds nothing ends
the loop, because a model with nothing to say for a scene will say nothing however
many times it is asked. Whatever gap survives is still reported as
`short_collection` with the real remaining count — the fill does not paper over a
genuine shortfall.

**Windowed, not one big repair.** Asking for the entire shortfall in one call
repeats the mistake that caused it: live, an arc missing eleven beats got them
back with nine of them aftermath and the last two word-for-word identical. Each
follow-up therefore asks for at most eight segments, and the caller may supply a
`continuationDirective` saying where that window sits in the piece — without
which the model lands the ending in the first window it is handed.

**The arc fills two collections at once.** `segmentBeats` and
`emotionalProgression` are written together through the optional `companion`
map. Filled separately, the beats came back from the model while the emotions
came from the deterministic template, so the second half of a long film was
directed to "rising tension" over beats where the story had already resolved.

**A follow-up can return more than a line per segment.** The optional `extras`
hook adds fields to the follow-up schema and folds each answer into the
artifact. The arc uses it for `continued` and `climax`. Before it existed, the
follow-up schema had room only for `entries` and the companion, so from segment 9
onwards no action could be spread across several segments however long it took,
even though every continuation was still told to list them.

**The arc is told where its climax belongs, and checked against it.** The
aftermath budget (`denouementBudget()`) is also stated as a position:
`earliestClimax()` is the first segment the climax may land in without the tail
running over, and the Story Architect is told it, told the opening window that
the climax cannot be among its segments, and asked to report `climaxSegment` —
the segment it *wrote* the climax in, not the one it planned. Live, a 15-segment
bar fight told only "nothing here may conclude the piece" landed its knockout on
segment 8, the last segment the opening covered, and the seven segments that
followed were a phone call, a beer drunk twice and a receiver hung up twice.
`withEarlyClimaxRetry()` rewrites an opening that reports an early climax once,
with the reason, before any continuation is paid for; the rewrite is kept unless
it does no better. A climax a later window spends early is too late to rewrite
cheaply and is reported instead — as `invalid_set` on the execution and as a
warning on the Story Architect card. A near-duplicate beat that is *not* next to
the one it repeats is deliberately not detected by word overlap: measured on the
same arc, the duplicated drink scored 0.21 while two unrelated beats scored 0.30.
Holding the tail to its budget leaves the padding nowhere to go.

**The user can name the climax instead.** `project.climax` is a one-line
statement of the event the story builds to, and `project.aftermathScenes`
(0–8, and never more than the scene count less one) replaces the automatic `denouementBudget()` — stored as a count from the
end rather than a scene number, so a runtime change does not move it off the
story. Both are set on the New Project form or under **Story climax** in project
settings, and reach the Story Architect through `climaxPlanOf()`: the event is
quoted and declared not the model's to change, and every position, window and
rewrite message names it. The arc records the settings it was written to in
`storyPlan.writtenAgainst` — never asked of the model; it is omitted from
`storyPlanAnswerSchema` — and `arcPredatesClimax()` compares that with the
project so a changed climax marks the arc out of date on the canvas. An arc
written before the settings existed only counts as stale once something is set.

**The arc is hand-editable.** `PLAN_SPECS` in `plan-fields.ts` declares the story
plan like the other canvas plans, through `PATCH plans/story`. Beats and emotions
use the `numbered` field kind — `N: entry` lines placed by their number rather
than their order, so deleting a line cannot shift every later beat onto the
segment before it — and a spec-level `check` enforces what the schema cannot: one
non-empty entry per segment, continuations between 2 and the segment count, a
climax inside the piece. A hand edit records `story_plan.edited`, which counts
like a regeneration for both staleness checks (the canvas's dependents warning and
the Storyboard screen's *not applied yet*), and `storyPlanNeedsWriting()` refuses
to replace an arc edited since it was last written — otherwise the guard that
rewrites a template arc would discard the user's beats with it.

**Don't wait to run out — cap the first call.** `firstWindowDirective()` in
`segment-windows.ts` tells a long project's first call to write only segments 1
to 8, *and that the rest will be asked for*. The promise is the working part: a
model that believes it has one chance writes a complete arc into whatever it was
given. Live on a 27-segment project, the Director asked for all 27 intents
returned sixteen — not the first sixteen segments but the whole film compressed,
ending on an empty dance floor at intent 16 — after which the gap fill restarted
the action at 17 against a beat that was the climax.

**A window must be told which beats it covers.** The Director and
Cinematographer receive the whole story plan, which is right for pacing and
useless for knowing which beat segment 19 is. `windowBeatsDirective()` lists the
window's beats by number in the prompt and `beatsForWindow()` repeats them in the
payload, so a continuation directs the arc rather than continuing whatever it
last wrote. That alone fixed alignment but made restating the beats the easiest
possible answer — measured, every entry in the first and last windows contained
no content word that was not already in its beat. `dontRestateDirective()` is
therefore part of each agent's *base* prompt, not appended after it, so every
continuation carries it too; `echoedEntries()` reports what still comes back as
its own beat. Measured on the same project and model, mean echo fell from 0.79
to 0.20.

---

## 4. Media generation & the QC loop

Media generation is **discovery-first**: list models → resolve a model → fetch its
schema → override only validated fields → submit → poll. Each invocation produces
a new **attempt**, then QC runs.

An attempt is what a scene card shows: the two keyframes, the clip built between
them, the seed the frames are pinned to, and the approval state assembly reads.

Seeds live in `project.sceneSeeds`, keyed by scene id and minted on first render
by `ensureSceneSeeds()`; the end frame samples at the pin plus one
(`keyframeSeed()`). Re-rolling drops the pin so the next render mints a new one —
one scene through `DELETE scenes/:sceneId/seed`, or several in one write through
`DELETE seeds` with `{ sceneIds }` (`clearSceneSeeds()`), which skips scenes that
have no pin rather than refusing them. A pin reproduces an image only while the
model, prompt, steps, resolution and LoRAs are unchanged, so nothing re-rolls
automatically when any of those change.

![A scene card showing its attempt: start frame, end frame, the generated clip, the pinned seed and the approval state](../public/screenshots/storyboard.png)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Generation Console
    participant API as POST /scenes/:sceneId/generate
    participant MS as media-service
    participant WS as wangp-service
    participant RT as model-router / resolve-model
    participant WC as WangpClient — mock ↔ live MCP
    participant QC as QC agent
    participant DB as repository

    UI->>API: generate scene
    API->>MS: generateSceneMedia(projectId, sceneId)
    MS->>MS: require storyboard · find scene · read model pins

    MS->>WS: buildImageManifest(start_frame)
    WS->>WC: listModels("image")
    WS->>RT: resolveModel(pin → env pin → selectImageModel)
    WS->>WC: getModelSchema(modelType)
    WS-->>MS: WangpGenerationSettings
    MS->>WS: runToCompletion(settings)
    WS->>WC: generate → getJob… until terminal

    MS->>WS: buildImageManifest(end_frame) → runToCompletion
    MS->>WS: buildVideoManifest(imageStart, imageEnd, duration)
    WS->>RT: selectVideoModel — start-frame support ranks highest
    MS->>WS: runToCompletion(video settings)

    MS->>QC: qcAgent(scene, attempt, provider)
    QC-->>MS: QCResult — passed, score, severity, issues, regen notes
    MS->>DB: append attempt · scene status = generated or needs_review
    MS->>MS: logEvent scene.qc
    API-->>UI: ProjectRecord
```

**Session serialization.** WanGP holds a single generation session, so every
submission funnels through a process-wide promise chain in `wangp-service`
(`enqueue`). A predecessor's rejection is swallowed so one bad job cannot poison
the queue, and a job that exceeds its poll budget is cancelled to release the
session. This only protects one app process — the WanGP web UI can still take it.

**Model resolution order:** per-project pin → env pin (`WANGP_VIDEO_MODEL` etc.)
→ router heuristic. The router ranks by installed availability, then start-frame
support (video), then project `modelStrategy` (`prefer_wan` / `prefer_ltx` /
`prefer_hunyuan`), then quality rank. Models that report multiple outputs — LTX-2
reports `["image","video"]` — are matched against the full output list rather than
the first entry.

**Discovery pages, and the catalogue is not a fact.** The client selects the
WanGP API contract from its advertised tools. MCP v2 uses `wangp_models` action
`search`, pages up to 100 records with an opaque cursor, and reports
`has_more`/`next_cursor`. MCP v1 uses `wangp_list_models`, caps a response at ten,
and pages with a numeric offset. Both branches de-duplicate by `model_type` and
stop when a server repeats itself.

Getting this wrong is silent. Before the paging loop existed, one unpaged request
returned the first ten model types alphabetically — nine music models and one
video model — so both pickers emptied and every pinned model was reported as
absent from the catalogue. No layer raised an error, because "not in the
catalogue" has always been treated as a fact rather than a symptom. Anything that
reports a pin as missing should be read as *possibly* a discovery fault. V2 also
omits checkpoint availability entirely, so unknown models remain usable and the
installed-only API excludes only records explicitly marked `missing` by v1.

**Model contracts are assembled, not assumed.** MCP v2's `wangp_model` toolbox
splits compact `capabilities`, full `definition`, and pristine `defaults` into
three actions. The live client merges them into the same `WangpModelSchema` used
by v1. Generation reads the advertised `wangp_generate` input schema: current
servers take one flat `settings` object with `wait`/`timeout_s`/`event_limit`
beside it, and pin `wait` to `true` unless launched with `--mcp-async`, in which
case the job returns immediately. Older v2 builds without `settings` keep the
`generate` action and its one-time contract probe. The default synchronous contract is
called with a 30-second server wait, below the MCP SDK's one-minute deadline;
quick work returns terminal, while long work returns a resumable job and enters
the same poll loop. V2 polling and cancellation use `wangp_session`; cancellation
is never transport-retried.

**Server file paths are opt-in.** Wan2GP rejects a path in any of
`image_start`, `image_end`, `image_refs`, `video_source` and nine other settings
unless it was started with `--mcp-allow-read-file-system`. Every keyframe this app
renders hands it a path — a character photograph, or the frame carried over from
the previous scene — so a server without the flag fails every job in a batch.
`LiveWangpClient.allowsFilesystemPaths()` can prove support without spending a
render when Wan2GP advertises `wangp_list_files`. The reverse is not reliable:
newer builds can accept generation paths without exposing that file-browser
tool, so its absence leaves `WangpStatus.filesystemReads` unknown rather than
raising a false warning. A real path refusal is translated into the required
restart flag when a generation call returns it.

### 4.1 LoRAs and trigger words

The MCP server publishes no LoRA inventory, so discovery is a filesystem read of
`WANGP_LORA_ROOT`. `lib/wangp/lora-catalog.ts` maps a model to its folder by
testing `base_model_type`, then `family`, then `model_type` against the directories
actually present — `family` is the reliable key, `base_model_type` can disagree
with it, and decoy folders exist (`ltx2_22B` is not a directory while
`old_ltx2_22B` is). Only immediate `.safetensors` / `.sft` children are listed;
`.lset` files are WanGP presets, not weights. Sidecars in `loras_metadata/<family>/`
supply display labels and `trainedWords`.

Selection lives on the project: `loras` for the whole storyboard, `sceneLoras`
keyed by scene id for overrides. An override *replaces* the storyboard selection
rather than merging with it.

```
project.loras + project.sceneLoras[sceneId]
    → resolveSceneLoras()                     [lib/lora/scene-selection.ts]
    → buildImage/VideoManifest → resolveModel()
    → reconcileLoras(selection, catalogForModel(model))   → ResolvedLora[]
    → appendTriggerWords(prompt, resolved)    → prompt sent to WanGP
    → activated_loras / loras_multipliers
```

Four properties this encodes:

1. **Reconciliation happens after model resolution, not before.** The manifest
   builders pick the model themselves and may substitute the pin (a scene with
   character references forces a reference-capable image model), so a selection
   has to be checked against the model actually used. Incompatible entries are
   dropped and logged rather than thrown, because failing scene 7 of 20 over a
   stranded LoRA is worse than rendering it without one. Saving a selection uses
   the strict path instead, where an unknown name is an actionable error.
2. **Trigger words ride along on reconciliation.** They exist only in the sidecar
   metadata, and the persisted selection stores nothing but name, strength and any
   chosen trigger words, so `reconcileLoras` returns `ResolvedLora` (selection +
   effective `triggerWords` + `availableTriggerWords`) to avoid a second catalog
   read. `appendTriggerWords` then adds only the words the prompt does not already
   contain, matched case-insensitively on word boundaries. Governed by
   `config.media.appendLoraTriggerWords`.

   Which words are *effective* is decided by `lib/lora/trigger-words.ts`, because
   trigger words are not always additive: a multi-concept LoRA uses them as a
   selector between mutually exclusive behaviours, and applying all of them asks
   for contradictory output. One offered word is used automatically; several are
   used only once the user chooses; an explicit empty choice is distinct from
   never having chosen (hence `triggerWords?: string[]` rather than a defaulted
   array). Choices are filtered against what the LoRA currently offers, so a stale
   word cannot survive the LoRA being replaced.
3. **`resolveSceneLoras` is a dependency-free module.** Both the server (during
   generation) and the browser (previewing which trigger words a scene will
   receive) apply the identical rule; two implementations would drift and the
   preview would misreport what is about to be generated.
4. **Anything WanGP carries as saved UI state is written explicitly, not
   inherited.** WanGP's published defaults are a copy of whatever was last set in
   its own window, and a job is a complete settings payload rather than a patch —
   so copying them verbatim silently imports another application's UI. This has
   bitten repeatedly and is now a standing rule. `activated_loras` is written on
   every job, empty list included, or a render is not reproducible from the
   project alone; `loras_multipliers` goes with it, index-aligned, or a stale
   multiplier mis-weights a fresh stack. `batch_size` and `repeat_generation` are
   pinned to 1 (a stack left at 2 rendered every keyframe twice and used the
   first). `prompt_enhancer` is cleared (several models ship it on, which rewrites
   the prompt the agents wrote). `spatial_upsampling` is written when a model
   ceiling held the clip resolution down, because rendering small without the
   upscale is half a strategy. None of these are *declared* fields, so `setIf`
   cannot reach them — they are set directly, guarded on the key existing in
   `defaultSettings`.
5. **Field names collide across model types.** `duration_seconds` is the real
   length control on an audio model and means something unrelated on a video one,
   so it is written only for `purpose === "audio"`. Sharing the canonical name
   without gating the purpose sent a clip's length to every video model as a
   setting it interpreted differently.

### 4.1a Frame size

`resolveResolution(aspectRatio, preset)` maps the project's shape and quality onto
a fixed size table rather than computing one: diffusion resolutions are
conventional and must be multiples of 16, and a computed 1920x1080 is wrong where
the convention is 1920x1088. If the model publishes a list of accepted sizes the
target is snapped to one of the *same orientation* — never a landscape
size for a portrait project, which would be a worse answer than failing — taking the
closest shape first and the closest pixel count second. By pixels alone, MiniMax H3
Image gave 16:9 projects its 3:2 size (2496x1664) at every quality but Native; it now
gives 2720x1536. Most models publish no such list, so in practice the table's value is
sent verbatim. The settings screen asks the same resolver (`shownImageSize`), so each
keyframe button shows the size the rendering model makes.

Keyframes and clips carry **separate presets**. `project.videoResolutionPreset` is
optional and falls back to `resolutionPreset`, so projects predating the split are
unchanged. They are separate because the two are different budgets: a video model
can be slow enough that large clips are impractical while the keyframes — which
are what fix identity, wardrobe and set — have no reason to be small.

`videoResolutionCeiling(family)` holds a family's clips at or below a preset.
`clampPreset` only ever lowers: a project that deliberately chose `draft` is not
raised to a model's ceiling, the same one-directional rule the per-scene end-frame
override follows. A clamp emits `wangp.resolution.clamped`, because a render that
quietly came out at a different size than the settings screen shows is invisible
otherwise. No family is currently capped. MiniMax H3 was held at `draft` until
2.96, when it was confirmed that WanGP declares a 2048x2048 one-pass budget for every H3
variant, so all three presets are sizes it accepts; it now renders the chosen
preset natively and has `spatial_upsampling` cleared, so an upscaler left in
WanGP's saved state by a capped render is not inherited.

H3's `vae_block_size` is 32, and WanGP floors each dimension onto it, so
`resolveResolution` does the same for the minimax families: 16:9 renders at
832x480, 1280x704 and 1920x1088. The settings screen and the
`wangp.resolution.resolved` event therefore show the size the clip really has.

Scene prompts are hand-editable via `PATCH /scenes/:sceneId/prompts`, which writes
into the storyboard snapshot rather than beside it. That preserves the invariant
that the Prompts panel shows exactly what will be sent, at the cost of edits being
replaced when the storyboard is regenerated.

`PATCH /scenes/:sceneId/framing` edits `subjectFaceVisible` the same way, for
correcting the Storyboard Agent's read of a shot without regenerating the plan.

### 4.2 Character identity conditioning

Several mechanisms, ordered by where they act in the pipeline.

**Scoping to the scene** (`lib/agents/scene-cast.ts` → `charactersInScene`) decides
who a shot carries. A declared `scene.charactersPresent` wins; without one — every
storyboard written before the field existed — presence is read from the card by
matching names in its title, objective, beat, visual, action and dialogue. An empty
result is a real answer, not a detection failure. The description, the photograph
and the face swap are all gated on it, because each is an instruction to put that
person in the picture.

**Reference images** (`lib/services/media-service.ts` → `resolveCastReferenceImages`)
resolve **one file per character in that scene** into absolute paths, sent as
`image_refs` with `video_prompt_type` set to the activating letter.
`buildSettingsManifest` also sets `remove_background_images_ref` when references are
present: with the background intact the whole photo acts as the reference and the
identity signal is diluted.

**How many a model is offered** is read from what it advertises, not guessed.
`referenceImageCapacity` was `modelType.startsWith("flux2") ? 4 : 2` — a prefix
test that never consulted the catalogue, so it held a model announcing
`multiple_references` at two and still offered two to one that takes none. It now
reads `mediaInputs.image`: no `reference` is zero, `reference` without
`multiple_references` is exactly one (a second picture there is discarded, not
richer), and a multi-reference model gets four unless its family publishes a
narrower ceiling — Krea 2 Turbo Identity Edit states "up to two" in its own
description, and a published bound beats an inferred one.

A photograph conditions the whole frame rather than one figure in it, so on a shot
with several people the likeness lands on more than one. `project.useCharacterReferenceImages`
(absent = true) declines it. That also lifts the model-substitution rule in §4.1:
the constraint that the image model must accept references only binds while
`imageRefs` is non-empty, so opting out frees the pin for free.

**That flag governs the keyframes only.** The reference-to-video families carry
identity by a different mechanism and read `project.videoCharacterReferences`
(absent = true) instead. The two were one switch, and the coupling was wrong in
one direction that mattered: choosing description-and-face-swap for the stills —
the right call for an image model that would smear a likeness across everyone in
frame — silently stopped sending character photographs to Ref2VA as well, so the
clip fell back to "the start frame fixes how they look" and the family was paying
its cost for nothing. The risk that justifies the keyframe opt-out does not
transfer, because Ref2VA receives each photograph as a *named* subject bound to
that character in the prose (§ `bindSubjects`) rather than as a bare `image_refs`
list. Observed live on a 27-scene project pinned to `minimax_h3_ref2va_pdd` with a
character selected and no reference reaching a single clip.

**Several angles of one face, on the video model only.** A character stores up to
`MAX_REFERENCE_IMAGES` (4) photographs, and every path used to take `[0]` and read
the rest as a has-a-photo test. `project.videoReferencesPerCharacter` (absent = 1)
raises that for Ref2VA alone, because the three consumers fail differently:

| Consumer | Sends | Why not more |
|---|---|---|
| Keyframes — Krea / Qwen / Flux | 1 per character | An edit model reads each reference as a separate element to *place*; four photographs of one woman rendered her twice in the same shot |
| Ref2VA video | 1, or `videoReferencesPerCharacter` | Conditions identity across the whole clip, so more angles help — at roughly 7 minutes of render each, which is why it is opt-in |
| Face swap | 1 | The preset addresses "Picture 1" and "Picture 2" by position; a third arrives unaddressed. A prompt limit, not a model one — `face_swap.reference_ignored` records it |

Picture numbering is positional and the prose refers to it, so `pictureIndex` is
computed from how many pictures precede a character rather than from their place
in the cast — with one photograph each those are the same number, which is why the
old `index + anchors.length + 1` stayed correct until a character could contribute
two. The extra pictures are declared as *"the same person from different angles"*,
because an unexplained second photograph of a character reads as a second
character.

**A character's voice, on Ref2VA only** (SPEC-012). A character may store one voice
recording (`voiceSample`, under `library/character-voices`, WAV/FLAC/MP3/OGG — the
formats the H3 pipeline's `soundfile` reads; M4A/AAC is refused at upload).
`resolveCastSubjects` attaches it as `CastReference.voicePath` only when the
character is a photographed subject of the clip **and** has a non-empty line in
`scene.dialogue` (`speaksInScene`). `composeRef2vaReferences` sends it only when the
resolved model advertises `mediaInputs.audio.reference` and declares `audio_guide`.
Recordings follow subject order — the Nth voiced subject is `<Audio N>` and
`audio_guide` / `audio_guide2` / `audio_guide3`, with `audio_prompt_type` `A` / `AB` /
`ABD`. Every Ref2VA job writes `audio_prompt_type` explicitly, as `""` when it has no
voices, because a saved `AS` would turn a recording into a kept soundtrack.

WanGP counts only `image_refs` against audio references, and keyframes sent through
native start/end inputs are not among them, so a voice without a photograph cannot be
sent; requiring the photograph is also what gives the voice a `<Subject N>` to bind
to. The prompt binds it three times: an `<Audio N> is the voice of <Subject K>` line
directly after the subject's definition (ending "speaks only the lines marked as
theirs and says nothing else"), an audio-marker `reference` line in
`retention_analysis`, and `in the voice from <Audio N>` beside each of that subject's
lines, outside `<d>` so the storyboard's words are still what is said.

**Speech is tagged from the scene's dialogue, not from its verb.** `markSceneDialogue`
(`lib/agents/h3-prompt.ts`) keeps the old rule for "says"/"said", then tags every
other quoted passage that matches a line of `scene.dialogue` — ignoring quote style,
case and punctuation, and accepting a line split by its delivery — and attributes it
to that line's speaker, naming the speaker before the tag when the sentence only says
"she". Recognising the verb alone missed "speaks", "asks" and "his voice carries";
an untagged line is description to H3, and with a voice reference attached the
character was heard improvising in that voice, reading the scene's description aloud.
Where a sentence is plainly about the speaker alone — one "she" or "he", no other
known name, no pronoun of the other kind and no plural — the pronoun itself becomes
the name ("She shouts" → "TLBr3f shouts"); otherwise the name goes just before the
tag. Stage directions written into the dialogue list ("(Nods)") are not lines, and a
"said" inside a quotation no longer starts a new one.
A line reworded in the prompt but not on the card still counts as its card line
(`nearLine`): the passage must keep 60% of the card line's words (at least three, or
all of a shorter line) and the card line must be at least a quarter of the passage.
It is credited to the card line's speaker — never to a name inside the quotation,
which is usually who is being spoken to ("faster, Tracey" is Leroy's line) — and H3
says the prompt's wording. When two different speakers' lines score within 0.15 of
each other the passage stays unmatched rather than guess. Names inside any quotation,
tagged or not, are never replaced with subject tags, and with dialogue supplied a
tagged line is never given a voice by proximity to a subject tag.

**Anchor pictures are described by their contents only** (`visibleFrameContent`). The
anchor lines and the opening of the timeline quote the keyframe prompts, which are
written for the image model: the look suffix ("<style> style, <tone> mood"), the
"Intended audience:" clause, the headcount sentence, the cast-sheet / wardrobe /
"Render with" / "The frame is free of" appendix, a camera opening and, for the models
that are told it first, the kind of picture ("The image is a horizontal cinematic
photograph, …", `withoutPictureOpening`). Live, with a
voice attached, H3 read that text aloud for the first thirteen seconds of a clip
whose line came at the end. All of it is removed before the 45-word summary; from a
camera opening only leading clauses that do nothing but place the camera go, so the
contents in the same sentence survive. When any voice is sent, `overall_soundscape`
also ends "No speech other than the marked lines; between them, only the ambience
described."

**A voiced clip's prompt carries no sentence that only instructs.** Transcripts of
voiced clips showed H3 voicing whatever in the prompt shows nothing — after the
keyframe directions were removed it read "Nothing happens before the first change
described below", and a "speaks only the lines marked as theirs" restriction added
to the voice definition. Wan2GP's own voice-clone pipeline on the same checkpoint
trims surplus words with Whisper even with a minimal prompt, so this is a tendency
of the model rather than of one sentence. For a voiced clip only: the opening drops
"Nothing happens before…"; the clip prompt loses "Lip movement matches the spoken
words", the cast-continuity clause, the folded exclusions ("Render with …"), "The
frame is free of …" and "evolving from the start frame to the end frame over N
seconds"; the voice definition and its retention line use Wan2GP's wording; the
summary ends "Only the marked lines are spoken, with no extra words before or after
them"; and the last spoken line is followed by "The dialogue is complete and no other
words are spoken." Clips without a voice are unchanged.

**Picture numbers follow WanGP's order, not the `image_refs` list.** H3's pipeline
presents the frames it anchors on before any reference image — the start frame, or
the frame a continuation picks up from, then the end frame — whether they arrive as
native `image_start` / `image_end` or inside `image_refs` (`prepare_keyframes`, then
`_add_image_reference`; its handler documents "start or continued frame
(<Picture 1>), end image, … then references"). `h3LeadingPictures` counts them, and
a character's photograph is numbered after them. Counting only `image_refs` named
the first keyframe as the photograph whenever the keyframes went native, and a
continuation now names its continued frame as `<Picture 1>`.

**Copying dialogue from a video prompt to its card** (`lib/agents/dialogue-sync.ts`,
`lib/services/dialogue-sync-service.ts`, `POST`/`PUT
/api/projects/[projectId]/dialogue-sync`). Because the card decides what is spoken,
a line reworded only in the prompt stopped being treated as dialogue.
`speechInPrompt` lists the prompt's spoken passages in order — scene lines matched
exactly, in part or reworded, plus any quotation introduced or followed by a speech
word — and `proposeSceneDialogue` turns them into the card's new dialogue. A
speaker comes from the card line matched, else the one person the sentence names,
else (marked as a guess) the card speaker in the same position when the counts
agree, or the person named most recently; otherwise it is left for the person to
choose. A split line is merged back into one; stage directions are kept; a prompt
with no speech is flagged as emptying the card. It is deterministic, so the preview
is the save. Each previewed scene carries a hash of its dialogue and video prompt
only, so an unrelated render finishing does not invalidate the preview, and apply
checks every scene before saving any. Saving goes through `withCardEdits`, so the
cast in the shot and the prompt warnings are recomputed; prompts are never touched.
Voices are attached by that attribution, so `voiceProblems` can tell when a voiced
character's line never reached the prompt as tagged speech (`line_not_tagged`), or
when the prompt quotes speech the dialogue does not have — introduced or followed by
a speech word — in a sentence naming them or naming nobody (`unscripted_speech`).
`buildVideoManifest` then withholds that recording (`wangp.ref2va.voice_skipped` with
the reason) and adds a prompt warning to the attempt, rather than send a voice with
words it could make up. Every unscripted quotation also gets its own warning, voice
or not: untagged, H3 is not told to say it; tagged by the verb rule, the card and the
prompt disagree. Trimming
is left to WanGP, which reads each reference from its start and caps the total at 15 s
split evenly.

**Withholding the written face** (`lib/agents/cast.ts`).
`castSheet(cast, forRender, wardrobeAt, options)` takes a flag distinguishing render
prompts from planning payloads, this scene's point on the wardrobe timeline, and
`SheetOptions { faceVisible, tightShot }`. `facialDescription` is dropped when the
character has a reference image **or** the shot shows no face. On a close-up with a
photograph the sheet collapses to name and wardrobe, since a head-to-toe inventory
is out of frame and pushes the model to widen until it can show it — but never
without a photograph, because then text is the only identity signal there is.

This inverts the module's original premise — that identical text is the only thing
holding a face together. That held while text was the sole identity signal. Once a
photo is supplied the two compete, and under classifier-free guidance text wins:
the base (non-distilled) Flux variant, with real CFG, produced *worse* likeness
than the distilled one precisely because it followed the written face harder.
Empirically confirmed: removing those sentences tracked the photo far more
closely. Planning agents keep the full description, having no photo.

**Stills get the sheet, clips get names** (`castContinuityClause`). A clip renders
from its start frame, which already fixes the face, wardrobe and lighting, so
repeating the sheet spends the prompt on appearance the model can see at the cost
of the motion it cannot — and a second written description of a subject already in
the image is one way a clip renders that subject twice.

**Wardrobe** (`lib/agents/wardrobe.ts` → `wardrobeTimeline`) is a timeline rather
than a constant: the effective outfit for a scene is the last change at or before
it. A `within` change splits the scene's two frames, which is the one place they are
meant to differ in clothing and lifts the identical-clothing rule for that scene
alone. The clause is appended **last**, the strongest position in the prompt, which
is why an unclothed state had to become a wardrobe state rather than an outfit — a
stated garment there overrides the scene's action. Non-cast subjects are tracked by free-text label and
delivered by `othersWardrobeSuffix`.

**Face swap** (`lib/services/face-swap-service.ts`, `lib/wangp/face-swap-preset.ts`)
is a Qwen Image Edit post-process: `image_guide` is the generated frame,
`image_refs` is the character photo, driven by a prompt/LoRA/step set carried
verbatim from a proven recipe. Applied inside `renderKeyframe`, so both full scene
generation and keyframe previews get it.

```
start frame ─▶ swapFace ─▶ end frame (references the SWAPPED start) ─▶ swapFace ─▶ clip
```

Three properties this encodes:

1. **Synchronous, not deferred.** The end frame is rendered against the start
   frame and the clip from both, so a swap landing afterwards would be overwritten
   by the frames it was meant to correct. Four Lightning steps makes the ordering
   constraint cheap.
2. **Degrades rather than propagates.** `swapFace` returns null on any failure —
   model absent, no output, request failed — and the caller keeps the original
   frame. An enhancement failing must not fail the scene.
3. **One pass per character.** `sceneFaceSwapSubjects()` returns every character *in that scene*
   that has opted in and has a reference photo, ordered by id. Each gets its own pass, chained —
   the second edits the first's output — and each carries its own prompt, because the preset's
   default names "the woman" and cannot say which of two people it means. A character may override
   that wording in the character library; nothing else about the preset is overridable.
4. **Gated on presence and on the planned shot.** The pass never declines on its
   own: told to replace a head in a frame that has none, it invents somewhere to
   put one. Two gates therefore apply — whether the subject is in the scene at all,
   and `scene.subjectFaceVisible`, which the Storyboard Agent sets from the framing
   it planned. In the batch phase a frame shared by two scenes (`reuse_end_frame`)
   is swapped only for characters *every* scene using it agrees are in shot, and
   not at all when any of those scenes is faceless. `swapAttemptFrame()` is
   deliberately ungated, being an explicit instruction rather than an inference.

   `seamBreak` deliberately does *not* break on a change of cast or of face
   visibility. Someone walking into shot is not a cut, and breaking there would
   render a start frame with them already standing in it — a teleport, and the
   very cut the continuity setting exists to avoid. The seam working normally is
   what depicts an arrival: the start frame is the frame before they enter, the
   clip carries them in, the end frame has them settled.

`swapAttemptFrame()` is the escape hatch: it applies the swap to one stored frame
of the latest attempt, for when the plan and the render disagree. Attempts carry
`startImageSourcePath` / `endImageSourcePath` — the frames as rendered, before any
swap — and the manual pass always reads from those. Swapping is therefore
repeatable rather than cumulative, and `revertAttemptFrame()` can put the original
back. It deliberately touches nothing downstream: the frames and clips already
derived from that image keep their old content until regenerated, which is the
cost of doing it out of order.

**Scene continuity** carries the result forward: under `reuse_end_frame` a scene
starts from the previous scene's swapped end frame rather than re-synthesising —
unless the seam is a planned cut, in which case it renders its own start frame
(see [Scene continuity and the seam](#scene-continuity-and-the-seam)).

Face swap corrects keyframes only. The clip between them is model-interpolated, so
identity can drift mid-motion even when every keyframe is exact.

### 4.2a Story characters and complexion

People the planning agents introduce — in the Visual Bible but not the library —
had no deterministic identity channel. The cast sheet is library-only, and
`charactersPresent` is library-only by design (it decides references and face
swap), so a story character's appearance reached a frame only if the prompt writer
chose to repeat it. A live project's lead, a Black man introduced by the story, was
described by build and age alone in scene after scene and rendered white.

`composeFrameCast` (`cast-sheet.ts`) is now the single composer of everything
appended to a keyframe prompt, used by the prompt writer, the stored-prompt rebuild
(`rebuiltPrompts`, and so the *Repair prompts* offer) and the deterministic
builder:

- **Story characters** (`storyCharacters` / `storyIdentity` in `cast.ts`) get the
  library fallback: when a frame that shows them, per `frameVisibility`, names them
  without describing them, their Visual Bible identity is appended — clauses about
  clothing, unclothed states, segments and future states removed, a skin clause cut back to
  the skin itself.
- **Complexion is required** for everyone (`identity.ts`). A description's stated
  ethnicity and skin tone are extracted in its own words; a frame that describes a
  person without them gets them in parentheses beside the first plain mention of
  the name, or, where every mention is possessive, as a one-line sheet entry. A
  trimmed library sheet keeps the complexion even when the trim would cut it.
- Body-part colour counts as stating it ("Leroy's espresso-brown hands").
- **Over the word limit, repeated clothing goes first** (`composeFrameCastWithin`).
  The compact form leaves out a non-library outfit the person's own sentence
  already states: every garment and colour in it, no other garment, and most of its
  words. Nothing about it is stored. The rebuild treats a prompt equal to its own
  compact form as current, and the strict test is what keeps a later costume change
  visible as stale.

`identity_missing` is reported in stored-prompt warnings only — never by the gate
that drives the writer's retry, since the composer fixes it without a model call.
Edit prompts are exempt: an edit keeps the faces of the frame it edits.

### 4.2b Scene check

An on-demand review of the scenes a person picks; nothing runs it automatically.
`scene-check.ts` builds the input (`buildSceneCheckInput`), which is hashed
(`sceneCheckInputHash`, pure FNV-style) so a stored result is **out of date** the
moment its card, prompts, cast, wardrobe — or, for a deep check, its neighbours,
story slice or rendered frames — change. Status is computed server-side
(`summariseSceneChecks`) and never by the model: `not_checked`, `passed`, `issues`,
`incomplete` (coverage partial or failed), `out_of_date`.

- **Quick**: one text call (`QUICK_SYSTEM`) plus the stored-prompt warnings as
  `rule` findings.
- **Deep**: `DEEP_SYSTEM` adds story beat, intent, shot plan and the neighbouring
  frames; a separate vision call (`VISION_SYSTEM`) looks at the scene's frames —
  a keyframe preview where one exists, otherwise the chosen attempt. Coverage is
  `partial` when one half fails.
- `generation.opensOnPreviousFrame` follows the render (`startImageInherited`), then
  identical prompt text, then, before anything is rendered, `seamBreak`. Where the
  two prompts differ, `carriedStartPrompt` holds the one the image is drawn from, and
  `CARRIED_OPENING_DIRECTIVE` and the vision call use it. Both are absent otherwise,
  so no other check's hash moves; a keyframe check never carries it.
- `verifiedFindings` drops any finding whose quoted evidence is not in the input,
  relabels a quotation found under a different source, and caps `underspecified`
  at `info`.
- **Physical state** (`project.physicalChecks`, realistic styles only). `scene-state.ts`
  carries `sceneStates` forward (`sceneStateTimeline`): a continuing scene opens on the
  last ending, `unstated` never overwrites a known value, a cut keeps only object holders,
  and an unread or edited card breaks the chain. `state-gate.ts` turns the result into card
  findings, and `stateFacts` / `withStateFacts` compose the state line the image pass
  inserts in the body, ahead of the appended cast and wardrobe blocks, and protects from the
  trim. `input.state` and `STATE_REVIEW_DIRECTIVE` exist only where there is a state, so no
  other project's hash moves. Every finding that rests on a
  state is a `warning`, the model's included: `resolveFollowUp` holds on errors only.
- **Unread cards.** `readUnreadCards` (`scene-state-reading.ts`) reads every card in
  `unreadScenes` and merges the result into the record as it is by then, so an edit or a
  correction made meanwhile wins. `POST /physics` calls it before a *Physics check*, and the
  check queue calls it once per run before the first check (`readCardsFirst`), except for
  checks queued `afterRender`: a render never starts planning work. A failure does not stop
  the checks. `SceneCheck.physical` records whether the state was part of a result
  (`physicalCoverage`): `included`, `nothing_recorded` or `unread`.
- **Physics.** `ensurePoseReviews` asks whether a body could do what a card or a keyframe
  prompt says. Two readings must agree and quote the words that clash; a third is taken only
  where they differ, and a clash it settled is not `sure`. A review is keyed by its text
  (`cardPoseKey`, `promptPoseKey`), and a card's key covers the cards it carries on from, so
  untying somebody makes the later cards due again. `pose-settle.ts` corrects a clash without
  asking only when it is `sure`, `changesOnlyPose` finds nothing released, uncovered or removed,
  `storyChanges` finds twice that the story is unchanged, the new text passes the same review, and
  it brings no new stored-prompt warning. A correction fails that review only when two readings
  find a fault in it (`standsUp`), the bar a clash is reported on. Each way found carries the
  `consent` it needs: `none`, `small` (somebody moved, let go or uncovered) or `story`;
  `physicalFixes: "all"` makes the `small` ones too (`mayMakeUnasked`). Ways that passed and were
  not made are kept on the clash as `options`, which `usableSuggestions` offers while the text they
  were made from still stands, and the clash is marked `tried` and not searched again until the text
  changes. Every problem is saved as it is settled (`savingAsItGoes`). A clash that is
  not `sure` is a note (`needsSettling`): it is not counted, and Scene Check carries it as `info`.
  A prompt is read without its cast and wardrobe blocks (`framePromptBody`), which no correction
  may edit, and clothing or headcount contradictions are left to the prompt gate.
  Cards are settled before prompts are written from
  them; prompts are settled after the storyboard is saved, so a failure costs the check and
  not the writing. `project.physicalFixes: "flag"` reviews and corrects nothing. By hand,
  `POST /physics` checks scenes, corrects what is plain (`fix`) or uses the kept suggestions
  (`accept`); it answers 202 and runs on unless asked to `wait`. `POST /physics/{sceneId}`
  suggests, applies, keeps or undoes one. No correction renders a keyframe: `framesOutOfDate`
  compares the prompt each picture was rendered from (`ImageRenderDetails.written`) with the prompt
  now, and the storyboard page offers those scenes for a re-render. Saving drops a correction whose original text has
  been edited meanwhile.
- **Following a run.** `trackAgentRun` hands its task `onProgress` and `shouldStop`; what it
  reports (`phase`, `sceneNumber`, `done` of `total` finished, `detail`, `saved`) is on
  `GET agent-run`, with how the last `runInBackground` job ended and any one-scene render.
  `DELETE agent-run` asks a run that `canStop` to finish early. `useAgentRun` reloads the project
  when a run ends, when `saved` moves, and when a one-scene render ends, so a page reloaded
  meanwhile still gets the result. A render saves onto the record as it is when it finishes.
- **Keyframes against the state.** For a keyframe check `input.state` holds only
  `stateFacts` sentences, uncapped and without a carried start frame, sent as
  `expected.<frame>.held` with `KEYFRAME_STATE_DIRECTIVE`. `restsOnState` then drops a
  `restraint_broken` or `object_misplaced` that quotes no line recorded for that frame, that
  says only that an object cannot be seen, or that is about someone reported missing. Both
  are warnings, which `failingKeyframes` still acts on under *re-render once*.
  A recorded state never switches the check on: `keyframeCheckMode` ignores it.
- **Fixes** (`scene-check-fix.ts`) rewrite one field: the model edits the written
  body only and the appended sheets go back unchanged; `readsAsRewrite` rejects a
  rewrite; a rule `identity_missing` is fixed by `rebuiltPrompts` without a model.
  A candidate that raises a new stored-prompt warning is not offered. Apply checks
  a SHA-256 of the replaced text and goes through `updateScenePrompts` /
  `updateSceneCard`, so carry-forward, warnings and history behave as for a hand
  edit. When the check was current — or changed only by earlier fixes — apply
  marks the finding `fixed` and stores the post-fix hash as `fixedInputHash`;
  the summary's `fixesApplied` (`changedOnlyByFixes`) then keeps the other
  findings fixable while the status stays `out_of_date`. Any other edit breaks
  the chain, and preview refuses a finding from a check that is stale otherwise.
  The panel's **Fix selected** previews queued findings one at a time, so each
  diff is against the text the previous fix left.
- **Fix issues across scenes** (`scene-check-fix-run.ts`, POST/DELETE
  `scene-checks/fix-all`): the same preview-then-apply per finding, with no stop
  between them — starting the run is the approval. Picks are validated with
  `findingsToFix` (open, unfixed, from a check that is current or changed only by
  its own fixes) and run **last scene first**: under `reuse_end_frame` an applied
  end-frame fix rewrites the next scene's carried opening, which would put that
  scene's check out of date and refuse its fixes if it came later. `proposeFix`
  now returns a `reason` with a refusal, carried on the `ValidationError`'s
  `details`: `prompt_already_asks` (a frame finding whose prompt is right) drops
  the scene's seed instead; `already_resolved` is a skip. Then the scenes whose
  frame prompts changed or need a new seed, plus `keyframeRerunFollowOn`, go to
  `enqueueKeyframeRerun`; the run polls `getQueue` until the render is over, and
  if the project's keyframe check is off queues `keyframes` checks of what
  rendered (`afterRender`, so the engine is released after). Progress is
  `fixRun` on the scene-checks GET; a run counts in `busyReasons`, and checks
  are refused while it is fixing.
- **Check first** (`checkThenRender`): checks run while the planning model is
  loaded, then scenes without an open error go to `enqueueKeyframeRerun` /
  `enqueueVideoRerun` (which evict the model before GPU work); the rest are held
  and reported on the follow-up.

The queue is in-process and sequential (`scene-check-service.ts`), the same shape
as the scene queue. QC itself was not folded in: it grades attempts and stores
`qcResult` on them, but now receives the same `review-context.ts` people and
previous scene.

### 4.2c The project run scheduler

Nothing owned the GPU across projects: the canvas queue and the scene queue each
have one worker, but neither knows about the other, and the scene queue picks the
lowest scene number across *all* projects. The Scheduler
(`lib/services/scheduler-service.ts`) is a thin sequencer **above** both. It never
runs a unit of work; it decides when the next run may begin, then calls the same
service the run's own button would.

```mermaid
flowchart LR
    ui["Scheduler tab<br/>polls GET /api/scheduler"] --> svc["scheduler-service<br/>worker on globalThis"]
    svc --> file[/"library/run-schedule.json"/]
    svc -->|"waits on"| busy["generation-busy<br/>isGenerationBusy()"]
    busy --> q1["agent runs · canvas queue · scene queue<br/>scene checks · durable drains · single renders"]
    svc -->|storyboard| cq["enqueueCanvasRun / enqueueDurableCanvasRun"]
    svc -->|keyframes| kq["enqueueKeyframeRerun"]
    svc -->|video| sq["enqueueSceneRun / enqueueDurableSceneBatch"]
    svc -->|"storyboard after a render"| rs["restartWangp()<br/>wan2gp-mcp-launcher -Action Restart"]
    routes["GPU-starting routes"] -->|"assertManualRunAllowed()"| state["scheduler-state<br/>running item"]
```

- **Worker.** Exists only while the schedule is `running`: wait until
  `isGenerationBusy()` is false, take the first `queued` item, revalidate it,
  prepare the GPU, dispatch, poll the underlying queue every `SCHEDULER_FOLLOW_MS`,
  record the outcome, settle. Idle, paused and completed schedules hold no timers.
- **Exclusivity.** `generation-busy.ts` is the one place that knows every GPU
  user, including single-scene renders, which `trackSceneRender` now tracks.
  Route handlers that start GPU work call `assertManualRunAllowed()` and answer
  409 while an item runs; the services themselves are unguarded so the Scheduler
  does not trip over itself. `tests/scheduler.test.ts` fails when a route that
  calls a GPU-starting service lacks the guard.
- **Failure policy.** A `failed` item skips the same project's later items;
  `completed_with_errors` skips nothing.
- **`full_auto`.** A scheduled storyboard adds its project to
  `scheduler-state`'s suppression set, and `autoStartMedia` returns early for it.
- **Restart.** `instrumentation.ts` calls `loadScheduleAtStartup()`: `running`
  becomes `paused`, the running item `interrupted`, and nothing is dispatched.
  An unparseable schedule file is quarantined and replaced by an empty one.
- **Planning model.** Before a storyboard item the worker loads the selected
  planning runtime (`loading_planning_model`) — LM Studio's model, or WanGP's
  engine, which `loadPlanningModel()` starts after emptying LM Studio. Render items
  unload both through the same `unloadPlanningModelForGeneration()` as a manual
  render. See [§3.5a](#35a-where-planning-runs-an-openai-compatible-server-or-wangps-engine).

### 4.3 The prompt acceptance gate

Everything upstream of here is *instruction*. The image agent is told to name the
anatomy, keep the action, refuse euphemism and choose a framing that can hold the
people in it — and nothing checked that it did. The response contract asks for
three strings, and a coy, generic or half-empty prompt satisfies it exactly as
well as a faithful one, so a scene could be planned correctly, prompted
correctly, and still render two people standing near each other.

`lib/agents/prompt-gate.ts` is the check between "the agent was instructed" and
"this prompt depicts the scene". It runs on every image prompt before a render is
spent on it.

```mermaid
flowchart TD
    P["image prompt"] --> G["gateImagePrompt(prompt, frame, ctx)"]
    G -->|"no codes"| OK["send to WanGP"]
    G -->|"codes"| R["retry once, system prompt carrying<br/>gateRepairDirective(codes)"]
    R --> G2{"retry clean?"}
    G2 -->|yes| OK
    G2 -->|"no — keep whichever<br/>answer had fewer codes"| D["repairImagePrompt<br/>deterministic, from the card's own words"]
    D --> OK
    D -.->|"surviving codes → execution<br/>+ logEvent prompt.gate"| T["telemetry"]
```

The codes are **sufficiency checks, asked separately**, because a prompt can
satisfy one and none of the rest. The first version asked only whether the prompt
contained *any* mature-content keyword, and a prompt that named the scene's act
in a single label passed it clean: the act was labelled and nothing an image
model can draw was described.

| Code | What it catches | Repairable from the card |
|---|---|---|
| `prompt_blank` | Schema-valid but empty or too short to render | Opening from `visualDescription` |
| `action_dropped` | The scene's physical action is not in the prompt that renders it | No — a third of the card's content words cannot tell a paraphrase from a drop |
| `participant_missing` | Somebody the scene puts in the shot is unnamed, so their cast sheet is never appended | Yes |
| `state_missing_in_prompt` | The recorded physical state holds someone, or gives them an object, and the written prose does not say so. Never raised on an edit, a structured prompt, a carried opening or a close-up. The image pass adds the sentence itself, so it does not spend the retry; stored prompts report it (`missingStateFacts`) |
| `person_undescribed` | Somebody in `frameParticipants` is only named, counted or used to place the camera: no sentence of the written prose says anything of them (`undescribedInFrame`). Not asked of a carried opening, an edit or a structured prompt | No — the retry is told who |
| `euphemism` | The act replaced by a phrase naming an idea rather than a thing | Restated from the card — this frame's instant only |
| `anatomy_unnamed` | Nothing for the model to draw | Restated from the card — this frame's instant only |
| `contact_unstated` | Nothing says what is inside, against or around what | No — a template cannot choose |
| `position_unstated` | The bodies have no arrangement to hold | No — a template cannot choose |
| `motion_in_still` | Rhythm, camera travel or duration in a single frame | No |
| `wardrobe_contradicts_act` | Clothing on a body the act undresses | Yes, `withoutInventedGarments` |
| `framing_too_tight` | A shot size too tight to hold the people named in it | Yes — `withFramingFloor` widens the shot phrase before the gate (and the framing the agent is told to open with), recorded as `repaired=framing_too_tight` |
| `focal_point_hidden` | The camera is on the wrong side of the body part the frame is about | Yes, three-quarter rear |
| `headcount_mismatch` | The closing frame adds somebody the opening frame has not got | No — pair-level |

**Camera height is read from words about the camera** (`camera-height.ts`): the shot
plan, then the camera note, then the description, stopping at the first that states
one. "Overhead" beside an arm or a lamp, light "from above" and a move the text rules
out do not count; a figure in metres does, in a plan. `deriveEndFraming` takes the
height the plan moves the camera to. Two heights with no move between them is a plan
contradicting itself, so the opening height stands.

**What a restatement may carry.** The card's `actionDescription` is written for the
clip and the edit, so pasting it whole into a keyframe put camera travel, a second
shot size ("Opens on the identical frame segment 8 ended on: ECU…") and the action
from start to finish into a single instant — up to 234 words, in front of the
headcount sentence the same repair added. `repairImagePrompt` now restates only the
frame's own instant (`stillStates`, after `withoutShotDirections` drops shot sizes,
lenses and continuity directions), caps what it restates at 60 words, appends it
after every structural sentence, and adds nothing to a frame with nobody in it.
`imageBudget.fit` gives that restatement up first when a frame is over its ceiling,
and if the protected trim still cannot reach the ceiling — every sentence about a
body reads as a constraint, so in a frame of people nearly all are — it trims again
keeping only the opening, what describes each person (`describingSentences`), the
headcount and the approved requirements, and records `over_budget` if those alone
do not fit. It used to keep each person's first *mention*, which was often the
camera line ("from Ana's left"), and cut the sentence saying she was held. Of the
rest, light goes before the set and the set before anything about a body
(`trimRank`). A stored keyframe still longer than its model's encoder
reads (`imageEncoderWords`: about 370 words for Krea) raises `prompt_too_long`.

Four properties worth stating:

1. **Mature-scene checks are gated on the card, not the project.** `depictsSexAct`
   reads euphemistic phrasing too, because a card that describes a mature scene
   indirectly still needs a prompt that describes it directly. An unclothed state
   is deliberately *not* treated as a mature scene: asking a frame where someone
   is changing to name anatomy is a demand the scene cannot meet.
2. **Three checks run for every project, mature-rated or not.** `motion_in_still`
   spent its first three releases switched off for general-audience work, which is
   exactly wrong — a keyframe is one held instant whatever it contains. So do
   `framing_too_tight` and `focal_point_hidden`: a hand on a shoulder blade is as
   invisible from the front as anything else.
3. **The retry is told the reason, not just rejected.** `gateRepairDirective`
   turns each code into a sentence naming the fault and the fix, which is the
   difference between a second attempt and the same attempt again.
4. **The deterministic repair never restates.** It guarantees the concrete text
   the card already holds reaches the render rather than being lost. An early
   version appended the whole action and then appended its direct sentences
   individually, so a repaired prompt carried the act three times — twice
   verbatim — and a sampler weights a repeated sentence twice.

A gate code that survives the retry is recorded on the execution, so a prompt the
repair could only flag is findable afterwards rather than discovered at the GPU.
`scripts/storyboard-health.ts` reads exactly that.

**The camera axis nobody was naming.** `framing_too_tight` and
`focal_point_hidden` are two halves of the same omission. Shot size, lens, camera
height and movement were all specified per scene and all describe how high the
camera is or how much of the frame it fills; nothing said where it stood *around*
the subject, which decides whether a given side of a body faces the lens. Live, a
frame whose whole content was a hand placed on the far side of another person's
body named the contact point and the pose, opened "Medium close-up, eye level"
with the pair staged facing each other, and rendered the hand on her **hip** —
the only place the camera could see one. `lib/media/viewpoint.ts` adds the axis;
`focalSide()` reads what the frame is about from the card while `sideVisibleIn()`
reads where the camera is from the prompt. It is rear-only on purpose: one body's
front against another's back is plainly visible from behind, and a symmetric rule
fired on six correct frames in one project, including a rear-facing pose shot
from a rear camera.

### Scene continuity and the seam

`project.sceneContinuity` decides what a scene inherits from its predecessor:
`cut` (render both frames), `reuse_end_frame` (start from the previous end frame),
`continue_video` (continue from the previous clip). It is now read in **two**
places, planning as well as rendering.

**Planning.** A segment boundary exists because the video model renders about
`segmentSeconds` at a time — a technical join, not a creative cut.
`lib/agents/continuity.ts` turns the mode into a directive: on the continuing
modes the Cinematographer holds shot size, lens and camera height across
boundaries and varies movement instead, while the Storyboard and Image Prompt
agents are told each segment's start frame *is* the previous segment's end frame.
On `cut` the Cinematographer gets the opposite instruction — vary shot sizes for
contrast. `attachScenePrompts` threads the previous scene's `endFramePrompt` into
each call, because an agent cannot match a frame it has not been shown.

**Rendering.** `lib/media/seam.ts` is the backstop. `seamBreak(previous, scene)`
reads the shot size out of each prompt — the agents open with it, and only the
first 160 characters are scanned so the appended cast sheet cannot produce a
false match — and reports a cut when the size changes, falling back to
`transitionIn` naming a cut, dissolve, fade or wipe. Both `resolveContinuity()`
and the phased batch consult it and log `scene.continuity` with the reason.

Inheritance is not free of consequence: the inheriting scene's `startFramePrompt`
is never rendered. The attempt therefore records `startImageInherited` and the
scene card says so, because the Prompts panel would otherwise display text that
had no effect on any image.

### Scene status lifecycle

```mermaid
stateDiagram-v2
    [*] --> planned: storyboard generated
    planned --> generating: POST scenes/:sceneId/generate
    generating --> generated: QC passed
    generating --> needs_review: QC flagged
    needs_review --> generating: regenerate — new attempt
    generated --> approved: approve-attempt/:attemptId
    needs_review --> approved: approve anyway
    approved --> [*]: eligible for assembly
```

### WanGP job lifecycle

```mermaid
stateDiagram-v2
    [*] --> submitted
    submitted --> running: poll
    running --> completed: files ready
    submitted --> cancelled: cancel
    running --> cancelled: cancel or poll budget exhausted
    running --> failed: error
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

---

## 5. Audio path

Dialogue and narration are **performed by the video model** from the scene prompt —
the mock video-prompt builder quotes spoken lines inline in prose, matching the
format WanGP's LTX-2 defaults expect, and appends a lip-sync instruction. Nothing
in StoryForge synthesizes speech.

The Audio Director therefore plans only the beds that are generated separately:

```mermaid
flowchart LR
    SB["Storyboard scenes<br/>id · sceneNumber · duration"] --> AD["Audio Director<br/>audioDirectorAgent"]
    P["Project flags<br/>musicRequired · sfxRequired ·<br/>narrationRequired · dialogueRequired"] --> AD
    AD --> PLAN["AudioPlan<br/>voiceProfiles · sceneAudioCues · cues[]"]
    PLAN --> CUE["audio-service<br/>add / update / remove cue"]
    CUE -->|"validates cue fits inside scene"| CUE2["AudioCue<br/>start · duration · gain ·<br/>fades · duckNativeDb"]
    CUE2 --> GENA["generateAudioCue<br/>buildAudioManifest → runToCompletion"]
    GENA --> APP["approveAudioCue<br/>requires generatedPath"]
    APP --> MIX["assembly mixAudio pass"]
```

Cue defaults encode intent: **music** sits under the clip at `-8 dB` with long
fades and ducks the native track `-12 dB`; **SFX** sits on top at `-3 dB` with
near-instant fades and no ducking. Editing a cue's *timing* preserves rendered
audio; editing its *prompt* clears `generatedPath` and un-approves it.

---

## 6. Assembly & export

Assembly is gated on approval and reports what is missing before it does any
work, so the screen states the approval count before it will build anything. The
export package below the player is written from the same record.

![The assembly screen: approval count, the assembled rough cut, its source clips and the export package](../public/screenshots/assembly.png)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Assembly view
    participant API as POST /assemble
    participant AS as assembly-service
    participant FC as buildFinalCutPlan
    participant MX as resolveCueTimeline
    participant FF as FfmpegRunner — mock ↔ native
    participant DB as repository

    UI->>API: assemble
    API->>AS: assembleRoughCut(projectId)
    AS->>FC: plan from approved attempts
    FC-->>AS: FinalCutPlan — clips, totalDuration, finalTrimSeconds
    AS->>FF: concat(clips → assembly/{title}-{timestamp}-rough-cut.mp4)
    FF-->>AS: roughCutPath
    AS->>MX: resolveCueTimeline(plan, audioPlan.cues)
    MX-->>AS: absolute-timeline cues
    alt cues present
        AS->>FF: mixAudio(roughCut → assembly/{title}-{timestamp}-final-cut.mp4)
        FF-->>AS: finalPath
    end
    AS->>DB: store assembly · status = assembled
    AS->>AS: ffprobe (native only) → logEvent assembly.completed
    API-->>UI: ProjectRecord
```

The mix is a **second pass with the video stream copied**, so iterating on audio
never re-encodes picture, and the rough cut survives as the un-scored reference.
Per-scene trim is applied during the concat — the final scene's duration already
absorbs `trimAtEndSeconds`, so `finalTrimSeconds` is a record of discarded
material and must not be subtracted twice.

**Clip trims.** `project.clipTrim` (every scene) and `project.sceneTrims[sceneId]`
(which *replaces* it for that scene) cut up to 1 s, in 0.05 s steps, from the head
and tail of each clip (`lib/media/clip-trim.ts`). A scene trim carries the
`attemptId` of the take it was set on and applies to no other, so a re-render —
always a new attempt — resets it. The plan records the trims that
actually applied — a clip is never cut below 0.5 s — and each clip's duration
after them, so cue offsets and the total follow automatically. The native runner
takes the tail trim from the *probed* end of the file, not the plan's estimate.
`POST /clip-freezes` runs ffmpeg `freezedetect` over each scene's approved (else
newest) take and returns suggested trims without saving them; its noise floors
(−45 / −40 / −35 dB) were calibrated on real WanGP renders. `PATCH
/assembly-settings` saves trims and `loudnessNormalize`, which adds an EBU R128
`loudnorm` (−14 LUFS) stage to the concat and mix audio.

Cuts are named for their project and the moment they were made
(`lib/export/file-name.ts`), because the download header is built from the file's
own basename: when every project produced `rough-cut.mp4`, a folder of finished
pieces was a row of identical names and the second one downloaded became
`rough-cut (1).mp4`. The kind stays in the name because both cuts share a folder.
Re-assembling replaces the previous cut rather than accumulating them.

Export package via `GET /api/projects/{id}/export?format=…`:
`json` · `md` · `manifest` · `animatic` · `final-cut`.

---

## 7. Data model

`ProjectRecord` is the per-project aggregate. Each agent owns exactly one slot on
it, which is what makes agents independently re-runnable.

```mermaid
classDiagram
    class ProjectRecord {
        Project project
        CreativeVariant[] variants
        string selectedVariantId
        StoryPlan storyPlan
        ConceptVisuals conceptVisuals
        ConceptFidelity conceptFidelity
        WorldBible worldBible
        DirectorialPlan directorialPlan
        CinematographyPlan cinematographyPlan
        ArtDirectionPlan artDirectionPlan
        StoryboardSnapshot storyboard
        AudioPlan audioPlan
        AnimaticPlan animaticPlan
        Map~sceneId, SceneAttempt[]~ attempts
        Map~sceneId, ScenePreview~ previews
        Assembly assembly
        ArtifactExecution[] executions
        HistoryEntry[] history
    }
    class Project {
        string id
        string concept
        int requestedDurationSeconds
        int segmentSeconds
        int segmentCount
        int finalTrimSeconds
        string aspectRatio
        string resolutionPreset
        string videoResolutionPreset
        string modelStrategy
        string imageModel
        string videoModel
        bool useCharacterReferenceImages
        bool videoCharacterReferences
        int videoReferencesPerCharacter
        map~sceneId,WardrobeChange[]~ wardrobeChanges
        ProjectStatus status
    }
    class StoryboardSnapshot {
        CreativeBrief brief
        VisualBible visualBible
        Scene[] scenes
    }
    class Scene {
        string id
        int sceneNumber
        int startTimeSeconds
        int targetDurationSeconds
        int trimAtEndSeconds
        string storyBeat
        string cameraMovement
        bool subjectFaceVisible
        string[] charactersPresent
        SceneStatus status
        ScenePrompts prompts
    }
    class ScenePrompts {
        string startFramePrompt
        string endFramePrompt
        string imageNegativePrompt
        string videoPromptSegment
        string videoNegativePrompt
        string[] promptQualityChecklist
    }
    class SceneAttempt {
        string id
        int attemptNumber
        string startImagePath
        string endImagePath
        string videoPath
        string[] settingsIds
        QCResult qcResult
        bool approved
    }
    class QCResult {
        bool passed
        number score
        string severity
        string[] issues
        string regenerationInstructions
    }
    class AudioPlan {
        VoiceProfile[] voiceProfiles
        SceneAudioCue[] sceneAudioCues
        AudioCue[] cues
    }
    class Assembly {
        FinalCutPlan plan
        string roughCutPath
        string finalPath
    }

    ProjectRecord --> Project
    ProjectRecord --> StoryboardSnapshot
    ProjectRecord --> AudioPlan
    ProjectRecord --> SceneAttempt
    ProjectRecord --> Assembly
    StoryboardSnapshot --> Scene
    Scene --> ScenePrompts
    SceneAttempt --> QCResult
```

`SceneDraft` is `Scene` minus `prompts` — the type system encodes the hand-off from
the Storyboard Artist to the prompt agents. The draft also carries the
`wardrobeChanges` the Storyboard Artist declared, which `foldWardrobeChanges` lifts
onto the project before any prompt is written; they live on the project rather than
the scene because a change carries forward to every scene after it.

### 7.1 Where data actually lives

**No database is in use today.** Storage is on the local filesystem, split three ways:

| What | Where | Durability |
| --- | --- | --- |
| `ProjectRecord` — project, variants, all agent plans, storyboard, audio plan, attempts, assembly metadata, history, SPEC-004 executions | **`./projects/{projectId}/project.json`**, written atomically | Survives restart |
| Durable task state — SPEC-008 queue entries, states, external job ids, lease | **`./projects/{projectId}/tasks.json`**, written atomically | Survives restart; only written when `DURABLE_TASKS=true` |
| Run schedule — Scheduler items, states, outcomes (ids, titles and redacted reasons only) | **`./projects/library/run-schedule.json`**, written atomically | Survives restart; a running schedule reloads paused |
| Rendered media — images, video segments, the assembled cuts | **Local filesystem** under `config.dataDir` (`./projects/{projectId}/…`) | Survives restart |

```mermaid
flowchart LR
    svc["Services"] --> repoIface["ProjectRepository interface<br/>create · get · list · update · delete · purge"]
    repoIface --> file["FileProjectRepository<br/>write-through cache + atomic write"]
    repoIface -. "tests, STORYFORGE_PERSISTENCE=memory" .-> mem["InMemoryProjectRepository"]
    file --> disk[/"./projects/:projectId/project.json"/]

    tasks["Task service"] --> taskRepo["TaskRepository<br/>SPEC-008"]
    taskRepo --> taskFile[/"./projects/:projectId/tasks.json"/]

    svc --> fs[/"config.dataDir<br/>./projects/:projectId/assembly/*.mp4"/]
    wangp["WanGP output"] --> fs
    ff["ffmpeg concat / mixAudio"] --> fs

    repoIface -. "no implementation exists" .-> prisma["PrismaProjectRepository<br/>not written"]
    prisma -.-> pg[("PostgreSQL")]

    classDef todo stroke-dasharray: 5 5,color:#94a3b8;
    class prisma,pg todo;
```

What exists versus what is wired:

- **The interface is real.** `lib/db/repository.ts` defines `ProjectRepository`,
  and every service talks only to it — no service imports a store implementation
  directly. Swapping in a durable store requires no application-logic changes.
- **`config.persistence` defaults to `file` and is acted on.** `lib/db/store.ts`
  returns `InMemoryProjectRepository` only for `STORYFORGE_PERSISTENCE=memory`
  (tests and throwaway runs) and `FileProjectRepository` otherwise.
- **Writes are atomic.** `FileProjectRepository.write` writes `project.json.tmp`
  and renames it, so a crash mid-write leaves the previous record intact rather
  than a truncated file. Writes are serialised on one repository-wide promise
  chain; the cache is write-through, so reads never touch the disk after the
  initial hydrate.
- **Task state is a separate file.** SPEC-008 keeps `tasks.json` beside
  `project.json` so a corrupt task file can be quarantined without losing the
  project, and so a scene transition does not rewrite the whole storyboard. It
  has its own per-project write chain.
- **`prisma` silently falls back to `file`.** `PersistenceMode` admits
  `"prisma"`, but no `PrismaProjectRepository` exists and `store.ts` treats it as
  `file` without warning.
- **`prisma/schema.prisma` is a scaffold only.** It declares a `postgresql`
  datasource and models that are neither generated, migrated, nor queried.
- **`docker-compose.yml` ships a Postgres service** so the durable path can be
  developed against, but the running app never connects to it.

Practical consequences: a project survives a restart, but two app instances
sharing one data directory will clobber each other — there is no cross-process
lock. There is no transactional boundary either: each service builds a new
`ProjectRecord` immutably and calls `repository.update(id, record)` as a
whole-object replace, which is last-write-wins under concurrency. A task
transition and a project change are two separate writes, so they are not atomic
with respect to each other; reconciliation re-derives task state from artifacts
rather than trusting the task file alone.

### Project status lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft: POST /api/projects
    draft --> storyboard_ready: generate-storyboard
    storyboard_ready --> generating: first scene generated
    generating --> generating: retry attempts
    generating --> assembled: assemble
    assembled --> [*]
```

Every state change also appends a `HistoryEntry` (`variants.generated`,
`variant.selected`, `world_bible.generated`, `storyboard.generated`,
`audio_cue.added`, `scene.generated`, `assembly.completed`, …). The Agentic Canvas
renders this as the project's decision log.

---

## 8. API surface

```mermaid
flowchart LR
    subgraph proj["/api/projects"]
        p1["POST / · GET /"]
        p2["GET · PATCH · DELETE /:projectId"]
        p3["PATCH /:projectId/models · GET /:projectId/model-choice"]
        p4["POST /import · POST /:projectId/duplicate"]
        p5["GET · POST · DELETE /:projectId/concept-images"]
        p6["POST /:projectId/read-concept-images · POST /:projectId/concept-fidelity"]
    end
    subgraph agentsapi["Agent triggers — /api/projects/:projectId"]
        a1["POST generate-variants · GET variants"]
        a2["POST variants/:variantId/select"]
        a3["POST generate-world-bible"]
        a4["POST generate-directorial-plan"]
        a5["POST generate-cinematography-plan"]
        a6["POST generate-art-direction-plan"]
        a7["POST generate-story-plan"]
        a8["POST generate-storyboard"]
        a9["POST generate-audio-plan · POST generate-animatic"]
        a10["PATCH plans/:agentKey"]
        a11["GET · POST · DELETE canvas-run"]
        a12["GET · DELETE agent-run"]
    end
    subgraph scene["Scene authoring — /api/projects/:projectId"]
        s1["PATCH scenes/:sceneId/card"]
        s2["PATCH · POST scenes/:sceneId/prompts · GET prompts"]
        s3["PUT scenes/:sceneId/wardrobe"]
        s4["POST repair-prompts · POST undressed-scenes"]
        s5["POST scenes/insert · POST scenes/:sceneId/move"]
        s6["DELETE scenes/:sceneId/delete"]
        s7["GET · POST · DELETE scene-checks · PATCH scene-checks/:sceneId<br/>POST · PUT scene-checks/:sceneId/fix<br/>POST physics · POST physics/:sceneId"]
        s8["POST · PUT feedback/cards · POST cards/rewrite"]
    end
    subgraph gen["Generation & media"]
        g1["POST scenes/:sceneId/generate"]
        g2["POST scenes/:sceneId/approve-attempt/:attemptId · POST approve-all"]
        g3["POST scenes/:sceneId/deepy"]
        g4["GET media · GET media/:assetId"]
        g5["PATCH scenes/:sceneId/framing · DELETE scenes/:sceneId/seed · DELETE seeds"]
        g6["POST · DELETE scenes/:sceneId/face-swap"]
        g7["POST · DELETE scenes/:sceneId/keyframe · POST scenes/:sceneId/import-frame"]
        g8["GET · POST · DELETE queue · GET tasks"]
        g9["POST · DELETE opening-frame"]
    end
    subgraph audio["Audio cues"]
        c1["GET · POST audio-cues"]
        c2["PATCH · DELETE audio-cues/:cueId"]
    end
    subgraph out["Assembly & export"]
        o1["POST assemble"]
        o2["GET exports · GET export?format="]
    end
    subgraph wg["/api/wangp"]
        w1["GET status · GET models · GET loras"]
        w2["GET models/:modelType/schema"]
        w3["POST jobs · GET jobs/:jobId · POST jobs/:jobId/cancel"]
    end
    subgraph lib2["Library & app settings"]
        ch["GET · POST /api/characters<br/>GET · PATCH · DELETE /api/characters/:id<br/>POST · DELETE /api/characters/:id/image"]
        st["GET · PUT /api/settings/system-prompts<br/>GET · PUT /api/settings/generation-defaults"]
        ll["GET /api/llm/status · GET /api/llm/throughput · POST /api/llm/:action"]
    end
    ce["POST /api/concept/enhance"]
    h["GET /api/health"]
```

Three things the shape encodes. **The character library is project-independent** —
it lives at `/api/characters`, and a project references entries by id, which is
why a wardrobe change is stored per project rather than on the character.
**Long-running work is polled, not awaited**: `canvas-run`, `queue`, `tasks`,
`scene-checks` and `/api/scheduler` are each a queue surface, because an agent or a render is minutes of local GPU or
CPU and an HTTP request that waits for it is one navigation away from being
abandoned. **Scene authoring is structural as well as textual**: `insert`, `move`
and `delete` edit the running order in place, which exists so that fixing one
beat does not cost the project's rendered media.

---

## 9. Configuration, flags & the mock strategy

`lib/config.ts` reads `process.env` once and exposes a typed, frozen object.
Everything defaults off/local.

```mermaid
flowchart LR
    env[".env / process.env"] --> cfg["lib/config.ts"]
    cfg --> flags{"feature flags"}

    flags -->|AI_PLANNING_ENABLED| llm["getPlanningProvider()<br/>null ⇒ deterministic builders"]
    flags -->|"WANGP_LLM_ENABLED · PLANNING_ENGINE"| wllm["planning engine<br/>server ↔ WanGP engine (wangp-llm-service)"]
    llm --> wllm
    flags -->|WANGP_MCP_ENABLED| wangp["getWangpClient()<br/>MockWangpClient ↔ LiveWangpClient"]
    flags -->|FFMPEG_ENABLED| ff["getFfmpegRunner()<br/>Mock ↔ Native subprocess"]
    flags -->|DEEPY_ASSIST_ENABLED| dp["runDeepy()<br/>labelled simulation when off"]
    flags -->|ANIMATIC_ASSEMBLY_ENABLED| an["animatic preview render"]
    flags -->|PLATFORM_DERIVATIVES_ENABLED| pd["platform derivative exports"]
    flags -->|STORYFORGE_PERSISTENCE| repo["repository<br/>file (default) ↔ in-memory"]
```

| Interface | Default (mock) | Live path |
|---|---|---|
| `PlanningProvider` | deterministic builders | OpenAI-compatible chat completions — to `OPENAI_BASE_URL`/OpenAI, or to the WanGP LLM server it starts on demand |
| `WangpClient` | `MockWangpClient` — completes in two polls | `LiveWangpClient` over MCP at `WANGP_MCP_URL` |
| `FfmpegRunner` | `MockFfmpegRunner` | native `ffmpeg` / `ffprobe` subprocess |
| `ProjectRepository` | `FileProjectRepository` — JSON under `config.dataDir` | `InMemoryProjectRepository` for `STORYFORGE_PERSISTENCE=memory`; Prisma/Postgres is scaffolded only, see [§7.1](#71-where-data-actually-lives) |
| Deepy | simulated, clearly labelled | live Deepy sidecar |

The repository and WanGP client are both pinned to `globalThis` so they survive
Next.js hot-module reloads and are shared across route handlers.
`STORYFORGE_PERSISTENCE` is read and acted on: `file` is the default and the only
durable implementation, `memory` is selected by tests and throwaway runs, and
`prisma` silently falls back to `file`.

### 9.1 Only the app loads `.env.local`

Next loads `.env.local` automatically. **`tsx` does not**, so every script under
`npm run` reads whatever `lib/config.ts` falls back to unless it is told
otherwise. That is not a cosmetic difference: a diagnostic that reports *your*
configuration while running on someone else's defaults is worse than one that
reports nothing, because it is believed. It had `llm:context` printing
`OPENAI_MAX_TOKENS: 12000` against a file that said 16000, and left every WanGP
probe looking for a server on `127.0.0.1`.

Every config-reading script therefore runs as
`tsx --env-file-if-exists=.env.local`. The `-if-exists` form matters — plain
`--env-file` throws when the file is absent, which is the normal state of a fresh
clone and of CI.

---

## 10. Cross-cutting concerns

- **Validation** — Zod at every trust boundary: request bodies, external payloads,
  and *agent output*. The orchestrator re-parses the assembled snapshot before it
  is ever persisted, so a malformed artifact cannot reach the store.
- **Telemetry** — structured single-line JSON with a closed event taxonomy in
  `lib/telemetry/index.ts`. Around a hundred events, grouped by subject:
  `project.*`, `storyboard.*`, `agent.*` (including `agent.llm.failed`,
  `agent.fallback`, `agent.segment_gap_filled`, `agent.arc_climax_early`), `prompt.*` (`prompt.composed`,
  `prompt.gate`), `wangp.*` (discovery, model selection, job lifecycle, steps and
  resolution resolution), `scene.*`, `scene_queue.*`, `canvas_queue.*`, `task.*`,
  `face_swap.*`, `lora.dropped`, `character.*`, `audio_cue.generated`,
  `llm.runtime` and `llm.wangp` (planning-runtime load, unload, spawn, ready),
  `assembly.*` and `health.check`. The union type is the list; adding an event
  means adding it there, which is what keeps the taxonomy closed.
  Fire-and-forget; never throws into a request path.
- **Error taxonomy** — `NotFoundError` / `ValidationError` in `lib/errors.ts` map
  to 404 / 400; handlers return `{ error, details }`.
- **Media path safety** — `lib/media/path-policy.ts` and `refs.ts` gate which
  files may be served through `/api/projects/{id}/media/{assetId}`, so generated
  output is never exposed by raw filesystem path.
- **Health** — `GET /api/health` backs the container healthcheck.

---

## 11. Testing architecture

```mermaid
flowchart LR
    unit["Unit — Vitest<br/>duration · schemas · model router ·<br/>settings · QC · export · audio mix"]
    integ["Integration — Vitest + DI<br/>orchestrator · agents · canvas ·<br/>media-service · assembly · wangp mock"]
    comp["Component — Testing Library<br/>new-project form · agentic canvas ·<br/>animatic review"]
    e2e["E2E — Playwright<br/>storyboard · agentic canvas ·<br/>generation console · media · assembly"]
    smoke["Scripts — tsx<br/>smoke · live-e2e · llm-probe ·<br/>llm-bench · wangp-probe · prompt-check"]

    unit --> gate{{"quality gate"}}
    integ --> gate
    comp --> gate
    e2e --> gate
    smoke --> gate
```

Because every agent takes its provider as an argument and the orchestrator accepts
`OrchestratorDeps`, the entire agent pipeline is testable by injecting a fake
`PlanningProvider` — or `null` to assert deterministic parity. No test needs cloud
credentials or a running WanGP server.

The WanGP LLM server is covered on both sides without a GPU: its Python unit tests
(`npm run test:wangp-llm`) drive the real HTTP handler with a fake engine, and the
Vitest suites (`wangp-llm-service`, `llm-runtime`, `planning-model-settings`) stand
up a fake server that answers as it does, including its `json_schema` refusal, with
`spawn` and `process.kill` stubbed.

---

## 12. Deployment

```mermaid
flowchart TB
    browser([Browser]) -->|":3200"| appc
    subgraph compose["docker-compose"]
        appc["app — Next.js standalone<br/>node server.js · /api/health"]
        dbc[("db — postgres:16-alpine<br/>pg_isready healthcheck<br/>provisioned, not yet consumed")]
    end
    appc -. "DATABASE_URL — reserved" .-> dbc
    appc --> vol[/"volume ./projects<br/>rendered media"/]
    appc -.->|"WANGP_MCP_URL"| wangp["WanGP MCP server<br/>host GPU"]
    appc -.->|"OPENAI_BASE_URL"| lm["Local LLM server"]
```

WanGP's engine is not available to the container: StoryForgeAI starts it as a
child process with WanGP's Python on the same host, so `WANGP_LLM_ENABLED` is for
the native `npm start` / `run-storyforge-ai.bat` deployment.

Multi-stage `Dockerfile` (`deps` → `builder` → `runner`) produces a self-contained
Next.js standalone image running as a non-root user. Project state is JSON on
disk, so `./projects` carries both the records and the rendered media and is the
one path that must be volume-mounted — without it a container restart loses the
projects as well as their output. The bundled Postgres service is provisioned for
the future durable store and is not yet used.
