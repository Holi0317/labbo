import type { ClientChannel, SFTPWrapper } from "ssh2";
import type { PooledConnection } from "./connection.ts";
import { runnerChannelResult, type RunnerRequest } from "./runner.ts";
import type { RemoteRunResult } from "./step.ts";

/** One channel run: a constant command plus its stdin and output policy. */
interface ChannelRun {
  /** Constant command string sent to the channel. */
  command: string;
  /** Wall-clock limit of the run, in seconds. */
  timeoutSec: number;
  /** Combined stdout and stderr limit. */
  maxBuffer: number;
  /** UTF-8 payload forwarded to the remote command's stdin. */
  stdin?: string;
  /** Runner request written before any stdin payload. */
  request?: RunnerRequest;
}

export function executeOnConnection(
  connection: PooledConnection,
  run: ChannelRun,
): Promise<RemoteRunResult> {
  const { promise, resolve, reject } = Promise.withResolvers<RemoteRunResult>();
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let outputBytes = 0;
  let exitCode: number | null = null;
  let channel: ClientChannel | undefined;
  let timer: NodeJS.Timeout | undefined;
  let settled = false;

  const result = (code: number | null): RemoteRunResult => ({
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8"),
    exitCode: code,
  });

  /** The first outcome settles the run; later ones are no-ops. */
  const complete = (outcome: () => void): void => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    outcome();
  };

  const fail = (error: Error): void =>
    complete(() => {
      channel?.close();
      reject(error);
    });

  const append = (target: Buffer[], data: Buffer | string): void => {
    if (settled) {
      return;
    }
    const chunk = typeof data === "string" ? Buffer.from(data) : data;
    outputBytes += chunk.length;
    if (outputBytes > run.maxBuffer) {
      fail(new Error(`SSH output exceeded ${run.maxBuffer} bytes`));
      return;
    }
    target.push(chunk);
  };

  if (run.timeoutSec > 0) {
    timer = setTimeout(() => {
      complete(() => {
        channel?.close();
        resolve(result(null));
      });
    }, run.timeoutSec * 1000);
  }

  runChannel().catch((error: unknown) => complete(() => reject(error)));
  return promise;

  async function runChannel(): Promise<void> {
    const openedChannel = Promise.withResolvers<ClientChannel>();
    connection.client.exec(run.command, (error, opened) => {
      if (error !== undefined) {
        openedChannel.reject(error);
      } else {
        openedChannel.resolve(opened);
      }
    });
    channel = await openedChannel.promise;
    const ch = channel;
    if (settled) {
      // A timeout settled the run while the channel was opening.
      ch.close();
      return;
    }

    ch.on("data", (data: Buffer | string) => append(stdout, data));
    ch.stderr.on("data", (data: Buffer | string) => append(stderr, data));
    ch.on("error", (error: Error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        run.stdin !== undefined &&
        (code === "EPIPE" || code === "ERR_STREAM_DESTROYED")
      ) {
        return;
      }
      fail(error);
    });
    ch.stderr.on("error", fail);
    ch.on("exit" as string, (code: number | null, signal?: string) => {
      exitCode = signal === undefined ? code : null;
    });

    const closed = Promise.withResolvers<void>();
    ch.once("close" as string, (code: number | null, signal?: string) => {
      // ssh2 replays the exit status on close if the host replied before
      // the listener above attached (e.g. in the packet that opened it).
      if (
        exitCode === null &&
        signal === undefined &&
        typeof code === "number"
      ) {
        exitCode = code;
      }
      closed.resolve();
    });
    if (run.request !== undefined) {
      ch.write(run.request.payload);
    }
    ch.end(run.stdin);
    await closed.promise;
    if (settled) {
      return;
    }
    if (connection.dead) {
      throw new Error("SSH connection closed before the command completed");
    }
    // The trailer, not the channel exit status, is the runner's answer.
    const outcome =
      run.request === undefined
        ? result(exitCode)
        : runnerChannelResult(run.request.nonce, stdout, stderr);
    complete(() => resolve(outcome));
  }
}

export function writeSftpOnce(
  connection: PooledConnection,
  remotePath: string,
  content: Buffer,
  timeoutSec: number,
): Promise<void> {
  return runSftpOnce(connection, "write", timeoutSec, (session, finish) => {
    session.writeFile(
      remotePath,
      content,
      { mode: 0o600, flag: "w" },
      (error) => finish(error ?? undefined),
    );
  });
}

export function unlinkSftpOnce(
  connection: PooledConnection,
  remotePath: string,
): Promise<void> {
  return runSftpOnce(connection, "unlink", 5, (session, finish) => {
    session.unlink(remotePath, (error) => {
      // SSH_FX_NO_SUCH_FILE: the upload never created a file, or it is gone.
      if (error && "code" in error && error.code === 2) {
        return finish();
      }
      finish(error ?? undefined);
    });
  });
}

function runSftpOnce(
  connection: PooledConnection,
  operation: string,
  timeoutSec: number,
  run: (session: SFTPWrapper, finish: (error?: Error) => void) => void,
): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  // The ssh2 runtime exposes end(); its current DefinitelyTyped surface omits it.
  let sftp: (SFTPWrapper & { end(): void }) | undefined;
  let settled = false;
  let timer: NodeJS.Timeout | undefined;

  const finish = (error?: Error): void => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    sftp?.end();
    if (error !== undefined) {
      reject(error);
    } else {
      resolve();
    }
  };

  if (timeoutSec > 0) {
    timer = setTimeout(() => {
      finish(new Error(`SFTP ${operation} timed out after ${timeoutSec}s`));
    }, timeoutSec * 1000);
  }

  connection.client.sftp((error, session) => {
    const opened = session as typeof sftp;
    if (settled) {
      opened?.end();
      return;
    }
    if (error !== undefined) {
      finish(error);
      return;
    }
    sftp = opened;
    session.on("error", finish);
    run(session, finish);
  });
  return promise;
}
