import { expect, it } from "vitest";

import { selectedText } from "./selection";

// Review: quoting a sentence across a link preview sent its full address,
// a signed query included, with the next turn.
it("copies a link preview's address, and quotes only the words shown", () => {
  const fragment = () => {
    const template = document.createElement("template");
    template.innerHTML =
      'See the <a href="https://files.example/inv.pdf?sig=SECRET" data-copy-url="https://files.example/inv.pdf?sig=SECRET">invoice</a> today';
    return template.content;
  };
  expect(selectedText(fragment())).toContain("sig=SECRET");
  expect(selectedText(fragment(), { links: "label" })).toBe(
    "See the invoice today"
  );
});
