import { randomBytes } from "node:crypto";
import * as z from "zod";
import type { RemoteRunResult, SshStepOutput } from "./step.ts";

/**
 * The v2 wire protocol of `runner/offswamp_runner.py`. The constant runner
 * command is sent separately; dynamic command data crosses the channel in
 * the length-prefixed request.
 */

/** Wire protocol version shared by the runner and this controller. */
export const RUNNER_VERSION = 2;

/** A runner request with the nonce that identifies its result trailer. */
export interface RunnerRequest {
  /** Nonce carried by the request and echoed in the result trailer. */
  nonce: string;
  /** UTF-8 JSON for `RunnerRequestDocument`, prefixed with its u32be byte length. */
  payload: Buffer;
}

/**
 * Request JSON emitted by the controller. Keep this in sync with
 * `parse_request` and `validate_request` in `runner/offswamp_runner.py`.
 * Child stdin follows the JSON as separate channel bytes.
 */
interface RunnerRequestDocument {
  v: typeof RUNNER_VERSION;
  nonce: string;
  argv: readonly string[];
  script?: string;
  env?: Record<string, string>;
  cwd?: string;
  umask?: string;
  timeoutMs: number;
}

/**
 * Build one runner request: dynamic data stays in the JSON document, never
 * in shell source.
 */
export function buildRunnerRequest({
  run,
  env,
  cwd,
  umask,
  timeoutSec,
}: SshStepOutput): RunnerRequest {
  const nonce = randomBytes(8).toString("hex");
  const request: RunnerRequestDocument = {
    v: RUNNER_VERSION,
    nonce,
    argv: run.argv ?? run.shell,
    script: run.script,
    env: env !== undefined && Object.keys(env).length > 0 ? env : undefined,
    cwd,
    umask,
    timeoutMs: timeoutSec * 1000,
  };

  const json = Buffer.from(JSON.stringify(request), "utf8");
  const payload = Buffer.alloc(4 + json.length);
  payload.writeUInt32BE(json.length, 0);
  payload.set(json, 4);
  return { nonce, payload };
}

/** Result document the runner appends to stderr after the child output. */
export const RunnerResultSchema = z.strictObject({
  /** Protocol version of the runner that produced the result. */
  v: z.number().int(),
  exitCode: z.number().int().nullable(),
  signal: z.string().nullable(),
  timedOut: z.boolean(),
  /** Runner-level failure message; the child never ran. */
  error: z.string().optional(),
});

export type RunnerResult = z.infer<typeof RunnerResultSchema>;

/** A parsed result trailer together with the child stderr in front of it. */
export interface RunnerOutcome {
  result: RunnerResult;
  stderr: Buffer;
}

/**
 * Find the result trailer by nonce at the end of the remote stderr and
 * split it off. Child output cannot be mistaken for the trailer: the nonce
 * is random per request and never reaches the child.
 */
export function parseRunnerTrailer(
  remoteStderr: Buffer,
  nonce: string,
): RunnerOutcome | null {
  const marker = Buffer.from(`\0offswamp:${nonce}:`, "utf8");
  const index = remoteStderr.lastIndexOf(marker);
  if (index === -1) return null;
  let trailer = remoteStderr.subarray(index + marker.length).toString("utf8");
  if (trailer.endsWith("\n")) trailer = trailer.slice(0, -1);
  let result: unknown;
  try {
    result = JSON.parse(trailer);
  } catch {
    return null;
  }
  return {
    result: RunnerResultSchema.parse(result),
    stderr: remoteStderr.subarray(0, index),
  };
}

/**
 * Map one runner invocation to its result, stripping the trailer while
 * keeping the child output in front of it intact.
 */
export function runnerChannelResult(
  nonce: string,
  stdout: Buffer[],
  stderr: Buffer[],
): RemoteRunResult {
  const remoteStderr = Buffer.concat(stderr);
  const outcome = parseRunnerTrailer(remoteStderr, nonce);
  if (outcome === null) {
    throw new Error(
      "the remote runner did not report a result; it may be missing or " +
        `outdated on the target. stderr: ${remoteStderr.toString("utf8").slice(-500)}`,
    );
  }
  const { result, stderr: childStderr } = outcome;
  if (result.v !== RUNNER_VERSION) {
    throw new Error(
      `remote runner protocol mismatch: target reports v${result.v}, ` +
        `controller expects v${RUNNER_VERSION}. Reinstall the runner.`,
    );
  }
  if (result.error !== undefined) {
    throw new Error(`the remote runner rejected the request: ${result.error}`);
  }
  return {
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: childStderr.toString("utf8"),
    exitCode: result.exitCode,
  };
}
