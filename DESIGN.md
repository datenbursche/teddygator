---
version: alpha
name: "teddygator"
description: "A picture-book evening: a bear-gator talks to you and puts stories on chips."
quelle: "own design, approved 2026-12-27; light theme derived from the same colours, approved 2026-12-28"
geprueft_mit: "impeccable critique, independent critic (non-forked)"
offen: []

colors:
  primary: "#E5AF60"
  on-primary: "#1E332C"
  canvas: "#2F5146"
  panel: "#1E332C"
  ink: "#FBF4DC"
  muted: "#C9D8C8"
  speech: "#FBF4DC"
  on-speech: "#1E332C"
  outline: "#7FA393"
  divider: "#466A5E"
  success: "#A6C978"
  warning: "#F2C684"
  danger: "#A93B2B"
  on-danger: "#FFF6EC"

typography:
  display:
    fontFamily: "Baloo 2"
    fontSize: 38px
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: 0px
  heading:
    fontFamily: "Baloo 2"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0px
  button:
    fontFamily: "Baloo 2"
    fontSize: 18px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0px
  body:
    fontFamily: "Hanken Grotesk"
    fontSize: 17px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0px
  small:
    fontFamily: "Hanken Grotesk"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: 0px

rounded:
  cover: 14px
  row: 18px
  panel: 28px
  pill: 26px
spacing:
  sm: 8px
  md: 14px
  lg: 22px
  xl: 32px

components:
  page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
  panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
    padding: 22px
  panel-hint:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    typography: "{typography.small}"
  speech:
    backgroundColor: "{colors.speech}"
    textColor: "{colors.on-speech}"
    typography: "{typography.display}"
    rounded: "{rounded.panel}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.on-danger}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
  status-ok:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.success}"
  status-warning:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.warning}"
---

## Overview
A children's-book evening instead of an admin panel. TeddyGator speaks in first person, in short sentences, and always says what to do next. It must never look like a server dashboard.

## Colors
- `{colors.primary}` ONLY for: the one main action per page, shelf boards, the stage while a chip is being filled, "missing" or "new" badges, and ticks and letters that guide through a long list.
- `{colors.speech}` ONLY for what TeddyGator says and for the selected option.
- `{colors.danger}` ONLY for overwriting a chip and for error symbols.
- `{colors.warning}` for warning text on `{colors.canvas}`; `{colors.success}` for "done" and "online".
- `{colors.outline}` for borders of controls, `{colors.divider}` for lines inside a panel.

## Typography
`{typography.display}` belongs to TeddyGator's speech, `{typography.heading}` to panels. When in doubt, make text bigger before making it bolder. Nothing is smaller than 14 px.

## Layout
Mobile first: one column, 20 px side margin, navigation at the bottom. From 900 px: navigation at the top, content up to 1280 px, main column plus a 400 to 460 px side column. Every touch target is at least 44 px high.

## Elevation & Depth
Hierarchy comes from colour steps: `{colors.canvas}`, then `{colors.panel}`, then `{colors.speech}`. There are no shadows.

## Shapes
Stories are squares with `{rounded.cover}`, chips are always circles. Panels use `{rounded.panel}`, buttons `{rounded.pill}`.

## Components
- Speech bubble: one per page, with a tail pointing to TeddyGator.
- Shelf: covers stand on a board in `{colors.primary}`. A tick means "on a chip".
- Rows of tabs, letters and new albums scroll sideways on a phone and are cut off at the edge, so it shows that there is more.
- Tabs for adding content are named after what one gets (audiobooks, programmes, music), never after the service. The service stands in small print below the search.
- Going one step up is a plain link above the speech bubble, named after where it leads.
- What a chip will hold is shown as a row with round covers, at most three on top of each other. A chip that still waits has only an outline.
- Player: one cream-coloured bar at the bottom, above the navigation on a phone. It stays while pages change. In lists a round play button stands next to the row, never inside it; on covers it sits in the upper right corner.
- Stage: the full TeddyGator figure appears only at the start and while filling chips. It breathes while waiting, shakes for a used chip and hops on success. With "reduce motion" it stands still.

## Do's and Don'ts
### Do
- Say what happened, that nothing was lost, and what to do next.
- Keep covers large and uncluttered.
### Don't
- No gradients, glass effects, drop shadows or second accent colour.
- No technical terms, ids or JSON on normal pages.
- No emoji as icons, no third-party brands or box names in texts and examples.
