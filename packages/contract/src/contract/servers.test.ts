import { describe, expect, it } from "vitest";

import { splitServerAddress } from "./servers";

describe("splitServerAddress", () => {
  it.each([
    ["203.0.113.5", { host: "203.0.113.5" }],
    ["  shop.example.com  ", { host: "shop.example.com" }],
    ["root@203.0.113.5", { host: "203.0.113.5", user: "root" }],
    ["203.0.113.5:2222", { host: "203.0.113.5", port: 2222 }],
    ["shop.example.com:2222", { host: "shop.example.com", port: 2222 }],
    [
      "ssh root@203.0.113.5 -p 2222",
      { host: "203.0.113.5", user: "root", port: 2222 },
    ],
    [
      "ssh -i key.pem -p2222 ubuntu@shop.example.com",
      { host: "shop.example.com", user: "ubuntu", port: 2222 },
    ],
    [
      "ssh -l deploy shop.example.com",
      { host: "shop.example.com", user: "deploy" },
    ],
    [
      "ssh://root@203.0.113.5:2222",
      { host: "203.0.113.5", user: "root", port: 2222 },
    ],
    ["https://shop.example.com/", { host: "shop.example.com" }],
    ["http://shop.example.com/admin?x=1", { host: "shop.example.com" }],
    ["[::1]", { host: "::1" }],
    ["[2001:db8::1]:2222", { host: "2001:db8::1", port: 2222 }],
    ["2001:db8::1", { host: "2001:db8::1" }],
    ["::1", { host: "::1" }],
    ["shop.example.com:99999", { host: "shop.example.com" }],
  ])("%s", (text, want) => {
    expect(splitServerAddress(text)).toEqual(want);
  });
});
