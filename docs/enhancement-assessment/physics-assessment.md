# Physics Assessment — Summary

2026-12-21 · StoryForgeAI 3.50 · case study: "PhysicsTest" (`5335059d-f4c1-4d39-b75a-e815f3868c5d`)

- Evidence and all findings: [StoryForge-Physics-Plausibility-Assessment.md](../quality-assessment/StoryForge-Physics-Plausibility-Assessment.md)
- Proposed work: [StoryForge-Physics-Plausibility-Build-Spec.md](../build-specs/StoryForge-Physics-Plausibility-Build-Spec.md)

Assessment and design only. No source, prompts or project data were changed, and nothing was rendered.

## What I found

**1. The worst failures are a bug, not bad reasoning.** When a keyframe prompt is over its word limit, StoryForge can delete the only sentence describing a person. It did so in 3 of 7 keyframes. The restrained man is drawn free in scene 5 and loses his overhead restraint in scene 6, the key ends up on the guard's shirt, and the guard's reach vanishes from scene 1. Replaying the code reproduces those three prompts exactly.

**2. Nothing noticed.** The content gates passed all twelve keyframe prompts. StoryForge tracks clothing from scene to scene, but not poses, restraints or who holds an object.

**3. The premise does not hold.** A guard can reach the chest pocket of a man his own height standing in front of him. The World Bible even places the pocket 40 cm *within* his reach while calling it unreachable. If that is deliberate it is fine, but the app should have asked.

**4. "Overhead" arms move the camera.** The word describing Alex's arms was read as a high camera angle, so scenes 4–6 were drawn from above. The same misreading affects 127 of 1,464 scenes in your library, making it the most widespread problem here.

## What I recommend

| Order | Change | Extra model calls |
|---|---|---|
| 1 | Fix the trim, the camera reading and one wrong Scene Check input | None |
| 2 | Share the World Bible's rules with the Story Architect; ask you about an impossible premise | 1 per project |
| 3 | Keep a small record of poses, restraints and object owners, and check against it | 1 per 6 scenes |
| 4 | Have the existing keyframe check use that record | None beyond the check itself |

I do **not** recommend a physics engine or a separate physics agent. The Deep Scene Check already asks the right questions; it lacks reliable facts to check against.

## What is not proven

- No clips have been rendered for this project, so clip problems are predictions.
- **Trial done (2026-12-21), after this summary was written.** Your planning model reads poses, restraints and object owners reliably enough to build step 3. It is not reliable enough to ask about an impossible premise: it caught every broken one but also objected to sound stories. That part of step 2 is on hold (spec §6.1).
- The corrected prompts were checked as text. They have not been rendered.

## Decisions for you

1. Is the unreachable pocket meant to be impossible?
2. Approve step 1 on its own? I recommend it.
3. Was turning off end-frame references deliberate for this project? With it off, every keyframe redraws the room.
