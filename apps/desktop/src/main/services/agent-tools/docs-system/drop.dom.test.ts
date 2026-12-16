// @vitest-environment jsdom
import { expect, it } from "vitest";

import { dropNumbers, requestWords, takeOutNumber } from "./drop";

const REQUEST =
  "Make a poster for a café with six offers: coffee, tea, croissant, muffin, sandwich, juice, each with a price.";

const run = (html: string, numbers: string[]): string[] => {
  document.body.innerHTML = html;
  return dropNumbers(document, numbers, requestWords(REQUEST), takeOutNumber);
};

it("a made-up price costs only the price: the offer keeps the user's words", () => {
  const dropped = run(
    '<ul><li><span>Coffee</span><span class="price">₹120</span></li><li>Tea — ₹80</li></ul>',
    ["120", "80"]
  );
  expect(document.body.textContent).toBe("CoffeeTea");
  expect(document.querySelectorAll("li")).toHaveLength(2);
  expect(dropped).toEqual(['120 (from "Coffee₹120")', '80 (from "Tea — ₹80")']);
});

it("a line the model wrote around a made-up number still goes whole", () => {
  run("<p>Sales grew 40% last quarter.</p><p>Coffee</p>", ["40"]);
  expect(document.body.textContent).toBe("Coffee");
});
