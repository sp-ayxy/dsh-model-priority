/**
 * 离线自测 / Offline self-test.
 *
 * 在 Node 里用最小桩件替代 DSH 运行时，加载本插件的两个半边并断言纯逻辑行为。
 * 客户端半边用 node:vm 隔离，每个用例一份新的模块实例，避免模块内 settingsCache 串味。
 *
 * Loads both halves of the plugin in Node with minimal stubs standing in for the
 * DSH runtime, and asserts the behaviour of the pure layers. The client half is
 * isolated with node:vm so each case gets a fresh module instance (the module
 * caches its settings, which would otherwise leak between cases).
 *
 * 运行 / Run:  npm test
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import vmMod from 'node:vm'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

let pass = 0
const failures = []
function check (name, fn) {
  try { fn(); pass++ } catch (e) { failures.push(`${name}: ${e.message}`) }
}
function eq (a, b, label = '') {
  const x = JSON.stringify(a), y = JSON.stringify(b)
  if (x !== y) throw new Error(`${label} 期望 ${y}，实际 ${x}`)
}
function ok (v, label = '') { if (!v) throw new Error(`${label} 期望为真，实际 ${JSON.stringify(v)}`) }

/* ────────────────── 主机半边 / host half ────────────────── */
const routing = await import(new URL('../lib/routing.js', import.meta.url).href)
const stateMod = await import(new URL('../lib/state.js', import.meta.url).href)
const routesMod = await import(new URL('../lib/routes.js', import.meta.url).href)

function makeState (o = {}) {
  return stateMod.normalizeState({
    providers: [
      { provider: 'p1', models: [{ model: 'm1', quotaTokens: 1000 }, { model: 'm2', quotaTokens: 0 }] },
      { provider: 'p2', models: [{ model: 'm1', quotaTokens: 0 }, { model: 'm3', quotaTokens: 0 }] },
    ],
    ...o,
  })
}
const list = (chain) => chain.map(r => r.provider + '/' + r.model)

