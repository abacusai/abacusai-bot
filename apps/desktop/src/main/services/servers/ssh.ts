/**
 * One SSH connection to a user's server: in-process ssh2 (no ssh.exe on
 * Windows), the host key trusted on first use and refused if it changes,
 * commands with a time limit and an output cap, and files over SFTP. Secrets
 * reach only ssh2's authentication and a command's stdin, never its argv.
 */
import { createHash, randomBytes } from "node:crypto";

import ssh2, { Client, type ConnectConfig, type SFTPWrapper } from "ssh2";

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
  | "puttyKey"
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
    // ssh2 reads only old PuTTY keys (v2, RSA/DSA); say how to convert the rest.
    if (auth.key?.startsWith("PuTTY-User-Key-File-")) {
      const parsed = ssh2.utils.parseKey(auth.key!, auth.passphrase);
      if (
        parsed instanceof Error &&
        !/no passphrase|bad passphrase/i.test(parsed.message)
      ) {
        // A passphrase typed for a key that has none.
        if (
          auth.passphrase &&
          !(ssh2.utils.parseKey(auth.key!) instanceof Error)
        )
          auth = { key: auth.key };
        else
          return Promise.reject(
            new ServerError(
              "This is a PuTTY key (.ppk), which can't be used as it is. Open it in PuTTYgen, choose Conversions > Export OpenSSH key, and paste the exported key instead.",
              "puttyKey"
            )
          );
      }
    }
    const client = new Client();
    let seen: string | null = null;
    let changed = false;
    const config: ConnectConfig = {
      host: address.host,
      port: address.port,
      username: address.user,
      readyTimeout: 10_000,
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
   * Runs `command` through `sh -c` with `input` on stdin, stopped after
   * `seconds`: by `timeout` where the server has it, else by a shell
   * watchdog (macOS, minimal images). Output (stdout and stderr together) is
   * capped to `cap` characters.
   */
  run(
    command: string,
    { seconds, cap, input }: { seconds: number; cap: number; input?: string }
  ): Promise<RunResult> {
    const inner = shQuote(command);
    const script = [
      `if command -v timeout >/dev/null 2>&1; then exec timeout -k 5 ${seconds} sh -c ${inner}; fi`,
      // `<&0`: a background job's stdin would otherwise be /dev/null.
      `s=$(date +%s); sh -c ${inner} <&0 & p=$!`,
      // The command's whole tree, children first: killing the shell alone
      // would leave what it started running.
      `kt() { for c in $(ps -A -o pid= -o ppid= | awk -v p="$1" '$2==p{print $1}'); do kt "$c" "$2"; done; kill -"$2" "$1"; }`,
      `( sleep ${seconds}; kt $p TERM; sleep 5; kt $p KILL ) >/dev/null 2>&1 & w=$!`,
      `wait $p; c=$?; kill $w 2>/dev/null`,
      `[ $(( $(date +%s) - s )) -ge ${seconds} ] && [ $c -gt 128 ] && c=124`,
      "exit $c",
    ].join("\n");
    const wrapped = `sh -c ${shQuote(script)}`;
    return new Promise((resolve, reject) => {
      this.client.exec(wrapped, (error, channel) => {
        if (error) return reject(friendly(error, this.name));
        const output = new Capped(Math.floor(cap / 2));
        let timedOut = false;
        // The server stops it; this is for one that does not answer.
        const guard = setTimeout(
          () => {
            timedOut = true;
            try {
              channel.signal("KILL");
            } catch {
              // Not every server takes signals; closing still ends the wait.
            }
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

  /**
   * Writes the whole file at once: a temporary file beside it with the old
   * one's mode, then renamed over it, so a dropped connection never leaves
   * half a page. A link is written through to the file it points at. Where
   * the folder takes no new file (or the server has no atomic rename), the
   * file is written in place.
   */
  async writeFile(path: string, data: string): Promise<void> {
    const sftp = await this.sftp();
    const call = <T>(
      start: (done: (error: Error | undefined, value?: T) => void) => void
    ) =>
      new Promise<T>((resolve, reject) =>
        start((error, value) => (error ? reject(error) : resolve(value as T)))
      );
    try {
      const link = await call<{ isSymbolicLink(): boolean }>((done) =>
        sftp.lstat(path, done)
      ).catch(() => null);
      const target = link?.isSymbolicLink()
        ? await call<string>((done) => sftp.realpath(path, done))
        : path;
      const mode = await call<{ mode: number }>((done) =>
        sftp.stat(target, done)
      ).then(
        (stats) => stats.mode & 0o7777,
        () => null
      );
      const slash = target.lastIndexOf("/");
      const temp = `${target.slice(0, slash + 1)}.${target.slice(slash + 1)}.abacusai-${randomBytes(4).toString("hex")}.tmp`;
      try {
        await call((done) =>
          sftp.writeFile(temp, data, { mode: mode ?? 0o644 }, done)
        );
        if (mode != null) await call((done) => sftp.chmod(temp, mode, done));
        await call((done) => sftp.ext_openssh_rename(temp, target, done));
      } catch {
        await call((done) => sftp.unlink(temp, done)).catch(() => undefined);
        await call((done) => sftp.writeFile(target, data, done));
      }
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

/** One POSIX shell word. */
export const shQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;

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
