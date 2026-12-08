import { describe, expect, it } from "vitest";

import { serverNeed } from "./needs-server";

/** A page folder holding these paths. */
const folder =
  (...paths: string[]) =>
  (asked: string): boolean =>
    paths.includes(asked);

describe("serverNeed", () => {
  it("passes a standalone game: its own files, a CDN, an outside API", () => {
    const game = `<!doctype html><link href="/style.css" rel="stylesheet">
      <!-- open http://localhost:8000 to play -->
      <p>Or <a href="http://localhost:8000">open it served</a>.</p>
      <script src="https://cdn.jsdelivr.net/npm/phaser@3.80.1/dist/phaser.min.js"></script>
      <script>
        // or run: python -m http.server, then http://127.0.0.1:8000
        fetch("levels.json").then((r) => r.json());
        fetch('/sounds/jump.wav?v=2');
        fetch("https://api.open-meteo.com/v1/forecast?latitude=1");
        fetch(\`levels/\${n}.json\`);
        fetch("my%20scores.json");
        const img = new Image(); img.src = "data:image/png;base64,AA==";
        localStorage.setItem("best", "12");
      </script>`;
    expect(
      serverNeed(
        game,
        folder(
          "style.css",
          "levels.json",
          "sounds/jump.wav",
          "levels",
          "my scores.json"
        ),
        true
      )
    ).toBeNull();
  });

  it("finds a local server's address written into the page or a script", () => {
    expect(
      serverNeed(`const API = "http://localhost:5000/api";`, folder())
    ).toBe("http://localhost:5000/api");
    expect(
      serverNeed(
        `<script src='http://127.0.0.1:3000/app.js'></script>`,
        folder()
      )
    ).toBe("http://127.0.0.1:3000/app.js");
    expect(serverNeed("new WebSocket(`ws://0.0.0.0:8765`)", folder())).toBe(
      "ws://0.0.0.0:8765"
    );
  });

  it("finds a request to its own origin for what is no file beside it", () => {
    expect(serverNeed(`fetch('/api/items')`, folder("index.html"))).toBe(
      "/api/items"
    );
    expect(serverNeed(`axios.post("api/login", body)`, folder())).toBe(
      "api/login"
    );
    expect(
      serverNeed("fetch(`/api/cars/${id}`, { method: 'DELETE' })", folder())
    ).toBe("/api/cars/${id}");
    expect(serverNeed(`xhr.open("GET", "/status")`, folder())).toBe("/status");
    expect(serverNeed(`new EventSource("/events")`, folder())).toBe("/events");
    expect(serverNeed(`$.getJSON("/data/list")`, folder("data"))).toBe(
      "/data/list"
    );
  });

  it("reads nothing into an address built wholly at run time", () => {
    expect(serverNeed("fetch(`${base}/items`)", folder())).toBeNull();
    expect(serverNeed("fetch(url)", folder())).toBeNull();
  });

  it("reads no commented-out code: HTML comments, // and /* */ in scripts", () => {
    const page = `<!doctype html>
      <!-- <script src="http://localhost:35729/livereload.js"></script> -->
      <p>It's a game. Don't worry.</p>
      <script>
        // const API = "http://localhost:3000";
        /* fetch('/api/items') */
        const keep = "https://example.com/a//b"; // a URL with // stays a string
        localStorage.setItem("best", "1");
      </script>`;
    expect(serverNeed(page, folder(), true)).toBeNull();
    expect(
      serverNeed(
        `// fetch("/api/x")\nconst a = 1; /* "http://127.0.0.1:9" */`,
        folder()
      )
    ).toBeNull();
    // Still found when it runs.
    expect(
      serverNeed(`<script>fetch("/api/items")</script>`, folder(), true)
    ).toBe("/api/items");
  });

  it("a link to localhost, even with spaces around =, uses no server; window.open is no request", () => {
    expect(
      serverNeed(`<a href = "http://localhost:8000">served</a>`, folder(), true)
    ).toBeNull();
    expect(serverNeed(`window.open('help', 'popup')`, folder())).toBeNull();
    expect(serverNeed(`xhr.open("post", "/save")`, folder())).toBe("/save");
  });
});
