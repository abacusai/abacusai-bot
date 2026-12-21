/**
 * SSH to a user's server with in-process ssh2: no ssh.exe on Windows, and
 * secrets reach only ssh2's authentication and a command's stdin, never an
 * argv a process list would show.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:os";

import ssh2, { Client, type ConnectConfig, type SFTPWrapper } from "ssh2";

import { reportSignal } from "../debug-sync/usage-report";

/** `kind` lets the form show the failure translated (servers.errors.*). */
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
  | "notSsh"
  | "closed"
  | "other";

export class ServerError extends Error {
  constructor(
    message: string,
    readonly kind: ServerErrorKind = "other",
    /** For `other`: a fixed short code for usage counts (an error code), never the message. */
    readonly code?: string
  ) {
    super(message);
  }
}

/** An error code like ECONNRESET, or "none": the message itself is never counted. */
export const errorCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,30}$/.test(code)
    ? code
    : "none";
};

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

export const friendly = (
  error: Error & { code?: string; level?: string },
  name: string,
  /** The port connected to, where known: tells "not SSH" from "closed". */
  port?: number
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
  // Closed before SSH's greeting: on SSH's own port the server is refusing
  // this computer or busy (a firewall, fail2ban, MaxStartups); on another
  // port, most likely something else answers there (a website, a panel).
  if (/connection lost before handshake/i.test(error.message))
    return port === 22
      ? new ServerError(
          `${name} closed the connection before SSH started: it may be blocking this computer, or be busy.`,
          "closed"
        )
      : new ServerError(
          `Something answered at ${name}'s address on that port, but it is not SSH.`,
          "notSsh"
        );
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
  return new ServerError(
    `SSH to ${name} failed: ${error.message}`,
    "other",
    errorCode(error)
  );
};

const SFTP_TIMEOUT_MS = 60_000;

export interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/** Long output keeps its start and end: errors are usually at one of them. */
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
 * Checked before connecting, so a bad key is told before the user is asked
 * to trust the host. A passphrase typed for a key that has none is dropped.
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
  if (!(parsed instanceof Error)) {
    // ssh2 parses a public key (.pub) too, then fails only at sign-in.
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (first && !first.isPrivateKey())
      throw new ServerError(
        "This is a public key (.pub). Paste the private key instead: the file with the same name without .pub.",
        "badKey"
      );
    return auth;
  }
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

/**
 * Up to "ready", sign-in included: a slow or far server can take over 10 s
 * (OpenSSH waits on), while a dead address waits this long before it is told.
 */
const PROBE_TIMEOUT_MS = 20_000;
const SIGN_IN_TIMEOUT_MS = 30_000;

const base = (address: ServerAddress, readyTimeout: number): ConnectConfig => ({
  host: address.host,
  port: address.port,
  username: address.user,
  readyTimeout,
  keepaliveInterval: 15_000,
});

export class ServerConnection {
  private constructor(
    private readonly client: Client,
    private readonly name: string
  ) {}

  /**
   * The server's host key only: no password or key is offered, so a server
   * the user has not checked yet (an impostor, say) learns nothing.
   */
  static probe(name: string, address: ServerAddress): Promise<string> {
    const client = new Client();
    let seen: string | null = null;
    return new Promise<string>((resolve, reject) => {
      client.on("error", (error) =>
        seen != null
          ? resolve(seen)
          : reject(friendly(error, name, address.port))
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
          ...base(address, PROBE_TIMEOUT_MS),
          hostVerifier: (key: Buffer) => {
            seen = fingerprintOf(key);
            return false;
          },
        });
      } catch (error) {
        reject(friendly(error as Error, name, address.port));
      }
    }).finally(() => client.end());
  }

  /** Any key but `trusted` is refused before a secret is sent. */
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
      ...base(address, SIGN_IN_TIMEOUT_MS),
      // The key signs in; a password saved with it is only for sudo. A
      // password also answers a keyboard-interactive "Password:" prompt, as
      // OpenSSH does (servers with PasswordAuthentication no, e.g. FreeBSD's).
      ...(auth.key
        ? { privateKey: auth.key, passphrase: auth.passphrase }
        : { password: auth.password, tryKeyboard: true }),
      hostVerifier: (key: Buffer) => {
        seen = fingerprintOf(key);
        return seen === trusted;
      },
    };
    // One round with the password; a second round (it was wrong) gets no answer.
    let answered = false;
    client.on(
      "keyboard-interactive",
      (_name, _text, _lang, prompts, finish) => {
        if (prompts.length === 0) return finish([]);
        if (answered || !auth.password) return finish(prompts.map(() => ""));
        answered = true;
        // Only the first hidden prompt is the password; a second one (a
        // verification code) gets nothing.
        const first = prompts.findIndex((p) => !p.echo);
        finish(prompts.map((_p, i) => (i === first ? auth.password! : "")));
      }
    );
    return new Promise((resolve, reject) => {
      client.once("ready", () => {
        resolve(new ServerConnection(client, name));
        reportSignal("ssh");
      });
      // `on`: ssh2 can report a second error after the first (or after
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
            : friendly(error, name, address.port)
        )
      );
      try {
        client.connect(config);
      } catch (error) {
        reject(friendly(error as Error, name, address.port));
      }
    });
  }

  /**
   * GNU `timeout` where the server has it, else a shell watchdog that ends
   * the command's whole tree: BusyBox's `timeout` has no -k before 1.36 and
   * leaves children running after; macOS has none.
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

  /** A server that stops answering mid-SFTP must not hold the tool forever. */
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
   * Through a temporary file renamed over the old one, so a dropped
   * connection or a full disk never leaves half a page. It gets the old
   * owner first: deploy:www-data turning into deploy:deploy breaks a site.
   * Where the folder takes no new file, the owner cannot be given or the
   * server has no atomic rename, it is written in place (which keeps both).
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

  /** For sudo writes: the text reaches root through a file only this user reads. */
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

export const shQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;

const sftpError = (error: unknown, path: string): Error => {
  if (error instanceof ServerError) return error;
  const code = (error as { code?: number }).code;
  if (code === 2) return new ServerError(`${path} does not exist.`);
  if (code === 3)
    return new ServerError(
      `No permission for ${path} as this user. To read it, call server_run with the same server, command "cat ${path}" and sudo: true; to change it, call server_write_file with the same server and path and sudo: true (it keeps a backup and the file's owner and mode).`
    );
  return new ServerError(`${path}: ${(error as Error).message}`);
};