check('normalizeState 默认值 / defaults', () => {
  const s = stateMod.normalizeState(undefined)
  eq([s.autoFailover, s.immediateSwitch, s.autoDisableOnQuota, s.particleFx, s.strategy], [true, true, true, true, 'model-first'])
})
check('normalizeState 丢弃未知字段 / 非法数字归零', () => {
  const s = stateMod.normalizeState({ providers: [{ provider: 'p', legacySwitch: 1, models: [{ model: 'm', junk: 2, quotaTokens: -5, usedTokens: 'x' }] }] })
  ok(!('legacySwitch' in s.providers[0]))
  eq([s.providers[0].models[0].quotaTokens, s.providers[0].models[0].usedTokens], [0, 0])
})
check('mergeWithCatalog 双向合并', () => {
  const m = routing.mergeWithCatalog(makeState(), [
    { provider: 'p1', name: 'P1', models: [{ model: 'm1', name: 'M1' }, { model: 'm2', name: 'M2' }, { model: 'm9', name: 'M9' }] },
    { provider: 'p2', name: 'P2', models: [{ model: 'm1', name: 'M1' }] },
    { provider: 'p3', name: 'P3', models: [{ model: 'x1', name: 'X1' }] },
  ])
  eq(m.map(e => e.provider), ['p1', 'p2', 'p3'])
  eq(m[0].models.map(x => x.model), ['m1', 'm2', 'm9'])
  eq(m[0].models.map(x => x.available), [true, true, true])
})
check('mergeWithCatalog 保存顺序优先 / 下线标记', () => {
  const m = routing.mergeWithCatalog(makeState(), [{ provider: 'p2', name: 'P2', models: [] }, { provider: 'p1', name: 'P1', models: [{ model: 'm1', name: 'M1' }] }])
  eq(m.map(e => e.provider), ['p1', 'p2'])
  eq(m[0].models.map(x => x.available), [true, false])
})
check('buildChain model-first', () => {
  eq(list(routing.buildChain(makeState(), new Map(), Date.now(), 'p1', 'm1')), ['p1/m1', 'p1/m2', 'p2/m1', 'p2/m3'])
})
check('buildChain provider-first', () => {
  eq(list(routing.buildChain(makeState({ strategy: 'provider-first' }), new Map(), Date.now(), 'p1', 'm1')), ['p2/m1', 'p2/m3', 'p1/m1', 'p1/m2'])
})
check('buildChain 排除禁用 / 冷却路线', () => {
  const s = makeState()
  s.providers[0].models[1].enabled = false
  s.providers[1].enabled = false
  eq(list(routing.buildChain(s, new Map(), Date.now(), 'p1', 'm1')), ['p1/m1'])
  eq(list(routing.buildChain(makeState(), new Map([[routing.routeKey('p1', 'm2'), Date.now() + 60000]]), Date.now(), 'p1', 'm1')), ['p1/m1', 'p2/m1', 'p2/m3'])
})
check('nextRouteAfter 前进 / 链外回落链首', () => {
  const s = makeState()
  eq(routing.nextRouteAfter(s, new Map(), 'p1', 'p1', 'm1'), { provider: 'p1', model: 'm2' })
  eq(routing.nextRouteAfter(s, new Map(), 'p1', 'zzz', 'nope'), { provider: 'p1', model: 'm1' })
})
check('routeBlockReason 四种结论', () => {
  const s = makeState()
  eq(routing.routeBlockReason(s, 'p1', 'm1'), undefined)
  s.providers[0].enabled = false
  eq(routing.routeBlockReason(s, 'p1', 'm1'), 'provider-disabled')
  s.providers[0].enabled = true
  s.providers[0].models[0].exhausted = true
  eq(routing.routeBlockReason(s, 'p1', 'm1'), 'exhausted')
  s.providers[0].models[0].exhausted = false
  s.providers[0].models[0].enabled = false
  eq(routing.routeBlockReason(s, 'p1', 'm1'), 'disabled')
  eq(routing.routeBlockReason(s, 'nope', 'm1'), undefined)
})
check('recordUsage 记账 / 限额停用 / 供应商总限额', () => {
  const s = makeState()
  ok(routing.recordUsage(s, 'p1', 'm1', 400) === true)
  routing.recordUsage(s, 'p1', 'm1', 700)
  eq([s.providers[0].models[0].usedTokens, s.providers[0].models[0].exhausted, s.providers[0].models[0].enabled, s.providers[0].models[0].disabledBy], [1100, true, false, 'quota'])
  eq(routing.recordUsage(s, 'p1', 'm1', 0), false)
  eq(routing.recordUsage(s, 'nope', 'x', 10), false)

  const t = makeState()
  t.providers[0].quotaTokens = 500
  routing.recordUsage(t, 'p1', 'm2', 600)
  eq([t.providers[0].exhausted, t.providers[0].enabled, t.providers[0].models.map(m => m.exhausted)], [true, false, [true, true]])

  const off = makeState({ autoDisableOnQuota: false })
  routing.recordUsage(off, 'p1', 'm1', 5000)
  eq([off.providers[0].models[0].usedTokens, off.providers[0].models[0].exhausted, off.providers[0].models[0].enabled], [5000, true, true])
})
check('reconcileQuota 提高限额只撤销限额停用', () => {
  const s = makeState()
  routing.recordUsage(s, 'p1', 'm1', 2000)
  s.providers[0].models[1].enabled = false
  s.providers[0].models[1].disabledBy = 'manual'
  s.providers[0].models[0].quotaTokens = 5000
  ok(routing.reconcileQuota(s) === true)
  eq([s.providers[0].models[0].exhausted, s.providers[0].models[0].enabled], [false, true])
  eq(s.providers[0].models[1].enabled, false)
})
check('resetUsage 不动限额', () => {
  const s = makeState()
  routing.recordUsage(s, 'p1', 'm1', 2000)
  routesMod.resetUsage(s)
  eq([s.providers[0].models[0].usedTokens, s.providers[0].models[0].exhausted, s.providers[0].models[0].quotaTokens], [0, false, 1000])
})
check('trustedOrigin 防跨站与 DNS 重绑定', () => {
  const t = (h) => routesMod.trustedOrigin({ headers: h })
  eq(t({ host: '127.0.0.1:8080' }), true)
  eq(t({ host: 'localhost:3000', origin: 'http://localhost:3000' }), true)
  eq(t({ host: '127.0.0.1:8080', origin: 'https://evil.example' }), false)
  eq(t({ host: 'evil.example', origin: 'http://127.0.0.1' }), false)
  eq(t({}), false)
})

/* ────────────────── 客户端半边 / client half ────────────────── */
const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')

