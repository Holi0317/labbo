import { readFileSync } from "node:fs";
import type * as restate from "@restatedev/restate-sdk";
import { TerminalError } from "@restatedev/restate-sdk";
import * as z from "zod";
import { sha256 } from "../../common/checksum.ts";
import {
  defineModel,
  modelErrorMessage,
  type ModelContext,
} from "../../runtime/model.ts";
import type { DestroyResult } from "../../runtime/ownership.ts";
import { SecretReferencesSchema, secretStore } from "../../secrets/store.ts";
import { resolveSecretTemplate } from "../../template/render.ts";
import * as zu from "../../zod-utils/index.ts";
import {
  parseUnblockedResult,
  RemoteRemovalResultSchema,
} from "../remote-result.ts";
import { SshProfileNameSchema } from "../ssh/profiles.ts";
import { sshTarget } from "../ssh/service.ts";
import type { SshStepInput } from "../ssh/step.ts";
import { FileModeSchema, GidSchema, UidSchema } from "../ssh/unix.ts";
import { resolveSshPin } from "../ssh/target.ts";
import { readRepoFile, RepoFilePathSchema } from "./repo-file.ts";
/**
 * Manage a file on the host, keyed by its remote path.
 * Status convention: apply/refresh return digests; secret-bearing content is
 * represented by references in the spec and resolved only inside SSH run steps.
 */

const PREVENT_DESTROY_DEFAULT = false;

const operation = readFileSync(
  new URL("./file-operation.py", import.meta.url),
  "utf8",
);

/** Canonical absolute remote file path; never rewrite the resource address. */
const RemoteFilePathSchema = z
  .string()
  .refine(
    (path) =>
      path.startsWith("/") &&
      !path.includes("\0") &&
      !/\/(?:\.{1,2})?(?:\/|$)/.test(path),
    "path must be canonical and absolute",
  );

/** Remote file identity, independent of its contents. */
export const FileIdentitySchema = z.string().regex(/^\d+:\d+:\d+$/);
/** Mode and numeric ownership reported for an existing file. */
const FileMetadataResultSchema = z.strictObject({
  mode: z.string(),
  owner: z.string(),
  group: z.string(),
});
/** Contents digest and metadata, or null when the file is absent. */
const ProbeResultSchema = z.strictObject({
  file: z
    .strictObject({
      identity: FileIdentitySchema,
      digest: zu.sha256Hex(),
      metadata: FileMetadataResultSchema,
    })
    .nullable(),
});
/** Identity of the file installed by the write operation. */
const WriteResultSchema = z.strictObject({
  file: z.strictObject({ identity: FileIdentitySchema }),
});
/** Identity of an existing file, without reading its contents. */
const IdentityResultSchema = WriteResultSchema.extend({
  file: WriteResultSchema.shape.file.nullable(),
});
/** Host and file identity required to remove a managed file. */
const CleanupSpecSchema = z.strictObject({
  ssh: SshProfileNameSchema,
  identity: FileIdentitySchema,
});

function command(
  key: string,
  action: string,
  env?: Record<string, string>,
): SshStepInput {
  return {
    run: { script: operation, shell: "python" },
    env: { FILE_PATH: key, ACTION: action, ...env },
    timeoutSec: 60,
  };
}

/** Placement, ownership and secret bindings shared by both file sources. */
const FileMetadataSchema = z.strictObject({
  /** Logical references keyed by secret placeholder name. */
  secretReferences: SecretReferencesSchema.optional(),
  /** Name of the SSH connection profile. */
  ssh: SshProfileNameSchema.optional(),
  mode: FileModeSchema.optional(),
  /**
   * Numeric remote user ID of the written file.
   *
   * The owner is explicit: the file resource never leaves the file owned by
   * the SSH user, which would let a later reader or writer act on it under
   * the wrong identity.
   */
  owner: UidSchema,
  /** Numeric remote group ID of the written file. */
  group: GidSchema,
  /** Terraform-style guard honored by destroy; instance may raise it. */
  preventDestroy: z.boolean().optional(),
});

/** Desired file backed by inline text or a repository file. */
export const FileSpecSchema = z.union([
  FileMetadataSchema.extend({
    /** Exact desired UTF-8 content, optionally with {{secret:name}} placeholders. */
    content: z.string(),
  }),
  FileMetadataSchema.extend({
    /** UTF-8 source file relative to the repository's files/ directory. */
    sourcePath: RepoFilePathSchema,
  }),
]);

export type FileSpec = z.input<typeof FileSpecSchema>;

type FileMetadata = z.output<typeof FileMetadataSchema>;

export interface FileRefreshResult {
  converged: boolean;
  observed: {
    digest: string | null;
    identity: string | null;
    metadata: {
      mode: string;
      owner: string;
      group: string;
    } | null;
  };
}

export interface FileApplyResult {
  changed: boolean;
  digest: string;
  identity: string;
  created: boolean;
}

export interface FileResource {
  key: string;
  spec: FileSpec;
}

async function desiredDigest(
  ctx: ModelContext,
  content: string,
  references: FileMetadata["secretReferences"],
): Promise<string> {
  if (references === undefined) {
    return sha256(content);
  }
  return await ctx.run("resolve-secret-content", async () =>
    sha256(
      await resolveSecretTemplate(content, references, (ref) =>
        secretStore.resolve(ref),
      ),
    ),
  );
}

async function probe(
  ctx: restate.ObjectContext,
  key: string,
  spec: { ssh: string },
) {
  const result = await sshTarget(ctx, spec.ssh).exec(command(key, "probe"));
  return parseUnblockedResult(ProbeResultSchema, result.stdout).file;
}

