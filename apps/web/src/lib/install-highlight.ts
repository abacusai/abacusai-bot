import { Store } from "@tanstack/react-store";

/**
 * A page whose Install button shows itself briefly when it is next on screen
 * (a feature intro's Open it): the page's path or local URL, as its artifact
 * row has it. Cleared once shown, or after POINT_MS when no button took it.
 */
export const installHighlight = new Store<string | null>(null);

const POINT_MS = 15_000;
let unpoint: ReturnType<typeof setTimeout> | undefined;

export const pointInstall = (page: string) => {
  clearTimeout(unpoint);
  installHighlight.setState(() => page);
  unpoint = setTimeout(() => installHighlight.setState(() => null), POINT_MS);
};

const GUEST_WORKSPACE = "/workspace/";
const normal = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * Whether a button's target is the pointed page: either separator, a Windows
 * drive in any case, and a sandbox's /workspace/... path for the same file
 * under the host's workspace.
 */
export const samePage = (pointed: string | null, target: string): boolean => {
  if (pointed == null) return false;
  const a = normal(pointed);
  const b = normal(target);
  if (a === b) return true;
  if (/^[a-z]:\//i.test(a) && a.toLowerCase() === b.toLowerCase()) return true;
  const guest = (sandbox: string, host: string) =>
    sandbox.startsWith(GUEST_WORKSPACE) &&
    host.endsWith(sandbox.slice(GUEST_WORKSPACE.length - 1));
  return guest(a, b) || guest(b, a);
};
