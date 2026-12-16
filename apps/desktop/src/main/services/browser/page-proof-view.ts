import { randomUUID } from "node:crypto";

import { WebContentsView } from "electron";

/** A fresh, silent view for the first load of a presented local URL. */
export const pageProofView = (): WebContentsView => {
  const view = new WebContentsView({
    webPreferences: {
      partition: `page-check-${randomUUID()}`,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      focusOnNavigation: false,
      // No alert, confirm or prompt from the page: nobody is there to answer.
      disableDialogs: true,
    },
  });
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.setAudioMuted(true);
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  return view;
};