function newClient (seed = {}, docOverride = null) {
  const capture = {}
  const store = { ...seed }
  const react = {
    createElement: () => null, Component: class { }, Fragment: 'F',
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }),
    useCallback: (f) => f, useMemo: (f) => f(), useLayoutEffect: () => {},
  }
  const req = (n) => {
    if (n === 'react') return react
    if (n === 'react-dom') return { createPortal: (x) => x, render () {} }
    throw new Error('未预期的 require: ' + n)
  }
  const win = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v) },
      removeItem: (k) => { delete store[k] },
    },
    addEventListener () {}, removeEventListener () {},
    MutationObserver: class { observe () {} disconnect () {} },
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (h) => clearTimeout(h),
  }
  win.__ModuleLoader__ = { load (d) { capture.def = d } }
  const doc = docOverride || {
    head: { appendChild () {} },
    querySelector () { return null },
    createElement () { return { setAttribute () {}, style: {}, textContent: '' } },
    documentElement: { getAttribute () { return null } },
    addEventListener () {}, removeEventListener () {}, body: { appendChild () {} },
  }
  const sandbox = {
    window: win, document: doc, localStorage: win.localStorage,
    MutationObserver: win.MutationObserver,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    performance, console, require: req,
    setTimeout, clearTimeout, Intl,
    CustomEvent: class { constructor (t, o) { this.type = t; this.detail = o && o.detail } },
  }
  const ctx = vmMod.createContext(sandbox)
  vmMod.runInContext(clientSrc, ctx, { filename: 'client.js' })
  if (!capture.def) throw new Error('模块加载器未被调用')
  const mod = capture.def.factory(req)
  return { I: mod.__internals, mod, store }
}

/**
 * 最小假 DOM：一张 composer 卡片、一颗开着/关着的模型席、它对应的菜单，
 * 外加一个"别人的菜单"（设置页那种）。只实现标记逻辑真正用到的几个方法。
 */
function makeMenuDom () {
  const state = { open: false }
  function el (id) {
    return {
      nodeType: 1,
      attrs: { id },
      setAttribute (k, v) { this.attrs[k] = v },
      removeAttribute (k) { delete this.attrs[k] },
      getAttribute (k) { return k in this.attrs ? this.attrs[k] : null },
      querySelector (sel) { return sel === '[role="menuitem"]' ? { nodeType: 1 } : null },
    }
  }
  const menu = el('menu-model')
  const otherMenu = el('menu-settings')
  const seat = { getAttribute: (k) => (k === 'aria-controls' ? 'menu-model' : null) }
  const card = {
    querySelectorAll: (sel) => (state.open && sel.indexOf('aria-expanded="true"') >= 0 ? [seat] : []),
  }
  const doc = {
    documentElement: { getAttribute () { return null } },
    head: { appendChild () {} },
    body: { appendChild () {} },
    createElement () { return { setAttribute () {}, style: {}, textContent: '', appendChild () {} } },
    querySelector () { return null },
    querySelectorAll: (sel) => (sel === '[data-composer-card]' ? [card] : []),
    getElementById: (id) => (id === 'menu-model' ? menu : (id === 'menu-settings' ? otherMenu : null)),
    addEventListener () {}, removeEventListener () {},
  }
  return { doc, state, menu, otherMenu }
}

const { I } = newClient()

