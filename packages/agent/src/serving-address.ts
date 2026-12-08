/**
 * Where a background job says it listens, read off its output: a local
 * address with a port ("http://localhost:5173", "0.0.0.0:8000",
 * "[::]:3000") or a line naming its port ("Serving HTTP on 0.0.0.0 port
 * 8000", "listening on 3000"). A server says this; a backup or a loop does
 * not. Null when nothing in `lines` does.
 */
const HOST_PORT =
  /(?:\b(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|(?:\d{1,3}\.){3}\d{1,3})|(?:https?:\/\/)?\[[0-9a-f]*::[0-9a-f:]*\]):(\d{2,5})\b/i;
const PORT_LINE =
  /\b(?:listening|listens|serving|running|started|available)\b[^\n]*?\b(?:on|at)\s+(?:\S+\s+)?port(?:\(s\))?\s*:?\s*(\d{2,5})\b|\blistening on\s+:?(\d{2,5})\b/i;
/** A line about reaching somewhere else (a database, a host to copy to), not listening. */
const OUTBOUND =
  /\b(?:connect(?:ing|ed|ion)?|dial(?:ing)?|fetch(?:ing|ed)?|download(?:ing|ed)?|refused)\b/i;

const isPort = (value: string | undefined): value is string => {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65_536;
};

export const servingAddress = (lines: Iterable<string>): string | null => {
  let found: string | null = null;
  for (const line of lines) {
    if (OUTBOUND.test(line)) continue;
    const host = HOST_PORT.exec(line);
    if (host != null && isPort(host[1])) {
      found = host[0];
      continue;
    }
    const port = PORT_LINE.exec(line);
    const value = port?.[1] ?? port?.[2];
    if (isPort(value)) found = `port ${value}`;
  }
  return found;
};
