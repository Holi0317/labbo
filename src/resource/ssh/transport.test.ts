import { createServer, type Server, type Socket } from "node:net";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  unlinkSync,
  statSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Server as SshServer, utils, type Connection } from "ssh2";
import type { SshProfile } from "./profiles.ts";
import { RUNNER_SOURCE_PATH, runnerSha256 } from "./runner-install.ts";
import { RUNNER_VERSION } from "./runner.ts";
import { SshStepSchema, type SshStepInput } from "./step.ts";
import { exec as execNormalized, writeFile } from "./transport.ts";

function exec(
  profile: SshProfile,
  { stdin, ...input }: SshStepInput & { stdin?: string },
) {
  return execNormalized(profile, { ...SshStepSchema.parse(input), stdin });
}

/**
 * The tests run the real runner: the fake SSH server pipes each channel
 * into `/bin/sh -c <command>`, so `python3 <runner path>` executes
 * `labbo_runner.py` locally and the assertions cover the exact
 * wire protocol the target sees.
 */

const RUNNER = RUNNER_SOURCE_PATH;
const RUNNER_INVOCATION = `python3 '${RUNNER}'`;
const DIGEST_CHECK = `sha256sum -- '${RUNNER}'`;

// Public fixture, never for deployment. ssh2 1.17's Ed25519 generator
// can strip leading zero bytes from the public key and emit an invalid key.
const TEST_HOST_KEY = readFileSync(
  new URL("./transport.test-host-key", import.meta.url),
);
const parsedHostKey = utils.parseKey(TEST_HOST_KEY);
if (parsedHostKey instanceof Error || Array.isArray(parsedHostKey)) {
  throw new Error("invalid SSH host key fixture", { cause: parsedHostKey });
}
const TEST_HOST_KEY_FINGERPRINT = `SHA256:${createHash("sha256")
  .update(parsedHostKey.getPublicSSH())
  .digest("base64")
  .replace(/=+$/, "")}`;

/**
 * The subset of the ssh2 server-side SFTP stream that the fake server
 * responds to. SFTPv3 status codes used below: 0 is OK, 4 is FAILURE.
 */
interface SftpTestStream {
  handle(id: number, handle: Buffer): void;
  status(id: number, code: number): void;
  on(
    event: "OPEN",
    listener: (id: number, filename: string, pflags: number) => void,
  ): void;
  on(
    event: "WRITE",
    listener: (
      id: number,
      handle: Buffer,
      offset: number,
      data: Buffer,
    ) => void,
  ): void;
  on(event: "CLOSE", listener: (id: number, handle: Buffer) => void): void;
  on(event: "REMOVE", listener: (id: number, filename: string) => void): void;
}

/** One recorded channel: the constant command and the bytes sent to it. */
interface RecordedExec {
  command: string;
  stdin: Buffer[];
}

/** Decode the runner request one channel carried. */
function channelRequest(recorded: RecordedExec): {
  argv?: string[];
  [field: string]: unknown;
} {
  const input = Buffer.concat(recorded.stdin);
  const length = input.readUInt32BE(0);
  return JSON.parse(input.subarray(4, 4 + length).toString("utf8"));
}

/**
 * A server that accepts the connection and never speaks SSH, so the client
 * waits for the handshake and the authentication until its limit is reached.
 */
async function silentServer(
  connections: Set<Socket>,
): Promise<{ server: Server; port: number }> {
  const server = createServer((socket) => connections.add(socket));
  const { promise, resolve } = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", resolve);
  await promise;
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("missing address");
  }
  return { server, port: address.port };
}

function profileFor(port: number, connectTimeoutSec: number): SshProfile {
  return {
    host: "127.0.0.1",
    port,
    user: "root",
    hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
    connectTimeoutSec,
    sudo: false,
  };
}

/**
 * A server that records every channel and runs each command through
 * /bin/sh, so a test can both read the exact command string and exercise
 * the runner end to end.
 *
 * `recordOnly` records commands and exits 0 without running them, and SFTP
 * writes stay in memory; `respond` answers matching commands with fixed
 * stdout before that fallback; `stripSudo` runs `sudo -n` commands without
 * the prefix, for the hosts where the tests cannot use sudo.
 */
