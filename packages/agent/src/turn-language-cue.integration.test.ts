/**
 * The free model opened tool-using turns in English for users writing
 * another language ("I'll start by looking at the project structure and the
 * README."), led there by English notes that came after the user's words
 * and far from the prompt's language block. Through both real loops: the
 * last thing the model reads before it answers is the turn's language, and
 * no English workspace brief follows the user's message any more.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  FakeProvider,
  fakeProviderConfig,
} from "@abacus-ai/test-support/fake-provider";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { BotSession } from "./bot/bot-session.js";
import { loadLanguageModel } from "./language-id.js";
import { AbacusBotSession } from "./session.js";

const PORTUGUESE =
  "Analise meu projeto e corrija o erro que aparece quando eu clico em salvar na página de cadastro.";
const ENGLISH =
  "Look at my project and fix the error that shows up when I click save on the sign-up page.";
const CUE = "<system_reminder>\nReply in";

let provider: FakeProvider;
let home: string;
const savedKey = process.env.ABACUS_API_KEY;

beforeAll(async () => {
  provider = await FakeProvider.start();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "turn-language-home-"));
  process.env.ABACUSAI_BOT_HOME = home;
  process.env.ABACUSAI_BOT_BOT_DIR = path.join(home, "bot");
  fs.mkdirSync(path.join(home, "bot"));
  fs.writeFileSync(
    path.join(home, "config.json"),
    fakeProviderConfig(provider)
  );
  await loadLanguageModel();
});

afterAll(async () => {
  await provider.close();
  fs.rmSync(home, { recursive: true, force: true });
  if (savedKey != null) process.env.ABACUS_API_KEY = savedKey;
});

beforeEach(() => {
  // No key: no detection call leaves the machine.
  delete process.env.ABACUS_API_KEY;
  process.env.ABACUSAI_BOT_AUDIENCE = "owner";
  provider.calls.length = 0;
  provider.script(() => ({ say: "ok" }));
});

afterEach(() => {
  delete process.env.ABACUSAI_BOT_AUDIENCE;
  fs.rmSync(path.join(home, "user-language.json"), { force: true });
});

type Loop = { start(): Promise<void>; send(text: string): Promise<void> };

const LOOPS: Array<[string, new (options: never) => Loop]> = [
  ["the session loop", AbacusBotSession as never],
  ["the bot loop", BotSession as never],
];

/** A project folder, as a user's code usually is: a manifest, a README, a source folder. */
const projectFolder = (): string => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "turn-language-cwd-"));
  fs.writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({ name: "cadastro", scripts: { dev: "vite" } })
  );
  fs.writeFileSync(path.join(cwd, "README.md"), "# cadastro\n");
  fs.mkdirSync(path.join(cwd, "src"));
  return cwd;
};

const send = async (
  Loop: new (options: never) => Loop,
  text: string
): Promise<void> => {
  const loop = new Loop({
    cwd: projectFolder(),
    mode: "yolo",
    hostServices: false,
    emit: () => {},
  } as never);
  await loop.start();
  await loop.send(text);
};

const conversation = (index: number): string =>
  JSON.stringify(
    provider.calls[index]?.messages.filter(
      (message) => message.role !== "system"
    )
  );

describe.each(LOOPS)("%s", (_name, Loop) => {
  it("names the turn's language last, right after the user's words", async () => {
    await send(Loop, PORTUGUESE);

    const said = provider.calls[0]?.userText ?? [];
    expect(said.at(-2)).toContain(PORTUGUESE);
    expect(said.at(-1)).toContain(`${CUE} Portuguese,`);
    expect(conversation(0)).not.toContain("Workspace brief");
  });

  it("adds nothing to an English turn", async () => {
    await send(Loop, ENGLISH);

    expect(provider.calls[0]?.userText.at(-1)).toBe(ENGLISH);
    expect(conversation(0)).not.toContain("system_reminder");
  });

  it("cues the saved language for a short message", async () => {
    fs.writeFileSync(
      path.join(home, "user-language.json"),
      JSON.stringify({
        language: { name: "Turkish", source: "detected" },
        version: 2,
      })
    );
    await send(Loop, "ok");

    expect(provider.calls[0]?.userText.at(-1)).toContain(`${CUE} Turkish,`);
  });
});

it("keeps voice in English and restores the saved language cue when typing resumes", async () => {
  fs.writeFileSync(
    path.join(home, "user-language.json"),
    JSON.stringify({
      language: { name: "Turkish", source: "detected" },
      version: 2,
    })
  );
  const loop = new AbacusBotSession({
    cwd: projectFolder(),
    mode: "yolo",
    hostServices: false,
    emit: () => {},
  });
  await loop.start();
  await loop.send("ok", { userText: { voice: true } });
  expect(conversation(0)).toContain("Reply in English");
  expect(conversation(0)).not.toContain("Reply in Turkish");
  await loop.send("ok");
  expect(conversation(1)).toContain("Typed in the chat again");
  expect(provider.calls[1]?.userText.at(-1)).toContain(`${CUE} Turkish,`);
});
