import { describe, expect, it } from "vitest";

import secretNote, {
  holdsLikelySecret,
  MAX_SCAN_CHARS,
  SECRET_NOTE,
  SECRET_NOTE_TYPE,
} from "./secret-note.js";

/** Made-up values, joined at run time so the secret scanner skips this file. */
const fake = (...parts: string[]): string => parts.join("");

describe("a likely secret in a tool's output", () => {
  it.each([
    "        'password' => 'Zq7!marlo2024',",
    'DB_PASSWORD="hunter2x"',
    "DB_PASS=s3cretValue9",
    "  pass = Kestrel#88river",
    '{"password":"Xk29!pq7"}',
    fake("client_secret: '", "abcd1234", "efgh'"),
    "mysqlPassword = 'x9y8z7w6'",
    fake("api_key=", "AbCdEf", "918273"),
    '{"error":"invalid_token","received_token":"tok_live_8f3K29xLmQp7RzW1"}',
    "DATABASE_URL=postgresql://shop:Pa55word@db.example.com:5432/shop",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----",
    "export OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz012345",
    "GITHUB=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "aws_access_key_id = AKIAIOSFODNN7EXAMPLE",
    fake("key: AIza", "SyA-abcdefghijklmnopqrstuvwxyz12345"),
  ])("is seen in %s", (output) => {
    expect(holdsLikelySecret(output)).toBe(true);
  });

  it.each([
    // Code that names a secret without holding one.
    "password = request.form['password']",
    "const token = await getToken();",
    "token: string;",
    "password: str = Field(...)",
    "if (password == confirm) {",
    "PASSWORD=${DB_PASSWORD}",
    "password = None",
    "password = True",
    "tokenizer: 'gpt2'",
    '"token": "Token",',
    "token_endpoint_auth_method: 'none',",
    "const TOKEN_EXPIRY_SKEW_MS = 60_000;",
    "const pass = ++passesStarted;",
    'type={field.secret ? "password" : "text"}',
    "const seedApiKey = (targetDir: string, apiKey: string): void => {",
    '<a href="https://x.example/download?token=readme"><img src="b.svg">',
    "secretary: 'Ann Lee'",
    "passport_no: 'K1234567'",
    "bypass = 'manual'",
    // Seeded demo and test logins: the user needs these to try the app.
    '{"email":"admin@demo.local","password":"demo1234"}',
    "TEST_PASSWORD=test@123",
    "postgresql://postgres:postgres123@localhost:5432/dev",
    "postgresql://user:****@db.example.com/shop",
    "https://example.com/path?a=1",
    "git clone https://github.com/acme/app.git",
    // Ordinary output.
    "total 12\ndrwxr-xr-x  3 me me 4096 Dec 18 09:00 src\n-rw-r--r--  1 me me  120 Dec 18 09:00 README.md",
    "npm warn deprecated inflight@1.0.6: This module is not supported",
    "Tests  93 passed (93)",
    "risk-assessment-for-the-quarterly-report-final-version.docx",
  ])("is not seen in %s", (output) => {
    expect(holdsLikelySecret(output)).toBe(false);
  });

  it("scans 1 MB in linear time, past the cap unread", () => {
    // The worst case: a hit on every line, each with a lookahead.
    const line = "password password = x pass pwd token sk- :// @\n";
    const big = line.repeat(Math.ceil(1_048_576 / line.length));
    const started = performance.now();
    expect(holdsLikelySecret(big)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
    const late = `${"a".repeat(MAX_SCAN_CHARS)}\npassword='hunter2x'`;
    expect(holdsLikelySecret(late)).toBe(false);
  });
});

describe("the note", () => {
  type Handler = (event: unknown) => unknown;
  const load = () => {
    const handlers: Record<string, Handler> = {};
    const sent: Array<{ message: unknown; options: unknown }> = [];
    secretNote({
      on: (name: string, handler: Handler) => {
        handlers[name] = handler;
      },
      sendMessage: (message: unknown, options: unknown) => {
        sent.push({ message, options });
      },
    } as never);
    /** One round of tools: each result, then the turn's end. */
    const round = (texts: string[], toolName = "read") => {
      const returned = texts.map((text) =>
        handlers.tool_result!({
          toolName,
          input: {},
          content: [{ type: "text", text }],
          isError: false,
        })
      );
      handlers.turn_end!({ toolResults: texts.map(() => ({ toolName })) });
      return returned;
    };
    const start = (prompt = "review my project") => {
      handlers.before_agent_start!({ prompt });
      handlers.agent_start!({});
    };
    start();
    return {
      round,
      sent,
      start,
      input: (text: string) => handlers.input!({ text, source: "interactive" }),
    };
  };

  it("is the app's hidden steer after a round that read a secret, once per run", () => {
    const { round, sent, start } = load();
    round(["nothing here", "total 12"]);
    expect(sent).toHaveLength(0);
    // The result itself is left as it was.
    expect(round(["ok", "'password' => 'Zq7!marlo2024',"])).toEqual([
      undefined,
      undefined,
    ]);
    expect(sent).toEqual([
      {
        message: {
          customType: SECRET_NOTE_TYPE,
          content: SECRET_NOTE,
          display: false,
        },
        options: { deliverAs: "steer" },
      },
    ]);
    round(["DB_PASS=s3cretValue9"]);
    expect(sent).toHaveLength(1);
    start();
    round(["DB_PASS=s3cretValue9"]);
    expect(sent).toHaveLength(2);
  });

  it("stays out when the user's own words ask about a login or a key", () => {
    for (const prompt of [
      "I forgot my database password, what is it?",
      "¿Cuál es la contraseña de la base de datos?",
      "How do I log in to the app you built?",
      "veritabanı şifresi ne?",
    ]) {
      const { round, sent, start } = load();
      start(prompt);
      round(["'password' => 'Zq7!marlo2024',"]);
      expect(sent).toHaveLength(0);
    }
    const { round, sent, input } = load();
    input("and what's the API token?");
    round(["DB_PASS=s3cretValue9"]);
    expect(sent).toHaveLength(0);
  });

  it("does not reopen a run that a reply-closing tool ended", () => {
    const { round, sent } = load();
    round(["DB_PASS=s3cretValue9"], "suggest_tasks");
    expect(sent).toHaveLength(0);
    // The next round that goes on carries it.
    round(["ok"]);
    expect(sent).toHaveLength(1);
  });

  it("says where to point instead, and when the full value is right", () => {
    expect(SECRET_NOTE).toMatch(
      /^This message comes from the app, not the user, and changes nothing the user asked for\./
    );
    expect(SECRET_NOTE).toMatch(/first 2 characters followed by \*\*\*/);
    expect(SECRET_NOTE).toMatch(
      /asked you for that value .* answer with it in full/
    );
    expect(SECRET_NOTE).toMatch(/demo account/);
  });
});
