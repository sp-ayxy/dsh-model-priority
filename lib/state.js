/**
 * Persistence for dsh-model-priority.
 *
 * Owns the state document: its normalized shape, where it lives, and how it is
 * written. Everything here is deliberately free of Cordis wiring so it can be
 * reasoned about (and tested) on its own.
 */
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

export const STATE_FILE = 'dsh-model-priority.json'

/**
 * Resolve the profile directory that owns this plugin's state file.
 *
 * The Host process does not always export `DSH_PROFILE_DIR`, so the settings
 * service is asked first: it knows the exact profile patch it would edit, and
 * that directory is the one the running profile actually uses.
 *
 * The guess is cached only when it came from an authoritative source, and the
 * cache is keyed by the calling context: a plugin activation owns one profile
 * for its whole life, so the promise is resolved once per activation rather
 * than once per module. An early failure (the settings service not provided
 * yet, or `prepareDocument` throwing during boot) resolves through the
 * environment fallback for that call but is *not* remembered, so a later call
 * retries instead of pinning the wrong directory for the life of the process.
 */
const stateDirCache = new WeakMap()

export function resolveStateDir(ctx) {
  const key = ctx ?? GLOBAL_CTX
  let pending = stateDirCache.get(key)
  if (pending === undefined) {
    pending = (async () => {
      const settings = ctx?.get?.('settings')
      if (settings && typeof settings.prepareDocument === 'function') {
        try {
          const patch = await settings.prepareDocument()
          if (typeof patch === 'string' && patch.length > 0) return { dir: dirname(patch), sure: true }
        } catch {
          /* fall through to the environment */
        }
      }
      if (process.env.DSH_PROFILE_DIR) return { dir: process.env.DSH_PROFILE_DIR, sure: true }
      const home = process.env.DSH_HOME || join(homedir(), '.dsh')
      return { dir: join(home, 'profiles', process.env.DSH_PROFILE || 'desktop'), sure: false }
    })().catch(() => ({ dir: join(homedir(), '.dsh', 'profiles', 'desktop'), sure: false }))
    stateDirCache.set(key, pending)
  }
  return pending.then(resolved => {
    // A guessed directory is only valid for this call: drop it so the next one
    // can find the real profile once the settings service is up.
    if (!resolved.sure && stateDirCache.get(key) === pending) stateDirCache.delete(key)
    return resolved.dir
  })
}

/** Key used when a caller supplies no context at all. */
const GLOBAL_CTX = Object.freeze({})

/**
 * Why something is switched off.
 *
 * `disabledBy` records WHY, which `enabled` alone cannot express:
 *
 *   'quota'  — the plugin took it out because its cap was reached
 *   'manual' — the user switched it off by hand
 *   ''       — nothing recorded (enabled, or state from an older version)
 *
 * The distinction only matters when the numbers change: raising a cap may undo
 * a 'quota' stop, but must never undo a 'manual' one. Older files carry no field
 * at all, so `exhausted` is used as the fallback signal there — and a record
 * that is merely switched off cannot be told apart from a manual stop, where
 * manual is the safe guess.
 */
function disabledByOf(item) {
  if (item?.disabledBy === 'quota' || item?.disabledBy === 'manual') return item.disabledBy
  return item?.exhausted === true ? 'quota' : ''
}

