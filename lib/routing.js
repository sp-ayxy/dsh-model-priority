/**
 * The routing model for dsh-model-priority.
 *
 * Pure functions over a normalized state document: catalog merging, the
 * failover chain, the reason a route is unusable, and the quota ledger. No I/O,
 * no timers, no Cordis — which is what makes every rule here testable.
 */

/** Separator used inside composite map keys (`provider\0model`). */
const KEY_SEP = '\u0000'

export function routeKey(provider, model) {
  return `${provider}${KEY_SEP}${model}`
}

/* ───────────────────────────── catalog merge ───────────────────────────── */

/**
 * Merge the persisted ordering with what the Host currently advertises.
 *
 * Saved order wins, but the catalog is authoritative about what exists, so this
 * has to be a real merge in both directions:
 *
 *   - a provider the user never ordered is appended, and
 *   - a model newly added to an ALREADY ordered provider is appended to that
 *     provider's model list.
 *
 * The second case is what makes Refresh show a model that appeared upstream;
 * without it a provider already present in the saved state would keep its old
 * model list forever.
 */
export function mergeWithCatalog(state, catalog) {
  const saved = new Set(state.providers.map(entry => entry.provider))
  const merged = []

  for (const entry of state.providers) {
    const advertised = catalog.find(item => item.provider === entry.provider)
    const known = new Set(advertised ? advertised.models.map(model => model.model) : [])
    const kept = entry.models.map(model => ({
      ...model,
      name: advertised?.models.find(item => item.model === model.model)?.name || model.model,
      available: known.has(model.model),
    }))

    // Append models this provider gained upstream since the state was written.
    const savedModels = new Set(entry.models.map(model => model.model))
    for (const model of advertised?.models ?? []) {
      if (savedModels.has(model.model)) continue
      kept.push({
        model: model.model,
        name: model.name,
        enabled: true,
        quotaTokens: 0,
        usedTokens: 0,
        exhausted: false,
        available: true,
      })
    }

    merged.push({
      ...entry,
      name: advertised?.name || entry.provider,
      available: advertised !== undefined,
      models: kept,
    })
  }

  for (const advertised of catalog) {
    if (saved.has(advertised.provider)) continue
    merged.push({
      provider: advertised.provider,
      name: advertised.name,
      enabled: true,
      available: true,
      models: advertised.models.map(model => ({
        model: model.model,
        name: model.name,
        enabled: true,
        quotaTokens: 0,
        usedTokens: 0,
        exhausted: false,
        available: true,
      })),
    })
  }

  return merged
}

/* ───────────────────────────── quota ledger ───────────────────────────── */

/** Total tokens used across every model of one provider. */
export function providerUsedTokens(entry) {
  if (!entry || !Array.isArray(entry.models)) return 0
  return entry.models.reduce((sum, model) => sum + (model.usedTokens || 0), 0)
}

/** Whether a provider's own cap has been reached. A 0 cap means "no cap". */
export function providerQuotaReached(entry) {
  if (!entry || !(entry.quotaTokens > 0)) return false
  return providerUsedTokens(entry) >= entry.quotaTokens
}

/**
 * Re-derive every quota verdict from the numbers on hand.
 *
 * `exhausted` is a cached conclusion, not a fact: it is written when a usage
 * report pushes a model over its quota. But the inputs change outside that
 * path — the user edits a quota, resets usage, or raises a provider cap — and
 * then the cached verdict is stale. Refresh calls this so the panel shows what
 * the numbers actually say:
 *
 *   · reached  → `exhausted`, and `enabled = false` when auto-disable is on
 *   · no longer reached → `exhausted` cleared, and `enabled` restored **if the
 *     stop was caused by the quota** (it carried `exhausted: true`). A model
 *     the user switched off by hand never carried that flag, so raising a cap
 *     will not silently turn it back on.
 *
 * A provider cap outranks the per-model ones, so a model under an over-quota
 * provider is exhausted regardless of its own quota (which may be 0).
 *
 * Returns whether anything changed, so the caller knows whether to persist.
 */
