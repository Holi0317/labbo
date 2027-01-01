import { TerminalError } from "@restatedev/restate-sdk";
import { modelErrorMessage, type ModelContext } from "../../runtime/model.ts";
import { deploymentSshConfig } from "./profiles.ts";

export interface SshPin {
  fingerprint: string;
}

/** Read the configured target inside the caller's journal step. */
export function configuredSshProfile() {
  const { name: ssh, ...profile } = deploymentSshConfig();
  return { ssh, profile };
}

/** Journal the host identity under the resource's existing step name. */
export async function resolveSshPin(
  ctx: ModelContext,
  step: string,
): Promise<SshPin> {
  return await ctx.run(step, () => {
    try {
      return { fingerprint: deploymentSshConfig().hostKeyFingerprint };
    } catch (error) {
      throw new TerminalError(modelErrorMessage(error));
    }
  });
}
