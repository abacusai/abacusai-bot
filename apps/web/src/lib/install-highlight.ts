import { Store } from "@tanstack/react-store";

/**
 * A page whose Install button rings (a feature intro's Try it): the page's
 * path or local URL, as its artifact row has it. Once its button is on screen
 * it rings until the user clicks anywhere or the button goes (they left the
 * chat); unclaimed, it lapses after POINT_MS.
 */
export const installHighlight = new Store<string | null>(null);

const POINT_MS = 15_000;
let unpoint: ReturnType<typeof setTimeout> | undefined;

export const pointInstall = (page: string) => {
  clearTimeout(unpoint);
  installHighlight.setState(() => page);
  unpoint = setTimeout(() => installHighlight.setState(() => null), POINT_MS);
};

/** Its button is on screen: it rings until clearInstall. */
export const claimInstall = () => clearTimeout(unpoint);

export const clearInstall = () => {
  clearTimeout(unpoint);
  installHighlight.setState(() => null);
};

const GUEST_WORKSPACE = "/workspace/";
const normal = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/** A sandbox's /workspace/... path as the host's path under its workspace root. */
const onHost = (path: string, workspaceRoot: string | null): string =>
  workspaceRoot != null && path.startsWith(GUEST_WORKSPACE)
    ? normal(workspaceRoot) + path.slice(GUEST_WORKSPACE.length - 1)
    : path;

/**
 * Whether a button's target is the pointed page: either separator, a Windows
 * drive in any case, and a sandbox's /workspace/... path as that file under
 * the chat's workspace root.
 */
export const samePage = (
  pointed: string | null,
  target: string,
  workspaceRoot: string | null = null
): boolean => {
  if (pointed == null) return false;
  const a = onHost(normal(pointed), workspaceRoot);
  const b = onHost(normal(target), workspaceRoot);
  return (
    a === b || (/^[a-z]:\//i.test(a) && a.toLowerCase() === b.toLowerCase())
  );
};
