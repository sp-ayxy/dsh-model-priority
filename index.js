/**
 * dsh-model-priority — Host half.
 *
 * Owns four things the shipped Harness does not:
 *   1. a user-ordered priority list of provider/model routes with per-model
 *      enable switches and token quotas, persisted in the profile directory;
 *   2. seeding a brand-new conversation with the head of that list;
 *   3. automatic failover to the next candidate when a request fails before
 *      anything was delivered, driven by the documented `agent/request-error`
 *      recovery waterfall so the session log keeps naming the model that
 *      actually answered;
 *   4. token accounting per model that auto-disables a model once it reaches
 *      its quota.
 *
 * Deliberate non-goal: this plugin never rewrites the composer's live
 * per-session selection. A model the user picks in the chat box wins for that
 * session, and this plugin's seeding only fires while the session still carries
 * the deployment default.
 *
 * The pieces live in `lib/`:
 *   · state.js    — the document, where it lives, atomic writes
 *   · routing.js  — catalog merge, failover chain, quota ledger (pure)
 *   · routes.js   — the two HTTP routes the panel talks to
 */
import { join } from 'node:path'
import { STATE_FILE, loadState, resolveStateDir, saveState } from './lib/state.js'
import {
  buildChain,
  mergeWithCatalog,
  nextRouteAfter,
  reconcileQuota,
  recordUsage,
  routeBlockReason,
  routeKey,
} from './lib/routing.js'
import { ROUTE_RESET, ROUTE_STATE, createHandlers } from './lib/routes.js'

/** How long a route stays out of the chain after a hard failure. */
const COOLDOWN_MS = 60_000

/** How long usage is folded in memory before it reaches the disk. */
const LEDGER_FLUSH_MS = 1500

/**
 * Test-only export.
 *
 * The merge is pure and is the part that decides whether Refresh surfaces a
 * model added upstream, so it is exported for the behavioural test. Nothing in
 * the plugin's runtime path depends on this name.
 */
export const __mergeWithCatalogForTest = mergeWithCatalog

/** Every provider/model the Host can currently route to, in catalog order. */
async function discover(llm) {
  let providers = []
  try {
    providers = llm.listProviders()
  } catch {
    return []
  }
  // `listModels` is a round trip per provider, so ask for all of them at once
  // instead of waiting for one provider before starting the next. The order of
  // the result stays the catalog order because `Promise.all` preserves input
  // order, and a rejected provider still contributes an empty model list.
  return Promise.all(providers.map(async info => {
    let models = []
    try {
      models = await llm.listModels(info.id)
    } catch {
      models = []
    }
    return {
      provider: info.id,
      name: info.name || info.id,
      models: models.map(model => ({ model: model.id, name: model.name || model.id })),
    }
  }))
}

/**
 * Services this plugin must have before `apply` runs.
 *
 * `webServer` is REQUIRED, not optional: without it the state routes are never
 * registered and the browser's first request 404s. Declaring it here makes
 * Cordis hold `apply` until the server exists, which is what a cold start needs.
 * Reading it with `ctx.get()` inside `apply` instead would race the boot order —
 * the plugin could activate before the web server and silently register nothing,
 * which is exactly the "works after a hot reload, 404 after a restart" symptom.
 */
export const inject = ['webServer']

