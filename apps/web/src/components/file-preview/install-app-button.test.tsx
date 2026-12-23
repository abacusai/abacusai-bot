/**
 * Install is offered only where it would work: a page the install would
 * refuse shows why in its menu, never a button that fails on click. A page
 * kept by itself says so.
 */
import { FREE_LIMIT_PREFIX } from "@abacus-ai/contract/billing-plan";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "#renderer/lib/i18n";

const install = vi.hoisted(() => vi.fn());
const requestPlanDialog = vi.hoisted(() => vi.fn());
vi.mock("#renderer/lib/upgrade-dialog", () => ({ requestPlanDialog }));
vi.mock("#renderer/lib/toast", () => ({
  showError: vi.fn(),
  showInfo: vi.fn(),
}));
const status = vi.hoisted(() => vi.fn());
vi.mock("#renderer/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#renderer/lib/platform")>()),
  IS_ELECTRON: true,
}));
vi.mock("#renderer/lib/use-app-context", () => ({
  useAppContext: () => ({
    transport: {
      client: {
        system: {
          artifactApps: {
            status,
            install,
            open: vi.fn(),
            sendCopy: vi.fn(),
          },
        },
      },
    },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: () => "/sessions/s1",
}));

const { InstallAppRowButton } = await import("./install-app-button");

beforeAll(initI18n);
beforeEach(() => status.mockReset());

const row = () =>
  render(<InstallAppRowButton target="/w/site/index.html" sessionId="s1" />);
const openMenu = async () => {
  const more = await screen.findByRole("button", { name: "More actions" });
  fireEvent.click(more);
};

it("offers no Install on a page the install would refuse, and says why in its menu", async () => {
  status.mockResolvedValue({
    installable: false,
    appId: null,
    installed: false,
    kind: "site",
    why: "This page needs a server running on this computer, so it can't be installed as an app.",
  });
  row();
  await openMenu();
  await screen.findByText(/needs a server running on this computer/);
  expect(document.querySelector('[data-slot="install-app-button"]')).toBeNull();
  // A copy is one file, not an app: still offered.
  expect(document.querySelector('[data-slot="send-copy-item"]')).not.toBeNull();
  expect(
    document
      .querySelector('[data-slot="install-app-why"]')
      ?.getAttribute("aria-disabled")
  ).toBe("true");
});

it("shows nothing for a page that is no app and has no reason", async () => {
  status.mockResolvedValue({
    installable: false,
    appId: null,
    installed: false,
    kind: "site",
  });
  const view = row();
  await waitFor(() => expect(status).toHaveBeenCalled());
  expect(view.container.textContent).toBe("");
});

it("says a page kept by itself is in Your apps, and still offers Install", async () => {
  status.mockResolvedValue({
    installable: true,
    appId: "a1",
    installed: false,
    kind: "app",
    kindSaid: true,
  });
  row();
  await screen.findByText("Kept in Your apps");
  expect(
    document.querySelector('[data-slot="install-app-button"]')
  ).not.toBeNull();
});

it("says nothing more once it is installed", async () => {
  status.mockResolvedValue({
    installable: true,
    appId: "a1",
    installed: true,
    kind: "app",
    kindSaid: true,
  });
  row();
  await screen.findByText("Open app");
  expect(screen.queryByText("Kept in Your apps")).toBeNull();
});

it("asks for the plan when a previous chat's Install hits the site limit", async () => {
  status.mockResolvedValue({
    installable: true,
    appId: null,
    installed: false,
    kind: "app",
  });
  install.mockRejectedValueOnce(new Error(FREE_LIMIT_PREFIX.sites));
  row();
  fireEvent.click(await screen.findByRole("button", { name: "Install" }));
  await waitFor(() =>
    expect(requestPlanDialog).toHaveBeenCalledWith("paid_feature")
  );
  expect(install).toHaveBeenCalledWith({
    target: "/w/site/index.html",
    sessionId: "s1",
  });
  expect(screen.queryByText("Kept in Your apps")).toBeNull();
});
