import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Choice } from "./controls";

it("a grouped choice shows each model under its provider, as the chat's picker does", () => {
  const onChange = vi.fn();
  render(
    <>
      <span id="m-label">Model</span>
      <Choice
        id="m"
        value="abacus/route-llm-code"
        groups={[
          {
            label: "Abacus.AI",
            options: [
              { value: "abacus/route-llm-code", label: "RouteLLM" },
              { value: "abacus/claude", label: "Claude" },
            ],
          },
          {
            label: "OpenRouter",
            options: [{ value: "openrouter/claude", label: "Claude · Free" }],
          },
        ]}
        onChange={onChange}
      />
    </>
  );
  const select = screen.getByRole("combobox", { name: "Model" });
  const groups = [...select.querySelectorAll("optgroup")].map((group) => [
    group.label,
    [...group.querySelectorAll("option")].map((option) => option.textContent),
  ]);
  expect(groups).toEqual([
    ["Abacus.AI", ["RouteLLM", "Claude"]],
    ["OpenRouter", ["Claude · Free"]],
  ]);
  fireEvent.change(select, { target: { value: "openrouter/claude" } });
  expect(onChange).toHaveBeenCalledWith("openrouter/claude");
});
