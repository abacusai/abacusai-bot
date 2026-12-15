import { app } from "electron";

import { type Paper, paperFor } from "./paper";

/**
 * This computer's paper: the size the user's words name, else the country it
 * is set to (its time zone when it names none). A hosted server's country is
 * its data centre's, not the user's: A4 there unless the words name one.
 */
export const paperHere = (request = ""): Paper => {
  const local = import.meta.env.ABACUS_WEB_HOST !== true;
  let country: string | null = null;
  try {
    country = local ? app.getLocaleCountryCode() : null;
  } catch {
    // Not in the app (a test): the time zone says where.
  }
  return paperFor({
    request,
    country,
    timeZone: local ? Intl.DateTimeFormat().resolvedOptions().timeZone : null,
  });
};
