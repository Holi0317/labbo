import { Client, type ConnectConfig } from "ssh2";
import { sha256 } from "../../common/checksum.ts";
import type { SshProfile } from "./profiles.ts";

export interface PooledConnection {
  readonly client: Client;
  readonly target: string;
  readonly dead: boolean;
}

/** Pooled connections, one per target, keyed by user, host and port. */
const connections = new Map<string, Promise<PooledConnection>>();

function hostFingerprint(key: Buffer): string {
  const digest = sha256(key, "base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
}

/**
 * A connection timeout usually means the host authenticates interactively
 * and nobody answered, so the message names that case.
 */
function connectionError(
  target: string,
  connectTimeoutSec: number,
  error: Error,
): Error {
  const timedOut =
    ("level" in error && error.level === "client-timeout") ||
    error.message.includes("Timed out while waiting for handshake");
  if (timedOut) {
    return new Error(
      `SSH connection to ${target} did not complete within ${connectTimeoutSec}s; the host may require interactive authentication`,
      { cause: error },
    );
  }
  return new Error(`SSH connection to ${target} failed: ${error.message}`, {
    cause: error,
  });
}

export function connectionFor(profile: SshProfile): Promise<PooledConnection> {
  const target = `${profile.user}@${profile.host}:${profile.port}`;
  const cached = connections.get(target);
  if (cached !== undefined) {
    return cached;
  }

  const client = new Client();
  const {
    promise: ready,
    resolve,
    reject,
  } = Promise.withResolvers<PooledConnection>();
  let settled = false;
  const connection = { client, target, dead: false };

  const invalidate = (error: Error): void => {
    if (connection.dead) {
      return;
    }
    connection.dead = true;
    if (connections.get(target) === ready) {
      connections.delete(target);
    }
    if (!settled) {
      settled = true;
      reject(connectionError(target, profile.connectTimeoutSec, error));
    }
  };

  client.once("ready", () => {
    if (connection.dead) {
      return;
    }
    settled = true;
    resolve(connection);
  });
  client.on("error", invalidate);
  client.once("close", () => invalidate(new Error("SSH connection closed")));

  const config: ConnectConfig = {
    host: profile.host,
    port: profile.port,
    username: profile.user,
    // Covers connecting, the key exchange, and the authentication.
    readyTimeout: profile.connectTimeoutSec * 1000,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 3,
    algorithms: { serverHostKey: ["ssh-ed25519"] },
    hostVerifier: (key: Buffer) =>
      hostFingerprint(key) === profile.hostKeyFingerprint,
  };

  connections.set(target, ready);
  try {
    client.connect(config);
  } catch (error) {
    invalidate(error instanceof Error ? error : new Error(String(error)));
  }
  return ready;
}

export async function withConnection<T>(
  profile: SshProfile,
  operation: (connection: PooledConnection) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const connection = await connectionFor(profile);
    try {
      return await operation(connection);
    } catch (error) {
      if (!connection.dead || attempt === 1) {
        throw error;
      }
    }
  }
  throw new Error("SSH operation exhausted its retry");
}
