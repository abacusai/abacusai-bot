import { describe, expect, it } from "vitest";

import { outputText } from "./background-processes.js";
import { servingAddress } from "./serving-address.js";
import { ESCAPE } from "./terminal-progress.js";

/** As the job's lines are kept: normalized (lower case, one space). */
const said = (...lines: string[]) => servingAddress(lines.map(outputText));

describe("servingAddress", () => {
  it("finds where a server says it listens, whatever the stack", () => {
    for (const [line, want] of [
      [
        "Serving HTTP on 0.0.0.0 port 8765 (http://0.0.0.0:8765/) ...",
        "http://0.0.0.0:8765",
      ],
      ["  ➜  Local:   http://localhost:5173/", "http://localhost:5173"],
      [" * Running on http://127.0.0.1:5000", "http://127.0.0.1:5000"],
      [
        "INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)",
        "http://127.0.0.1:8000",
      ],
      [
        "ready - started server on 0.0.0.0:3000, url: http://localhost:3000",
        "0.0.0.0:3000",
      ],
      ["Server listening on 3000", "port 3000"],
      ["listening on :8080", "port 8080"],
      ["App is running at port 4000", "port 4000"],
      ["[::]:9000 is open", "[::]:9000"],
      ["Tomcat started on port(s): 8080 (http)", "port 8080"],
      ["Serving HTTP on :: port 8000", "port 8000"],
      ["Network: http://192.168.1.20:5173/", "http://192.168.1.20:5173"],
    ] as const)
      expect(said("starting…", line)).toBe(want);
  });

  it("finds nothing in a job that is not a server", () => {
    expect(said("paso 7", "vuelta 12", "done")).toBeNull();
    expect(said("Backup started at 12:30", "copied 300 files")).toBeNull();
    expect(said("Exported 12 rows to report.csv", "took 4.2s")).toBeNull();
    expect(said("Downloading 45% 12.3MB/27.1MB")).toBeNull();
    expect(said("version 1.2.3 ready")).toBeNull();
    // Reaching somewhere else is not listening.
    expect(said("pg_dump: connecting to 127.0.0.1:5432")).toBeNull();
    expect(said("Connecting to 10.0.0.5:22... connected.")).toBeNull();
    expect(said("[::1]:5432 connection refused")).toBeNull();
    expect(said("rsync started via ssh port 22 to backup host")).toBeNull();
    // Times are not ports.
    expect(said("[12:30:45]:10 tick", "tick 12:30:45")).toBeNull();
    expect(said()).toBeNull();
  });

  it("reads an address its colours split, once they are taken out", () => {
    expect(
      servingAddress([
        "  Local:   http://localhost:\u001b[1m5173\u001b[22m/".replace(
          ESCAPE,
          ""
        ),
      ])
    ).toBe("http://localhost:5173");
  });

  it("keeps the latest address a job named", () => {
    expect(
      said("http://localhost:3000", "restarting", "http://localhost:3001")
    ).toBe("http://localhost:3001");
  });
});
