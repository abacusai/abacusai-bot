import { describe, expect, it } from "vitest";

import { splitServerAddress } from "./servers";

describe("splitServerAddress", () => {
  it.each([
    ["203.0.113.5", { host: "203.0.113.5" }],
    ["  shop.example.com  \r\n", { host: "shop.example.com" }],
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
      "ssh -o Port=2222 -o User=deploy shop.example.com",
      { host: "shop.example.com", user: "deploy", port: 2222 },
    ],
    [
      "ssh://root@203.0.113.5:2222",
      { host: "203.0.113.5", user: "root", port: 2222 },
    ],
    ["https://shop.example.com/", { host: "shop.example.com" }],
    ["http://shop.example.com/admin?x=1", { host: "shop.example.com" }],
    ["[::1]", { host: "::1" }],
    ["[2001:db8::1]:2222", { host: "2001:db8::1", port: 2222 }],
    ["root@[2001:db8::1]", { host: "2001:db8::1", user: "root" }],
    ["2001:db8::1", { host: "2001:db8::1" }],
    ["fe80::1%eth0", { host: "fe80::1%eth0" }],
    ["::1", { host: "::1" }],
    [
      "user@corp@shop.example.com",
      { host: "shop.example.com", user: "user@corp" },
    ],
    // A password in the address never comes back, in User or anywhere.
    [
      "ssh://deploy:s3cret@shop.example.com:2222",
      { host: "shop.example.com", user: "deploy", port: 2222 },
    ],
    [
      "deploy:s3cret@shop.example.com",
      { host: "shop.example.com", user: "deploy" },
    ],
    // A Windows paste: a quoted key path with spaces, ssh.exe.
    [
      'ssh -i "C:\\Program Files\\keys\\a.pem" root@203.0.113.5',
      { host: "203.0.113.5", user: "root" },
    ],
    [
      '"C:\\Windows\\System32\\OpenSSH\\ssh.exe" root@203.0.113.5 -p 2222',
      { host: "203.0.113.5", user: "root", port: 2222 },
    ],
    ["ssh.exe root@203.0.113.5", { host: "203.0.113.5", user: "root" }],
    ["SSH root@203.0.113.5", { host: "203.0.113.5", user: "root" }],
    // Out of range: kept, so the form's port check says so.
    ["shop.example.com:99999", { host: "shop.example.com", port: 99999 }],
    [
      "ssh -p 70000 shop.example.com",
      { host: "shop.example.com", port: 70000 },
    ],
    // scp-style paths.
    [
      "root@shop.example.com:/var/www",
      { host: "shop.example.com", user: "root" },
    ],
    [
      "root@shop.example.com:www/site",
      { host: "shop.example.com", user: "root" },
    ],
    // No host at all: an empty address, not the command as one.
    ["ssh -p 2222", { host: "", port: 2222 }],
  ])("%s", (text, want) => {
    expect(splitServerAddress(text)).toEqual(want);
  });
});
