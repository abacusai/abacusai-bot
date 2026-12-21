import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {} }));

const { stepNote } = await import("./step-events");

const connected = (...ids: string[]) =>
  stepNote({
    event: "connector_connected",
    step: "offer-1",
    facts: { connected: ids },
  });

describe("the connected note", () => {
  it("tells the model a server's tools are in its list", () => {
    const note = connected("notion");
    expect(note).toContain("Notion is connected now");
    expect(note).toContain("Its tools are in your tool list.");
  });

  it("does not promise an app's own server's tools before the app serves them", () => {
    const note = connected("roblox-studio");
    expect(note).not.toContain("Its tools are in your tool list.");
    expect(note).toContain(
      "if they name `roblox-studio` as connected right now"
    );
  });

  it("never has the model confirm an app's own server as connected while it serves no tools", () => {
    const note = connected("roblox-studio")!;
    // The link alone is not "connected": no unconditional confirm.
    expect(note).not.toContain("Roblox Studio is connected now");
    expect(note).not.toContain("Confirm it to the user");
    expect(note).toContain("linked, which is not connected");
    expect(note).toContain("never say it is connected or ready");
    // The real state and the step in Studio that fixes it.
    expect(note).toContain("is not sharing its tools yet");
    expect(note).toContain(
      "Manage MCP Servers and turn on Enable Studio as MCP server"
    );
  });

  it("still has the model confirm a connector whose tools a connect brings", () => {
    expect(connected("notion")).toContain("Confirm it to the user");
  });
});
