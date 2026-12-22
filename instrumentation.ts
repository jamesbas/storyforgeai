/**
 * Server startup hook.
 *
 * Fails the boot when the bind address and the `Host` allowlist disagree, so an
 * unsafe network boundary is a startup error rather than something discovered
 * later by whoever finds the open port.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { config } = await import("@/lib/config");
  const { bindConfigError, isLoopbackBind } = await import("@/lib/security/bind-policy.mjs");
  const { parseAllowedHosts } = await import("@/lib/security/request-policy");

  const error = bindConfigError(config.access.bindHost, config.access.allowedHostsWasSet);
  if (error) throw new Error(error);

  const allowed = parseAllowedHosts(config.access.allowedHosts, config.access.port);
  console.log(
    JSON.stringify({
      event: "access.boundary",
      bindHost: config.access.bindHost,
      loopback: isLoopbackBind(config.access.bindHost),
      allowedHostCount: allowed.size,
    }),
  );

  // SPEC-017: the exact token counter for 512-token image encoders, loaded
  // before the first request. Without it, prompt lengths are estimated in words.
  try {
    const { registerFromConfig } = await import("@/lib/server/prompt-tokenizer");
    await registerFromConfig();
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "prompt.tokenizer.unavailable",
        reason: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // SPEC-008 FR-3: anything left mid-flight by the previous process is
  // reconciled before a drainer can touch it, so a restart cannot resubmit.
  if (config.flags.durableTasks) {
    const { reconcileStartup } = await import("@/lib/tasks/startup");
    await reconcileStartup();
  }

  // A schedule that was running comes back paused, with the item it was on
  // marked interrupted. Nothing restarts GPU work until the operator resumes.
  try {
    const { loadScheduleAtStartup } = await import("@/lib/services/scheduler-service");
    await loadScheduleAtStartup();
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "scheduler.startup_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // Read the model catalogue now rather than making the first project-settings
  // visit pay for it. Deliberately not awaited: WanGP may not be up yet, and
  // the boot should not wait on a machine that never runs it.
  if (config.flags.wangpMcp) {
    const { warmWangpModelCache } = await import("@/lib/services/wangp-service");
    void warmWangpModelCache();
  }
}
