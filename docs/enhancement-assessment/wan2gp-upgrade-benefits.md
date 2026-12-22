# Wan2GP upgrade: what v19.292 → v20.21 would give StoryForge

*First assessed 2026-11-24; **revised 2026-11-27** against upstream `main` at `f1fcb1e1`.
Installed: WanGP **v19.291** (commit `c8d47da2`, `C:\pinokio\api\wan.git\app`), unchanged since the
first assessment. Latest upstream: **v20.21** (24 Nov 2026, plus fixes to 27 Nov). Pinokio launcher
installed at `8ed1410` (29 Oct); upstream launcher at `3289af8` (23 Nov).
Machine: RTX 5070 Ti 16 GB, driver 610.62, 64 GB RAM, Python 3.11.15, PyTorch 2.10.0+cu130.*

## What changed in this revision

- Upstream moved on from **v20.12 to v20.21**. New: about 2× faster startup, LoRAs kept loaded
  between generations, NVENC hardware video encoding, **Sol3** attention through the new
  **SparseGP** kernels, and Ming Image 0.2 (§2, §3).
- v20.21 **removes about ten Python dependencies** (`rembg`, `onnxruntime-gpu`, `insightface`,
  `facexlib`, `pyannote.audio`, `sherpa-onnx`, `speechbrain`, `audio-separator`, …) and replaces
  them with WanGP's own PyTorch code. Two paths StoryForge uses by default run on this new code:
  reference-image background removal and FlashVSR upscaling. New section: **Risks** (§10).
- Kernel versions corrected: WGPKernels is now **1.5.1** (the doc said 1.5.0), and **SparseGP
  1.2.0** replaces SpargeAttn. Triton 3.6+ was listed as an install step but is **already met**
  locally (3.7.1). New section: **What to install** (§9), checked against the local venv.
- Smart Inputs Chunker defaults to Auto only on fresh installs. On an upgraded install, WanGP's
  config migration turns the old *Attention Head Split* value into the chunker setting, and
  this machine's `0` became **Off**, so it must be set to Auto by hand (§1).

## Bottom line

- **StoryForge's integration contract still holds through v20.21.** Checked against upstream
  code: the MCP tools StoryForge calls (`wangp_models`, `wangp_model`, `wangp_generate`,
  `wangp_session`, `wangp_io`, `wangp_get_job`, `wangp_cancel_job`, …), the launch flags used by
  [Wan2GP-MCP-Launcher.ps1](../../wan2gp-mcp-launcher/Wan2GP-MCP-Launcher.ps1) (`--mcp`,
  `--mcp-transport`, `--mcp-host`, `--mcp-port`, `--mcp-allow-read-file-system`), and the job
  settings (`image_refs`, `audio_guide`, `video_prompt_type`, `audio_prompt_type`,
  `spatial_upsampling`, `sliding_window_size`, `remove_background_images_ref`, LoRAs). The v20.21
  MCP changes only improve validation error messages: a wrong call now returns the action's
  contract with the error. Valid calls behave as before.
- **The upgrade is bigger than it was three days ago.** Besides the dependency swap, H3's
  transformer, pipeline and attention code changed again after v20.12 (world models, packed GGUF
  step heads, Sol attention moved into a shared kernel). None of this targets Ref2VA + LoRA, but
  it is a large diff. **Re-render one known-good scene and compare before resuming batches.**
- **The biggest gains still need no StoryForge code:** H3 VRAM use is much lower (Smart Inputs
  Chunker on Auto — upgraded installs must switch it from Off — and automatic VAE tiling),
  SageGP gives the RTX 5070 Ti faster or more precise
  attention, and v20.21 shortens the gap between scenes: StoryForge runs the same MysticXXX +
  pika flex LoRAs on every scene, and these now stay loaded instead of reloading each time.
- **New capabilities worth building on are unchanged:** ZONOS3 voice samples (§4), BFS
  Character Swap identity repair (§5), pi-H3 fast drafts (§6). The cheapest win of all needs no
  upgrade: `check_lip_sync` (§8).