export function reconcileQuota(state) {
  let changed = false
  const autoDisable = state.autoDisableOnQuota !== false

  for (const entry of state.providers) {
    const providerOver = providerQuotaReached(entry)
    if (entry.exhausted !== providerOver) {
      entry.exhausted = providerOver
      changed = true
    }
    if (autoDisable) {
      if (providerOver && entry.enabled !== false) {
        entry.enabled = false
        entry.disabledBy = 'quota'
        changed = true
      } else if (!providerOver && entry.enabled === false && entry.disabledBy === 'quota') {
        /*
         * No longer over its cap — the user raised the quota, or reset usage.
         * It had been taken out BY THE QUOTA (`disabledBy`), so it goes back
         * in. A provider the user switched off by hand carries `disabledBy:
         * 'manual'` and is left alone: that is the user's call, not a side
         * effect of editing a number.
         */
        entry.enabled = true
        entry.disabledBy = ''
        changed = true
      }
    }
    for (const model of entry.models) {
      const ownOver = model.quotaTokens > 0 && model.usedTokens >= model.quotaTokens
      // The provider cap wins: an over-quota provider exhausts all its models.
      const over = providerOver || ownOver
      if (model.exhausted !== over) {
        model.exhausted = over
        changed = true
      }
      if (autoDisable) {
        if (over && model.enabled !== false) {
          model.enabled = false
          model.disabledBy = 'quota'
          changed = true
        } else if (!over && model.enabled === false && model.disabledBy === 'quota') {
          // Same rule as the provider above: a quota stop is undone when the
          // numbers no longer justify it; a manual stop is not.
          model.enabled = true
          model.disabledBy = ''
          changed = true
        }
      }
    }
  }
  return changed
}

/**
 * Fold one usage report into the ledger.
 *
 * `autoDisableOnQuota` decides what reaching the quota means:
 *
 *   - **on** (default): the model is marked exhausted AND disabled, so it
 *     leaves the failover chain entirely and the next request moves on per the
 *     chosen strategy — the same path a failed model takes.
 *   - **off**: only the token count moves; the model keeps working past its
 *     quota and the user decides what to do.
 *
 * Returns whether the ledger changed, so the caller knows to persist.
 */
export function recordUsage(state, provider, model, tokens) {
  if (!Number.isFinite(tokens) || tokens <= 0) return false
  const entry = state.providers.find(item => item.provider === provider)
  const target = entry?.models.find(item => item.model === model)
  if (!target) return false
  target.usedTokens += Math.floor(tokens)

  /*
   * Two independent ceilings. Whichever is reached marks the model exhausted:
   *   · the model's own quota, and
   *   · the provider's quota — measured on the provider's TOTAL, so a model
   *     with no quota of its own still stops when its provider runs out.
   * A provider cap therefore outranks the per-model "unlimited" setting.
   */
  const ownReached = target.quotaTokens > 0 && target.usedTokens >= target.quotaTokens
  const providerReached = providerQuotaReached(entry)
  if (ownReached || providerReached) {
    // Marked exhausted either way: the panel shows "quota reached" as a fact.
    target.exhausted = true
    // Whether that also takes the model out of routing is the switch's job.
    if (state.autoDisableOnQuota !== false) {
      target.enabled = false
      // Remember that the QUOTA did this, so a later raise can undo it while a
      // manual switch-off still cannot be undone behind the user's back.
      target.disabledBy = 'quota'
    }
  }
  /*
   * A provider that just hit its cap takes ALL of its models out, not only the
   * one that happened to push it over: the budget belongs to the provider.
   *
   * The provider row itself is disabled too, and marked `exhausted` so the
   * panel can tell "stopped by quota" from "switched off by hand" — the two
   * look the same in `enabled`, but re-enabling them means different things.
   */
  if (providerReached && state.autoDisableOnQuota !== false) {
    entry.exhausted = true
    entry.enabled = false
    entry.disabledBy = 'quota'
    for (const model of entry.models) {
      model.exhausted = true
      model.enabled = false
      model.disabledBy = 'quota'
    }
  }
  return true
}

/* ───────────────────────────── routing ───────────────────────────── */

/**
 * Flatten the ordered tree into the concrete route chain, ordered by the chosen
 * failover strategy.
 *
 * The two strategies answer different questions, so they must not be confused:
 *
 *   - `provider-first` ("switch provider first"): the provider is the suspect, so
 *     the chain is:
 *       1. the SAME model on each other provider, in provider order;
 *       2. only when no other provider offers that model, the next provider's
 *          FIRST model, then that provider's models in order, then the following
 *          provider's models in order;
 *       3. the suspect provider's own remaining models, last.
 *   - `model-first` ("switch model first", the default): the model is the suspect,
 *     so this provider's remaining models come first, then the next provider.
 *
 * `cooling` holds routes that recently failed hard; they stay out of the chain
 * until their cooldown expires so a dead route is not retried every step.
 *
 * `anchorProvider` is the provider the turn STARTED on, not the one that failed
 * most recently. The distinction matters: once the chain has moved to provider 2,
 * provider 1 must stay "the suspect" and keep its remaining models at the end.
 * Grouping by the latest failure instead would let provider 1's other models jump
 * back to the front, which is exactly the bug this parameter prevents.
 */
