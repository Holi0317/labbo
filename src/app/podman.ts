import { TerminalError } from "@restatedev/restate-sdk";
import type { WorkflowScope } from "../runtime/workflow.ts";

/** Run the container's configured health check now, rather than read its last status. */
export async function checkContainerHealth(
  scope: WorkflowScope,
  container: string,
  ssh?: string,
): Promise<void> {
  const { exitCode } = await scope.ssh(ssh).exec({
    run: { argv: ["podman", "healthcheck", "run", container] },
    okExitCodes: "any",
    timeoutSec: 30,
  });
  if (exitCode !== 0) {
    throw new TerminalError(
      `${container} health check failed (exit ${exitCode})`,
    );
  }
}
