# Image generation — current state and alignment plan

**Snapshot:** 2026-12-21 · StoryForgeAI **3.41** · Wan2GP **21.33** (`C:\pinokio\api\wan.git\app`, MCP contract v2, server 1.30.0)
**Scope:** research and build plan only — no product code was changed.
**Inputs:**
- StoryForgeAI source.
- The installed Wan2GP source and its shipped model definitions.
- The external research note *Open-Weight AI Image Models: Research and Comparison* (`image-models.md`, 2026-12-21).
- **Live verification on 2026-12-21, with the GPU idle:**
  - a read-only MCP probe of 16 image models;
  - **36 controlled A/B renders on eight installed image models**: 20 at 10:26–10:42, plus 16 at 10:52–10:57 on Z-Image Turbo, FLUX.2 Klein 9B, FLUX.2 Klein Base 9B and MiniMax H3 Image;
  - **a 16-render model bake-off** at 11:35–11:46, including H3 Image at 16 MP and Qwen 2.1 at 2K (§6, §7);
  - the WanGP settings embedded in **2,085 keyframes** that StoryForge projects on this machine actually rendered.

  Section 10 has the test log and the installed-model list. **The copy-paste prompts to kick off each phase now live in SPEC-014 Appendix A** (`docs/build-specs/SPEC-014-image-model-alignment.md`), the only maintained copy; §12 keeps the order of work and points there.

> **Correction (round 2):** the first round said H3 Image, Z-Image and FLUX.2 Klein weren't downloaded. That was wrong: the filename search missed WanGP names such as `ZImageTurbo_…`, `MiniMax-H3-Image_…` and `flux-2-klein-…`. A recheck against each model's exact expected filenames found them, and they have now been tested.

---

## 1. Short answers

### Q1 — Are inference steps sent to WanGP? Can they follow the selected model automatically?

**Yes, a step count is sent on every image job**, but StoryForge works it out itself, and for several models it isn't the model's preferred count. StoryForge applies a minimum of 30 steps at Standard quality (45 at High) unless the model name contains a word like "turbo" or "distill". That over-steps fast models with plain names: **FLUX 3 Klein (including the installed NVFP4 build) 16 → 30, FLUX.2 Klein 4 → 30, MiniMax H3 Image 6 → 30, Z-Image 8 → 30, Krea 2 RAW Edit 20 → 30.**

- **Tested on four distilled models: extra steps never helped, and sometimes hurt.**
  - FLUX 3 Klein at 30 / 45: same image, +40% / +80% time.
  - **FLUX.2 Klein at 30 (vs 4): worse.** Over-saturated, and the shelf labels degraded. 2.5× the time.
  - Z-Image at 30 (vs 8): no gain, speckle artefacts, 2.4× the time.
  - H3 Image at 30 (vs 6): no gain, +55% time.
- **Render history:** every project on this machine uses a manual step override, and **the override carries across model changes**. Qwen 2.1 standard ran 48 keyframes at **12** steps (recipe 40); Krea Identity Edit ran 24 at **40** (recipe 8); Krea Turbo ran at **50–52**.
- **Feasibility:** automatic, model-driven steps with an override are feasible, and most of the pieces exist. The plan also **remembers each override per model**, so switching models never carries the wrong number along. (§3, Phase 2)

### Q2 — Does StoryForge size prompts to each model's token limit?

**No, except for Krea.** There is one global word budget. Its shipped default is 120 words + 20 per extra person, capped at 200. This install has it raised to **300 words + 75 per extra person, capped at 600**. Only Krea has its own ceiling (350 words).

- **Render history:** per-model medians run from about 200 to 430 words. **FLUX.2 Klein, whose encoder reads 512 tokens, received prompts past that limit in 20 of 38 renders on its 9B variants (up to 564 tokens)**, and Krea received prompts over its limit whenever they were written for a different pinned model.
- **Tested:**
  - **Krea, Z-Image and FLUX.2 Klein all drop the end of a long prompt.** A sentence at token 678 vanished on all three and rendered when moved to the start. Krea's cut falls at **~507 tokens** (a detail at token 502 rendered; nothing from 516 onward did).
  - **H3 Image read the whole 706-token prompt**: every late detail rendered, the duck included.
  - With a reference image attached, Krea *does* read past 507 (details at tokens 560–592 rendered), but follows late details weakly.
- **Implication:** 512-token models need a hard per-model ceiling, while long-context models (H3, FLUX 3 at 4,096, Qwen 2.1) genuinely use long prompts and are limited only by the global setting. (§4, Phase 3)

### Q3 — How is CFG used? Sent explicitly, or left to WanGP defaults?