check('inject 声明了所需服务', () => {
  const { mod } = newClient()
  for (const s of ['slots', 'sessions', 'modelDirectories', 'remote', 'remote.session', 'locale']) ok(mod.inject.includes(s), '缺少 ' + s)
})
check('schemaDefaults 覆盖 schema 每一条', () => {
  const d = I.schemaDefaults()
  for (const item of I.SETTINGS_SCHEMA) ok(item.key in d, '缺 ' + item.key)
})
check('normalizeSettings 非法值回落、合法值保留', () => {
  const d = I.schemaDefaults()
  const bad = I.normalizeSettings({ motion: 'nonsense', reachedTicks: 'nonsense', particleGlyph: 123, startColor: 'red' })
  eq([bad.motion, bad.reachedTicks, bad.startColor], [d.motion, d.reachedTicks, d.startColor])
  eq(typeof bad.particleGlyph, 'string')
  eq(I.normalizeSettings({ motion: 'fast', startColor: '#ABCDEF' }).startColor, '#abcdef')
})
check('normalizeSettings v4→v5 形状迁移', () => {
  const g = I.normalizeSettings({ particleShape: 'glyph' })
  eq([g.baseShape, g.glyphEnabled, g.particleShape], ['dot', true, 'glyph'])
  const s = I.normalizeSettings({ particleShape: 'spark' })
  eq([s.baseShape, s.glyphEnabled, s.particleShape], ['spark', false, 'spark'])
})
check('shapeFor 由 baseShape + glyphEnabled 决定', () => {
  eq(I.normalizeSettings({ baseShape: 'diamond', glyphEnabled: false }).particleShape, 'diamond')
  eq(I.normalizeSettings({ baseShape: 'diamond', glyphEnabled: true, particleGlyph: '✦' }).particleShape, 'glyph')
  // 空白符号不覆盖默认值（默认 ✦ 仍在），因此形状仍是 glyph —— 想关掉要用开关
  eq(I.normalizeSettings({ baseShape: 'diamond', glyphEnabled: true, particleGlyph: '  ' }).particleShape, 'glyph')
})
check('particleGlyph 只保留一个字符（含代理对）', () => {
  eq(I.normalizeSettings({ particleGlyph: '✦✦✦' }).particleGlyph, '✦')
  eq(I.normalizeSettings({ particleGlyph: '🌟abc' }).particleGlyph, '🌟')
})
check('readSettings/writeSettings 往返（本插件键）', () => {
  const { I: C, store } = newClient()
  eq(C.readSettings().motion, C.schemaDefaults().motion)
  C.writeSettings({ motion: 'full' })
  eq(JSON.parse(store[C.SETTINGS_KEY]).motion, 'full')
  eq(C.readSettings().motion, 'full')
})
check('旧版键只在本次插件无设置时作为迁移来源', () => {
  const legacy = { 'dsh-codex-effort-slider.settings': JSON.stringify({ motion: 'fast', reachedTicks: 'dim' }) }
  const a = newClient(legacy)
  eq([a.I.readSettings().motion, a.I.readSettings().reachedTicks], ['fast', 'dim'])
  const both = newClient({ ...legacy, 'dsh-model-priority.slider-settings': JSON.stringify({ motion: 'quick' }) })
  eq(both.I.readSettings().motion, 'quick')
})
check('indexFromPct / pctFromIndex 互逆', () => {
  for (const n of [2, 3, 4, 5, 6, 7]) for (let i = 0; i < n; i++) eq(I.indexFromPct(I.pctFromIndex(i, n), n), i, `n=${n} i=${i}`)
  eq(I.indexFromPct(-1, 4), 0)
  eq(I.indexFromPct(2, 4), 3)
  eq(I.indexFromPct(0.5, 1), 0)
  eq(I.pctFromIndex(0, 1), 1)
  eq(I.pctFromIndex(0, 0), 0)
})
check('detentTargetIndex 滞回规则', () => {
  const th = I.DETENT_THIRD
  eq(th, 1 / 3)
  eq(I.detentTargetIndex(0.2, 0, 4, th), 0)
  eq(I.detentTargetIndex(0.4, 0, 4, th), 1)
  eq(I.detentTargetIndex(2.9, 3, 4, th), 3)
  eq(I.detentTargetIndex(2.2, 3, 4, th), 2)
  eq(I.detentTargetIndex(99, 0, 4, th), 3)
  eq(I.detentTargetIndex(-99, 3, 4, th), 0)
  eq(I.detentTargetIndex(1, 0, 1, th), 0)
})
check('motionStep 四档全部收敛且精确落点', () => {
  for (const mode of ['fast', 'quick', 'full', 'smooth']) {
    const { I: C } = newClient()
    C.writeSettings({ motion: mode })
    const p = C.motionParamsForMode()
    const m = { x: 0, v: 0, a: 0, target: 1 }
    let steps = 0
    while (!C.motionSettled(m, p) && steps < 600) { C.motionStep(m, 1 / 60, p); steps++ }
    ok(steps < 600, `${mode} 未收敛（${steps} 帧）`)
    ok(Math.abs(m.x - 1) < 1e-6, `${mode} 落点不准: ${m.x}`)
    ok(m.x <= 1 + 1e-7, `${mode} 越界: ${m.x}`)
  }
})
check('motionStep 目标中途突变仍收敛（拖动换向）', () => {
  const p = I.MOTION
  const m = { x: 0, v: 0, a: 0, target: 1 }
  for (let i = 0; i < 20; i++) I.motionStep(m, 1 / 60, p)
  m.target = 0.25
  let steps = 0
  while (!I.motionSettled(m, p) && steps < 600) { I.motionStep(m, 1 / 60, p); steps++ }
  ok(steps < 600, '变向后未收敛')
  ok(Math.abs(m.x - 0.25) < 1e-6, '变向后落点不准: ' + m.x)
})
check('motionStep 越界目标被端点夹住且速度归零', () => {
  const p = I.MOTION
  const m = { x: 0.98, v: 5, a: 0, target: 1.5 }
  for (let i = 0; i < 300; i++) I.motionStep(m, 1 / 60, p)
  eq([m.x, m.v], [1, 0])
})
check('smooth 模式走指数跟随分支（不产生速度）', () => {
  const m = { x: 0, v: 0, a: 0, target: 1 }
  I.motionStep(m, 1 / 60, I.MOTION_SMOOTH)
  ok(m.v === 0 && m.a === 0 && m.x > 0)
})
check('四种模式参数各自不同', () => {
  const sig = new Set()
  for (const mode of ['fast', 'quick', 'full', 'smooth']) {
    const { I: C } = newClient()
    C.writeSettings({ motion: mode })
    sig.add(JSON.stringify(C.motionParamsForMode()))
  }
  eq(sig.size, 4)
})
check('decayPointerSpeed 陈旧速度指数衰减', () => {
  eq(I.decayPointerSpeed(2, 0, I.POINTER_STALE_S, I.POINTER_SPEED_TAU), 2)
  const v = I.decayPointerSpeed(2, 5, I.POINTER_STALE_S, I.POINTER_SPEED_TAU)
  ok(v > 0 && v < 0.05, '陈旧 5 秒后应接近 0，实际 ' + v)
})
check('releaseIndexFor 落点取最近档', () => {
  eq(I.releaseIndexFor(0, 0, 4), 0)
  eq(I.releaseIndexFor(1, 0, 4), 3)
  eq(I.releaseIndexFor(0.5, 0, 4), 2)
})
check('energyFor 单调不降且落在 0..1', () => {
  let prev = -1
  for (let p = -0.2; p <= 1.2; p += 0.05) {
    const e = I.energyFor(p)
    ok(e >= 0 && e <= 1, '越界: ' + e)
    if (e < prev - 1e-9) throw new Error('在 ' + p.toFixed(2) + ' 处下降')
    prev = e
  }
})
check('速度/粒子/星数曲线单调不降', () => {
  for (const fn of ['speedFor', 'particleCountFor', 'starCountFor', 'starLayerOpacityFor']) {
    let prev = -1
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const v = I[fn](p)
      ok(v >= 0, `${fn} 出现负值`)
      if (v < prev - 1e-9) throw new Error(`${fn} 在下降`)
      prev = v
    }
  }
})
check('paletteFor 默认走常量、自定义返回三色', () => {
  eq(I.paletteFor(I.schemaDefaults()), null)
  eq(I.paletteFor(I.normalizeSettings({ startColor: '#4d93f8', midColor: '#9333ea', endColor: '#4c1d95' })), null)
  const real = I.normalizeSettings({ startColor: '#ff0000', midColor: '#00ff00', endColor: '#0000ff' })
  eq(I.paletteFor(real).start, [255, 0, 0])
  eq(I.paletteFor(real).end, [0, 0, 255])
})
check('fillColorFor 沿渐变推进', () => {
  eq(I.fillColorFor(0, null), 'rgb(77,147,248)')
  ok(I.fillColorFor(1, null) !== I.fillColorFor(0, null))
  eq(I.fillColorFor(0.1, null), I.fillColorFor(0, null), 'ENERGY_START 之前恒为起始色')
})
check('levelsOf 只认官方 id，空目录返回空数组', () => {
  eq(I.levelsOf({ current: { provider: 'p', model: 'm' }, groups: [] }), [])
  eq(I.levelsOf(null), [])
  eq(I.levelsOf({ current: { provider: 'p', model: 'm' }, groups: [{ id: 'p', models: [{ id: 'm', reasoning: { efforts: [{ id: 'low' }, { id: 'high', name: 'High' }, { bad: 1 }] } }] }] }), [{ id: 'low', name: 'low' }, { id: 'high', name: 'High' }])
})
check('modelOf / effectiveEffortId 解析当前模型与档位', () => {
  const state = { current: { provider: 'p', model: 'm' }, groups: [{ id: 'p', models: [{ id: 'm', reasoning: { defaultEffort: 'low', efforts: [] } }] }] }
  eq(I.modelOf(state).id, 'm')
  eq(I.effectiveEffortId(state), 'low')
  state.current.reasoningEffort = 'high'
  eq(I.effectiveEffortId(state), 'high')
  eq(I.modelOf({ current: null, groups: [] }), null)
})
check('resolveLevels 空列表时按模型身份兜底', () => {
  const cache = { key: 'p\0m', levels: [{ id: 'low' }, { id: 'high' }] }
  eq(I.resolveLevels([], 'p\0m', cache).length, 2)
  eq(I.resolveLevels([], 'p\0z', cache).length, 0)
  eq(I.resolveLevels([], 'p\0z', { key: null, levels: [{ id: 'x' }] }).length, 1)
})
check('CSS 插值无 undefined（轨道/旋钮尺寸）', () => {
  ok(!/undefined/.test(I.CSS))
  ok(I.CSS.includes(I.TRACK_HEIGHT + 'px') && I.CSS.includes(I.KNOB_SIZE + 'px'))
})
check('PARTICLES 22 颗星、高度与相位两两解耦', () => {
  eq(I.PARTICLES.length, 22)
  const ys = I.PARTICLES.map(p => p.y)
  eq(new Set(ys.map(y => Math.round(y * 10))).size, 22)
  eq(new Set(I.PARTICLES.map(p => Math.round(p.phase * 1000))).size, 22)
  ok(Math.min(...ys) >= 8 && Math.max(...ys) <= 92)
  const byPhase = [...I.PARTICLES].sort((a, b) => a.phase - b.phase)
  const slot = 84 / 21
  for (let i = 1; i < byPhase.length; i++) {
    const d = Math.abs(byPhase[i].y - byPhase[i - 1].y) / slot
    ok(d >= I.MIN_HEIGHT_SLOTS - 1e-6, `相位相邻高度过近: ${d.toFixed(2)} 槽`)
  }
})
check('星时长/相位/亮度均有限且在界内', () => {
  for (let i = 0; i < 22; i++) {
    const d = I.starDurationFor(i)
    ok(Number.isFinite(d) && d > 0, '时长非法 ' + d)
    ok(Number.isFinite(I.starDelayFor(i, d)))
    ok(I.starBrightnessFor(i) >= I.STARFIELD_MIN - 1e-9 && I.starBrightnessFor(i) <= 1 + 1e-9)
  }
})
check('EFFORT_ROW_LABELS 覆盖多语言锚点', () => {
  ok(I.EFFORT_ROW_LABELS.includes('推理等级') && I.EFFORT_ROW_LABELS.includes('Effort'))
})

