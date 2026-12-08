/**
 * Whether a page needs a server running on this computer: an app is the
 * page and its files, opened with no server behind it, so a page that asks
 * a local address (http://localhost:5000, ws://127.0.0.1) or asks its own
 * origin for something that is no file beside it (fetch("/api/items")) is a
 * front end of a server, not an app.
 */

/**
 * A loopback address a page or its scripts use: as a value (a string or an
 * attribute), never one only mentioned in a comment, text or a link
 * ("open http://localhost:8000 to play").
 */
const LOOPBACK =
  /(?<!href\s*=\s*['"]?)(?<=['"`=]\s*)(?:https?|wss?):\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#][^\s'"`<>)]*)?/i;

/**
 * A request a script makes with a written address: fetch, axios, jQuery,
 * EventSource, WebSocket, XMLHttpRequest.open. The address is group 2 or 4.
 */
const REQUEST =
  /(?:\bfetch|\baxios(?:\.(?:get|post|put|patch|delete|request))?|\$\.(?:get|post|getJSON|ajax)|\bnew\s+(?:EventSource|WebSocket))\s*\(\s*(['"`])((?:(?!\1)[^\n\\]){0,300})\1|\.open\s*\(\s*['"](?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|get|post|put|patch|delete|head|options)['"]\s*,\s*(['"`])((?:(?!\3)[^\n\\]){0,300})\3/g;

/**
 * What in `text` (a page or one of its scripts) needs a server, as written,
 * or null. `exists` says whether a path from the page's folder ("data.json",
 * "api/items") is a file or folder there; "/x" is read from the page's
 * folder too, as the app serves it.
 */
/**
 * JavaScript without its comments: a "//" or "/* *\/" outside a string,
 * template or regex-looking span. A commented-out address uses no server.
 */
export const withoutJsComments = (code: string): string => {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (quote != null) {
      out += c;
      if (c === "\\") {
        out += code[i + 1] ?? "";
        i++;
      } else if (c === quote || (c === "\n" && quote !== "`")) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      quote = c;
      out += c;
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      const end = code.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    out += c;
  }
  return out;
};

/**
 * A page or script as it runs: HTML comments gone everywhere, JavaScript
 * comments inside <script> blocks (and in a .js file, the whole text).
 * Page text keeps its own words ("it's"), never read as code.
 */
export const runningCode = (text: string, isHtml: boolean): string => {
  if (!isHtml) return withoutJsComments(text);
  const html = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  return html.replace(
    /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>|$)/gi,
    (_all, open: string, body: string, close: string) =>
      open + withoutJsComments(body) + close
  );
};

export const serverNeed = (
  text: string,
  exists: (fromPage: string) => boolean,
  isHtml = false
): string | null => {
  text = runningCode(text, isHtml);
  const loopback = LOOPBACK.exec(text);
  if (loopback != null) return loopback[0];
  for (const match of text.matchAll(REQUEST)) {
    const written = (match[2] ?? match[4] ?? "").trim();
    // Built at run time from a value: only the part before it is known.
    const known = written.split("${")[0]!;
    if (known.length === 0 || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(known))
      continue;
    const path = known.split(/[?#]/)[0]!;
    // "/api/items/${id}": the folder it names; "/api/items": the file.
    const open = path === known && known !== written;
    const asked = (open ? path.replace(/[^/]*$/, "") : path)
      .replace(/^(?:\.\/)+/, "")
      .replace(/^\/+|\/+$/g, "");
    let decoded = asked;
    try {
      decoded = decodeURIComponent(asked);
    } catch {
      /* as written */
    }
    if (decoded.length === 0 || decoded.startsWith("..")) continue;
    if (!exists(decoded)) return written;
  }
  return null;
};