**Mostly WanGP's defaults**, which the live probe confirmed are WanGP's built-in per-model values (your saved WanGP UI settings never reach StoryForge). StoryForge sets CFG itself only for standard Qwen 2.1 (**5**; WanGP's recipe is 4) and Fibo (5 / 1, matching WanGP). There is no user control.

- **Tested:**
  - Qwen 2.1 at **CFG 5 ≈ CFG 4, both clearly better than CFG 1**, so keep CFG on.
  - **Qwen 2.1 Turbo (CFG 1) and Z-Image Turbo (CFG 0) both discard a negative prompt** (the images were identical). StoryForge sends both of them negatives anyway.
  - **FLUX.2 Klein Base at CFG 4 applies a negative strongly** (a negative "red" turned the tomato orange-yellow), yet StoryForge rewrites every `flux`-family exclusion into the positive prompt instead.
  - Krea Turbo's NAG setting has **no effect at 1.0 and only a weak effect at 1.5**, so it can't replace rewriting exclusions into the prompt.
- **The real gap:** StoryForge decides whether to send or rewrite a negative by **model family, not by whether CFG is on**, and it gets it wrong in both directions. (§5, Phase 4)

### Q4 — Can StoryForge render H3 Image at its 16 MP sweet spot?

**No.** StoryForge's largest keyframe is the High preset, 1920×1088 (about 2.1 MP), from a fixed per-aspect-ratio table with no per-model sizes. H3 never renders below a 4 MP canvas (smaller requests are generated at 4 MP and shrunk), so StoryForge pays for 4 MP and keeps 0.9–2.1 MP.

**Tested:** H3 at **5472×3072 (16.8 MP) took 40 s**, against 23–34 s at 720p, and adhered better: the legible labels and the pencil appeared only at 16 MP. Supporting it needs a per-model "native" keyframe size and downscaled copies for vision checks, face swap and clips. (§6, Phase 7)

### Q5 — Which image model should StoryForge use?

From 21 scored renders in a text-only bake-off (one scene, two seeds, each model at its own recipe; §7):
- **Today: Qwen Image 2.1 (standard, 40 steps, CFG 4–5).** Best prompt adherence (9 / 10), the only model that reliably renders requested text, negatives work, long-context; ~30 s per 720p keyframe.
- **Once StoryForge can render native sizes: MiniMax H3 Image at ~16 MP.** Near-equal adherence (8.5), the most detailed and realistic output, follows long prompts to the end; 40 s per 16.8 MP frame.
- **Fast drafts:** Qwen 2.1 Turbo or FLUX.2 Klein 9B (6–13 s).
- **The current default, Krea 2 Turbo Edit,** scored 6.5 on this text-only test but has the most natural look. Its real strength, reference and identity edits, wasn't tested, so run a reference-image bake-off before changing the default. (§7, D7)
- **Reference bake-off, 2026-12-21 (§7.1):** given a carried frame and a photo, only **H3 Image** changed the person convincingly (FLUX.2 Klein partly). Qwen 2.1, Krea 2 Turbo Edit and FLUX 3 Klein returned the carried frame unchanged. Recommendation: make H3 Image at Native the default together with Phase 7.
- **Hand-off test and decision, 2026-12-21 (§7.2):** with StoryForge's real edit prompt, Krea 2 (4.5), H3 Image (3.75) and FLUX 3 Klein (3.5) all moved the camera and pose while keeping the face; Qwen 2.1 mostly kept the frame (2.0). **Decided: FLUX 3 Klein at Native is the default for new projects** (3.46), for text-to-image with character LoRAs.

---

## 2. How an image job reaches WanGP today

```
Project settings (imageModel pin, imageSteps override, resolutionPreset)
        │
        ▼
media-service.keyframeManifest()  ── lib/services/media-service.ts:720
        │  prompt (already budgeted by prompt agents), negative, refs, seed, steps = project.imageSteps
        ▼
wangp-service.buildImageManifest()  ── lib/services/wangp-service.ts:1139
        │  pickImageModel → getModelSchema (MCP v2: definition + capabilities + pristine defaults)
        │  qwen21ImageOverrides (CFG 5 / FlowMatch Euler / INT8 KV for standard Qwen 2.1)
        │  routeNegative (family-based: send vs fold into positive)
        │  stepsFor → resolveSteps (override → LoRA hint → accelerated name → Fibo → floor)
        ▼
settings.buildSettingsManifest()  ── lib/wangp/settings.ts:285
        │  settings = { ...schema.defaultSettings }   ← WanGP factory values, incl. guidance_scale when exposed
        │  setIf(num_inference_steps), guidance_scale only if an override was given
        ▼
WanGP wangp_generate → any field still missing is filled from get_factory_settings() (wgp.py:10079)
```

**Verified live:** `wangp_model(view="defaults")` returns **pristine factory values**, not saved UI state. The saved settings on this machine differ from the factory values, and the probe returned the factory ones:

| Model | Saved UI setting (`settings/*.json`) | Returned to StoryForge |
|---|---|---|
| `krea2_turbo` | 12 steps | **8** |
| `krea2_raw_edit` | 30 steps / CFG 4 | **20 / 2** |
| `qwen_image_21_turbo_7B` | CFG 5 | **1** |

The same probe showed that WanGP's model definitions, which StoryForge already downloads on contract v2, carry `accelerated: "native"`, `guidance_max_phases`, `no_negative_prompt` and `NAG`. [normalizeModelSchema](../../lib/wangp/mcp/normalize.ts) discards all of them.

> ⚠️ The header comment in [lib/wangp/steps.ts](../../lib/wangp/steps.ts) and the **Denoising steps** help text in [project-settings.tsx](../../components/settings/project-settings.tsx) both say WanGP reports *saved UI state* as a model's default step count. That is no longer true for Wan2GP 21.33. The step floor built on that assumption is the cause of the over-stepping in §3.

---

## 3. Question 1 — inference steps

### 3.1 Current behaviour

- `imageSteps` (1–200) is stored per project ([lib/schemas/project.ts](../../lib/schemas/project.ts), line 113) and is also an app-wide generation default that new projects inherit ([lib/services/project-service.ts](../../lib/services/project-service.ts), line 163).
- [resolveSteps](../../lib/wangp/steps.ts) applies these rules in order:
  1. The project override.
  2. A step count in an accelerator LoRA's filename.
  3. A model or LoRA whose **name** contains `lightning, lightx2v, distill, turbo, schnell, accelerat, hyper` or `lcm`: the model's own default is used.
  4. Fibo: a fixed rule.
  5. Otherwise the larger of the model's default and the **floor**.
- Floor = `WANGP_MIN_IMAGE_STEPS` (30) × the quality preset multiplier: Draft 0.6, Standard 1.0, High 1.5 → **18 / 30 / 45** ([lib/wangp/resolution.ts](../../lib/wangp/resolution.ts), lines 24 and 121).
- The value is always written to `num_inference_steps` when the model declares that field ([lib/wangp/settings.ts](../../lib/wangp/settings.ts), line 322) and is logged as `wangp.steps.resolved`.
- Settings page: a plain number box with an `auto` placeholder ([project-settings.tsx](../../components/settings/project-settings.tsx), line 859). It never shows what auto resolves to.
- Changing the image model **keeps** any manual `imageSteps` ([project-service.ts](../../lib/services/project-service.ts), line 294). The video accelerator profile, by contrast, *is* cleared when the video model changes.

### 3.2 What each model actually runs at

The step counts come from running StoryForge's real `resolveSteps` and `stepFloorFor` against each model's WanGP default, as confirmed by the live probe, with no override and no LoRAs. `accelerated` is WanGP's own fast-checkpoint flag from the live model definition.

| WanGP model | WanGP recipe (steps / CFG) | `accelerated` | Research note | StoryForge sends (Draft / Standard / High) | Status |
|---|---|---|---|---|---|
| `krea2_turbo_edit` *(project default)* | 8 / 0 | native | 8 / 0 | 8 / 8 / 8 | ✅ |
| `krea2_turbo` | 8 / 0 | native | 8 / 0 | 8 / 8 / 8 | ✅ |
| `krea2_raw` | 52 / 3.5 | — | 52 / 3.5 | 52 / 52 / 52 | ✅ |
| `krea2_raw_edit` | 20 / 2 | — | — | 20 / **30 / 45** | ⚠️ over recipe |
| `qwen_image_21_7B` | 40 / 4 | — | 40 / 1.0 | 40 / 40 / **45** | ⚠️ High raises it |
| `qwen_image_21_turbo_7B` | 8 / 1 | native | 8 / off | 8 / 8 / 8 | ✅ |
| `flux3_klein` / **`flux3_klein_nvfp4`** *(installed)* | 16 / 1 (off) | native | 16 / off | **18 / 30 / 45** | ❌ tested: no gain, +40–80% time |
| `flux3_klein_base` | 50 / 3.5 | — | 50 / 4.0 | 50 / 50 / 50 | ✅ |
| `flux2_klein_4b` / `_9b` | 4 / — | native | — | **18 / 30 / 45** | ❌ tested (9B): 30 is *worse* and 2.5× the time |
| `flux2_klein_base_9b` | 30 / 4 | — | — | 30 / 30 / 45 | ⚠️ High raises it |
| `fibo2_dev` | 50 / 5 | — | 30 / 5 | 50 / 50 / 50 | ✅ (WanGP recipe) |
| `fibo2_edit_turbo` | 4 / 1 | native | 4 / 1 | 4 / 4 / 4 | ✅ |
| `minimax_h3_image` | 6 / 1 | native | 6 / 1 | **18 / 30 / 45** | ❌ tested: no gain, +55% time |
| `z_image` (Turbo) | 8 / 0 | native | — | **18 / 30 / 45** | ❌ tested: no gain, artefacts, 2.4× the time |
| `hidream_o1_dev` | 28 / 0 | — (`guidance_max_phases: 0`) | — | 28 / 30 / 45 | ⚠️ |
| `ming_image_0_2_design` | 12 / 1 | — | 12 / 1 | **18 / 30 / 45** | ❌ |
| `ideogram4_turbotime` | 8 / 0 | — | — | 8 / 8 / 8 | ✅ |

Every ❌ row except Ming carries WanGP's `accelerated: "native"` flag, so reading that flag fixes most of the problem. Ming and Krea RAW Edit show why the floor itself needs rethinking: now that the defaults are pristine, the recipe should simply be trusted.

The automatic image router ranks `flux2_klein` first ([lib/wangp/model-router.ts](../../lib/wangp/model-router.ts), line 187), so a project with no pin can land on a 4-step model running 30 steps.

### 3.3 Test: recipe steps vs StoryForge's floor, on four distilled models

Same 359-word scene prompt (Appendix A), seed 777, 1280×720, no LoRAs. Wall-clock times exclude the model load (a warm-up render ran first).

| Model | Recipe | StoryForge (Standard / High) | Wall clock | Result at the higher count |
|---|---:|---:|---|---|
| `flux3_klein_nvfp4` | 16 | 30 / 45 | 7.8 s → 11.1 s / 14.3 s (+42% / +83%) | Same composition and the same garbled labels; small detail reshuffles; **no gain** |
| `flux2_klein_9b` | 4 | 30 | 6.4 s → 16.4 s (2.6×) | **Worse:** over-saturated, harder edges, busier; the labels go from a mostly legible "POETRY" / "TRAVEL" to "PORTEL" / "PANEL" |
| `z_image` (Turbo) | 8 | 30 | 7.0 s → 16.6 s (2.4×) | **No gain:** same composition; speckle artefacts in the window and on the floor |
| `minimax_h3_image` | 6 | 30 | 23.5 s → 36.5 s (+55%) | **No gain:** labels garbled either way; the box is handled awkwardly at 30 |

This matches the research note: distilled checkpoints are tuned for their few-step schedule, and over-stepping them is wasted time at best and visibly harmful at worst (FLUX.2 Klein). H3's wall clock grows less than its step count because H3 always generates on at least a 4 MP canvas and spends much of its time encoding with its 32B text model and decoding the image (§6).

### 3.4 Render history: overrides are universal and carry across model changes

The WanGP settings embedded in the 2,085 StoryForge keyframes show:

- **Every project with keyframes has a manual `imageSteps` override.** 12 for Krea 2 Turbo is the most common, which suggests the user prefers 12 to Krea's recipe of 8.
- **An override set for one model is regularly applied to another:**

  | Project | Model rendered | Steps used | Recipe | Keyframes |
  |---|---|---:|---:|---:|
  | `c65f88c3` | `qwen_image_21_7B` | **12** | 40 | 48 |
  | `87e9a111` | `krea2_turbo_identity_edit_v2` | **40** | 8 | 24 |
  | `acef5ab8` | `krea2_turbo` | **50** | 8 | part of 52 |
  | `4be2ec1f` | `krea2_turbo` | **52** | 8 | part of 10 |

- In the newest project, the history shows `project.models_updated` events in **pairs a few seconds apart**, which is what switching the model and then re-typing a step count looks like. Each model's renders landed on that model's own value (Krea Turbo 12, Krea RAW 50, Qwen Turbo 8, FLUX 3 16, Qwen 40).

**Implication:** "clear the override when the model changes" (the v1 recommendation) would stop the carry-over, but the user would have to re-type their preference every time. Remembering the override **per model** (`imageStepsByModel: { krea2_turbo: 12, qwen_image_21_7B: 40 }`) fixes both problems.

### 3.5 Feasibility of "auto-adjust with override"

Yes. Most of the pieces exist:

- `/api/projects/[id]/model-choice` already resolves the model a job would actually run on, and the settings page already re-fetches it after every save. It can also return the resolved step count, the reason, the recipe, and any remembered per-model override.
- The UI shows `Auto · 16 (FLUX 3 Klein recipe)`, or `12 (your setting for Krea 2 Turbo)`. Typing a number stores it for **that model**; **Reset to recommended** removes it.

---

## 4. Question 2 — prompt length and token limits

### 4.1 Text-encoder limits in the installed WanGP

| Model / family | Text encoder | Limit enforced by WanGP 21.33 | Source (WanGP) | Research note |
|---|---|---|---|---|
| Krea 2 (Turbo, RAW, Edit) | Qwen3-VL-4B | **~507 usable tokens when there are no reference images**, confirmed by test (§4.3). With reference images, no truncation; later text is read but followed weakly (tested). | `models/krea2/krea2_main.py:97,157-168,333-348` | 512 |
| FLUX 3 Klein / Klein Base | Qwen3-VL-4B | **4,096 tokens**. Any prompt line starting with `#` is removed. | `models/flux3/text_encoder.py:79-84` | 4,096 |
| FLUX.1 (Dev, Krea, SRPO, Kontext) | T5 (+ CLIP 77) | 512 | `models/flux/flux_main.py:135` | 512 |
| FLUX.2 Dev / Klein | Qwen3 / Mistral | **512 including the chat template** (truncated); **confirmed by test on Klein 9B** | `models/flux/modules/text_encoder_qwen3.py:17,100-104` | 512 |
| Qwen-Image 20B / Edit / 2512 | Qwen2.5-VL | 1,024 | `models/qwen/pipeline_qwenimage.py:188` | 512–1,024 |
| Qwen Image 2.1 (7B, Turbo) | Qwen-VL | none found locally | `models/qwen21/processor.py:52` | 4,500 (hosted) |
| Fibo 2.0 | Qwen3-VL-4B | 4,096 (structured JSON caption) | `models/fibo2/pipeline.py:89` | not verified |
| Z-Image | Qwen3 | 512; **confirmed by test on Turbo** | `models/z_image/pipeline_z_image.py:243` | 512 |
| Ideogram 4 | — | 2,048 | `models/ideogram4/ideogram4_main.py:190` | 2,048 |
| MiniMax H3 Image | Qwen3-VL-32B | none found locally; **test: a 706-token prompt was followed to the last sentence** | `models/minimax_h3/text_encoder.py` | 4,096 |
| Ming Image 0.2 | — | 512 | `models/ming_image/upstream/diffusion/generator.py:293` | not verified |

Measured with Krea / FLUX 3's own tokenizer on the 2,085 real keyframes: **1.28–1.42 tokens per word**, about 1.3 on average.

### 4.2 What StoryForge sends

- `wordBudget(family, "image")` ([lib/agents/media-prompt-spec.ts](../../lib/agents/media-prompt-spec.ts), line 348) is a single global budget from **Settings → Prompt length limits**:
  - shipped default: 120 words (140 for Qwen) + 20 per extra person, capped at 200;
  - **this install** (`projects/library/prompt-budget-settings.json`): **300 + 75 per extra person, capped at 600**.
- Krea alone has a further cap, `kreaMaxWords`, which is 350 unless set.
- The budget covers the finished prompt, including the look, cast and wardrobe lines appended afterwards ([prompt-agents.ts](../../lib/agents/prompt-agents.ts), line 1225).
- `imageEncoderWords` exists only for Krea (370 words → `prompt_too_long`) ([prompt-validation.ts](../../lib/agents/prompt-validation.ts), line 98).

**What models actually received** (selected rows from the render history; tokens counted with the Qwen3-VL tokenizer):

| Model | Keyframes | Median / max words | Max tokens | Over the model's limit |
|---|---:|---|---:|---|
| `krea2_raw` (project `26998c41`) | 178 | 328 / 533 | 658 | **20** over ~507 |
| `krea2_turbo` (project `ed6412b5`, written before v3.41's Krea cap) | 50 | 412 / 486 | 638 | **29** over ~507 |
| `krea2_turbo_general_edit_v2` (project `158f5793`, pinned to Qwen, rendered on Krea, 2026-12-21) | 34 | 416 / 441 | 562 | **22** over ~507 |
| `flux2_klein_base_9b` + `flux2_klein_9b` (project `158f5793`) | 27 | 416 / 442 | 564 | **16** over 512 |
| `flux2_klein_9b_kv` (project `acef5ab8`) | 11 | 342 / 386 | 529 | **4** over 512 |
| `flux3_klein_nvfp4` | 9 | 426 / 444 | 566 | 0 (4,096-token window) |
| `qwen_image_21_7B` (project `87e9a111`) | 58 | 323 / 450 | 578 | 0 |

WanGP strips reference-image paths from the settings it embeds, so this history can't tell text-only keyframes from ones with references. The Krea counts are therefore worst-case.

### 4.3 Tests: do models really drop the end of a long prompt?

Krea 2 Turbo Edit, 1280×720, seed 4242, 8 steps. A 551-word / 706-token prompt: the Appendix A scene plus a paragraph of extra shop details, then *"a large bright yellow rubber duck"* sentence.

| Arm | Duck sentence position | Reference image | Result |
|---|---|---|---|
| A | token 25 (moved to the front) | none | **Duck present** (sanity check) |
| B | token 678 (at the end) | none | **No duck.** Rolled posters (token 502) present; fountain-pen jars (516), globe (522), radiator (534), cash register (560), "CASH ONLY" sign (592), cat (656) all absent. **The cut falls between tokens 502 and 516**, matching ~507. |
| C | token 678 | arm B's output as the main reference (`KI`) | **Cash register (560), blue mug of pencils and a "CASH ONLY" sign (592) appear**, so text past 507 is read. Cat (656), post box (643) and duck (697) still absent. |
| D (control for C) | no extra paragraph | arm B's output (`KI`) | No cash register, no sign, so C's additions came from the extra text |

Conclusions for Krea:
1. The ~507-token text-only cut is real and exact. StoryForge's 350-word Krea cap (about 455 tokens at 1.3 tokens per word) is right for text-only renders.
2. With references, nothing is cut, but adherence fades for content far past 507. Keep the cap there too; just make the warning honest (it isn't a hard truncation).

**The same long prompt on the other installed models** (text-only, recipe steps, 1280×720, seed 4242):

| Model | Duck at token 25 | Duck at token 678 | Late details (tokens 502–697) |
|---|---|---|---|
| `z_image` (Turbo, 512 tokens) | present | **absent** | absent (cash register, "CASH ONLY" sign, cat) |
| `flux2_klein_9b` (512 tokens) | present | **absent** | absent (cash register, sign, cat, post box) |
| `minimax_h3_image` (no local limit) | — | **present** | **all present**: jars of pens, globe, radiator with striped scarf, cash register, mug of pencils, timber beams, bare bulb on a cord, red post box, bicycle, tabby cat on the atlases |

So the 512-token families cut exactly as their encoders say, and a long-context model really does use a 700-token prompt. Long prompts aren't a problem in themselves; sending them to 512-token models is.

### 4.4 Problems found

1. **One global budget for all models.** On this install it allows 600 words. That is fine for FLUX 3, Qwen 2.1 and H3, but **512-token models (FLUX.2 Klein, FLUX.1, Z-Image, Ming) have no protection at all**, and the render history shows FLUX.2 Klein 9B truncated in 20 of 38 keyframes. Tests confirmed the cut on both FLUX.2 Klein and Z-Image (§4.3). Qwen-Image 20B (1,024 tokens) would be at risk too at 600 words.
2. **Prompts aren't re-budgeted when the image model changes.** Budgets and the encoder check use `familyOf(project.imageModel)` when the prompt is *written*. Prompts written under a Qwen pin (600 words) and later rendered on Krea arrive 22 of 34 times over Krea's limit. Image prompts have no stale-family check; video prompts do ([prompt-family.ts](../../lib/agents/prompt-family.ts)).
3. **Families are too coarse.** FLUX 3 (4,096 tokens, `<ref_image_N>` references, bounding boxes) shares `flux` with FLUX.1 (512). Qwen 2.1 (`<imageN>` references) shares `qwen` with Qwen-Image 20B (1,024). `minimax_h3_image` falls into the *video* `minimax` family. Z-Image, HiDream, Ideogram and Ming are `unknown`.
4. **The Krea warning doesn't distinguish references.** Per §4.3, keep the cap but word the warning as "may be ignored" when references are attached.
5. **Counting is approximate.** Budgets are in words; 1.28–1.42 tokens per word was measured. Fine as a target, not as a hard limit for 512-token models.
6. **FLUX 3 drops `#` lines.** StoryForge doesn't appear to emit them, but nothing prevents it.

### 4.5 Should every model get its full window?

Not by default. The research note recommends a working target below the documented maximum, with mandatory facts first. Prompt writing is also the most expensive planning stage. The data shows this user already favours long prompts (per-model medians of roughly 200–430 words), so the practical fix is **per-model ceilings that the global setting can't exceed**: about 350 words for 512-token encoders, about 700 for Qwen-Image 20B's 1,024, and the user's global value for 4,096-token models. Leave the global setting as the user's preference beneath those ceilings. The H3 test shows long-context models reward long, detailed prompts, so there's no reason to cap them below the user's own setting.

### 4.6 Exact token counts on stored prompts (SPEC-017 E1 audit, 2026-12-21)

`npm run prompts:token-audit` counted every stored keyframe prompt (start, end and edit) with the Qwen tokenizer that Krea 2, FLUX.2 Klein and Z-Image share. The JS tokenizer gave the same ids as WanGP's Python `tokenizers` on all eight test texts: Unicode, emoji, special-token text, and the three harness fixtures. The audit is read-only.

Each prompt is checked against the window of the project's image pin. Pins StoryForge doesn't count exactly are checked as if they rendered on Krea 2 (507 tokens). "Over by words" is today's check, more than 370 words. "Max tokens within words" is the longest prompt the word check passes.

| Image pin | Window (tokens) | Prompts | Tokens/word | Max tokens | Max tokens within words | Over by words | Over by tokens | Words only | Tokens only |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `krea2_turbo` | 507 | 2,475 | 1.31 | 790 | 490 | 155 | 129 | 26 | 0 |
| `krea2_turbo_edit` | 507 | 434 | 1.32 | 479 | 479 | 1 | 0 | 1 | 0 |
| `krea2_turbo_general_edit_v2` | 507 | 135 | 1.29 | 676 | 437 | 10 | 7 | 3 | 0 |
| `krea2_raw` | 507 | 120 | 1.33 | 626 | 471 | 5 | 5 | 0 | 0 |
| `minimax_h3_image` | 507 (as Krea 2) | 43 | 1.30 | 291 | 291 | 0 | 0 | 0 | 0 |
| `qwen_image_21_7B` | 507 (as Krea 2) | 36 | 1.30 | 634 | 507 | 2 | 2 | 0 | 0 |
| **All** (63 projects) | | 3,243 | 1.31 | | 507 | 173 | 143 | 30 | 0 |

- **The word check has missed nothing.** No stored prompt is under 371 words but over its token window. It flags 30 prompts (17%) that fit: they read as `prompt_too_long` today and won't once tokens are counted.
- **It has no margin left.** The densest prompt it passes is exactly 507 tokens. That's at Krea 2's window and two under FLUX.2 Klein's and Z-Image's 509. A slightly denser prompt of 370 words or fewer would be cut without a warning, which exact counting now catches on the server.
- **No stored prompt carries the 3.44 window stamp**, so every prompt here predates the 350-word target. The audit can't yet say how prompts written to 350 words fare; at the densest ratio measured (1.42 tokens a word) they come to about 497 tokens.
- **Template-aware windows**, from WanGP's source and its own tokenizer:
  - **Krea 2** encodes a 34-token system prefix with a 541-token limit and its 5-token suffix separately, so a prompt keeps exactly 507 tokens (`krea2_main.py:104–120`).
  - **Z-Image** wraps the prompt in Qwen3's chat template (3 tokens before it, 5 after) and cuts the whole at 512 from the right, so it keeps 509 (`pipeline_z_image.py:284–302`).
  - **FLUX.2 Klein** keeps 509 the same way (3 before, 9 after).
- **Cost:** loading the tokenizer takes 0.22–0.32 s and adds about 121 MB to the process. Encoding a 700-word prompt takes 0.8 ms, and the full audit of 3,243 prompts took 1.4 s.

SPEC-017 E2 checks the cut on the GPU with the `token-boundary` test. Its fixtures put the duck sentence at tokens 455–484 in one and 530–559 in the other, out of 578.

**E2 result (2026-12-21, §10 row 34): the counted cut is where the encoders stop.** Twelve text-only renders: three models, two fixtures, seeds 777 and 2024, 1280×720, each model's recipe steps.

| Model | Window (prompt tokens) | `duck-ends-495` (duck 455–484) | `duck-starts-515` (duck 530–559) | Posters (502–503) in `duck-starts-515` | Jars (510–512), globe (521) |
|---|---:|---|---|---|---|
| Krea 2 Turbo Edit | 507 | duck, both seeds | no duck, both seeds | rolled and tied on the top shelves, both seeds | never |
| FLUX.2 Klein 9B | 509 | duck, both seeds | no duck, both seeds | framed posters (s777); a deep back aisle (s2024) | never |
| Z-Image Turbo | 509 | duck, both seeds | no duck, both seeds | rolled on the top shelves, both seeds | never |

- **"Present" is unambiguous.** In all six `duck-ends-495` renders a large, bright yellow rubber duck sits centred on the foreground floorboards. There is nothing it could be mistaken for, and nothing like it appears in any `duck-starts-515` render.
- **The cut lies between tokens 503 and 510 on every model.** The posters sentence (ending at 503) is followed and the jars (from 510) are not. Report §4.3 found the same pair for Krea 2 with the long prompt (posters at 502 present, jars at 516 absent).
- **Both windows hold:** 507 for Krea 2 and 509 for FLUX.2 Klein and Z-Image. The test can't separate 507 from 509 (no marker falls in between), and doesn't need to, since both sit inside the measured gap.
- **Controls behaved.** Text past the window never appeared in a `duck-ends-495` render: the second aisle, the posters (531), the jars, the globe, the cast-iron radiator with its striped scarf (562–573). The one radiator, on FLUX.2 Klein seed 777, is a plain white panel radiator with no scarf, a default rather than the described one.
- **No correction to `usableTokens`.** SPEC-017 E3 (a) has nothing to change.

---

## 5. Question 3 — CFG (guidance) and negative prompts

### 5.1 Current behaviour

- `buildSettingsManifest` starts from `{ ...schema.defaultSettings }` ([settings.ts](../../lib/wangp/settings.ts), line 288). On models that expose guidance, `guidance_scale` is therefore **WanGP's factory recipe value, sent back unchanged**. The render history confirms this: Krea RAW 3.5, FLUX.2 Klein Base 4, Qwen Turbo 1.
- It sets `guidance_scale` explicitly only when the caller asks ([settings.ts](../../lib/wangp/settings.ts), line 325):
  - [qwen21ImageOverrides](../../lib/wangp/qwen21.ts): standard Qwen Image 2.1 → **CFG 5**, FlowMatch Euler, INT8 KV cache (`1b74970`, v2.89–2.90). WanGP's recipe and help text say 4.
  - Fibo: Dev → 5, Edit Turbo → 1, both matching WanGP.
- Guidance-free models (`guidance_max_phases: 0`) don't expose the field, so it is never sent and WanGP fills in its factory value. The live probe confirmed this for Krea Turbo, FLUX 3 Klein and Fibo Edit Turbo.
- **No user control:** CFG isn't in the project schema, the settings UI, or the generation defaults.
- **No NAG:** `NAG_scale` stays at the neutral 1.0.
- Guidance is logged (`wangp.image_settings.resolved`) **only for standard Qwen 2.1**.

### 5.2 CFG conventions in WanGP (they differ)

| Pipeline | CFG is on when | Notes |
|---|---|---|
| Krea 2 | `guidance > 0` | `true_cfg_scale = guidance + 1` (`krea2_main.py:347-352`). With CFG off, NAG applies the negative only when `NAG_scale > 1` (allowed range 1.0–1.5). |
| Qwen Image 2.1 | `guide_scale > 1` | The negative is used only above 1; NAG is coded but hidden (`qwen21/pipeline.py:272-275`). |
| FLUX 3 Klein Base / FLUX.2 Klein Base | guidance above neutral | Distilled FLUX 3 has `no_negative_prompt: true` and doesn't declare the field. Both Base models declare it (live probe). |

### 5.3 Does the negative prompt reach the render?

StoryForge decides between *send* and *fold into the positive prompt* using [negativePromptReaches](../../lib/wangp/family.ts) (line 145). It checks the family, a Krea RAW name pattern, and whether the schema declares `negative_prompt`. **It doesn't check whether CFG or NAG is active.** The probe and render history fill in the table:

| Model | Effective CFG | StoryForge does | Reaches the render? | Evidence |
|---|---|---|---|---|
| Krea 2 Turbo / Turbo Edit | 0, NAG 1.0 | folds into the positive | ✅ correct choice | tested: negative ignored at NAG 1.0 |
| Krea 2 RAW / RAW Edit | 3.5 / 2 | sends | ✅ | history: 18–52-word negatives at CFG 3.5 |
| Qwen Image 2.1 (standard) | 5 | sends | ✅ | history |
| **Qwen Image 2.1 Turbo** | **1 (off)** | **sends** | ❌ **lost without warning** | **tested: pixel-identical with and without the negative**; history: 18–58-word negatives sent on 40 keyframes |
| **Qwen Image Edit Plus 20B (4-step)** | **1** | **sends** | ❌ same mechanism | history: 27-word negatives at CFG 1 on 29 keyframes (not separately tested) |
| FLUX 3 Klein (distilled) | off; field not declared | folds | ✅ | probe |
| **FLUX 3 Klein Base** | **3.5 (on)**; field declared | **folds** | ⚠️ works, but a real negative is available | probe |
| **FLUX.2 Klein Base** | **4 (on)**; field declared | **folds** | ⚠️ works, but **tested: a real negative is strong here** (negative "red" turned the tomato orange-yellow) | test + probe + history |
| Fibo Dev / Edit Turbo | 5 / 1 | sends / folds | ✅ | probe |
| MiniMax H3 Image | field not declared | folds | ✅ | probe |
| HiDream O1 Dev | 0; field not declared | folds | ✅ *(corrected from v1, which wrongly said "sends")* | probe |
| **Z-Image Turbo** | **0**; field declared, NAG 1 | **sends** (family `unknown`) | ❌ lost without warning | **tested: identical with and without the negative** |

### 5.4 Tests

**Qwen Image 2.1 standard, CFG 5 vs 4 vs 1.** Appendix A scene, seed 777, 1280×720, 40 steps, FlowMatch Euler, INT8 KV cache (StoryForge's settings):

| CFG | Time | Result |
|---:|---:|---|
| 5 (StoryForge now) | 26–30 s | "POETRY" and "TRAVEL" labels legible; pencil in hair, green hardback, folded maps, brass lamp, rain-streaked window, every garment colour correct. The "POETRY" label is repeated three times. |
| 4 (WanGP recipe) | 26 s | Practically identical to CFG 5 |
| 1 (research note's "CFG off") | **16 s** | Flatter contrast, softer detail, **labels garbled** ("PYSHIC…"), pencil and maps less defined |

→ **Keep CFG on.** The research note's `true_cfg_scale = 1.0` recipe doesn't carry over to WanGP's pipeline. 4 and 5 are interchangeable in this sample.

**Qwen 2.1 Turbo negative.** Tomato, negative "red", seed 12345: the CFG 1 control and the CFG 1 run with the negative are **pixel-identical**. At CFG 2 the image changes but stays red. → Exclusions sent to Turbo are lost. They should be folded, as they already are for Krea Turbo.

**Krea 2 Turbo NAG.** Tomato, seed 12345:
- Negative "red": NAG 1.0 is identical to the control. NAG 1.25 and 1.5 change the image slightly, but the tomato stays red.
- Negative "green stem, green leaves, calyx": NAG 1.5 visibly shrinks the stem and leaves but doesn't remove them.

→ NAG reaches the model, but its effect within WanGP's 1.5 maximum is weak. **It doesn't replace folding.** At most it's an optional extra on top.

**Z-Image Turbo negative.** Tomato, negative "red", seed 12345, 8 steps, CFG 0: the image is **identical** to the control. → Same silent loss as Qwen 2.1 Turbo; StoryForge sends it because Z-Image's family is `unknown` and it declares the field.

**FLUX.2 Klein Base 9B negative.** Tomato, seed 12345, 30 steps, CFG 4 (WanGP recipe): adding the negative "red" turned the tomato **orange-yellow**, the strongest negative effect in any test. → For guided models, a real negative is a powerful tool that StoryForge's family-wide fold for `flux` throws away. Phase 4.1 should send it, and fold only where CFG is off.

### 5.5 Answer to the CFG question

StoryForge **relies on WanGP's factory CFG** for every image model except standard Qwen 2.1 (5) and Fibo (matching WanGP). Those factory values are WanGP's published recipes, confirmed live. What's missing:

1. Negative-prompt routing based on effective guidance rather than family. This is the real defect, and it cuts both ways, as tested: Qwen 2.1 Turbo, Qwen Edit Plus and Z-Image Turbo lose exclusions today, while FLUX.2 / FLUX 3 Klein Base fold exclusions they would apply strongly.
2. A visible, overridable CFG value for models that support guidance.
3. Guidance and negative-path logging for every image job.

---

## 6. Keyframe resolution — can StoryForge use H3's 16 MP?

**No, not today.** Keyframe size comes from a fixed table in [lib/wangp/resolution.ts](../../lib/wangp/resolution.ts): the project's aspect ratio × quality preset, with no per-model sizes (only Fibo has its own). The largest is **High**:

| Aspect | Draft | Standard | High |
|---|---|---|---|
| 16:9 | 848×480 | 1280×720 | 1920×1088 (2.1 MP) |
| 9:16 | 480×848 | 720×1280 | 1088×1920 |
| 1:1 | 512×512 | 768×768 | 1024×1024 |

The `custom` aspect ratio is no way round it: it applies one global `DEFAULT_RESOLUTION` to keyframes *and* clips ([media-service.ts](../../lib/services/media-service.ts), line 108).

What WanGP's own notes say about H3 Image (`models/minimax_h3/h3_image.py:41,97,159,223`):
- It works best near **16 MP**: 5472×3072 (16:9), 3072×5472 (9:16) or 4096×4096 (1:1).
- **Requests below 4 MP are generated on a 4 MP canvas and resized, so smaller sizes save no time.**
- Long, complete descriptions work much better than short ones.
- The resolution budget is 4480×4480.

**Measured on this RTX 5070 Ti** (6 steps, warm, same prompt):

| Requested size | Actually generated | Wall clock | Adherence (§7 checklist) |
|---|---|---:|---|
| 1280×720 (StoryForge Standard) | 4 MP canvas, shrunk to 1280×704 | 23–34 s | ~7 / 10: shelf labels and the pencil missed on both seeds |
| **5472×3072 (16.8 MP)** | 5472×3072 | **40 s** (both seeds) | **~8.5 / 10:** legible labels, the pencil, and the finest detail of any render |

So at Standard or High, StoryForge pays for a 4 MP H3 render and keeps only 0.9–2.1 MP of it. Rendering at 16 MP costs just 6–17 s more and adheres better. For comparison, Qwen 2.1 at *its* native 2K (2752×1536) took 151 s.

**Before allowing very large keyframes, handle these:**
- **Vision checks:** [loadImagesAsDataUrls](../../lib/media/data-url.ts) sends frames at full size and **silently skips any file over 6 MB**. A 16 MP JPEG is ~4.7 MB here: under the limit, but a heavy load on a local vision model, and a busier frame would cross 6 MB and be skipped. Downscale (e.g. to 1536 px on the long side with `sharp`, already a dependency) before any vision call.
- **Clips:** video models resize start/end frames to the clip resolution, so extra pixels only help through downscaling. Confirm each video path (and H3 reference compression) copes with 16 MP inputs, or pass a 2–4 MP derivative.
- **Face swap** runs on the keyframe and will be slower at 16 MP; swap on a derivative, or at least time it.
- **Disk and UI:** ~4.7 MB per frame instead of ~0.3–0.5 MB; storyboard thumbnails should use derivatives.

→ Build plan Phase 7.

---

## 7. Which image model should StoryForge use?

**Method.** One scene (Appendix A: two people, a quoted shop sign, specific props and wardrobe, 481 tokens, so it fits every model), text-only, each model at its own recipe steps and CFG, 1280×720 unless stated, seeds 777 and 2024. Each render is scored against a 10-point checklist:
1. eye-level camera
2. Maya on a ladder, reaching for a green hardback
3. a *short* step ladder
4. Daniel holding the open box and looking up at her
5. legible "POETRY" / "TRAVEL" labels
6. the pencil through her hair knot
7. brass lamp and folded maps on the counter
8. rain-streaked window on the right
9. Maya's full outfit
10. Daniel's full outfit

Scores are my visual judgement: one scene, two seeds, so treat a gap of about 1 point as noise.

| Model (recipe) | Adherence /10 (avg of 2 seeds) | Look | Time per keyframe (warm) | Notes |
|---|---:|---|---:|---|
| **Qwen Image 2.1** (40 steps, CFG 5) | **9.0** | clean, slightly polished | 26–34 s at 720p; 151 s at native 2K | Only model to get the labels **and** the pencil on both seeds; the 2K render was near-perfect. Negatives work (CFG on). Long-context; up to 10 references. |
| **MiniMax H3 Image @ 16 MP** (6 steps) | **8.5** | **most detailed and photographic** | **40 s** | Also followed a 706-token prompt to the last sentence (§4.3). No negative prompt (fold). 31.7 GB int8 weights. Not reachable from StoryForge yet (§6). |
| FLUX.2 Klein 9B (4 steps) | 7.75 | good | **6–12 s** | Pencil on both seeds. **512-token limit**: prompts must stay near 350 words. |
| FLUX.2 Klein Base 9B (30 steps, CFG 4) | 7.5 | slightly CG | 26–30 s | Negatives work strongly. 512-token limit. |
| Krea 2 RAW (52 steps, CFG 3.5) | 7.25 | rich film look | 58–64 s | **Ignored "eye level" on both seeds** (high angle). Slowest. |
| Qwen Image 2.1 Turbo (8 steps) | 7.25 | clean | **6–13 s** | Labels mostly legible; no pencil. Negatives discarded (fold). |
| MiniMax H3 Image @ 720p | ~7 | good | 23–34 s | Same cost as a 4 MP render; worse than at 16 MP. |
| **Krea 2 Turbo Edit** (8 steps) *(current default)* | 6.5 | **most natural at 720p** | 10–19 s | Only family to draw the *short* step ladder; garbled labels, no pencil. 512 tokens. |
| FLUX 3 Klein NVFP4 (16 steps) | 6.5 | good | 8–11 s | Garbled labels, no pencil. |
| Z-Image Turbo (8 steps) | 6.25 | cinematic | 7–12 s | No labels, no pencil, no green book on one seed. 512 tokens. |

**Recommendation:**
1. **Best model available in StoryForge today: Qwen Image 2.1 (standard), 40 steps, CFG 4–5.** It led on adherence on both seeds, is the only model that reliably renders requested text, applies negative prompts, reads long prompts, and accepts up to 10 references, at ~30 s per 720p keyframe. Make sure it actually runs at 40 steps: the render history has one project running it at 12 (§3.4), which Phase 2 fixes.
2. **Best overall once Phase 7 lands: MiniMax H3 Image at ~16 MP.** Near-equal adherence, the best detail and realism of anything tested, full long-prompt adherence, and **40 s for 16.8 MP**, about 4× cheaper than Qwen 2.1 at its own 2K. Its gaps: no negative prompt (exclusions must be folded, which StoryForge already does for H3) and very large weights.
3. **Fast drafts:** Qwen 2.1 Turbo or FLUX.2 Klein 9B (6–13 s, ~7.5). FLUX.2 Klein needs the Phase 3 ceiling (≤ ~350 words) to avoid truncation.
4. **Krea 2 Turbo Edit:** don't drop it yet. In this text-only test it was bottom-tier on small details and text but had the most natural look, and it was originally chosen for **identity edits with reference photos and carried frames**, which this bake-off didn't test.

**What this bake-off didn't cover**, and needs a second round before switching the default:
- Most StoryForge keyframes are rendered *with* a carried frame and/or character photos (`KI` / `I` reference modes). Identity preservation and edit quality decide the default as much as text-only adherence.
- Your existing LoRAs: Krea LoRAs don't carry over to Qwen 2.1 (needs its own `qwen21` folder) or to H3 (shares the H3 LoRA folder).
- Multi-scene consistency, and more than one scene type (night, crowds, close-ups).

The Phase 5 harness should run exactly that: the same scene with a carried frame plus one character photo, across Qwen 2.1, H3 Image (16 MP), Krea 2 Turbo Edit, FLUX 3 Klein and FLUX.2 Klein. *(Run on 2026-12-21: §7.1.)*

### 7.1 Reference-image bake-off (2026-12-21, SPEC-014 Step 6)

**Method.** `npm run image:ab` (SPEC-014 T1, `b1a38a3`), GPU idle (outputs folder quiet for about 4 hours, StoryForge scheduler idle), every arm at its model's recipe with hand-built settings, seed 777 unless stated. Results are rows in `projects/image-ab/results.jsonl`; output files are listed in §10 rows 17–23.
- **Carried frame:** the Krea 2 Turbo Edit seed-777 bake-off render (`11h35m40s`), which already shows the Appendix A scene: Maya with dark curly hair on a short step ladder, Daniel with the box, garbled labels, no pencil.
- **Character photo:** a supplied, neutral, fully clothed head-and-shoulders photo of a woman in her early fifties with long wavy strawberry-blonde hair, blue eyes and small gold hoop earrings, standing in for Maya. Nobody in the character library fits Maya or Daniel. It was used as an upright 1536×2048 copy (`projects/image-ab/inputs/photo-maya-standin.jpg`). The 12 MP original carries an EXIF rotation; WanGP's `convert_image` (`wgp.py:6171`) does apply EXIF rotation, but its MCP reference path was not checked, and the smaller copy keeps the reference near the library photos' size.
- **Rounds:**
  - **A**, the spec arm: Appendix A as written, `KI` with [carried frame, photo].
  - **B**, added: the same with Maya's description changed to match the photo, so that following the photo and following the text agree. B was run as `KI` on all five models, and also as StoryForge actually sends Qwen 2.1 and FLUX.2 Klein (`IV`: the carried frame as the control image, the photo as the only reference).
  - **C**, added: the matched description with the photo only (`I`, no carried frame), which is how StoryForge renders an opening frame.
- B and C ran from a temporary script over the harness registry, since deleted.

**Reference edits, scored 0–5 for identity:**

| Model | A: as written | B: description matches photo (`KI`) | B as StoryForge sends it | C: photo only | Layout and wardrobe kept (A/B) | Time (A / B / C) |
|---|---|---|---|---|---|---:|
| **MiniMax H3 Image** @ 5472×3072 | 0, frame kept; added the pencil and "POETRY", one label garbled | **4**: hair colour, age, freckles, earrings, face shape all follow the photo; pencil and labels kept | (same, `KI` is its path) | 3.5 | yes; slight reframe | 100.5 / 100.8 / 84.2 s |
| FLUX.2 Klein 9B @ 1280×720 | 0, frame kept; fixed "POETRY" | **3**: blonde ponytail, earrings, older face; hair more yellow than the photo | 3, same image as `KI` (`IV`) | 2.5 | yes, exactly | 15.6 / 14.8 / 13.0 s |
| Qwen Image 2.1 @ 1280×704 | 0, frame kept; fixed both labels | **0**: frame returned unchanged, ignoring the new description too | **0** (`IV`), labels fixed | 3 | yes, exactly | 38.7 / 41.1 / 36.8 s |
| Krea 2 Turbo Edit @ 1280×720 | 0, frame returned as is | **0**: frame returned unchanged | (same, `KI` is its path) | 3.5 | yes, exactly | 26.8 / 26.1 / 21.3 s |
| FLUX 3 Klein NVFP4 @ 1280×720 | 0, frame kept; fixed "POETRY" | **0**: frame returned unchanged | (same, `KI` is its path) | 3 | yes, exactly | 19.9 / 19.8 / 15.7 s |

Every time includes a model switch, since each arm loaded a different model. Wardrobe was kept by every model in every round, and no arm had serious artefacts beyond a garbled second shelf label.

**What it shows:**
1. **Given a full-scene carried frame and a prompt that describes the scene, Qwen 2.1, Krea 2 Turbo Edit and FLUX 3 Klein return the frame.** They change nothing about a person, even when both the description and the photo say otherwise. Qwen did so on its own control-image path too. Only **H3 Image** made a convincing identity change, and **FLUX.2 Klein** a partial one. StoryForge's end-frame edits use an explicit "Edit the supplied reference frame …" prompt, which this round did not test; a description-style prompt is what its start frames and creation fallbacks send.
2. **A photo alone (C) gives every model a plausible likeness** (2.5–3.5). That is mostly the matched description at work: no model reproduced the photo's particular face clearly. Separating the photo's effect from the text's would need a text-only control.
3. **A single unnamed photo never overrode a contradicting description.** StoryForge's cast text comes from the same character as its photo, so the two normally agree.
4. One scene, one seed per arm, and a stand-in photo: treat a gap of 1 point as noise.

**Native size vs 1280×720** (Appendix A, text-only, 10-point checklist from §7, fresh renders under identical settings):

| Model | 1280×720 | Native | Gain | Time 720p → native |
|---|---:|---:|---|---:|
| **FLUX 3 Klein NVFP4** @ 2048×1152 | 7.0 / 7.25 (seeds 777 / 2024) | **9.0 / 9.0** | **+1.9**: legible "POETRY"/"TRAVEL", folded maps, pencil | 7.5 → **13.9 s** (warm) |
| Krea 2 Turbo Edit @ 2048×1152 | 7.0 / 7.0 | 8.0 / 8.5 | +1.25: Daniel looks up, labels partly legible; still no pencil | 15.3 → 23.6 s (with a model switch) |
| MiniMax H3 Image @ 5472×3072 | 7.0 | 8.5 | +1.5: pencil, maps; labels still partly garbled | 32.5 → 51.9 s (with a model switch; 40 s warm in §10 row 16) |
| Qwen Image 2.1 @ 2752×1536 | 9.0 | 9.0 | none in adherence; more detail | 33.5 → 149.5 s (with a model switch) |

Qwen 2.1 and H3 Image return 1280×704 when asked for 1280×720. **Q3:** FLUX 3 Klein's native size is worth adding (SPEC-014 §8.1 and Q3); Krea 2's gain is consistent but within noise, so it stays at High.

**Recommendation for D7, updated.** Switch the default to **MiniMax H3 Image at Native, together with M5** (SPEC-014 Step 7), and keep Krea 2 Turbo Edit until then.
- H3 Image is near the top on text-only adherence at 16 MP (8.5, against Qwen 2.1's 9.0). It reads long prompts to the end. It was the only model here to turn a carried frame into the described and photographed person convincingly, in about 100 s with two references at 16 MP.
- Qwen 2.1 is still the best text-only renderer at 720p. But its carried-frame edits returned the frame unchanged on both paths, which matters because most StoryForge keyframes from scene 2 on are edits of a carried frame.
- FLUX.2 Klein is the fast alternative that does apply an edit (about 15 s), at a lower likeness.
- Krea 2 Turbo Edit, today's default, returned the carried frame unchanged here.
- Before switching, re-run `reference` with seed 2024, and with an explicit edit prompt, to confirm H3's lead. H3's costs remain: 31.7 GB of weights, no negative prompt, and Krea LoRAs do not carry over. *(Done in §7.2; the default became FLUX 3 Klein at Native.)*

### 7.2 Confirmation and the real hand-off (2026-12-21, SPEC-014 Step 8)

**Method.** `npm run image:ab` with two additions (`e7742a1`): `--prompt-file`, and a `handoff` test that sends each model a carried frame and a photo the way StoryForge does, as the Control Image (`IV`) on Qwen 2.1 and FLUX.2 Klein and as the first `KI` reference elsewhere, at Native for H3 Image (5472×3072) and FLUX 3 Klein (2048×1152). GPU idle (outputs folder quiet for 17 minutes, scheduler idle); `--force` was used only between my own back-to-back runs. Rows 26–29 in §10.

1. **`reference` seed 2024, Appendix A as written:** every model kept the carried frame's Maya (identity 0), as Round A did on seed 777.
2. **`reference` seed 2024, Step 6's matched description** (the prompt recovered from the settings embedded in Step 6's H3 render): **H3 Image changed Maya to the photographed woman (4)**, FLUX.2 Klein partly (blonde ponytail, 3), and Qwen 2.1, Krea 2 Turbo Edit and FLUX 3 Klein returned the frame (0). Step 6's ranking holds on a second seed.
3. **The real hand-off.** A real scene pair from Beach Walk: scene 2's stored `endFrameEditPrompt` (162 words with the carried-frame framing note), scene 1's end frame as the carried frame, and the TLBr3f library photo, which is the same person. The edit asks for a medium close-up at eye level (the frame is a high-angle medium shot), her head turned toward the man, and him close behind her shoulder. Scored out of 5: camera change 2, pose 1, placement 1, face held 1.

| Model | Seed 777 | Seed 2024 | Seeds 31 / 32 | Mean | Time (with model switch; warm) |
|---|---:|---:|---:|---:|---:|
| Krea 2 Turbo Edit | 4.5 | 4.5 | — | **4.5** | 23 s |
| MiniMax H3 Image @ 5472×3072 | 4.25 | 4.0 | 4.25 / 2.5 (kept the high angle) | 3.75 | 100–118 s; **85.4 s** warm |
| FLUX 3 Klein @ 2048×1152 | 4.5 | 2.5 (kept the high angle) | 4.0 / 3.0 (cropped his head) | 3.5 | 48 s; **41.6 s** warm |
| FLUX.2 Klein 9B (`IV`) | 2.75 | 4.0 | — | 3.4 | 14 s |
| Qwen Image 2.1 (`IV`) | 2.0 | 2.0 | — | 2.0 | 39 s |

Every model kept her face and wardrobe. **What Step 6 called "returned the frame unchanged" only happens when the prompt re-describes the same scene**: given StoryForge's real edit prompt, Krea 2, H3 Image and FLUX 3 Klein all moved the camera and posed the pair. Qwen 2.1 still mostly kept the frame. References make FLUX 3 Klein about 3× slower (13.9 s text-only, 41.6 s with a frame and a photo).

**Decision (user, 2026-12-21): FLUX 3 Klein at Native becomes the default for new projects** (3.46, `ed4edcd`). The user plans to render mostly text-to-image with character LoRAs, where text-only adherence and speed decide: FLUX 3 Klein Native scored 9.0 in about 14 s, against H3 Image's 8.5 in about 40 s. H3 Image stays the choice for the most detailed frames and for correcting a mismatched person. Q9 option (a): the face swap stays as it is (about 1 MP output), documented. The user's own saved **Default models** still pin `krea2_turbo` with Krea LoRAs, so this machine's new projects are unchanged until that setting is changed.

### 7.3 Reference legend (2026-12-21, SPEC-015 L2)

**Method.**
- **Harness:** `npm run image:ab -- handoff|reference --legend --subject …` (SPEC-015 L1, `98df557`), seeds 777 and 2024, with the Step 8 inputs (§7.2) and Step 6 round B (§7.1).
- **Arms:** every arm ran twice: the base arm, then the same arm with SPEC-015's render-time legend appended, e.g. `<image1> is the scene to edit. <image2> is a photograph of TLBr3f.` Each model got its own style: Qwen 2.1 `<imageN>`, H3 Image `<Picture N>`, FLUX 3 Klein "the first image", Krea 2 and FLUX.2 "Image 1".
- **Conditions:** GPU idle (outputs folder quiet for 114 minutes, scheduler idle). `--force` was used only between my own back-to-back runs. Rows 30–32 in §10.
- **Controls:** every base arm reproduced its Step 6 or Step 8 render by eye, so the base scores below are the earlier ones and each legend arm is scored against them. Legend arms ran warm right after their base arm, so times are not compared.

**Hand-off** (Beach Walk scene 2's stored edit prompt; scored as §7.2):

| Model | s777 base → legend | s2024 base → legend | Mean | Change | What the legend changed |
|---|---|---|---|---:|---|
| MiniMax H3 Image @ 5472×3072 | 4.25 → 4.5 | 4.0 → 4.5 | 4.125 → 4.5 | **+0.375** | He stands closer behind her shoulder, with his gaze on her face; framing and her pose unchanged |
| FLUX 3 Klein @ 2048×1152 | 4.5 → 4.5 | 2.5 → 2.5 | 3.5 → 3.5 | 0 | Near-identical; s2024 still keeps the high angle and his head still touches the top edge |
| Krea 2 Turbo Edit | 4.5 → 4.5 | 4.5 → 4.5 | 4.5 → 4.5 | 0 | Near-identical |
| FLUX.2 Klein 9B (`IV`) | 2.75 → 2.5 | 4.0 → 3.0 | 3.375 → 2.75 | **−0.625** | A wider, full-length frame on both seeds: the camera moves less |
| Qwen Image 2.1 (`IV`) | 2.0 → 2.0 | 2.0 → 2.0 | 2.0 → 2.0 | 0 | Still keeps the carried frame's high angle |

**Identity change** (Step 6's matched description, `KI` [carried frame, stand-in photo]; scored 0–5 as §7.1):

| Model | s777 base → legend | s2024 base → legend |
|---|---|---|
| MiniMax H3 Image | 4 → 4 | 4 → 4 |
| FLUX.2 Klein 9B | 3 → 3 | 3 → 3 (see Q1: its legend was cut) |
| Qwen Image 2.1 | 0 → 0 | 0 → 0 |
| Krea 2 Turbo Edit | 0 → 0 | 0 → 0 |
| FLUX 3 Klein | 0 → 0 | 0 → 0 |

**What it shows:**
1. **Naming the pictures did not change who appears.** Qwen 2.1, Krea 2 and FLUX 3 Klein still returned the carried frame's Maya with the legend saying picture 2 is Maya. H3 Image and FLUX.2 Klein changed her as much as before.
2. **It did not unlock Qwen 2.1's camera**, and it did not keep FLUX 3 Klein from framing the man's head against the top edge.
3. **The legend's only gain was small and on H3 Image** (+0.25 and +0.5, within the one-point noise of one scene and two seeds). Its one clear effect was a loss: FLUX.2 Klein framed wider.
4. **No R2 or R3 problem.** No arm copied the photo's background or clothing, and none rendered the name as text or treated it as a style. Wardrobe was kept everywhere.
5. **Q1, the trailing legend's length.** FLUX.2 Klein's Qwen3 encoder wraps the prompt in a chat template (3 tokens before it, 9 after) and truncates from the right at 512 (`models/flux/modules/text_encoder_qwen3.py:93–104`).
   - The reference prompt is 498 tokens, so its legend ran from token 499 to 516; 528 with the template.
   - FLUX.2 kept the first 509 prompt tokens: "Image 1 is the scene to edit. Image 2". The rest, "is a photograph of Maya.", was cut.
   - The hand-off prompt (211 tokens, 232 with the legend) was read in full.
   - Krea 2 cuts nothing when references are attached (§4.3).
   - In StoryForge a 512-token model's prompt aims at 350 words and the render check counts the legend, so a legend is cut only on a prompt already at the ceiling.

**Decision (SPEC-015 §16 rule):**
- **No style is enabled.** None raised its hand-off mean by 0.5 or its identity change by 1 on both seeds: H3 Image +0.375, the others 0, FLUX.2 −0.625.
- The legend stays off (`IMAGE_REFERENCE_LEGEND`), and SPEC-015 L3 is not built.

### 7.4 Image accelerator profiles (2026-12-21, SPEC-016 P2)

**Method.**
- **Harness:** `npm run image:ab -- profiles --model qwen_image_21_7B,qwen_image_21_turbo_7B,minimax_h3_image` (SPEC-016 P1, `baa6a25`), 44 runs.
- **Arms:** each WanGP accelerator profile laid over its model's recipe with StoryForge's own `applyProfileSettings`, against the recipe at the same size. Appendix A text-only, seeds 777 and 2024, at 1280×720 and at the Native size StoryForge renders. Qwen 2.1 Turbo (the distilled checkpoint) ran alongside as the reference point.
- **Excluded:** FLUX 3 Klein Base, at the user's choice, because its weights are not installed and its first render would download them.
- **Conditions:** GPU idle (outputs folder quiet for 38 minutes, scheduler idle). Rows in §10 (row 33).
- **Scoring:** the §7 checklist /10, two seeds averaged, from contact sheets plus zooms of the label and hair region. Treat about 1 point as noise.
- **Timing:** seconds are warm seed-2024 times unless marked: the first run of each profile on seed 777 also loaded or downloaded its LoRA.

**Qwen Image 2.1 (standard 7B)**, recipe 40 steps, CFG 4, INT8 cache. Every profile runs at CFG 1, `qwen21_kv_cache` Disabled.

| Arm | 720p /10 | 720p time (speed-up) | Native 2752×1536 /10 | Native time (speed-up) | Notes |
|---|---:|---:|---:|---:|---|
| Recipe | 9.5 | 27.0 s | 9.5 | 143.2 s | labels and pencil on both seeds at both sizes |
| Viggle Turbo v0.2.1 6 Steps | **9.0** | 6.0 s (4.5×) | **9.0** | 17.9 s (**8.0×**) | "POETRY"/"TRAVEL" legible and pencil on both seeds; the closest to the recipe |
| Viggle Turbo v0.2 5 Steps | 8.5 | 5.8 s (4.7×) | **9.0** | 15.6 s (9.2×) | labels garbled on s777 at 720p, legible at Native |
| Viggle Turbo 4 Steps | 8.5 | 4.8 s (5.6×) | 8.5 | 12.6 s (**11.4×**) | the fastest; small labels shrink and soften |
| Pruna v0.1 8 Steps (*WanGP's recommended*) | 8.0 | 6.3 s (4.3×) | 7.5 | 20.9 s (6.9×) | labels garbled; at Native s2024 Daniel looks away instead of up at Maya and carries the box low |
| Pruna v0.1 5 Steps | 8.0 | 5.2 s (5.2×) | 7.0 | 14.7 s (9.7×) | murky and dark at Native; Daniel looks away on s2024 |
| *Qwen 2.1 Turbo checkpoint* (8 steps, CFG 1) | 8.5 | 11.3 s* | 9.0 | 19.3 s | *includes a model switch; for reference, not a profile |

**MiniMax H3 Image**, recipe 6 steps.

| Arm | 720p /10 | 720p time | Native 5472×3072 /10 | Native time (speed-up) | Notes |
|---|---:|---:|---:|---:|---|
| Recipe | 7.0 | 33.5 s* | 8.5 | 35.6 s | high angle at 720p on s2024 (as §7) |
| pDMD 4 Steps | 7.5 | 11.1 s | **8.5** | 27.7 s (1.3×) | as good as the recipe at Native: label, pencil, lamp, maps, window |
| pDMD 2 Steps | 5.5 | 9.2 s | 7.0 | 18.1 s (2.0×) | **a screen-door mesh over hair, books and background at 720p**, softer and noisier at Native; labels lost |

*includes a model switch.

**FR-4, the negative at a profile's CFG 1.** Viggle Turbo v0.2.1 on the tomato prompt rendered the same image with no negative and with "red" sent as the negative, on both seeds. So a negative sent at CFG 1 does nothing, and StoryForge is right to route exclusions by the CFG the profile runs at.

**What it shows:**
1. **Qwen 2.1's Viggle Turbo v0.2.1 and v0.2 profiles are the keepers.** They are within half a point of the 40-step recipe at Native and 8–9× faster: about 16–18 s for a 2752×1536 keyframe instead of 143 s.
2. **WanGP's recommended Qwen 2.1 profile, Pruna v0.1 8 Steps, was the weakest** apart from Pruna 5: garbled labels, and the man's upward look lost at Native.
3. **The Qwen 2.1 Turbo checkpoint is as good as the best profile at the same speed.** A profile matters for a project that stays on standard Qwen 2.1, with its LoRAs, for its own recipe when wanted, and for no model switch. Under any CFG-1 profile, exclusions are folded, as on Turbo.
4. **H3 Image gains little.** It already runs 6 steps, so at Native pDMD 4 saves about 8 s of 36 (1.3×) at no visible cost, and pDMD 2 halves the time but degrades the image. Below Native, pDMD 2's mesh artifact is plain.
5. **No Qwen profile tiled or broke down at Native.**

---

## 8. Recommendations and build plan

Phases are ordered so each can ship on its own. **Phase 1 is the foundation for 2–4.** To start a phase, use its prompt in SPEC-014 Appendix A. Each shipped phase follows the repository release rules: bump the version by 0.01 in the README/CHANGELOG/`lib/version.ts`, then run `npx vitest run`, `npm run typecheck` and `npm run lint`. Don't run `npm run build` while a generation is in progress.

**Priority order, based on the tests:**
1. Phase 2.1 (stop over-stepping distilled models) and Phase 2.4 (per-model overrides). These are cheap and proven on four models; over-stepping made FLUX.2 Klein visibly worse.
2. Phase 4.1 (negative routing from effective CFG). Proven in both directions: silent loss on Qwen 2.1 Turbo and Z-Image Turbo, and a strong, unused negative on FLUX.2 Klein Base.
3. Phase 3.1–3.2 (per-model ceilings for 512-token models; stale prompts on model change). Truncation proven on Krea, Z-Image and FLUX.2 Klein, and visible in the render history.
4. Phase 7 (a keyframe-only Native size with downscaled copies). It unlocks H3 Image at 16 MP, the best quality per second measured.
5. Everything else, and the reference-image bake-off (Phase 5) before changing the default model.

### Phase 0 — Confirm assumptions ✅ done 2026-12-21

- [x] Pristine defaults confirmed: `krea2_turbo` 8 (saved 12); `qwen_image_21_turbo_7B` CFG 1 (saved 5); `krea2_raw_edit` 20 / 2 (saved 30 / 4).
- [x] Definition flags reach StoryForge's transport on contract v2 (`wangp_model` view `definition`); values are in the §3.2 and §5.3 tables.
- [x] GPU A/B tests in §3.3, §4.3 and §5.4, across eight installed models (two rounds).

### Phase 1 — Image model capability profile (foundation) ✅ done 2026-12-21 (`71b93d2`, no release bump)

Built as SPEC-014 M1; the details that differ from the plan below are recorded in SPEC-014 §8.1 and §15.1. In short: `recipe.trusted` needs a v2 definition **and** MCP server ≥ 1.30.0 (Q1); Krea 2 Turbo, FLUX 3 Klein, Z-Image, H3 Image, HiDream and Ming publish no `guidance_scale` default, so their recipe CFG is undefined rather than the values in §3.2; HiDream O1 Dev declares `no_negative_prompt: true`.

1. [x] Add `lib/wangp/image-capabilities.ts` exporting `ImageModelProfile`:
   - `recipe: { steps?: number; guidance?: number }`, from the pristine defaults.
   - `distilled: boolean`: true if `accelerated === "native"` **or** `guidance_max_phases === 0`, with the current name tokens as a fallback.
   - `guidance: { exposed: boolean; convention: "krea" | "true_cfg"; activeAbove: number; min?; max? }`.
   - `negative: { declared: boolean; ignored: boolean }` and `nag: { supported: boolean; min; max } | undefined`.
   - `textEncoder: { maxTokens?: number; truncatesWithImages: boolean; tokensPerWord: number }`, from a **small static table keyed by architecture** (§4.1), because WanGP doesn't publish encoder limits. Use 1.35 tokens per word for Qwen3-VL as measured.
   - `promptFamily`: a finer family (Phase 3.3).
2. [x] Extend [normalizeModelSchema](../../lib/wangp/mcp/normalize.ts) to keep the definition flags. Add an optional `capabilities` object to `WangpModelSchema` (structural only; keep it off stored project records).
3. [x] On v1 servers (no `definition` view), fall back to today's name and family rules.
4. [x] Tests: a profile per representative model, built from fixtures captured from the live probe (`tests/fixtures/wangp-image-models.ts`, 21 models, re-captured read-only at 13:05).

### Phase 2 — Steps follow the model; overrides are per model (Question 1) ✅ done 2026-12-21 (**3.42**, `9bfe6b8`)

Built as SPEC-014 M2; differences from the plan below are in SPEC-014 §8.2 and §10.2 "As built". Every §3.2 row now resolves its recipe at Draft, Standard and High on server 1.30.0 (verified against the fixture and, read-only, against this machine's projects: legacy counts show as carried over, e.g. Krea 2 Turbo 12 with recipe 8). Item 5 (image accelerator profiles) is deferred to the Q6 follow-up spec.

1. [x] **Resolver** ([lib/wangp/steps.ts](../../lib/wangp/steps.ts)): add *"profile says distilled → use the recipe"* before the floor, and **trust the pristine recipe for every model** (Ming, Krea RAW Edit). Apply the floor only when no recipe is known (v1 servers, missing defaults). Update the header comment.
2. [x] **Quality preset vs recipe** (D2, decided): **steps always follow the model's recipe.** Never go below it, never touch distilled models, and High adds no steps: quality presets change resolution only. The `WANGP_MIN_IMAGE_STEPS` floor (and its preset scaling in `stepFloorFor`) survives only as the fallback when no recipe is known (v1 servers). Rewrite the settings line "Sets the frame size and the floor on automatic steps" ([project-settings.tsx](../../components/settings/project-settings.tsx), line 711) and the Help page's "Quality, which sets both the frame size and the floor on denoising steps" ([app/help/page.tsx](../../app/help/page.tsx), line 346).
3. [x] **Show the resolved value:** extend `/api/projects/[id]/model-choice` and `ModelChoice` in [project-settings.tsx](../../components/settings/project-settings.tsx) with `image.steps: { value, reason, recipe, override? }`. Show `Auto · 16 (FLUX 3 Klein recipe)` or `12 (your setting for Krea 2 Turbo)` and a **Reset to recommended** button. Rewrite the help paragraph.
4. [x] **Per-model overrides** (D1, decided): add `imageStepsByModel?: Record<string, number>` to the project, and to app-wide generation defaults so a preference such as Krea Turbo 12 follows the user into new projects. The resolver reads the entry for the model that actually renders. Migrate an existing `imageSteps` into the entry for the current pin, and keep reading `imageSteps` as a fallback for one release. Add the new field to `RENDER_ONLY_PROJECT_FIELDS` ([creative-context.ts](../../lib/agents/creative-context.ts)) and to `duplicateProject`'s field-by-field copy ([project-service.ts](../../lib/services/project-service.ts)). Keep the schema structural (`z.record(z.number().int().min(1).max(200))`). *(As built: the stored map is `z.record(z.string(), z.number())`, bounds on the PATCH; `duplicateProject` needed no change because it spreads the project.)*
5. [ ] **Optional new capability:** image accelerator profiles. WanGP offers them for Qwen 2.1 (Viggle Turbo, Pruna 5/8-step) and FLUX 3 Klein Base (AnyFlow 2.0, 4-step). This could reuse `listAcceleratorProfiles` and `AppliedProfile` from the video path. *(Deferred: Q6 follow-up spec.)*
6. [x] Tests: [tests/steps.test.ts](../../tests/steps.test.ts) cases for `flux3_klein_nvfp4` → 16, `flux2_klein_9b` → 4, `minimax_h3_image` → 6, `krea2_raw_edit` → 20, `ming_image_0_2_design` → 12, and `qwen_image_21_7B` → 40 under **every** preset (Draft, Standard and High all resolve the recipe, per D2). Also: a project-service test that switching from Krea Turbo (12) to Qwen 2.1 resolves 40 and switching back restores 12.

### Phase 3 — Prompts sized for the model that renders them (Question 2) ✅ done 2026-12-21 (**3.44**, `33e2c40`)

Built as SPEC-014 M4; differences are in SPEC-014 §8.4 "As built". Ceilings come from the rendering model's encoder (350 / 370 words for 512-token models, 700 / 740 for Qwen-Image 20B, none for long-context models), with **Short-context image models** replacing the Krea-only setting. Prompts are sized for the model WanGP would render on (`resolveImageRenderTarget`), and a family directive is still written only for pinned projects. Checked read-only against this machine's projects: Park Play (`krea2_turbo`, prompts written before 3.41) shows "30 of 30 scenes have keyframe prompts longer than Krea 2 Turbo reads (about 350 words)"; Wait on Cab (`158f5793`) now resolves to Qwen 2.1 itself, which takes its character photos, so it is not flagged.

1. [x] **Per-model ceilings above the global budget** (D4, decided): replace the Krea-only `imageEncoderWords` / `kreaMaxWords` with a ceiling from `profile.textEncoder`:
   - ~350 words for 512-token encoders (Krea, FLUX.1, FLUX.2, Z-Image, Ming);
   - ~700 for Qwen-Image 20B;
   - none beyond the global setting for 4,096-token models.

   The global Prompt length limits stay as the user's preference *beneath* these ceilings. Keep `kreaMaxWords` readable; add any new settings as `.optional()` because the settings schema is `.strict()`. Extend `prompt_too_long` to every model with a limit.
2. [x] **Stale image prompts on model change:** stamp each scene's image prompts with the family (or ceiling) they were written for, the way `videoPromptFamily` works. When the rendering model's ceiling is lower, flag the scene and offer **Rewrite image prompts**, or apply the existing end-trim with protected sentences at render time. This addresses the 22 of 34 over-length Krea renders in the newest project. *(As built: `imagePromptFamily` / `imagePromptCeiling` stamps, `checkImagePromptFit`, and a storyboard banner with **Rewrite keyframe prompts** for the flagged scenes only; no render-time trim, per Q4.)*
3. [x] **Finer prompt families:** split `flux3` from `flux`, `qwen21` from `qwen`, and add `h3_image`, `z_image`, `ideogram`, `hidream`. Give each one an [imagePromptDirective](../../lib/agents/model-directives.ts) based on the model's own guidance:
   - FLUX 3: full scene caption, `<ref_image_N>`, optional bounding-box JSON.
   - Qwen 2.1: `<imageN>`, short quoted text.
   *(As built: no reference tokens (Q2, a follow-up); FLUX 3, Qwen 2.1, H3 Image, Z-Image, Ideogram and HiDream directives from WanGP's `prompt_infos`; `image-prompt-v19`.)*
4. [x] **Krea with references:** keep the 350-word cap (§4.3 shows text past 507 is followed only weakly). When references are attached, word `prompt_too_long` as advice rather than truncation.
5. [ ] **Optional exact counting:** *(Deferred: Q7 follow-up spec; budgets stay in words.)* Count tokens with the real tokenizer for 512-token models. The Qwen3-VL `tokenizer.json` is at `D:\ckpts\Qwen3-VL-4B-Instruct\`. Keep words as the planner-facing unit.
6. [x] **Guard:** for `flux3`, never start a prompt line with `#`.
7. [x] Tests: [tests/media-prompt-spec.test.ts](../../tests/media-prompt-spec.test.ts), [tests/prompt-budget-settings.test.ts](../../tests/prompt-budget-settings.test.ts), [tests/krea-prompt-practices.test.ts](../../tests/krea-prompt-practices.test.ts).

### Phase 4 — CFG and negatives that match what the model does (Question 3) ✅ done 2026-12-21 (**3.43**, `9cb60b8`)

Built as SPEC-014 M3; differences are in SPEC-014 §8.3 "As built". Every §15.3 row routes as listed at manifest level, from the live-captured fixtures. Three corrections from the live capture: guidance-free and locked models publish no `guidance_scale` default, so their effective CFG is undefined (they fold); `qwen_image_edit_plus_20B`'s pristine recipe is CFG 4, so it now **sends** (the CFG 1 in §5.3 came from saved UI state); Ming now **folds**, which is correct because its pipeline never encodes a negative (`models/ming_image/ming_pipeline.py:278, 381`). Checked read-only against this machine's projects: Qwen 2.1 shows `Auto · 4 (StoryForge setting)`, Krea 2 RAW 3.5 (its recipe), Krea 2 Turbo no CFG field.

1. [x] **Route negatives from effective guidance:** `negativeReaches = declared && !ignored && (guidanceActive(profile, guidance) || nagActive)`. Use this in [routeNegative](../../lib/services/wangp-service.ts) (line 197) instead of the family rules, which become the v1 fallback. This fixes Qwen 2.1 Turbo, Qwen Edit Plus 20B and Z-Image Turbo (fold rather than lose), and lets FLUX 3 / FLUX.2 Klein Base receive real negatives. Regression fixtures: the tomato pairs from §10 (Qwen Turbo CFG 1 and Z-Image CFG 0 must fold; FLUX.2 Klein Base CFG 4 must send). *(Qwen Edit Plus 20B: sends, see above.)*
2. [x] **Project CFG override** (D5, decided): add `imageGuidanceByModel?: Record<string, number>`, using the same per-model pattern as steps. Show it only when `profile.guidance.exposed`, with the recipe as the placeholder (`Auto · 3.5`) and input limited to the field's min/max.
3. [x] **Qwen 2.1 CFG** (D3, decided: **4**): switch standard Qwen 2.1 from StoryForge's custom 5 to WanGP's recipe of 4 (test: 4 ≈ 5; never 1). In [qwen21.ts](../../lib/wangp/qwen21.ts) change `guidanceScale: 5` to 4 **and** the validation that checks the model accepts 5 (`min > 5` / `max < 5` / `allowed.includes(5)`). Update the notice in [project-settings.tsx](../../components/settings/project-settings.tsx) (line 458), [app/help/page.tsx](../../app/help/page.tsx) (line 548) and any test that pins 5. A per-model CFG override from item 2 takes precedence.
4. [x] **Krea Turbo NAG** (D6, settled by test): don't switch Turbo from *fold* to *send*. Optional low-priority experiment: fold **and** send a short negative with `NAG_scale` 1.5, judged on real scenes. *(No `NAG_scale` is ever written; the experiment is left for T1.)*
5. [x] **Log guidance for every image job:** guidance, negative path (sent / folded / dropped) and NAG in `wangp.image_settings.resolved`.
6. [x] Tests: routing cases per §5.3 row; settings-manifest range validation for the guidance override.

### Phase 5 — Side-by-side evaluation harness ✅ harness done 2026-12-21 (`b1a38a3`, no release bump); reference bake-off run 2026-12-21 (§7.1)

Built as SPEC-014 T1; differences are in SPEC-014 §8.6 "As built". `npm run image:ab -- <test>` runs `negative-pairs` (11), `steps` (9), `long-prompt` (10), `bakeoff` (18), `native` (4) and `reference` (5, with `--carried` and `--photo`); `--dry-run` shows the settings without rendering. The fixtures are the exact prompts the §10 renders carried, recovered from the settings WanGP embeds in each output (Appendix A, and the 551-word duck prompt with the duck last and first). Results append to `<STORYFORGE_DATA_DIR>/image-ab/results.jsonl` (here `projects/image-ab/`), one row per run with the time, the output size, and what StoryForge would send the same model. No render was run while building it.

Turn the throwaway harness used for §10 into `scripts/image-ab.ts`: named tests, hand-built settings (bypassing StoryForge's folding so the variable stays isolated), and wall-clock timing. Add the Appendix A prompt and the duck-at-the-end long prompt as fixtures. Use it to validate Phases 2–4, to run the **reference-image bake-off** that §7 calls for before changing the default model, and, if they're downloaded later, to test FLUX 3 Klein Base, HiDream, Ming and Ideogram.

### Phase 6 — Documentation sweep (part of each phase)

- README: *Written for the model that renders it*, *Prompt length limits*, *Model selection*, Krea/Qwen notes.
- In-app Help ([app/help/page.tsx](../../app/help/page.tsx), lines 346 and 548) and the settings help text.
- One release-log row per shipped phase.

### Phase 7 — Native keyframe sizes (Question 4; D8 decided: yes, keyframe-only) ✅ done 2026-12-21 (**3.45**, `1675082`)

Built as SPEC-014 M5; differences are in SPEC-014 §8.5 "As built". Keyframe quality gains **Native** (H3 Image 5472×3072 / 3072×5472 / 4096×4096; Qwen 2.1 2752×1536 / 1536×2752 / 2048×2048; FLUX 3 Klein 2048×1152 / 1152×2048, square stays High; anything else, v1 and the mock render at High). Clips never take it: choosing Native stores the previous preset for clips. Derivatives are written beside the keyframe in WanGP's outputs folder (`.preview-1536.jpg`, `.video-4mp.<ext>`), only for frames over 2048 px / 4 MP. Vision calls shrink anything over 2048 px or 6 MB in memory; High frames go byte for byte. Checked live on the settings screen of two real projects: Qwen 2.1 shows `Native 2752x1536` with "about 151 s per keyframe text-only"; Krea 2 Turbo Edit General shows "No native size known … renders at High".

**Face-swap gate (Q9), 2026-12-21, GPU idle, RTX 5070 Ti,** H3 Image 5472×3072 frame (`16h12m26s`) and its `video-4mp` copy (2732×1534), character Tracey:

| Engine | Warm-up (4 MP, with load) | 16.8 MP input | 4 MP input | Output |
|---|---:|---:|---:|---|
| Qwen Image Edit Plus2 + head LoRA (Tracey's) | 35.1 s | **19.2 s** | 19.3 s | 1360×768 every time |
| Krea 2 Turbo Identity Edit (default) | 36.6 s | **33.4 s** | 30.5 s | 1360×768 every time |

Both ≤ 2× → **swap on the full frame** (no change). The output was **1360×768 whatever the input**: the swap job inherits WanGP's default `resolution: 1024x1024` (read from each output's embedded settings), and WanGP fits that 1 MP area to the frame's shape. So **a face-swapped keyframe is about 1 MP at every preset**: today at High as well, and a swapped Native frame loses its 16 MP (the pre-swap frame is kept as `*SourcePath`). Asking for more is capped by the engines: Qwen Edit refuses anything over 2.09 MP; Krea Turbo Edit accepts up to 4.19 MP and took **140.5 s** at 2720×1536 (against about 33 s at 1 MP); 16 MP is refused by both. Documented in the README, Help and the 3.45 row; no behaviour change. Options for a follow-up are in SPEC-014 §18 Q9.

1. [x] Add `nativeSizes` to the Phase 1 profile, per aspect ratio, from each model's own guidance:
   - H3 Image: 5472×3072 / 3072×5472 / 4096×4096, with a 4 MP minimum canvas;
   - Qwen 2.1: 2752×1536 / 1536×2752 / 2048×2048;
   - FLUX 3 Klein: up to 4096 per side, 1024² recommended to start; *measured 2026-12-21: 2048×1152 scores +1.9 over 720p in 13.9 s vs 7.5 s, so it gets that native size (§7.1)*;
   - Krea 2 Turbo: up to 2K; *measured 2026-12-21: 2048×1152 scores +1.25 over 720p, within noise, so it stays at High (§7.1)*;
   - Fibo: StoryForge's existing ~1 MP sizes;
   - otherwise ~1 MP. *(Built: no size means High, Q3.)*
2. [x] Add a fourth keyframe quality preset, **Native**, that uses those sizes. Keep it keyframe-only: `videoResolutionPreset` already lets clips stay at 720p / 1080p. Snap to WanGP's allowed list as today.
3. [x] **Derivatives:** after a keyframe renders, write a downscaled copy with `sharp` (e.g. 1536 px long side) and use it for vision checks ([data-url.ts](../../lib/media/data-url.ts) currently sends full frames and silently skips files over 6 MB), storyboard thumbnails, and any consumer that doesn't need full size. Decide per video model whether it gets the original or a 2–4 MP derivative, and time face swap on a 16 MP frame before choosing. *(Built lazily rather than after each render: thumbnails on request, clip inputs when a clip is built; vision shrinks in memory. Every video model gets the 4 MP copy. Face swap: see the gate above.)*
4. [x] Surface cost in the settings screen: for example, "H3 Image Native ≈ 40 s per keyframe on this GPU; Qwen 2.1 Native ≈ 150 s". *(Shown as text-only, with "reference images add time".)*
5. [x] Tests: resolution selection per model and aspect ratio; the derivative is created and used by vision calls; nothing over 6 MB is skipped silently.

---

## 9. Decisions needed from you

Choices recorded 2026-12-21 (interview). The kickoff prompts (SPEC-014 Appendix A) read the **Your choice** column; a blank cell would mean "use the recommendation". The spec's open questions Q1–Q9 were settled in a second interview the same day (SPEC-014 §18).

| ID | Decision | Options | Recommendation | Your choice |
|---|---|---|---|---|
| D1 | How step overrides behave across model changes | Clear on change / keep (today) / **remember per model** | **Remember per model.** The history shows overrides carrying across models (Qwen at 12, Krea at 40–52) and the user re-typing them on every switch | **Remember per model.** |
| D2 | How the quality preset affects steps | Scale the recipe / always use the recipe / High-only increase | **Never below the recipe; never on distilled models;** optional increase at High for non-distilled | **Always the model's recipe.** Never below it, distilled models untouched, and High adds **no** steps: quality presets change resolution only. |
| D3 | Standard Qwen 2.1 CFG | 5 (current) / 4 (WanGP) / 1 (research note) | **Settled by test: keep it on.** 4 ≈ 5; never 1 (garbled text, softer detail) | **CFG 4** (WanGP's recipe), replacing StoryForge's custom 5. Never 1. |
| D4 | Prompt ceilings | Global only (today) / per-model ceilings above the global setting | **Per-model ceilings:** ~350 words for 512-token models (cut confirmed on Krea, Z-Image and FLUX.2 Klein), ~700 for Qwen-Image 20B, the global setting for 4,096-token models (H3 followed a 706-token prompt in full) | **Per-model ceilings**, as recommended. |
| D5 | Expose CFG in the UI | Automatic only / per-model override | **Per-model override**, shown only where guidance is adjustable | **Per-model CFG override**, shown only where guidance is adjustable. |
| D6 | NAG on Krea Turbo | Send negatives via NAG / keep folding | **Settled by test: keep folding.** NAG ≤ 1.5 has only a weak effect | **Keep folding** *(settled by test)*. |
| D7 | Default image model for new projects | Krea 2 Turbo Edit (today) / Qwen Image 2.1 / H3 Image @ 16 MP | **Updated after the reference bake-off (§7.1): MiniMax H3 Image at Native, switched together with Phase 7 (M5), not before.** H3 was the only model to turn a carried frame into the described and photographed person convincingly (4/5; FLUX.2 Klein 3/5). Qwen 2.1, Krea 2 Turbo Edit and FLUX 3 Klein returned the carried frame unchanged, Qwen on StoryForge's control-image path too. On text-only adherence H3 @ 16 MP (8.5) is close to Qwen 2.1 (9.0). Keep Krea 2 Turbo Edit until M5 ships; before switching, re-run `reference` with seed 2024 and with an explicit edit prompt | **FLUX 3 Klein (NVFP4) at Native** for new projects, clips at Standard; face swap left as it is (Q9 option a). Decided 2026-12-21 after §7.2, built in 3.46 (`ed4edcd`). |
| D8 | Offer a Native keyframe size | No / keyframe-only Native preset | **Keyframe-only Native preset with downscaled derivatives.** H3 at 16.8 MP costs 40 s vs 23–34 s at 720p and adheres better | **Add a keyframe-only Native size**, with downscaled copies. |

---

## 10. Test log (2026-12-21, GPU idle; round 1 10:26–10:42, round 2 10:52–10:57, bake-off 11:35–11:46, reference bake-off 15:57–16:45, SPEC-015 legend 19:55–20:23, SPEC-016 profiles 21:03–21:20, SPEC-017 token boundary 22:20–22:23)

The harness built WanGP settings by hand and submitted them with `runToCompletion`, the pattern of [scripts/krea-negative-ab.ts](../../scripts/krea-negative-ab.ts). The harness itself was temporary and has been removed; its tests are now reproducible with `npm run image:ab` (SPEC-014 T1, `b1a38a3`). Times are wall clock including StoryForge's polling (±3 s granularity); the first render on a model includes loading it. Output images are in `C:\pinokio\api\wan.git\app\outputs\` under the timestamps shown.

| # | Model | Variable | Arms (output time stamp, duration) | Finding |
|---|---|---|---|---|
| 1 | `krea2_turbo_edit` 1024², 8 steps, seed 12345 | negative "red" + NAG | control (10h34m46s, 18 s) · NAG 1.0 (10h34m57s, 10 s) · NAG 1.25 (10h35m13s, 17 s) · NAG 1.5 (10h35m27s, 13 s) | 1.0 identical to control; 1.25/1.5 change framing slightly; tomato red in all |
| 2 | same | negative "green stem, green leaves, calyx" | NAG 1.0 (10h37m23s, 11 s) · NAG 1.5 (10h37m38s, 15 s) | 1.5 shrinks stem and leaves; doesn't remove them |
| 3 | `krea2_turbo_edit` 1280×720, 8 steps, seed 4242 | duck sentence position, text-only | token 25 (10h35m40s, 12.5 s) · token 678 (10h35m52s, 12 s) | front: duck present; end: absent; cut between tokens 502 and 516 |
| 4 | same, `KI` reference = output of #3 end arm | long prompt with reference | long (10h36m53s, 19.6 s) · short control (10h37m11s, 18.4 s) | tokens 560–592 rendered (cash register, "CASH ONLY"); 643–697 not |
| 5 | `qwen_image_21_turbo_7B` 1024², 8 steps, seed 12345 | negative "red" at CFG | control CFG 1 (10h38m15s, 13 s) · neg CFG 1 (10h38m22s, 7 s) · neg CFG 2 (10h38m33s, 11 s) | CFG 1 pair pixel-identical → negative discarded |
| 6 | `qwen_image_21_7B` 1280×720, 40 steps, seed 777, INT8 KV | CFG | 5 (10h39m05s, 30.5 s incl. load) · 4 (10h39m31s, 26.4 s) · 1 (10h39m47s, 16.2 s) | 5 ≈ 4; 1 worse (garbled labels, flatter) |
| 7 | `flux3_klein_nvfp4` 1280×720, seed 777 | steps | warm-up (10h40m31s) · 16 (10h40m39s, 7.8 s) · 30 (10h40m50s, 11.1 s) · 45 (10h41m05s, 14.3 s) | no visible gain past 16; +42% / +83% time |
| 8 | `z_image` (Turbo) | negative "red", 1024², 8 steps, seed 12345 | control (10h52m42s, 12.5 s incl. load) · neg (10h52m49s, 7 s) | identical → negative discarded |
| 9 | same, 1280×720, seed 777 | steps | 8 (10h52m56s, 7 s) · 30 (10h53m13s, 16.6 s) | no gain; speckle artefacts at 30 |
| 10 | same, 8 steps, seed 4242 | duck sentence position | token 25 (10h53m20s, 7.4 s) · token 678 (10h53m28s, 7.4 s) | front: present; end: absent |
| 11 | `flux2_klein_9b` 1280×720, seed 777 | steps | warm-up (10h53m41s) · 4 (10h53m47s, 6.4 s) · 30 (10h54m04s, 16.4 s) | **30 worse**: over-saturated, labels degraded |
| 12 | same, 4 steps, seed 4242 | duck sentence position | token 25 (10h54m10s, 6.4 s) · token 678 (10h54m17s, 6.6 s) | front: present; end: absent |
| 13 | `flux2_klein_base_9b` 1024², 30 steps, CFG 4, seed 12345 | negative "red" | control (10h54m50s, 33.8 s incl. load) · neg (10h55m20s, 29 s) | **strong effect**: tomato turned orange-yellow |
| 14 | `minimax_h3_image` 1280×720 | steps; long prompt | 6, seed 777 (10h56m04s, 33.9 s incl. load) · 706-token duck prompt at 6, seed 4242 (10h56m27s, 23.5 s) · 30, seed 777 (10h57m02s, 36.5 s) | every late detail including the duck rendered; 30 steps no gain, +55% |
| 15 | **Bake-off** (11:35–11:46): Appendix A prompt, recipe steps and CFG, 1280×720, seeds 777 and 2024 | model | Krea 2 Turbo Edit (11h35m40s, 11h35m50s; 10–19 s) · Krea 2 RAW (11h36m51s, 11h37m50s; 58–64 s) · Qwen 2.1 Turbo (11h38m04s, 11h38m10s; 6–13 s) · Qwen 2.1 seed 2024 (11h38m42s, 34 s) · FLUX 3 Klein seed 2024 (11h38m54s, 10.5 s) · FLUX.2 Klein 9B seed 2024 (11h39m05s, 11.5 s) · FLUX.2 Klein Base (11h39m35s, 11h40m02s; 26–30 s) · Z-Image seed 2024 (11h40m13s, 11.5 s) · H3 720p seed 2024 (11h40m45s, 33.5 s). Seed-777 renders for Qwen 2.1, FLUX 3, FLUX.2 Klein, Z-Image and H3 720p come from rounds 1–2 | scores in §7 |
| 16 | Native sizes | resolution | H3 5472×3072 seed 777 (11h41m25s, 39.5 s; 4.7 MB) · seed 2024 (11h43m33s, 40 s) · Qwen 2.1 2752×1536 seed 777 (11h46m04s, 151 s) | H3 16 MP ≈ 8.5 / 10 in 40 s; Qwen 2K near-perfect in 151 s |
| 17 | **Reference bake-off, round A** (`npm run image:ab -- reference`): Appendix A, `KI` [carried frame = row 15 Krea seed 777, stand-in photo], seed 777 | model | Qwen 2.1 (15h57m32s, 38.7 s, 1280×704) · H3 5472×3072 (15h59m13s, 100.5 s, 5472×3072) · Krea 2 Turbo Edit (15h59m40s, 26.8 s, 1280×720) · FLUX 3 Klein (16h00m00s, 19.9 s, 1280×720) · FLUX.2 Klein 9B (16h00m16s, 15.6 s, 1280×720) | every model kept the frame and the text's Maya; small fixes only (§7.1) |
| 18 | **Native** (`npm run image:ab -- native`), seed 777 | resolution | H3 5472×3072 (16h12m26s, 51.9 s) · Qwen 2.1 2752×1536 (16h14m56s, 149.5 s) · Krea 2 Turbo Edit 2048×1152 (16h15m20s, 23.6 s) · FLUX 3 Klein 2048×1152 (16h15m38s, 17.5 s); each came back at the size asked | H3 8.5, Qwen 9.0, Krea 8.0, FLUX 3 9.0 (§7.1) |
| 19 | Fresh 1280×720 comparisons (`bakeoff --seed 777`, four models) | model | Krea 2 Turbo Edit (16h19m11s, 15.3 s, 1280×720) · Qwen 2.1 (16h19m44s, 33.5 s, 1280×704) · FLUX 3 Klein (16h19m56s, 11.4 s, 1280×720) · H3 (16h20m28s, 32.5 s, 1280×704) | Krea 7.0, Qwen 9.0, FLUX 3 7.0, H3 7.0 |
| 20 | Reference round B: Maya described as the photo shows her, `KI` (temporary script over the harness registry) | model | Qwen 2.1 (16h24m25s, 41.1 s, 1280×704) · H3 5472×3072 (16h26m06s, 100.8 s) · Krea 2 Turbo Edit (16h26m33s, 26.1 s) · FLUX 3 Klein (16h26m52s, 19.8 s) · FLUX.2 Klein 9B (16h27m07s, 14.8 s) | H3 identity 4/5, FLUX.2 3/5; Qwen, Krea, FLUX 3 returned the frame |
| 21 | Round B as StoryForge sends these models (`IV`: carried frame as control image, photo as reference) | path | Qwen 2.1 (16h30m58s, 40.0 s, 1280×704) · FLUX.2 Klein 9B (16h31m11s, 12.8 s, 1280×720) | Qwen still returned the frame (labels fixed); FLUX.2 as with `KI` |
| 22 | Reference round C: photo only (`I`), matched description, no carried frame | model | Qwen 2.1 (16h34m59s, 36.8 s, 1280×704) · H3 5472×3072 (16h36m23s, 84.2 s) · Krea 2 Turbo Edit (16h36m45s, 21.3 s) · FLUX 3 Klein (16h37m00s, 15.7 s) · FLUX.2 Klein 9B (16h37m13s, 13.0 s) | likeness 2.5–3.5 everywhere, mostly from the text |
| 23 | Native, second seed and warm timing | resolution | Krea 2 Turbo Edit 2048×1152 seed 2024 (16h40m49s, 23.7 s) · FLUX 3 Klein 2048×1152 seed 2024 (16h41m07s, 17.6 s) · FLUX 3 Klein 2048×1152 seed 777, warm (16h44m33s, **13.9 s**) · FLUX 3 Klein 1280×720 seed 2024, warm (16h44m42s, **7.5 s**) | Krea 8.5 vs 7.0 (row 15, 11h35m50s); FLUX 3 9.0 vs 7.25 (row 15, 11h38m54s) |
| 24 | Face swap (Q9 gate, SPEC-014 M5): H3 frame `16h12m26s` (5472×3072) vs its `video-4mp` copy (2732×1534), Tracey, StoryForge's own `swapFace` | input size | Qwen Edit Plus2: warm-up 4 MP (17h15m42s, 35.1 s) · 16.8 MP (17h16m04s, **19.2 s**) · 4 MP (17h16m23s, **19.3 s**) · Krea 2 Turbo Edit: warm-up 4 MP (17h16m59s, 36.6 s) · 16.8 MP (17h17m31s, **33.4 s**) · 4 MP (17h18m04s, **30.5 s**) | input size costs nothing; every output 1360×768, since the job runs at WanGP's default 1024×1024 area |
| 25 | Face swap asked for a larger output (`resolution` forced) on the 16.8 MP frame | output size | Krea 2 Turbo Edit 2720×1536 (17h21m10s, **140.5 s**, came back 2720×1536) · Krea 5472×3072 refused (limit 4.19 MP) · Qwen Edit default (17h21m37s, 24.9 s, 1360×768) · Qwen 2720×1536 and 5472×3072 refused (limit 2.09 MP) | no engine returns 16 MP; Krea at 4 MP costs about 4× |
| 26 | `reference` seed 2024, Appendix A as written (Step 8) | model | Qwen 2.1 (17h39m56s, 40.6 s, 1280×704) · H3 5472×3072 (17h41m33s, 97.6 s) · Krea 2 Turbo Edit (17h42m01s, 26.7 s) · FLUX 3 Klein (17h42m21s, 19.7 s) · FLUX.2 Klein 9B (17h42m36s, 14.8 s) | identity 0 for all, as row 19 |
| 27 | `reference` seed 2024, `--prompt-file` = Step 6's matched description | model | Qwen 2.1 (17h52m03s, 35.5 s) · H3 (17h53m40s, 97.5 s, 5472×3072) · Krea (17h54m08s, 26.8 s) · FLUX 3 (17h54m27s, 19.7 s) · FLUX.2 (17h54m42s, 14.7 s) | H3 4, FLUX.2 3, others 0: row 20 repeated |
| 28 | `handoff`, Beach Walk scene 2 edit prompt, carried frame `2026-11-23-13h12m18s`, TLBr3f photo; seeds 777 and 2024 | model | s777: H3 (17h44m22s, 104.6 s) · FLUX 3 2048×1152 (17h45m10s, 48.7 s) · Krea (17h45m34s, 23.0 s) · FLUX.2 `IV` (17h45m48s, 13.8 s) · Qwen `IV` (17h46m27s, 38.6 s, 1280×704) · s2024: H3 (17h48m05s, 99.5 s) · FLUX 3 (17h48m53s, 47.8 s) · Krea (17h49m17s, 22.8 s) · FLUX.2 (17h49m31s, 14.6 s) · Qwen (17h50m10s, 39.6 s) | §7.2 table; every time includes a model switch |
| 29 | `handoff` warm timing, one model at a time, seeds 31 and 32 | model | FLUX 3 (17h55m29s, 44.7 s with load; 17h56m10s, **41.6 s** warm) · H3 (17h58m10s, 117.8 s with load; 17h59m36s, **85.4 s** warm) | FLUX 3 3.0–4.0, H3 2.5–4.25 |
| 30 | `handoff --legend --subject TLBr3f` (SPEC-015 L2), row 28's inputs, seeds 777 and 2024 | legend (base → +legend) | s777: H3 (19h56m34s 88.5 s → 19h58m13s 98.7 s) · FLUX 3 (19h59m02s → 19h59m44s) · Krea (20h00m07s → 20h00m28s) · FLUX.2 `IV` (20h00m43s → 20h00m55s) · Qwen `IV` (20h01m34s → 20h02m11s) · s2024: H3 (20h03m51s → 20h05m29s) · FLUX 3 (20h06m17s → 20h06m59s) · Krea (20h07m23s → 20h07m45s) · FLUX.2 (20h08m00s → 20h08m10s) · Qwen (20h08m49s → 20h09m25s) | base arms reproduce row 28; H3 +0.375, FLUX.2 −0.625 (wider frame), others 0 (§7.3) |
| 31 | `reference --legend` first attempt, `--photo` given as a relative path | — | 20 error rows, nothing rendered: WanGP resolved the path under its outputs folder | pass absolute paths to the harness |
| 32 | `reference --legend --subject Maya` (SPEC-015 L2), row 27's matched description, seeds 777 and 2024 | legend (base → +legend) | s777: Qwen (20h10m33s → 20h11m09s) · H3 (20h12m49s → 20h14m27s) · Krea (20h14m54s → 20h15m17s) · FLUX 3 (20h15m37s → 20h15m52s) · FLUX.2 (20h16m06s → 20h16m18s) · s2024: Qwen (20h16m56s → 20h17m34s) · H3 (20h19m12s → 20h20m48s) · Krea (20h21m15s → 20h21m38s) · FLUX 3 (20h21m58s → 20h22m12s) · FLUX.2 (20h22m27s → 20h22m38s) | base arms reproduce rows 20 and 27; identity unchanged on every model (H3 4, FLUX.2 3, others 0) |
| 33 | `profiles` (SPEC-016 P2), Appendix A, seeds 777 and 2024, 1280×720 and Native; FLUX 3 Klein Base left out (not installed) | accelerator profile vs recipe | Qwen 2.1 s777 21h03m18s–21h08m18s, s2024 21h12m27s–21h16m40s (recipe, Pruna 5/8, Viggle 4/v0.2/v0.2.1, each at both sizes) · Qwen 2.1 Turbo 21h08m31s, 21h08m52s, 21h16m51s, 21h17m10s · H3 s777 21h09m25s–21h11m38s, s2024 21h17m43s–21h19m25s (recipe, pDMD 2/4) · tomato pair 21h11m54s/21h12m00s, 21h19m41s/21h19m47s | Viggle Turbo v0.2.1 9.0 at both sizes, 8× faster at Native; Pruna 8 (WanGP's pick) 7.5–8.0; H3 pDMD 4 = recipe at Native (1.3×), pDMD 2 mesh artifact; negative at CFG 1 inert (§7.4) |
| 34 | `token-boundary` (SPEC-017 E2), text-only, 1280×720, recipe steps, seeds 777 and 2024 | duck sentence at tokens 455–484 vs 530–559 of 578 | s777: Krea (22h20m57s 17.4 s, 22h21m15s 13.6 s) · FLUX.2 Klein (22h21m28s, 22h21m40s) · Z-Image (22h21m46s, 22h21m58s); s2024: Krea (22h22m05s, 22h22m22s) · FLUX.2 Klein (22h22m36s, 22h22m46s) · Z-Image (22h22m53s, 22h23m03s) | **All 12 as predicted.** Duck present and unmistakable in every duck-ends-495 render, absent from every duck-starts-515 render. In duck-starts-515 the rolled posters (tokens 502–503) appear on Krea 2 and Z-Image (both seeds) and as framed posters on FLUX.2 Klein seed 777, while the glass jars (510–512) and globe (521) never do. So each cut falls between tokens 503 and 510, consistent with 507 (Krea 2) and 509 (FLUX.2 Klein, Z-Image). §4.6 |

**Installed image models** (exact expected weight filenames checked in `D:\ckpts` and `app\ckpts`; WanGP needs only one quantisation of each):
- **Tested:** Krea 2 Turbo and RAW (and the Turbo edit variants built on them), Qwen Image 2.1 standard and Turbo, FLUX 3 Klein NVFP4, Z-Image Turbo, FLUX.2 Klein 9B and Base 9B, MiniMax H3 Image.
- **Installed but not tested:** FLUX.2 Klein 4B and 9B-KV (same family as the tested 9B), TwinFlow Z-Image and the two Nunchaku Z-Image builds (StoryForge already keeps their step counts via the "turbo" name rule), and Fibo 2.0 Dev / Edit Turbo (StoryForge's Fibo step and CFG handling already matches WanGP).
- **Not installed:** FLUX 3 Klein Base, H3 Image Pruned, HiDream O1, Ming, Ideogram 4. Their rows rely on the live definition and default probe plus source reading. P-H3 Image reuses the H3 FL2VA Pruned weights and wasn't checked; its VAE and tokenizer are present.

Render-history method: read the WanGP settings JSON from the EXIF UserComment of every keyframe referenced by `attempts` in `projects/*/project.json`, and counted tokens with `D:\ckpts\Qwen3-VL-4B-Instruct\tokenizer.json`.

---

## 11. Evidence index

**StoryForgeAI**
- Step resolution: [lib/wangp/steps.ts](../../lib/wangp/steps.ts) (lines 23, 68) · [lib/services/wangp-service.ts](../../lib/services/wangp-service.ts) (`stepsFor` line 902; image manifest line 1139; guidance line 1279) · [lib/wangp/resolution.ts](../../lib/wangp/resolution.ts) (lines 24, 121) · [lib/config.ts](../../lib/config.ts) (line 151)
- Manifest: [lib/wangp/settings.ts](../../lib/wangp/settings.ts) (lines 288, 322, 325)
- Qwen 2.1 CFG: [lib/wangp/qwen21.ts](../../lib/wangp/qwen21.ts) (lines 19–37)
- Negative routing: [lib/wangp/family.ts](../../lib/wangp/family.ts) (lines 121, 145, 151) · [lib/services/wangp-service.ts](../../lib/services/wangp-service.ts) (`routeNegative` line 197; `declaresNegativePrompt` line 250)
- Prompt budget: [lib/agents/media-prompt-spec.ts](../../lib/agents/media-prompt-spec.ts) (lines 324, 331, 335, 348) · [lib/schemas/prompt-budget-settings.ts](../../lib/schemas/prompt-budget-settings.ts) · [lib/agents/prompt-validation.ts](../../lib/agents/prompt-validation.ts) (line 98)
- Schema normalisation: [lib/wangp/mcp/normalize.ts](../../lib/wangp/mcp/normalize.ts) (line 420) · [lib/wangp/live-client.ts](../../lib/wangp/live-client.ts) (lines 466–515)
- Settings UI and persistence: [components/settings/project-settings.tsx](../../components/settings/project-settings.tsx) (lines 458, 859) · [lib/services/project-service.ts](../../lib/services/project-service.ts) (lines 163, 294)
- Router preference: [lib/wangp/model-router.ts](../../lib/wangp/model-router.ts) (line 187)

**Wan2GP 21.33** (`C:\pinokio\api\wan.git\app`)
- Pristine defaults: `shared/mcp/server.py:1940-1943,1876-1887`, `shared/api.py:690-697`, `wgp.py:3674-3696`. Missing fields filled from factory settings: `wgp.py:10077-10082`.
- Shipped recipes: `defaults/*.json`. Weights on this machine: `D:\ckpts` (`checkpoints_paths` in `wgp_config.json`).
- Capability flags: `models/krea2/krea2_handler.py:33-70,196-198` · `models/flux3/flux3_handler.py:53-62` · `models/qwen21/qwen21_handler.py:135-137,217-221` · `models/fibo2/fibo2_handler.py:36-64` · `models/flux/flux_handler.py:88-100`
- Guidance conventions: `models/krea2/krea2_main.py:343-360` · `models/qwen21/pipeline.py:272-275`
- Encoder limits: §4.1 table.

---

## 12. How to kick off the work

### 12.1 Order of work

| Step | What | Depends on | User-visible? (release-log bump) |
|---:|---|---|---|
| 0 | ✅ **Done 2026-12-21:** your answers are recorded in the **Your choice** column of §9. | — | — |
| A | ✅ **Done 2026-12-21:** build spec **SPEC-014** written; its open questions settled (SPEC-014 §18) | Step 0 | No (local, gitignored) |
| 1 | **Phase 1:** capability profile (foundation) | A | No: data only, nothing consumes it yet |
| 2 | **Phase 2:** steps follow the model; per-model overrides | 1 | Yes |
| 3 | **Phase 4:** negatives and CFG from effective guidance | 1 | Yes |
| 4 | **Phase 3:** per-model prompt ceilings; stale-prompt flag | 1 | Yes |
| 5 | **Phase 5a:** evaluation harness script ✅ (`b1a38a3`) | — (can run in parallel) | Developer tooling; rides with the next user-visible release row (SPEC-014 Q8) |
| 6 | **Phase 5b:** reference-image bake-off (GPU idle) ✅ 2026-12-21 (§7.1) | 5 | No (updates this report) |
| 7 | **Phase 7:** Native keyframe size + downscaled copies | 1, 2 | Yes |
| 8 | **D7:** change the default image model, if the bake-off supports it *(done: FLUX 3 Klein at Native, 3.46, §7.2)* | 6 (and 7 if H3 wins) | Yes |
| 9 | Remove the legacy single `imageSteps` fallback *(done: 3.47, `02c03d5`; folded under the pin as a record loads, unpinned dropped and logged)* | one release after 2 | Yes |
| 10 | Follow-up specs: reference legend, image accelerator profiles, exact token counting | 7 | No (local, gitignored) |

Phase 6 (documentation) is part of every phase, not a step of its own. Run each step in a **new chat** with its prompt from **SPEC-014 Appendix A**. Each build chat self-reviews, commits (no push), ticks §8 below, then revises the prompts for the steps still to come. An independent review in a fresh chat (SPEC-014 Appendix A, Review prompt) is recommended before pushing.

### 12.2 Ground rules

> The maintained copy of these rules is **SPEC-014 Appendix A.2**, which corrects rule 4 (`duplicateProject` spreads the project, so only new record-level fields need adding to its field list) and adds the Q1 server-version rule. Where the two differ, the spec wins.

1. **Source of truth:** `image-current-state.md` (this file) and, once written, `docs/build-specs/SPEC-014-image-model-alignment.md`. If the code contradicts either, stop and report the contradiction instead of guessing.
2. **Decisions:** use §9's **Your choice** column; where it's blank, use the recommendation.
3. **Scope:** change only what the phase lists. Keep the MCP v1 fallback working. Don't change video behaviour unless the phase says so: `routeNegative` and `RESOLUTION_PRESETS` are shared with the video path.
4. **Stored data:** keep stored-record schemas structural (no `.max()` or semantic limits that would make a saved project fail to load). New render-only project fields go in `RENDER_ONLY_PROJECT_FIELDS` ([creative-context.ts](../../lib/agents/creative-context.ts)) and in `duplicateProject`'s field-by-field copy ([project-service.ts](../../lib/services/project-service.ts)).
5. **Tests:** add focused tests for the new behaviour only, in existing test files where they fit. Run `npx vitest run`, `npm run typecheck` and `npm run lint`, and expect all three clean.
6. **Never run `npm run build` while a generation is running.** Check first with `Get-CimInstance Win32_Process -Filter "Name='node.exe'"`. Only submit WanGP renders if nothing has rendered in `C:\pinokio\api\wan.git\app\outputs` in the last few minutes.
7. **Release log** (repository rule, for user-visible phases): bump the version by 0.01; add the same row to the top of the README update log (keep five rows) and of CHANGELOG.md; update `APP_VERSION` in `lib/version.ts`; sweep the README for anything the change made untrue.
8. **Public text stays G-rated:** README, CHANGELOG, commit messages and any GitHub text.
9. **Commit** when all checks pass, with the Copilot co-author trailer. **Ask before pushing.**
10. **Finish** by ticking the phase off in §8 of this report, with the version it shipped in.

### 12.3 Prompts and 12.4 Review prompt

Moved to **SPEC-014 Appendix A** (`docs/build-specs/SPEC-014-image-model-alignment.md`) on 2026-12-21. It is the only maintained copy: it carries one prompt per step (1–10), the review prompt, the closing steps, and a revision log, and each build chat revises the prompts for the steps still to come before it finishes.

---

## Appendix A — test prompt (359 words, 481 Qwen3-VL tokens)

> Medium wide shot, eye level at 1.6 metres, 35mm lens, three-quarter front angle. Inside a narrow second-hand bookshop on a rainy afternoon, Maya, a woman in her early thirties, stands on a short wooden step ladder on the left of the frame, reaching up with her right hand to pull a faded green hardback from the top shelf while her left hand grips the ladder rail. Below her on the right, Daniel, a man in his late fifties, holds an open cardboard box of paperbacks against his chest and looks up at her with a patient half smile. Exactly two people are in the frame. The shelves run floor to ceiling on both sides, packed with mismatched spines in ochre, oxblood and faded navy, with handwritten paper labels tucked under the shelf edges reading "POETRY" and "TRAVEL". A brass reading lamp on a cluttered counter in the background casts a warm pool of light across a stack of folded maps, while cool grey daylight from a rain-streaked front window on the right lays soft highlights along Daniel's shoulder and the edge of the box. Dust motes drift in the window light. The wooden floorboards are worn pale along the centre aisle. Maya wears a mustard yellow knitted cardigan over a white collared shirt, dark green corduroy trousers and brown leather ankle boots; her dark curly hair is tied up with a pencil pushed through the knot. Daniel wears a charcoal wool waistcoat over a pale blue shirt with rolled sleeves, grey flannel trousers and round tortoiseshell glasses; his short grey beard is neatly trimmed. Natural film photograph, gentle grain, muted warm palette with cool window accents, shallow depth of field keeping both faces sharp. Maya: woman, early thirties, olive skin, dark brown curly shoulder-length hair, brown eyes, slim build, average height. Daniel: man, late fifties, fair skin with ruddy cheeks, short grey hair and short grey beard, blue eyes behind round tortoiseshell glasses, stocky build. Wardrobe, Maya: mustard yellow knitted cardigan, white collared shirt, dark green corduroy trousers, brown leather ankle boots. Wardrobe, Daniel: charcoal wool waistcoat, pale blue shirt with rolled sleeves, grey flannel trousers, black leather shoes.

The long-prompt variant appends a 140-word paragraph of extra shop details (jars of fountain pens, a globe, a radiator and scarf, a cash register with a "CASH ONLY" sign, timber beams, a post box and bicycle outside, a sleeping tabby cat), then the sentence: *"On the floorboards in the immediate foreground, centred in the frame, a large bright yellow rubber duck sits alone, glossy and unmistakable."*
