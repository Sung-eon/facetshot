# How it works

This page explains the words facetshot uses and what happens during a run. The [glossary](#glossary) at the end
defines each term briefly.

## Targets, devices and variants

Every screenshot is one **target** on one **device** in one **variant**.

A target is what you want to see. You tell facetshot which kind it is by how you write it:

| Written as                        | Kind                                                                 |
| --------------------------------- | -------------------------------------------------------------------- |
| `/path`, `https://…`              | a web page                                                           |
| `app:/path`                       | an app screen (iOS simulator or desktop window), opened by deep link |
| `story:id`, `story:Title/*`       | a Storybook story                                                    |
| `preview:Name`, `preview:Group/*` | a SwiftUI scene ([SwiftUI scenes](swiftui.md))                       |
| `flows/name.yaml`                 | a [flow](flows.md)                                                   |

Your config can give targets short names: `aliases: { cart: '/shop/cart' }`.

A device is where the screenshot is taken: a browser window of a certain size, a simulator, or a desktop window size.
These are built in, and your config can add more ([`devices`](configuration.md#devices)):

| Name                                           | What                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| `desktop`                                      | browser, 1440×900                                                  |
| `laptop`                                       | browser, 1280×800                                                  |
| `tablet-landscape`, `tablet-portrait`          | browser, 1180×820 and 820×1180, touch                              |
| `phone`, `phone-small`                         | mobile browser, 390×844 and 360×740                                |
| `iphone`                                       | iPhone simulator                                                   |
| `ipad-portrait`, `ipad-landscape`, `ipad-half` | iPad simulator in each orientation, and in half of Split View      |
| `window`, `window-small`, `mac`, `mac-narrow`  | a desktop app's window at 1280×800, 960×640, 1280×800 and 1040×640 |

A **device group** names several devices at once:

| Group     | Devices                                                         |
| --------- | --------------------------------------------------------------- |
| `review`  | `desktop`, `tablet-landscape`, `tablet-portrait`, `phone`       |
| `web`     | the same four as `review`                                       |
| `ios`     | `iphone`, `ipad-portrait`, `ipad-landscape`                     |
| `apple`   | `iphone`, `ipad-portrait`, `ipad-landscape`, `ipad-half`, `mac` |
| `windows` | `window`, `window-small`                                        |

A variant is how the screen is shown: light or dark, larger text, more contrast, right to left, offline, or as a
different signed-in [persona](auth-and-data.md#personas). The built-in variants are `light`, `dark`, `large`,
`xlarge`, `xxl`, `contrast`, `forced`, `rtl`, `offline` and `print`. Join variants with `+` to combine them:
`dark+large`. The variant groups are `modes` (light, dark, large) and `a11y` (light, dark, xxl, contrast).

facetshot takes every target on every device that can show it, in every variant. A web page isn't taken on an iPhone
simulator, and an `app:` screen isn't taken in a browser. If nothing you asked for can show a target, the summary
says so.

![Targets, devices and variants multiply into one screenshot each; each screen's screenshots make one contact sheet, with devices down the side and variants across, and every run also writes report.html, the logs and manifest.json](images/concepts-sheet.svg)

## Profiles

A **profile** is a named choice of devices and variants, so you don't have to repeat `--on` and `--as`. It says
nothing about who is signed in; that is a persona's job. `default` is used when you pass neither option; choose
another with `-p`. Two profiles are built in, and your config can change them or add more:

```ts
profiles: {
	default: { on: ['review'], as: ['light', 'dark'] },          // built in
	full: { on: ['review'], as: ['light', 'dark', 'large'] },    // built in
	app: { on: ['iphone', 'ipad-landscape'], as: ['light', 'dark'] }
}
```

```sh
facetshot /settings -p full
```

A profile can also say what to take, with `targets`. Then it is a whole batch you run again and again, for example
before each release, with no targets on the command line:

```ts
release: {
	targets: ['/', '/pricing', '/settings', 'flows/*.yaml'],
	on: ['review', 'iphone'],
	as: ['light', 'dark', 'large']
}
```

```sh
facetshot -p release
```

Each target is taken on the profile's devices that can show it: here the web pages on the review devices, and any
`app:` flow on the iPhone. A target no device in the profile can show gets the usual devices for its kind instead.
Targets you name on the command line replace the profile's. [Flows](flows.md#a-batch-to-run-again) shows how to
build such a batch.

## What a run gives you

Each run gets a folder, `.facetshot/runs/<run id>/`, and `.facetshot/latest` points at the newest one. The last 20
runs are kept; to keep one for good, save it as a [baseline](comparing.md).

| File                              | What it is                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<screen>.sheet.jpg`              | the [contact sheet](#contact-sheets): devices down the side, variants across the top. Failed cells say why; cells with problems carry a badge; changed cells have a red outline |
| `<screen>/<device>.<variant>.png` | each screenshot at the device's real pixel density                                                                                                                              |
| `report.html`                     | every screen as a grid, what the checks found, the logs, and a switch to show changed pixels (`--open` opens it)                                                                |
| `summary.md`                      | the summary as Markdown with the sheets as images, for a pull request or an issue                                                                                               |
| `logs.txt`, `logs.ndjson`         | what each page and server logged, for people and for programs ([Logs](logs.md))                                                                                                 |
| `manifest.json`                   | each screenshot's status, timing, findings, log counts and (when comparing) how much changed, described by [`schema/manifest.v1.json`](../schema/manifest.v1.json)              |

### Contact sheets

A contact sheet is made to be read by a model as well as a person. A model shrinks an image larger than it reads, and
a shrunk sheet loses its small text without saying so. So facetshot makes each sheet no larger than the model reads at
full size, and the model sees exactly what facetshot drew.

- Every screenshot on a sheet is drawn at the same scale in points (CSS pixels on the web), so text is the same size
  on the desktop and on the phone. A long full-page screenshot is shown at most two screens tall, smaller.
- Each row says how large its text is drawn: `text at 44%` means a 16 px line is drawn about 7 px tall. Below about
  50%, read small text in the screenshot itself: `inspect` over [MCP](mcp.md#inspect) sends one screenshot, or a part
  of it, at full size, and the screenshots are in the run folder.
- `imageSize` in the config (or `--image-size`) says what the reading model takes:

| `imageSize`       | Largest image                                | Made for                                     |
| ----------------- | -------------------------------------------- | -------------------------------------------- |
| `large` (default) | 2576 px on the long side, 4784 28-px patches | Claude Opus 4.7 and later models             |
| `standard`        | 1568 px on the long side, 1568 28-px patches | earlier Claude models, and most other models |

A sheet costs a model about as many tokens as it has patches: up to about 4,800 for `large` and 1,600 for
`standard`. Screenshots sent over MCP (`inspect`, sessions) are shrunk to the same size.

## Getting ready, once

Before the first screenshot, facetshot gets things ready in this order, and reuses each piece while it is still
valid:

1. [Services](auth-and-data.md#services) your app needs (an API, a mock server) start, unless something healthy
   already answers where they would be.
2. [Test data](auth-and-data.md#test-data) is made by your config's `fixtures.setup`. The values it returns fill
   `{placeholders}` in targets.
3. Builds run if their inputs changed since the last build.
4. The app's server, browsers and simulators start.

Everything facetshot starts, it also stops. Test data is recorded as it is made, so if a run is killed partway, the
next run removes what was left behind.

## The background helper

The first time you run facetshot, it starts a background helper: a process that keeps the browser, your app's
servers, simulators and test data ready between runs. That is most of why the second run is fast. The command that
controls it is `facetshot daemon`. There is one helper per user account on the machine, and every run goes through
it, whether it comes from a terminal, an agent's MCP server or a script, so they all share one browser and the same
limits.

You don't need to manage it. It stops by itself after 15 minutes without work and closes everything it started. To
see what it holds, or to stop it:

```sh
facetshot daemon status
facetshot daemon release   # let go of this checkout's servers, sessions and simulators
facetshot daemon stop      # stop it, unless another checkout is working through it
```

It is the "daemon" in `facetshot daemon`, `--no-daemon` and `FACETSHOT_NO_DAEMON`. `--no-daemon` does everything in
the current process instead. Nothing stays running afterwards, so the next run is
slower. [Architecture](architecture.md#lifecycle) describes when it starts, restarts and stops.

## Glossary

| Term                         | Meaning                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accessibility tree, snapshot | the screen as assistive technology sees it: roles, names and states. Playwright's snapshot (or macOS's Accessibility on a Mac) gives sessions their element list and refs |
| Agent Skill                  | a folder with a `SKILL.md` file that tells an AI agent when and how to use a tool. facetshot's is in `skills/facetshot/`                                                  |
| background helper            | the long-running process that keeps browsers, servers and simulators ready between runs. `facetshot daemon` controls it                                                   |
| baseline                     | a run saved under a name, to compare later runs with ([Comparing](comparing.md))                                                                                          |
| cell                         | one target on one device in one variant: one square on a contact sheet                                                                                                    |
| CI                           | continuous integration: a server that builds and tests every change ([Continuous integration](ci.md))                                                                     |
| contact sheet                | one image per screen with every device and variant side by side                                                                                                           |
| deep link                    | an address such as `myapp://settings` that opens an app on a given screen                                                                                                 |
| device                       | a screen size and type: a browser viewport, a simulator, or a window size                                                                                                 |
| fixture, test data           | records your config's `fixtures.setup` makes before a run (a project, a user) and removes afterwards ([Test data](auth-and-data.md#test-data))                            |
| flow                         | a file of steps (click, type, wait) that reaches a state no address leads to, with screenshots along the way ([Flows](flows.md))                                          |
| MCP                          | the Model Context Protocol, the standard way AI agents call outside tools. `facetshot mcp` is an MCP server ([MCP tools](mcp.md))                                         |
| persona                      | a signed-in user, defined in your config and chosen by a variant ([Personas](auth-and-data.md#personas))                                                                  |
| Playwright                   | the browser-automation library facetshot uses to drive Chromium, WebKit, Firefox and Electron                                                                             |
| profile                      | a named choice of devices and variants, and optionally of targets ([Profiles](#profiles))                                                                                 |
| ref                          | a short name such as `e14` for an element in a session's latest list, usable in the next step                                                                             |
| selector                     | a way to name an element in a step: `role=button[name="Save"]`, `text=Save`, CSS such as `#save` ([Naming an element](flows.md#naming-an-element))                        |
| session                      | a page or app window kept open to use step by step ([Sessions](sessions.md))                                                                                              |
| simulator                    | Xcode's iPhone and iPad simulator, which runs iOS apps on a Mac ([iOS simulators](ios.md))                                                                                |
| target                       | what to take a screenshot of: a path, an app screen, a story, a SwiftUI scene or a flow                                                                                   |
| variant                      | a display setting such as dark mode or large text, or a persona; one column of a contact sheet                                                                            |