async function commandServer(
  options: {
    recordOnly?: boolean;
    stripSudo?: boolean;
    failWrite?: boolean;
    failRemove?: boolean;
    respond?: (command: string) => string | undefined;
  } = {},
): Promise<{
  profile: SshProfile;
  execs: RecordedExec[];
  staged: Map<string, Buffer>;
  removed: string[];
  close: () => void;
}> {
  const { recordOnly = false, respond } = options;
  const staged = new Map<string, Buffer>();
  const removed: string[] = [];
  const execs: RecordedExec[] = [];
  const clients = new Set<Connection>();
  const server = new SshServer({ hostKeys: [TEST_HOST_KEY] }, (client) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("exec", (acceptExec, _reject, info) => {
          const recorded: RecordedExec = { command: info.command, stdin: [] };
          execs.push(recorded);
          const runCommand =
            options.stripSudo === true && info.command.startsWith("sudo -n ")
              ? info.command.slice("sudo -n ".length)
              : info.command;
          const stream = acceptExec();
          stream.on("data", (data: Buffer | string) =>
            recorded.stdin.push(Buffer.from(data)),
          );
          const canned = respond?.(runCommand);
          if (canned !== undefined) {
            if (canned !== "") {
              stream.write(canned);
            }
            stream.exit(0);
            stream.end();
            return;
          }
          if (recordOnly) {
            // Behave like a healthy runner for runner invocations: answer
            // with a result trailer built from the request's nonce. A
            // bootstrap command carries no request and exits plainly.
            stream.once("end", () => {
              const input = Buffer.concat(recorded.stdin);
              if (input.length >= 4) {
                const length = input.readUInt32BE(0);
                if (input.length >= 4 + length) {
                  const request = JSON.parse(
                    input.subarray(4, 4 + length).toString("utf8"),
                  ) as { nonce?: string };
                  if (typeof request.nonce === "string") {
                    stream.stderr.write(
                      Buffer.from(
                        `\0offswamp:${request.nonce}:` +
                          JSON.stringify({
                            v: RUNNER_VERSION,
                            exitCode: 0,
                            signal: null,
                            timedOut: false,
                          }) +
                          "\n",
                        "utf8",
                      ),
                    );
                  }
                }
              }
              stream.exit(0);
              stream.end();
            });
            return;
          }
          const child = spawn("/bin/sh", ["-c", runCommand]);
          stream.pipe(child.stdin);
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.on("close", (code) => {
            stream.exit(code ?? 1);
            stream.end();
          });
        });
        session.on("sftp", (acceptSftp) => {
          const sftp = acceptSftp() as unknown as SftpTestStream;
          // SFTPv3 status codes: SSH_FX_OK and SSH_FX_FAILURE.
          const OK = 0;
          const NO_SUCH_FILE = 2;
          const FAILURE = 4;
          const entries = new Map<
            string,
            { filename: string; fd?: number; chunks: Array<[number, Buffer]> }
          >();
          let nextHandle = 0;
          sftp.on("OPEN", (id, filename) => {
            try {
              const handle = String(nextHandle++);
              entries.set(handle, {
                filename,
                fd: recordOnly ? undefined : openSync(filename, "w"),
                chunks: [],
              });
              sftp.handle(id, Buffer.from(handle));
            } catch {
              sftp.status(id, FAILURE);
            }
          });
          sftp.on("WRITE", (id, handle, offset, data) => {
            const entry = entries.get(String(handle));
            if (entry === undefined) {
              sftp.status(id, FAILURE);
              return;
            }
            if (entry.fd === undefined) {
              entry.chunks.push([offset, data]);
            } else {
              writeSync(entry.fd, data, 0, data.length, offset);
            }
            sftp.status(id, options.failWrite ? FAILURE : OK);
          });
          sftp.on("CLOSE", (id, handle) => {
            const entry = entries.get(String(handle));
            if (entry !== undefined) {
              if (entry.fd !== undefined) {
                closeSync(entry.fd);
              } else {
                staged.set(
                  entry.filename,
                  Buffer.concat(
                    entry.chunks
                      .sort(([a], [b]) => a - b)
                      .map(([, data]) => data),
                  ),
                );
              }
              entries.delete(String(handle));
            }
            sftp.status(id, OK);
          });
          sftp.on("REMOVE", (id, filename) => {
            removed.push(filename);
            if (options.failRemove) {
              sftp.status(id, FAILURE);
            } else if (recordOnly) {
              sftp.status(id, staged.delete(filename) ? OK : NO_SUCH_FILE);
            } else {
              try {
                unlinkSync(filename);
                sftp.status(id, OK);
              } catch (error) {
                sftp.status(
                  id,
                  (error as NodeJS.ErrnoException).code === "ENOENT"
                    ? NO_SUCH_FILE
                    : FAILURE,
                );
              }
            }
          });
        });
      });
    });
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", resolve);
  await promise;
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("missing address");
  }
  return {
    profile: {
      ...profileFor(address.port, 1),
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      runnerPath: RUNNER,
    },
    execs,
    staged,
    removed,
    close: () => {
      for (const client of clients) {
        client.end();
      }
      server.close();
    },
  };
}