export function buildChain(state, cooling, now, anchorProvider, currentModel) {
  const usable = state.providers.filter(entry => entry.enabled)
  const isCooling = (provider, model) => {
    const until = cooling.get(routeKey(provider, model))
    return until !== undefined && until > now
  }

  const chain = []
  const seen = new Set()
  const push = (provider, model) => {
    const key = routeKey(provider, model)
    if (seen.has(key)) return
    if (isCooling(provider, model)) return
    seen.add(key)
    chain.push({ provider, model })
  }
  const usableModels = entry => entry.models.filter(model => model.enabled && !model.exhausted)

  if (state.strategy === 'model-first') {
    // Stay inside the provider the turn started on: its other models come first.
    const own = usable.find(entry => entry.provider === anchorProvider)
    if (own) for (const model of usableModels(own)) push(own.provider, model.model)
    for (const entry of usable) {
      if (entry.provider === anchorProvider) continue
      for (const model of usableModels(entry)) push(entry.provider, model.model)
    }
  } else {
    const others = usable.filter(entry => entry.provider !== anchorProvider)

    // 1. The same model on every other provider, in provider order.
    if (typeof currentModel === 'string') {
      for (const entry of others) {
        const same = usableModels(entry).find(model => model.model === currentModel)
        if (same) push(entry.provider, same.model)
      }
    }

    // 2. No other provider offers it, so take the other providers' own model
    //    lists, provider by provider: all of provider 2's models, then 3's.
    for (const entry of others) {
      for (const model of usableModels(entry)) push(entry.provider, model.model)
    }

    // 3. The suspect provider's remaining models, only as a last resort.
    const own = usable.find(entry => entry.provider === anchorProvider)
    if (own) for (const model of usableModels(own)) push(own.provider, model.model)
  }

  return chain
}

/**
 * The route after `current` in priority order.
 *
 * `anchorProvider` is the provider the turn started on; the chain is built from
 * that anchor so a multi-hop failover does not re-order itself as it advances.
 * `currentProvider`/`currentModel` identify the route that just failed — the
 * model is also handed to `buildChain`, because `provider-first` needs it to
 * look for the same model on the other providers.
 *
 * When the current route is not in the chain (it was just put into cooldown, or
 * it is not part of the priority list at all) the first chain entry is the next
 * best candidate.
 */
export function nextRouteAfter(state, cooling, anchorProvider, currentProvider, currentModel) {
  const chain = buildChain(state, cooling, Date.now(), anchorProvider, currentModel)
  if (chain.length === 0) return undefined
  const index = chain.findIndex(item => item.provider === currentProvider && item.model === currentModel)
  if (index < 0) return chain[0]
  return chain[index + 1]
}

/**
 * Why the route a conversation is currently on can no longer serve it.
 *
 * `agent/pre-step` uses this to decide whether the live session has to be
 * moved. It answers with the reason rather than a bare boolean so the caller
 * can log something meaningful, and it returns `undefined` when the route is
 * fine — including when the route is not in the priority list at all, because
 * a route the user picked by hand is not the plugin's business.
 *
 * @returns {'disabled'|'exhausted'|'provider-disabled'|undefined}
 */
export function routeBlockReason(state, provider, model) {
  if (typeof provider !== 'string' || typeof model !== 'string') return undefined
  const entry = state.providers.find(item => item.provider === provider)
  if (!entry) return undefined
  if (entry.enabled === false) return 'provider-disabled'
  /*
   * The provider cap outranks the per-model ones: it is the budget for the
   * whole provider, so once the provider's TOTAL usage reaches it every model
   * under it is out — including models whose own quota is 0 (unlimited).
   * Checked before the per-model state for exactly that reason.
   */
  if (providerQuotaReached(entry)) return 'exhausted'
  const target = entry.models.find(item => item.model === model)
  if (!target) return undefined
  // A model that reached its quota is exhausted even when the user turned the
  // auto-disable switch off: it can no longer be trusted with new work.
  if (target.exhausted === true) return 'exhausted'
  if (target.enabled === false) return 'disabled'
  return undefined
}
