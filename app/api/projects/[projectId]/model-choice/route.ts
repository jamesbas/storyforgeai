import { NextResponse } from "next/server";
import { getProjectRecord } from "@/lib/services/project-service";
import { getWangpStatus, previewModelChoice, projectImageSettings } from "@/lib/services/wangp-service";
import { sendsCharacterReferences, sendsFrameReferences } from "@/lib/services/media-service";
import { toErrorResponse } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * What "Automatic" actually resolves to for this project, and whether WanGP is
 * answering at all.
 *
 * Both halves of one question. An empty model picker has two very different
 * causes — nothing installed, or nothing reachable — and the screen cannot tell
 * them apart from the catalogue alone, because an unreachable server and an
 * empty one both return no models.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  try {
    const { projectId } = await params;
    const { project } = await getProjectRecord(projectId);
    const status = await getWangpStatus();

    // Two independent reasons a job carries reference images, and the screen
    // has to name the right one: turning the character library off does not
    // stop a carried frame being handed back to the model. Their sum is
    // `projectNeedsReferenceImages`, which the prompt writers ask too.
    const characterRefs = sendsCharacterReferences(project);
    const carriedFrames = sendsFrameReferences(project);

    const choice = status.ok
      ? await previewModelChoice({
          modelStrategy: project.modelStrategy,
          imageModel: project.imageModel,
          videoModel: project.videoModel,
          needsReferenceImages: characterRefs || carriedFrames,
        })
      : { image: null, video: null, pinMissing: { image: false, video: false } };

    // The same decisions the render makes, so "Auto · 16" and "Auto · 4" are what run.
    const settings = choice.image ? await projectImageSettings(project, choice.image) : {};

    return NextResponse.json({
      status,
      refsNeededFor: { characters: characterRefs, carriedFrames },
      pinMissing: choice.pinMissing,
      image: choice.image
        ? { modelType: choice.image.modelType, name: choice.image.name, ...settings }
        : null,
      video: choice.video
        ? { modelType: choice.video.modelType, name: choice.video.name }
        : null,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
