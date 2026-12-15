/**
 * A connector's description in the reader's language. The registry's English
 * stays the source (the agent's routing hints read it there); the UI reads the
 * copy in `connectors.descriptions.<id>`, which every locale translates, and
 * falls back to the registry's English for a connector a locale lacks.
 */
import type { Connector } from "@abacus-ai/connectors/registry";
import type { TFunction } from "i18next";

export const connectorDescription = (
  t: TFunction,
  entry: Pick<Connector, "id" | "description">
): string =>
  t(`connectors.descriptions.${entry.id}`, {
    defaultValue: entry.description,
  });

/** What a connector search matches: its name and both descriptions. */
export const connectorSearchText = (
  t: TFunction,
  entry: Pick<Connector, "id" | "name" | "description">
): string =>
  `${entry.name} ${entry.description} ${connectorDescription(t, entry)}`;
