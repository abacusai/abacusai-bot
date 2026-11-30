/**
 * One SSH connection to a user's server: in-process ssh2 (no ssh.exe on
 * Windows), the host key trusted on first use and refused if it changes,
 * commands with a time limit and an output cap, and files over SFTP. Secrets
 * reach only ssh2's authentication and a command's stdin, never its argv.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:os";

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

const SFTP_TIMEOUT_MS = 60_000;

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

/**
 * The key as ssh2 will use it, checked before anything connects: a PuTTY key
 * it cannot read says how to convert it, a passphrase typed for a key that
 * has none is dropped, and a wrong or missing passphrase or a non-key says so.
 */
export const checkedAuth = (auth: ServerAuth, name: string): ServerAuth => {
  if (!auth.key) return auth;
  let parsed = ssh2.utils.parseKey(auth.key, auth.passphrase);
  if (parsed instanceof Error && auth.passphrase) {
    const plain = ssh2.utils.parseKey(auth.key);
    if (!(plain instanceof Error)) {
      const { passphrase: _unused, ...rest } = auth;
      auth = rest;
      parsed = plain;
    }
  }
  if (!(parsed instanceof Error)) return auth;
  // ssh2 reads only old PuTTY keys (v2, RSA/DSA).
  if (
    auth.key.startsWith("PuTTY-User-Key-File-") &&
    !/passphrase/i.test(parsed.message)
  )
    throw new ServerError(
      "This is a PuTTY key (.ppk), which can't be used as it is. Open it in PuTTYgen, choose Conversions > Export OpenSSH key, and paste the exported key instead.",
      "puttyKey"
    );
  throw friendly(parsed, name);
};

const base = (address: ServerAddress): ConnectConfig => ({
  host: address.host,
  port: address.port,
  username: address.user,
  readyTimeout: 10_000,
  keepaliveInterval: 15_000,
});

export class ServerConnection {
  private constructor(
    private readonly client: Client,
    private readonly name: string
  ) {}

  /**
   * The server's host key, and nothing else: no password or key is offered,
   * so a server the user has not checked yet learns nothing from them.
   */
  static probe(name: string, address: ServerAddress): Promise<string> {
    const client = new Client();
    let seen: string | null = null;
    return new Promise<string>((resolve, reject) => {
      client.on("error", (error) =>
        seen != null ? resolve(seen) : reject(friendly(error, name))
      );
      client.on("close", () =>
        seen != null
          ? resolve(seen)
          : reject(
              new ServerError(`${name} did not answer in time.`, "timeout")
            )
      );
      try {
        client.connect({
          ...base(address),
          hostVerifier: (key: Buffer) => {
            seen = fingerprintOf(key);
            return false;
          },
        });
      } catch (error) {
        reject(friendly(error as Error, name));
      }
    }).finally(() => client.end());
  }

