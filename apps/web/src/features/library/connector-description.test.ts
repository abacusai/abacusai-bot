import { CONNECTORS } from "@abacus-ai/connectors/registry";
import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";

import enUS from "#locales/en-US.json";
import esES from "#locales/es-ES.json";

import {
  connectorDescription,
  connectorSearchText,
} from "./connector-description";

const descriptions = (
  enUS as { connectors: { descriptions: Record<string, string> } }
).connectors.descriptions;

describe("connector descriptions", () => {
  it("en-US carries every registry connector's description, word for word", () => {
    // A new or reworded connector in the registry must be copied here (and
    // translated: check:locales fails on a locale left in English).
    expect(descriptions).toEqual(
      Object.fromEntries(CONNECTORS.map((c) => [c.id, c.description]))
    );
  });

  const tFor = (language: string, resource: object) => {
    const i18n = createInstance();
    void i18n.init({
      lng: language,
      fallbackLng: "en-US",
      resources: {
        "en-US": { translation: enUS },
        [language]: { translation: resource },
      },
      initAsync: false,
    });
    return i18n.t;
  };
  const whatsapp = CONNECTORS.find((c) => c.id === "messaging-whatsapp")!;

  it("reads in the UI language", () => {
    const t = tFor("es-ES", esES);
    expect(connectorDescription(t, whatsapp)).not.toBe(whatsapp.description);
    expect(connectorDescription(t, whatsapp)).toBe(
      (esES as typeof enUS).connectors.descriptions["messaging-whatsapp"]
    );
  });

  it("falls back to the registry's English for a connector with no key", () => {
    const t = tFor("es-ES", esES);
    const unknown = { id: "not-a-connector", description: "Plain English." };
    expect(connectorDescription(t, unknown)).toBe("Plain English.");
  });

  it("search matches the English and the translated description", () => {
    const t = tFor("es-ES", esES);
    const text = connectorSearchText(t, whatsapp);
    expect(text).toContain("QR code");
    expect(text).toContain(connectorDescription(t, whatsapp));
  });
});