- **Pinokio's *Update* alone does not install the new attention kernels.** It installs WanGP
  v20.21 and its requirements, but it still installs the old SageAttention and SpargeAttn plus
  WGPKernels 1.5.0. SageGP, SparseGP and WGPKernels 1.5.1 are a manual step (§9), and **a later
  Pinokio Update undoes it** (§10).

## What changed after v19.291

| Version | Change | Relevant to StoryForge? |
| --- | --- | --- |
| 19.292 | Low-RAM **Continue Video & Late Post Processing** (upscalers, RIFE/DLSS interpolation, film grain on long videos without loading them whole) | Low — clips are ≤ 20 s |
| 20.00 | **Smart Inputs Chunker** (replaces Attention Head Splitter): H3 1080p 15 s in 8 GB, ≤ 2 % slower. Auto by default on fresh installs; **upgrades inherit Off** | **High** — config only |
| 20.00 | **VAE tiling Auto**: largest tile that fits, no tiling when the frame fits; needs WGPKernels 1.5.0+ | **High** — config only |
| 20.00 | **Infinite Sliding Windows** (no 3,000-frame limit, constant RAM) | Low |
| 20.00 | **H3 Ref2VA Aligned Guide** (`video_prompt_type` `VU2`) and **BFS Character Swap v1.1** preset | **Medium–high** — new feature |
| 20.00 | **ZONOS3 Mini** TTS: 43 languages, 27 voices, cloning from a short clip, emotion cues, ≤ 3 speakers | **Medium–high** — new feature |
| 20.00 | **LongCat Avatar 1.6** talking heads (1–2 people, minutes long) | Low |
| 20.00 | **Native background remover** (U²-Net / BiRefNet / Bria RMBG-2.0, PyTorch instead of `rembg` ONNX); **RMBG 3.0** mattes | **Medium** — default StoryForge path (§7, §10) |
| 20.00 | **Deepy Skills** shared with MCP agents | None |
| 20.12 | **pi-H3 FL2VA 2/4-step** accelerator profiles; **pi-H3 DWD** models (decode-free last step) | Medium — FL2VA only |
| 20.12 | **Extreme Chunker** (H3 1080p 15 s in 5.9 GB, 10–30 % slower; Auto switches to it only when needed) | Medium — automatic |
| 20.12 | **SageGP** attention for RTX 50xx (sage2 gp +8–10 % speed; sage3 gp at twice sage3's precision; adaptive) | **High** — config only |
| 20.12 | **Veda Full Attention Layers** option (fixes white/overexposed flashes on Veda H3 models) | None unless a Veda model is used |
| 20.12 | **Inkling 2 Mini** LLM for Deepy / Prompt Enhancer (~20 GB VRAM) | None — StoryForge plans with its own model |
| 20.12 | Showrunner: shot continuation that drops shared frames, request queueing, upscale on deliver | Ideas only (§8) |
| 20.21 | **About 2× faster WanGP startup** | **Medium** — StoryForge's scheduler restarts WanGP |
| 20.21 | **Unchanged LoRAs stay loaded in RAM** between generations (Auto: only while ≥ 10 % of RAM is free) | **Medium–high** — automatic |
| 20.21 | **NVENC hardware h264/h265 encoding** of outputs (default Auto = on when available) | Medium — faster saves; different encoder |
| 20.21 | **Background video save** (next generation starts while the previous video is still encoding) | Leave off (default) — see §10 |
| 20.21 | **Sol3** attention via **SparseGP** (10–20 % faster; H3 output changes more than Wan's at the same seed) | Medium — test before adopting |
| 20.21 | **SparseGP** replaces SpargeAttn (also the sparse kernels used by **FlashVSR**) | Medium — StoryForge's default upscaler |
| 20.21 | Dependency removal: background removal, face analysis, speaker diarization and vocal separation now native PyTorch | Risk item (§10) |
| 20.21 | Triton cache and Gradio cache purge buttons | Low — maintenance |
| 20.21 | **Ming Image 0.2** (plain-language and JSON prompts), **SenseNova u1.6** infographics | Low — could be compared with Qwen for keyframes |
| 20.21 | Inkling 2 Mini up to 50 % faster; Qwen3.8 27B Bonsai 2.5 for Deepy | None |
| post-20.12 | Interactive **Worlds** (Hy-Nomas, EVOKE, H3 world models) | None |

## Detailed assessment

### 1. Memory and speed: chunkers, VAE tiling, SageGP — **recommended, almost no setup**

**What it gives StoryForge.** H3 is StoryForge's main video model and the most memory-hungry step
of a batch. With chunking on **Auto**, WanGP splits inputs only when VRAM would otherwise run out
(≤ 2 % slower), and falls back to the Extreme Chunker only when that is not enough. VAE tiling on
**Auto** picks the largest tile that fits; for H3 (fixed 256-px tiles) it decides how many tiles
decode at once. SageGP on an RTX 5070 Ti offers `sage2 gp` (about 8–10 % faster at SageAttention
2 precision, recommended), `sage3 gp` (sage3 speed at about half its error) or `sage 2/3
adaptative gp`. **Use Precise Attention for the First Denoising Step and First Block** is on by
default and keeps composition close to the precise result. Even on GPUs where it gives no speed
gain, SageGP contains kernels the Extreme Chunker uses.

**Effect on StoryForge.** Long batches are less likely to fail part-way through with
out-of-memory errors, renders get somewhat faster, and 20-second H3 windows at higher resolutions
become practical on 16 GB. StoryForge renders some jobs at a lower resolution and then upscales
them (`config.media.videoSpatialUpsampling`, default `flashvsr2`, used in
[wangp-service.ts](../../lib/services/wangp-service.ts) around line 798). After the upgrade, test
whether native 720p/1080p H3 now fits and looks better than rendering low and upscaling.

**What to do.** Set *Configuration > Performance > Smart Inputs Chunker = Auto*. Fresh installs
default to Auto, but upgraded ones inherit the old *Attention Head Split* value
(`shared/utils/wgp_config_migration.py`), and this install's `attention_head_split: 0` became
`inputs_chunker: "off"`. Choose **sage2 gp** in *Configuration > Performance > Attention Type*
(saved as `attention_mode: "sage2"`, which WanGP shows as sage2 gp once SageGP is installed).
*VAE Tiling* `0` already means Auto. Needs **WGPKernels 1.5.1** and
**SageGP 1.0.2** (§9); Triton 3.6+ is already installed.

### 2. v20.21: shorter gaps between scenes — **free once upgraded**

- **LoRAs stay loaded.** Every StoryForge H3 scene uses the same LoRA stack (MysticXXX 0.9 +
  pika flex), so WanGP no longer unloads and reloads it between scenes. With `keep_loras_loaded`
  on **Auto**, it keeps them only while at least 10 % of RAM (≈ 6.4 GB here) is free, so it backs
  off by itself under memory pressure.
- **Faster startup.** StoryForge's scheduler can restart WanGP between batches
  ([wangp-restart-service.ts](../../lib/services/wangp-restart-service.ts), timeout 240 s). A launch
  that is about twice as fast shortens every restart and makes a timeout less likely.
- **NVENC encoding.** Output videos are encoded on the GPU's hardware encoder instead of `libx264`
  when available (the local codec, `libx264_8`, maps to `h264_nvenc` at `-cq 10`). Saving is
  faster. StoryForge's assembler re-encodes every clip through an ffmpeg filter graph
  ([ffmpeg.ts](../../lib/media/ffmpeg.ts)), so mixing old x264 clips with new NVENC clips in one
  film is safe. If a clip shows banding or softness you did not see before, set
  *Video Hardware Encoding* to off.
- **Background video save** is off by default; keep it off (§10).

### 3. Sol3 attention and SparseGP — **optional, test first**

**What it is.** SparseGP is WanGP's new kernel package. It replaces SpargeAttn (`spas_sage_attn`)
and supplies **Sol3**, a mixed-block attention mode WanGP rates at 10–20 % faster, more at high
resolutions or long videos. It also contains the sparse kernels FlashVSR uses.

**Fit with StoryForge.** FlashVSR is StoryForge's default upscaler, and its attention backend was
rewritten in v20.21. Without SparseGP, WanGP falls back to the old SpargeAttn extension or
bundled Triton kernels, so installing SparseGP is not required but keeps FlashVSR on the intended
path. **Sol3 itself is a quality trade-off:** WanGP's own guide says "the same seed can give
visibly different results from Sage2", and **MiniMax H3 changed more than Wan 2.2** in its
comparison. Do not switch batches to Sol3 until an A/B with MysticXXX on a voiced Ref2VA scene
looks right. `sage2 gp` is the safer default.

### 4. ZONOS3 Mini TTS — **recommended as a follow-up to SPEC-012**

**What it is.** A small (1.8 GB), faster-than-real-time TTS model: 27 built-in voices,
voice-design presets (e.g. "Gravelly Old Man", "Soft-spoken Irish Woman", "Movie Trailer"),
emotion cues such as `[happy]` or `[whisper]`, voice cloning from a short recording, and
dialogues with up to three speakers. Needs the new `zyphra-textnorm` package, which the
requirements install (§9).

**How StoryForge could use it.**

- **Voice sample generator (low–medium effort, high value).** SPEC-012 voices only characters for
  whom the user uploads a recording. A **Generate voice sample** action in the character library
  could pick a ZONOS3 voice or preset, add a short description, and synthesise a clean 8–12 s
  sample. It would be stored exactly like an uploaded one (`library/character-voices`), so the
  Ref2VA plumbing is unchanged. A character would sound the same in every scene without the user
  having to find a recording. StoryForge already routes audio models
  ([model-router.ts](../../lib/wangp/model-router.ts) detects `produces(model, "audio")`), so this is
  a new job type plus UI, not a new integration.
- **Fixed dialogue audio (research; does not fit current voiced scenes).** Generating each line
  with TTS and making H3 lip-sync to it would make invented speech impossible, because the audio
  would be fixed rather than generated. But H3's "soundtrack kept" mode (`audio_prompt_type`
  `AS`) exists only in **FL2VA**: in **Ref2VA**, `A`/`AB`/`ABD` are *voice references*, which is
  what StoryForge already sends. The MysticXXX LoRA is a Ref2VA LoRA, so this path would mean
  giving it up for those scenes. WanGP's own guidance also warns that in soundtrack mode the
  prompt must not contain the spoken words, and lip sync is not guaranteed. Possible later as an
  opt-in "locked dialogue" mode for FL2VA scenes; not a fix for the Ref2VA narration problem.

Note: v19.291 already has other TTS/voice-clone models (Qwen3 TTS, Index TTS2/2.5, MiniMax H3
Voice Clone, Chatterbox). ZONOS3's advantages are speed, small size, presets and emotion cues.

### 5. H3 Ref2VA Aligned Guide + BFS Character Swap — **worth a prototype**

**What it is.** A new control-video mode for Ref2VA (`video_prompt_type` containing `2`, e.g.
`IVU2`): each frame of the control video guides the matching output frame, on the target's own
time grid, rather than being shown to H3 as a separate `<Video 1>`. The **BFS Character Swap
v1.1** preset uses it with a third-party LoRA (`Alissonerdx/Minimax-H3-ComfyUI`,
`minimax_h3_character_swap_v1.1_ref2va_fro`) to make the *main person* of the control video
become the character in a reference image, keeping the scene, camera, pose, gestures, gaze, lip
movement and expression.

**How StoryForge could use it.** As an **identity repair pass for a finished clip**: when a
scene's video is right except that the character drifted off-model, swap the character back from
their library image instead of re-rolling the whole scene. Today StoryForge's per-character face
swap (SPEC-011, [face-swap-preset.ts](../../lib/wangp/face-swap-preset.ts)) works on the *keyframe
stills* with Qwen Image Edit, before the video exists; this would be the video-level counterpart.

**Caveats.**

- It replaces **one** main subject; multi-character scenes would need one pass per person, if
  that works at all.
- The output is a new Ref2VA generation, so its soundtrack is generated afresh. Because the
  aligned guide is frame-for-frame, StoryForge could put the original clip's audio back onto the
  swapped video with ffmpeg, keeping the approved dialogue and voice. This needs testing.
- The preset prompt is a fixed template with a head-to-toe description, which StoryForge can
  build from the character profile.
- The LoRA comes from a third party, and the preset recommends an 8-step accelerator.
- It costs a full extra render per repaired clip.

### 6. pi-H3 FL2VA 2/4-step profiles and DWD models — **useful for fast drafts**

**What it is.** New FL2VA accelerator profiles (`profiles/minimax_h3_fl2va/pi-H3 FL2VA 2|4
Steps.json`: LoRA `minimax_h3_pi_4step_lora`, 4 steps, Euler, `flow_shift` 12, CFG 1, fixed
`custom_sigmas`) and new **pi-H3 DWD** model types (`minimax_h3_fl2va_pi_dwd_*`) whose last
denoising step outputs the frames, so no VAE decode is needed. The authors call DWD experimental:
it is slightly softer, refuses custom sigmas and VAE upsampling, and disables audio refinement.

**Fit with StoryForge.** Both are **FL2VA only**: WanGP raises an error if DWD is combined with
reference mode. They do not speed up voiced Ref2VA scenes. They suit fast, cheap **previews** of
first-and-last-frame scenes before committing to a full-quality render.

**Effort: medium.** StoryForge overwrites `activated_loras` on every job and infers step counts
from LoRA names ([steps.ts](../../lib/wangp/steps.ts)). A pi-H3 profile only works with its full
recipe, so StoryForge would need a notion of an **accelerator profile**: LoRA, steps, solver,
shift, guidance and sigmas sent together. ([face-swap-preset.ts](../../lib/wangp/face-swap-preset.ts)
already does this for the Qwen Lightning pair.) The DWD variants are separate model types and
would mostly just appear in the model list, but the per-job settings StoryForge sends must
respect their fixed 4-step schedule.

### 7. Low-value or config-only items

- **Low-RAM continuation, late post-processing, infinite sliding windows.** StoryForge renders
  each scene as its own clip of at most 481 frames ([clip-length.ts](../../lib/wangp/clip-length.ts))
  and assembles the film itself with ffmpeg, so the 3,000-frame limit these remove never applies.
  They would matter only if StoryForge sent whole assembled films back to WanGP for upscaling.
- **Background remover choice / RMBG 3.0.** StoryForge removes reference-image backgrounds by
  default (`config.media.removeReferenceBackground`, default `true` →
  `remove_background_images_ref`, and always for the Qwen face swap). Since v20.00 this runs on
  WanGP's own PyTorch remover; the default model is still U²-Net. **BiRefNet General** in
  *Configuration > Extensions > Image Preprocessors* gives cleaner hair and edges for character
  photographs, which may help identity binding. Bria RMBG-2.0 and RMBG-3.0 have non-commercial
  licences; note this if StoryForge output is ever used commercially.
- **Ming Image 0.2.** Claimed to be the best image generator so far. StoryForge's keyframes use
  Qwen Image (and Qwen Image Edit for face swap), so this is only worth a side-by-side on a few
  keyframe prompts.

### 8. Ideas from Showrunner, and items already in v19.291

**From Showrunner (no WanGP dependency):**

- **Drop shared frames on continuation.** When a shot continues the previous one, Showrunner
  removes the shared frames from the new take so the cut does not repeat a moment. Worth checking
  whether StoryForge's continued scenes show a repeated frame or stutter at the join, and
  trimming during assembly if they do.
- **Stale-neighbour warning.** Showrunner flags a connected shot for re-rendering when the take
  it continues from changed. StoryForge could mark a continued scene's approved video as
  outdated when the previous scene's approved video changes.

**Already installed (v19.291) and not yet used by StoryForge:**

- **`wangp_toolbox(action="check_lip_sync")`** (present locally in `shared/mcp/server.py`). Given
  a clip and optionally the voice recording, it reports whether the mouth follows the voice
  (`follows` / `may_not_follow` / `not_measurable`, plus `face_seen` and `voice_present`). This
  is the automatic version of the voice-over narration problem seen when a voiced speaker's face
  was not visible: speech present, mouth not moving. StoryForge could run it after each voiced
  Ref2VA render and put a warning on the attempt ("voice heard but no matching mouth movement —
  possible narration"), so the user finds bad takes without watching every clip. **Best
  value-for-effort item in this report.**
- **H3 Regenerate 2K IC** (6+3 or 8+3 steps, up to 2560×1440, keeps identity, lip sync and the
  original soundtrack): a finishing pass for approved clips, which is better than a generic
  upscaler for H3 output.
- **HyperFlow Ref2VA 8-step** and **DMAD 4/8-step** accelerators. The user currently runs the
  pika flex 6-step accelerator with MysticXXX, so these are alternatives to compare, not gaps.

### 9. What to install

Checked against `C:\pinokio\api\wan.git\app\venv` on 2026-11-27.

| Component | Installed now | Needed for v20.21 features | How it arrives |
| --- | --- | --- | --- |
| WanGP code | v19.291 | v20.21 | Pinokio **Update** (`git pull`) |
| NVIDIA driver | 610.62 | R580+ for CUDA 13 | ✅ already met |
| PyTorch | 2.10.0+cu130 | 2.10 | ✅ unchanged (Pinokio Update reinstalls the same version) |
| Triton (`triton-windows`) | 3.7.1.post27 | 3.6+ for sage3 gp / adaptive | ✅ already met |
| `zyphra-textnorm` | missing | 0.2.0 — ZONOS3 text normalisation | Pinokio Update (requirements; Windows wheel exists) |
| `kaldifst` | 1.8.0 | 1.9.0 | Pinokio Update (requirements and launcher) |
| `pymatting` | 1.1.15 | any — native background remover | ✅ already present (via old `rembg`) |
| GGUF kernels | 1.0.29 | 1.0.30 — Deepy / Prompt Enhancer only | Pinokio Update (launcher) |
| **WGPKernels** | 1.4.2 | **1.5.1** — VAE tiling Auto, faster INT8 | Pinokio installs only 1.5.0 → **manual** |
| **SageGP** | stock SageAttention 2.2.0 | **1.0.2** — sage2/sage3 gp, Extreme Chunker kernels | **manual**; replaces `sageattention` |
| **SparseGP** | SpargeAttn 0.1.0 | **1.2.0** — Sol3, FlashVSR sparse kernels | **manual**; replaces `spas-sage-attn` (optional) |
| `lightx2v_kernel` | 0.0.2 | 0.0.3 | Optional — only for NVFP4 checkpoints |

**Manual step,** after the Pinokio Update finishes and with WanGP stopped. SageGP ships its own
`sageattention` package and SparseGP its own `spas_sage_attn`, so the old ones must go first:

```powershell
$py = "C:\pinokio\api\wan.git\app\venv\Scripts\python.exe"
& $py -m pip uninstall -y sageattention spas-sage-attn
& $py -m pip install --no-deps "https://github.com/deepbeepmeep/SageGP/releases/download/v1.0.2/sagegp-1.0.2+cu130torch2.10.0andhigher-cp310-abi3-win_amd64.whl"
& $py -m pip install --no-deps "https://github.com/deepbeepmeep/SparseGP/releases/download/v1.2.0/sparsegp-1.2.0-py3-none-any.whl"
& $py -m pip install --no-deps "https://github.com/deepbeepmeep/WGPKernels/releases/download/v1.5.1/wgpkernels-1.5.1%2Bcu130-py3-none-win_amd64.whl"
```

`--no-deps` is safe here: the wheels only need `torch` (and `tqdm`), which are already installed;
it stops pip from touching PyTorch. All four URLs were checked and resolve.

**Downloaded on first use** (disk space and a slower first job, not install steps): ZONOS3 Mini
(~1.8 GB), the native background-remover checkpoints (U²-Net bf16, BiRefNet if selected), the
PyTorch face-analysis checkpoints, the BFS Character Swap LoRA, and the pi-H3 LoRA.

**Not needed:** the old `rembg`, `onnxruntime-gpu`, `insightface`, `facexlib`, `pyannote.audio`,
`speechbrain`, `audio-separator` and `sherpa-onnx` packages stay installed (pip does not remove
them) but WanGP no longer imports them. Leave them alone; removing them gains nothing and makes a
rollback harder.

**Use the Pinokio path, not WanGP Manager.** WanGP Manager is upstream's new (experimental)
updater with rollback, but when packages change it builds a **new** Python environment and
switches to it. StoryForge's
[Wan2GP-MCP-Launcher.ps1](../../wan2gp-mcp-launcher/Wan2GP-MCP-Launcher.ps1) always starts
`app\venv\Scripts\python.exe`, so StoryForge would keep launching the old environment with the
new code.

### 10. Risks for this install

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| **Updating mid-batch.** WanGP and StoryForge are normally running (both were on 2026-11-27). Pinokio Update force-reinstalls PyTorch and pulls code under a live server. | High if not checked | Breaks the running batch | Wait until no batch runs and WanGP's queue is empty; stop WanGP first. |
| **A later Pinokio Update overwrites the manual kernels.** Pinokio's `torch.js` reinstalls stock SageAttention 2.2.0, SpargeAttn and WGPKernels 1.5.0 on every Update. Installing them over SageGP/SparseGP leaves two distributions writing the same `sageattention` / `spas_sage_attn` folders. | Certain on next Update | Broken or silently mixed attention kernels | Re-run the §9 manual block after **every** Pinokio Update; then check `pip list` shows `sagegp` and `sparsegp` and no `sageattention` / `spas-sage-attn`. |
| **Output drift on known scenes.** H3 transformer/pipeline code changed again after v20.12; attention moves from SageAttention to SageGP; NVENC replaces x264. | Medium | Same seed and LoRAs no longer give the same take; MysticXXX may behave slightly differently | A/B one known-good Ref2VA scene with the same seed before resuming. Use `sage2 gp`, not Sol3 or sage3 gp, for the first comparison. |
| **Reference cut-outs change.** Background removal moved from `rembg` (ONNX) to WanGP's PyTorch remover (bf16). StoryForge removes backgrounds on every reference image by default and always for the Qwen face swap. | Medium | Slightly different masks → identity binding may shift | Compare a face-swap keyframe and one Ref2VA reference before and after. The first job also downloads new remover checkpoints. |
| **FlashVSR upscaling changes.** Its attention backend was rewritten for SparseGP; StoryForge's default `videoSpatialUpsampling` is `flashvsr2`. | Low–medium | Speed or quality differences on upscaled jobs; falls back to old kernels if SparseGP is absent | Include one upscaled job in the smoke test. |
| **Third-party plugins.** `plugins/ImageSuite-Wan2GP` and `plugins/MediaGen-PromptLib-Wan2GP` are untracked local plugins. | Low | Startup error or broken plugin tab | Checked: every WanGP helper they import (`WAN2GPPlugin`, `acquire_GPU_ressources`, `set_main_generation_running`, `files_locator`, `get_video_frame`, `get_video_info`) still exists; the plugin API changes are additive. |
| **Background video save** (if switched on). The next generation starts while the previous MP4 is still encoding. | Low (off by default) | StoryForge could fetch a clip before it is complete | Leave *Background Video Save* off. |
| **RAM pressure from kept LoRAs.** | Low | Less free RAM between scenes | Auto mode releases LoRAs when free RAM drops under 10 %; set it to off if swapping appears. |
| **No one-click rollback.** | Low | Stuck on a bad version | Record the current commits first (`c8d47da2` for WanGP, `8ed1410` for the launcher). Rollback = `git checkout c8d47da2` in `app`, then `pip install` the old wheels (SageAttention 2.2.0 post4, SpargeAttn 0.1.0 post4, WGPKernels 1.4.2, URLs in the current `torch.js`). |

Not a risk: the git working tree has no tracked local edits (only untracked plugins, LoRA
previews and metadata), so `git pull` fast-forwards cleanly; the new `zyphra-textnorm` and
`kaldifst` 1.9.0 have Windows wheels for Python 3.11, so no compiler is needed.

## Recommendations, in order

1. **Upgrade WanGP once no batch is running** (§9, §10): Pinokio Update, then the manual
   SageGP / SparseGP / WGPKernels 1.5.1 block. Set attention = **sage2 gp** and Smart Inputs
   Chunker = **Auto** (the upgrade migrates it to Off); keep VAE Tiling on Auto and Background
   Video Save off. Re-render one known-good scene with the
   same seed, LoRAs (MysticXXX 0.9 + pika flex) and settings, and compare it with the earlier
   take before resuming batches.
2. **Add a lip-sync check to voiced renders** using `check_lip_sync` (§8). Available on v19.291
   already; small, self-contained, and it catches the narration failure automatically.
3. **Add ZONOS3-generated voice samples** to the character library (§4). Extends SPEC-012 to
   characters without a recording.
4. **Prototype an identity repair pass** with Ref2VA Aligned Guide + BFS Character Swap on one
   drifted clip, putting the original audio back with ffmpeg (§5). Build it only if the result
   holds up.
5. **A/B Sol3 against sage2 gp** on a voiced H3 scene (§3). Adopt it only if the take still looks
   right; the speed gain is real but H3 output changes more than Wan's.
6. **Add accelerator profiles** to StoryForge, then offer pi-H3 4-step as a **draft quality**
   option for FL2VA scenes (§6).
7. Skip for now: LongCat Avatar, Inkling 2 Mini, infinite sliding windows, Deepy Skills, Veda
   options, Worlds. Ming Image 0.2 only if keyframe quality becomes a problem.

## Upgrade checklist

- [ ] No StoryForge batch or WanGP job is running (`Get-CimInstance Win32_Process -Filter
      "Name='node.exe'"`, WanGP queue empty). Stop WanGP.
- [ ] Note current versions for rollback: WanGP `c8d47da2`, launcher `8ed1410`.
- [ ] Pinokio **Update** (brings WanGP v20.21+, launcher `3289af8`, requirements, GGUF kernels
      1.0.30, kaldifst 1.9.0).
- [ ] Run the §9 manual block: uninstall `sageattention` + `spas-sage-attn`, install SageGP
      1.0.2, SparseGP 1.2.0, WGPKernels 1.5.1.
- [ ] Verify: `pip list` shows `sagegp 1.0.2`, `sparsegp 1.2.0`, `wgpkernels 1.5.1`,
      `zyphra-textnorm 0.2.0`, and no `sageattention` / `spas-sage-attn` distributions.
- [ ] Start WanGP through StoryForge's launcher; set Attention = sage2 gp and Smart Inputs
      Chunker = Auto (migrated to Off on upgrade); confirm VAE Tiling = Auto and Background
      Video Save is off.
- [ ] Confirm the MCP server starts and StoryForge's **Settings → WanGP** model list loads.
- [ ] Re-render one known-good H3 Ref2VA scene with a voice sample; check identity, voice,
      `<Picture N>` binding and render time against the previous take.
- [ ] Re-render one FL2VA scene, one upscaled (FlashVSR) job and one Qwen face-swap keyframe
      (background removal) as smoke tests.
- [ ] Remember: after **any** future Pinokio Update, repeat the §9 manual block.