function matches(
  actual: z.output<typeof FileMetadataResultSchema>,
  spec: FileMetadata,
): boolean {
  return (
    (spec.mode === undefined ||
      Number.parseInt(actual.mode, 8) === Number.parseInt(spec.mode, 8)) &&
    actual.owner === spec.owner &&
    actual.group === spec.group
  );
}

export async function identifyFile(
  ctx: restate.ObjectContext,
  key: string,
  spec: { ssh: string },
): Promise<string | null> {
  const result = await sshTarget(ctx, spec.ssh).exec(command(key, "identify"));
  return (
    parseUnblockedResult(IdentityResultSchema, result.stdout).file?.identity ??
    null
  );
}

export async function removeFile(
  ctx: restate.ObjectContext,
  key: string,
  spec: z.output<typeof CleanupSpecSchema>,
): Promise<DestroyResult> {
  const result = await sshTarget(ctx, spec.ssh).exec(
    command(key, "remove", { IDENTITY: spec.identity }),
  );
  const parsed = RemoteRemovalResultSchema.parse(JSON.parse(result.stdout));
  return parsed.outcome === "blocked" ? parsed : { outcome: parsed.outcome };
}

export const file = defineModel({
  name: "File",
  keySchema: RemoteFilePathSchema,
  spec: FileSpecSchema,
  resolveSpec: async (ctx, spec) => {
    const target = await resolveSshPin(ctx, "resolve-file-target", spec.ssh);
    const content =
      "sourcePath" in spec
        ? await readRepoFile(ctx, spec.sourcePath)
        : spec.content;
    return { ...spec, ...target, content };
  },
  snapshotSpec: ({ content, fingerprint: _fingerprint, ...spec }) => ({
    ...spec,
    contentDigest: sha256(content),
  }),
  snapshotError: (error, spec) => modelErrorMessage(error, [spec.content]),

  refresh: {
    handler: async ({ ctx, key, spec }): Promise<FileRefreshResult> => {
      const wanted = await desiredDigest(
        ctx,
        spec.content,
        spec.secretReferences,
      );
      const observed = await probe(ctx, key, spec);
      return {
        converged:
          observed !== null &&
          observed.digest === wanted &&
          matches(observed.metadata, spec),
        observed: observed ?? { digest: null, identity: null, metadata: null },
      };
    },
  },

  apply: {
    args: z.strictObject({
      expectedIdentity: FileIdentitySchema.nullable().optional(),
    }),
    handler: async ({
      ctx,
      key,
      spec,
      args,
      managedBinding,
      createOnly,
    }): Promise<FileApplyResult> => {
      const before = await probe(ctx, key, spec);
      const identity = before?.identity ?? null;
      if (createOnly && before) {
        throw new TerminalError(
          "file appeared after verifying handoff absence",
        );
      }
      if (
        args.expectedIdentity !== undefined &&
        args.expectedIdentity !== identity
      ) {
        throw new TerminalError("file incarnation changed");
      }
      if (
        managedBinding !== undefined &&
        before &&
        CleanupSpecSchema.parse(managedBinding).identity !== before.identity
      ) {
        throw new TerminalError("file incarnation changed");
      }
      const wanted = await desiredDigest(
        ctx,
        spec.content,
        spec.secretReferences,
      );
      if (before?.digest === wanted && matches(before.metadata, spec)) {
        return {
          changed: false,
          digest: wanted,
          identity: before.identity,
          created: false,
        };
      }
      const result = await sshTarget(ctx, spec.ssh).pipeExec({
        ...command(key, "write", {
          IDENTITY: before?.identity ?? "",
          MODE: spec.mode ?? "0644",
          OWNER: spec.owner,
          GROUP: spec.group,
        }),
        stdin: {
          text: spec.content,
          secretReferences: spec.secretReferences,
        },
      });
      const { file } = parseUnblockedResult(WriteResultSchema, result.stdout);
      const observed = await probe(ctx, key, spec);
      if (observed?.digest !== wanted || observed.identity !== file.identity) {
        throw new Error(`File ${key} did not match the uploaded file`);
      }
      return {
        changed: true,
        digest: wanted,
        identity: file.identity,
        created: before === null,
      };
    },
  },
  ownership: {
    target: ({ fingerprint }) => fingerprint,
    destroySpec: CleanupSpecSchema,
    protect: ({ preventDestroy }) => preventDestroy ?? PREVENT_DESTROY_DEFAULT,
    checkHandoffAbsent: async (ctx, spec, key) =>
      (await identifyFile(ctx, key, spec)) === null,
    check: async ({ ctx, key, spec, destroySpec }) => {
      const observed = await probe(ctx, key, spec);
      if (observed && observed.identity !== destroySpec.identity) {
        throw new TerminalError("file incarnation changed");
      }
    },
    bind: ({ spec, applied, refreshed, previous }) =>
      applied.identity === refreshed.observed.identity &&
      (applied.created || previous.kind === "owned")
        ? {
            kind: "owned",
            destroySpec: { ssh: spec.ssh, identity: applied.identity },
          }
        : { kind: "unknown" },
    destroy: ({ ctx, key, spec }) => removeFile(ctx, key, spec),
  },

  destroy: {
    handler: async ({ ctx, key, spec }): Promise<{ destroyed: boolean }> => {
      const observed = await probe(ctx, key, spec);
      if (observed) {
        const result = await removeFile(ctx, key, {
          ssh: spec.ssh,
          identity: observed.identity,
        });
        if (result.outcome === "blocked") {
          throw new TerminalError(result.reason);
        }
      }
      return { destroyed: true };
    },
  },
  validateDestroy: ({ key, spec }) => {
    if (spec.preventDestroy ?? PREVENT_DESTROY_DEFAULT) {
      throw new TerminalError(`destroy prevented for ${key}`);
    }
  },
});
