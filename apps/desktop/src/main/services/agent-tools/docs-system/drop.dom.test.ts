// @vitest-environment jsdom
import { expect, it } from "vitest";

import { dropNumbers } from "./drop";
import { unsupportedNumbers } from "./faithful";

const run = (html: string, numbers: string[]): string[] => {
  document.body.innerHTML = html;
  return dropNumbers(document, numbers);
};

it("a made-up price costs only the price: the offer keeps the user's words", () => {
  const dropped = run(
    '<ul class="offers"><li><span>Coffee</span><span class="price">₹120</span></li><li>Tea — ₹80</li></ul>',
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

it("keeps signed prices, phone numbers, dates and IDs alongside a rejected price", () => {
  run(
    '<div class="offers"><p>Tea −$42, 12/24/2026, +1 415 555 0123, INV-123 — $77</p></div>',
    ["77"]
  );
  expect(document.body.textContent).toBe(
    "Tea −$42, 12/24/2026, +1 415 555 0123, INV-123"
  );
});

it("leaves a following currency sign with its own price", () => {
  run('<div class="offers"><p>Tea $77 $42</p></div>', ["77"]);
  expect(document.body.textContent).toContain("$42");
});

it("keeps the attached price and quantity when a different offer price is rejected", () => {
  const bad = unsupportedNumbers("Tea 34 $137.50 Coffee USD 77", {
    brief: 'Menu from attachment\nitem,qty,price\nTea,34,"137.50"\nCoffee,,',
    computed: [],
    today: "",
  });
  expect(bad).toEqual(["77"]);
  run(
    '<div class="offers"><p>Tea 34 $137.50</p><p>Coffee USD 77</p></div>',
    bad
  );
  expect(document.body.textContent).toBe("Tea 34 $137.50Coffee");
});