/** A positive finite token count, floored; anything else means "no cap". */
function tokenCount(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function normalizeModel(model) {
  return {
    model: model.model,
    enabled: model.enabled !== false,
    quotaTokens: tokenCount(model.quotaTokens),
    usedTokens: tokenCount(model.usedTokens),
    exhausted: model.exhausted === true,
    disabledBy: disabledByOf(model),
  }
}

function normalizeEntry(entry) {
  const models = Array.isArray(entry?.models) ? entry.models : []
  return {
    provider: String(entry?.provider ?? ''),
    enabled: entry?.enabled !== false,
    /**
     * Provider-wide quota. 0 means "no provider cap" (each model still uses its
     * own). When set, it wins over the per-model quotas: the provider's TOTAL
     * usage is what counts, and every model under it stops once the total is
     * reached — even models whose own quota is 0 (unlimited).
     */
    quotaTokens: tokenCount(entry?.quotaTokens),
    /**
     * Whether this provider was taken out of rotation by ITS OWN cap, rather
     * than by the user's switch. The two look identical in `enabled`, but they
     * mean different things when the user turns the switch back on: a quota
     * stop needs the quota cleared, a manual stop does not.
     */
    exhausted: entry?.exhausted === true,
    disabledBy: disabledByOf(entry),
    models: models.filter(model => model && typeof model.model === 'string').map(normalizeModel),
  }
}

/**
 * Build the canonical state document from whatever was on disk.
 *
 * The result is constructed explicitly instead of spreading `source`, so fields
 * this version no longer owns (a retired switch from an older state file) are
 * dropped rather than written back forever.
 */
export function normalizeState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    autoFailover: source.autoFailover !== false,
    strategy: source.strategy === 'provider-first' ? 'provider-first' : 'model-first',
    /**
     * Disable a model automatically once it reaches its token quota.
     *
     * On by default: a quota is a hard budget, so crossing it takes the model
     * out of the failover chain and the next request moves on per `strategy`.
     * Turning it off keeps the model usable past its quota and leaves the
     * decision to the user.
     */
    autoDisableOnQuota: source.autoDisableOnQuota !== false,
    /**
     * Switch the CURRENT conversation as soon as its model becomes unusable.
     *
     * On by default: when a model runs out of quota or fails, the user should
     * not have to open a new conversation to get away from it — the current
     * reply finishes and the next message goes to the next route. Turning it
     * off restores the conservative behaviour, where a session keeps the model
     * it started with and the change only applies to the next new conversation.
     *
     * Either way the replacement is recorded in the session log, so the chat
     * shows the host's built-in "model changed" notice.
     */
    immediateSwitch: source.immediateSwitch !== false,
    largerModelMenu: source.largerModelMenu === true,
    largerMenuGlobal: source.largerMenuGlobal === true,
    // Defaults to ON, so an absent field keeps the effect enabled.
    particleFx: source.particleFx !== false,
    providers: (Array.isArray(source.providers) ? source.providers : [])
      .map(normalizeEntry)
      .filter(entry => entry.provider.length > 0),
  }
}

export async function loadState(ctx) {
  try {
    const dir = await resolveStateDir(ctx)
    return normalizeState(JSON.parse(await readFile(join(dir, STATE_FILE), 'utf8')))
  } catch {
    return normalizeState(undefined)
  }
}

/**
 * Serialize every write, and hand the caller the real outcome.
 *
 * Two behaviours here are deliberate:
 *
 *   - **The promise rejects on failure.** A chain that ended with
 *     `.catch(() => {})` would make a full disk, a read-only profile directory
 *     or a bad path all look like a successful save: the route answered 200 and
 *     the panel flashed "saved" while nothing reached the disk. A caller that
 *     cannot persist must say so.
 *   - **The file is replaced atomically.** Writing in place means a crash or a
 *     power cut mid-write leaves truncated JSON, and `loadState` then silently
 *     falls back to defaults — losing the whole ordering and every quota. The
 *     temp file plus `rename` leaves either the old file or the new one.
 *
 * The chain itself never rejects, so one failed write cannot poison the queue
 * for later ones; each caller still sees its own rejection.
 */
let writeChain = Promise.resolve()

export function saveState(ctx, state) {
  const next = normalizeState(state)
  const write = writeChain.then(async () => {
    const dir = await resolveStateDir(ctx)
    await mkdir(dir, { recursive: true })
    const target = join(dir, STATE_FILE)
    const temp = `${target}.${process.pid}.tmp`
    try {
      await writeFile(temp, JSON.stringify(next, null, 2), 'utf8')
      await rename(temp, target)
    } catch (error) {
      // Best effort: a leftover temp file must not accumulate across failures.
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  })
  // Keep the queue alive regardless of this write's outcome; hand the outcome
  // to the caller separately.
  writeChain = write.catch(() => {})
  return write
}