describe("silent SSH server", () => {
  let connections: Set<Socket>;
  let server: Server;
  let port: number;

  beforeEach(async () => {
    connections = new Set();
    ({ server, port } = await silentServer(connections));
  });

  afterEach(async () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    for (const connection of connections) {
      connection.destroy();
    }
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
    await promise;
  });

  it("a connection that never authenticates fails after its limit", async ({
    expect,
  }) => {
    const started = Date.now();
    await expect(() =>
      exec(profileFor(port, 1), { run: { argv: ["true"] }, timeoutSec: 30 }),
    ).rejects.toThrow(
      /SSH connection to root@127\.0\.0\.1:\d+ did not complete within 1s/,
    );
    const elapsed = Date.now() - started;
    expect(
      elapsed,
      `the connection limit was not applied (waited ${elapsed}ms)`,
    ).toBeLessThan(10_000);
  });

  it("a connection that never authenticates asks for attention", async ({
    expect,
  }) => {
    await expect(() =>
      exec(profileFor(port, 1), { run: { argv: ["true"] }, timeoutSec: 30 }),
    ).rejects.toThrow(/the host may require interactive authentication/);
  });
});

describe("privilege", () => {
  it("the profile decides whether the runner runs privileged", async ({
    expect,
  }) => {
    const server = await commandServer({ stripSudo: true });
    try {
      const privileged = { ...server.profile, sudo: true };
      const result = await exec(privileged, {
        run: { argv: ["printf", "%s", "hi"] },
      });
      expect(result.stdout).toBe("hi");
      expect(server.execs[0]?.command).toBe(`sudo -n ${DIGEST_CHECK}`);
      expect(server.execs[1]?.command).toBe(`sudo -n ${RUNNER_INVOCATION}`);

      // Same pooled connection: the runner stays verified, only the
      // invocation privilege differs.
      const plain = await exec(server.profile, {
        run: { argv: ["printf", "%s", "hi"] },
      });
      expect(plain.stdout).toBe("hi");
      expect(server.execs[2]?.command).toBe(RUNNER_INVOCATION);
    } finally {
      server.close();
    }
  });
});

it("carries remote data in the request, never in shell source", async ({
  expect,
}) => {
  const server = await commandServer();
  try {
    const value = "quote' $(echo injected) ; --";
    const result = await exec(server.profile, {
      run: { argv: ["printf", "%s", value] },
    });
    expect(result.stdout).toBe(value);
    const scripted = await exec(server.profile, {
      run: { script: 'printf "%s" "$INPUT"' },
      env: { INPUT: value },
    });
    expect(scripted.stdout).toBe(value);

    // Every channel command is one of the two constant strings, and the
    // hostile value travels inside the request JSON.
    const commands = new Set(server.execs.map((recorded) => recorded.command));
    expect(commands).toEqual(new Set([DIGEST_CHECK, RUNNER_INVOCATION]));
    const request = channelRequest(server.execs[1]!);
    expect(request.argv?.[2]).toBe(value);

    const failed = await exec(server.profile, {
      run: { argv: ["/bin/sh", "-c", "exit 3"] },
    });
    expect(failed.exitCode).toBe(3);
  } finally {
    server.close();
  }
});

it("stages scripts and runs them under the named interpreter", async ({
  expect,
}) => {
  const server = await commandServer();
  try {
    // Default: hardened bash on a staged file. Errexit stops the script at
    // the first failure, pipefail fails the pipeline, and $0 names the
    // private file the runner staged for this invocation.
    const staged = await exec(server.profile, {
      run: { script: "printf '%s' $0" },
    });
    expect(staged.stdout).toMatch(/labbo-script-/);
    const errexit = await exec(server.profile, {
      run: { script: "printf before; false; printf after" },
    });
    expect(errexit.stdout).toBe("before");
    expect(errexit.exitCode).toBe(1);
    const pipefail = await exec(server.profile, {
      run: { script: "false | true" },
    });
    expect(pipefail.exitCode).not.toBe(0);

    const sh = await exec(server.profile, {
      run: { script: "printf sh", shell: "sh" },
    });
    expect(sh.stdout).toBe("sh");

    const python = await exec(server.profile, {
      run: {
        script: "import sys; print(sys.version_info[0])",
        shell: "python",
      },
    });
    expect(python.stdout.trim()).toBe("3");
  } finally {
    server.close();
  }
});

