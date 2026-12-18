/**
 * The registry is the one list every surface reads, so the things a surface
 * would otherwise assume about a connector are checked here instead: every entry can
 * be connected, every platform entry names the tools it takes, ids and
 * service keys are unique, and what a model calls a connector resolves.
 */
import { describe, expect, it } from "vitest";

import {
  catalogPrompt,
  describeForListing,
  routingPrompt,
} from "./describe.js";
import {
  CONNECTORS,
  connectUi,
  connectorById,
  connectorForService,
  GATEWAY_SERVER_NAME,
  mcpEntryOn,
  ROBLOX_STUDIO_AGENT_TOOLS,
  ROBLOX_STUDIO_TOOLS,
  resolveConnector,
} from "./registry.js";
import {
  connectorToolMetaByName,
  gatewayToolMeta,
  gatewayToolName,
} from "./tool-meta.js";

describe("every entry", () => {
  it("has a unique id, a name, a category and somewhere to send the user", () => {
    const ids = CONNECTORS.map((connector) => connector.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const connector of CONNECTORS) {
      expect(connector.name.length).toBeGreaterThan(0);
      expect(connector.description.length).toBeGreaterThan(0);
      expect(connector.docsUrl).toMatch(/^https:\/\//);
    }
  });

  it("has a way to connect that a dialog exists for", () => {
    for (const connector of CONNECTORS)
      expect(["browser-hop", "fields", "pairing", "none"]).toContain(
        connectUi(connector)
      );
  });

  it("asks for fields only where it says what they are", () => {
    for (const connector of CONNECTORS) {
      if (connectUi(connector) !== "fields") continue;
      if (connector.kind === "credential")
        expect(Object.keys(connector.fields).length).toBeGreaterThan(0);
      if (connector.kind === "mcp")
        expect(
          connector.auth === "token" ||
            connector.auth === "oauth-client" ||
            (connector.env?.length ?? 0) > 0
        ).toBe(true);
    }
  });
});

describe("platform entries", () => {
  it("name at least one gateway tool each (or the path they take instead), and no tool twice", () => {
    const seen = new Set<string>();
    for (const connector of CONNECTORS) {
      if (connector.kind !== "platform") continue;
      expect(connector.tools.length > 0 || connector.via != null).toBe(true);
      expect(connector.credits).toBeGreaterThan(0);
      for (const tool of connector.tools) {
        expect(seen.has(tool), `${tool} listed twice`).toBe(false);
        seen.add(tool);
      }
    }
  });

  it("use the platform's own service key, once", () => {
    const services = CONNECTORS.flatMap((connector) =>
      connector.kind === "platform" ? [connector.service] : []
    );
    expect(new Set(services).size).toBe(services.length);
    for (const service of services) expect(service).toMatch(/^[a-z0-9_]+$/);
    expect(connectorForService("GMAILUSER")?.id).toBe("abacus-gmailuser");
  });

  it("take GitHub through the bot's own sign-in, never DeepAgent's App", () => {
    expect(connectorForService("githubuser")).toBeUndefined();
    expect(connectorForService("githubbot")).toMatchObject({
      id: "abacus-githubbot",
      tools: [],
      via: "`gh` and git in bash",
    });
  });
});

describe("gateway tool metadata", () => {
  it("knows a listed tool and refuses an unlisted one", () => {
    expect(gatewayToolMeta("Gmail_Tool")).toMatchObject({
      connectorId: "abacus-gmailuser",
      service: "gmailuser",
      tool: "Gmail_Tool",
      credits: 10,
    });
    expect(gatewayToolMeta("Git_Tool")).toBeNull();
    expect(gatewayToolMeta("Github_Tool")).toBeNull();
  });

  it("takes the server's price over the registry's when it sends one", () => {
    expect(gatewayToolMeta("Gmail_Tool", { credits: 3 })?.credits).toBe(3);
    expect(gatewayToolMeta("Gmail_Tool", { credits: "x" })?.credits).toBe(10);
  });

  it("answers by the pi-side name too", () => {
    expect(gatewayToolName("Gmail_Tool")).toBe(
      `${GATEWAY_SERVER_NAME}_Gmail_Tool`
    );
    expect(
      connectorToolMetaByName("abacus-connectors_Slack_Tool")?.service
    ).toBe("slack");
    expect(connectorToolMetaByName("bash")).toBeNull();
    expect(connectorToolMetaByName("abacus-connectors_Git_Tool")).toBeNull();
  });
});

describe("what a model calls a connector", () => {
  it("resolves ids, names, service keys and chat apps", () => {
    expect(resolveConnector("gmailuser")).toMatchObject({
      match: { id: "abacus-gmailuser" },
    });
    expect(resolveConnector("Google Drive")).toMatchObject({
      match: { id: "abacus-googledriveuser" },
    });
    expect(resolveConnector("whatsapp")).toMatchObject({
      match: { id: "messaging-whatsapp" },
    });
    expect(resolveConnector("github")).toMatchObject({
      match: { id: "abacus-githubbot" },
    });
    expect(resolveConnector("GitHub")).toMatchObject({
      match: { id: "abacus-githubbot" },
    });
  });

  it("reports an ambiguous prefix rather than guessing", () => {
    const result = resolveConnector("google");
    expect("ambiguous" in result && result.ambiguous.length).toBeGreaterThan(1);
    expect(resolveConnector("myspace")).toEqual({ match: null });
  });
});

describe("what the model is told", () => {
  it("routes repository work to gh on the user's token, mail to Gmail", () => {
    const text = routingPrompt();
    expect(text).toMatch(
      /pull requests, commits, issues → `gh` and git in bash/
    );
    expect(text).toMatch(/signed in as the user once GitHub is connected/);
    expect(text).toMatch(/mail → Gmail/);
    expect(text).toMatch(/events, availability → Google Calendar/);
    expect(text).not.toMatch(/GitHub connector;/);
    expect(routingPrompt()).toBe(routingPrompt());
  });

  it("names every connector, tool servers included, so none is 'not a connector'", () => {
    const text = catalogPrompt();
    for (const connector of CONNECTORS) expect(text).toContain(connector.name);
    expect(text).toMatch(/tool servers .*Hugging Face/);
    // The browser is built in on every platform: nothing offers one to connect.
    expect(text).not.toMatch(/playwright/i);
    expect(
      CONNECTORS.some((connector) => /playwright/i.test(connector.id))
    ).toBe(false);
    expect(text).toContain("call connect_connector");
    expect(routingPrompt()).toContain(text);
  });

  it("narrows what it offers to connect to the services given", () => {
    const text = catalogPrompt(["gmailuser", "githubbot"]);
    expect(text).toContain("can connect only Gmail, GitHub.");
    expect(text).not.toMatch(/Slack|Hugging Face/);
    expect(routingPrompt(["gmailuser", "githubbot"])).toContain(text);
  });

  it("lists a connector by id and name with what to do about it", () => {
    const gmail = connectorById("abacus-gmailuser")!;
    expect(
      describeForListing(gmail, {
        state: "connected",
        account: "Gmail - ada@example.com",
      })
    ).toBe("abacus-gmailuser  Gmail  connected as Gmail - ada@example.com");
    expect(describeForListing(gmail, { state: "available" })).toContain(
      "not connected: ask for it with this tool"
    );
    const github = connectorById("abacus-githubbot")!;
    expect(
      describeForListing(github, {
        state: "connected",
        account: "GitHub - octocat",
      })
    ).toBe(
      "abacus-githubbot  GitHub  connected as GitHub - octocat: use `gh` and git in bash"
    );
    expect(describeForListing(github, { state: "available" })).toContain(
      "not connected: ask for it with this tool"
    );
  });
});

describe("Roblox Studio", () => {
  const roblox = connectorById("roblox-studio");

  it("is Studio's own stdio server, on the two systems Studio runs on", () => {
    expect(roblox).toMatchObject({
      kind: "mcp",
      auth: "none",
      category: "development",
    });
    if (roblox?.kind !== "mcp") throw new Error("not an mcp connector");
    expect(Object.keys(roblox.local ?? {}).toSorted()).toEqual([
      "darwin",
      "win32",
    ]);
    expect(mcpEntryOn(roblox, "darwin")).toEqual({
      command: "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP",
      tools: [...ROBLOX_STUDIO_TOOLS],
    });
    expect(mcpEntryOn(roblox, "win32")).toEqual({
      command: "cmd.exe",
      args: ["/c", "%LOCALAPPDATA%\\Roblox\\mcp.bat"],
      tools: [...ROBLOX_STUDIO_TOOLS],
    });
    expect(mcpEntryOn(roblox, "linux")).toBeNull();
    expect(connectUi(roblox)).toBe("none");
  });

  it("is what a Roblox or Luau task routes to, and what the model hears once connected", () => {
    expect(routingPrompt()).toContain("Luau scripts → Roblox Studio");
    expect(resolveConnector("roblox")).toEqual({ match: roblox });
    const line = describeForListing(roblox!, { state: "connected" });
    expect(line).toContain("list_roblox_studios");
    expect(line).toContain("multi_edit");
    expect(line).toContain("Enable Studio as MCP server");
    expect(describeForListing(roblox!, { state: "available" })).not.toContain(
      "multi_edit"
    );
  });

  it("offers the model a short tool list, and every tool its instructions name is on it", () => {
    expect(ROBLOX_STUDIO_TOOLS.length).toBeLessThanOrEqual(12);
    expect(
      ROBLOX_STUDIO_TOOLS.some((tool) => tool.startsWith("generate_"))
    ).toBe(false);
    const named = roblox?.usage?.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
    expect(named.length).toBeGreaterThan(0);
    // Parameters are not tools; push_script is the agent's own, on top.
    const params = ["studio_id", "datamodel_type"];
    for (const tool of named.filter((name) => !params.includes(name)))
      expect(
        [...ROBLOX_STUDIO_TOOLS, ...ROBLOX_STUDIO_AGENT_TOOLS] as string[],
        tool
      ).toContain(tool);
  });

  it("lets the model see and play the game, and has it do so before it calls anything fixed", () => {
    expect(ROBLOX_STUDIO_TOOLS).toContain("screen_capture");
    expect(ROBLOX_STUDIO_TOOLS).toContain("user_mouse_input");
    const usage = roblox?.usage ?? "";
    const check = usage.indexOf("before saying it works or is fixed");
    expect(check).toBeGreaterThan(-1);
    const after = usage.slice(check);
    for (const step of [
      "screen_capture",
      "start_stop_play",
      "user_mouse_input",
      "get_console_output",
    ])
      expect(after, step).toContain(step);
    expect(after).toContain("Report what you saw, not what you expect");
    expect(after).toContain("say what you could not check");
  });
});

describe("mcp entries", () => {
  it("each install as something: one entry, or one per system they run on", () => {
    for (const connector of CONNECTORS) {
      if (connector.kind !== "mcp") continue;
      const onSome = ["darwin", "win32", "linux"].some(
        (os) => mcpEntryOn(connector, os) != null
      );
      expect(onSome, connector.id).toBe(true);
    }
  });
});
