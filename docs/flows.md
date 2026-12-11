# Flows

Some screens have no address: a menu that's open, a confirmation dialog, a form with an error under one field. A
**flow** reaches such a screen with a few steps, and takes a screenshot wherever you say. This page is also the
reference for every step, used by flows, `--do`, sessions and the MCP tools.

```yaml
# flows/delete-account.yaml
start: /settings/account
steps:
  - click: "role=button[name='Delete account']"
  - wait: 'role=dialog'
  - shot: confirm
  - fill: 'input[name=confirm]'
    with: 'wrong words'
  - click: "role=button[name='Delete']"
  - wait: 'text=Type DELETE to confirm'
  - shot: error
```

```sh
facetshot flows/delete-account.yaml --on phone,desktop --as light,dark
```

Each `shot` becomes a screen of its own in the results, here `delete-account.confirm` and `delete-account.error`,
each with its own contact sheet. The flow runs from the start once per device and variant.

![The flow's two shot steps, confirm and error, become two screens, each with a contact sheet of desktop and phone in light and dark](images/flows-shots.svg)

## Steps without a file

For a quick look, give the steps on the command line with `--do`. They are played on every target you name, and
each `shot` is a screenshot:

```sh
facetshot /settings/account --do "click:role=button[name='Delete account']" --do "wait:role=dialog" --do shot:confirm
```

Agents pass the same strings in the MCP tools' `steps`, and sessions take them in `act`.

## Steps

The second column is how a step is written in a flow file; the third is the same step on the command line, in
`act`, and in MCP `steps`.

| Step                     | In a flow file                          | Inline                      | Does                                                                                                |
| ------------------------ | --------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------- |
| click                    | `click: <element>`                      | `click:<element>`           | clicks it                                                                                           |
| double-click             | `dblclick: <element>`                   | `dblclick:<element>`        | double-clicks it                                                                                    |
| right-click              | `rightclick: <element>`                 | `rightclick:<element>`      | right-clicks it, to open a context menu                                                             |
| tap                      | `tap: <element>`                        | `tap:<element>`             | taps it; a click where there's no touch screen (desktop)                                            |
| long press               | `longpress: <element>`                  | `longpress:<element>`       | presses and holds it for 0.8 s                                                                      |
| hover                    | `hover: <element>`                      | `hover:<element>`           | moves the pointer over it                                                                           |
| focus                    | `focus: <element>`                      | `focus:<element>`           | focuses it                                                                                          |
| drag                     | `drag: <element>` + `to: <element>`     | `drag:<element>><element>`  | drags the first onto the second                                                                     |
| fill                     | `fill: <element>` + `with: <text>`      | `fill:<element>=<text>`     | replaces a field's text                                                                             |
| type                     | `type: <text>`                          | `type:<text>`               | types into whatever has focus                                                                       |
| press                    | `press: <key>`                          | `press:<key>`               | presses a key, with modifiers: `Enter`, `Escape`, `Shift+Meta+K`                                    |
| select                   | `select: <element>` + `option: <value>` | `select:<element>=<value>`  | picks an option in a `<select>`                                                                     |
| scroll the page          | `scroll: <pixels>`                      | `scroll:<pixels>`           | scrolls what is in the middle of the screen (a list, or the page) by that much                      |
| scroll to the end        | `scroll: end` (or `start`)              | `scroll:end`                | scrolls it to the bottom (or the top)                                                               |
| scroll to an element     | `scroll: <element>`                     | `scroll:<element>`          | scrolls the element into view                                                                       |
| scroll inside an element | `scroll: <element>` + `by: <pixels>`    | `scroll:<element>=<pixels>` | scrolls the scrollable box the element is in (or is) by that much; `by: end` or `start` to its edge |
| wait                     | `wait: <element>`                       | `wait:<element>`            | waits until it is visible (up to 15 s)                                                              |
| pause                    | `wait: <milliseconds>`                  | `wait:500`                  | waits that long (a plain number; at most 60000). Rarely needed: see below                           |
| wait until gone          | `gone: <element>`                       | `gone:<element>`            | waits until it is hidden (up to 15 s)                                                               |
| go to                    | `goto: <path>`                          | `goto:<path>`               | opens another address                                                                               |
| back, forward, reload    | `back` or `back: true`                  | `back`                      | the browser's buttons                                                                               |
| menu                     | `menu: File>Export…`                    | `menu:File>Export…`         | chooses an item from a desktop app's menu bar                                                       |
| screenshot               | `shot: <name>`                          | `shot:<name>`               | waits for the screen to be ready, then takes a screenshot                                           |

In a page, scrolling sets the scroll position of the nearest scrollable box directly, so a list inside a phone
layout scrolls even though the page itself doesn't. On the iOS simulator, `scroll: <element>` swipes up until the
element is on screen, and `scroll: end` (or `start`) swipes until the screen stops changing, 15 swipes at most.

A flow with no `shot` step takes one screenshot at the end. Steps that act on an element wait up to 10 seconds for
it.

A `shot` after a step waits by itself: on a page until it is [ready](configuration.md#webready), and in an app until
the screen has stopped changing, at least 0.6 s after the step. So a fixed pause before a `shot` usually adds time
on every device and variant and nothing else. To wait for something that appears after work (a saved message, a
dialog), name it: `wait: text=Saved`. The summary says how long a run spent in fixed pauses. Inline, `fill:` and `select:` take the text after the last `=`, so the text itself can't contain `=`; use a flow
file for such text.

Steps are played as written: they aren't filled with placeholders or environment variables. A sign-in flow (a
persona's `login`) therefore holds its credentials as written. Use a test account, keep the flow out of git, or give
the persona a `storageState` file instead ([Personas](auth-and-data.md#personas)).

## Naming an element

Wherever a step takes `<element>`, you can write any of these:

| Write                           | Means                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `Save draft`, `새 음성 메모`    | plain words: the element with that name, label, text, title or placeholder, on every platform |
| `role=button[name='Save']`      | an element by its accessible role and name. It survives most layout and style changes         |
| `text=Forgot password?`         | an element by its visible text                                                                |
| `label=Email`                   | the field with that label                                                                     |
| `placeholder=Search`            | the field with that placeholder                                                               |
| `alt=Logo`                      | the image with that alt text                                                                  |
| `title=Close`                   | the element with that `title` attribute                                                       |
| `testid=menu`                   | the element with `data-testid="menu"`                                                         |
| `#submit`, `.card:nth-child(2)` | plain CSS, or any other [Playwright selector](https://playwright.dev/docs/other-locators)     |
| `@x,y`                          | a point, in CSS pixels from the top left of the screen                                        |
| `e14`                           | in a [session](sessions.md), the element with that ref in the latest list                     |

`label=`, `placeholder=`, `alt=`, `title=` and `testid=` use Playwright's `getByLabel`, `getByPlaceholder`,
`getByAltText`, `getByTitle` and `getByTestId`. `role=` and `text=` are Playwright's own selector engines. When
several elements match, the first one is used.

To write one flow for the web, the iOS simulator and Mac windows:

- **Plain words** are words with a space, a capital or a letter outside English (`Save`, `Save draft`, `받아쓰기`) and
  no selector syntax. A single lowercase word (`button`) is still a CSS tag name.
- **Toggles:** `role=switch`, `role=checkbox` and `role=toggle` all find a toggle, whichever role the platform gives
  it (iOS and Mac call it a switch; a web page may draw a checkbox).
- **Names** are compared as a person reads them on iOS and Mac: any case, runs of spaces as one, and Hangul or
  accented letters the same whether composed or not.
- **`tap`** is a click on a page without a touch screen, so a flow written for the phone also runs on desktop.

## Finding the steps

If you don't know the steps yet, open a [session](sessions.md), try them one at a time, and close it with
`--save flows/name.yaml`. The steps that worked become a flow.

## A batch to run again

Flows and profiles together make a plan you can run whenever you like. Decide once what to look at and how to get
there, then let facetshot do it on every device and variant:

1. Write a flow for each state that no address reaches (or save one from a session).
2. List the pages and the flows in a profile's `targets`. A pattern such as `flows/*.yaml` takes every flow in the
   folder.
3. Run `facetshot -p release` (MCP: `capture` with `profile: "release"`) whenever you need to check everything.

```ts
profiles: {
	release: { targets: ['/', '/pricing', 'flows/*.yaml'], on: ['review'], as: ['light', 'dark', 'large'] }
}
```

The run plays the same steps everywhere, so the screenshots can be compared from one run to the next with
`facetshot diff`. `facetshot list flows` and `facetshot list profiles` show what a project already has.

## When a step fails

The screenshots the flow didn't reach are reported as failed, with the step that stopped it:

```
delete-account.error phone/light: step 6 of delete-account ({"click":"role=button[name='Delete']"}) didn't work: Timeout 10000ms exceeded. Closest on screen: button "Delete account".
```

When the element a step names isn't there, the message ends with the elements on screen whose names come closest,
on every platform, so a misspelt or renamed label shows at once.

The contact sheet then shows how far the flow got on each device.

## Flows on apps

The same flow file works outside the browser. This table is the one place that says which steps work where:

| Where                                | Steps that work                                                                                                                                                                                                                                                                                             | Elements named by                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Electron, Tauri's UI in WebKit       | every step, as in a browser; `menu:` in Electron                                                                                                                                                                                                                                                            | everything above                                                                                       |
| Native Mac apps, Tauri's real window | every step but `longpress`, `back`, `forward` and `reload` ([how each is done](desktop.md#steps-in-a-mac-window))                                                                                                                                                                                           | plain words, `role=`, `text=`, `label=`, `title=` (the whole name, any case), a point, a session's ref |
| iOS simulator                        | `click`/`tap`, `longpress` (and `rightclick`, which becomes a long press), `drag`, `fill`, `type`, `wait` for an element or a number of ms, `gone`, `scroll` by pixels (a swipe), to an element or to an edge (swipes until there), `back` (the navigation bar's back button), `goto` ([how](ios.md#flows)) | plain words (an accessibility label), `role=`, `text=`, `#id`, a point                                 |

On the iOS simulator, `dblclick`, `hover`, `focus`, `press`, `select`, `scroll` inside an element by pixels, `menu`,
`forward` and `reload` aren't available, and `wait` with a number isn't a pause yet
([status](status.md#known-limits)). CSS selectors work only in pages (browsers, Electron, Tauri's UI in WebKit).

On apps, a point is in points from the top left of the window (Mac) or the screen (iOS). A flow for an app starts
with `start: app:/path`. A plain `start: /path` also runs in the desktop app's window when the config has a
`desktop` section, and only there when it has no `web` section.
