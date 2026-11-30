/**
 * One SSH connection to a user's server: in-process ssh2 (no ssh.exe on
 * Windows), the host key trusted on first use and refused if it changes,
 * commands with a time limit and an output cap, and files over SFTP. Secrets
 * reach only ssh2's authentication and a command's stdin, never its argv.
 */
import { createHash } from "node:crypto";

import { Client, type ConnectConfig, type SFTPWrapper } from "ssh2";

/**
 * A failure worded for the agent to pass on (in the user's language). `kind`
 * names it for the form card, which shows it translated (servers.errors.*).
 */
export type ServerErrorKind =
  | "auth"
  | "notFound"
  | "refused"
  | "unreachable"
  | "timeout"
  | "passphrase"
  | "badKey"
  | "hostKey"
  | "other";

export class ServerError extends Error {
  constructor(
    message: string,
    readonly kind: ServerErrorKind = "other"
  ) {
    super(message);
  }
}

export interface ServerAuth {
  password?: string;
  key?: string;
  passphrase?: string;
}

export interface ServerAddress {
  host: string;
  port: number;
  user: string;
}

export const fingerprintOf = (key: Buffer): string =>
  `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

const friendly = (
  error: Error & { code?: string; level?: string },
  name: string
): ServerError => {
  if (error instanceof ServerError) return error;
  if (error.level === "client-authentication")
    return new ServerError(
      `${name} did not accept this user name and password or key. If it changed, the user can remove the server in Settings and add it again.`,
      "auth"
    );
  switch (error.code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return new ServerError(
        `No server named ${name}'s address was found.`,
        "notFound"
      );
    case "ECONNREFUSED":
      return new ServerError(
        `${name} refused the connection: SSH is not running on that port, or a firewall blocks it.`,
        "refused"
      );
    case "ETIMEDOUT":
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return new ServerError(
        `${name} could not be reached over the network.`,
        "unreachable"
      );
  }
  if (/timed out/i.test(error.message))
    return new ServerError(`${name} did not answer in time.`, "timeout");
  if (/passphrase|encrypted|bad decrypt/i.test(error.message))
    return new ServerError(
      `The saved key for ${name} needs a passphrase, or the saved passphrase is wrong.`,
      "passphrase"
    );
  if (/cannot parse privatekey|unsupported key format/i.test(error.message))
    return new ServerError(
      `The saved key for ${name} is not a private key.`,
      "badKey"
    );
  return new ServerError(`SSH to ${name} failed: ${error.message}`);
};

export interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/** Keeps the start and the end of long output, and says what was left out. */
class Capped {
  private head = "";
  private tail = "";
  private dropped = 0;
  constructor(private readonly half: number) {}
  push(text: string) {
    if (this.head.length < this.half) {
      const room = this.half - this.head.length;
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    if (!text) return;
    this.tail += text;
    if (this.tail.length > this.half) {
      this.dropped += this.tail.length - this.half;
      this.tail = this.tail.slice(-this.half);
    }
  }
  toString() {
    return this.dropped > 0
      ? `${this.head}\n[... ${this.dropped} characters left out ...]\n${this.tail}`
      : this.head + this.tail;
  }
}

export class ServerConnection {
  private constructor(
    private readonly client: Client,
    private readonly name: string
  ) {}