  /**
   * Signs in to a server whose host key is `trusted` (saved, or confirmed by
   * the user on the form); any other key is refused before any secret is sent.
   */
  static open(
    name: string,
    address: ServerAddress,
    auth: ServerAuth,
    trusted: string
  ): Promise<ServerConnection> {
    try {
      auth = checkedAuth(auth, name);
    } catch (error) {
      return Promise.reject(error);
    }
    const client = new Client();
    let seen: string | null = null;
    const config: ConnectConfig = {
      ...base(address),
      // The key signs in; a password saved with it is only for sudo.
      ...(auth.key
        ? { privateKey: auth.key, passphrase: auth.passphrase }
        : { password: auth.password }),
      hostVerifier: (key: Buffer) => {
        seen = fingerprintOf(key);
        return seen === trusted;
      },
    };
    return new Promise((resolve, reject) => {
      client.once("ready", () => resolve(new ServerConnection(client, name)));
      // \`on\`: ssh2 can report a second error after the first (or after
      // ready), and an unheard one would crash the app.
      client.on("error", (error) =>
        reject(
          seen != null && seen !== trusted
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
   * `seconds`: by GNU `timeout` where the server has it, else by a shell
   * watchdog that ends the command's whole tree (BusyBox's `timeout` has no
   * -k on older versions and leaves children running; macOS has none).
   * Output (stdout and stderr together) is capped to `cap` characters.
   */
  run(
    command: string,
    { seconds, cap, input }: { seconds: number; cap: number; input?: string }
  ): Promise<RunResult> {
    const inner = shQuote(command);
    const script = [
      `if timeout --version 2>/dev/null | grep -q GNU; then exec timeout -k 5 ${seconds} sh -c ${inner}; fi`,
      // Through fd 3: a background job's stdin is /dev/null otherwise, and
      // BusyBox's sh does that even after an explicit `<&0`.
      `exec 3<&0; s=$(date +%s); sh -c ${inner} <&3 3<&- & p=$!; exec 3<&-`,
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
        const started = Date.now();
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
        // Ended by a signal (out of memory, or GNU timeout passing on its
        // child's): the shell's way, 128 + the signal's number.
        let signalled: number | null = null;
        channel.on("exit", (_code: number | null, signal?: string) => {
          const number =
            signal == null
              ? undefined
              : constants.signals[signal as keyof typeof constants.signals];
          if (number != null) signalled = 128 + number;
        });
        channel.on("close", (exitCode: number | null) => {
          clearTimeout(guard);
          const code = exitCode ?? signalled;
          // Killed (137, 143) counts as the time limit only once it was
          // reached: before, it is the server's doing (out of memory, say).
          const limit = Date.now() - started >= seconds * 1000;
          resolve({
            code,
            output: output.toString(),
            timedOut:
              timedOut ||
              code === 124 ||
              (limit && (code === 137 || code === 143)),
          });
        });
        channel.end(input ?? "");
      });
    });
  }

  /**
   * An SFTP session for `use`, ended after it; a server that stops
   * answering is given up on after a minute instead of holding the tool.
   */
  private async withSftp<T>(
    use: (sftp: SFTPWrapper) => Promise<T>
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ServerError(`${this.name} did not answer in time.`, "timeout")
          ),
        SFTP_TIMEOUT_MS
      );
    });
    try {
      const sftp = await Promise.race([
        new Promise<SFTPWrapper>((resolve, reject) =>
          this.client.sftp((error, sftp) =>
            error ? reject(friendly(error, this.name)) : resolve(sftp)
          )
        ),
        late,
      ]);
      try {
        return await Promise.race([use(sftp), late]);
      } finally {
        sftp.end();
      }
    } finally {
      clearTimeout(timer);
    }
  }

  readFile(path: string, limit: number): Promise<Buffer> {
    return this.withSftp(async (sftp) => {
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
      }
    });
  }

  /**
   * Writes the whole file at once: a temporary file beside it with the old
   * one's owner, group and mode, then renamed over it, so a dropped
   * connection or a full disk never leaves half a page. A link is written
   * through to the file it points at. Where the folder takes no new file,
   * the owner cannot be kept or the server has no atomic rename, the file is
   * written in place (which keeps its owner and mode).
   */
  writeFile(path: string, data: string): Promise<void> {
    return this.withSftp(async (sftp) => {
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
        const old = await call<{ mode: number; uid: number; gid: number }>(
          (done) => sftp.stat(target, done)
        ).catch(() => null);
        const slash = target.lastIndexOf("/");
        const temp = `${target.slice(0, slash + 1)}.${target.slice(slash + 1)}.abacusai-${randomBytes(4).toString("hex")}.tmp`;
        try {
          await call((done) =>
            sftp.writeFile(
              temp,
              data,
              { mode: old ? old.mode & 0o7777 : 0o644 },
              done
            )
          );
          if (old) {
            await call((done) => sftp.chown(temp, old.uid, old.gid, done));
            await call((done) => sftp.chmod(temp, old.mode & 0o7777, done));
          }
          await call((done) => sftp.ext_openssh_rename(temp, target, done));
        } catch (error) {
          await call((done) => sftp.unlink(temp, done)).catch(() => undefined);
          // Anything else (a full disk, a dropped connection) leaves the
          // file as it was.
          const code = (error as { code?: number }).code;
          if (code !== 3 && !/does not support/.test((error as Error).message))
            throw error;
          await call((done) => sftp.writeFile(target, data, done));
        }
      } catch (error) {
        throw sftpError(error, path);
      }
    });
  }

  /** A new file only this user can read, by a path relative to their home. */
  putPrivate(path: string, data: string): Promise<void> {
    return this.withSftp(
      (sftp) =>
        new Promise<void>((resolve, reject) =>
          sftp.writeFile(path, data, { mode: 0o600 }, (error) =>
            error ? reject(sftpError(error, path)) : resolve()
          )
        )
    );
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
      `No permission for ${path} as this user. To read it, use server_run with sudo: true; to change it, server_write_file with sudo: true (it keeps a backup and the file's owner and mode).`
    );
  return new ServerError(`${path}: ${(error as Error).message}`);
};
