# Default model priority

> 需要中文说明？[切换到中文版 →](DETAIL.md)

Orders your providers and models, caps how much each model may spend, and
switches to the next candidate automatically when a request fails before
anything was delivered.

## What it does

**Priority order.** The list you build here decides which model a *new*
conversation starts on. Drag rows or use the arrows; the first enabled route
wins. Models you disable are skipped.

**Automatic failover.** When a request fails, the plugin picks the next route
and retries the step inside the same turn, so the session log keeps naming the
model that actually answered. Two strategies are available:

- *Switch model first* — the model is treated as the fault, so the rest of this
  provider's models are tried in order, then the next provider.
- *Switch provider first* — the provider is treated as the fault, so the same
  model is looked for on the other providers first; only when none offers it do
  the other providers' own models follow.

A route that just failed stays out of the chain for a minute, so a dead route is
not retried on every hop. Authentication and invalid-request failures are left
to the provider's own retry policy — another model would not cure them.

**Quota.** Usage reported by each model call is accumulated per model. Set a
quota in millions of tokens (0 means unlimited). *Disable a model when it
reaches its quota* (on by default) takes the model out of the rotation as soon
as the quota is reached. Usage can be reset per model, per provider, or
globally; resetting a model offers to reduce its quota by what was already
spent.

**When a route becomes unusable.** A model can leave the rotation for two
reasons: it failed a request, or it was disabled (manually, or by reaching its
quota). Where the switch takes effect is a separate choice:

- *Switch this conversation right away* is **on** by default. A model that runs
  out of quota or fails finishes the reply in progress, and the next message is
  sent to the next route — you do not have to open a new conversation to get
  away from a model that can no longer take work. The chat shows the host's own
  "model changed" notice at that point.
- Turn it **off** and the current conversation keeps the model it started with:
  a disabled or over-quota model is only skipped by the next new conversation.

A model the plugin does not own — one you picked by hand in the chat box that is
not in this list — is never overridden.

**Chat box appearance.** The card holds everything that changes how the chat box
looks, from the menu text down to the slider's own decoration:

- Larger text in the model menu — scoped to the chat box menu, with an optional
  global switch that also enlarges menus elsewhere. Off by default.
- Particles on the reasoning slider — the reasoning control in the model menu
  draws a slider whose particles grow with the level. Turning this off detaches
  the slider and restores the row exactly as DSH ships it. On by default.
- Slider colours — the start, middle and top-level colour of the fill gradient.
  The three swatches are inline, so the effect is visible without opening
  anything.
- Particle shape — dot, diamond, four-point star, or one character of your own.
- Extra particle effects — four independent layers that can be stacked: an
  occasional meteor, a second layer of distant stars, a twinkle, and a burst of
  dust when the top level is entered.

**Reasoning slider.** The reasoning row of the model menu becomes a draggable
slider. Its animation is chosen in the advanced dialog and has four modes:
fast (one detent at a time, Codex-style), concise, full, and smooth (an
exponential follow that settles onto the nearest level once the drag passes
halfway). The same dialog chooses how reached tick marks are drawn. Dragging
never writes to the host on every move: the level is committed when the drag
ends, or when it crosses a detent boundary.

The slider has no context menu of its own. Its settings live in this panel,
which is why right-clicking or long-pressing the track does nothing.

## Where the data lives

The ordering, the switches and the per-model ledger are stored as
dsh-model-priority.json in the profile directory that owns the running
configuration. The panel shows the exact path at the bottom of its section.

The slider's own options (animation, tick marks, colours, particle shape and the
extra effects) are a client-side preference, so they are stored in the browser
under dsh-model-priority.slider-settings. A settings object written by an older
version is kept and re-validated rather than discarded, so upgrading does not
reset the animation you had chosen.

## Limitations

- Seeding a new conversation only applies while the session still carries the
  deployment default; a model you chose for a session is never replaced.
- Quotas count the tokens each provider reports. A provider that reports no
  usage cannot be capped.
- Failover retries the failed step; it does not repair the request. A failure
  caused by the request itself will fail again on the next route.
- An immediate switch is recorded as a model selection in the session log, so
  the conversation shows a system notice at that point.
- The slider only appears while the model menu is open, and only for a model
  that advertises reasoning levels. A model without them keeps the row as DSH
  draws it.
