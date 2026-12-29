import * as z from "zod";
import { EnvironKeySchema, ProcExitCodeSchema, UmaskSchema } from "./unix.ts";

const SCRIPT_INTERPRETERS = {
  bash: ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "{0}"],
  sh: ["sh", "-e", "{0}"],
  python: ["python3", "{0}"],
} as const;

type Interpreter = keyof typeof SCRIPT_INTERPRETERS;

function hasScriptPlaceholder(argv: readonly string[]): boolean {
  const first = argv.indexOf("{0}");
  return first !== -1 && first === argv.lastIndexOf("{0}");
}

// Presets are static; check them once rather than on every script invocation.
for (const [name, argv] of Object.entries(SCRIPT_INTERPRETERS)) {
  if (!hasScriptPlaceholder(argv)) {
    throw new Error(
      `Script interpreter preset '${name}' needs exactly one '{0}' word`,
    );
  }
}

/** Interpreter preset or custom argv template for a remote script. */
const ShellSchema = z
  .union([
    z.enum(Object.keys(SCRIPT_INTERPRETERS) as Interpreter[]),
    z.array(z.string()).refine(hasScriptPlaceholder, {
      message:
        "A custom script interpreter template needs exactly one '{0}' word",
    }),
  ])
  .default("bash")
  .transform((shell): readonly string[] =>
    typeof shell === "string" ? SCRIPT_INTERPRETERS[shell] : shell,
  );

/**
 * Specify what to execute. This means either argv or script + shell.
 */
const RunSchema = z.union([
  z.strictObject({
    script: z.never().optional(),
    shell: z.never().optional(),
    argv: z
      .array(z.string())
      .min(1)
      .refine((argv) => argv[0] !== "" && !argv.includes("{0}")),
  }),
  z.strictObject({
    argv: z.never().optional(),
    script: z.string().min(1),
    shell: ShellSchema,
  }),
]);

/** Positive remote operation timeout in seconds, defaulting to five minutes. */
export const SshTimeoutSchema = z.int().positive().default(300);

/** Remote command and the execution options passed to the SSH runner. */
export const SshStepSchema = z.strictObject({
  run: RunSchema,
  /** Overrides for the runner's base environment. */
  env: z.record(EnvironKeySchema, z.string()).optional(),
  /** Working directory of the remote process. */
  cwd: z.string().min(1).optional(),
  umask: UmaskSchema.optional(),
  /** Wall-clock limit in seconds. */
  timeoutSec: SshTimeoutSchema,
  /** Exit codes accepted in addition to zero, or "any" for any normal exit. */
  okExitCodes: z
    .union([z.array(ProcExitCodeSchema), z.literal("any")])
    .default([]),
});
export type SshStepInput = z.input<typeof SshStepSchema>;
export type SshStepOutput = z.output<typeof SshStepSchema>;

export interface RemoteRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

class ExecFailure extends Error {
  public readonly result: RemoteRunResult;

  public constructor(message: string, result: RemoteRunResult) {
    super(message);
    this.name = "ExecFailure";
    this.result = result;
  }
}

/** Reject timeouts and signals, and any nonzero exit the caller did not allow. */
export function assertOk(
  command: string,
  result: RemoteRunResult,
  okExitCodes?: number[] | "any",
): void {
  if (result.exitCode === null) {
    throw new Error(`exec did not complete (timeout/kill): ${command}`);
  }
  if (
    result.exitCode !== 0 &&
    okExitCodes !== "any" &&
    !okExitCodes?.includes(result.exitCode)
  ) {
    throw new ExecFailure(
      `command failed (exit ${result.exitCode})\nstderr: ${result.stderr.trim()}`,
      result,
    );
  }
}
