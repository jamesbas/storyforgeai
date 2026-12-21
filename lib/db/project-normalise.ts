import type { Project } from "@/lib/schemas/project";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { foldLegacyImageSteps } from "@/lib/wangp/steps";
import { logEvent } from "@/lib/telemetry";

/**
 * Stored projects brought up to date as they load.
 *
 * Today that is one thing: a single image step count saved before 3.42 is
 * folded into the per-model map under the model the project was pinned to,
 * and dropped when there was no pin, since nothing applies a count to "any
 * model" any more (SPEC-014 §10.2 "Removal"). Reads change nothing on disk;
 * the next save writes the folded record.
 */

/** Each discarded count is reported once per project per process, not on every read. */
const reported = new Set<string>();

export function normaliseLoadedProject(project: Project, reportAs: string = project.id): Project {
  const { settings, discarded } = foldLegacyImageSteps(project);
  if (discarded !== undefined && !reported.has(reportAs)) {
    reported.add(reportAs);
    logEvent("wangp.steps.legacy_discarded", { projectId: reportAs, steps: discarded, scope: "project" });
  }
  return settings;
}

export function normaliseLoadedRecord(record: ProjectRecord): ProjectRecord {
  const project = normaliseLoadedProject(record.project);
  return project === record.project ? record : { ...record, project };
}
