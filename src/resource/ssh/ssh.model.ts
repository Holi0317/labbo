import * as restate from "@restatedev/restate-sdk";
import * as z from "zod";
import { defineModel } from "../../runtime/model.ts";
import {
  SecretReferencesSchema,
  SecretRefSchema,
  secretStore,
  type SecretStore,
} from "../../secrets/store.ts";
import { resolveSecretTemplate } from "../../template/render.ts";
import {
  deploymentSshConfig,
  type SshConfig,
  type SshProfile,
} from "./profiles.ts";
import { assertOk, SshStepSchema, type SshStepInput } from "./step.ts";
import {
  nodeSshTransport,
  SshWriteFileOptionsSchema,
  type SshTransport,
} from "./transport.ts";

/**
 * SSH transport model.
 *
 * Every remote command runs in an attributed, durable invocation against the
 * deployment's configured target. The object key is its configured name
 * (`Ssh/athena/exec`). Remote methods are shared and do not write object state;
 * `refresh` and `apply` own the key while they run.
 */

/** SSH calls do not accept a target override. */
export const SshSpecSchema = z.strictObject({});

export type SshSpec = z.input<typeof SshSpecSchema>;

/** Arguments of `pipeExec`. */
export const SshPipeArgsSchema = SshStepSchema.extend({
  /** Literal text, a logical secret reference, or text with secret bindings. */
  stdin: z.union([
    z.strictObject({
      secretRef: SecretRefSchema,
      /** Remove every CR and LF from the resolved value before sending it. */
      stripNewlines: z.boolean().default(false),
    }),
    z.strictObject({
      text: z.string(),
      /** Logical references for {{secret:name}} placeholders in text. */
      secretReferences: SecretReferencesSchema.optional(),
    }),
  ]),
});

export type SshPipeArgsInput = z.input<typeof SshPipeArgsSchema>;

/** Arguments of `writeFile`. */
export const SshWriteFileArgsSchema = SshWriteFileOptionsSchema.extend({
  /** Path of the file on the target host. */
  path: z.string().min(1),
  /** File content, written as UTF-8; may contain {{secret:name}} placeholders. */
  content: z.string(),
  /** Logical references keyed by secret placeholder name. */
  secretReferences: SecretReferencesSchema.optional(),
});

export type SshWriteFileArgsInput = z.input<typeof SshWriteFileArgsSchema>;

