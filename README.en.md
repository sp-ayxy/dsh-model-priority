# DSH Model Priority · dsh-model-priority

> 需要中文文档？[切换到中文版 →](README.md)

A model manager and router for **DeepSeek Harness (DSH)**.

DSH only lets you pick a model by hand, one at a time. This plugin adds three things on top of
it: **automatic discovery of your models plus a priority order for new conversations**,
**per-model quotas with automatic failover**, and **a nicer model menu with a reasoning slider**.

![DSH Desktop](https://img.shields.io/badge/DSH-Desktop-1f6feb)
[![license](https://img.shields.io/badge/license-MIT-8b5cf6.svg)](LICENSE)

---

## Three main features

### 1. Automatic model discovery, and choosing the default model for new chats

Install the plugin and open **Settings → Models**; its section sits at the bottom of the page.
Every provider and model the host can currently reach is **listed automatically** — nothing to
type, no list to maintain. Add a provider or model in DSH later and press *Refresh*; new models
show up enabled.

The order of the list is the priority:

- **The first enabled route is the default model for every new conversation.**
- Drag the handle, or use the ▲▼ arrows on each row and each provider, to reorder. Both
  providers and the models inside a provider can be reordered.
- Disable a single model, or a whole provider. Disabled routes are skipped.
- A model **you** picked by hand in the chat box always wins for that session — the plugin only
  decides where a new conversation starts, it never takes a hand-picked model away mid-chat.

![The default model priority list](docs/images/model-list.png)

*The "Default model priority" section at the bottom of Settings → Models. Providers and models are
listed automatically; the numbers down the left are the priority. The two right-hand columns are
the quota (M) and the tokens used, followed by reset and move buttons.*

### 2. Quotas and automatic failover

These switches live in the settings page — the left card covers failover and quotas, the right one
covers appearance:

![The failover and chat box appearance cards](docs/images/settings-cards.png)

*"When a model fails" holds automatic failover, disable-on-quota, the two strategies and immediate
switch. "Chat box appearance" holds the larger font, the particle switch, the fill colours, the
particle shape and the extra effects.*


**Quotas.** Usage reported by each model call is accumulated per model, in **millions of tokens**
(M). Empty or 0 means unlimited. A value takes effect when you finish editing the field (blur or
Enter) — never mid-typing. Two ceilings coexist:

- **Per-model quota** — constrains that model alone.
- **Provider-wide quota** — constrains the *total* of every model under that provider. Once
  reached, every model on that line stops, including the ones with no cap of their own. It
  outranks the per-model quotas.

*Disable a model when it reaches its quota* is on by default: hitting the cap takes the model out
of the rotation, and the next request switches to another one following your order. Turn it off
and the plugin only counts tokens, leaving the decision to you. Usage can be reset per model, per
provider, or globally; resetting a model asks whether to lower its quota by what was already
spent.

**Failover.** When a request fails before anything was delivered, the plugin picks the next
usable route and retries that step inside the same turn — so the session log keeps naming the
model that actually answered. Two strategies:

| Strategy | Suspect | Order |
| --- | --- | --- |
| **Switch model first** (default) | the model | try this provider's remaining models in order, then the next provider |
| **Switch provider first** | the provider | look for the same model on the other providers first; if none has it, use the next provider's first model, then its models in order; the suspect provider's own models come last |

A route that just failed cools down for 60 s, so a dead route is not retried on every hop.
Authentication and invalid-request errors do not trigger failover — another model would not cure
them, so they are left to the provider's own retry policy.

**Where the switch lands.** A model leaves the rotation for one of two reasons: a request failed,
or it was disabled (manually or by quota). Which layer the switch happens on is a separate switch:

- **Switch immediately** (on by default): the reply in progress finishes, and your *next* message
  goes to the next route — you never have to open a new conversation to escape a model that can no
  longer take work. The chat shows the host's own "model changed" notice at that point.
- Turn it off: the current conversation keeps the model it started with, and only the next new
  conversation skips unusable routes.

**List toolbar.** *Enable all* / *Disable all* only flip the switches themselves — they do not
change quotas or the recorded stop reason. *Reset limits* clears every quota (including
provider-wide ones). *Reset usage* only zeroes the token ledger.

### 3. Chat box appearance

> This part integrates two community plugins (`dsh-codex-effort-slider` v2.0.1 and
> `dsh-reasoning-slider` v0.1, both MIT). Sources and licenses are listed at the end.

**Larger model menu text (off by default).** Enlarges only the composer's own model menu;
Settings, the command palette and other menus keep their size. Tick *All menus* next to it to
enlarge everything.

**Reasoning slider with particles (on by default).** The "reasoning effort" row in the model menu
becomes a draggable slider that commits on release, with particles that grow as the level rises:

- **Colours** — start, middle and top-level colour of the fill gradient. Three inline swatches,
  visible immediately.
- **Particle shape** — dot, diamond, four-point star, or one character of your own (e.g. `✦`).
- **Extra effects** — occasional meteor, distant stars, twinkle, and a burst of dust at the top
  level. All four can be stacked.
- **Animation feel** — fast (one detent at a time, Codex-style), concise, full, smooth. Switched in
  the *More settings* dialog.
- **Tick marks** — reached levels can be highlighted, drawn in the same colour as unreached ones,
  or hidden.

The slider has no context menu of its own — all of the above live in the plugin's settings page,
which is why right-clicking or long-pressing the track does nothing. Turning *Particles on the
reasoning slider* off restores that row exactly as DSH ships it.

![The reasoning slider inside the model menu](docs/images/chatbox-menu.png)

*Open the model button in the chat box: the "reasoning effort" row has become a slider. Dragged to
Max you get starfield particles on the track, and the model button under the composer shows the
current level too.*

---

## Install

Supports the **DSH Desktop client (Windows / macOS)**.

**Option 1: the plugin panel**

Open **Settings → Plugins → Add plugin** and enter:

```
github:ShanPoYang1/dsh-model-priority
```

After installing, **fully quit and reopen DSH**, open any conversation, and click the model button
in the chat box.

**Option 2: the command line**

```sh
dsh plugin --profile desktop add github:ShanPoYang1/dsh-model-priority
```

`cordis.patch.yml` makes the plugin part of the profile layer automatically — no manual config
edits.

**Uninstall**

```sh
dsh plugin --profile desktop remove dsh-model-priority
```

Or remove it in the plugin panel, then fully quit and reopen DSH.

---

## How to use

1. Open **Settings → Models**; *Default model priority* at the bottom of the page is this plugin.
2. Every available model is already listed. Drag them into the order you want; the first enabled
   one is the default for new conversations.
3. To cap a model, type a number in millions (`5` = 5 million tokens). To cap a whole provider,
   type into the field on its header row.
4. Start a new conversation — it begins on your first model, and moves down the list automatically
   when that model fails or runs out.
5. For a different feel or palette, use the *More settings* button and the *Chat box appearance*
   card.

---

## Where the data lives

| Data | Location |
| --- | --- |
| Order, switches, quotas, usage ledger | `dsh-model-priority.json` in the profile directory of the running configuration (the exact path is shown at the bottom of the plugin's section) |
| The slider's own appearance preferences | `localStorage` key `dsh-model-priority.slider-settings` |

Writes are **atomic** (temp file, then `rename`), so a crash or power cut cannot leave half a JSON
file behind. Usage is folded in memory and flushed on a 1.5 s debounce, so concurrent reports
cannot overwrite each other. The panel is the only editor, and it talks to the host over two local
routes.

**Privacy:** no network requests, no telemetry, no access to your credentials. The plugin reads
the model catalog **read-only** through the host's `llm.listProviders()` / `llm.listModels()`, and
never writes host configuration. Its two HTTP routes accept only loopback `Host` and same-origin
`Origin`, with a 4 MB body limit — other web pages cannot rewrite your routing table.

---

## Credits and license

**This plugin integrates two third-party plugins.** The reasoning slider with its particles, and the
typography behind the enlarged model menu, are not original work — they come from these two community
projects:

- [Microqian2th/dsh-codex-effort-slider](https://github.com/Microqian2th/dsh-codex-effort-slider) **v2.0.1**
- [qjcnmd/dsh-reasoning-slider](https://github.com/qjcnmd/dsh-reasoning-slider) **v0.1**

Both are **MIT licensed**. MIT explicitly **permits** use, modification, merging, publication,
redistribution and sublicensing; the only condition is that the copyright notice and the full
permission notice are retained. Integrating, modifying and redistributing them here is therefore
compliant, and the required notices — both copyright lines and both license texts — are kept in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

| Upstream | Version | License | Allows modification / redistribution? | How this plugin integrates it |
| --- | --- | --- | --- | --- |
| [Microqian2th/dsh-codex-effort-slider](https://github.com/Microqian2th/dsh-codex-effort-slider) | v2.0.1 | MIT | **Yes** (keep the notices) | The reasoning-slider engine, styles, settings schema and motion parameters (`client.js` §1–§6), adapted to this plugin |
| [qjcnmd/dsh-reasoning-slider](https://github.com/qjcnmd/dsh-reasoning-slider) | v0.1 | MIT | **Yes** (keep the notices) | Typography values for the enlarged model menu, plus engineering details of catalog access and service injection |

This plugin's own code (`index.js`, `lib/`, and the settings page in `client.js` §7–§8) is
released under the **MIT** license — see [LICENSE](LICENSE).

## Development

No build step: `client.js` is a plain `window.__ModuleLoader__.load({...})` script resolved
against the DSH runtime; `index.js` and `lib/` are plain ESM. Running the tests locally needs
Node.js 22+.

```sh
npm test
```

`test/selftest.mjs` loads both halves in Node with minimal stubs in place of the DSH runtime and
asserts 45 behaviours offline: catalog merging, failover chains, the quota ledger and its recovery
rules, origin checks, settings schema and validation, detent math, convergence and exact landings
of all four animation modes, the particle distribution, and the composer menu marker. **No real
DSH and no network needed.**

```
dsh-model-priority/
├── index.js               # host half: priority, failover, token accounting
├── lib/
│   ├── state.js           # the state document: shape, location, atomic writes
│   ├── routing.js         # catalog merge / failover chain / quota ledger (pure)
│   └── routes.js          # the two HTTP routes the panel talks to
├── client.js              # client half: slider + settings page
├── locale/{zh,en}.json    # panel strings
├── cordis.patch.yml       # makes the plugin a profile layer
├── docs/DETAIL.md          # the Chinese "details" page (English: DETAIL.en.md)
└── test/selftest.mjs      # offline self-test
```

## Version

**1.0.0** — first public release.