it.for([
  { argv: ["cat"] },
  {
    script: "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())",
    shell: "python" as const,
  },
])(
  "sends exact stdin bytes after the runner request (%j)",
  async (run, { expect }) => {
    const server = await commandServer();
    try {
      const stdin = "first\r\nsecond\0é\n";
      const result = await exec(server.profile, { run, stdin });
      expect(result).toEqual({ stdout: stdin, stderr: "", exitCode: 0 });
      const recorded = Buffer.concat(server.execs.at(-1)!.stdin);
      const bodyOffset = 4 + recorded.readUInt32BE(0);
      expect(recorded.subarray(bodyOffset)).toEqual(Buffer.from(stdin));
    } finally {
      server.close();
    }
  },
);

it("honors a signaled runner result even when the SSH channel exits zero", async ({
  expect,
}) => {
  const server = await commandServer();
  try {
    const result = await exec(server.profile, {
      run: {
        shell: "python",
        script: "import os, signal; os.kill(os.getpid(), signal.SIGTERM)",
      },
    });
    expect(result).toEqual({ stdout: "", stderr: "", exitCode: null });
  } finally {
    server.close();
  }
});

it("times out a command without closing the pooled connection", async ({
  expect,
}) => {
  const server = await commandServer();
  try {
    const result = await exec(server.profile, {
      run: { shell: "python", script: "import time; time.sleep(10)" },
      timeoutSec: 1,
    });
    expect(result.exitCode).toBeNull();

    const next = await exec(server.profile, {
      run: { argv: ["printf", "still connected"] },
    });
    expect(next).toEqual({
      stdout: "still connected",
      stderr: "",
      exitCode: 0,
    });
    expect(
      server.execs.filter(({ command }) => command === DIGEST_CHECK),
    ).toHaveLength(1);
  } finally {
    server.close();
  }
});

it("applies the smaller stdin output limit to stdout and stderr combined", async ({
  expect,
}) => {
  const server = await commandServer();
  const run = {
    shell: "python" as const,
    script:
      "import sys; sys.stdout.write('o' * 600_000); sys.stderr.write('e' * 600_000)",
  };
  try {
    await expect(exec(server.profile, { run, stdin: "" })).rejects.toThrow(
      "SSH output exceeded 1048576 bytes",
    );
    const result = await exec(server.profile, { run });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toHaveLength(600_000);
    expect(result.stderr).toHaveLength(600_000);
  } finally {
    server.close();
  }
});

describe("runner bootstrap", () => {
  it("installs the runner when the digest does not match", async ({
    expect,
  }) => {
    const server = await commandServer();
    try {
      const directory = mkdtempSync(join(tmpdir(), "labbo-runner-"));
      const target = join(directory, "runner.py");
      const staging = `/tmp/.labbo-runner.${runnerSha256().slice(0, 8)}`;
      const result = await exec(
        { ...server.profile, runnerPath: target },
        { run: { argv: ["printf", "%s", "ok"] } },
      );
      expect(result.stdout).toBe("ok");
      expect(readFileSync(target, "utf8")).toBe(readFileSync(RUNNER, "utf8"));
      expect(statSync(target).mode & 0o777).toBe(0o755);
      expect(existsSync(staging)).toBe(false);
      expect(server.execs.map((recorded) => recorded.command)).toEqual([
        `sha256sum -- '${target}'`,
        `install -d -m 0755 -- '${directory}'`,
        `install -m 0755 -- '${staging}' '${target}'`,
        `rm -f -- '${staging}'`,
        `sha256sum -- '${target}'`,
        `python3 '${target}'`,
      ]);

      // The connection keeps the verification: the next command is a
      // single runner invocation.
      const second = await exec(
        { ...server.profile, runnerPath: target },
        { run: { argv: ["true"] } },
      );
      expect(second.exitCode).toBe(0);
      expect(server.execs.at(-1)?.command).toBe(`python3 '${target}'`);
    } finally {
      server.close();
    }
  });

  it("refuses to run a command when the runner does not converge", async ({
    expect,
  }) => {
    const server = await commandServer({ recordOnly: true });
    try {
      const target = join(
        mkdtempSync(join(tmpdir(), "labbo-runner-")),
        "runner.py",
      );
      await expect(
        exec(
          { ...server.profile, runnerPath: target },
          { run: { argv: ["true"] } },
        ),
      ).rejects.toThrow(/did not converge/);
    } finally {
      server.close();
    }
  });
});