/* ── 修复回归：非全局「更大字体」必须真的打上菜单标记 ── */
check('dmpLargerCss 非全局以 [data-dmp-menu] 为作用域，全局不依赖它', () => {
  ok(I.dmpLargerCss(false).includes('[data-dmp-menu]'), '非全局规则必须挂在菜单标记上')
  ok(I.dmpLargerCss(true).indexOf('[data-dmp-menu]') < 0, '全局规则不应再要求菜单标记')
})
check('dmpMarkComposerMenus 只标记聊天框打开的菜单，关掉后摘除', () => {
  const dom = makeMenuDom()
  const { I: C } = newClient({}, dom.doc)
  dom.state.open = true
  C.dmpMarkComposerMenus()
  eq(dom.menu.getAttribute('data-dmp-menu'), '', '打开的聊天框菜单应被打上标记')
  eq(dom.otherMenu.getAttribute('data-dmp-menu'), null, '别人的菜单不得被顺带放大')

  dom.state.open = false
  C.dmpMarkComposerMenus()
  eq(dom.menu.getAttribute('data-dmp-menu'), null, '菜单关闭后标记应摘除')
})
check('dmpWatchComposerMenus(false) 清空所有标记', () => {
  const dom = makeMenuDom()
  const { I: C } = newClient({}, dom.doc)
  dom.state.open = true
  C.dmpMarkComposerMenus()
  eq(dom.menu.getAttribute('data-dmp-menu'), '')
  C.dmpWatchComposerMenus(false)
  eq(dom.menu.getAttribute('data-dmp-menu'), null)
})
check('开关「更大字体」会启动/停止标记观察', () => {
  const dom = makeMenuDom()
  const { I: C } = newClient({}, dom.doc)
  dom.state.open = true
  C.dmpApplyLargerMenu(true, false)
  eq(dom.menu.getAttribute('data-dmp-menu'), '', '非全局开启时应立刻标记已打开的菜单')
  C.dmpApplyLargerMenu(false, false)
  eq(dom.menu.getAttribute('data-dmp-menu'), null, '关掉后不留标记')
})

console.log(`\n通过 ${pass} 项 / ${pass} passed, 失败 ${failures.length} 项 failed`)
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exitCode = 1 }
else console.log('全部断言通过 / all assertions passed')
