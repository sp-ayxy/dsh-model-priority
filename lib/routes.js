/**
 * HTTP surface of dsh-model-priority.
 *
 * The panel talks to the Host over two exact routes. Everything that is not the
 * plugin's own logic — reading a bounded body, writing a JSON answer, deciding
 * whether the caller is allowed to write — lives here.
 */
import { reconcileQuota } from './routing.js'

export const ROUTE_STATE = '/dsh-model-priority/state'
export const ROUTE_RESET = '/dsh-model-priority/reset-usage'

/** Refuse request bodies above this many bytes. */
const MAX_BODY_BYTES = 4 * 1024 * 1024

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'])

function hostnameOf(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  try {
    // `Host` has no scheme, so give URL one; `Origin` already has it.
    return new URL(value.includes('://') ? value : `http://${value}`).hostname
  } catch {
    return null
  }
}

/**
 * The page is served from the Host itself; refuse cross-origin writers.
 *
 * Two checks, and both are needed:
 *
 *   - **Origin**, when the browser sends one, must be a loopback origin. A
 *     browser always sends it on a cross-origin POST, so this is what stops
 *     another site from writing this plugin's state.
 *   - **Host** must be a loopback name. This is the DNS-rebinding case: a page
 *     on `evil.example` can point its own hostname at 127.0.0.1, and then the
 *     request looks same-origin to the browser (no `Origin` on some paths) while
 *     `Host` still says `evil.example`. Rejecting a non-loopback `Host` closes
 *     that, and a normal same-origin request from the Host's own page always
 *     carries the loopback `Host` it was served from.
 */
export function trustedOrigin(req) {
  const host = hostnameOf(req.headers.host)
  if (host === null || !LOOPBACK_HOSTS.has(host)) return false
  const origin = req.headers.origin
  if (!origin) return true
  const originHost = hostnameOf(origin)
  return originHost !== null && LOOPBACK_HOSTS.has(originHost)
}

/**
 * Zero the ledger of every model, in place.
 *
 * Only the counters and the cached verdict move: the quotas themselves are the
 * user's configuration and are left exactly as they were.
 */
export function resetUsage(state) {
  for (const entry of state.providers) {
    for (const model of entry.models) {
      model.usedTokens = 0
      model.exhausted = false
    }
  }
}

/**
 * Build both route handlers.
 *
 * The handlers own no state: every side effect is supplied by the caller, which
 * keeps this module free of Cordis, of the ledger and of the filesystem.
 *
 * @param snapshot     () => Promise<{state, path}>  a fresh, reconciled view
 * @param save         (state) => Promise<void>      normalize + persist
 * @param load         () => Promise<state>          read the persisted state
 * @param adopt        () => void                    drop the in-memory ledger
 * @param clearCooling () => void                    forget cooldown entries
 * @param onReconciled (changed) => void             logging hook
 */
export function createHandlers({ snapshot, save, load, adopt, clearCooling, onReconciled }) {
  async function stateHandler(req, res) {
    if (req.method === 'GET') {
      try {
        sendJson(res, 200, await snapshot())
      } catch (error) {
        sendJson(res, 500, { error: String(error?.message || error) })
      }
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method not allowed' })
      return
    }
    if (!trustedOrigin(req)) {
      sendJson(res, 403, { error: 'origin-not-trusted' })
      return
    }
    // Parsing and persisting are separate failures and deserve separate
    // answers: a malformed body is the caller's fault (400), while a disk
    // that refuses the write is ours (500) and must not look like a bad
    // request — the panel would report it as one.
    let parsed
    try {
      parsed = JSON.parse(await readBody(req))
    } catch (error) {
      sendJson(res, 400, { error: `invalid request body: ${String(error?.message || error)}` })
      return
    }
    try {
      /*
       * Re-derive the verdicts on what the user just sent, BEFORE saving.
       *
       * Editing a quota changes the verdict: raising a model's cap may take it
       * out of "exhausted", lowering one may push it in. Doing this here
       * (rather than only on the next read) means the state written to disk
       * already carries the new verdict — the panel's own reply then shows it
       * immediately, and a restart cannot resurrect the old one.
       */
      const rechecked = reconcileQuota(parsed)
      await save(parsed)
      // The panel's write is authoritative: drop the in-memory ledger so the
      // next request reloads it instead of flushing stale tokens over the file
      // the user just saved.
      adopt()
      clearCooling()
      if (rechecked) onReconciled?.(rechecked)
      sendJson(res, 200, await snapshot())
    } catch (error) {
      sendJson(res, 500, { error: `could not save: ${String(error?.message || error)}` })
    }
  }

  async function resetHandler(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method not allowed' })
      return
    }
    if (!trustedOrigin(req)) {
      sendJson(res, 403, { error: 'origin-not-trusted' })
      return
    }
    try {
      const state = await load()
      resetUsage(state)
      await save(state)
      adopt()
      sendJson(res, 200, await snapshot())
    } catch (error) {
      sendJson(res, 500, { error: String(error?.message || error) })
    }
  }

  return { stateHandler, resetHandler }
}
