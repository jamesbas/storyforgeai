# StoryForgeAI — Story Fidelity and Drift Assessment

**Assessment date:** December 13, 2026  
**Repository:** [jamesbas/storyforgeai](https://github.com/jamesbas/storyforgeai)  
**Reviewed revision:** [`e46a674180ed902e79161d8162a71cd5001f3534`](https://github.com/jamesbas/storyforgeai/commit/e46a674180ed902e79161d8162a71cd5001f3534), `main`  
**Scope:** Original concept → Agentic Canvas → narrative arc → storyboard → image/video prompts → keyframes and video → quality checks.  
**Assessment type:** Static source review; architectural recommendations and proposed acceptance tests, not implemented changes.

## 1. Executive summary

StoryForgeAI has substantial existing machinery for creative planning, character consistency, wardrobe, framing, prompt validation, scene checks, provenance and image-based concept fidelity. The problem is not a lack of agents. It is the absence of a consistently enforced, authoritative representation of the user's original creative requirements throughout the pipeline.

**The observed drift is plausibly caused by both the application architecture and model limitations. A stronger language model can improve adherence, but it cannot recover a requirement that is absent from its input. Nor can a text planner guarantee that an image or video model will respect a complex spatial relationship.**

The BMW example highlights two separate problems: (1) preserving the narrative instruction that the husband and wife remain inside the car while interacting with people outside, and (2) rendering physically plausible car geometry, including an intact roof. These should be separately traceable and independently validated.

The most consequential findings are:

| ID | Priority | Finding | Evidence status |
|---|---|---|---|
| F01 | P0 | The original concept is not included in the explicit image/video prompt-agent payload; the scene card and derived plans become the source of truth. | Confirmed |
| F02 | P0 | Existing concept fidelity is an on-demand, post-render diagnostic, not an upstream adherence gate. Scene Check and QC can approve a faithful rendering of an already incorrect card. | Confirmed |
| F03 | P0 | Locations, important objects and physical relationships lack a unified scene-level structured state contract. BMW identity, roof geometry and occupant location can disappear from prose. | Confirmed architecture gap; incident unverified |
| F04 | P1 | Setting extraction, creative-plan summarization and prompt budgets can omit important details. | Confirmed code paths; incident unverified |
| F05 | P1 | Variant exploration explicitly permits changes to premise and events; existing precedence rules do not explicitly rank original requirements above creative plans. | Confirmed |
| F06 | P1 | Model failure and fallback paths can create structurally valid but generic narrative artifacts; batch acceptance does not prove semantic adherence. | Confirmed |
| F07 | P1 | Default reuse of previous closing frames can propagate visually incorrect geometry and composition. | Confirmed design; incident unverified |
| F08 | P1 | Existing prompt gates detect useful local defects but do not fully verify object identity, actor/action roles or scene-level requirement semantics; remaining warnings can survive repair. | Confirmed |
| F09 | P1 | The deterministic media prompt builder limits motion to the first two sentences; required actions later in a compound scene can be omitted. | Confirmed in builder path |
| F10 | P1 | Cached story plans can be reused after variant selection without a dependency fingerprint in the inspected reuse predicate. | Confirmed path; reproduction recommended |
| F11 | P2 | Planning-model quality, response budgets and rendering-model limitations can compound these weaknesses. | Plausible, not measured on user's run |

**Recommended direction:** introduce an approved, versioned Concept Contract; bind every story beat and scene to it; carry a typed scene state and compact scene-specific requirements into every generation call; validate at planning, prompt and visual boundaries. Reuse the existing Concept Fidelity, Scene Check and provenance infrastructure rather than creating a parallel agent framework.

## 2. Current pipeline and likely drift points

```mermaid
flowchart TD
    A[User concept and project settings] --> B[Optional concept expansion / variant selection]
    A --> C[World Builder and Intake]
    B --> C
    C --> D[Story Architect: segment beats]
    D --> E[Director / Cinematographer / Art Director]
    E --> F[Visual Bible and batched Storyboard Artist]
    D --> F
    F --> G[Image Prompt Agent and deterministic repairs]
    G --> H[Video Prompt Agent]
    G --> I[Keyframe render]
    H --> J[Video render]
    I --> J
    I --> K[Scene Check / QC]
    J --> K
    I -. selected images .-> L[On-demand Concept Fidelity Check]
    A -. concept comparison .-> L
    I -. prior closing frame .-> I
```

The diagram simplifies actual orchestration: Canvas plans are optional, some can run independently, and an existing story arc can be reused. The storyboard orchestrator reads intake, applies the selected variant, obtains or reuses the story plan, builds the Visual Bible and scene drafts, optionally writes dialogue, folds wardrobe state, and then attaches prompts. [Orchestrator, lines 30–95](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/orchestrator.ts#L30-L95). [Project service, lines 680–739](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/project-service.ts#L680-L739).

Early planning agents do receive the concept, because `planningProject()` removes render-only fields, not `concept`. The Storyboard Artist receives the project, brief, Visual Bible, shared creative plans, the current batch's beats and direction, current cast wardrobe, and the previous scene. Therefore it would be incorrect to claim that the original concept is lost immediately. The greatest exposure is the handoff from derived planning artifacts to the final prompt and rendering stages.

## 3. Detailed code findings

### F01 — Original concept is missing from the final prompt-agent input (P0)

**Evidence:** `attachScenePrompts()` constructs `userContext.project` with only `id`, `segmentSeconds`, `style` and `aspectRatio`. Its payload includes the scene draft, frame participants, character information, wardrobe, scene intent, shot plan, a derived setting and camera rules, but not `project.concept` or a structured subset of locked original requirements. The video call spreads this same context and adds keyframe endpoints. See [prompt-agents.ts:601–693](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/prompt-agents.ts#L601-L693) and [845–870](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/prompt-agents.ts#L845-L870).

**Mechanism:** If the Storyboard Artist writes “couple talks with pedestrians near a vehicle” instead of “husband and wife stay seated in the parked BMW while pedestrians speak through the side window,” the Image Prompt Agent has no independent concept evidence that would compel it to restore the missing relationship. The video agent can then reproduce the same drift while faithfully following the keyframe prompts.

**Recommendation:** Pass `sceneRequirements` (stable IDs, concise authoritative facts and prohibitions), `sceneState`, and `conceptRevision` to both agents, including retries and regeneration paths. Include the original concept for high-level planning and optionally as a diagnostic reference; avoid blindly copying the entire concept into each image prompt, since future events and irrelevant characters can leak into the shot. Scope required facts to what must be visible or preserved in that specific frame or clip.

**Acceptance:** A test deliberately removes the BMW and seated-inside constraint from a scene's prose. The next stage must report the omission and repair or hold the artifact, rather than produce a generic car prompt.

### F02 — Quality checks do not consistently use original intent as a source of truth (P0)

StoryForge already recognizes this problem explicitly. The [Concept Fidelity agent](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/concept-fidelity.ts#L8-L32) explains that QC can be blind to a scene card that has already lost the original intent. The implementation compares attached images against `project.concept`, style, tone and creative mode. It is deliberately diagnostic, not fed back into planning.

The [project-service entry point](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/project-service.ts#L1120-L1147) resolves images from the project's `conceptImages` entries of kind `render`; it is not an automatic review of every current scene's output. The [API route](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/app/api/projects/%5BprojectId%5D/concept-fidelity/route.ts#L8-L22) returns findings only. If no vision model is available, images cannot be loaded or the model produces no valid result, the agent returns a report with empty findings and empty images. The `images` field distinguishes no evidence from no findings, but there is no explicit failure/coverage status in this returned object.

The [Scene Check input](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/scene-check.ts#L135-L188) includes scene prose and prompts, people and wardrobe, and at deep level the beat, intent, shot plan, neighbors and frame paths. It does not include the original concept or approved concept requirements. [QC](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/qc-agent.ts#L63-L145) likewise compares scene-level expectations; the deterministic fallback primarily checks required output paths and can mark the result as passed without seeing pixels. Its provenance correctly distinguishes evidence modes, which should be retained.

**Recommendation:** Extend existing checks with a common requirement evaluator. Add (a) a text fidelity gate after the story plan, each Canvas plan and storyboard batch, (b) a prompt fidelity gate after final normalization/trimming and before rendering, and (c) an automatic image fidelity check on current previews/attempts, before they become continuity anchors. Return explicit `passed`, `failed`, `not_checked`, `unobservable` and `review_error` statuses per applicable requirement; distinguish missing images, text-only checks and genuine visual passes. An unobservable fact is not a failure if the approved shot intentionally hides it.

Build on [checkThenRender / resolveFollowUp](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/scene-check-service.ts#L124-L181), which already holds renders on failed checks or unresolved errors. Keep repairs as explicit targeted edits, preserving the user's authority; do not feed a defective render's description back into the canonical story.

### F03 — No unified entity/prop/location state contract (P0)

The [project schema](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/schemas/project.ts#L45-L75) stores the concept as prose. The [Canvas schema](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/schemas/canvas.ts#L25-L70) includes locations, universe rules and per-scene direction. The [scene schema](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/schemas/storyboard.ts#L230-L268) includes prose visual/action descriptions, continuity notes, character presence and frame visibility. This is useful for people and wardrobe, but there is no comparable mandatory typed scene-level object identity, location hierarchy, vehicle state, occupant-to-object relation or permitted object state transition in the inspected path.

**Mechanism:** A car is both a prop and a nested location. A person can be inside its cabin while another is outside at a window. A scene mentioning “park,” “BMW,” and “passersby” does not specify which people stand where, whether the door is open or closed, which window is used, or which geometry must be retained. A render model may try to show the characters and their interaction by making the roof disappear, especially when the requested camera angle is incompatible with the desired view. That is a plausible explanation, not a diagnosis of the actual image.

**Recommendation:** Create stable IDs for entities and locations, with state and spatial relationships at each scene's start/end. Treat object identity and topology as first-class data. Use general relations such as `inside`, `outside`, `adjacent_to`, `seated_in`, `looks_toward`, `speaks_to` and `through`; do not hardcode vehicle-specific logic as the only solution. Optional typed object attributes can represent fixed roof, doors/windows, model and color if the user specifies them. An unspecified attribute should remain unspecified or be an explicitly labeled creative default, not be presented as a user requirement.

Extend existing character/frame-visibility/wardrobe design rather than duplicate it. Allow an approved shot to establish physical state that is not fully visible in the frame, and validate what can actually be seen separately.

### F04 — Setting and prop preservation relies on lossy heuristics (P1)

* [`setting-anchor.ts:30–59`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/setting-anchor.ts#L30-L59) extracts stems only from alphabetic words of at least four letters, clips setting text to 24 words, and rejects certain multiple-location terms including `exterior` and `between`. A three-letter brand such as BMW cannot itself contribute to that stem-coverage test. [`projectSetting()` and `settingSuffix()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/setting-anchor.ts#L97-L137) may return no global setting or suppress the suffix at 40% stem coverage.
* [`creative-context.ts:202–233`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/creative-context.ts#L202-L233) retains the first prop rule, first set-dressing rule, first visual anchor and two forbidden contradictions for compact suffixes. Any later hard requirement is not guaranteed to survive that mechanism.
* [`media-prompt-builder.ts:152–170`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/media-prompt-builder.ts#L152-L170) identifies a setting through a literal World Bible location-name match in the title, visual description or objective; otherwise it returns an empty string. Synonyms or nested locations can miss this check.
* [`media-prompt-renderers.ts:66–114`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/media-prompt-renderers.ts#L66-L114) uses a word budget, protecting opening, quoted and explicitly designated sentences. Other sentences may be skipped. The existing implementation is careful about prompt length, but it cannot inherently know which user-specific detail is indispensable without an explicit requirement list.

**Recommendation:** Preserve these heuristics for optional atmosphere, but never depend on them for hard requirements. Use exact typed entity IDs and aliases for brand/model names, select scene location by ID rather than text matching, and explicitly protect concise location/object/relationship clauses in the relevant render family. Run the requirement gate on the *final effective prompt*, including any render-time rewrites or model-family adaptations. If required content cannot fit, shorten soft styling, split the scene or hold it for review; never silently discard the requirement.

### F05 — Creative variants can intentionally alter the premise (P1)

[`VARIANT_EXPLORER_SYSTEM`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/canvas-agents.ts#L58-L79) explicitly allows `story` variants to change events and viewpoint, and `concept` variants to change premise/framing. [`applyVariantToBrief()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/variant-set.ts#L23-L37) adds the chosen direction, hook, story angle and visual style to the brief constraints. [`precedenceDirective()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/creative-context.ts#L236-L258) ranks pinned character library and Visual Bible above creative plans, but does not explicitly name the original concept or locked requirements as the highest narrative authority. This is an ambiguity, not proof that every variant overrides the concept. The reference-look directive already correctly defers to typed intent ([concept-visuals.ts:60–80](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/concept-visuals.ts#L60-L80)).

**Recommendation:** Add an explicit `Concept adherence` control independent of rating/style or existing creative-mode semantics:

* **Strict (recommended when a user provides a detailed story):** preserve all confirmed facts and events; variants may change camera, look, pacing and presentation only where not locked.
* **Balanced:** invent unspecified details; propose optional narrative alterations for approval.
* **Exploratory:** permit proposed premise/event alternatives, but disclose changes and require acceptance before they replace the canonical concept.

Variant selection should show a diff against locked requirements. Concept expansion should preserve the originally typed text as an immutable revision and create a separate proposed expansion. Do not silently replace hard facts; the current expansion UI behavior was not exhaustively traced in this review.

### F06 — Structurally valid model output and fallbacks can still drift (P1)

[`storyboard-agent.ts:330–428`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/storyboard-agent.ts#L330-L428) passes the correct batch's segment beats and direction but accepts returned cards positionally, filling missing cards with deterministic drafts. A full set of schema-valid cards can still omit a required event or attach the wrong action to a beat. [`story-architect-agent.ts:389–426`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/story-architect-agent.ts#L389-L426) has segment-gap handling and length validation, not a complete original-requirement coverage check.

[`buildStoryPlan()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/mock-agents.ts#L97-L126) produces generic beats such as “Advance beat 7 of the narrative and raise the stakes.” [`buildSceneDrafts()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/mock-agents.ts#L240-L305) can assign all pinned cast to every scene and use a concept gist for setting, rather than building a specific factual scene. [`mock-canvas.ts`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/mock-canvas.ts#L119-L177) similarly supplies generic direction/prop rules. The application already records source/failure reasons via [`executeArtifact()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/provenance.ts#L76-L147); the fallback is not inherently invisible in code.

**Recommendation:** For strict projects, do not automatically use generic fallback artifacts as accepted creative plans. Keep them as visibly degraded drafts, retry the failed stage with targeted constraints or alternate model, and require review if no valid plan is produced. Enforce stable beat IDs and requirement IDs on each returned scene rather than relying solely on list order or count. Add a batch-level coverage check to ensure mandatory events occur in the intended order and no unsupported extra event is introduced.

### F07 — Frame continuity can propagate a defect (P1)

The default [`DEFAULT_SCENE_CONTINUITY`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/types.ts#L154) is `reuse_end_frame`. The prompt-agent path changes opening frame visibility to align with previous closing visibility for non-cut transitions ([prompt-agents.ts:390–403](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/prompt-agents.ts#L390-L403)); it also preserves the inherited opening prompt ([695–738](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/prompt-agents.ts#L695-L738)). This is intentional and helpful when the previous frame is correct. It is a liability if that frame has an absent roof, wrong occupant positions, wrong location or other defect.

**Recommendation:** Gate continuity anchors on approved or verified physical state. If a prior frame violates a hard invariant, hold dependent renders, repair/regenerate the earliest defective frame, and invalidate only descendants that reference it. Use a new-shot transition when a requested camera position cannot be reached from the existing anchor without breaking physical plausibility. For an approved continuous take, keep the seam but require explicit transition state. In the immediate term, try a fresh keyframe for the BMW scene and compare it to the inherited-frame version, holding other variables fixed.

### F08 — Local prompt gates are useful but not semantic guarantees (P1)

[`gateImagePrompt()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/prompt-gate.ts#L718-L780) checks action vocabulary coverage (one-third for larger sets), names, headcount, wardrobe conflicts, physical contradictions, motion in stills and framing. It checks against the scene card, not original concept requirements. A prompt can mention the correct people and action words but invert who is inside/outside. A keyword test is not an entailment test. [`gatedImageCall()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/prompt-agents.ts#L1228-L1274) retries, repairs, fits to budget, records unresolved codes, and returns the repaired value even when findings remain.

**Recommendation:** Keep local rule checks for inexpensive deterministic validation, then run a focused semantic comparison for applicable hard requirements. Differentiate blocking errors from advisory style warnings. A strict-mode hard requirement may not pass because a retry has fewer issues overall; compare by required ID and severity, not only total finding count. Surface a hold status and prevent downstream generation for unresolved critical defects unless the user explicitly accepts a deviation. Validate agent-generated as well as deterministic, hand-edited, repaired and imported prompts.

### F09 — Motion simplification can discard mandatory events (P1)

[`splitMotion()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/media-prompt-builder.ts#L200-L218) retains only the first two sentences of the action description as dominant and secondary motions. This is intentional for generation quality, but if the third sentence contains the key interaction, that event can disappear in the deterministic/spec-rendered path. Not all model-authored paths necessarily use this exact simplification.

**Recommendation:** Assign priority by approved beat/action ID rather than sentence position. Split overfull scenes into multiple clips with approved timing when necessary; preserve essential interaction, causal order and end state. Do not simply increase prompt length or ask one short video clip to perform many simultaneous motions. Distinguish static physical state (roof, seated occupants) from actual motion (pedestrian approaches, conversation, departure).

### F10 — Variant and upstream revision freshness (P1)

[`selectVariant()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/project-service.ts#L798-L809) changes the selected variant ID and history, without visibly invalidating the stored story plan or derived plans at that point. [`storyPlanNeedsWriting()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/project-service.ts#L1560-L1577) accepts an LLM/hybrid arc or user-edited arc based on provenance and edit timestamp; it does not compare a concept/variant/contract input hash. [`generateStoryboard()`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/project-service.ts#L680-L739) can reuse that plan. Explicit story-plan rewrite support already exists, including invalidation of dependent artifacts; the recommendation is to extend that discipline to other upstream revision changes.

**Recommendation:** Store `inputHash`, `conceptRevision`, selected variant ID, dependency artifact revisions and generation/model version on every approved artifact. On variant/concept/locked-state changes, mark derived artifacts stale, show the affected stages, and require regeneration or explicit reapproval. Preserve manual edits in the prior revision; do not silently discard user-authored work. Test the sequence generate arc → change variant → generate storyboard and confirm that a previously valid but incompatible arc cannot be silently reused. This path is a code-level concern; no actual variant change was established for the reported BMW project.

### F11 — Model and runtime factors (P2; controlled validation needed)

[`provider.ts:383–478`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/agents/llm/provider.ts#L383-L478) uses configurable temperature/output budget and documents reasoning-token exhaustion, empty responses, truncated JSON and response-format issues. These can trigger fallback. The app already supports separate models for workflow stages and vision via [`planning-model-settings-service.ts:11–43`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/planning-model-settings-service.ts#L11-L43). A valid JSON result is still not necessarily semantically accurate.

A local model can struggle with long context, multiple actors, fine-grained spatial relationships and simultaneous conflicting creative directives. The image/video model separately struggles with vehicle structure, transparency/reflections, inside/outside relationships and multiple people. It can satisfy the visual demand for faces at the expense of the roof. Neither is proven for your run because the actual prompts, agent executions, models, frames and settings were not supplied.

Use a stronger planning model for the story arc, complex scene batches and optionally the final semantic judge, then test whether the current local model can continue producing render prompts after the contract change. A distinct vision-capable model should verify the final images. Keep output-token and reasoning budgets large enough to complete JSON, inspect actual usage/finish reasons, and test moderate/low temperature for fidelity-oriented stages where supported. Do not reduce context length below the largest actual request; do not assume that increasing context or GPU size alone improves instruction adherence.

## 4. Proposed architecture — Concept Contract and scene state

### 4.1 Authoritative, user-approved contract

Add `lib/schemas/concept-contract.ts` and a corresponding service or agent using existing provider/provenance conventions. Store the contract on the project record. When a project is created:

1. Save the original concept and revision hash before optional expansion.
2. Extract explicit facts, narrative events, spatial relationships, hard exclusions and flexible details. Each extracted hard requirement needs a verbatim evidence span or a user-confirmed source. A model inference must be labeled proposed, not a fact.
3. Display a review panel showing “Must preserve,” “May invent,” “Unspecified/clarify,” and scene applicability. Permit approval and edits. Legacy projects can opt in through a one-time extraction and review.
4. After approval, downstream agents may propose changes but may not mutate the contract. An accepted user change creates a new revision and invalidates dependent artifacts.

Illustrative TypeScript shape (not an implementation; adapt to existing Zod schemas):

```typescript
type Requirement = {
  id: string;
  kind: 'entity' | 'location' | 'relationship' | 'event' | 'state' | 'exclusion';
  statement: string;
  strength: 'hard' | 'soft';
  source: { kind: 'original_concept' | 'user_approved'; quote?: string };
  applicability: 'project' | 'selected_beats' | 'selected_scenes';
  beatIds?: string[];
  sceneIds?: string[];
  observableWhen?: string;
};

type ConceptContract = {
  version: 1;
  revision: string;
  originalConcept: string;
  originalConceptHash: string;
  adherenceMode: 'strict' | 'balanced' | 'exploratory';
  approval: 'draft' | 'approved';
  requirements: Requirement[];
  entities: Array<{ id: string; kind: string; label: string; attributes: Record<string, unknown> }>;
  locations: Array<{ id: string; label: string; parentId?: string }>;
};
```

### 4.2 Per-beat and per-scene contract

Extend the Story Plan and SceneDraft with stable `beatId`, `requiredRequirementIds`, `locationId`, `startState`, `endState`, and `allowedTransitions`. Preserve existing `charactersPresent`, `frameVisibility`, wardrobe and timing fields. Use typed relations rather than an ever-growing bag of free-text continuity notes.

Example based on the user's described scene. This is an illustrative contract for testing; car model/body type, window position and individual seating positions were not specified and must not be attributed to the original project. An intact, fixed roof and an open side window below are **explicit proposed/confirmed fixture requirements** that make the test reproducible; an actual project should ask the user or preserve existing approved data.

```json
{
  "sceneId": "scene-park-02",
  "beatId": "beat-conversation",
  "locationId": "park-parking-area",
  "requiredRequirementIds": ["R01", "R02", "R03", "R04", "R05"],
  "startState": {
    "entities": {
      "car-1": {"make": "BMW", "roof": "intact_fixed", "motion": "parked"},
      "husband": {"relation": "seated_inside", "target": "car-1"},
      "wife": {"relation": "seated_inside", "target": "car-1"},
      "passerby": {"relation": "outside_near", "target": "car-1"}
    }
  },
  "allowedTransitions": ["passerby approaches side window", "occupants turn toward passerby", "conversation occurs"],
  "endState": {
    "preserve": ["car-1.make", "car-1.roof", "car-1.motion", "husband.relation", "wife.relation"]
  },
  "shotConstraint": "Show only what the camera can physically see; no cutaway vehicle geometry."
}
```

Example requirement registry: R01 BMW identity; R02 parked at a parking area in/near a park as specified; R03 husband and wife remain seated inside; R04 passersby remain outside during interaction; R05 intact fixed roof (test/user-confirmed constraint). A camera may show a side window and roofline rather than all occupants and all exterior features simultaneously. For a close-up, vehicle brand may be established in an earlier shot and unobservable in the current shot; do not force a visible logo into every frame.

### 4.3 Precedence and conflict policy

1. User-approved Concept Contract and user-approved changes.
2. User-pinned entity/location attributes and manually approved scene state (conflicts with #1 require confirmation; do not choose silently).
3. Approved narrative beat and its required start/end state.
4. Approved director, visual bible, art and cinematography guidance.
5. Model-generated descriptive choices, optional style and generic defaults.

The goal is not rigidly deterministic storytelling; it is to constrain facts the user actually cares about while allowing invention elsewhere. A creative variant may change #1 only after the user accepts the contract revision. For camera feasibility, choose a different framing or split a scene rather than violating #1. Use one shared precedence directive with stage-specific additions.

### 4.4 Acceptance checkpoints

| Checkpoint | Check | On violation |
|---|---|---|
| Concept intake | Evidence-backed extraction; ambiguity and locked vs flexible designation | User approval / clarification |
| Variant and Canvas | No unapproved hard-fact changes; all applicable facts and location IDs preserved | Targeted repair; show diff |
| Story plan | Every mandatory event assigned to a beat; correct temporal order; no prohibited events | Repair only affected beats; hold on failure |
| Storyboard batch | Beat-ID coverage; start/end states; allowed actor/object transitions; feasible camera | Repair affected cards or split scene |
| Effective image/video prompts | Applicable visible facts and motion/state survive all normalization, retries, trimming and renderer transforms | Repair or hold; explicit override only |
| Keyframes | Vision checks against scene state and applicable original requirements, not just prompt text | Regenerate/repair; no downstream anchor until verified |
| Video | Check sampled frames plus temporal sequence against required events and endpoints; acknowledge visibility limits | Retry clip or split; review uncertain cases |

For efficiency use deterministic checks first, then a short targeted semantic judge call only where necessary. Batch high-level checks; use per-scene checks before expensive generation. Cache by artifact/contract revision and selected model. Existing quick/deep checks can be extended; avoid paying for duplicate passes with identical evidence.

Suggested result envelope:

```typescript
type FidelityResult = {
  requirementId: string;
  artifactId: string;
  status: 'satisfied' | 'violated' | 'not_applicable' | 'unobservable' | 'not_checked' | 'review_error';
  severity: 'blocking' | 'warning' | 'info';
  evidence?: { text?: string; frameId?: string; timeSeconds?: number };
  explanation: string;
  proposedRepair?: string;
  conceptRevision: string;
};
```

For text, evidence quotes must be checked against actual artifacts (reuse the Scene Check approach). For visual evidence, do not manufacture a text quotation or claim pixels were examined when the model was unavailable. Explicit user exceptions must be stored with reason and scope. Prevent review loops: one or two targeted retries, then hold for a person.

## 5. BMW parking-area example — diagnosis and immediate mitigation

### 5.1 Why the missing roof might happen

| First place the defect appears | Interpretation |
|---|---|
| Original concept is changed during expansion/variant selection | Creative reinterpretation or user-approved alternative; examine original and selected variant |
| Story Plan/World Bible no longer specifies the vehicle or interaction | Upstream narrative drift; fix the earliest artifact |
| Scene card moves occupants outside or changes the location | Storyboard adherence failure |
| Scene card is accurate but effective image prompt omits the roof/inside-outside relation | Prompt handoff, summarization, compression or model compliance issue |
| Effective prompt is accurate but start image has no roof | Image-model composition/geometry limitation, conflicting camera direction or conditioning issue |
| Start image is accurate but end image changes vehicle geometry | Image edit/reference-conditioning failure; inspect actual edit prompt and source image |
| Both keyframes are accurate but video changes geometry or roles | Video-model temporal/geometry fidelity issue |
| First bad image recurs in later scenes | Continuity anchor propagation; repair earliest bad frame and invalidate descendants |

Without the failing project's artifact chain, none of these rows can be declared the actual root cause.

### 5.2 Example concept written as locked requirements and flexible direction

> A husband and wife are seated inside a parked BMW in a parking area at a park. Passersby outside the vehicle interact with them. Both occupants remain inside during those interactions. Use a physically plausible intact fixed-roof car with doors, roof and pillars preserved. The camera can move between realistic exterior and interior viewpoints; do not remove any part of the vehicle to reveal the occupants. Show the interaction through the appropriate side window. The exact seating positions, paint color, time of day and pedestrian appearance may be chosen creatively unless separately specified.

The roof and window details here are recommendations for the next experiment, not claims that the user's earlier text included them. If the BMW is actually a convertible, change the fixture to the intended roof configuration.

### 5.3 Example shot decomposition

* **Establishing shot:** exterior three-quarter view showing parked BMW body and roofline in the parking area; couple visible through glass if feasible.
* **Interaction shot:** medium exterior side-window view, showing an outside pedestrian speaking toward the seated occupants; preserve the roof and pillars where visible.
* **Reaction shot:** interior view, showing the couple and the open side window with pedestrian partly visible outside; consistent positions and eyelines.
* **Closing shot:** return to exterior view if required by the story. No person changes inside/outside state without a specified event.

These are suggested alternative shots, not necessarily the user's intended narrative ordering. Use a cut or separate shot for incompatible interior/exterior camera angles; do not demand an impossible continuous view. A reference photo of a real BMW and a separately approved opening image can help with geometry if the selected image model supports the relevant reference inputs. Do not assume brand logos or specific vehicle models will render accurately just because text includes their names. Prefer positive physical wording over reliance on negative prompts alone, and validate with the chosen renderer.

### 5.4 Immediate use of current application, before code changes

1. Enter a concise explicit concept with must-preserve relationships and permitted creativity. Review any Expand with AI output and chosen variant before proceeding.
2. Check the World Bible, Story Plan, Director, Cinematographer and Art Direction for required vehicle, roles, location and interaction. If the arc is wrong, rewrite the story plan before generating a new storyboard; don't merely regenerate keyframes.
3. Review the storyboard scene card and the exact stored start/end/edit/video prompts. Correct the first inaccurate artifact. Use the existing scene prompt regeneration tools for the affected scene(s) instead of replacing every scene unnecessarily.
4. Render only the establishing scene or selected keyframes. Use an independent opening frame/new shot where appropriate, then enable continuity after the anchor is correct. Check if the chosen image model accepts the reference type you intend to use.
5. Use Deep Scene Check and a configured vision model. Add the failing render to the project as a render-kind concept image and invoke Concept Fidelity for a comparison to the concept. Do not use an empty or no-image report as proof of quality.
6. If exact prompts are correct and renders still fail, run the same prompt/reference through another suitable image model and compare a small set of seeds. If planning text is already wrong, compare planning models first instead of spending GPU time on image retries.

## 6. Controlled test plan — distinguish code from model effects

### 6.1 Instrumentation

For each project/attempt, retain a local opt-in diagnostic bundle with: original concept revision; expanded concept/variant; brief; story plan; Canvas plans; Visual Bible; scene drafts before and after normalization; actual model IDs, quantization if known, generation options and token usage/finish reason; model-authored, repaired, normalized and final effective renderer prompts; provenance source/status/fallback reason; selected render model, seed, resolution, steps, LoRAs, reference image IDs and hashes, continuity anchor; generated frames and evaluation results. Record the configuration and actual values used, rather than assuming settings visible today were used then. Respect privacy: no raw private prompts in public telemetry, commits or shared diagnostics by default; redact secrets and obtain consent before sharing.

The current provenance and `agent.fallback`/`prompt.gate` logging are good foundations. [`wangp-service.ts`](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/wangp-service.ts#L172-L240) and [H3 reference prompt handling](https://github.com/jamesbas/storyforgeai/blob/e46a674180ed902e79161d8162a71cd5001f3534/lib/services/wangp-service.ts#L707-L802) show why the actual submitted renderer payload, not just the LLM's first response, matters. The stored prompt can undergo family-specific routing, trigger words or reference formatting.

### 6.2 Experiments

| Experiment | Hold constant | Change | Main measurement |
|---|---|---|---|
| A: Baseline | Original approved concept, current app, render settings | Repeat current local planner with several runs | Hard requirement retention at every artifact; fallback rate |
| B: Planner model | Same app, concept, custom settings, render pipeline | Current local model vs stronger local/hosted model (record exact ID) | Text adherence before rendering, schema/fallback rate, latency |
| C: Contract architecture | Same planner and settings | Baseline vs requirement-aware branch | First failing stage, hard-constraint violation rate |
| D: Image generator | Same final prompt, approved reference, resolution and matched seed strategy | Current image model vs suitable alternative | Physical-state and role correctness in images |
| E: Continuity | Same correct scene prompt and render model | Independent start vs correct inherited anchor vs deliberately defective anchor (test only) | Propagation rate, continuity adherence |
| F: Prompt budget | Same scene state and model | Current budget vs protected required clauses | Requirement retention, final word/token length, render adherence |
| G: Video | Same approved keyframes and clip intent | Current vs alternative video model, where supported | Temporal event/role/geometry correctness |

For B, start with the existing workflow-specific planning model settings, changing one stage at a time where practical. For C, a 2×2 design (local vs stronger planner, baseline vs contract-enabled app) is especially valuable: it estimates model effect, architecture effect and their interaction. Do not compare different prompts and different image models at the same time and attribute the change to the language model.

Suggested initial sample: 10 representative concepts, including the BMW example, 3 planning runs each per condition, then render 1–3 selected shots per project with 3 seeds per condition when affordable. These are proposed starting counts, not a statistical power calculation; expand if results are noisy. Use human-reviewed ground truth for a subset and report model judge disagreements.

### 6.3 Metrics and proposed release targets

| Metric | Definition | Proposed acceptance target |
|---|---|---|
| Hard requirement coverage | Applicable hard requirement IDs represented/entailed at a stage ÷ applicable IDs | 100% for approved text artifacts |
| Contradiction rate | Explicitly violated hard requirements ÷ applicable requirements | 0 for approved text artifacts |
| First-drift stage | Earliest artifact where a hard requirement is missing/contradicted | Recorded for every failing run |
| Critical render escape rate | Frames/clips with known blocking defect that nevertheless become approved or continuity anchors ÷ reviewed renders | 0 in regression suite |
| Visual adherence | Satisfied observable hard requirements ÷ observable requirements | Aim ≥95% across pilot renders; report sample size and uncertainty |
| Review coverage | Requirements actually assessed ÷ applicable requirements | Report separately; do not count unknowns as passes |
| Fallback rate | Deterministic/degraded artifacts ÷ requested AI artifacts | Baseline then improve; no silent approval of blocking failures |
| Cost/latency | Model tokens, planning elapsed time, GPU renders, repair attempts | Compare with baseline; agreed budget after pilot |

Text targets apply to the approval gate, not a claim that a generative model is intrinsically 100% accurate. Visual targets are aspirational and need empirical validation. Evaluate per requirement and per project so many easy facts do not conceal a missing central event.

## 7. Regression suite to add

Extend existing Vitest suites such as `planning-handoff`, `storyboard-batch-scope`, `story-plan-staleness`, `concept-images-influence`, `scene-check`, `qc`, `prompt-state-contract`, `frame-contract`, `setting-and-clothing`, `media-prompt-spec`, and `carry-end-frame-forward`. Add dedicated tests (names illustrative):

| Test | Fixture and assertion |
|---|---|
| `concept-contract-extraction.test.ts` | Explicit BMW, parked, occupants inside, people outside; preserve exact evidence and mark unknown model/paint as unspecified. No invented hard requirements. |
| `concept-variant-locks.test.ts` | Reject variant moving the interaction outside the car in strict mode; allow camera/style change. Exploratory change requires approval and revision. |
| `concept-beat-coverage.test.ts` | Missing or reordered mandatory interaction triggers targeted repair; scene/beat IDs remain stable. |
| `concept-prompt-handoff.test.ts` | Recorder provider observes compact required facts in Image/Video Prompt Agent calls, retry, single-scene and bulk regeneration. Irrelevant future action not included. |
| `vehicle-spatial-state.test.ts` | In-car couple and external pedestrian relation survives initial and end states. Inverted actors or missing roof when required causes blocking result. |
| `location-identity.test.ts` | BMW (three letters), aliases and nested vehicle/park locations are retained by stable ID without dependence on stem matching. |
| `requirement-budget.test.ts` | Important prop is fourth art-direction rule; long prompt exceeds family budget; optional details removed before required facts. If impossible, hold/split instead of dropping a fact. |
| `storyboard-semantic-acceptance.test.ts` | Schema-valid card with all names but wrong action/role is not accepted; duplicate/missing beat ID rejected. |
| `strict-fallback.test.ts` | Simulated provider timeout, truncated JSON and missing batch cards record degraded provenance and prevent auto-approval/render of unverified requirements. |
| `concept-dependency-staleness.test.ts` | Select variant after generating arc, or edit approved concept; dependency hash changes and incompatible downstream artifacts are held; manual edits preserved. |
| `continuity-anchor-fidelity.test.ts` | Prior closing frame has a known roof defect; next scene not allowed to inherit it until repaired or approved exception; intentional cut creates new anchor. |
| `concept-fidelity-coverage.test.ts` | Missing vision model/images, invalid result and unobservable fact produce distinct statuses; no false visual pass. Current previews/attempts selected automatically for verification. |
| `motion-required-beats.test.ts` | Mandatory third action is prioritized or split into a subsequent clip, not silently discarded by sentence-position budget. |
| `effective-render-prompt.test.ts` | Contract survives family-specific adaptation, LoRA trigger insertion, end-frame edit, reference formatting and negative-routing changes; correct final payload is inspected. |

Use mocked providers and synthetic image-verifier outcomes for deterministic unit tests; use actual vision/render models only in explicitly labeled integration/quality tests. Include non-vehicle scenarios: an indoor café with a required object, a person who must remain outside a doorway, a multi-location sequence, a required third action, a specific relationship and a close-up where a locked property is unobservable. This avoids overfitting a generalized story engine to one BMW case.

## 8. Phased implementation plan for GitHub Copilot

### Phase 0 — Baseline and narrow diagnostic patch

* Reproduce a neutral BMW fixture and collect artifacts with the existing app. Add provider-recorder tests proving where concept facts are lost. Document actual models/settings. No broad refactor yet.
* Add local opt-in artifact inspection and an explicit quality/coverage status if required to distinguish failed checks from empty reports.
* Verify current relevant tests; run `npm run typecheck`, `npm run lint`, and targeted Vitest suites using the repository's actual scripts. Do not claim they pass before executing.

### Phase 1 — Contract, approval and dependency tracking

* Add versioned Zod Concept Contract schema and persistence; create extraction/approval UI in New Project and existing projects. Preserve original text separately from expansion. Default new detailed projects to strict only with an approved contract; legacy projects remain compatible.
* Extend variant selection and plan generation with contract hash/requirements, stable beat IDs, conflict diff and dependency invalidation. Existing manual editing paths must retain user control.
* Add focused tests for extraction, approval, precedence, compatibility and staleness.

### Phase 2 — Scene-state handoff and prompt fidelity

* Add typed state and scoped requirement IDs to storyboard cards, planned beats, prompt agent payloads and deterministic builders. Preserve existing wardrobe/visibility fields and old serialized project compatibility.
* Make hard requirements protected clauses in final media prompt construction. Update semantic check inputs, final payload validation and retry logic. Hold blocking failures through the existing checked-render path. Cover all regeneration/edit/import paths without silently overwriting manual prompt authorship.
* Validate prompt budget behavior across supported image/video families. Use positive text for physical facts and meaningful camera feasibility rather than forcing every fact into every still.

### Phase 3 — Visual fidelity and continuity protection

* Extend existing Concept Fidelity/Scene Check to automatically use scene-specific current previews and attempts, plus an approved contract. Add explicit coverage statuses and a verification state for anchors.
* Prevent propagation from defective reference frames; mark dependent clips/scenes stale and support targeted regeneration. Add evidence-backed image checks and optionally sampled temporal checks for video.
* Reuse existing preview/approval UI and provenance; expose first failing stage and a fix/review action. Avoid broad automatic narrative rewriting from visual evidence.

### Phase 4 — Evaluation and release

* Run A–G experiments; compare local/stronger planner and current/contract-aware code. Record false positive/negative rates, costs, latency and first-drift stage.
* Run complete regression suite, lint/typecheck and appropriate integration tests. Maintain project migrations, backwards compatibility, prompt versioning and release notes. Ship behind a feature flag or opt-in if needed; do not disrupt current generation queues or existing user-edited projects.

**Suggested starting Copilot instruction:**

```text
Read storyforge assessment.md and inspect the repository at the current revision.
Treat its findings as hypotheses to reproduce where marked, and verify source
references against the current working tree. Begin with Phase 0 only. Preserve
existing functionality, project data, manual prompt edits, privacy and model-family
behavior. Create an implementation plan and a regression test that demonstrates
original-concept requirement loss between a valid scene card and the render-prompt
handoff, plus a test demonstrating an already drifted card can pass local checks.
Use a synthetic BMW parking-area fixture, not the user's private project. Capture
actual provider payloads using a test recorder. Report confirmed results, tests
run and remaining unknowns. Do not rewrite the full agent architecture or move to
Phase 1 until the baseline and planned contract shape have been reviewed.
```

## 9. Existing strengths to retain

* `planningProject`, cast filtering, scoped per-scene plan slices, batching and prefix caching reduce unnecessary context; expand the minimal payload selectively rather than reintroducing entire plan documents.
* The World Builder already asks for checkable physical continuity, concrete visual anchors and forbidden contradictions. Elevate user-locked facts above optional creative plans rather than replacing World Builder.
* Frame visibility, wardrobe timeline, framing-floor rules, prompt gates, semantic Scene Check and QC are useful infrastructure. Add original-concept awareness and entity state to them.
* Artifact execution provenance, fallback reasons, checks with evidence quotes and model routing provide a strong base for diagnosis.
* The separation of reference images from generated renders in Concept Fidelity is correct. A bad generated image must not become the next generation's authoritative concept reference.
* User-selected variants and manually edited plans are legitimate creative control; preserve them through explicit revision and approval rather than automatic overwrites.

## 10. Scope, limitations and conclusion

This assessment is based on targeted inspection of the published source at the specified commit, not a live execution, exhaustive all-file audit, GPU benchmark or forensic trace of the user's project. I did not have the actual BMW concept text, chosen variant, local model/quantization, LM Studio runtime configuration, agent artifacts, generated prompts, renders, seeds or logs. The project-specific diagnosis is therefore conditional. No tests were run and no repository files were changed. Recommendations and numerical targets are proposed engineering decisions, not measured results. The sample fixed-roof/window setup is deliberately explicit for testability; unspecified production details should be confirmed by the user.

The central engineering change is to prevent narrative facts from becoming merely suggestions as they travel through agent-authored prose. A compact, approved Concept Contract with explicit state and applicability gives StoryForge a stable reference against which every stage can be checked. Stronger models then improve performance within that contract, while an independent visual check detects the separate class of failures where a correct prompt yields an incorrect image. That combination is much more reliable than repeatedly regenerating a storyboard or increasing model size alone.