export function apply(ctx) {
  const webServer = ctx.webServer
  if (!webServer) throw new Error('dsh-model-priority: the webServer service is unavailable')

  /**
   * The LLM service, once it exists.
   *
   * Everything that needs it is registered inside the `ctx.inject` callback
   * below, so it runs only after the service is provided and is torn down with
   * the scope. A profile without `llm` keeps the panel working: the catalog is
   * empty and usage accounting stays off.
   *
   * Resolved through `ctx.inject` rather than a bare `ctx.get` for the same
   * boot-order reason as `webServer`: `get` never waits, so reading it at
   * activation time would leave token accounting and the catalog permanently
   * disabled whenever the LLM service happened to arrive a moment later — and
   * nothing would log it.
   */
  let llm = undefined
  ctx.inject(['llm'], scope => {
    llm = scope.llm
    return () => { llm = undefined }
  })

  /**
   * Token ledger, folded in memory and written on a short debounce.
   *
   * Usage arrives once per model call. Reading and rewriting the whole state
   * file after every call is two disk operations per request, and two streams
   * that finish together would each load the same snapshot, add their own
   * tokens and write it back — so the later write silently erased the earlier
   * one. Folding into one shared object and flushing that object cannot lose a
   * concurrent update.
   *
   * Declared up here, before every listener that consults it: `agent/pre-step`
   * and `agent/request-error` both read `ledger.state` so they see the tokens
   * this turn has already spent rather than a debounce-old file.
   */
  const ledger = {
    /** Parsed state, or null before the first load. */
    state: null,
    /** Pending debounce handle. */
    timer: null,
    /** Whether the in-memory state holds tokens the file does not. */
    dirty: false,
  }

  /** Routes that recently failed hard, keyed by provider/model. */
  const cooling = new Map()
  /** Failover attempts already spent inside one turn/step. */
  const attempts = new Map()
  /**
   * Provider each turn started on, keyed by `agentId\0turn`.
   *
   * Kept for the turn's whole life so every hop builds the same chain; without
   * it the "suspect provider" would follow the failure instead of the origin.
   */
  const anchors = new Map()
  /**
   * Hop budget each turn started with, keyed by `agentId\0turn`.
   *
   * Measured once, on the turn's first failure: every hop cools a route down,
   * so the remaining chain shrinks and a budget recomputed per failure would
   * cut the walk short before it reached the last route.
   */
  const budgets = new Map()

  const adoptSavedState = () => {
    ledger.state = null
    ledger.dirty = false
  }

  const flushLedger = async () => {
    if (ledger.timer !== null) {
      clearTimeout(ledger.timer)
      ledger.timer = null
    }
    if (!ledger.dirty || ledger.state === null) return
    ledger.dirty = false
    try {
      await saveState(ctx, ledger.state)
    } catch (error) {
      // Keep the tokens: the next flush retries with the same in-memory state.
      ledger.dirty = true
      ctx.logger?.warn?.(`dsh-model-priority: usage not saved yet: ${String(error?.message || error)}`)
    }
  }

  const scheduleLedgerFlush = () => {
    if (ledger.timer !== null) return
    ledger.timer = setTimeout(() => {
      ledger.timer = null
      void flushLedger()
    }, LEDGER_FLUSH_MS)
    // A pending accounting write must not hold the process open on shutdown.
    ledger.timer?.unref?.()
  }

  ctx.effect(() => () => { void flushLedger() }, 'dsh-model-priority: flush usage')

  const snapshot = async () => {
    // Prefer the in-memory ledger when it holds tokens the file does not: the
    // panel must see the usage it is about to be charged for, not the file one
    // debounce behind it.
    const pending = ledger.dirty && ledger.state !== null ? ledger.state : null
    const state = pending ?? await loadState(ctx)
    /*
     * Re-derive the quota verdicts before answering.
     *
     * This is what the panel's Refresh button gets: the numbers on disk, the
     * quotas the user may have just edited, and a fresh `exhausted` computed
     * from them — instead of a cached conclusion from the last usage report.
     * If the recheck changed anything it is persisted, so the verdict survives
     * a restart rather than being recomputed only when someone looks.
     */
    const rechecked = reconcileQuota(state)
    if (rechecked) {
      // Fold the verdict into the ledger when it is the live copy, otherwise
      // write it through. Either way the file ends up agreeing with the panel.
      if (ledger.state !== null) {
        ledger.dirty = true
        scheduleLedgerFlush()
      } else {
        try {
          await saveState(ctx, state)
        } catch (error) {
          ctx.logger?.warn?.(`dsh-model-priority: quota recheck not saved: ${String(error?.message || error)}`)
        }
      }
    }
    const catalog = llm ? await discover(llm) : []
    const dir = await resolveStateDir(ctx)
    return {
      state: { ...state, providers: mergeWithCatalog(state, catalog) },
      path: join(dir, STATE_FILE),
    }
  }

  /* ───────────────────────────── routes ───────────────────────────── */

  const handlers = createHandlers({
    snapshot,
    save: (state) => saveState(ctx, state),
    load: () => loadState(ctx),
    adopt: adoptSavedState,
    clearCooling: () => cooling.clear(),
    onReconciled: () => {
      ctx.logger?.info?.('dsh-model-priority: quota verdicts re-derived after the panel saved')
    },
  })

  ctx.effect(() => {
    const disposeState = webServer.register({ kind: 'exact', path: ROUTE_STATE, handler: handlers.stateHandler })
    const disposeReset = webServer.register({ kind: 'exact', path: ROUTE_RESET, handler: handlers.resetHandler })
    return () => {
      disposeState()
      disposeReset()
    }
  }, 'dsh-model-priority: state routes')

  /* ───────────────────────── per-turn bookkeeping ───────────────────────── */

  /**
   * Drop the per-turn bookkeeping once the turn is over.
   *
   * All three maps only ever lose an entry on the "give up" paths inside the
   * failover listener, so a turn that succeeded — the common case — would leave
   * its attempt counter, its anchor and its hop budget behind for the life of
   * the process.
   *
   * `agent/turn-stopping` is the documented durable end-of-turn hook; it is
   * agent-scoped, so `payload.agent` is always present.
   */
  const forgetTurn = (agentId, turn) => {
    const prefix = `${agentId}\u0000${turn}`
    anchors.delete(prefix)
    budgets.delete(prefix)
    for (const key of attempts.keys()) {
      if (key.startsWith(prefix)) attempts.delete(key)
    }
  }

  ctx.on('agent/turn-stopping', payload => {
    const agentId = payload?.agent?.id
    const turn = payload?.turn
    if (agentId === undefined || turn === undefined) return
    forgetTurn(agentId, turn)
    // Cooldowns only matter while a turn is in flight; dropping the expired
    // ones keeps the map from growing for the life of the process.
    const now = Date.now()
    for (const [key, until] of cooling) {
      if (until <= now) cooling.delete(key)
    }
  }, 'dsh-model-priority: turn bookkeeping')

  /* ───────────────────────── immediate switch ───────────────────────── */

  /**
   * Move a live conversation off a route that can no longer serve it.
   *
   * This is what makes "immediate" immediate. Quota exhaustion and a manual
   * disable are facts about the ledger, not request failures, so
   * `agent/request-error` never fires for them: without this listener a session
   * already open would keep sending work to a model that is over its budget
   * until that model happened to fail on its own.
   *
   * Where it runs matters. `preStep` reads `this.model.current()` and hands that
   * selection to the whole step, and it reads it *inside* this waterfall — so a
   * `select()` made here is what the step actually uses, not the next one.
   *
   * The listener only ever acts when the user asked for it (`immediateSwitch`),
   * and only on a route the plugin owns. A session whose model is not in the
   * priority list is left alone: that is a hand-picked route, and the plugin's
   * job is to fill in, not to override.
   */
  ctx.on('agent/pre-step', async (payload, next) => {
    // Always run the rest of the chain first: other listeners may add messages,
    // and this one must not change what they decided.
    const decision = await next()

    const agent = payload?.agent
    if (!agent?.model) return decision

    /*
     * Read the LIVE ledger, not the file.
     *
     * Usage is folded into `ledger.state` in memory and only written to disk a
     * debounce later. Loading from disk here meant this check could run against
     * a snapshot that predates the tokens just spent — so a model that had
     * already crossed its quota still looked usable, and the switch did not
     * happen until the numbers eventually landed on disk.
     */
    const state = ledger.state !== null ? ledger.state : await loadState(ctx)
    if (state.immediateSwitch !== true) return decision

    /*
     * Every step, not just the first.
     *
     * A `step` is one model call: the agent runs step 1, then a tool result is
     * fed back and it runs step 2, and so on. Only checking step 1 meant a long
     * turn (many tool calls) kept using a model that had long since blown its
     * quota, because none of the later steps looked.
     *
     * Switching here is safe: `pre-step` runs BEFORE the call, never during it,
     * so there is no half-written answer to abandon. Once the switch lands the
     * target route is usable and this check stops firing on its own.
     */
    let current
    try {
      current = agent.model.current()
    } catch {
      return decision
    }
    const provider = current?.provider
    const model = current?.model
    if (typeof provider !== 'string' || typeof model !== 'string') return decision

    // Nothing to do while the route is still usable.
    const reason = routeBlockReason(state, provider, model)
    if (reason === undefined) return decision

    // Pick the first usable route. The chain is built from the current provider
    // as the anchor, so "switch model first" still prefers this provider's own
    // remaining models before moving on.
    const chain = buildChain(state, cooling, Date.now(), provider, model)
    const target = chain.find(item => item.provider !== provider || item.model !== model)
    if (!target) return decision

    try {
      const result = agent.model.select({ provider: target.provider, model: target.model })
      if (result && typeof result.then === 'function') await result
    } catch {
      return decision
    }
    ctx.logger?.info?.(
      `dsh-model-priority: ${provider}/${model} is ${reason}; this step continues on ${target.provider}/${target.model}`,
    )
    return decision
  }, 'dsh-model-priority: immediate switch')

  /* ───────────────────────── seed a new conversation ───────────────────────── */

  /**
   * Seed a brand-new conversation with the head of the priority chain.
   *
   * The rule is evidence-based rather than guessed from a creation source: the
   * session is seeded only while it still carries the deployment default. A
   * session that already recorded its own choice — including anything the user
   * picked in the composer — differs from that default and is left untouched.
   */
  ctx.on('agent/created', payload => {
    const agent = payload?.agent
    if (!agent?.model) return undefined
    return (async () => {
      try {
        const state = await loadState(ctx)
        const head = buildChain(state, cooling, Date.now())[0]
        if (!head) return

        let current
        try {
          current = agent.model.current()
        } catch {
          current = undefined
        }
        if (current?.provider && current?.model) {
          let fallback
          try {
            fallback = ctx.get('agentDefaultModel')?.currentSelection()
          } catch {
            fallback = undefined
          }
          const sameAsDefault = fallback
            && fallback.provider === current.provider
            && fallback.model === current.model
          // A recorded choice that differs from the deployment default is the
          // user's (or a resumed session's) decision; never overwrite it.
          if (!sameAsDefault) return
          if (fallback.provider === head.provider && fallback.model === head.model) return
        }

        const result = agent.model.select({ provider: head.provider, model: head.model })
        if (result && typeof result.then === 'function') await result
      } catch {
        /* a read-only or already-prepared step simply keeps its own route */
      }
    })()
  }, 'dsh-model-priority: seed new session')

  /* ───────────────────────── failover ───────────────────────── */

  /**
   * Failover on the documented recovery waterfall.
   *
   * Returning `{ kind: 'retry' }` re-runs the failed step inside the same open
   * turn. Selecting the next route first makes that retry use it, so the
   * durable log keeps naming the model that really answered.
   */
  ctx.on('agent/request-error', (payload, next) => {
    return (async () => {
      const agent = payload?.agent
      const provider = payload?.provider
      const failure = payload?.failure
      if (!agent?.model || typeof provider !== 'string') return next()

      // Same reason as pre-step: the live ledger already holds the tokens this
      // turn has spent, the file may be a debounce behind.
      const state = ledger.state !== null ? ledger.state : await loadState(ctx)
      if (!state.autoFailover) return next()

      const current = (() => {
        try {
          return agent.model.current()
        } catch {
          return undefined
        }
      })()
      const model = current?.model
      if (typeof model !== 'string') return next()

      // Authentication and configuration errors are not cured by another
      // model's absence; let the provider's own retry policy decide.
      const code = String(failure?.code ?? '')
      if (code === 'AUTH' || code === 'INVALID_CREDENTIAL' || code === 'INVALID_REQUEST') return next()

      const stamp = `${agent.id}\u0000${payload.turn}\u0000${payload.step}`
      const spent = attempts.get(stamp) ?? 0

      // The anchor is the provider this turn started on, remembered across the
      // whole turn. Using the provider that failed most recently would move the
      // anchor forward with every hop, letting the original provider's other
      // models jump back to the front of the chain.
      const anchorKey = `${agent.id}\u0000${payload.turn}`
      let anchorProvider = anchors.get(anchorKey)
      if (anchorProvider === undefined) {
        anchorProvider = provider
        anchors.set(anchorKey, anchorProvider)
      }

      /*
       * How many hops this turn is allowed.
       *
       * The budget has to be measured against the chain the turn STARTED with,
       * not the one left now: every hop puts a route into cooldown, so the
       * remaining chain shrinks as the walk advances. Comparing the spent count
       * to the shrinking size stopped the walk early — with a 4-route chain the
       * second hop already saw `chainSize = 2` and gave up after two tries,
       * never reaching the last route. Measuring once, on the first failure of
       * the turn, keeps the budget stable for the whole walk.
       */
      const budgetKey = `${agent.id}\u0000${payload.turn}`
      let budget = budgets.get(budgetKey)
      if (budget === undefined) {
        budget = Math.max(1, buildChain(state, new Map(), Date.now(), anchorProvider, model).length)
        budgets.set(budgetKey, budget)
      }
      if (spent >= budget) {
        attempts.delete(stamp)
        anchors.delete(anchorKey)
        budgets.delete(budgetKey)
        return next()
      }

      cooling.set(routeKey(provider, model), Date.now() + COOLDOWN_MS)
      // `provider` is the route that just failed, `model` the model it failed
      // on: both are needed, or `provider-first` cannot look for the same model
      // elsewhere and the chain walk always restarts at its head.
      const target = nextRouteAfter(state, cooling, anchorProvider, provider, model)
      if (!target) {
        anchors.delete(anchorKey)
        return next()
      }

      try {
        const result = agent.model.select({ provider: target.provider, model: target.model })
        if (result && typeof result.then === 'function') await result
      } catch {
        return next()
      }

      attempts.set(stamp, spent + 1)
      return { kind: 'retry' }
    })()
  }, 'dsh-model-priority: failover')

  /* ───────────────────────── token accounting ───────────────────────── */

  /**
   * Purely observational token accounting.
   *
   * This listener never changes routing: it forwards every chunk untouched and
   * only folds the reported usage into the quota ledger afterwards.
   */
  ctx.inject(['llm'], scope => {
    scope.on('llm/stream', (options, next) => {
      const provider = options?.provider
      const model = options?.model
      if (typeof provider !== 'string' || typeof model !== 'string') return next()

      return (async function* () {
        let measured = 0
        for await (const chunk of next()) {
          if (chunk?.type === 'usage' && chunk.usage) {
            const direct = Number(chunk.usage.totalTokens ?? 0)
            measured += direct > 0
              ? direct
              : Number(chunk.usage.inputTokens ?? 0) + Number(chunk.usage.outputTokens ?? 0)
          }
          yield chunk
        }
        if (measured > 0) {
          if (ledger.state === null) ledger.state = await loadState(ctx)
          if (recordUsage(ledger.state, provider, model, measured)) {
            ledger.dirty = true
            scheduleLedgerFlush()
          }
        }
      })()
    }, 'dsh-model-priority: usage')
  })
}
