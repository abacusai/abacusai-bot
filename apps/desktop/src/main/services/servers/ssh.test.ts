import { describe, expect, it } from "vitest";

import { friendly } from "./ssh";

describe("a connection closed before SSH's greeting", () => {
  const lost = () => new Error("Connection lost before handshake");
  it("on port 22 is the server closing it (blocked or busy), not a wrong port", () => {
    expect(friendly(lost(), "shop", 22).kind).toBe("closed");
  });
  it("on another port is most likely not SSH", () => {
    expect(friendly(lost(), "shop", 8080).kind).toBe("notSsh");
  });
});
