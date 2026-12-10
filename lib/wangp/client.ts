import type {
  WangpJob,
  WangpModel,
  WangpModelSchema,
} from "@/lib/schemas/wangp";
import type { AcceleratorProfileSummary } from "@/lib/wangp/accelerator-profile";

/**
 * WanGP MCP client interface. The application talks only to this interface; a
 * mock client backs demo/local mode and tests, and a real MCP client is used
 * when WANGP_MCP_ENABLED is set (generic-build-spec External System Connector +
 * Mock Layer).
 */
export interface WangpClient {
  readonly mode: "mock" | "live";
  listModels(mainOutput?: "image" | "video" | "audio"): Promise<WangpModel[]>;
  getModelSchema(modelType: string): Promise<WangpModelSchema>;
  generate(settings: Record<string, unknown>): Promise<WangpJob>;
  getJob(jobId: string): Promise<WangpJob>;
  cancelJob(jobId: string): Promise<WangpJob>;
  health(): Promise<boolean>;
  /**
   * Whether the server will accept a file path for a reference image.
   *
   * Every keyframe this app renders hands WanGP a path, so a server with
   * filesystem reads disabled fails every job. Optional so the existing test
   * doubles still satisfy the interface.
   */
  allowsFilesystemPaths?(): Promise<boolean | undefined>;
  /** Discard any cached catalogue, so the next listing is re-read. */
  resetModelCache?(): void;
  /**
   * WanGP's accelerator profiles for a model. Optional: older servers and the
   * test doubles have none, which reads as an empty list.
   */
  listAcceleratorProfiles?(modelType: string): Promise<AcceleratorProfileSummary[]>;
  /** One profile's settings, or undefined when the model does not offer it. */
  getAcceleratorProfile?(modelType: string, profileId: string): Promise<Record<string, unknown> | undefined>;
}
