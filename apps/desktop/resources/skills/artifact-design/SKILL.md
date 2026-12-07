---
name: Artifact design
description: >-
  Build a page people can use with the artifact tool: a report, dashboard, one-pager, diagram or small working tool. Read this before calling artifact.
---

# Artifact design

An artifact is one HTML file that opens beside the chat and can be shared by
link. Use one when the answer is something people will read again, use or pass
on. A short answer stays in the chat.

## Pick the kind

| Kind | Use it for | Lead with |
| --- | --- | --- |
| report | Findings and write-ups | The conclusion, then the evidence |
| dashboard | Numbers people scan | Three or four key numbers, then charts |
| page | One-pagers, invites, landing pages | The one thing the reader should do |
| diagram | How something works | The picture, with short labels |
| tool | Calculators, trackers, planners, checklists | What it does, ready to use |

## What the shell gives you

`artifact` wraps your markup in a shell. It sets the title, the palette in light
and dark, the fonts (in the page's own script too), the language and the phone
width, and keeps the page off the network. Write only what goes inside
`<body>`, and pick the look with `theme`:

| theme | For |
| --- | --- |
| ink | Business, data, plans (the default) |
| warm | A shop, food, family, invitations |
| calm | Health, learning, travel |
| bold | Launches, events, sport |

Give `lang` for a page that is not in English.

Colours come only from these tokens, so the page works in both themes:
`--bg`, `--paper`, `--ink`, `--soft`, `--line`, `--tint`, `--accent`,
`--good`, `--warn`, `--bad`, and `--good-tint`, `--warn-tint`, `--bad-tint`.
Never write a colour (`#c0652b`, `rgb(…)`) of your own for backgrounds or text.
Only a chart that needs more series than the tokens may add its own.

Ready-made parts. Use them instead of styles of your own:

| Part | Markup |
| --- | --- |
| Column | `.page` around `section`s |
| Opening | `.eyebrow`, `h1`, `.lede` |
| Key numbers | `.stats` > `.stat` with the number in `b`, the label in `span`, a change in `em.up` or `em.down` |
| Bar chart | `.bars` > `<p><span>Jan</span><i style="--v:69%"></i><b>€4,200</b></p>`, `--v` to scale |
| Options side by side | `.compare` > one `.card` each (`.card.pick` for the one to choose), facts in a `dl` |
| Good / to watch | `.cols` > `.card.good` and `.card.warn` |
| Cards in a row | `.cols` > `.card` |
| Priced list (menu, price list, catalogue) | `.items` > `.item` with the name in `b`, a line about it in `span`, the price in `em` |
| Schedule (one day's times, steps, an agenda) | `.items.when` > `.item` with the time in `em`, then `b` and `span` |
| Table | `.table` around `table.grid` (`.n` on number columns), few columns |
| Status | `.pill` with `.good`, `.warn` or `.bad`; `.bar` for progress |
| Nothing yet | `.empty`: one line saying how to start |
| Sources | `.source` at the end |
| Other charts | `.chart`: an inline SVG, coloured with `style="fill:var(--accent)"` |

Open a report or dashboard the same way: eyebrow, `h1`, a short `.lede`, then
the stats. Put the number first in each `.stat`, and show each figure once.

## Rules

- Everything lives in the file, apart from the shell's fonts. The page cannot fetch data, and images must be
  `data:` URLs. Put the numbers in the page.
- Draw charts as inline SVG, to scale, with every label naming a real value.
  Use a chart library only for a tool that really needs one, pinned to an exact
  version on `https://cdnjs.cloudflare.com`.
- Scripts are for tools. A report, dashboard, page or diagram needs none.
- Keep real figures real. Sample data says it is sample data, on the page.
- A calculator opens with example inputs already in, so it shows a result.
- A tool that keeps what people enter (a tracker, ledger, list, planner, a
  game's progress) saves it with `localStorage`: read on load, write on every
  change, keep the same keys across edits. The app keeps it on the user's
  computer, the same in the preview and in the installed app. It starts with
  no rows: no sample, example or demo entries, not even ones dated today. The
  empty state says how to add the first; only a form's date may start as today.
  Counts over days (streaks, misses, rates) look only at days that are over
  and on or after the day each item was added: save that date with it (items
  the page starts with were added the day it is first opened). Today is not a
  miss until it ends, so on day one nothing is missed.
- Give the page a real name: a short noun phrase, not a sentence.
- Never add a password field. Never ask for a card number or a login.
- Lay out with the parts above. Nothing may scroll sideways at phone width:
  options people compare are `.compare` cards, not a wide table.
- Keep content in its natural form. Things that each have one price (a menu,
  price list, catalogue) or one time (a day's schedule) are a list under
  headings; an invitation is a page. Figures people read across rows and
  columns stay a table: sales by month (a chart may sit beside the table, never
  in its place), a quote's quantity × price, a timetable by day or room.
- A control that is on or off (a tick box, a day in a tracker) is a `button`
  with `aria-pressed`: the shell draws it empty when off, so put no mark in it
  then (a ✓ shows only once it is on); give the on state its own look. Size controls to fit a phone: seven day boxes and a name fit in
  390 px.
- Each save looks at the page as a phone shows it and names what a person
  would hit. Fix that with `edit` before you present it.

## Working with it

1. Call `artifact` with `action: "create"`.
2. Call `present_deliverable` with the path it returns. The page opens beside
   the chat.
3. For a change, call `artifact` with `action: "edit"` and small replacements,
   then present it again. Each change saves a version. For a new look or a
   change to most of the page, call `create` with the page's `slug`: it rewrites
   that page as its next version, so the user still has one page.
4. To go back, use `action: "restore"` with the version number.

Sharing is the user's choice: they press Share. Never tell them a page is
public unless they published it.