/** Result of a remote command. */
export interface SshExecResult {
  /** Host the command ran on. */
  host: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/** Result of the transport probe. */
export interface SshProbeResult {
  host: string;
  user: string;
  reachable: boolean;
  hostKeyVerified: boolean;
}

/** A bound SSH target: the remote operations of one profile. */
export interface SshTarget {
  /** Run one command on the target host. */
  exec(args: SshStepInput): Promise<SshExecResult>;
  /** Run one command with literal or secret-backed stdin. */
  pipeExec(args: SshPipeArgsInput): Promise<SshExecResult>;
  /** Write a file on the target host over SFTP. */
  writeFile(args: SshWriteFileArgsInput): Promise<void>;
}

/**
 * Build the SSH model and its target helper.
 *
 * The transport and configuration reader are injected for offline tests.
 */
export function createSshModel(
  transport: SshTransport,
  readConfig: () => SshConfig,
  secrets: Pick<SecretStore, "resolve"> = secretStore,
) {
  function configured() {
    try {
      return readConfig();
    } catch (error) {
      throw new restate.TerminalError(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  // Journal the connection details so replay does not pick up new settings.
  const resolveProfile = async (
    ctx: restate.ObjectContext | restate.ObjectSharedContext,
  ): Promise<SshProfile> => {
    return await ctx.run("resolve-profile", () => {
      const { name, ...profile } = configured();
      if (ctx.key !== name) {
        throw new restate.TerminalError(
          "SSH object key is not the configured target",
        );
      }
      return profile;
    });
  };

  // Resolve, execute, and sanitize within the caller's single journaled run.
  async function pipeExec(
    profile: SshProfile,
    args: z.output<typeof SshPipeArgsSchema>,
  ) {
    const input = args.stdin;
    if ("text" in input && input.secretReferences === undefined) {
      const text = await resolveSecretTemplate(input.text, {}, (ref) =>
        secrets.resolve(ref),
      );
      return await transport.exec(profile, { ...args, stdin: text });
    }

    const resolved = new Set<string>();
    const resolve = async (ref: string) => {
      let value: string;
      try {
        value = await secrets.resolve(ref);
      } catch {
        throw new Error(`Unable to resolve SSH stdin secret (${ref})`);
      }
      if (value !== "") {
        resolved.add(value);
      }
      return value;
    };
    let text: string;
    if ("secretRef" in input) {
      text = await resolve(input.secretRef);
      if (input.stripNewlines) {
        text = text.replace(/[\r\n]/g, "");
        if (text !== "") {
          resolved.add(text);
        }
      }
    } else {
      text = await resolveSecretTemplate(
        input.text,
        input.secretReferences ?? {},
        resolve,
      );
    }

    try {
      const { exitCode, stdout } = await transport.exec(profile, {
        ...args,
        stdin: text,
      });
      if (exitCode !== 0) {
        return { exitCode, stdout: "", stderr: "" };
      }
      // Keep only safe metadata; discard diagnostics and scrub verbatim echoes.
      let safeOutput = stdout;
      for (const value of resolved) {
        safeOutput = safeOutput.replaceAll(value, "[redacted]");
      }
      return { exitCode, stdout: safeOutput, stderr: "" };
    } catch {
      throw new Error("Secret-bearing SSH command failed");
    }
  }

  async function writeFile(
    profile: SshProfile,
    args: z.output<typeof SshWriteFileArgsSchema>,
  ): Promise<void> {
    const { path, content: template, secretReferences, ...options } = args;
    const content = await resolveSecretTemplate(
      template,
      secretReferences ?? {},
      (ref) => secrets.resolve(ref),
    );
    if (secretReferences === undefined) {
      return await transport.writeFile(profile, path, content, options);
    }
    try {
      await transport.writeFile(profile, path, content, options);
    } catch {
      throw new Error("Secret-bearing SSH file write failed");
    }
  }

  const ssh = defineModel({
    name: "Ssh",
    keySchema: z.string(),
    spec: SshSpecSchema,
    snapshotSpec: (spec) => ({ ...spec }),
    description:
      "SSH transport: runs remote commands on the deployment's configured target.",

    refresh: {
      handler: async ({ ctx }) => {
        const profile = await resolveProfile(ctx);
        await ctx.run("probe", () => transport.probe(profile));
        return {
          converged: true,
          observed: {
            host: profile.host,
            user: profile.user,
            reachable: true,
            hostKeyVerified: true,
          },
        };
      },
    },

    apply: {
      handler: async ({ ctx }): Promise<SshProbeResult> => {
        const profile = await resolveProfile(ctx);
        await ctx.run("connect", () => transport.probe(profile));
        return {
          host: profile.host,
          user: profile.user,
          reachable: true,
          hostKeyVerified: true,
        };
      },
    },

    methods: {
      exec: {
        kind: "shared",
        args: SshStepSchema,
        handler: async ({ ctx, args }): Promise<SshExecResult> => {
          const profile = await resolveProfile(ctx);
          const result = await ctx.run("exec", () =>
            transport.exec(profile, args),
          );
          assertOk(args.run.argv?.[0] ?? "script", result, args.okExitCodes);
          return { host: profile.host, ...result };
        },
      },

      pipeExec: {
        kind: "shared",
        args: SshPipeArgsSchema,
        handler: async ({ ctx, args }): Promise<SshExecResult> => {
          const profile = await resolveProfile(ctx);
          const result = await ctx.run("pipe-exec", () =>
            pipeExec(profile, args),
          );
          assertOk(args.run.argv?.[0] ?? "script", result, args.okExitCodes);
          return { host: profile.host, ...result };
        },
      },

      writeFile: {
        kind: "shared",
        args: SshWriteFileArgsSchema,
        handler: async ({ ctx, args }): Promise<void> => {
          const profile = await resolveProfile(ctx);
          await ctx.run("write-file", () => writeFile(profile, args));
        },
      },
    },
  });

  function sshTarget(ctx: restate.ObjectContext): SshTarget {
    const client = ctx.objectClient(ssh, configured().name);
    return {
      exec: (args) => client.exec({ spec: {}, ...args }),
      pipeExec: (args) => client.pipeExec({ spec: {}, ...args }),
      writeFile: (args) => client.writeFile({ spec: {}, ...args }),
    };
  }

  return { ssh, sshTarget };
}

const deployment = createSshModel(nodeSshTransport, deploymentSshConfig);

/** The SSH model of this deployment. */
export const ssh = deployment.ssh;

/** Bind the SSH model to the deployment's sole target. */
export const sshTarget = deployment.sshTarget;