describe("writeFile", () => {
  it("stages over SFTP and installs the file through the runner", async ({
    expect,
  }) => {
    const server = await commandServer();
    try {
      const dest = join(mkdtempSync(join(tmpdir(), "labbo-ssh-")), "dest.conf");
      await writeFile(server.profile, dest, "managed content\n", {
        mode: "0640",
        timeoutSec: 300,
      });
      expect(readFileSync(dest, "utf8")).toBe("managed content\n");
      expect(statSync(dest).mode & 0o7777).toBe(0o640);
      expect(server.execs).toHaveLength(2);
      expect(server.execs[0]?.command).toBe(DIGEST_CHECK);
      expect(server.execs[1]?.command).toBe(RUNNER_INVOCATION);
      const install = channelRequest(server.execs[1]!);
      const staging = install.argv?.[4] ?? "";
      expect(staging).toMatch(/^\/tmp\/labbo-upload-[0-9a-f-]+$/);
      expect(install.argv).toEqual([
        "install",
        "-m",
        "0640",
        "--",
        staging,
        dest,
      ]);
      expect(server.removed).toEqual([staging]);
      expect(existsSync(staging)).toBe(false);
    } finally {
      server.close();
    }
  });

  it("carries a setgid mode, owner, and group into the install", async ({
    expect,
  }) => {
    // The digest check is answered so the bootstrap does not try to
    // install; the install itself is recorded, not run, because the
    // destination is a system path.
    const server = await commandServer({
      recordOnly: true,
      respond: (command) =>
        command.startsWith("sha256sum -- ")
          ? `${runnerSha256()}  runner\n`
          : undefined,
    });
    try {
      await writeFile(server.profile, "/etc/labbo-test.conf", "content\n", {
        mode: "2755",
        owner: "0",
        group: "0",
        timeoutSec: 45,
      });
      const install = channelRequest(server.execs[1]!);
      const staging = install.argv?.[8] ?? "";
      expect(staging).toMatch(/^\/tmp\/labbo-upload-[0-9a-f-]+$/);
      expect(install.argv).toEqual([
        "install",
        "-m",
        "2755",
        "-o",
        "0",
        "-g",
        "0",
        "--",
        staging,
        "/etc/labbo-test.conf",
      ]);
      expect(server.removed).toEqual([staging]);
      expect(server.staged.has(staging)).toBe(false);
    } finally {
      server.close();
    }
  });

  it.each([
    {
      failWrite: true,
      failRemove: false,
      failInstall: false,
      error: /Failure/,
    },
    {
      failWrite: false,
      failRemove: false,
      failInstall: true,
      error: /install/,
    },
    { failWrite: false, failRemove: true, failInstall: true, error: /install/ },
    {
      failWrite: false,
      failRemove: true,
      failInstall: false,
      error: /Unable to remove staged SSH upload/,
    },
  ])(
    "cleans up after upload or placement ($error)",
    async ({ failWrite, failRemove, failInstall, error }) => {
      const server = await commandServer({ failWrite, failRemove });
      const dir = mkdtempSync(join(tmpdir(), "labbo-ssh-"));
      const dest = join(
        dir,
        ...(failInstall ? ["missing", "destination"] : ["destination"]),
      );
      try {
        await expect(
          writeFile(server.profile, dest, "staged-only-content", {
            mode: "0600",
            timeoutSec: 5,
          }),
        ).rejects.toThrow(error);
        expect(existsSync(dest)).toBe(!failWrite && !failInstall);
        expect(server.removed).toEqual([
          expect.stringMatching(/^\/tmp\/labbo-upload-/),
        ]);
        expect(existsSync(server.removed[0]!)).toBe(failRemove);
      } finally {
        if (failRemove && server.removed[0] && existsSync(server.removed[0])) {
          unlinkSync(server.removed[0]);
        }
        server.close();
      }
    },
  );
});