  /**
   * `trusted` is the fingerprint saved for this server, or null the first
   * time; `remember` is told a first-seen key once the login works.
   */
  static open(
    name: string,
    address: ServerAddress,
    auth: ServerAuth,
    trusted: string | null,
    remember: (fingerprint: string) => void
  ): Promise<ServerConnection> {
    const client = new Client();
    let seen: string | null = null;
    let changed = false;
    const config: ConnectConfig = {
      host: address.host,
      port: address.port,
      username: address.user,
      readyTimeout: 20_000,
      keepaliveInterval: 15_000,
      ...(auth.key
        ? { privateKey: auth.key, passphrase: auth.passphrase }
        : { password: auth.password }),
      hostVerifier: (key: Buffer) => {
        seen = fingerprintOf(key);
        changed = trusted != null && trusted !== seen;
        return !changed;
      },
    };
    return new Promise((resolve, reject) => {
      client.once("ready", () => {
        if (trusted == null && seen != null) remember(seen);
        resolve(new ServerConnection(client, name));
      });
      client.once("error", (error) =>
        reject(
          changed
            ? new ServerError(
                `${name}'s identity (host key) changed since it was saved: it is now ${seen}, saved ${trusted}. ` +
                  "Someone may be intercepting the connection, so nothing was sent. If the server was " +
                  "reinstalled, the user can remove it in Settings and add it again.",
                "hostKey"
              )
            : friendly(error, name)
        )
      );
      try {
        client.connect(config);
      } catch (error) {
        reject(friendly(error as Error, name));
      }
    });
  }

  /**
   * Runs `command` through `sh -c` under `timeout`, with `input` on stdin.
   * Output (stdout and stderr together) is capped to `cap` characters.
   */
  run(
    command: string,
    { seconds, cap, input }: { seconds: number; cap: number; input?: string }
  ): Promise<RunResult> {
    const quoted = `'${command.replaceAll("'", `'\\''`)}'`;
    const wrapped = `timeout -k 5 ${seconds} sh -c ${quoted}`;
    return new Promise((resolve, reject) => {
      this.client.exec(wrapped, (error, channel) => {
        if (error) return reject(friendly(error, this.name));
        const output = new Capped(Math.floor(cap / 2));
        let timedOut = false;
        // The remote `timeout` stops it; this is for a server without one.
        const guard = setTimeout(
          () => {
            timedOut = true;
            channel.close();
          },
          (seconds + 10) * 1000
        );
        channel.on("data", (d: Buffer) => output.push(d.toString("utf8")));
        channel.stderr.on("data", (d: Buffer) =>
          output.push(d.toString("utf8"))
        );
        channel.on("close", (code: number | null) => {
          clearTimeout(guard);
          resolve({
            code,
            output: output.toString(),
            timedOut: timedOut || code === 124 || code === 137,
          });
        });
        channel.end(input ?? "");
      });
    });
  }

  private sftp(): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) =>
      this.client.sftp((error, sftp) =>
        error ? reject(friendly(error, this.name)) : resolve(sftp)
      )
    );
  }

  async readFile(path: string, limit: number): Promise<Buffer> {
    const sftp = await this.sftp();
    try {
      const size = await new Promise<number>((resolve, reject) =>
        sftp.stat(path, (error, stats) =>
          error ? reject(error) : resolve(stats.size)
        )
      );
      if (size > limit)
        throw new ServerError(
          `${path} is ${size} bytes, too big to read whole (limit ${limit}). Use server_run with head, tail or grep.`
        );
      return await new Promise<Buffer>((resolve, reject) =>
        sftp.readFile(path, (error, data) =>
          error ? reject(error) : resolve(data)
        )
      );
    } catch (error) {
      throw sftpError(error, path);
    } finally {
      sftp.end();
    }
  }

  async writeFile(path: string, data: string): Promise<void> {
    const sftp = await this.sftp();
    try {
      await new Promise<void>((resolve, reject) =>
        sftp.writeFile(path, data, (error) =>
          error ? reject(error) : resolve()
        )
      );
    } catch (error) {
      throw sftpError(error, path);
    } finally {
      sftp.end();
    }
  }

  close(): void {
    this.client.end();
  }
}

const sftpError = (error: unknown, path: string): Error => {
  if (error instanceof ServerError) return error;
  const code = (error as { code?: number }).code;
  if (code === 2) return new ServerError(`${path} does not exist.`);
  if (code === 3)
    return new ServerError(
      `No permission for ${path} as this user. If the user saved a password, server_run with sudo can do it; otherwise tell the user.`
    );
  return new ServerError(`${path}: ${(error as Error).message}`);
};
