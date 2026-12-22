# StoryForgeAI: reducing story drift on the first pass

**Assessment:** 2026-12-20 | **StoryForgeAI:** [3.41](../../lib/version.ts#L5), revision `8199c06` | **Scope:** concept through rendered video, including correction tools

## Recommendation

**Make StoryForge account for every required event before it writes the image and video prompts.** Start with the Story Architect, Storyboard Artist and Requirement Binder. Then give the prompt writers and correction tools the same short description of what must be true at the start, what must happen, and what must be true at the end. Keep visual review as a separate check on what the renderer actually did.

The most important gap is easy to miss: **today the cards help decide which requirements the cards will be judged against.** If the storyboard omits a required goodbye, the binder can correctly report that no card shows it. Neither prompt writer is then responsible for the goodbye. A scene check that receives the same assignment may find nothing wrong. Rewriting that scene's prompts repeatedly is the wrong remedy.

| Priority | Investment | What the creator should notice | Relative effort |
|---|---|---|---|
| 1 | Expose missing, invalid and stale requirement assignments; make approval clear before generation | "The goodbye has no scene" instead of discovering it in playback | Small–medium |
| 2 | Plan required events against beats, then compare the actual cards with that plan | Fewer invented detours, missing actions and repeated endings | Medium |
| 3 | Carry start, action and end facts through writing, shortening, fixing and final render preparation | Less rewriting of keyframes that disagree with motion or with each other | Medium–large |
| 4 | Check important frames **before** spending on dependent clips; inspect actual motion afterward | Fewer wasted renders and fewer edits to prompts that were already right | Medium–large |

If only one change can ship, choose **1 plus a targeted rewrite of the missing beat or card**. It uses data StoryForge already collects. Do not start by replacing the planning model, adding another general critic, or making all prompts longer.

## What the current version already solves

The supplied [Showrunner comparison](Compare-SF-to-ShowRunner.md#L3) assessed StoryForge **3.17**. The earlier [drift assessment](storyforge%20assessment.md) also predates several releases. These are useful starting points, not an inventory of 3.41.

- StoryForge now keeps the [typed concept separate from an accepted expansion](../../lib/schemas/concept-contract.ts#L15), extracts quoted requirements, and distinguishes approved facts from proposals. Approved requirements reach the [arc](../../lib/agents/story-architect-agent.ts#L348), [creative plans](../../lib/agents/canvas-agents.ts#L335), [storyboard](../../lib/agents/storyboard-agent.ts#L337) and **both** [image](../../lib/agents/prompt-agents.ts#L762) and [video](../../lib/agents/prompt-agents.ts#L933) writers. A missing handoff everywhere is no longer the diagnosis.
- It already [asks the storyboard to hold the key action at the endpoint](../../lib/agents/storyboard-agent.ts#L83), tracks frame visibility and wardrobe, [retries and repairs keyframe prompts](../../lib/agents/prompt-agents.ts#L1384), and [protects selected sentences during trimming](../../lib/agents/prompt-agents.ts#L1253). The video writer already has motion limits and speaker checks.
- [Scene Check](../../lib/agents/scene-check.ts#L423), [QC](../../lib/services/media-service.ts#L2328) and [Refine with feedback](../../lib/services/scene-feedback-service.ts#L150) receive scoped requirements. [Batch fixes](../../lib/services/scene-check-fix-run.ts#L212) can change a prompt or choose another seed. [Automatic keyframe checks](../../lib/schemas/scene-check.ts#L10) default to **flag** with approved requirements, otherwise **off**, unless explicitly set.

**Evidence boundary.** I traced the current TypeScript paths and ran nine existing offline test files: **158 tests passed**. I did not run a live LLM, generate media, or evaluate private project outputs. The code establishes where information can disappear, not how often each cause explains a particular person's edits. The priorities above reflect how far a mistake can spread and how cheaply it can be caught.

## 1. Stop a missing event from disappearing from review

### How it happens

The [orchestrator](../../lib/agents/orchestrator.ts#L49) writes the arc and cards, develops dialogue, folds wardrobe changes, **then** asks the binder where requirements apply. The [binder's instructions](../../lib/agents/requirement-binding.ts#L73) explicitly say to leave out a requirement no scene shows. This is sensible for describing existing cards, but not sufficient for deciding whether the story is complete.

The binder records `unbound` IDs and an [execution detail](../../lib/agents/requirement-binding.ts#L211). The orchestrator proceeds to prompt writing. [Scene Check](../../lib/agents/scene-check.ts#L201) and QC consult those same scene assignments. No scene owns a missing event. A failed binder call is different again: the [fallback](../../lib/agents/requirement-binding.ts#L155) preserves standing facts, exclusions and explicit segment assignments, not arbitrary events. **"Not assigned" and "the model couldn't check" need different remedies.**

The repository already has an unusually useful example. [The goodbye test](../../tests/concept-prompt-handoff.test.ts#L24) adds a hard event, R06, to a two-scene story. It verifies R06 reaches only scene 2 when assigned, and [remains unbound on fallback](../../tests/concept-prompt-handoff.test.ts#L115). The [BMW baseline](../../tests/concept-handoff-baseline.test.ts#L67) separately demonstrates loss without approval and [recovery of the car's make with approval](../../tests/concept-handoff-baseline.test.ts#L126). These are controlled cases, not live success rates.

### First release: show exceptions, not another checklist

1. **Before the first run**, offer two clear paths: *Follow my concept* and *Explore variations*. The first starts the existing requirements review; it never silently approves an extraction. The [new-project checkbox defaults off](../../components/intake/new-project-form.tsx#L104), and the [documented workflow](../../README.md#L334) even lists storyboard generation before approval. State whether protection is active at the point of generation. Preserve the current fast path and request contents for projects without approval.
2. **After binding, before prompt writing**, compare approved IDs with assignments to real scenes. Surface only exceptions in the existing Canvas/Storyboard summary. Distinguish *missing from story*, *assignment uncertain*, *conflict*, *not visually testable* and *accepted exception*. A requirement that belongs in dialogue is not missing just because a still cannot show it.
3. **Give each exception an action.** For example: **R06 — Goodbye: no scene shows it.** If the arc has it, offer **Rewrite scene 2**; if not, **Repair ending**. Show the affected text and downstream work before accepting. If the reviewer failed, offer **Retry check**, not a fabricated rewrite. Never paste an omitted finale into every prompt.
4. **Separate strictness from permission to stop a run.** Start advisory. Offer a *Hold unresolved required beats* policy for automatic and scheduled work. A confirmed omission waits before dependent GPU work; independent work can proceed. Missing reviewers are explicitly unverified, not a pass. Preserve deliberate overrides for the same inputs only.

### Correctness issues to address in that release

These are source-level edge cases worth testing directly, not claims about which ones occurred in a particular project.

| Finding | Why it matters and what to change |
|---|---|
| [Binding normalization](../../lib/agents/requirement-binding.ts#L115) counts IDs from every returned scene number before constructing the real scene list. It also accepts an unsegmented event in `throughout`. | In a two-scene story, R06 assigned to scene 99 can look accounted for while reaching neither scene. A goodbye marked throughout can leak into the opening. Validate integer membership, reject impossible scopes and compute coverage from the **final real assignments**. Treat recurring events explicitly. |
| [Freshness](../../lib/agents/requirement-binding.ts#L48) compares card text by ID, not running order. [Scene lookup](../../lib/agents/requirement-binding.ts#L232) checks revision, not card freshness. [Card edits](../../lib/services/project-service.ts#L1057) refresh warnings without necessarily rebinding. | Moving a scene can change "until" and "after" without changing prose. A check can read yesterday's assignment before a prompt rebuild. Include ordered IDs and relevant card inputs in freshness; use one current mapping for writing, warnings, review and QC. Mark stale immediately; rebind once per changed board, not per tool. |
| [Copy](../../lib/services/project-service.ts#L420) and [full-record import](../../lib/services/project-service.ts#L564) give scenes new IDs but retain the contract's old binding entries. | Before a fresh bind, standing requirements can survive while scene-specific ones fail lookup. Remap the binding alongside the scenes or explicitly invalidate it. Test **copy → check before rewriting prompts**. |
| [Manual additions](../../components/agentic-canvas/concept-contract-panel.tsx#L59) start as unlinked states; [statement edits](../../components/agentic-canvas/concept-contract-panel.tsx#L421) keep the previous structured links and [entity table](../../lib/services/concept-contract-service.ts#L119). | A new hand-written seat requirement lacks the links used by the seat rule. Changing "driver" to "passenger" can leave the old seat behind the new text. Offer a small *applies to / when* control; flag changed links for confirmation. Text-only facts still deserve review, not a false claim of rule coverage. |

## 2. Give the core agents an event plan, not just a list of facts

**Distinguish what the film must show from what the draft happens to show.** Keep the existing Concept Contract. Add a small, derived mapping from approved requirements to intended beats, independent of the binder's reading of completed cards.

The [Story Architect](../../lib/agents/story-architect-agent.ts#L48) is asked for three acts, escalating complications and a midpoint reversal above five segments. It also has good [one-action, continuation and climax guidance](../../lib/agents/story-architect-agent.ts#L145). Its [validation](../../lib/agents/story-architect-agent.ts#L386) handles segment gaps, count and pacing, not proof that each required event survived in order. [Strict](../../lib/agents/concept-requirements.ts#L36) strengthens soft facts but still allows free decisions elsewhere. **Hypothesis to test:** a quiet or highly specified concept stretched over many segments invites invented plot even when no listed fact is directly contradicted.

| Stage | Recommended change | Evidence of success |
|---|---|---|
| Concept review and Intake | Separate *preserve my sequence* from *develop my premise*. Identify fixed facts, ordered events, allowed variations and the final visible outcome. [Intake](../../lib/agents/intake-agent.ts#L19) sees the saved project and visual references, not the approved list. Give it the approved constraints or check its defaults against them. Keep unaccepted expansion details out of the must-keep list. | A quiet demonstration can stay a demonstration; it does not need a new character, destination or reversal. |
| Story Architect | Assign each mandatory event to a beat or allowed interval. Record prerequisites and the resulting change only where relevant. For a prescribed sequence, spend spare time on stages of the existing action, not new plot. If overloaded, extend the [beat-budget warning](../../lib/agents/beat-budget.ts#L69) with the specific events competing for the same slot. | Missing payoff, reversal of cause and effect, and an impossible schedule are visible before cards are written. |
| Director, camera and storyboard | Supply the current beat's obligations beside [the scoped beat and shot plan](../../lib/agents/storyboard-agent.ts#L392). Have the camera show evidence of the critical change at least once. Keep stable project instructions first for prefix caching; derive scene IDs and timing in the app. Compare each returned card, including [builder-filled cards](../../lib/agents/storyboard-agent.ts#L488), with its intended beat. | A required exchange cannot be covered solely by a reaction shot; an intentional detail shot elsewhere remains legal. |
| Dialogue and binding | Give the [dialogue writer](../../lib/agents/dialogue-agent.ts#L439) any locked line, speaker, reveal timing or required silence **before** it develops the draft. Expand the binder's [title/beat/action input](../../lib/agents/requirement-binding.ts#L188) with relevant visual, visibility or dialogue evidence. Ask for short supporting excerpts, not just IDs. | Saying "I'll return the key" does not count as returning it. A required line cannot be rewritten upstream and then perfectly preserved in the wrong form. |

Reuse the existing binder call for the comparison first. Check IDs, ordering and quoted evidence locally; send only disputed cases for a second semantic reading. A genuine quotation proves the words exist, not that the correct person performed the action. Retry the smallest failed beat/card once, compare again, then ask for a decision. Do not regenerate successful scenes.

Keep extraction and checking neutral. The [reader](../../lib/agents/concept-contract-agent.ts#L256) and [binder](../../lib/agents/requirement-binding.ts#L205) use the storyboard scope, which also [injects custom creative instructions](../../lib/agents/llm/system-prompt.ts#L16). Test excluding creative embellishment from these factual calls **without changing their model or thinking budget**. This is a low-cost experiment, not evidence that any current custom setting is wrong.

## 3. Make the two stills and the clip describe the same change

The current [handoff](../../lib/agents/requirement-binding.ts#L257) gives both writers scene-level statements and strengths. It does not distinguish an initial condition, a change during the clip and the final state. The [standing-fact rule](../../lib/agents/requirement-binding.ts#L41) forces unsegmented locations and several relationships throughout. Although the stored schema supports segments, [automatic extraction](../../lib/agents/concept-contract-agent.ts#L82) does not produce them. A cafe followed by a station, or a rider who later gets off a train, needs boundaries.

**Proposed example, not a model result:** "At the station, Ana hands Ben a red ticket through the booth window. Ben waves only after taking it. Ana stays inside."

| Moment | Facts the writer needs | What would count as drift |
|---|---|---|
| Scene 1 opening | Ana inside, Ben outside, ticket in Ana's hand, slot visible | Ben already has it, or both people stand inside |
| Clip 1 | Ana moves the ticket through the slot toward Ben; he takes hold | They talk about the ticket but it never crosses the slot |
| Scene 1 end / inherited scene 2 opening | Both hands meet at the ticket, one on each side | The handoff has already vanished; a new opening reverses the sides |
| Clip 2 and ending | Ana releases; Ben keeps the ticket and waves with his free hand | Ben waves first, or the ticket returns to Ana |

Build this compact description **only for facts that matter**, using existing entity IDs, frame visibility and wardrobe state. Distinguish *true but off camera* from *must be visible here*. Resolve conflicts with a carried image, a manual wardrobe choice or a locked shot before generation. Do not introduce a second full storyboard or send the entire concept to every renderer.

### Strengthen the final prompt, not just the writer's instructions

- **Images:** [Requirement checks](../../lib/agents/requirement-gate.ts#L227) currently cover vehicles, locations and explicit seat roles. [Seat matching](../../lib/agents/requirement-gate.ts#L273) can see both names and both seats in one sentence without proving who sits where. Protect one short **subject–relation–object** clause for a critical visible relationship. Preserve the existing close-up exceptions. If the card and prompt disagree on who holds the ticket, repair the source, not by appending a second incompatible clause.
- **Video:** The [gate](../../lib/agents/video-prompt-gate.ts#L295) checks dialogue, participants, action-word overlap and wardrobe, not a list of approved transitions. Some action warnings are [intentionally advisory](../../lib/agents/video-prompt-gate.ts#L513); the [fallback motion selector](../../lib/agents/media-prompt-builder.ts#L196) takes the first two sentences. Protect the required action, actor, recipient, direction and result before optional motion. Test a required third sentence and a role reversal using exactly the same nouns. Keep lexical uncertainty advisory; a verified inversion deserves a targeted retry.
- **Reference edits:** The [closing render](../../lib/services/media-service.ts#L480) may use the **edit** text instead of the ordinary closing prompt. [Edit checks](../../lib/agents/prompt-validation.ts#L47) intentionally omit standing requirements. Check the **source image plus requested change**: a correct source need not be redescribed, but an edit must say what changes. Show which text and reference will actually be used. Offer a fresh composition when the reference fights the required change; never silently break a continuous take.
- **Final payload:** StoryForge already warns on the [assembled image](../../lib/services/wangp-service.ts#L1315) and [video](../../lib/services/wangp-service.ts#L853) manifests. Extend those checks after model selection, reference instructions, trigger words and formatting. Use the resolved model's constraints. For example, [Krea's default writing cap is 350 words and its warning estimate is 370](../../lib/agents/media-prompt-spec.ts#L313), not an exact token guarantee. Reserve room for later additions, shorten style first and show a conflict if essentials still cannot fit.

## 4. Turn existing fixes into durable corrections

The creator should be able to correct **one underlying fact once**, not edit its wording in six prompts. Put the following choices in the existing fix preview, with the proposed change, affected scenes and cost before applying:

| First point of failure | Smallest useful correction |
|---|---|
| Requirement missing or misunderstood | Offer **Keep for this project** or **Only this scene**. Confirm any change to approved intent; do not learn a permanent rule from a one-off edit. |
| Correct arc, wrong card | Repair that card, rebind, and offer only its dependent prompts. Recheck any changed continuity boundary. |
| Correct card, wrong prompt | Rewrite only start, end, reference edit or clip as needed. Preserve accepted wording and compare required facts before and after. |
| Correct prompt, wrong image | Inspect actual reference and framing first; if compatible, try one new seed. If the same defect repeats, offer staging/reference changes instead of more random retries. |
| Correct frames, wrong motion | Keep frames and repair or retry the clip only. Flag dependent continuations before queuing. |

Three concrete improvements would make these choices reliable:

1. **Use the same requirements in all tools.** Prompt feedback already includes them. [Card feedback](../../lib/services/card-feedback-service.ts#L92) selects story and neighbours but not requirements; [Simplify](../../lib/agents/prompt-simplifier.ts#L48) sends the card and prompts, then compares warnings. Supply scoped essentials to both. Invalidate a [simplification preview](../../lib/services/prompt-tools-service.ts#L52) if its approved facts change, even if the scene text has not.
2. **Distinguish "edit applied" from "problem resolved."** [Fix preview](../../lib/services/scene-check-service.ts#L653) rejects newly introduced warnings; that does not prove the intended fact was restored. [Batch rerender selection](../../lib/services/scene-check-fix-run.ts#L231) follows frame-prompt changes and new seeds. Show card-only fixes needing prompt regeneration and clip-only fixes needing video. Verify the original finding against the new result.
3. **Protect good work.** Offer a field or scene lock, a before/after diff and restore of the last accepted text. A changed end must still [propagate to an inherited opening](../../lib/agents/continuity.ts#L65) unless that would break a lock; then show the conflict. Diagnose the earliest bad source, but keep [reverse order for already-queued fixes](../../lib/services/scene-check-fix-run.ts#L145). Recompute downstream dependencies before rendering forward.

## 5. Borrow Showrunner's take review, not its entire workflow

**Checking a render is not the same as preventing its use.** In the [phased path](../../lib/services/media-service.ts#L1060), checks happen after all keyframes and before face swap and video. [Flag mode returns after inspection](../../lib/services/media-service.ts#L1656); [the clip loop](../../lib/services/media-service.ts#L1480) uses available frames. In [scene-by-scene runs](../../lib/services/scene-queue.ts#L849), a clip may already exist when checking starts. Even with a retry, [fewer non-info findings](../../lib/services/media-service.ts#L1743) can win despite a new, more serious defect. The [README's assurance](../../README.md#L1363) that a wrong frame is never animated is stronger than this behavior.

**Recommended sequence:**

1. Fix review reliability first. [Image loading](../../lib/media/data-url.ts#L41) can skip one unreadable or oversized image. With one of two loaded, [the service clears all attachment labels](../../lib/services/scene-check-service.ts#L379); [the reviewer](../../lib/agents/scene-check.ts#L805) can then filter out every finding and report complete coverage. Retain the label of each loaded image and mark the missing one unchecked. Also distinguish a deliberately hidden fact from an expected fact the reviewer could not see.
2. Offer **Verify before video** for important shots. Batch the checks to avoid repeated GPU model loads. Prioritize first appearances, location changes, transfers, reveals and frames reused downstream. Hold a confirmed hard failure and its dependent clips, not the entire project. For `continue_video`, check at the actual dependency boundary. Preserve cancel, resume, approvals and imported frames.
3. Rank alternatives by new hard contradictions first, then required actions missing, then lesser findings. A new wrong actor must not beat two minor warnings. Honor Strict soft requirements consistently: the [planning directive](../../lib/agents/concept-requirements.ts#L36) promotes them, while [image retry ranking](../../lib/agents/prompt-agents.ts#L1119) counts literal hard drops. Keep the original on a tie, label unresolved attempts and cap automatic retries.
4. Review **the clip itself**. [QC](../../lib/agents/qc-agent.ts#L109) can inspect endpoint images, not intervening motion. [Concept Fidelity](../../lib/services/project-service.ts#L1139) compares separately supplied renders against the [saved concept](../../lib/agents/concept-fidelity.ts#L82), not a timed review of the chosen clips. Start with [duration and freeze probes](../../lib/media/ffmpeg.ts#L469), then sample the actual kept clip around the expected event and its start/middle/end. Show timecoded evidence. A short action missed between samples is *uncertain*, not proven absent. Check spoken lines separately if a transcript is available.

### Showrunner priorities for this specific problem

| From the supplied comparison | Decision |
|---|---|
| [Take review and bounded retries](Compare-SF-to-ShowRunner.md#L337) | **Adapt first.** Extend the current checks to motion and requirement-level verdicts. Do not repeat a bad plan with a different seed. |
| [Shot locks](Compare-SF-to-ShowRunner.md#L824) and [fix from playback](Compare-SF-to-ShowRunner.md#L737) | **Adopt narrowly.** Protect accepted work and open the existing feedback flow on the right scene, timestamp and requirement. No full undo system required initially. |
| [Draft/final](Compare-SF-to-ShowRunner.md#L268) | **Pilot on risky shots.** Keep both attempts and reuse resolved inputs. A resolution change can change composition even with the same seed; recheck the final. |
| [Place cards](Compare-SF-to-ShowRunner.md#L622) and [costume looks](Compare-SF-to-ShowRunner.md#L682) | **Use where visual drift persists despite correct text.** Tie an approved picture to the active place or outfit. Respect model capacity, existing identity references and scene opt-outs. Do not let a reference freeze a required change. |
| [Per-model rules](Compare-SF-to-ShowRunner.md#L936) | **Only after repeated evidence.** Use short tested render instructions, never project-specific plot facts or an override of approved intent. |
| Single autonomous planner, full timeline editor, delivery features | **Defer for this goal.** They do not restore a missing event. Retain StoryForge's inspectable stages, local operation and scheduler. |

## 6. How to tell whether it worked

**Primary measure: how much work is left for the creator, not how many warnings the system can generate.** Separate three outcomes: the first generated draft, the result after bounded automatic repairs but before human intervention, and the accepted result. Do not count a retry as first-shot success.

1. **Establish a baseline.** Use 10–12 representative concepts with a human-written answer key **before** extraction. Include a quiet long scene, two locations, an ordered reveal, a moving prop, a role reversal, an intentional close-up, exact dialogue, a carried frame and a concept expanded by AI. Include the [existing BMW fixture](../../tests/fixtures/concept-drift-bmw.ts#L20) and a non-vehicle case such as the ticket. Keep a few unseen cases for the final comparison.
2. **Find the first divergence.** For each correction, mark the earliest bad artifact: extraction, arc, card, prompt, final payload, reference, image or clip. Record requirement ID, expected vs observed result, model/family, prompt version, fallback, seed, retries and time. Keep text and pictures local and opt-in; use IDs and counts in routine logs. Never feed a description of a bad render back into the canonical plan.
3. **Compare like with like.** Repeat the text pipeline three times per concept; hold settings, custom instructions, duration, models and references fixed. Compare current behavior, assignment checks alone, then beat planning and endpoint changes. Use matched render seeds on a smaller representative subset, including successful controls. Have a person score shuffled outputs against the original answer key, not the model's own verdict.
4. **Track costs and regressions.** Count scenes needing manual prompt edits per 10 scenes, total human minutes including approval and review, projects accepted without correction, required events missing/out of order, invented events, fresh-seed retries, unnecessary holds and GPU minutes per accepted scene. Count skipped or unresolved scenes in the denominator; report text, frame and video outcomes separately.

**Proposed pilot targets, not measured gains:** at least 30% fewer scenes needing manual prompt edits and 25% less hands-on time versus the matched baseline, with no increase in missed hard events. Review any GPU-cost increase over 10% or unnecessary holds above 5% of human-judged good scenes before enabling automation by default. Report raw counts as well as percentages on a small sample.

### Release checks worth adding

- Remove the goodbye from all cards; misassign it to scene 99; put it in every scene; return no binder response. These must not all look like a complete story.
- Move the goodbye, edit a seat, copy the project and simplify an old preview. Verify that prompts, checks and QC use the same current facts or explicitly say they cannot.
- Reverse giver and receiver without changing the vocabulary. Put the mandatory action in the third sentence. Verify it survives shortening, fallback and the submitted clip prompt.
- Supply a correct creation prompt but an edit that omits the transfer; skip one image in review; offer a retry with fewer findings but a new hard contradiction. None should silently qualify as verified.
- Keep a valid close-up, a locked hand edit, an inherited opening and a project without approved requirements unchanged. Check that cancelling a fix or review does not start another render.

**Offline verification for this assessment:** [concept handoff](../../tests/concept-handoff-baseline.test.ts), [prompt binding](../../tests/concept-prompt-handoff.test.ts), [planning](../../tests/concept-requirements-planning.test.ts), [drifted card](../../tests/drifted-card-local-checks.test.ts), [requirement gate](../../tests/requirement-gate.test.ts), [video gate](../../tests/video-prompt-gate.test.ts), [Scene Check](../../tests/scene-check.test.ts), [keyframe check](../../tests/keyframe-check.test.ts) and [batch fixes](../../tests/scene-check-fix-run.test.ts). The release checks above are proposals, not additional tests run.

## Practical workflow with 3.41 today

1. Select **List the facts the film must keep**. Approve the important facts **before** running the crew. Specify who acts, what changes, what must stay unchanged and how the piece ends. Use the climax and aftermath controls where appropriate.
2. Read the arc and cards once for missing or invented events. Fix the earliest bad beat or card; rewrite its dependent prompts. Rewriting only the prompts cannot reliably recover a missing story beat.
3. For difficult scenes, run **Quick** or **Deep** before rendering. Use **Check first** for selected reruns, but inspect concept warnings too: [a rule-level dropped requirement defaults to warning](../../lib/agents/scene-check.ts#L341), while [the rerun hold checks errors and failed reviews](../../lib/services/scene-check-service.ts#L170).
4. Render keyframes for the risky scenes first, with vision review if available. Inspect the actual closing edit and carried reference before changing good prose. When the prompt is right but the frame is wrong, try a new seed. When both frames are right but the movement is wrong, rerun the clip only and check the action in playback.

The goal is to make that manual diagnosis the exception. StoryForge should be able to say **which requirement first went missing, where it went missing, and the smallest change that can restore it**.
