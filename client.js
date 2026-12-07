/**
 * dsh-model-priority — client half.
 *
 * Two halves in one module:
 *   1. the reasoning-effort slider (originally dsh-codex-effort-slider, MIT),
 *      now carried at its 2.0.1 engine and adapted to this plugin;
 *   2. this plugin's own settings page (ordering, quotas, failover, appearance).
 *
 * The slider half keeps its original contract: it only rewrites the four inline
 * styles of the official "reasoning effort" row, appends one container, and
 * restores everything when the menu closes. It never injects messages.
 *
 * Local adaptations against upstream 2.0.1 (deliberate, do not "restore"):
 *   · the right-click / long-press settings panel is gone — the same controls
 *     live in this plugin's Advanced dialog instead, so the slider never
 *     swallows a context menu or a long press;
 *   · the "composer ring" option is gone (the seat button keeps only the
 *     colour follow, which was here before);
 *   · the particle switch and the storage keys stay under this plugin's names;
 *   · the local motion/render tweaks from 1.3.6 are kept where they do not
 *     conflict with the 2.0.1 engine (see the notes at each site).
 *
 * Reading order of this file (one factory, because the module loader evaluates
 * it as a single script — it is not split into ES modules on purpose):
 *
 *   §1  constants, design tokens, the two stylesheets
 *   §2  slider settings: schema, validation, localStorage, migration
 *   §3  pure helpers: geometry, motion engine, colour, particles
 *   §4  the official model-directory accessor and the DOM bridge
 *   §5  the reasoning-slider component
 *   §6  plugin wiring: slot registration and the exported test seam
 *   §7  the settings page: panel, actions, dialogs, appearance options
 *   §8  locale dictionaries and the settings-page entry point
 */
window.__ModuleLoader__.load({
  id: "dsh-model-priority",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");
    var ReactDOM = require("react-dom");

    var PACKAGE_ID = "dsh-model-priority";
    /** 仍然注册一个（不可见的）插槽条目：它是**每会话**拿到 sessionId 与 ctx 的立足点。 */
    var SLOT_NAME = "conversation.input.right";
    var ENTRY_ID = "dsh-model-priority-effort";
    var ENTRY_ORDER = 40;
    /** 「加高那一栏的上下距离」。 */
    var ROW_PADDING_BLOCK = "10px";
    /** 官方那一行的中文/英文文案（形状锚点之一；认不出就按官方固定顺序取第 2 个 menuitem）。 */
    /** 官方及 Codex 订阅菜单的推理等级文案；无法识别时保持宿主原样 (#26)。 */
    var EFFORT_ROW_LABELS = ["推理等级", "Effort", "強度", "推論の強さ", "Esfuerzo", "Effort de raisonnement", "Aufwand", "Усилие", "Интенсивность рассуждений", "Esforço"];
    /** 拖动期间的写回降频窗口（毫秒）。松手一律立即落地。 */
    var COMMIT_THROTTLE_MS = 120;
    /** 提交后等宿主真实回报的上限；超时回滚并提示，不继续假装已生效。 */
    var COMMIT_DEADLINE_MS = 10000;
    /** 目录解析失败时的退避重试序列（毫秒，累计约 9 秒）。 */
    var RETRY_DELAYS = [60, 240, 540, 960, 1500, 3000, 3000];
    var STYLE_MARKER = PACKAGE_ID;

    /* ── 尺寸与速率常量：**必须声明在 CSS 数组之前**，因为样式表要插值它们 ──
       （踩过一次：CSS 数组先于常量求值，样式里写进去的是 `height:undefinedpx`，
       真机上轨道会塌成 0 高。测试里对轨道高/旋钮直径的断言就是为这个加的。） */
    /** 系统开启「减少动态效果」时，星星速率乘这个倍数（放缓而不是冻住）。 */
    var REDUCED_MOTION_SLOWDOWN = 2.6;
    /** 轨道高度（px）。旋钮直径与它相同 —— 一个"管子里的球"，圆永远是完整的圆。 */
    var TRACK_HEIGHT = 28;
    var KNOB_SIZE = TRACK_HEIGHT;
    /** 旋钮半径。圆心在两端各留出这个半径，圆圈才不会顶出轨道被菜单裁掉。 */
    var KNOB_RADIUS = KNOB_SIZE / 2;
    /** 全局速率倍数（用户要求：所有速度 ×4）。粒子时长 = 基准时长 ÷ (本值 × speedFor)。 */
    var BASE_SPEEDUP = 4;
    /**
     * 星空的**基准横穿时长**（秒，越大越慢）与各星时长浮动（± 这个比例）。
     * 基准对应"位置速率最快的那一档"（speedFor 的上限 `MAX_SPEED_FACTOR = 2`）：MAX 档 1.5s，
     * high 档（1×）3s，左端（0.35×）约 8.6s —— 速度随位置变化这条一直保留。
     * 浮动压到 ±8%（速度差 1.16×）：原来用 0.95~2.05s（速度差 2.16×）时快星会追上慢星成团。
     */
    var STARFIELD_DURATION_MEAN = 1.5;
    var STARFIELD_DURATION_SPREAD = 0.08;
    /** MAX 档星空的亮度/大小下限（1 = 现在的大小与亮度，即上限）。 */
    var STARFIELD_MIN = 0.5;
    /** 黄金比：把 22 颗星的高度与相位按低差异序列铺开（见 buildParticles / starDelayFor）。 */
    var GOLDEN_RATIO = 0.6180339887498949;
    /** 位置速率的上限（= speedFor 的封顶值），用来把"最快那一档"和基准时长对齐。 */
    var MAX_SPEED_FACTOR = 2;
    /** 相位相邻的两颗星，高度至少差这么多"槽"（1 槽 = 4% 轨道高）——防止并成一坨。 */
    var MIN_HEIGHT_SLOTS = 3;
    /** 能量段起点：第二档的刻度位置（4 档模型 → 1/3）。这一段以前是纯蓝，之后才渐入紫色。 */
    var ENERGY_START = 1 / 3;
    /** 颜色锚点：紫出现在这里（4 档模型 → high 档）。 */
    var ENERGY_END = 2 / 3;

    /** 蓝 → 紫 → 深紫（"第一档到第二档为蓝色，再往右逐渐变紫变深"）。 */
    var COLOR_BLUE = [77, 147, 248];
    var COLOR_VIOLET = [147, 51, 234];
    var COLOR_DEEP = [76, 29, 149];
    /**
     * 数值文字（"Max"）用的亮紫终点。
     * 文字不能像填充那样收到深紫（`COLOR_DEEP` 在深色底上几乎看不见），所以另给一个亮端；
     * 但也不能太亮 —— 实测 `#c084fc` 在**浅色主题**下对比度只有 2.6:1（发虚），
     * 所以取中档紫罗兰 `#8b5cf6`：对白底 ≈4.2:1、对深色底（#1b1c20）≈4.0:1，两种主题都读得清。
     */
    var COLOR_TEXT_VIOLET = [139, 92, 246];

    /* ════════════════════════════ 样式 ════════════════════════════ */

    /*
     * 颜色一律走 DSH 自己的设计令牌（`--dsw-*`），浅色/深色自动跟随。
     * 蓝色强调色用 `--dsw-alias-state-business-primary`（深色下 = deepseek-400 #7aaaff），
     * 回退到 blue-450 #4d93f8 —— 也就是参考图里那条轨道的蓝。
     */
    var FILL_RADIUS = "border-radius:" + KNOB_RADIUS + "px 0 0 " + KNOB_RADIUS + "px";
    var CSS = [
      /* 注入进官方那一行的容器：折行到第二行并铺满整行 */
      ".ces-inline{--ces-accent:var(--dsw-alias-state-business-primary,var(--dsw-static-blue-450,#4d93f8));box-sizing:border-box;flex-basis:100%;width:100%;min-width:0}",
      ".ces-track{position:relative;box-sizing:border-box;height:" + TRACK_HEIGHT + "px;margin-top:2px;border-radius:999px;background:var(--dsw-alias-border-l1,rgba(15,17,21,.08));cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none}",
      ".ces-track:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--ces-accent));outline-offset:2px}",
      ".ces-fill{position:absolute;top:0;bottom:0;left:0;" + FILL_RADIUS + ";pointer-events:none}",
      ".ces-tick{position:absolute;top:50%;width:3px;height:3px;margin:-1.5px 0 0 -1.5px;border-radius:50%;background:rgba(128,128,128,.30);background:color-mix(in srgb,var(--dsw-alias-label-primary,#0f1115) 26%,transparent);pointer-events:none}",
      ".ces-tick[data-on='1']{background:rgba(255,255,255,.5)}",
      /* 旋钮直径 = 轨道高度（"与滑条同宽"）：圆完整地填满管口，不会出现被裁出的平边。 */
      ".ces-knob{position:absolute;top:50%;width:" + KNOB_SIZE + "px;height:" + KNOB_SIZE + "px;margin:" + (-KNOB_RADIUS) + "px 0 0 " + (-KNOB_RADIUS) + "px;border-radius:50%;background:#fff;box-shadow:0 1px 5px rgba(0,0,0,.34),0 0 0 .5px rgba(0,0,0,.06);pointer-events:none}",
      ".ces-error{margin-top:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary,#e5484d)}",
      /* ── 最高档能量层（纯视觉：紫色星云 + 星尘粒子 + 扫光）─────────────────
         强度由 `--ces-energy`(0..1) 一个变量驱动：外层只做 opacity/box-shadow，
         所以"渐入"是浏览器合成的颜色插值，不需要 JS 逐帧改样式。
         关掉时把粒子动画 `animation-play-state: paused`，不让 22 个隐形元素白烧 GPU。 */
      ".ces-inline[data-energy='1'] .ces-track{box-shadow:0 0 calc(var(--ces-energy,0) * 16px) rgba(var(--ces-glow,168,85,247),.5)}",
      ".ces-inline[data-energy='0'] .ces-star,.ces-inline[data-energy='0'] .ces-energy__sweep{animation-play-state:paused}",
      /* 能量层只覆盖**已填充那一段**（宽度与填充相同）：档位右边没到的部分不显示能量条。
         左端从 0 起、宽度由内联样式给（= 到旋钮圆心），所以它跟着旋钮一起长。 */
      ".ces-energy{position:absolute;top:0;bottom:0;left:0;" + FILL_RADIUS + ";overflow:hidden;pointer-events:none;opacity:var(--ces-energy,0);transition:opacity .2s ease;background:linear-gradient(90deg,#3b1178 0%,#6d28d9 30%,#9333ea 62%,#c084fc 100%)}",
      /* 星星单独一层：**不跟着星云淡入**（否则 high 档会被星云的 0.5 透明度压得看不见）。
         几何与星云层相同（贴着已填充段、圆角裁切），透明度由内联样式给。 */
      ".ces-stars{position:absolute;top:0;bottom:0;left:0;" + FILL_RADIUS + ";overflow:hidden;pointer-events:none;transition:opacity .2s ease}",
      /* 星空（**所有出现粒子的档位都用这一套**）：外层是**整轨宽度**的轨道
         （它自己在做 -100% 的连续横穿），内层圆点的亮度/大小由 --ces-b 决定（越亮越大）。
         残影只在两端淡出，而那两端在可视区外，所以看起来粒子"从不消失"。

         ⚠️ 时长与相位**直接内联**写在元素上（见组件的 animationDuration / animationDelay），
         不走 CSS 变量：实测把 `animation-delay:var(--ces-delay)` 写在样式表里时，
         真宿主里负相位不生效 —— 结果是"一打开所有星星挤在起点，十几秒后才靠速度差散开"。
         `--ces-b`（亮度/大小）只是不参与动画计时的普通变量，留着没问题。 */
      ".ces-star{position:absolute;left:0;right:0;height:3px;margin-top:-1.5px;pointer-events:none;animation-name:ces-star-sweep;animation-timing-function:linear;animation-iteration-count:infinite}",
      ".ces-star__dot{position:absolute;left:100%;top:0;width:3px;height:3px;margin-left:-1.5px;border-radius:50%;background:#fff;box-shadow:0 0 4px rgba(255,255,255,.85);opacity:var(--ces-b,1);transform:scale(var(--ces-b,1))}",
      ".ces-star__dot{transition:opacity .14s linear}",
      ".ces-effects{position:absolute;inset:0;pointer-events:none}.ces-far-star{position:absolute;left:0;right:0;height:2px;animation:ces-star-sweep linear infinite}.ces-far-star::after{content:'';position:absolute;left:100%;width:2px;height:2px;border-radius:50%;background:#ded9ff;box-shadow:0 0 2px #dad2ff}",
      ".ces-far-field{position:absolute;inset:0;opacity:calc(.12 + .4 * var(--ces-energy,0))}.ces-meteor{position:absolute;left:0;right:0;height:3px;opacity:0}.ces-meteor::after{content:'';position:absolute;left:100%;width:clamp(14px,10%,32px);height:3px;border-radius:100% 55% 55% 100%;background:linear-gradient(90deg,#fff9ec 5%,#f5caffaa 28%,transparent)}",
      ".ces-burst-plane{position:absolute;inset:0;overflow:hidden;border-radius:inherit;pointer-events:none}.ces-burst{position:absolute;left:var(--ces-live-knob);margin-left:-" + KNOB_RADIUS + "px;top:50%}",
      ".ces-burst i{position:absolute;width:6px;height:6px;margin:-3px;background:radial-gradient(circle,#fffef4 20%,#ffdf99 55%,#ffb961 100%);clip-path:polygon(50% 0,61% 37%,100% 50%,61% 61%,50% 100%,39% 61%,0 50%,39% 37%);opacity:0}.ces-burst i:nth-child(3){width:8px;height:8px;margin:-4px}",
      ".ces-meteor::before{content:'';position:absolute;left:100%;width:4px;height:4px;margin:-.5px 0 0 -1px;border-radius:50%;background:#fff8e9;box-shadow:0 0 4px #ffefda}",
      ".ces-inline[data-twinkle='1'] .ces-glint>.ces-star__dot{animation:ces-glint var(--ces-glint-period,2.5s) ease-in-out var(--ces-glint-delay,0s) infinite}@keyframes ces-glint{0%,68%,100%{scale:1;filter:brightness(.9)}84%{scale:1.45;filter:brightness(1.35) drop-shadow(0 0 2px #fff)}}",
      ".ces-inline[data-energy='0'] .ces-far-star,.ces-inline[data-energy='0'] .ces-glint>.ces-star__dot{animation-play-state:paused}.ces-inline[data-energy='0'] .ces-effects{visibility:hidden}",
      ".ces-inline[data-twinkle='1'] .ces-glint>.ces-star__dot::after{content:'';position:absolute;left:50%;top:50%;width:7px;height:7px;transform:translate(-50%,-50%);background:#fff8ff;clip-path:polygon(50% 0,57% 42%,100% 50%,57% 58%,50% 100%,43% 58%,0 50%,43% 42%);animation:ces-glint-rays var(--ces-glint-period) ease-in-out var(--ces-glint-delay) infinite}@keyframes ces-glint-rays{0%,68%,100%{opacity:0}84%{opacity:.7}}.ces-inline[data-energy='0'] .ces-glint>.ces-star__dot::after{animation-play-state:paused}",
      "@keyframes ces-star-sweep{0%{transform:translate3d(0,0,0);opacity:0}6%{opacity:1}94%{opacity:1}100%{transform:translate3d(-100%,0,0);opacity:0}}",
      ".ces-energy__sweep{position:absolute;inset:0;background:linear-gradient(100deg,transparent 18%,rgba(255,255,255,.30) 50%,transparent 82%);transform:translateX(100%);animation:ces-sweep 2.4s linear infinite}",
      "@keyframes ces-sweep{0%{transform:translateX(100%)}100%{transform:translateX(-100%)}}",
      "body[data-ds-dark-theme] .ces-star__dot{background:#f5f3ff;box-shadow:0 0 5px rgba(216,180,254,.95)}",
      ".ces-inline[data-shape='diamond'] .ces-star__dot{border-radius:0;transform:scale(var(--ces-b,1)) rotate(45deg)}",
      ".ces-inline[data-shape='spark'] .ces-star__dot{width:6px;height:6px;margin:-1.5px 0 0 -3px;border-radius:0;clip-path:polygon(50% 0,62% 38%,100% 50%,62% 62%,50% 100%,38% 62%,0 50%,38% 38%)}",
      ".ces-inline[data-shape='glyph'] .ces-star__dot{width:auto;height:auto;margin:0;top:50%;background:none;box-shadow:none;color:white;font:8px/1 system-ui;white-space:pre;transform:translate(-50%,-50%) scale(var(--ces-b,1))}",
      ".ces-inline[data-shape='glyph'] .ces-star__dot::before{content:attr(data-symbol)}",
      /* 系统要求「减少动态效果」时**放缓**而不是冻住：收起扫光。
         注意：星星的时长**不再**按这个放缓 ✗ —— 1.1.6 起时长固定 2s、速度由 `playbackRate` 缩放，
         所以「简洁动画」只改变回弹手感，**不改变粒子速度** ✓。 */
      "@media (prefers-reduced-motion: reduce){.ces-energy{transition:none}.ces-energy__sweep{display:none}}",
      /* 模型按钮「渐变环」：和滑条填充同一套色 ✓（蓝→紫→深紫），mask 挖空中间只留一圈 ✓
         2026-11-17 用户要求：跟滑条周围一模一样、拖动时渐变 ✓ */
      /* 设置面板（挂在 body 上，样式必须是全局的） */
      /* 模型按钮彩环：围住"模型名 + 推理强度"那个入口按钮的一圈渐变描边 ✓
         （2026-11-17 用户更正：不是对话栏底部 ✗，是围着这个按钮 ✓） */
      /* 「已到达档位的刻度点」：dim = 与未到达同色；hidden = 隐藏 */
      ".ces-inline[data-reached-ticks='dim'] .ces-tick[data-on='1']{background:rgba(128,128,128,.30);background:color-mix(in srgb,var(--dsw-alias-label-primary,#0f1115) 26%,transparent)}",
      ".ces-inline[data-reached-ticks='hidden'] .ces-tick[data-on='1']{display:none}",
    ].join("\n");

    /**
     * 把样式挂进文档。加载器会把它认领为「本插件产出的 style」（HMR 卸载时一并清理）。
     *
     * ⚠️ 已存在时**改写内容**而不是直接返回：升级后旧的 style 标签还留在页面上，
     *    早退会让新样式（粒子形状 / 叠加特效 / 新配色）永远不生效，直到整页刷新。
     */
    function installStyles() {
      try {
        if (typeof document === "undefined" || !document.head) return null;
        var existing = document.querySelector('style[data-plugin-css="' + STYLE_MARKER + '"]');
        if (existing) {
          if (existing.textContent !== CSS) existing.textContent = CSS;
          return existing;
        }
        var style = document.createElement("style");
        style.setAttribute("data-plugin-css", STYLE_MARKER);
        style.textContent = CSS;
        document.head.appendChild(style);
        return style;
      } catch (error) {
        /* 样式失败只影响观感，绝不影响功能 */
        return null;
      }
    }

    /* ════════════════ 设置（schema 驱动，加新设置只需加一行）════════════════ *
     *
     * 目标（用户明确要求）：
     *   1. 四种动画：「简洁动画」(quick)、「完整动画」(full)、「快速动画」(fast)、「平滑吸附」(smooth)
     *   2. **完全不受系统「减少动态效果」影响** —— 四种模式都由插件自己决定
     *   3. 简洁动画 = 我们之前的方案（MOTION_REDUCED 紧参数）
     *   4. 完整动画 = 作者原本的方案（MOTION 松参数）
     *   5. 快速动画 = 复刻 Codex 桌面版（不跟手 + 一档一格 + 约 70~85ms 吸附，见 MOTION_FAST）
     *   6. 平滑吸附 = 2.0.1 新增：指数跟随，越过两档中点后平稳靠向新档位（MOTION_SMOOTH）
     *
     * 外观项（配色 / 粒子形状 / 叠加特效）同样在 SETTINGS_SCHEMA 里声明，
     * 由本插件设置页的「高级设置」渲染 —— 滑条本身不再自带右键面板。
     *
     * 设计要点：
     *   · 所有设置都在 SETTINGS_SCHEMA 里声明；面板按 schema 自动渲染/回填/校验
     *   · 加设置 = 加一行表项；本插件的「高级设置」按 schema 渲染选项，外观项直接进聊天框外观卡片
     *
     * ⚠️ 这些函数会被预览生成器**原样抽取**到另一个作用域，所以模块级变量一律
     *    用 `typeof x === "undefined"` 兜底，绝不裸引用。
     */
    /** 诊断用：本模块被加载了几次、每个组件实例的编号（排查"两个实例互相搅乱拖动状态"）。 */
    var __cesInstanceSeq = 0;
    /** 本份模块加载的身份令牌（每次 load 一份新的）。 */
    var __cesOwnerToken = {};
    /** 本份加载是否"已判定过""是否是 owner"——只判定一次，保证实例的 Hook 数量恒定。 */
    var __cesDecided = false;
    var __cesIsOwner = false;

    /**
     * 档位列表的「抗瞬时为空」缓存（键 = 模型身份 `provider\0model`）。
     *
     * 为什么需要：宿主在**模型切换 / 目录刷新 / 模型版本更新**时会瞬时丢掉
     * `model.reasoning.efforts`。实测（2026-10-17，模型更新到 DeepSeek-V4.1-Flash-1017 之后）：
     *   松手那一刻 `levelCount` 变 0 → `release-abort` → 不写回 →
     *   显示交还旧档位 `eff` → 用户看到"点一下顿一下 / 跳一格"。
     * 档位列表是"同一模型的静态配置"，瞬时空一下不该改变用户意图，所以兜一份缓存。
     * 键不匹配（模型真的换了）就不复用缓存，避免拿旧模型的档位去写新模型。
     */
    var __levelsCacheHit = false;
    /*
     * The slider keeps its own storage key. It deliberately does NOT reuse
     * `dsh-codex-effort-slider`'s: that package may still be installed in the
     * profile, so sharing the key would make both plugins read and overwrite
     * each other's settings.
     *
     * The old key is still read once as a migration source, so an existing user
     * keeps the animation mode they already chose.
     */
    var SETTINGS_KEY = "dsh-model-priority.slider-settings";
    var SETTINGS_LEGACY_KEY = "dsh-codex-effort-slider.settings";
    var SETTINGS_EVENT = "dsh-model-priority:slider-settings";
    /** v5: 形状拆成 baseShape + glyphEnabled（自定义符号可单独开关）。旧值按新 schema 迁移，不丢。 */
    var SETTINGS_VERSION = 5;

    /*
     * The schema is the single source of truth for the slider's own options.
     *
     * Upstream 2.0.1 ships a right-click panel generated from this list. That
     * panel is gone here: this plugin renders the same options inside its own
     * Advanced dialog (see PriorityPanel), so the slider never eats a context
     * menu or a long press. The schema is kept verbatim — minus `composerBar`,
     * the ring around the model button, which this plugin does not draw — so
     * the dialog and the slider agree on one definition.
     *
     * `appearance: true` marks the options the dialog groups under "粒子与配色".
     */
    var SETTINGS_SCHEMA = [
      {
        key: "motion",
        kind: "radio",
        group: "动画效果",
        label: "动画效果",
        default: "full",
        options: [
          { value: "fast", label: "快速动画" },
          { value: "quick", label: "简洁动画" },
          { value: "full", label: "完整动画" },
          { value: "smooth", label: "平滑吸附" },
        ],
      },
      {
        key: "reachedTicks",
        kind: "radio",
        group: "已到达档位的刻度点",
        label: "刻度点",
        default: "hidden",
        options: [
          { value: "highlight", label: "亮白显示" },
          { value: "dim", label: "与未到达同色" },
          { value: "hidden", label: "隐藏" },
        ],
      },
      { key: "startColor", appearance: true, kind: "color", label: "起始色", default: "#4d93f8" },
      { key: "midColor", appearance: true, kind: "color", label: "中段色", default: "#9333ea" },
      { key: "endColor", appearance: true, kind: "color", label: "最高档颜色", default: "#4c1d95" },
      /*
       * 形状分成三层，各管一件事：
       *   · baseShape      —— 卡片上选的那个基础形状（圆点 / 菱形 / 四角星）
       *   · glyphEnabled   —— 高级设置里「自定义符号」是否启用
       *   · particleShape  —— **最终生效**的形状，由前两者算出来（见 shapeFor）
       *
       * 为什么不直接让 particleShape 兼做两件事：那样"关掉自定义"就没有地方
       * 记住用户原本选的基础形状了，只能硬回退到圆点 —— 正是之前那个多余的
       * 「圆点」按钮的由来。
       */
      { key: "baseShape", appearance: true, kind: "radio", label: "粒子形状", group: "粒子形状", default: "dot", options: [
        { value: "dot", label: "圆点" }, { value: "diamond", label: "菱形" },
        { value: "spark", label: "四角星" }
      ] },
      { key: "glyphEnabled", appearance: true, kind: "switch", label: "启用自定义符号", default: false },
      { key: "particleShape", appearance: true, kind: "radio", label: "生效的粒子形状", group: "生效的粒子形状", default: "dot", options: [
        { value: "dot", label: "圆点" }, { value: "diamond", label: "菱形" },
        { value: "spark", label: "四角星" }, { value: "glyph", label: "自定义符号" }
      ] },
      { key: "particleGlyph", appearance: true, kind: "glyph", label: "粒子符号", default: "✦" },
      { key: "effectMeteor", appearance: true, effect: true, kind: "switch", label: "偶发流星", default: false },
      { key: "effectDepth", appearance: true, effect: true, kind: "switch", label: "远景小星", default: false },
      { key: "effectTwinkle", appearance: true, effect: true, kind: "switch", label: "星光微闪", default: false },
      { key: "effectBurst", appearance: true, effect: true, kind: "switch", label: "最高档星尘", default: false },
    ];

    function schemaDefaults() {
      var schema = (typeof SETTINGS_SCHEMA === "undefined") ? [] : SETTINGS_SCHEMA;
      var out = { customPalette: false };
      for (var i = 0; i < schema.length; i += 1) {
        var item = schema[i];
        if (item.default !== undefined) { out[item.key] = item.default; continue; }
        if (item.kind === "radio") out[item.key] = item.options[0].value;
        else if (item.kind === "switch") out[item.key] = true;
        else if (item.kind === "range") out[item.key] = (item.scale || 1);
        else out[item.key] = null;
      }
      return out;
    }

    /** schema 驱动的校验：非法/缺失值回退默认，永远返回完整设置。 */
    function normalizeSettings(raw) {
      var schema = (typeof SETTINGS_SCHEMA === "undefined") ? [] : SETTINGS_SCHEMA;
      var out = schemaDefaults();
      var source = (raw && typeof raw === "object") ? raw : {};
      out.customPalette = source.customPalette === true;
      /*
       * 老数据迁移（schema v4 → v5）：
       *   v4 只有一个 particleShape，可能是 "glyph"。那时"选了自定义符号"
       *   就等于"启用了它"，所以迁移时把 glyph 拆成 baseShape=dot +
       *   glyphEnabled=true，用户看到的形状保持不变。
       */
      if (source.baseShape === undefined) {
        var legacyShape = source.particleShape;
        if (legacyShape === "glyph") {
          out.baseShape = "dot";
          out.glyphEnabled = true;
        } else if (legacyShape === "diamond" || legacyShape === "spark") {
          out.baseShape = legacyShape;
          out.glyphEnabled = false;
        }
      }
      for (var i = 0; i < schema.length; i += 1) {
        var item = schema[i];
        var value = source[item.key];
        if (value === undefined) continue;
        if (item.kind === "radio") {
          for (var j = 0; j < item.options.length; j += 1) {
            if (item.options[j].value === value) { out[item.key] = value; break; }
          }
        } else if (item.kind === "switch") {
          if (typeof value === "boolean") out[item.key] = value;
        } else if (item.kind === "color") {
          if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) out[item.key] = value.toLowerCase();
        } else if (item.kind === "glyph") {
          if (typeof value === "string" && value.trim()) {
            var symbol = value.trim().slice(0, 32);
            out[item.key] = typeof Intl.Segmenter === "function"
              ? new Intl.Segmenter().segment(symbol)[Symbol.iterator]().next().value.segment
              : Array.from(symbol)[0];
          }
        } else if (item.kind === "range") {
          var n = typeof value === "number" ? value : parseFloat(value);
          var scale = item.scale || 1;
          if (isFinite(n)) {
            var lo = item.min / scale, hi = item.max / scale;
            out[item.key] = n < lo ? lo : (n > hi ? hi : n);
          }
        }
      }
      // 最终形状永远由 baseShape + glyphEnabled 算出来，存进去只为可读与兼容。
      out.particleShape = shapeFor(out);
      return out;
    }

    var settingsCache = null;

    function settingsKey() { return (typeof SETTINGS_KEY === "undefined") ? "dsh-model-priority.slider-settings" : SETTINGS_KEY; }
    function legacySettingsKey() { return (typeof SETTINGS_LEGACY_KEY === "undefined") ? null : SETTINGS_LEGACY_KEY; }
    function settingsEventName() { return (typeof SETTINGS_EVENT === "undefined") ? "dsh-model-priority:slider-settings" : SETTINGS_EVENT; }
    function cacheGet() { return (typeof settingsCache === "undefined") ? null : settingsCache; }
    function cacheSet(value) { if (typeof settingsCache !== "undefined") settingsCache = value; }

    function readSettings() {
      var cached = cacheGet();
      if (cached !== null) return cached;
      var raw = null;
      try {
        if (typeof localStorage !== "undefined" && localStorage) raw = localStorage.getItem(settingsKey());
      } catch (error) { /* 读不到用默认 */ }
      var parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch (error) { parsed = null; }
      /*
       * One-time migration: a user upgrading from the package this slider came
       * from already picked a motion mode under the old key. Read it only when
       * this plugin has no settings of its own yet, so a deliberate reset here
       * is never undone by the old value.
       */
      if (parsed === null) {
        var legacyKey = legacySettingsKey();
        if (typeof legacyKey === "string" && legacyKey.length > 0) {
          try {
            var legacyRaw = typeof localStorage !== "undefined" && localStorage ? localStorage.getItem(legacyKey) : null;
            if (legacyRaw) parsed = JSON.parse(legacyRaw);
          } catch (error) { parsed = null; }
        }
      }
      var expected = (typeof SETTINGS_VERSION === "undefined") ? 5 : SETTINGS_VERSION;
      // 版本不符 → **不丢弃值**，只按当前 schema 规范化（保留仍合法的项）并盖上版本号。
      var out = normalizeSettings(parsed);
      out.v = expected;
      if (parsed && typeof parsed === "object" && parsed.v !== expected) {
        try {
          if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem(settingsKey(), JSON.stringify(out));
        } catch (error) { /* 写盘失败也无妨：值已保住 */ }
      }
      cacheSet(out);
      return out;
    }

    function writeSettings(patch) {
      var cur = readSettings();
      var merged = {};
      for (var k in cur) if (Object.prototype.hasOwnProperty.call(cur, k)) merged[k] = cur[k];
      if (patch && typeof patch === "object") {
        for (var k2 in patch) if (Object.prototype.hasOwnProperty.call(patch, k2)) merged[k2] = patch[k2];
        if (patch.customPalette === undefined && (patch.startColor || patch.midColor || patch.endColor)) merged.customPalette = true;
      }
      var next = normalizeSettings(merged);
      next.v = (typeof SETTINGS_VERSION === "undefined") ? 5 : SETTINGS_VERSION;
      cacheSet(next);
      try {
        if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem(settingsKey(), JSON.stringify(next));
      } catch (error) { /* 存不下只影响"下次还记不记得" */ }
      try {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
          window.dispatchEvent(new CustomEvent(settingsEventName(), { detail: next }));
        }
      } catch (error) { /* 广播失败无妨 */ }
      return next;
    }

    /**
     * 最终生效的粒子形状 —— **唯一**的推导点。
     *
     *   glyphEnabled 为真且符号非空  →  'glyph'
     *   否则                        →  baseShape（圆点 / 菱形 / 四角星）
     *
     * 关掉「启用自定义符号」时，形状自动回到用户在卡片上选的那个基础形状，
     * 而不是硬回退到圆点 —— 这是这两项拆开存的全部意义。
     *
     * `particleShape` 字段仍然保留并同步写入，只为两件事：
     *   ① 老版本存下来的值能读出来（迁移成 baseShape / glyphEnabled）；
     *   ② 离线测试和 `data-shape` 能直接读到生效值。
     */
    function shapeFor(settings) {
      var s = settings && typeof settings === "object" ? settings : {};
      var glyph = typeof s.particleGlyph === "string" ? s.particleGlyph.trim() : "";
      if (s.glyphEnabled === true && glyph.length > 0) return "glyph";
      var base = s.baseShape;
      if (base === "diamond" || base === "spark" || base === "dot") return base;
      // 没有 baseShape（老数据）时，从 particleShape 里取一个基础形状。
      var legacy = s.particleShape;
      if (legacy === "diamond" || legacy === "spark") return legacy;
      return "dot";
    }

    /** 当前动画模式：'quick' 简洁 / 'full' 完整 / 'fast' 快速（Codex 手感）/ 'smooth' 平滑吸附。**与系统设置无关**。 */
    function motionMode() {
      var mode = readSettings().motion;
      return mode === "quick" || mode === "fast" || mode === "smooth" ? mode : "full";
    }

    /** 当前模式对应的运动参数组（不读取任何系统偏好）。 */
    function motionParamsForMode() {
      var mode = motionMode();
      if (mode === "quick") return MOTION_REDUCED;
      if (mode === "fast") return MOTION_FAST;
      if (mode === "smooth") return MOTION_SMOOTH;
      return MOTION;
    }

    /* ───────────── 诊断记录（排查"松手抽搐"这类真机时序问题）───────────── *
     * 把每一帧的"显示值 / 已生效档位 / 草稿"记下来，复现后一键复制，
     * 就能直接看到**到底是哪一帧、哪个值跳了**。
     *
     * ⚠️ 默认关闭：这段记录以前是无条件执行的，而组件每帧渲染都会写一条 ——
     *    拖动时等于 60 个对象/秒，却没有任何读取方，纯烧 CPU 和内存。
     *    现在改成**显式开启**，并配一个读取入口（控制台里 `__dmpTrace.dump()`）：
     *    要排查时先 `__dmpTrace.enable()`，复现后 dump，能力一点没少，平时零开销。
     */
    var traceBuf = [];
    var traceEnabled = false;

    function tracePush(entry) {
      if (traceEnabled !== true) return;
      try {
        traceBuf.push(entry);
        if (traceBuf.length > 400) traceBuf.splice(0, traceBuf.length - 400);
      } catch (error) { /* 诊断失败绝不影响功能 */ }
    }
    function traceClear() {
      try { traceBuf.length = 0; } catch (error) { /* 忽略 */ }
    }
    /** 生成可直接粘贴的诊断文本：突出"单帧跳变"与"松手事件"。 */
    function dumpTrace() {
      try {
        var buf = traceBuf.slice();
        if (buf.length === 0) return "（还没有记录：请先 __dmpTrace.enable()，在滑条上拖动/松手几次，再调用 dump）";
        var samples = buf.filter(function (e) { return e && e.k === "s"; });
        var jumps = [];
        for (var i = 1; i < samples.length; i += 1) {
          var d = Math.abs((samples[i].shown || 0) - (samples[i - 1].shown || 0));
          if (d > 0.02) jumps.push({ at: i, d: Math.round(d * 1000) / 10, from: samples[i - 1], to: samples[i] });
        }
        jumps.sort(function (a, b) { return b.d - a.d; });
        var lines = [];
        lines.push("=== 滑条诊断 " + new Date().toISOString() + " ===");
        lines.push("记录 " + buf.length + " 条（采样 " + samples.length + "）");
        lines.push("动画模式 = " + readSettings().motion);
        lines.push("单帧跳变(>2%) 次数: " + jumps.length);
        for (var j = 0; j < Math.min(8, jumps.length); j += 1) {
          var x = jumps[j];
          lines.push("  跳 " + x.d + "%  " + JSON.stringify({ from: x.from, to: x.to }));
        }
        var rel = buf.filter(function (e) { return e && e.k === "release"; });
        lines.push("松手事件 " + rel.length + " 次，最后 3 次:");
        for (var r = Math.max(0, rel.length - 3); r < rel.length; r += 1) lines.push("  " + JSON.stringify(rel[r]));
        // 事件计数：一眼看出 endDrag / settle-clear / release 各发生了几次
        var evCounts = {};
        for (var ci = 0; ci < buf.length; ci += 1) { var kk = buf[ci] && buf[ci].k; if (kk) evCounts[kk] = (evCounts[kk] || 0) + 1; }
        lines.push("事件计数: " + JSON.stringify(evCounts));
        lines.push("--- 最后 120 条原始记录 ---");
        var tail = buf.slice(-120);
        for (var k = 0; k < tail.length; k += 1) lines.push(JSON.stringify(tail[k]));
        return lines.join("\n");
      } catch (error) {
        return "诊断生成失败: " + String(error && error.message ? error.message : error);
      }
    }

    /** 诊断开关与读取入口：排查时才开，平时完全不产生记录。 */
    if (typeof window !== "undefined") {
      try {
        window.__dmpTrace = {
          enable: function () { traceEnabled = true; return "trace on"; },
          disable: function () { traceEnabled = false; return "trace off"; },
          clear: function () { traceBuf.length = 0; return "cleared"; },
          /** 返回 JSON 文本，直接复制给排查用。 */
          dump: function () { try { return JSON.stringify(traceBuf); } catch (error) { return "[]"; } },
          report: function () { return dumpTrace(); },
          get: function () { return traceBuf.slice(); },
        };
      } catch (error) { /* 全局被占用就算了，功能不受影响 */ }
    }

    /* ════════════════════════ 纯函数（可离线单测）════════════════════════ */

    var EMPTY_SNAPSHOT = Object.freeze({
      current: null,
      groups: [],
      failures: [],
      status: "idle",
      pending: null,
      error: null,
      retainedEffort: undefined,
    });

    /** 在目录快照里找到当前模型条目（groups[].models[]）。 */
    function modelOf(state) {
      var current = state && state.current;
      if (!current || typeof current.provider !== "string" || typeof current.model !== "string") return null;
      var groups = state && Array.isArray(state.groups) ? state.groups : [];
      for (var i = 0; i < groups.length; i += 1) {
        var group = groups[i];
        if (!group || group.id !== current.provider) continue;
        var models = Array.isArray(group.models) ? group.models : [];
        for (var j = 0; j < models.length; j += 1) {
          if (models[j] && models[j].id === current.model) return models[j];
        }
      }
      return null;
    }

    /** 当前模型真实可用的档位列表（官方 id + 官方显示名，按目录顺序）。 */
    function levelsOf(state) {
      var model = modelOf(state);
      var efforts = model && model.reasoning && Array.isArray(model.reasoning.efforts) ? model.reasoning.efforts : [];
      var out = [];
      for (var i = 0; i < efforts.length; i += 1) {
        var effort = efforts[i];
        if (!effort || typeof effort.id !== "string" || effort.id.length === 0) continue;
        out.push({
          id: effort.id,
          name: typeof effort.name === "string" && effort.name.length > 0 ? effort.name : effort.id,
        });
      }
      return out;
    }

    /**
     * 解析"本次渲染真正可用的档位列表"：
     *   活列表非空 → 更新缓存并返回它；
     *   活列表为空 → 若缓存属于同一模型（或身份未知），用缓存兜底；否则返回空。
     * 纯函数 + 显式传入缓存，便于单测（见 test/client.test.mjs 第 49 节）。
     */
    function resolveLevels(liveLevels, liveKey, cache) {
      if (liveLevels.length > 0) {
        cache.key = liveKey;
        cache.levels = liveLevels;
        return liveLevels;
      }
      var sameModel = liveKey === null || cache.key === null || liveKey === cache.key;
      if (cache.levels.length > 0 && sameModel) return cache.levels;
      return liveLevels;
    }

    /**
     * 当前**生效**的档位 id：显式设置优先；没设置过就是模型的默认档
     * （与官方 `syncInputs()` 的 `effort = intended.reasoningEffort ?? reasoning.defaultEffort` 同款）。
     */
    function effectiveEffortId(state) {
      var current = state && state.current;
      if (current && typeof current.reasoningEffort === "string" && current.reasoningEffort.length > 0) {
        return current.reasoningEffort;
      }
      var model = modelOf(state);
      var fallback = model && model.reasoning && model.reasoning.defaultEffort;
      return typeof fallback === "string" && fallback.length > 0 ? fallback : null;
    }

    function isAutoLevel(level) {
      return level.id.trim().toLowerCase() === "auto" || level.name.trim().toLowerCase() === "auto";
    }

    function indexOfLevel(levels, id) {
      if (typeof id !== "string") return -1;
      for (var i = 0; i < levels.length; i += 1) if (levels[i].id === id) return i;
      return -1;
    }

    function clamp01(value) {
      if (!(value > 0)) return 0; // 同时挡住 NaN
      return value > 1 ? 1 : value;
    }

    /** 百分比 → 最近档位下标（滑条连续，档位离散，所以必须吸附）。 */
    function indexFromPct(pct, count) {
      if (count <= 1) return 0;
      return Math.max(0, Math.min(count - 1, Math.round(clamp01(pct) * (count - 1))));
    }

    /** 档位下标 → 该档位在轨道上的百分比（刻度点与旋钮永远对齐）。 */
    function pctFromIndex(index, count) {
      // ⚠️ 只有一档时**直接拉满**（issue #7）：那一档就是"最大"，不是"最左/off"。
      //    count === 0（档位还没就绪）仍返回 0 —— 否则空列表会把旋钮甩到最右。
      if (count <= 0) return 0;
      if (count === 1) return 1;
      var safe = Math.max(0, Math.min(count - 1, index));
      return safe / (count - 1);
    }

    /** 「一档一格」的判定阈值：向前只越过 1/3 档距，向后要退回 2/3（滞回，防抖）。 */
    var DETENT_THIRD = 1 / 3;

    /**
     * 快速动画（Codex 手感）的档位判定（纯函数，便于单测）：
     *   pos   —— 指针在「档位坐标」上的连续位置，0 … count-1（不是百分比）
     *   cur   —— 当前停在第几格
     *   count —— 档位数
     * 规则：pos ≥ cur + 1/3 才向上（拖得快可一次跨多格）；pos ≤ cur − 2/3 才向下；否则不动。
     */
    function detentTargetIndex(pos, cur, count, third) {
      if (count <= 1) return 0;
      var th = (typeof third === "number" && third > 0 && third < 0.5) ? third : 1 / 3;
      var lo = Math.max(0, Math.min(count - 1, typeof cur === "number" ? cur : 0));
      var p = Math.max(0, Math.min(count - 1, pos));
      if (p >= lo + th) return Math.min(count - 1, Math.max(lo + 1, Math.round(p)));
      if (p <= lo - (1 - th)) return Math.max(0, Math.min(lo - 1, Math.round(p)));
      return lo;
    }

    /* ══════════════ 连续运动引擎（刹车预测 + 速度跟踪）══════════════
     *
     * 核心不变量：**目标可以突变，运动状态（位置 x / 速度 v / 加速度 a）不可以。**
     * 用户操作（按下 / 拖动 / 松手 / 键盘）只改 `m.target`，**绝不碰 x / v / a**。
     *
     * 早先几版都在"时长 + 缓动曲线"里打转（200ms ease-in-out → 80ms ease-out →
     * 追赶窗口），怎么调都不对。根因是：CSS transition 在目标变化时**必然重播
     * 一条固定曲线**，做不到"只换目标、不换运动状态"，于是永远在"取消旧动画 →
     * 播新动画"之间切换，视觉上就是"本来在减速突然又开始加速"的割裂感。
     *
     * ── 运动律：两步 ──
     *
     *   第 1 步：**由位置误差算出"期望速度"**（两个映射取小）
     *       v期望 = sign(e) · min( K·|e| , √(2·A·|e|) , vmax )
     *
     *   第 2 步：**由速度差算出加速度**（连续跟踪，不是 bang-bang）
     *       a = clamp(k · (v期望 − v), ±amax)
     *       v = clamp(v + a·dt, ±vmax);   x = x + v·dt
     *
     * ⚠️ **必须同时有那两项，只留刹车曲线会抖振**（实测定论，别重犯）：
     *   `√(2A|e|)` 是 **bang-bang 的切换曲线**，含义是"在**恒力 A 减速**下还能
     *   刹停的速度上限"，它和 `a = ±A` 是**一对**。一旦力律换成连续的
     *   `a = k(v期望 − v)`，就丢掉了"力恒定为 A"这个前提：
     *     · v期望 自身随 e→0 而下降，v 永远追不上一条持续下降的曲线
     *     · 到目标时仍有残速 → 冲过去 → e 变号 → v期望 反向 → 又冲回来
     *   实测只留 `√(2Ae)` 当速度目标：目标 0.5 时 **v 符号翻转 973 次、永不收敛**。
     *
     *   所以 `K·|e|` 才是**为连续力律设计的**位置→速度映射；`√(2A|e|)` 降级为
     *   **上限**（"别快过刹得住的速度"）。两者取小后实测零抖振、全部精确落点。
     *
     * ── 参数（四个旋钮）──
     *   K    = 位置→速度映射增益（1/s）。决定"离目标多远时想跑多快"。
     *   A    = 刹车斜率，只作速度上限。同时决定反向滑行距离 ≈ v²/(2A)。
     *   k    = 速度跟踪增益（1/s）。越大越接近 bang-bang（力陡），越小越柔和。
     *   vmax = 速度上限。
     *
     * 实测标定（真实事件率 125Hz + 帧 60Hz，行程 = 1.0）—— K=20 A=120 k=40 vmax=6：
     *
     *     指标                        本版      弹簧阻尼版   纯 bang-bang
     *     小幅动 10px 后的"弹"        0.28px    7.11px      0.00px
     *     召唤到 1%                   ~200ms    333ms       217ms
     *     过冲（各距离）              ≤0.2px    0.00px      0.00px
     *     各距离精确落点              全部 ✓    全部 ✓      全部 ✓
     *     抖振（v 符号翻转）          0         0           需要 16 子步抑制
     *
     * ⚠️ 两个实测确认"别加"的东西：
     *   1) **不要加加加速度(jmax)限幅**：会拖慢力对"预测切换时机"的响应，
     *      反而把弹从小到大（在 bang-bang 版上实测 0.32 → 1.40px）。
     *   2) **不要加指针速度前馈**：本律只看 x 与 v；叠前馈会把拖动领先放大
     *      （在 bang-bang 版上实测 1.0 → 4.6px）。
     *
     * ⚠️ 边界处理：位置夹住时必须同时把朝外的速度停住，否则会在端点"顶住"抖动。
     */
    var MOTION = {
      K: 20,       // 位置→速度映射增益（1/s）
      A: 120,      // 刹车斜率（pct/s²）：只作速度上限；反向滑行 ≈ v²/(2A)
      k: 40,       // 速度跟踪增益（1/s）
      amax: 240,   // 加速度上限（pct/s²，安全阀）
      vmax: 6,     // 速度上限（pct/s）
      epsX: 0.0015, // 到位判定：位置误差阈值
      epsV: 0.02,   // 到位判定：速度阈值
    };
    /** 「简洁动画」：比完整更干脆，但**必须稳定**（见下方警告）。 */
    var MOTION_REDUCED = {
      K: 40, A: 300, k: 40, amax: 200, vmax: 7,
      epsX: 0.0015, epsV: 0.02,
    };
    /* ⚠️⚠️ 参数稳定性硬约束（issue #12 的真因，别再犯）：
     *
     *   旧参数 { K:120, A:600, k:200, amax:1200, vmax:20 } 会**自激振荡** ✗：
     *   `amax × 每帧时长 = 1200 ÷ 60 = 20`，**正好等于 vmax** →
     *   速度能在一帧内从 +20 翻到 -20 → 位置每帧摆动 ±20/60 = **±0.333** ✗
     *   → 实测就是 issue #12 里"33.6% 前后跳、215 次单帧跳变" ✓（eff 却恒为 0.5 ✗）。
     *
     *   判据：**`amax × (1/60) ≤ 0.5 × vmax`**（60fps 下速度一帧最多变半档），
     *   否则控制器退化成 bang-bang（全速正反打），小幅调整也会抖。
     *   下面三组都满足：
     *     MOTION        amax 240 / 60 = 4    ≤ 0.5 × 6  = 3   ≈ 临界（够用）
     *     MOTION_REDUCED amax 200 / 60 = 3.3 ≤ 0.5 × 7  = 3.5 ✓
     *     MOTION_FAST   amax 300 / 60 = 5    ≤ 0.5 × 10 = 5   ✓
     */
    /**
     * 「快速动画」(fast) —— 复刻 Codex 桌面版的手感（2026-10-17 从 60fps 录屏逐帧量得）：
     *   · **不跟手**：旋钮停在档位格上，不随指针连续移动（见 moveTo 的 fast 分支）；
     *   · 越过「当前格 + 1/3」才切下一格、越过「当前格 − 2/3」才回上一格（滞回，见 detentTargetIndex）；
     *   · 吸附**很快**：实测半条轨道约 67ms（≈4 帧 @60fps）；
     *   · **无回弹**：落点后只留极小残差（视频实测 ≈±1%）。
     * 参数是手算+测试校出来的：vmax 10 / A 500 的刹车距离刚好覆盖，k·amax 让速度一帧最多变 5，
     * 所以小幅移动（0.2→1/3）3 帧到位、半条轨道 4~5 帧到位，**都不过冲**。
     * ⚠️ 别再把 amax/k 调大：a·dt 会接近 vmax，变成 bang-bang → 小幅移动会来回振荡（实测过）。
     */
    var MOTION_SMOOTH = { followRate: 19, epsX: 0.0004, epsV: 0.01 };
    var MOTION_FAST = {
      K: 60, A: 500, k: 60, amax: 300, vmax: 10,
      epsX: 0.0015, epsV: 0.02,
    };
    /** 松手落点外推时长（秒）：带着动量滑向它正要去的档位（"快滑跳过中间点"）。
     *  实测：这是指针速度的**连续函数**（v→0 时外推量→0），所以**不需要任何门槛**；
     *  1489 组样本中外推改变落点时 100% 顺着运动方向。速度抖动用 EMA 平滑即可。 */
    /** 松手外推时长（秒）。
     *  ⚠️ 实测诊断结论（两份 trace）：**任何非零外推都可能把落点推到另一档** ——
     *    指针可以停在档位区间内的任何位置（例如 31.3% 属于档位 1），
     *    而 0.04s × 最大指针速度(6/s) = 0.24，远大于"到区间边界的距离"，
     *    于是 releaseIndexFor 落到**档位 0**：滑条滑到 0% 后再跳回本体的 33.3% = 抽搐。
     *    预览页手感好，正是因为它的 vPtr 基本为 0（= 不外推）。
     *    故置 0（灵敏度关闭）；要重新启用惯性，必须先解决"外推不得跨档"。 */
    var RELEASE_PROJECT_S = 0;
    /** 指针速度 EMA 系数：防抖（松手瞬间鼠标微抖会让 vPtr 跳变）。非门槛。 */
    var POINTER_SPEED_EMA = 0.4;
    /**
     * 指针速度的"保鲜期"（秒）：超过这段时间没有新的 pointermove，就认为指针已停。
     * 2 帧 ≈ 33ms —— 足够容忍 60Hz 的 pointermove 间隔，又能及时判定"停住"。
     */
    var POINTER_STALE_S = 2 / 60;
    /** 指针速度陈旧后的衰减时间常数（秒）。30ms 实测：停住后偏移从 13.33% 降到 0.08%。 */
    var POINTER_SPEED_TAU = 0.03;
    /** 单帧 dt 上限（秒）：切标签/卡顿后回来时不要一帧跳一大段。 */
    var MAX_FRAME_DT = 0.05;

    function clampAbs(value, limit) {
      if (value > limit) return limit;
      return value < -limit ? -limit : value;
    }

    /**
     * 运动引擎单步演化（纯函数，原地修改 m，返回 m）。
     * 抽成纯函数是为了让测试能**注入固定 dt 精确断言**（零过冲/精确落点/收敛），
     * 不依赖真实时钟。
     *
     * @param m  { x, v, a, target } —— a 只是"本帧算出的加速度"，便于断言与调试
     * @param dt 秒
     * @param p  参数组（MOTION / MOTION_REDUCED）
     */
    function motionStep(m, dt, p) {
      if (p.followRate) {
        m.x += (m.target - m.x) * (1 - Math.exp(-p.followRate * dt));
        m.v = m.a = 0;
        if (motionSettled(m, p)) m.x = m.target;
        return m;
      }
      // 1) 由**位置误差**算出「期望速度」——两个映射取小：
      //    · K·|e|        ：线性"位置→速度"映射，**这是为连续力律设计的**
      //    · √(2·A·|e|)   ：刹车预测上限（"以当前距离最多还能多快"）
      //    · vmax         ：硬上限
      var e = m.target - m.x;
      var vAbs = p.K * Math.abs(e);
      var brake = Math.sqrt(2 * p.A * Math.abs(e));
      if (brake < vAbs) vAbs = brake;
      if (vAbs > p.vmax) vAbs = p.vmax;
      var vDesired = e > 0 ? vAbs : (e < 0 ? -vAbs : 0);
      // 2) 由**速度差**算出加速度（连续跟踪）
      m.a = clampAbs(p.k * (vDesired - m.v), p.amax);
      // 3) 积分
      m.v = clampAbs(m.v + m.a * dt, p.vmax);
      // 3b) **防过冲**（issue #12 的另一半）：这一帧按速度要走出的位移如果已经 ≥ 剩余距离，
      //     说明目标就在这一帧之内 —— 直接精确落在目标上。
      //     否则帧量化会让人冲到目标外侧再弹回来（实测快速档回弹 3.33%，视频里只有 ±1%）。
      if (e !== 0 && Math.abs(m.v * dt) >= Math.abs(e)) {
        m.x = m.target;
        m.v = 0;
        m.a = 0;
        return m;
      }
      var xRaw = m.x + m.v * dt;
      var xClamped = xRaw < 0 ? 0 : (xRaw > 1 ? 1 : xRaw);
      // 4) 边界：位置夹住时**必须同时停住朝外的速度**，否则会在端点顶住抖动
      if (xClamped !== xRaw && ((xClamped === 0 && m.v < 0) || (xClamped === 1 && m.v > 0))) {
        m.v = 0;
        m.a = 0;
      }
      m.x = xClamped;
      // 5) 收口：到位时对齐目标（消除浮点残差，否则帧循环会为 1e-6 一直转）
      if (motionSettled(m, p)) { m.x = m.target; m.v = 0; m.a = 0; }
      return m;
    }

    /** 是否已到位（位置与速度都足够小）→ 可以停掉帧循环，不空转。 */
    function motionSettled(m, p) {
      return Math.abs(m.target - m.x) < p.epsX && Math.abs(m.v) < p.epsV;
    }

    /**
     * 指针速度的**陈旧衰减**（纯函数）。
     *
     * 为什么还需要它：`vPtr` 只在 `pointermove` 里更新，而**指针停下后不再有事件** ——
     * 它会永久冻结在最后一个速度值上。`vPtr` 现在**不参与运动演化**
     * （本版运动律只看 x 与 v，没有前馈项），但**松手落点外推**仍在用它：
     *
     *     落点 = 松手位置 + vPtr × 0.08s
     *
     * 若 vPtr 陈旧，指针明明已经停住，松手却会按旧速度多推一段（实测残留 vPtr=2
     * 会多推 16% 行程、vPtr=3 多推 24%）—— 4 档模型间距 33%，足以**落错档**。
     *
     * 修法：距上次 pointermove 超过 `staleS` 后按 `tau` 指数衰减到 0。
     *
     * ⚠️ 历史：在更早的"弹簧阻尼 + 前馈"版里，陈旧的 vPtr 危害**大得多** ——
     * 前馈项 `2ζω(vPtr − v)` 会变成一个**恒定的力**，把滑块永久推到鼠标一侧
     * （实测停在右侧 13.33%），而且让到位判定永不成立、帧循环空转烧 CPU
     * （实测 2 万帧仍未收敛）。本版运动律不含前馈项，那一整类问题从机理上消失。
     *
     * @param vPtr    上次算出的指针速度
     * @param sinceS  距上次 pointermove 的秒数
     */
    function decayPointerSpeed(vPtr, sinceS, staleS, tau) {
      if (!(sinceS > staleS)) return vPtr;
      return vPtr * Math.exp(-(sinceS - staleS) / tau);
    }

    /**
     * 松手落点：目标位置 + 指针速度 × 外推时长 → 最近档位。
     * 无门槛 —— 外推量随速度连续趋于 0，慢拖天然不受影响。
     */
    function releaseIndexFor(targetPct, vPtr, count) {
      return indexFromPct(clamp01(targetPct + vPtr * RELEASE_PROJECT_S), count);
    }

    /** rAF 适配：真机走 requestAnimationFrame；测试台/无 rAF 环境降级到 setTimeout。
     *  ⚠️ 降级**必须用裸 setTimeout**：实测测试台的 window 桩里没有 setTimeout
     *  （写 window.setTimeout 会 TypeError）；也不能写裸 requestAnimationFrame
     *  （Node 没有这个全局，直接 ReferenceError 让整包挂掉）。 */
    function scheduleFrame(cb) {
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        return { raf: true, id: window.requestAnimationFrame(cb) };
      }
      return { raf: false, id: setTimeout(function () { cb(nowMs()); }, 16) };
    }
    function cancelFrame(handle) {
      if (!handle) return;
      if (handle.raf) {
        if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(handle.id);
        }
      } else {
        clearTimeout(handle.id);
      }
    }
    /** 单调时钟（performance.now 在真机与测试台都可用；退回 Date.now）。 */
    function nowMs() {
      return (typeof performance !== "undefined" && typeof performance.now === "function")
        ? performance.now() : Date.now();
    }

    function errorText(error) {
      if (error === null || error === undefined) return "档位切换失败";
      if (typeof error === "string") return error;
      if (typeof error.message === "string" && error.message.length > 0) return error.message;
      if (typeof error.code === "string" && error.code.length > 0) return error.code;
      return String(error);
    }

    /* ─────────────────── 最高档能量层：参数与强度曲线 ─────────────────── */

    /**
     * 星尘粒子（星星）：**全部由下标算出，不用随机数** —— 每次渲染完全一致、可离线断言。
     *
     * 形态 = 3px 圆点；运动 = 横穿整条轨道（右 → 左），**不消失**、没有上下飘动。
     *
     * 高度与相位**必须用两条互不相关的分配**：
     *   · 相位 = 黄金比低差异序列（任意前缀都铺得开，拖动时逐渐加星也不会挤）；
     *   · 高度 = **随机排列**的等距槽位（哈希排序，确定性），并与相位排名解耦。
     * 早期版本这两者取自同一个数 `frac((i+1)×φ)`，结果"越靠右的星越高"，22 颗排成
     * 一条斜线（用户实测反馈"太规整，再随机一点"；相关系数实测 0.999）。
     * 再挑一个满足最小间隔的盐值：**相位相邻**（会在轨道上一直并排走）的两颗
     * 高度至少差 `MIN_HEIGHT_SLOTS` 槽，避免并成一坨。
     */
    var PARTICLES = (function buildParticles() {
      var count = 22;
      var out = [];
      var i;
      for (i = 0; i < count; i += 1) {
        out.push({ y: 0, phase: (i + 1) * GOLDEN_RATIO % 1 });
      }
      // 相位排名：黄金比序列里排名相邻 = 在轨道上位置相邻
      var byPhase = [];
      for (i = 0; i < count; i += 1) byPhase.push(i);
      byPhase.sort(function (a, b) {
        return out[a].phase - out[b].phase;
      });
      // 高度槽：找一个满足"相位相邻至少差 MIN_HEIGHT_SLOTS 槽"的确定性随机排列
      var slots = null;
      for (var salt = 71; salt < 4000 && slots === null; salt += 1) {
        var candidate = [];
        for (i = 0; i < count; i += 1) candidate.push(i);
        candidate.sort(function (a, b) {
          var ha = starHash01(a, salt);
          var hb = starHash01(b, salt);
          return ha === hb ? a - b : ha - hb;
        });
        var ok = true;
        for (var k = 1; k < count && ok; k += 1) {
          if (Math.abs(candidate[k] - candidate[k - 1]) < MIN_HEIGHT_SLOTS) ok = false;
        }
        if (ok) slots = candidate;
      }
      if (slots === null) {
        // 兜底：步长 5 与 22 互质 → 一定是排列，且相邻槽恒差 5（≥ MIN_HEIGHT_SLOTS）
        slots = [];
        for (i = 0; i < count; i += 1) slots.push(i * 5 % count);
      }
      for (var rank = 0; rank < count; rank += 1) {
        out[byPhase[rank]].y = 8 + (slots[rank] / (count - 1)) * 84;
      }
      return out;
    })();

    /* 颜色常量与 ENERGY_* 都声明在文件上部的「尺寸与速率常量」块里（供 CSS 插值用），
       这里只放纯函数 —— 不要再重复声明，否则会出现"改一处漏一处"的双份真相。 */

    function mixColor(from, to, t) {
      var k = clamp01(t);
      return [
        Math.round(from[0] + (to[0] - from[0]) * k),
        Math.round(from[1] + (to[1] - from[1]) * k),
        Math.round(from[2] + (to[2] - from[2]) * k),
      ];
    }

    function rgbOf(color) {
      return "rgb(" + color[0] + "," + color[1] + "," + color[2] + ")";
    }

    /** 位置 → 填充色（当前点的颜色，也就是渐变右端的颜色）。 */
    function paletteFor(settings) {
      if (!settings.customPalette && settings.startColor === "#4d93f8" && settings.midColor === "#9333ea" && settings.endColor === "#4c1d95") return null;
      function channels(hex) { return [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16); }); }
      return { start: channels(settings.startColor), mid: channels(settings.midColor), end: channels(settings.endColor) };
    }

    function fillChannelsFor(pct, palette) {
      var t = clamp01(pct);
      var start = palette ? palette.start : COLOR_BLUE;
      var mid = palette ? palette.mid : COLOR_VIOLET;
      var end = palette ? palette.end : COLOR_DEEP;
      if (t <= ENERGY_START) return start;
      if (t <= ENERGY_END) return mixColor(start, mid, (t - ENERGY_START) / (ENERGY_END - ENERGY_START));
      return mixColor(mid, end, (t - ENERGY_END) / (1 - ENERGY_END));
    }

    function fillColorFor(pct, palette) {
      return rgbOf(fillChannelsFor(pct, palette));
    }

    /**
     * 位置 → 填充层的背景：**左端恒为蓝，右端（旋钮处）是当前位置的颜色**。
     * 于是 high 档自然呈现"左蓝右紫"的渐变，越往右右端越深。
     */
    function fillBackgroundFor(pct, palette) {
      return "linear-gradient(90deg, " + rgbOf(palette ? palette.start : COLOR_BLUE) + ", " + fillColorFor(pct, palette) + ")";
    }

    /**
     * 位置 → **官方那一行数值文字**（"Max"）的颜色。
     *
     * 与能量同源：蓝 → 紫罗兰，越往右越紫（用户要求"Max 的字体颜色能不能改变"）。
     * 刻意**不跟填充末尾的深紫走** —— `COLOR_DEEP` 当文字在深色底上几乎看不见；
     * 文字需要一个亮端，所以终点用 `COLOR_TEXT_VIOLET`。
     *
     * **Off 档返回空串**：不写内联色 = 官方原本的灰（用户要求"off 档两个界面都是灰的"）。
     * 调用方直接 `style.color = valueColorFor(...)`，空串在浏览器里就是"清掉内联色"。
     */
    function valueColorFor(pct, level, palette) {
      return levelColorsFor(pct, level, palette).text;
    }

    function levelColorsFor(pct, level, palette) {
      var channels = palette ? fillChannelsFor(pct, palette) : mixColor(COLOR_BLUE, COLOR_TEXT_VIOLET, energyFor(pct));
      return { text: isOffLevel(level) ? "" : rgbOf(channels), glow: palette ? channels.join(",") : "168,85,247" };
    }


    /**
     * 是不是"关闭推理"那一档。
     *
     * DeepSeek 的档位表是 id `off` / name `Off`（见 `dsh-llm-deepseek/lib/index.js` 的
     * `REASONING_EFFORTS`），但 id 是 provider 自己的字符串，所以 id 和 name 都认一遍，
     * 并额外接受几个同义写法。认不出就是普通档位（照常着色）。
     */
    function isOffLevel(level) {
      if (!level) return false;
      var candidates = [level.id, level.name];
      for (var i = 0; i < candidates.length; i += 1) {
        if (typeof candidates[i] !== "string") continue;
        var flat = candidates[i].replace(/\s+/g, "").toLowerCase();
        if (flat === "off" || flat === "none" || flat === "关闭" || flat === "无") return true;
      }
      return false;
    }

    /**
     * 位置 → 能量强度 0..1（紫色星云 + 粒子的总强度）。
     * **纯位置驱动，与档位数无关**：第二档以前为 0（保持干净的蓝），之后线性渐入到最高档的 1。
     * 锚点：pct=1/3 → 0；pct=2/3（4 档模型的 high）→ 0.5；pct=1（max）→ 1。
     */
    function energyFor(pct) {
      return clamp01((clamp01(pct) - ENERGY_START) / (1 - ENERGY_START));
    }

    /**
     * 位置 → 粒子速率倍数。
     * 锚点来自实测反馈：**high 档（4 档模型的 2/3 处）= 1×（也就是现在这个速度刚刚好）**，
     * 最高档 = 2×。再往左按同一斜率降速，但设 0.35× 下限，免得左端变成静止。
     */
    function speedFor(pct) {
      return Math.min(2, Math.max(0.35, 3 * clamp01(pct) - 1));
    }

    /** 位置 → 可见粒子数（"粒子效果逐渐出现、变密集"）。 */
    function particleCountFor(pct) {
      return Math.round(energyFor(pct) * PARTICLES.length);
    }

    /* ── 星空：所有出现粒子的档位都用这一套（统一的动画）────────────────────

       运动模型：外层是一条**整轨宽度**的轨道，自己在做 `translate3d(-100%)` 的连续横穿；
       圆点在最右端出生、向左穿出，残影只在两端淡出（而那两端在可视区外）→ **从不消失**。
       每颗的亮度/大小由确定性伪随机给出（越亮越大，0.5~1），速率随**位置**变化（速度变化保留）。 */

    /** 确定性伪随机 [0,1)：不用 Math.random（可离线断言、重渲染不跳变），但看起来是随机的。 */
    function starHash01(index, salt) {
      var value = (index + 1) * salt * 2654435761 % 4294967296;
      return ((value >>> 8) % 1000) / 1000;
    }

    /** 第 index 颗粒子的亮度/大小系数，落在 [STARFIELD_MIN, 1]（越亮越大）。 */
    function starBrightnessFor(index) {
      return STARFIELD_MIN + (1 - STARFIELD_MIN) * starHash01(index, 61);
    }

    /**
     * 「横穿」动画的**固定时长**（秒）。
     * ⚠️ 2026-11-11 关键结论（用户实测"粒子回退"✗）：
     *   CSS 动画进度 = `(t − delay) / duration` = `t/duration + f` ✓ ——
     *   所以**只要 duration 随位置变**，`t/duration` 这一项就会跳 ✗：
     *     往左拖 → duration 变长 → t/duration 变小 → **粒子往回退** ✗✓
     *   （把 delay 按比例缩放只固定了 `f` ✓，固定不了 `t/duration` ✗。）
     *   → 正确做法：**duration 固定** ✓，速度用 `playbackRate` 缩放 ✓
     *     （playbackRate 是缩放 `t` ✓，不动 delay/duration ✓ → 相位连续 ✓ 绝不回退 ✓）。
     */
    var STARFIELD_DURATION_FIXED = 2;
    function starDurationFor(index) {
      // 各星之间只差 ±8%（错峰，避免整齐划一地一起跑 ✓）
      var spread = 1 - STARFIELD_DURATION_SPREAD + 2 * STARFIELD_DURATION_SPREAD * starHash01(index, 29);
      return STARFIELD_DURATION_FIXED * spread;
    }

    /**
     * 第 index 颗粒子的相位（负延迟，单位 s）。
     *
     * 相位用**黄金比低差异序列**铺开，而且**只跟 index 有关、跟当前显示几颗无关** ——
     * 这一点很关键：如果按 `i / 当前数量` 算，拖动过程中粒子数变化会让每颗已挂载动画的
     * `animation-delay` 被改写，按规范当前进度会按新起始时间重算，整片星空就会抖一下/重排一次。
     * 低差异序列还有个好处：**任意前缀**（前 N 颗）本身就是均匀铺开的。
     */
    function starDelayFor(index, duration) {
      var particle = PARTICLES[index];
      var phase = particle && typeof particle.phase === "number" ? particle.phase : 0;
      var jitter = starHash01(index, 53) * 0.03; // 一点点抖动，避免看起来像整齐的队列
      return -((phase + jitter) % 1) * duration;
    }

    /** 位置 → 可见星星数（"逐渐出现、变密集"）。 */
    function starCountFor(pct) {
      return particleCountFor(pct);
    }

    /**
     * 位置 → **星星层**的不透明度。
     *
     * 星星不能跟着星云一起淡入：星云层的透明度 = 能量强度，high 档只有 0.5，
     * 那么每颗星的实际不透明度会被压到 0.25~0.5，在紫色底上几乎看不见
     * （用户实测反馈："high 档一打开几乎没粒子"）。所以星星层单独给一个下限，
     * 只随能量轻微变化：high 档 0.8、MAX 档 1.0 —— "逐渐出现"交给**粒子数**去表达。
     */
    function starLayerOpacityFor(pct) {
      return 0.6 + 0.4 * energyFor(pct);
    }

    /**
     * 旋钮中心 / 填充终点 / 刻度的水平位置：`半径 + pct × (100% − 直径)`。
     * 这样 pct=0 时圆心正好落在左端圆角内、pct=1 时落在右端圆角内 —— 圆圈永远是完整的圆。
     */
    function knobOffsetOf(pct) {
      var t = Math.round(clamp01(pct) * 10000) / 10000;
      return "calc(" + KNOB_RADIUS + "px + " + t + " * (100% - " + KNOB_RADIUS * 2 + "px))";
    }

    /* ═════════════════ 官方目录访问（每会话一个，永不抛错）═════════════════ */

    /**
     * 每个会话一个访问器。它解决两件真实存在的事：
     *  1. `directoryFor(sessionId)` 在会话作用域/绑定尚未就绪时**按设计抛错**；
     *  2. 目录实例可能被重建（换模型代、连接重置），"抓一次揣着用"会变成永久坏的控件。
     * 所以每次读写都重新解析，解析失败就退避重试；订阅在一次成功解析后建立。
     */
    function createDirectoryAccess(ctx, sessionId, timers) {
      var listeners = new Set();
      var directory = null;
      var unsubscribe = null;
      var last = EMPTY_SNAPSHOT;
      var retryIndex = 0;
      var retryTimer = null;
      var closed = false;
      var lastLoadAt = 0;

      function notify() {
        var current = [];
        listeners.forEach(function (listener) { current.push(listener); });
        for (var i = 0; i < current.length; i += 1) {
          try { current[i](); } catch (error) { /* 单个订阅者抛错不影响其它订阅者 */ }
        }
      }

      function scheduleRetry() {
        if (closed || retryTimer !== null || retryIndex >= RETRY_DELAYS.length) return;
        var delay = RETRY_DELAYS[retryIndex];
        retryIndex += 1;
        retryTimer = timers.set(function () {
          retryTimer = null;
          // 解析成功后要主动通知一次：调用方（uSES）正等着 store 出现。
          if (resolve() !== null) {
            notify();
            return;
          }
          // 还没就绪就继续退避 —— 少了这一句，第一次重试失败后自愈链就永久断掉，
          // 控件会静默失效（这正是要防的那种"一次启动期抖动变成永久坏控件"）。
          scheduleRetry();
        }, delay);
      }

      /** 重新解析一次目录；实例变化时重挂订阅。返回当前目录（可能为 null）。 */
      function resolve() {
        if (closed) return null;
        var fresh = null;
        try {
          fresh = ctx.modelDirectories.directoryFor(sessionId);
        } catch (error) {
          fresh = null;
        }
        if (!fresh || !fresh.store || typeof fresh.store.getSnapshot !== "function") fresh = null;
        if (fresh === directory) return directory;
        if (unsubscribe !== null) {
          try { unsubscribe(); } catch (error) { /* 退订失败不影响新订阅 */ }
          unsubscribe = null;
        }
        directory = fresh;
        if (directory !== null) {
          retryIndex = 0;
          try {
            unsubscribe = typeof directory.store.subscribe === "function" ? directory.store.subscribe(notify) : null;
          } catch (error) {
            unsubscribe = null;
          }
          kickLoad();
        }
        return directory;
      }

      /** 主动拉一次目录（不 load 的话 store 停在 idle，档位列表是空的）。 */
      function kickLoad() {
        if (closed || directory === null || typeof directory.load !== "function") return;
        var now = Date.now();
        if (now - lastLoadAt < 400) return;
        lastLoadAt = now;
        var target = directory;
        try {
          Promise.resolve(target.load()).catch(function () { /* 失败原因由 store 的 error 字段呈现 */ });
        } catch (error) {
          /* load 同步抛：同样交给 store 状态 */
        }
      }

      return {
        getSnapshot: function () {
          if (closed) return EMPTY_SNAPSHOT;
          if (directory === null) {
            resolve();
            if (directory === null) scheduleRetry();
          }
          if (directory !== null) {
            try {
              var value = directory.store.getSnapshot();
              if (value && typeof value === "object") last = value;
            } catch (error) {
              /* 保留上一次快照，绝不把渲染打崩 */
            }
          }
          return last;
        },
        subscribe: function (listener) {
          if (closed) return function () {};
          listeners.add(listener);
          if (directory === null) {
            resolve();
            if (directory === null) scheduleRetry();
          }
          // StrictMode 会订阅/退订各跑一次；退订只清订阅，不永久关闭访问器。
          return function () {
            listeners.delete(listener);
          };
        },
        /** 取当前真正可写的目录（load/select 在调用时重新解析，避免用失效实例）。 */
        directory: function () {
          var fresh = resolve();
          return fresh !== null ? fresh : directory;
        },
        load: kickLoad,
        dispose: function () {
          closed = true;
          listeners.clear();
          if (retryTimer !== null) {
            try { timers.clear(retryTimer); } catch (error) { /* 忽略 */ }
            retryTimer = null;
          }
          if (unsubscribe !== null) {
            try { unsubscribe(); } catch (error) { /* 忽略 */ }
            unsubscribe = null;
          }
          directory = null;
        },
      };
    }

    /* ══════════ 官方菜单那一行的 DOM 桥（只动那一行，fail-open）══════════ */

    function firstSpanText(row) {
      try {
        var spans = row.querySelectorAll("span");
        for (var i = 0; i < spans.length; i += 1) {
          var text = spans[i].textContent;
          if (typeof text === "string" && text.length > 0) return text;
        }
      } catch (error) {
        /* 认不出就算了，调用方会退到结构判定 */
      }
      return "";
    }

    /**
     * 官方那一行右侧的**数值文字**（"Max" / "High"）—— 就是 `.cellValue` 那个 span。
     * 找不到 class 时退到结构：行内最后一个非空文字的 span（数值在标签之后、箭头之前）。
     * 只改它的颜色，文字内容一律不碰。
     */
    function findValueElement(row) {
      if (!row || typeof row.querySelectorAll !== "function") return null;
      try {
        var byClass = row.querySelectorAll("span[class*='cellValue']");
        if (byClass.length > 0) return byClass[byClass.length - 1];
        var spans = row.querySelectorAll("span");
        var pluginHost = row.querySelector('[data-ces-part="host"]');
        var found = null;
        for (var i = 1; i < spans.length; i += 1) {
          if (pluginHost && pluginHost.contains(spans[i])) continue;
          var text = spans[i].textContent;
          if (typeof text === "string" && text.replace(/\s+/g, "").length > 0) found = spans[i];
        }
        return found;
      } catch (error) {
        return null;
      }
    }

    /**
     * **收起的模型席按钮**（"DeepSeek-V41-Flash  High  ⌄"）里只显示档位名的那一小段文字。
     *
     * 官方渲染它用的是哈希 class（`wq12jW_triggerEffort`，前缀随构建变），靠 class 认迟早会失效，
     * 所以按**文字**认：官方 trigger 里的档位文字就是档位的 `name`，和我们从目录读到的是同一份数据。
     *
     * 传**全部档位名**（而不是只要当前那个）：档位刚切换、官方还没重渲染席按钮时，
     * 文字还是旧档位名 —— 只认当前名字会在那一瞬间"放手"，颜色闪一下。
     * 认不出任何已知档位名就返回 null（fail-open，绝不动别的文字）。
     */
    function findSeatEffort(doc, composer, expectedLabels) {
      if (!doc || !composer || typeof doc.querySelectorAll !== "function") return null;
      var list = typeof expectedLabels === "string" ? [expectedLabels] : expectedLabels;
      if (Object.prototype.toString.call(list) !== "[object Array]") return null;
      var wanted = [];
      for (var n = 0; n < list.length; n += 1) {
        var name = typeof list[n] === "string" ? list[n].replace(/\s+/g, "") : "";
        if (name.length > 0 && wanted.indexOf(name) < 0) wanted.push(name);
      }
      if (wanted.length === 0) return null;
      try {
        var queryRoot = typeof composer.querySelectorAll === "function" ? composer : doc;
        var seats = queryRoot.querySelectorAll('button[aria-haspopup="menu"]');
        for (var i = 0; i < seats.length; i += 1) {
          if (!composer.contains(seats[i])) continue;
          var spans = seats[i].querySelectorAll("span");
          for (var j = 0; j < spans.length; j += 1) {
            var text = spans[j].textContent;
            if (typeof text === "string" && wanted.indexOf(text.replace(/\s+/g, "")) >= 0) return spans[j];
          }
        }
      } catch (error) {
        return null;
      }
      return null;
    }

    /**
     * 在自己所属的 composer 里，找到"打开的那颗官方模型席"对应的菜单，再找到推理等级那一行。
     * 全部用官方**语义属性**（aria-haspopup / aria-expanded / aria-controls / role）定位，
     * 不依赖哈希 class —— 官方改样式不会影响这里，改语义才会（那种改动会先在我的测试里炸掉）。
     */
    function findEffortRow(doc, composer) {
      if (!doc || !composer || typeof doc.querySelectorAll !== "function") return null;
      var queryRoot = typeof composer.querySelectorAll === "function" ? composer : doc;
      var seats = queryRoot.querySelectorAll('button[aria-haspopup="menu"][aria-expanded="true"]');
      var seat = null;
      for (var i = 0; i < seats.length; i += 1) {
        if (composer.contains(seats[i])) { seat = seats[i]; break; }
      }
      if (seat === null) return null;

      var menuId = typeof seat.getAttribute === "function" ? seat.getAttribute("aria-controls") : null;
      var menu = menuId && typeof doc.getElementById === "function" ? doc.getElementById(menuId) : null;
      if (!menu) return null;

      var items = menu.querySelectorAll('button[role="menuitem"]');
      // Subscription pickers can add speed and verbosity rows. (#26)
      for (var j = 0; j < items.length; j += 1) {
        var label = firstSpanText(items[j]).trim();
        for (var k = 0; k < EFFORT_ROW_LABELS.length; k += 1) {
          if (label === EFFORT_ROW_LABELS[k]) return items[j];
        }
      }
      // Unknown rows must remain untouched (the second row may be Speed). (#26)
      return null;
    }

    /**
     * 监听文档，把滑条容器挂进官方那一行。
     *
     * @param options.doc      宿主 document
     * @param options.win       宿主 window（派发 resize 让官方重测菜单位置）
     * @param options.anchor    () => 本会话在 composer 里的锚点元素（用来判定"哪颗席是我的"）
     * @param options.active    () => boolean，当前是否值得注入（没有档位就不注入，免得白加高）
     * @param options.onChange  (host | null) => void
     */
    function createMenuBridge(options) {
      var doc = options.doc;
      var win = options.win;
      var anchor = options.anchor;
      var active = options.active;
      var onChange = options.onChange;
      if (!doc || typeof doc.createElement !== "function") return null;

      var current = null;
      var seat = null; // 收起态那一行里的档位文字（菜单没打开时也要着色）
      var seatColor = ""; // 组件给的当前颜色：重新抓到元素时立刻补上，不必等下一次渲染
      var observer = null;
      var timer = null;
      var disposed = false;
      var seatLabels = options.seatLabels; // () => string[]，全部已知档位名

      /** 本会话的 composer 容器：从锚点往上找官方给 composer 卡片打的标记。 */
      function composerOf() {
        var node = anchor();
        if (!node) return null;
        var el = node;
        while (el && el.nodeType === 1) {
          if (typeof el.getAttribute === "function" && el.getAttribute("data-composer-card") !== null) return el;
          el = el.parentNode;
        }
        return null;
      }

      function detach() {
        if (current === null) return;
        var row = current.row;
        var container = current.container;
        try {
          if (container && container.parentNode) container.parentNode.removeChild(container);
        } catch (error) { /* 行可能已经被官方卸载 */ }
        try {
          var previous = current.previous;
          if (row && row.style) {
            row.style.height = previous.height;
            row.style.flexWrap = previous.flexWrap;
            row.style.paddingTop = previous.paddingTop;
            row.style.paddingBottom = previous.paddingBottom;
            row.style.boxShadow = previous.boxShadow;
          }
          // 数值文字（"Max"）的颜色也是我们改的，退出时一并还原
          if (current.value && current.value.style) current.value.style.color = previous.valueColor;
        } catch (error) { /* 还原失败不影响官方菜单自身 */ }
        current = null;
        onChange(null);
      }

      /** 收起的档位文字：还原本来的颜色并忘掉它。 */
      function releaseSeat() {
        if (seat === null) return;
        try {
          if (seat.el && seat.el.style) seat.el.style.color = seat.previousColor;
        } catch (error) { /* 元素可能已被官方卸载 */ }
        seat = null;
      }

      /**
       * 同步收起态的档位文字。
       * 只在**元素换了**（官方重渲染换了节点）或还没抓到时重新抓 —— 文字变了不换元素，
       * 所以档位切换不会造成"还原→再上色"的闪动。
       */
      function syncSeat() {
        var composer = composerOf();
        if (composer === null || active() !== true) { releaseSeat(); return; }
        if (seat !== null && seat.el && doc.documentElement && doc.documentElement.contains(seat.el)) {
          if (seatColor && seat.el.style) seat.el.style.color = seatColor; // 官方清过内联样式就补回来
          return;
        }
        releaseSeat();
        var wanted = typeof seatLabels === "function" ? seatLabels() : null;
        var el = findSeatEffort(doc, composer, wanted);
        if (el === null || !el.style) return;
        seat = { el: el, previousColor: el.style.color || "" };
        if (seatColor) el.style.color = seatColor;
      }

      function scan() {
        if (disposed) return;
        // ⚠️ #24 原补丁在这里加了个"已挂好就整段跳过"的提前返回 ✗ —— 实测它会**跳过关闭检测**
        //    （`composerOf()` 返回 null 才是"菜单关了"的信号 ✗），导致 10 条还原类断言失败 ✗。
        //    所以只取它的 **rAF 防抖** ✓（真正把 N 次/帧压到 1 次/帧 ✓），不取这个提前返回 ✗。
        // 收起态的档位文字：跟菜单那一行互相独立，任一处失败都不该拖垮另一处
        var previousSeat = seat;
        try { syncSeat(); } catch (error) { /* 忽略 */ }
        var rebound = seat !== null && seat !== previousSeat;
        try {
          var composer = composerOf();
          if (composer === null || active() !== true) { detach(); return; }

          var row = findEffortRow(doc, composer);
          if (row === null) {
            detach();
            if (rebound && options.onRebind) options.onRebind();
            return;
          }
          // (#26) React 切换子面板时可能复用已连接的行、或移掉我们的容器：
          // 必须同时复核"行是同一行"且"容器还在行里"，否则要重建。
          if (current !== null && current.row === row && row.contains(current.container)) {
            if (!current.value || !row.contains(current.value)) {
              var replacement = findValueElement(row);
              if (replacement !== current.value) {
                if (current.value) current.value.style.color = current.previous.valueColor;
                current.value = replacement;
                current.previous.valueColor = replacement ? replacement.style.color || "" : "";
                rebound = true;
              }
            }
            if (rebound && options.onRebind) options.onRebind();
            return;
          }
          detach();

          var value = findValueElement(row);
          var previous = {
            // 真实 DOM 里未设置的内联属性读作 ""，这里统一成同样的语义，还原时才不会写回
            // 字面量 "undefined"（那在浏览器里是无效值，会把我们的加高留在原地）。
            height: row.style.height || "",
            flexWrap: row.style.flexWrap || "",
            paddingTop: row.style.paddingTop || "",
            paddingBottom: row.style.paddingBottom || "",
            boxShadow: row.style.boxShadow || "",
            // 数值文字原来的内联颜色（通常没设过，读作 ""）
            valueColor: value && value.style ? value.style.color || "" : "",
          };
          // 「加高那一栏的上下距离」+ 允许折行，让滑条落到第二行并铺满整行宽度。
          row.style.height = "auto";
          row.style.flexWrap = "wrap";
          row.style.paddingTop = ROW_PADDING_BLOCK;
          row.style.paddingBottom = ROW_PADDING_BLOCK;

          var container = doc.createElement("div");
          container.className = "ces-inline";
          container.setAttribute("data-ces-part", "host");
          row.appendChild(container);

          current = { row: row, container: container, value: value, previous: previous };
          onChange(current);

          // (#26) 这里**不要**再派发 `resize` ✗ —— 官方菜单在 resize 上有 dismiss 监听，
          // 派发会让菜单刚打开就关掉（Codex 订阅弹窗尤其明显）。现代宿主用 ResizeObserver 自己重定位。
        } catch (error) {
          try { detach(); } catch (inner) { /* 兜到底 */ }
        }
      }

      function start() {
        scan();
        var MO = win && (win.MutationObserver || (typeof MutationObserver === "function" ? MutationObserver : null));
        if (typeof MO === "function") {
          try {
            // perf (#24)：给 MO 回调加 rAF 防抖 ✓ —— 拖动时每次 React setState 都会触发 MO，
            // 若每次都同步 scan() 就会 querySelectorAll → 强制回流，形成级联布局抖动。
            var scanPending = false;
            observer = new MO(function () {
              if (scanPending) return;
              scanPending = true;
              (typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame : function (cb) { setTimeout(cb, 16); })(function () {
                scanPending = false;
                if (!disposed) scan();
              });
            });
            observer.observe(doc.body || doc.documentElement, { childList: true, subtree: true });
            return;
          } catch (error) {
            observer = null;
          }
        }
        // 没有 MutationObserver 时退化成低频轮询；反正每轮都很便宜。
        if (win && typeof win.setInterval === "function") timer = win.setInterval(scan, 400);
      }

      return {
        scan: scan,
        start: start,
        /** 组件把当前该用的颜色给进来；桥负责在（重新）抓到元素时立刻应用。 */
        setSeatColor: function (color) {
          seatColor = typeof color === "string" ? color : "";
          if (seat !== null && seat.el && seat.el.style) {
            try { seat.el.style.color = seatColor; } catch (error) { /* 忽略 */ }
          }
        },
        /**
         * 拖动中把「收起态」那行档位文字（模型席上的 "High"）**命令式**改成当前档 ✓
         * （用户 2026-11-17 反馈：菜单里的值文字已实时 ✓，但下面那行只有松手才变 ✗）。
         * 它由宿主渲染、读 store ✗ —— 不写 store 就只能在松手后更新 ✗，所以这里直接改 DOM：
         * 只动那个 `*triggerEffort` 的 span ✓；找不到就什么都不做（fail-open ✓）。
         * 松手提交后宿主重渲染，会自己把真值写回来 ✓（不需要我们还原）。
         */
        setSeatEffort: function (text) {
          if (typeof text !== "string" || text === "") return;
          // ⚠️ 桥里的 `seat.el` **本身就是那个档位文字 span** ✓（见 syncSeat → findSeatEffort），
          //    所以直接写它 ✗ 不要再 querySelector 往下找（会永远找不到 ✗）。
          var el = seat !== null ? seat.el : null;
          if (!el) return;
          if (el.textContent !== text) {
            try { el.textContent = text; } catch (error) { /* 忽略 */ }
          }
        },
        dispose: function () {
          disposed = true;
          if (observer !== null) {
            try { observer.disconnect(); } catch (error) { /* 忽略 */ }
            observer = null;
          }
          if (timer !== null) {
            try { win.clearInterval(timer); } catch (error) { /* 忽略 */ }
            timer = null;
          }
          releaseSeat();
          detach();
        },
        host: function () { return current; },
      };
    }

    /* ════════════════════════════ 组件 ════════════════════════════ */

    /**
     * 单组件设计：锚点 + 桥 + 滑条（portal 进官方那一行）都在同一个函数里，
     * 所有 hook 都在同一个实例上，展开/收起不会改变 hook 顺序。
     */
    function starSlot(el, dot, index) {
      return {
        el: el, dot: dot, index: index, rank: index, lap: 0,
        band: Math.min(3, Math.floor((PARTICLES[index].y - 8) / 21)),
        brightness: starBrightnessFor(index), visibility: 0, animations: null
      };
    }

    function paintStar(slot, glow) {
      var brightness = (slot.brightness * glow).toFixed(3);
      if (brightness !== slot.b) {
        slot.b = brightness;
        cssVariable(slot.dot, "--ces-b", brightness);
        slot.dot.setAttribute("data-brightness", brightness);
      }
      var opacity = (slot.visibility * (0.7 + 0.3 * slot.brightness)).toFixed(3);
      if (slot.opacity !== opacity) {
        slot.opacity = opacity;
        slot.dot.style.opacity = opacity;
      }
    }

    function nextStarPass(parts, event) {
      if (!parts || event.animationName !== "ces-star-sweep") return;
      var stars = parts.particles;
      var slot = stars.find(function (p) { return p.el === event.target; });
      if (!slot) return;
      var turn = slot.index + (++slot.lap) * stars.length;
      if (parts.meteor && parts.starEnergy > 0 && slot.index === 0 && slot.lap % 3 === 1) {
        parts.meteor.style.top = (30 + 40 * starHash01(turn, 45)) + "%";
        playStarEffect(parts.meteor, [
          { transform:"translateX(0%)", opacity:0 },
          { transform:"translateX(-12%)", opacity:1, offset:.12 },
          { transform:"translateX(-85%)", opacity:1, offset:.85 },
          { transform:"translateX(-100%)", opacity:0 }
        ], 780);
      }
      // 分成四段，优先补到较稀的一段；段内的位置每一趟重新取样。
      var population = [0, 0, 0, 0];
      for (var i = 0; i < stars.length; i++) population[stars[i].band] += 1 + stars[i].visibility;
      var first = (slot.band + 1 + Math.floor(starHash01(turn, 73) * 3)) % 4;
      var band = first;
      for (var j = 1; j < 4; j++) {
        var candidate = (first + j) % 4;
        if (candidate !== slot.band && population[candidate] < population[band]) band = candidate;
      }
      slot.band = band;
      slot.el.style.top = (8 + 21 * (band + starHash01(turn, 113))).toFixed(2) + "%";
      slot.brightness = (starBrightnessFor(slot.index) + starBrightnessFor(turn)) / 2;
      paintStar(slot, parts.starGlow);

      // 两颗都隐藏时才交换出现顺序，下一次升档能补入不同的星。
      if (slot.visibility === 0) {
        var peer = stars[(slot.index + 1 + Math.floor(starHash01(turn, 97) * (stars.length - 1))) % stars.length];
        if (peer.visibility === 0) {
          var rank = slot.rank;
          slot.rank = peer.rank;
          peer.rank = rank;
        }
      }
    }

    function playStarEffect(el, keyframes, duration) {
      if (typeof el.animate !== "function") return;
      el.getAnimations().forEach(function (animation) { animation.cancel(); });
      el.animate(keyframes, { duration: duration, easing: "linear" });
    }

    function burstOnEntry(parts, previous, next, count) {
      if (!parts || !parts.burst || count < 2 || previous == null || previous === next || next !== count - 1) return;
      // 从已点亮的区段起跳时，记录这一瞬间的旋钮位置；从最左端起跳则随旋钮露出。
      parts.burst.style.left = parts.starEnergy > 0 ? parts.knob.style.left : "";
      var sparks = parts.burst.children;
      for (var i = 0; i < sparks.length; i++) {
        var y = (i - 2) * 5;
        var x = -42 + Math.abs(i - 2) * 12;
        playStarEffect(sparks[i], [
          { transform: "translate(0,0) scale(.55)", opacity: 0 },
          { transform: "translate(" + x * .22 + "px," + y * .22 + "px) scale(1)", opacity: 1, offset: .10 },
          { transform: "translate(" + x * .76 + "px," + y * .76 + "px) scale(.88)", opacity: .95, offset: .48 },
          { transform: "translate(" + x + "px," + y + "px) scale(.38)", opacity: 0 }
        ], 520 - 16 * Math.abs(i - 2));
      }
    }

    function effectElement(parent, part, className) {
      var el = document.createElement("span");
      el.className = className;
      el.setAttribute("data-ces-part", part);
      parent.appendChild(el);
      return el;
    }

    function syncParticleEffects(parts, settings) {
      var host = parts.effectsHost;
      function layer(host, enabled, name, className, populate) {
        var el = host.querySelector('[data-ces-part="' + name + '"]');
        if (!enabled) { if (el) el.remove(); return null; }
        if (!el) {
          el = effectElement(host, name, className);
          if (populate) populate(el);
        }
        return el;
      }
      var field = layer(host, settings.effectDepth, "far-field", "ces-far-field", function (field) {
        for (var i = 0; i < 8; i++) {
          var star = effectElement(field, "far-star", "ces-far-star");
          var duration = starDurationFor(i);
          star.style.top = (8 + 83 * starHash01(i, 113)) + "%";
          star.style.animationDuration = duration + "s";
          star.style.animationDelay = starDelayFor(i, duration) + "s";
        }
      });
      parts.farStars = field ? Array.from(field.children, function (el) { return { el: el, animations: null }; }) : [];
      parts.meteor = layer(host, settings.effectMeteor, "meteor", "ces-meteor");
      parts.burst = layer(parts.burstPlane, settings.effectBurst, "burst", "ces-burst", function (burst) {
        for (var i = 0; i < 5; i++) burst.appendChild(document.createElement("i"));
      });
      parts.root.setAttribute("data-twinkle", settings.effectTwinkle ? "1" : "0");
    }

    function sliderParts(track, previous) {
      function one(name) { return track.querySelector('[data-ces-part="' + name + '"]'); }
      return {
        track: track, root: track.parentNode, fill: one("fill"), knob: one("knob"),
        energy: one("energy"), stars: one("stars"), effectsHost: one("effects"), burstPlane: one("burst-plane"), ticks: track.querySelectorAll('[data-ces-part="tick"]'),
        particles: Array.from(track.querySelectorAll('[data-ces-part="star"]'), function (el, i) {
          var dot = el.querySelector('[data-ces-part="particle"]');
          var prior = previous && previous.particles[i];
          return prior && prior.el === el && prior.dot === dot ? prior : starSlot(el, dot, i);
        })
      };
    }

    function cssVariable(el, key, value) {
      if (el.style.setProperty) el.style.setProperty(key, value);
      else el.style[key] = value;
    }

    function setStarRate(star, rate) {
      if (typeof star.el.getAnimations !== "function") return;
      if (!star.animations || !star.animations.length) star.animations = star.el.getAnimations();
      for (var i = 0; i < star.animations.length; i++) {
        var animation = star.animations[i];
        if (animation.playbackRate !== rate) animation.playbackRate = rate;
      }
    }

    function paintPosition(parts, pct, count, palette) {
      var offset = knobOffsetOf(pct);
      var energy = energyFor(pct);
      parts.starEnergy = energy;
      parts.knob.style.left = offset;
      if (parts.burst && !parts.burst.style.left) cssVariable(parts.burstPlane, "--ces-live-knob", offset);
      parts.fill.style.width = parts.energy.style.width = parts.stars.style.width = offset;
      parts.fill.style.background = fillBackgroundFor(pct, palette);
      parts.root.setAttribute("data-energy", energy > 0 ? "1" : "0");
      cssVariable(parts.root, "--ces-energy", String(energy));
      parts.stars.style.opacity = starLayerOpacityFor(pct).toFixed(3);
      var anchor = count > 1 ? pctFromIndex(1, count) : 0;
      var progress = anchor < 1 ? clamp01((pct - anchor) / (1 - anchor)) : pct;
      var glow = 0.45 + 0.55 * progress;
      parts.starGlow = glow;
      // 「简洁动画」把粒子整体放缓（而不是冻住）：和 1.3.6 的观感一致。
      var rate = speedFor(pct) / (readSettings().motion === "quick" ? REDUCED_MOTION_SLOWDOWN : 1);
      if (parts.farStars.length) {
        var t = clamp01((pct - ENERGY_END) / (1 - ENERGY_END));
        var farRate = rate * (.32 + .28 * t * t * (3 - 2 * t));
        for (var k = 0; k < parts.farStars.length; k++) setStarRate(parts.farStars[k], farRate);
      }
      for (var i = 0; i < parts.particles.length; i++) {
        var p = parts.particles[i];
        p.visibility = clamp01((progress - p.rank / parts.particles.length) / 0.22);
        paintStar(p, glow);
        setStarRate(p, rate);
      }
    }

    function CodexEffortSlider(props) {
      var sessionId = typeof props.sessionId === "string" && props.sessionId.length > 0 ? props.sessionId : null;
      var locked = props.locked === true;
      var ctx = props.__ctx;

      /* ⚠️⚠️ 本插件的三种动画**完全不受系统「减少动态效果」影响**（用户明确要求）。
         所以：reducedMotion 恒为 false —— 作者原本的"减少动态 → jumpTo"分支全部成为死代码；
         动画强度只由设置里的 motion 决定（quick = 简洁 / full = 完整 / fast = 快速·Codex 手感）。 */
      /* ⚠️⚠️ 唯一实例守卫 —— 实测这个插件会被**加载两次**（两份模块、两个滑条组件），
         两份引擎的 draft 会渲染进官方同一行、互相打架 → 视觉上"松手乱跳"，
         而且只在**重启**后出现（热重载时只有一份，所以手感正常）。
         只允许第一份活着的实例渲染；其余返回 null。
         ⚠️ Hooks 顺序：判定只做一次且永不改变（__cesDecided），所以每个实例的 Hook 数量恒定。 */
      var __slotWin = (typeof window !== "undefined") ? window : null;
      if (!__cesDecided && __slotWin) {
        __cesDecided = true;
        if (__slotWin.__cesActiveSliderOwner == null) {
          __slotWin.__cesActiveSliderOwner = __cesOwnerToken;
          __cesIsOwner = true;
        }
      } else if (!__slotWin) {
        __cesDecided = true;
        __cesIsOwner = true;
      }
      if (__cesIsOwner) {
        // 只有 owner 会调用这个 effect（非 owner 在下面直接 return null，不调用任何 Hook）
        React.useEffect(function () {
          return function () {
            if (typeof window !== "undefined" && window.__cesActiveSliderOwner === __cesOwnerToken) {
              window.__cesActiveSliderOwner = null;   // 释放，让后来的一份还能接管
            }
          };
        }, []);
      } else {
        return null;
      }

      /** 本组件实例的编号（诊断）。 */
      var instanceRef = React.useRef(null);
      if (instanceRef.current === null) instanceRef.current = ++__cesInstanceSeq;
      var __cesInstanceId = instanceRef.current;
      /** 只用于观感（星尘放缓 / 提示文案 / data-motion），取值来自设置。 */
      var settings = readSettings();
      var palette = React.useMemo(function () { return paletteFor(settings); },
        [settings.startColor, settings.midColor, settings.endColor, settings.customPalette]);
      var effectiveReducedMotion = settings.motion === "quick";

      var settingsTick = React.useState(0);
      React.useEffect(function () {
        var bump = function () { settingsTick[1](function (n) { return n + 1; }); };
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener(settingsEventName(), bump);
          // 设置页的「粒子」开关走另一条事件：它控制整条滑条挂不挂载。
          window.addEventListener("dsh-model-priority:particles", bump);
        }
        return function () {
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener(settingsEventName(), bump);
            window.removeEventListener("dsh-model-priority:particles", bump);
          }
        };
      }, []);

      /** 拖动安全网用的按键状态（pointerup 只挂在轨道上，轨道外松开时会丢事件）。 */
      var buttonDownRef = React.useRef(false);
      /** 当前渲染下的"已生效档位"百分比（循环闭包要读最新值，不能用闭包变量）。 */
      var effectivePctRef = React.useRef(0);
      /** 吸附完成后为等提交追上而多持有显示的帧数（兜底上限）。 */
      var holdFramesRef = React.useRef(0);
      /** 上一次"已写回宿主"的档位下标：拖动时只在**跨过档位边界**的那一刻写一次。 */
      var previewIdRef = React.useRef(null);
      /** 官方那一行的「值元素」（"Max"/"高"）✓ —— 拖动中命令式改它，避免写 store 引发整树重渲染 ✓ */
      var visualRef = React.useRef(null);
      var partsRef = React.useRef(null);
      var dragRectRef = React.useRef(null);
      /** 松手提交重试的代次：每次按下拖动就 +1，旧重试立即作废（绝不能覆盖新操作）。 */
      var releaseGenRef = React.useRef(0);
      /** 最近一次**有效**档位下标：档位列表暂时为空时的显示兜底（绝不用 0）。 */
      var lastValidIndexRef = React.useRef(0);
      /** 本次渲染解析出的档位列表：`endDrag` 这类"长寿闭包"必须读 ref，不能读闭包变量。 */
      var levelsRef = React.useRef([]);
      /**
       * 最新一版的 `endDrag`。
       * 窗口级 pointerup 安全网只在**挂载时**绑定一次；如果它直接调用闭包里的 `endDrag`，
       * 用的就永远是**首次渲染**的那份闭包 —— 而首渲染时 `levelCount` 还是 0 ✗，
       * 于是每次松手都走 `release-abort` → 不写回 → 显示交还旧档位 = 用户说的"点一下顿一下"。
       * 诊断证据：`{"k":"endDrag-enter","inst":1,…}` 后面紧跟 `release-abort levelCount=0`。
       */
      var endDragRef = React.useRef(null);
      /** 快速动画的"当前停在第几格"（-1 = 还没对齐过）。 */
      var detentIndexRef = React.useRef(-1);
      React.useEffect(function () {
        if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
        var stopDrag = function () {
          buttonDownRef.current = false;
          // ⚠️ 必须调用**最新**的 endDrag：这个监听只绑定一次，闭包里的 endDrag 是首渲染的旧版本。
          if (draggingRef.current && typeof endDragRef.current === "function") endDragRef.current();
        };
        window.addEventListener("pointerup", stopDrag, true);
        window.addEventListener("pointercancel", stopDrag, true);
        return function () {
          window.removeEventListener("pointerup", stopDrag, true);
          window.removeEventListener("pointercancel", stopDrag, true);
        };
      }, []);

      var access = React.useMemo(
        function () {
          if (sessionId === null || !ctx) return null;
          return createDirectoryAccess(ctx, sessionId, {
            set: function (fn, delay) { return setTimeout(fn, delay); },
            clear: function (handle) { clearTimeout(handle); },
          });
        },
        [ctx, sessionId],
      );

      React.useEffect(function () {
        return function () {
          if (access !== null) access.dispose();
        };
      }, [access]);

      var subscribe = React.useCallback(
        function (onChange) { return access === null ? function () {} : access.subscribe(onChange); },
        [access],
      );
      var getSnapshot = React.useCallback(
        function () { return access === null ? EMPTY_SNAPSHOT : access.getSnapshot(); },
        [access],
      );
      var state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

      var liveLevels = levelsOf(state);
      // 模型身份：缓存的有效性判断（provider + model 变了就不复用缓存）。
      var liveLevelKey = (state && state.current && typeof state.current.provider === "string" && typeof state.current.model === "string")
        ? state.current.provider + "\u0000" + state.current.model
        : null;
      var sessionCache = React.useMemo(function () { return { key: null, levels: [] }; }, [sessionId]);
      var catalogLevels = resolveLevels(liveLevels, liveLevelKey, sessionCache);
      if (liveLevels.length) sessionCache.defaultId = modelOf(state).reasoning.defaultEffort;
      var effectiveId = effectiveEffortId(state);
      if (!effectiveId && catalogLevels.length) effectiveId = sessionCache.defaultId;
      var autoOption = catalogLevels.find(isAutoLevel);
      var autoMode = !!autoOption && effectiveId === autoOption.id;
      var levels = autoOption ? catalogLevels.filter(function (level) { return !isAutoLevel(level); }) : catalogLevels;
      // Auto-only models still need a visual track, but never a writable detent.
      if (autoMode && !levels.length) levels = [autoOption];
      var scope = sessionId + "\u0000" + (liveLevelKey || sessionCache.key || "");
      var scopeRef = React.useRef(scope);
      scopeRef.current = scope;
      // 只在"活列表为空、靠缓存兜底"时记一笔（正常渲染不刷屏）
      var levelsCacheUsed = liveLevels.length === 0 && levels.length > 0;
      if (levelsCacheUsed !== __levelsCacheHit) {
        __levelsCacheHit = levelsCacheUsed;
        tracePush({ k: "levels-cache", hit: levelsCacheUsed, n: levels.length, emptyLive: liveLevels.length === 0 });
      }
      var committedIndex = indexOfLevel(levels, effectiveId);
      var levelCount = levels.length;

      var draftRef = React.useRef(null);
      var optimisticState = React.useState(null);
      var optimistic = optimisticState[0];
      var setOptimistic = optimisticState[1];
      var errorState = React.useState(null);
      var errorMessage = errorState[0];
      var setError = errorState[1];
      var busyState = React.useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var hostState = React.useState(null);
      var host = hostState[0];
      var setHost = hostState[1];

      var anchorRef = React.useRef(null);
      var trackRef = React.useRef(null);
      var optimisticIdRef = React.useRef(null);
      /** 拖动的"最新位置"放 ref：React 会把同一 tick 的多次 setState 合并，
       *  松手那一帧若从 state 读位置，可能读到上一次渲染的旧值，从而写错档位。 */
      var pending = React.useMemo(function () {
        return { timer: null, inFlight: false, queued: null, safetyTimer: null, active: true };
      }, [access, scope, autoMode]);
      var draggingRef = React.useRef(false);
      var levelCountRef = React.useRef(0);
      var seatNamesRef = React.useRef([]); // 全部已知档位名（认官方席按钮上的那段文字用）
      var bridgeRef = React.useRef(null);
      levelCountRef.current = levelCount;
      // 每次渲染都把"最新"的档位列表与 endDrag 放进 ref（供窗口安全网等长寿闭包读取）
      levelsRef.current = levels;
      endDragRef.current = endDrag;

      /* 桥：找到官方菜单那一行，把滑条容器挂进去 */
      React.useEffect(function () {
        if (sessionId === null || !ctx) return undefined;
        var bridge = createMenuBridge({
          doc: typeof document === "undefined" ? null : document,
          win: typeof window === "undefined" ? null : window,
          anchor: function () { return anchorRef.current; },
          // The settings page's particle switch decides whether this module
          // exists at all: with it off the bridge detaches and restores the
          // official row exactly as shipped. Reads a plain variable: this runs
          // on every DOM mutation.
          active: function () { return levelCountRef.current > 0 && DMP_PARTICLES_ON; },
          onChange: function (next) { setHost(next); },
          onRebind: function () {
            var draft = draftRef.current;
            paintLevel(draft ? draft.pct : effectivePctRef.current, draft ? draft.index : visualRef.current.effectiveIndex);
          },
          // 收起态那一行显示的档位名（官方 trigger 里的文字就是它）；给全部名字更抗"官方还没重渲染"
          seatLabels: function () { return seatNamesRef.current; },
        });
        if (bridge === null) return undefined;
        bridgeRef.current = bridge;
        bridge.start();
        return function () {
          bridgeRef.current = null;
          bridge.dispose();
        };
      }, [ctx, sessionId]);

      /**
       * 档位是**后到**的（目录 load 完才有 efforts）。那时 DOM 没有任何变化，
       * MutationObserver 不会响，所以这里在档位数变化时主动重扫一次 ——
       * 少了这一句，"目录晚到"会让滑条永远挂不上去（起步期抖动变永久失效）。
       */
      React.useEffect(function () {
        if (bridgeRef.current !== null) bridgeRef.current.scan();
      }, [levels.length, scope, autoMode]);

      // 乐观值：提交后先按用户选的那一档显示，直到宿主真实回报（或超时回滚）。
      var optimisticId = optimistic !== null && optimistic.scope === scope ? optimistic.id : null;
      var optimisticIndex = optimisticId === null ? -1 : indexOfLevel(levels, optimisticId);

      // **已生效**的档位（乐观值优先，其次真实值）：收起态那一行显示的是它，不是拖动中的草稿。
      // ⚠️ 兜底**绝不能用 0**：档位列表暂时为空/未就绪时，用"最近一次有效档位"。
      //    用 0 会让显示瞬间跳到最左（实测就是"闪回最左边"那一下）。
      if (committedIndex >= 0) lastValidIndexRef.current = committedIndex;
      // 兜底优先级：①最近一次有效档位（且仍落在当前列表范围内）②当前档位数的正中（issue #6 的约定）。
      // 绝不默认 0（0 = 最左 / off，看起来就是"显示错档位"）。
      var midIndex = Math.max(0, Math.min(Math.max(0, levelCount - 1), Math.floor((levelCount - 1) / 2)));
      var lastIdx = lastValidIndexRef.current;
      var fallbackIndex = (typeof lastIdx === "number" && lastIdx >= 0 && lastIdx < levelCount) ? lastIdx : midIndex;
      var effectiveIndex = committedIndex >= 0 ? committedIndex : fallbackIndex;
      if (optimisticIndex >= 0) effectiveIndex = optimisticIndex;
      var effectivePct = pctFromIndex(effectiveIndex, levelCount);
      effectivePctRef.current = effectivePct;
      // 席按钮上可能出现的是**任意一个档位名**（档位刚切换时官方还没重渲染）
      var seatNames = [];
      for (var n = 0; n < catalogLevels.length; n += 1) {
        seatNames.push(catalogLevels[n].name);
      }
      seatNamesRef.current = seatNames;

      var useLayoutEffect = React.useLayoutEffect || React.useEffect;
      visualRef.current = { host: host, palette: palette, settings: settings, effectiveIndex: effectiveIndex,
        autoLevel: autoMode ? autoOption : null };


      function paintLevel(pct, index) {
        var view = visualRef.current;
        var label = view.autoLevel || levelsRef.current[index];
        if (!label) return;
        var energy = energyFor(pct);
        var colorPct = view.palette && !view.autoLevel ? pctFromIndex(index, levelsRef.current.length) : pct;
        var colors = levelColorsFor(colorPct, label, view.palette);
        var color = colors.text;
        var target = view.host;
        if (target) {
          target.row.style.boxShadow = energy > 0 ? "inset 0 0 0 1px rgba(" + colors.glow + "," + (0.16 + 0.34 * energy).toFixed(2) + ")" : "";
          if (target.value) {
            target.value.style.color = color;
            if (target.value.textContent !== label.name) target.value.textContent = label.name;
          }
        }
        var bridge = bridgeRef.current;
        if (bridge) {
          bridge.setSeatColor(color);
          bridge.setSeatEffort(label.name);
          // No composer ring here: this plugin does not draw one (see the header).
        }
        var parts = partsRef.current;
        if (parts && parts.glow !== colors.glow) {
          cssVariable(parts.root, "--ces-glow", colors.glow);
          parts.glow = colors.glow;
        }
        if (!parts) return;
        var valueNow = view.autoLevel ? Math.round(pct * 100) : index;
        if (parts.valueNow !== valueNow) {
          parts.track.setAttribute("aria-valuenow", String(valueNow));
          parts.valueNow = valueNow;
        }
        if (parts.index === index && parts.label === label.name) return;
        parts.index = index;
        parts.label = label.name;
        parts.track.setAttribute("aria-valuetext", label.name);
        parts.track.setAttribute("title", view.autoLevel ? label.name + " · 拖动仅改变装饰效果，点击上方可选择档位" : "推理等级：" + label.name);
        for (var i = 0; i < parts.ticks.length; i++) parts.ticks[i].setAttribute("data-on", i <= index ? "1" : "0");
      }

      function draw(pct, index) {
        if (partsRef.current) paintPosition(partsRef.current, pct, levelsRef.current.length, visualRef.current.palette);
        paintLevel(pct, index);
      }

      useLayoutEffect(function () {
        return cancelMotion;
      }, [scope, host, locked, autoMode]);

      // React owns the portal and its lifetime. Each new set of nodes is painted before display.
      useLayoutEffect(function () {
        var track = host && levelCount > 0 ? trackRef.current : null;
        partsRef.current = track ? sliderParts(track, partsRef.current) : null;
        if (partsRef.current) syncParticleEffects(partsRef.current, settings);
        var current = draftRef.current;
        draw(current ? current.pct : effectivePct, current ? current.index : effectiveIndex);
      });

      // 宿主追上乐观值 → 撤掉乐观态（此后以真实目录为准）。
      React.useEffect(function () {
        if (optimisticId !== null && effectiveId === optimisticId) setOptimistic(null);
      }, [effectiveId, optimisticId]);

      // 超时兜底：宿主迟迟不回报就回滚并说明，不继续假装已生效。
      React.useEffect(function () {
        if (optimisticId === null) return undefined;
        var handle = setTimeout(function () {
          if (isCurrentCommit() && optimisticIdRef.current === optimisticId) {
            if (!draggingRef.current && pending.queued === null) cancelMotion();
            optimisticIdRef.current = null;
            setOptimistic(null);
            setError("档位切换超时，宿主未回报结果（已回滚显示）");
          }
        }, COMMIT_DEADLINE_MS);
        return function () { clearTimeout(handle); };
      }, [optimisticId, pending]);

      // 组件卸载：清掉降频定时器（否则会在卸载后写一次宿主）。
      useLayoutEffect(function () {
        pending.active = true;
        optimisticIdRef.current = null;
        setBusy(false);
        setError(null);
        setOptimistic(null);
        return function () {
          pending.active = false;
          clearTimeout(pending.timer);
          clearTimeout(pending.safetyTimer);
          pending.queued = null;
        };
      }, [pending]);

      function isCurrentCommit() {
        return pending.active && scopeRef.current === scope;
      }

      function currentState() {
        return access === null ? EMPTY_SNAPSHOT : access.getSnapshot();
      }

      function flush() {
        if (!isCurrentCommit()) return;
        if (pending.timer !== null) {
          clearTimeout(pending.timer);
          pending.timer = null;
        }
        var levelId = pending.queued;
        pending.queued = null;
        if (pending.safetyTimer !== null) { clearTimeout(pending.safetyTimer); pending.safetyTimer = null; }
        tracePush({ k: "flush", id: levelId });
        if (levelId === null || levelId === undefined || access === null) return;

        var snapshot = currentState();
        var current = snapshot && snapshot.current;
        if (!current || typeof current.provider !== "string" || typeof current.model !== "string") {
          setError("模型目录尚未就绪，无法写入档位");
          return;
        }
        // 发送前再判一次：可能宿主已经把这个档位写好了（去重的第二道闸）。
        var selectedId = effectiveEffortId(snapshot);
        // The official picker can update the store before React renders the new mode.
        var latestAuto = levelsOf(snapshot).find(isAutoLevel) || autoOption;
        if (autoMode || (latestAuto && selectedId === latestAuto.id)) return;
        if (selectedId === levelId) { tracePush({ k: "flush-skip", id: levelId, why: "dedupe" }); return; }

        if (scope !== sessionId + "\u0000" + current.provider + "\u0000" + current.model) return;
        var directory = access.directory();
        if (directory === null || typeof directory.select !== "function") {
          setError("模型目录不可用，档位未写入");
          return;
        }

        pending.inFlight = true;
        optimisticIdRef.current = levelId;
        setOptimistic({ id: levelId, scope: scope });
        setError(null);
        setBusy(true);

        var result;
        try {
          result = directory.select({
            provider: current.provider,
            model: current.model,
            reasoningEffort: levelId,
          });
        } catch (error) {
          result = Promise.reject(error);
        }

        Promise.resolve(result).then(
          function (outcome) {
            if (!isCurrentCommit()) return;
            pending.inFlight = false;
            tracePush({ k: outcome && outcome.ok === false ? "commit-fail" : "commit-ok" });
            if (outcome && outcome.ok === false) {
              if (!draggingRef.current && pending.queued === null) cancelMotion();
              optimisticIdRef.current = null;
              setOptimistic(null);
              setError(errorText(outcome.error));
            }
          },
          function (error) {
            if (!isCurrentCommit()) return;
            if (!draggingRef.current && pending.queued === null) cancelMotion();
            pending.inFlight = false;
            optimisticIdRef.current = null;
            setOptimistic(null);
            setError(errorText(error));
          },
        ).then(function () {
          if (!isCurrentCommit()) return;
          setBusy(false);
          // 在途合并：拖动期间攒下的最新值在这里补发。
          tracePush({ k: "commit-settle", inFlight: pending.inFlight, queued: pending.queued });
          if (pending.queued !== null) flush();
        });
      }

      /** 请求写回某一档：同档位去重 + 在途合并 + 降频；immediate 用于松手/键盘。 */
      function requestCommit(levelId, immediate) {
        if (autoMode || levelId === null || levelId === undefined) return;
        if (!isCurrentCommit()) return;
        var snapshot = currentState();
        if (effectiveEffortId(snapshot) === levelId && pending.queued === null && !pending.inFlight) return;
        pending.queued = levelId;
        tracePush({ k: "req", id: levelId, imm: immediate === true, inFlight: pending.inFlight, queued: pending.queued });
        if (pending.inFlight) {
          // ⚠️ 不能直接 return：那次在途的收尾可能**已经**跑完了（微任务早于本次同步调用），
          //    排队值就会永远躺在 queued 里没人发 —— 实测 eff 长期不更新就是这么来的。
          //    这里加一个**有界轮询**，直到在途结束并把它发出去。
          if (pending.safetyTimer === null) {
            var armSafety = function () {
              pending.safetyTimer = setTimeout(function () {
                pending.safetyTimer = null;
                if (pending.queued === null) return;
                if (pending.inFlight) { armSafety(); return; }
                tracePush({ k: "safety-flush", id: pending.queued });
                flush();
              }, 50);
            };
            armSafety();
          }
          return;
        }
        if (immediate === true) {
          flush();
          return;
        }
        if (pending.timer !== null) return;
        pending.timer = setTimeout(function () {
          pending.timer = null;
          flush();
        }, COMMIT_THROTTLE_MS);
      }

      /*
       * ── 引擎接线 ──
       * 四个入口（按下 / 拖动 / 松手 / 键盘）**只改 m.target 与 m.vPtr**，
       * 绝不写 m.x / m.v / m.a —— 这是整套模型的命门：
       * 一旦谁重置了运动状态，就退化成"取消旧动画播新动画"，割裂感立刻回来。
       */
      var motionRef = React.useRef(null);
      var frameRef = React.useRef(null);
      var lastTsRef = React.useRef(0);
      var lastPtrPctRef = React.useRef(null);
      /**
       * **上次 pointermove 的时刻**。单独用一个 ref，不能复用 lastTsRef ——
       * 后者是"上一帧的时刻"（帧循环每帧都改它），拿它算指针速度会得到错的 dt；
       * 而衰减判定要的正是"距上次真实指针事件过了多久"。
       */
      var lastPointerAtRef = React.useRef(0);
      /** 松手后"决定的档位"：吸附过程中档位标签要冻结在它上面，不能跟着中间位置跳。 */
      var snapIndexRef = React.useRef(null);

      function motionParams() {
        // 只看设置：「quick」= 简洁动画（紧参数）/「full」= 完整动画（他的松参数）
        return motionParamsForMode();
      }

      /** 懒建引擎：以当前显示位置为起点（**不是**从 0 或从档位点）。 */
      function ensureMotion() {
        if (motionRef.current === null) {
          var x0 = (draftRef.current !== null && typeof draftRef.current.pct === "number")
            ? draftRef.current.pct : effectivePctRef.current;
          motionRef.current = { x: x0, v: 0, a: 0, target: x0, vPtr: 0 };
        }
        return motionRef.current;
      }

      function publishMotion(m) {
        var count = levelsRef.current.length;
        var idx = draggingRef.current ? indexOfLevel(levelsRef.current, previewIdRef.current) : snapIndexRef.current;
        if (idx === null || idx < 0) idx = indexFromPct(m.x, count);
        var prev = draftRef.current;
        if (prev && prev.pct === m.x && prev.index === idx) return;
        burstOnEntry(partsRef.current, prev ? prev.index : visualRef.current.effectiveIndex, idx, count);
        draftRef.current = { pct: m.x, index: idx };
        draw(m.x, idx);
        tracePush({ k: "s", inst: __cesInstanceId, shown: m.x, eff: effectivePctRef.current,
          w: dragRectRef.current ? Math.round(dragRectRef.current.width) : -1 });
      }

      /**
       * ⚠️ **引擎必须跟随"已生效档位"的变化**（这是一个真实 bug 的修法）。
       *
       * 场景（用户报的"点一下跳到 max"）：
       *   官方模型菜单是 **pane 状态机**（`root` / `model` / `effort`，见
       *   ui-model-selection 的 ModelSelect.tsx）：点进"推理等级"后 `pane='effort'`，
       *   **root 那一整块被替换掉** —— 我们注入的那一行（含滑条）随之不渲染，
       *   用户在那期间**看不到滑条**，也不可能同时拖动。
       *   选完档位回到 root 时，显示的档位已经变了（`effectivePct` 变了）。
       *
       *   而引擎 `x` 只被"滑条自己的操作"更新 —— 它**不知道**官方改了档位。实测：
       *     1) 滑块拖到 max    → 显示 1.0，引擎 x = 1.0
       *     2) 官方菜单选 low  → 显示 1/3（走 effectivePct），**引擎 x 仍是 1.0**
       *     3) 在滑块里点 max  → target=1.0 而 x 已=1.0 → **一帧内 settled**
       *                          → 显示从 1/3 直接跳成 1.0（瞬移，实测跳变 66.67%）
       *   点"显示位置 low"更明显：引擎从错误的 1.0 起点动画，
       *   会**先瞬移回 max 再往下滑**。
       *
       * 修法：**只有在引擎空闲时**（既不在拖动、也不在吸附 → `draftRef.current === null`）
       * 才把引擎对齐到 `effectivePct`。这样：
       *   · 官方改档（引擎空闲）→ 对齐到新档位 → 不再瞬移
       *   · 用户拖动/吸附中 → `draftRef.current !== null` → **不碰引擎**（用户操作优先）
       *
       * ⚠️ 绝不能把这个对齐放进 `ensureMotion()`：`endDrag()` 里也调用 `ensureMotion()`，
       * 而"快速按下即松手"时 `draftRef.current` 还是 null，那时对齐会把
       * `m.target` 改写成当前档位 → 松手算出的落点变成"原地不动" → **写回丢失**
       * （实测：60 次拖动的写回从 ≥1 次变成 0 次）。对齐必须只在"档位真的变了"时发生。
       */
      React.useEffect(function () {
        var m = motionRef.current;
        if (m === null) return;
        if (draftRef.current !== null) return;   // 拖动/吸附中：用户优先
        m.x = effectivePct;
        m.v = 0;
        m.a = 0;
        m.target = effectivePct;
        m.vPtr = 0;
      }, [effectivePct]);

      /**
       * 启动帧循环（幂等：已在跑就直接返回）。
       * dt 用**真实帧间隔**并夹到 MAX_FRAME_DT，避免切标签回来时一帧跳一大段。
       */
      function startFrames() {
        if (frameRef.current !== null) return;
        lastTsRef.current = nowMs();
        var generation = releaseGenRef.current;
        var step = function (ts) {
          if (generation !== releaseGenRef.current || !motionRef.current) return;
          var m = motionRef.current;
          var p = motionParams();
          var dt = Math.min(MAX_FRAME_DT, Math.max(0.001, (ts - lastTsRef.current) / 1000));
          lastTsRef.current = ts;
          m.vPtr = decayPointerSpeed(m.vPtr, (ts - lastPointerAtRef.current) / 1000, POINTER_STALE_S, POINTER_SPEED_TAU);
          motionStep(m, dt, p);
          if (motionSettled(m, p)) {
            m.x = m.target;
            m.v = 0;
            m.a = 0;
            if (!draggingRef.current && visualRef.current.autoLevel) {
              publishMotion(m);
              frameRef.current = null;
              return;
            }
            if (!draggingRef.current && (Math.abs(effectivePctRef.current - m.target) <= 0.001 || holdFramesRef.current++ >= 45)) {
              frameRef.current = null;
              snapIndexRef.current = null;
              draftRef.current = null;
              m.target = m.x = effectivePctRef.current;
              draw(m.x, visualRef.current.effectiveIndex);
              return;
            }
          }
          publishMotion(m);
          frameRef.current = scheduleFrame(step);
        };
        frameRef.current = scheduleFrame(step);
      }

      function pctAt(clientX) {
        var track = trackRef.current;
        if (!track || typeof track.getBoundingClientRect !== "function") return null;
        var rect = dragRectRef.current || (dragRectRef.current = track.getBoundingClientRect());
        var usable = rect.width - KNOB_RADIUS * 2;
        return usable > 0 ? clamp01((clientX - rect.left - KNOB_RADIUS) / usable) : null;
      }

      function swallow(event) {
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      }

      /** 拖动落点：只改 target（**不碰 x/v/a**），并按指针速度更新前馈。 */
      function moveTo(clientX) {
        if (levelCount === 0) return;
        var pct = pctAt(clientX);
        if (pct === null) return;
        var m = ensureMotion();
        // 指针速度（EMA 平滑防抖）：用于前馈 + 松手外推。
        // ⚠️ 时间基准必须用**上次 pointermove 的时刻**（lastPointerAtRef），
        // 不能用 lastTsRef —— 后者是帧循环的帧时刻，两次 pointermove 之间可能夹着
        // 若干帧，拿它算 dt 会把速度算错（实测偏低，导致前馈失效）。
        var now = nowMs();
        var dtPtr = (now - lastPointerAtRef.current) / 1000;
        if (lastPtrPctRef.current !== null && dtPtr > 0.001) {
          var raw = (pct - lastPtrPctRef.current) / dtPtr;
          m.vPtr = m.vPtr * (1 - POINTER_SPEED_EMA) + clampAbs(raw, MOTION.vmax) * POINTER_SPEED_EMA;
        }
        lastPtrPctRef.current = pct;
        lastPointerAtRef.current = now; // ← 记录真实事件时刻（衰减判定也用它）
        // 三种模式的分岔点：只有「快速动画」是**不跟手**的（复刻 Codex，实测如此）。
        var mode = motionMode();
        var fastMode = !autoMode && mode === "fast";
        if (fastMode) {
          // 不跟手：目标永远是"档位格"，指针只在**越过判定线**时才把档位推进一格
          // （前进 1/3、后退 2/3，滞回；见 detentTargetIndex）。
          // 于是观感 = 旋钮停在格子上，一格一格跳，与 Codex 录屏一致。
          var pos = pct * Math.max(1, levelCount - 1);
          var curDetent = detentIndexRef.current;
          if (!(curDetent >= 0)) curDetent = indexFromPct(m.target, levelCount);
          curDetent = detentTargetIndex(pos, curDetent, levelCount, DETENT_THIRD);
          detentIndexRef.current = curDetent;
          m.target = pctFromIndex(curDetent, levelCount);
        } else {
          m.target = pct; // ← 唯一被改的东西
        }
        var idx = fastMode ? detentIndexRef.current : indexFromPct(pct, levelCount);
        if (!autoMode && mode === "smooth") m.target = pctFromIndex(idx, levelCount);
        previewIdRef.current = levels[idx].id;
        // Pointer feedback and release refer to the same displayed ID, even before the next frame.
        publishMotion(m);
        startFrames();
      }

      function endDrag() {
        tracePush({ k: "endDrag-enter", inst: __cesInstanceId, dragging: draggingRef.current, buttonDown: buttonDownRef.current });
        if (!draggingRef.current) return;
        draggingRef.current = false;
        var m = ensureMotion();
        // ⚠️ 这里**必须**读 ref，不能读闭包变量：
        //    窗口级 pointerup 安全网是"挂载时绑定一次"的长寿闭包，直接读闭包里的
        //    levelCount/levels 会永远停在**首次渲染**（那时 levelCount 还是 0）✗ → 每次松手都
        //    release-abort → 不写回 → 显示交还旧档位 = "点一下顿一下"。
        var levelCountNow = levelCountRef.current;
        var levelsNow = levelsRef.current;
        // 档位列表真的为空（从未就绪）时仍然不能落点：indexFromPct(pct, 0) 恒返回 0。
        if (!(levelCountNow > 0) || !levelsNow || levelsNow.length < levelCountNow) {
          tracePush({ k: "release-abort", why: "levelCount=0", mTarget: Math.round(m.target * 10000) / 10000 });
          return;
        }
        var idx = indexOfLevel(levelsNow, previewIdRef.current);
        if (idx < 0) { cancelMotion(); return; }
        snapIndexRef.current = idx;
        m.vPtr = 0;
        if (!autoMode) m.target = pctFromIndex(idx, levelCountNow);
        dragRectRef.current = null;
        if (!autoMode) requestCommit(levelsNow[idx].id, true);
        tracePush({ k: "release", idx: idx, x: m.x, target: m.target });
        publishMotion(m);
        startFrames();
      }

      function onTrackPointerDown(event) {
        if (locked || levelCount === 0 || (event.button !== undefined && event.button !== 0)) return;
        swallow(event);
        draggingRef.current = true;
        buttonDownRef.current = true;
        previewIdRef.current = null;
        dragRectRef.current = null;
        detentIndexRef.current = -1;
        if (motionMode() === "fast") {
          var p0 = pctAt(event.clientX);
          if (p0 !== null && levelCount > 0) detentIndexRef.current = indexFromPct(p0, levelCount);
        }
        holdFramesRef.current = 0;
        snapIndexRef.current = null;
        try {
          if (event.currentTarget && typeof event.currentTarget.setPointerCapture === "function" && event.pointerId !== undefined) {
            event.currentTarget.setPointerCapture(event.pointerId);
          }
        } catch (error) { /* 指针捕获失败不影响拖动 */ }
        // 按下 = **召唤**：目标改成指针位置，但 x/v/a 全部保留（不是"抓住滑块"，没有抓取偏移）。
        lastPtrPctRef.current = null;
        moveTo(event.clientX);
      }

      function onTrackPointerMove(event) {
        if (!draggingRef.current) return;
        // 没按着键 ⇒ 不是拖动（松手瞬间的合并事件 / pointerup 丢失的残留状态）。
        // 只忽略、不结束：在这里 endDrag() 会导致"先往左再回正"那种抽搐。
        if (event && event.buttons === 0 && buttonDownRef.current !== true) return;
        swallow(event);
        moveTo(event.clientX);
      }

      function onKeyDown(event) {
        if (locked || levelCount === 0) return;
        var key = event.key;
        var count = autoMode ? 11 : levelCount;
        var index = draftRef.current !== null ? draftRef.current.index : effectiveIndex;
        if (autoMode) index = indexFromPct(ensureMotion().target, count);
        var next = null;
        if (key === "ArrowLeft" || key === "ArrowDown") next = Math.max(0, index - 1);
        else if (key === "ArrowRight" || key === "ArrowUp") next = Math.min(count - 1, index + 1);
        else if (key === "Home") next = 0;
        else if (key === "End") next = count - 1;
        else return; // Escape / Enter / Tab 交给官方菜单自己处理
        swallow(event);
        if (typeof event.preventDefault === "function") event.preventDefault();
        // 键盘改档：同样**只改目标**，运动状态延续（不瞬移）。
        var m = ensureMotion();
        var targetPct = pctFromIndex(next, count);
        snapIndexRef.current = autoMode ? indexFromPct(targetPct, levelCount) : next;
        m.target = targetPct;
        m.vPtr = 0;
        publishMotion(m);
        startFrames();
        if (!autoMode) requestCommit(levels[next].id, true);
      }

      function cancelMotion() {
        releaseGenRef.current++;
        cancelFrame(frameRef.current);
        frameRef.current = null;
        motionRef.current = null;
        draftRef.current = null;
        previewIdRef.current = null;
        snapIndexRef.current = null;
        dragRectRef.current = null;
        draggingRef.current = buttonDownRef.current = false;
        holdFramesRef.current = 0;
      }

      React.useEffect(function () {
        if (!host || !window.addEventListener) return;
        var invalidate = function () { dragRectRef.current = null; };
        window.addEventListener("resize", invalidate);
        window.addEventListener("scroll", invalidate, true);
        var observer = typeof ResizeObserver === "function" && trackRef.current ? new ResizeObserver(invalidate) : null;
        if (observer) observer.observe(trackRef.current);
        return function () {
          window.removeEventListener("resize", invalidate);
          window.removeEventListener("scroll", invalidate, true);
          if (observer) observer.disconnect();
        };
      }, [host, levelCount > 0]);

      /*
       * 滑条自己的文案也走 locale，和面板共用一套字典（`PRIORITY_NS`）。
       * 以前这里是硬编码中文：面板跟着语言切换，滑条却永远中文 ——
       * 英文界面下就是中英混排。
       *
       * `sliderLabel` 在 locale 字典里没有时会回落到键名本身，
       * 所以这里再兜一层：拿不到就直接用中文原文。
       */
      var sliderText = function (key, fallback) {
        try {
          var bound = ctx && ctx.locale && typeof ctx.locale.bind === "function" ? ctx.locale.bind(PRIORITY_NS) : null;
          if (bound !== null) {
            var value = bound(key);
            if (typeof value === "string" && value.length > 0 && value !== key) return value;
          }
        } catch (error) { /* 回落到中文原文 */ }
        return fallback;
      };

      var tickNodes = levels.map(function (level, t) {
        return React.createElement("span", { key: level.id, className: "ces-tick", "data-ces-part": "tick",
          style: { left: knobOffsetOf(pctFromIndex(t, levelCount)) } });
      });
      var particleNodes = PARTICLES.map(function (p, i) {
        var duration = starDurationFor(i);
        return React.createElement("span", { key: i, className: i % 3 === 0 ? "ces-star ces-glint" : "ces-star", "data-ces-part": "star",
          style: { top: p.y + "%", animationDuration: duration.toFixed(3) + "s", animationDelay: starDelayFor(i, duration).toFixed(3) + "s",
            "--ces-glint-period": (1.7 + 1.4 * starHash01(i,47)) + "s", "--ces-glint-delay": (-3 * starHash01(i,79)) + "s" } },
          React.createElement("span", { className: "ces-star__dot", "data-ces-part": "particle",
            "data-symbol": shapeFor(settings) === "glyph" ? settings.particleGlyph : undefined }));
      });

      var ui = null;
      if (host !== null && host.container && levels.length > 0) {
        ui = ReactDOM.createPortal(
          React.createElement(
            "div",
            {
              className: "ces-inline",
              "data-ces-part": "root",
              "data-motion": settings.motion === "smooth" ? "smooth" : effectiveReducedMotion ? "concise" : "full",
              "data-reached-ticks": settings.reachedTicks,
              "data-shape": shapeFor(settings),
              "data-busy": busy ? "1" : "0",
            },
            levelCount > 0 && React.createElement(
              "div",
              {
                ref: trackRef,
                className: "ces-track",
                "data-ces-part": "track",
                role: "slider",
                tabIndex: locked ? -1 : 0,
                "aria-label": autoMode ? sliderText("sliderAutoLabel", "自动推理等级，滑条仅控制装饰效果") : sliderText("sliderLabel", "推理等级"),
                "aria-valuemin": 0,
                "aria-valuemax": autoMode ? 100 : Math.max(0, levelCount - 1),
                "aria-disabled": locked ? "true" : undefined,
                onPointerDown: onTrackPointerDown,
                onPointerMove: onTrackPointerMove,
                onPointerUp: endDrag,
                onPointerCancel: endDrag,
                onKeyDown: onKeyDown,
                onClick: swallow,
              },
              React.createElement("div", {
                className: "ces-fill",
                "data-ces-part": "fill",
                // 填充宽度 = 到旋钮圆心为止（不是整条轨道）；背景是"左蓝 → 当前位置颜色"的渐变。
              }),
              // 能力层（星云 + 扫光）：透明度 = 能量强度，负责"通电"的渐入。
              React.createElement(
                "div",
                { className: "ces-energy", "data-ces-part": "energy",
                  style: palette ? { background: "linear-gradient(90deg," + settings.startColor + "," + settings.midColor + "," + settings.endColor + ")" } : undefined },
                React.createElement("div", { className: "ces-energy__sweep", "data-ces-part": "sweep" }),
              ),
              // 星星单独一层：不跟星云淡入（否则 high 档星星被星云的 0.5 透明度压得看不见）。
              React.createElement(
                "div",
                {
                  className: "ces-stars",
                  "data-ces-part": "stars",
                  onAnimationIteration: function (event) { nextStarPass(partsRef.current, event); },
                },
                React.createElement("span", { className:"ces-effects", "data-ces-part":"effects", "aria-hidden":"true" }),
                particleNodes,
              ),
              tickNodes,
              React.createElement("span", { className: "ces-burst-plane", "data-ces-part": "burst-plane", "aria-hidden": "true" }),
              React.createElement("div", {
                className: "ces-knob",
                "data-ces-part": "knob",
              }),
            ),
            errorMessage !== null
              ? React.createElement("div", { className: "ces-error", "data-ces-part": "error", role: "status" }, errorMessage)
              : null,
          ),
          host.container,
        );
      }

      // 锚点：不可见、不占位，只用来(1)拿住插槽给的 sessionId 上下文 (2)反查自己的 composer。
      return React.createElement("span", {
        ref: anchorRef,
        hidden: true,
        "data-ces-part": "anchor",
        "aria-hidden": "true",
      }, ui);
    }

    /* ════════════════════════════ 插件接线 ════════════════════════════ */

    /**
     * 三个服务都是官方客户端插件已经在用的（slots 不必说；sessions 与 modelDirectories
     * 是 client-ui-model-selection / client-ui-workspace 的既有注入面）。
     * 这里刻意**不**注入 theme：多声明一个可能不存在的服务会让 fiber 停在 PENDING。
     *
     * ⚠️ 补充 `remote` / `remote.session`（参考实现的事故 #2）：
     *    接管官方那一席之后，本插件成了 `directoryFor()` 的**唯一调用方** —— Cordis 的服务访问
     *    跟着**调用方 ctx** 走，少声明这两个服务时，目录解析会在"会话作用域/绑定尚未就绪"时长期
     *    失败 → `modelDirectories.directoryFor(sessionId)` 拿不到目录 → **档位列表为空**
     *    （实测 `levelCount = 0`）→ 于是：拖动不开始 / 落点算成第 0 档 / 松手写回被放弃
     *    → 显示交还时跳一大截（用户看到的"松手抽搐 / 乱跳"就是这个）。
     *
     * `locale` 也在这里声明：面板本来就走 `ctx.locale`（`PRIORITY_NS` 的字典）。
     * 少了它，`ctx.locale` 在 `apply` 里其实是 undefined，只能靠
     * `document.documentElement.lang` 兜底，属于"碰巧没崩"。
     */
    var inject = ["slots", "sessions", "modelDirectories", "remote", "remote.session", "locale"];

    function applyEffortSlider(ctx) {
      installStyles();
      try {
        ctx.slots.inject(SLOT_NAME, function () {
          return ctx.slots.register(
            {
              name: SLOT_NAME,
              id: ENTRY_ID,
              order: ENTRY_ORDER,
              label: function () { return "Reasoning effort"; },
              // 会话 id 的第二条来路（标准 props 一般已经带了；两条都走 props.sessionId）。
              inject: function (sessionId) { return { sessionId: sessionId }; },
            },
            function SlotComponent(props) {
              return React.createElement(CodexEffortSlider, Object.assign({}, props, { __ctx: ctx }));
            },
          );
        });
      } catch (error) {
        // 注册失败只意味着这块控件不出现，绝不能连累宿主输入区。
        try { console.error("[dsh-model-priority] 插槽注册失败，控件不会出现：", error); } catch (e) { /* 忽略 */ }
      }
    }

    /**
     * The plugin's public entry point.
     *
     * It runs the reasoning-slider half exactly as its original package does, then
     * adds this plugin's own settings page. The slider half is unchanged code: it
     * mounts into the official model menu, which is the only way that control can
     * appear at all.
     */
    exports.apply = function apply(ctx) {
      applyEffortSlider(ctx);
      try {
        if (typeof __dshPriorityApplySettings === "function") __dshPriorityApplySettings(ctx);
      } catch (error) {
        // The settings page is additive: losing it must not break the slider.
        try { console.error("[dsh-model-priority] settings page failed:", error); } catch (e) { /* ignore */ }
      }
    };
    exports.inject = inject;
    // 离线测试用的接缝（纯函数 + 桥 + 组件本身）。运行时无副作用。
    exports.__internals = {
      CSS: CSS,
      SLOT_NAME: SLOT_NAME,
      ENTRY_ID: ENTRY_ID,
      PARTICLES: PARTICLES,
      ROW_PADDING_BLOCK: ROW_PADDING_BLOCK,
      EFFORT_ROW_LABELS: EFFORT_ROW_LABELS,
      CodexEffortSlider: CodexEffortSlider,
      createMenuBridge: createMenuBridge,
      findEffortRow: findEffortRow,
      firstSpanText: firstSpanText,
      levelsOf: levelsOf,
      resolveLevels: resolveLevels,
      modelOf: modelOf,
      effectiveEffortId: effectiveEffortId,
      indexOfLevel: indexOfLevel,
      indexFromPct: indexFromPct,
      pctFromIndex: pctFromIndex,
      detentTargetIndex: detentTargetIndex,
      DETENT_THIRD: DETENT_THIRD,
      energyFor: energyFor,
      speedFor: speedFor,
      particleCountFor: particleCountFor,
      starCountFor: starCountFor,
      starLayerOpacityFor: starLayerOpacityFor,
      starBrightnessFor: starBrightnessFor,
      starDurationFor: starDurationFor,
      starDelayFor: starDelayFor,
      starHash01: starHash01,
      STARFIELD_DURATION_MEAN: STARFIELD_DURATION_MEAN,
      STARFIELD_DURATION_FIXED: STARFIELD_DURATION_FIXED,
      STARFIELD_DURATION_SPREAD: STARFIELD_DURATION_SPREAD,
      STARFIELD_MIN: STARFIELD_MIN,
      GOLDEN_RATIO: GOLDEN_RATIO,
      MAX_SPEED_FACTOR: MAX_SPEED_FACTOR,
      REDUCED_MOTION_SLOWDOWN: REDUCED_MOTION_SLOWDOWN,
      readSettings: readSettings,
      writeSettings: writeSettings,
      normalizeSettings: normalizeSettings,
      schemaDefaults: schemaDefaults,
      motionMode: motionMode,
      motionParamsForMode: motionParamsForMode,
      tracePush: tracePush,
      dumpTrace: dumpTrace,
      traceClear: traceClear,
      SETTINGS_SCHEMA: SETTINGS_SCHEMA,
      SETTINGS_VERSION: SETTINGS_VERSION,
      SETTINGS_KEY: SETTINGS_KEY,
      SETTINGS_EVENT: SETTINGS_EVENT,
      MIN_HEIGHT_SLOTS: MIN_HEIGHT_SLOTS,
      paletteFor: paletteFor,
      fillColorFor: fillColorFor,
      fillBackgroundFor: fillBackgroundFor,
      valueColorFor: valueColorFor,
      isOffLevel: isOffLevel,
      findValueElement: findValueElement,
      findSeatEffort: findSeatEffort,
      knobOffsetOf: knobOffsetOf,
      KNOB_RADIUS: KNOB_RADIUS,
      KNOB_SIZE: KNOB_SIZE,
      TRACK_HEIGHT: TRACK_HEIGHT,
      BASE_SPEEDUP: BASE_SPEEDUP,
      ENERGY_START: ENERGY_START,
      ENERGY_END: ENERGY_END,
      clamp01: clamp01,
      installStyles: installStyles,
      // ── 聊天框模型菜单的作用域标记（非全局"更大字体"的前提）──
      dmpLargerCss: dmpLargerCss,
      dmpMarkComposerMenus: dmpMarkComposerMenus,
      dmpWatchComposerMenus: dmpWatchComposerMenus,
      dmpApplyLargerMenu: dmpApplyLargerMenu,
      // ── 连续运动引擎（导出是为了让测试能注入固定 dt 精确断言）──
      MOTION: MOTION,
      MOTION_REDUCED: MOTION_REDUCED,
      MOTION_FAST: MOTION_FAST,
      MOTION_SMOOTH: MOTION_SMOOTH,
      RELEASE_PROJECT_S: RELEASE_PROJECT_S,
      POINTER_SPEED_EMA: POINTER_SPEED_EMA,
      POINTER_STALE_S: POINTER_STALE_S,
      POINTER_SPEED_TAU: POINTER_SPEED_TAU,
      motionStep: motionStep,
      motionSettled: motionSettled,
      decayPointerSpeed: decayPointerSpeed,
      releaseIndexFor: releaseIndexFor,
      clampAbs: clampAbs,
    };

    /* ────────────────────────────────────────────────────────────────────
     * Settings page for dsh-model-priority.
     *
     * Everything below is this plugin's own work. The slider half above is the
     * reference implementation from dsh-codex-effort-slider (MIT), carried over
     * and adapted so it keeps working exactly as it did in its own package.
     * ──────────────────────────────────────────────────────────────────── */

    var PRIORITY_NS = "dsh-model-priority";
    var PRIORITY_STATE_URL = "/dsh-model-priority/state";
    var PRIORITY_RESET_URL = "/dsh-model-priority/reset-usage";
    var PRIORITY_CHECK_ON = "#1f6feb";
    var PRIORITY_CHECK_OFF = "#8b949e";

    var PRIORITY_CSS = [
      ".dmp-root{margin-top:22px;padding-top:18px;border-top:1px solid var(--dsw-alias-border-l1)}",
      ".dmp-panel{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}",
      ".dmp-head{padding:14px 16px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);display:flex;flex-direction:column;gap:4px}",
      ".dmp-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0}",
      ".dmp-sub{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);margin:0}",
      ".dmp-body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:12px}",
      ".dmp-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}",
      ".dmp-card-head{padding:9px 12px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:2px}",
      ".dmp-card-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0}",
      ".dmp-card-desc{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary);margin:0}",
      ".dmp-card-body{padding:11px 12px;display:flex;flex-direction:column;gap:9px}",
      ".dmp-card-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}",
      ".dmp-section{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}",
      ".dmp-section-head{padding:9px 12px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:2px}",
      ".dmp-section-body{padding:12px;display:flex;flex-direction:column;gap:11px}",
      "@media (max-width:720px){.dmp-card-row{grid-template-columns:1fr}}",
      ".dmp-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
      ".dmp-row-actions{margin-bottom:2px}",
      ".dmp-toggle{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none}",
      ".dmp-btn{font:inherit;font-size:12px;padding:5px 11px;border-radius:7px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}",
      ".dmp-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}",
      ".dmp-btn:disabled{opacity:.5;cursor:not-allowed}",
      ".dmp-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}",
      ".dmp-hint{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary)}",
      ".dmp-strategy{display:flex;gap:6px;flex-wrap:wrap}",
      ".dmp-seg{font:inherit;font-size:12px;padding:5px 11px;cursor:pointer;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}",
      ".dmp-seg.on{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);font-weight:600;box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}",
      // No border here: the section frame is the only enclosing border, and each
      // provider card draws its own. A border here would nest two frames.
      ".dmp-group{display:flex;flex-direction:column;gap:8px}",
      ".dmp-prov{border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}",
      ".dmp-prov-head{display:flex;align-items:center;gap:9px;padding:9px 12px;background:var(--dsw-alias-bg-layer-2)}",
      /* 供应商行的合计：宽度/对齐刻意和下面模型行的 .dmp-quota / .dmp-used 一致，
         这样"限额""已用"两列在头部和每一行之间是竖直对齐的。 */
      ".dmp-prov-quota{font-size:11px;color:var(--dsw-alias-label-secondary);justify-content:flex-end;padding-right:0}",
      ".dmp-prov-used{font-size:11px;font-weight:600;color:var(--dsw-alias-label-primary)}",
      ".dmp-grip{width:14px;flex:none;cursor:grab;color:var(--dsw-alias-state-idle-primary);font-size:13px;line-height:1;text-align:center}",
      ".dmp-rank{font-size:11px;min-width:16px;flex:none;text-align:center;color:var(--dsw-alias-label-secondary)}",
      ".dmp-pname{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".dmp-arrows{display:flex;gap:3px;flex:none}",
      ".dmp-arrow{font:inherit;font-size:11px;line-height:1;width:22px;height:22px;display:grid;place-items:center;cursor:pointer;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}",
      ".dmp-arrow:disabled{opacity:.35;cursor:not-allowed}",
      ".dmp-cols{display:flex;align-items:flex-end;gap:9px;padding:9px 12px 6px;font-size:12px;font-weight:600;letter-spacing:.01em;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1)}",
      // Column widths here mirror the widths on the model rows below, so each
      // label sits above its own column.
      ".dmp-col-model{flex:1;min-width:0}",
      ".dmp-col-quota{width:96px;flex:none;text-align:right}",
      ".dmp-col-used{width:72px;flex:none;text-align:right}",
      ".dmp-col-reset{width:34px;flex:none;text-align:right}",
      ".dmp-col-move{width:49px;flex:none}",
      ".dmp-models{display:flex;flex-direction:column;padding:3px 0}",
      ".dmp-model{display:flex;align-items:center;gap:9px;padding:5px 12px;font-size:12px;background:var(--dsw-alias-bg-layer-1)}",
      ".dmp-model:hover{background:var(--dsw-alias-bg-layer-2)}",
      ".dmp-mname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}",
      ".dmp-model.off .dmp-mname{color:var(--dsw-alias-state-idle-primary);text-decoration:line-through}",
      ".dmp-models.muted{opacity:.45}",
      ".dmp-quota{width:96px;flex:none;display:flex;align-items:center;justify-content:flex-end}",
      /* 限额输入框：整体保持"亮"——文字与 placeholder 同一个主文字色。
         placeholder 默认是灰的，看起来像输入框没激活，所以单独把它提亮到
         label-primary 的 78%，既不是暗灰、又仍与真实输入值略有区分。 */
      ".dmp-quota input{width:64px;font:inherit;font-size:11px;padding:3px 5px;border-radius:5px;text-align:right;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}",
      ".dmp-quota input::placeholder{color:var(--dsw-alias-label-primary);opacity:.78}",
      ".dmp-quota input:focus{border-color:var(--dsw-alias-brand-primary);outline:none}",
      ".dmp-used{width:72px;flex:none;text-align:right;font-size:11px;color:var(--dsw-alias-label-secondary)}",
      ".dmp-exhausted{color:var(--dsw-alias-state-error-primary);font-size:11px;white-space:nowrap}",
      ".dmp-reset{width:24px;height:19px;flex:none;font:inherit;font-size:11px;line-height:1;padding:0;border-radius:5px;cursor:pointer;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}",
      ".dmp-reset:disabled{opacity:.4;cursor:not-allowed}",
      ".dmp-empty{font-size:12px;color:var(--dsw-alias-label-secondary);padding:16px;text-align:center;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px}",
      ".dmp-status{font-size:12px;color:var(--dsw-alias-label-secondary)}",
      ".dmp-status.error{color:var(--dsw-alias-state-error-primary)}",
      ".dmp-modal-backdrop{position:fixed;inset:0;z-index:200;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)}",
      /* The dialog is a card that floats: same radius, border, layers and type
         as .dmp-card, so the two surfaces cannot drift apart. */
      /* 对话框背景：原来用 bg-overlay（深色主题下是 neutral-700，比标题底还亮，
         看着发银发灰）。改用 bg-layer-2 —— 深色主题下是 neutral-850，比层 1
         深一档、比标题文字（label-primary）明显淡，正好是"只比标题暗一点"。
         再叠一层极淡的遮罩，让它在任何主题下都比背后的卡片更沉。 */
      ".dmp-modal{width:min(420px,92vw);max-height:80vh;overflow:auto;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));background-image:linear-gradient(rgba(0,0,0,.14),rgba(0,0,0,.14));box-shadow:0 16px 48px rgba(0,0,0,.4)}",
      /* 对话框里的输入控件也跟着沉一档，否则会和背景糊在一起。 */
      ".dmp-modal .dmp-btn,.dmp-modal .dmp-seg,.dmp-modal .dmp-reset-appearance{background:var(--dsw-alias-bg-layer-1)}",
      ".dmp-modal .dmp-btn:hover:not(:disabled),.dmp-modal .dmp-seg:hover,.dmp-modal .dmp-reset-appearance:hover{background:var(--dsw-alias-bg-layer-2)}",
      ".dmp-modal .dmp-glyph{background:var(--dsw-alias-bg-layer-1)}",
      ".dmp-modal .dmp-card-head{border-radius:11px 11px 0 0}",
      ".dmp-modal-head{align-items:center;justify-content:space-between;flex-direction:row}",
      ".dmp-modal-close{font:inherit;font-size:16px;line-height:1;width:24px;height:24px;flex:none;border:none;border-radius:6px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-secondary)}",
      ".dmp-modal-close:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}",
      ".dmp-modal .dmp-card-body{gap:14px}",
      ".dmp-line{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:26px}",
      // The trailing control sits at the right edge of the card, not glued to the label.
      ".dmp-line > .dmp-toggle{flex:1 1 auto;min-width:0}",
      ".dmp-line > .dmp-trail{margin-left:auto;flex:0 0 auto}",
      ".dmp-trail{flex:none}",
      ".dmp-line .dmp-btn{font-size:12px;padding:5px 11px}",
      ".dmp-line .dmp-seg{font-size:12px;padding:5px 11px}",
      ".dmp-line .dmp-seg:disabled{opacity:.45;cursor:not-allowed}",
      /* The advanced dialog's field: a label above its control group. */
      ".dmp-field{display:flex;flex-direction:column;gap:7px}",
      /* ── Slider appearance controls in the Advanced dialog ────────────────
         The colour pickers are the native ones (a 40x24 swatch, same as the
         slider's own panel used), so there is no second colour model here. */
      ".dmp-colors{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}",
      ".dmp-color{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--dsw-alias-label-secondary)}",
      ".dmp-color input{width:100%;height:24px;padding:1px;cursor:pointer;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}",
      ".dmp-glyph{width:100%;font:inherit;font-size:12px;padding:4px 7px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}",
      ".dmp-glyph:disabled{opacity:.45;cursor:not-allowed}",
      ".dmp-effects{display:grid;grid-template-columns:1fr 1fr;gap:8px 12px}",
      ".dmp-effects .dmp-toggle{font-size:11px}",
      ".dmp-reset-appearance{align-self:flex-start;font:inherit;font-size:11px;padding:4px 10px;border-radius:6px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}",
      ".dmp-reset-appearance:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}",
      ".dmp-modal .dmp-card-body{overflow:visible}",
      /* ── 应用内询问框（替代 window.confirm）──────────────────────────
         和「高级设置」共用 .dmp-modal 外壳，这里只补"正文 + 按钮行"的排版。
         按钮行右对齐，取消在左、确认在右，和系统对话框的习惯一致。 */
      ".dmp-ask{width:min(400px,92vw)}",
      ".dmp-ask-body{margin:0;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-primary);white-space:pre-line}",
      ".dmp-ask-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;padding-top:2px}",
      ".dmp-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600;box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}",
      ".dmp-btn-primary:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}",
    ].join("");

    function installPriorityStyles() {
      try {
        if (typeof document === "undefined" || !document.head) return;
        var id = "dsh-model-priority/settings.css";
        var existing = document.querySelector('style[data-plugin-css="' + id + '"]');
        if (existing) {
          // Replace the contents: returning early here meant edited CSS never
          // reached the page after a reload.
          if (existing.textContent !== PRIORITY_CSS) existing.textContent = PRIORITY_CSS;
          return;
        }
        var tag = document.createElement("style");
        tag.setAttribute("data-plugin-css", id);
        tag.textContent = PRIORITY_CSS;
        document.head.appendChild(tag);
      } catch (error) {
        /* styles are optional */
      }
    }

    function PriorityCheckbox(props) {
      var checked = props.checked === true;
      var disabled = props.disabled === true;
      return React.createElement("span", {
        role: "checkbox",
        "aria-checked": checked ? "true" : "false",
        "aria-disabled": disabled ? "true" : "false",
        title: props.title,
        tabIndex: disabled ? -1 : 0,
        style: {
          width: 15,
          height: 15,
          flex: "0 0 auto",
          boxSizing: "border-box",
          borderRadius: 3,
          border: "1.5px solid " + (checked ? PRIORITY_CHECK_ON : PRIORITY_CHECK_OFF),
          backgroundColor: checked ? PRIORITY_CHECK_ON : "transparent",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.4 : 1,
          padding: 0,
          margin: 0,
          lineHeight: 0,
          userSelect: "none",
        },
        onClick: function (event) {
          event.stopPropagation();
          if (!disabled) props.onChange(!checked);
        },
        onKeyDown: function (event) {
          if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (!disabled) props.onChange(!checked);
          }
        },
      }, checked
        ? React.createElement("svg", {
          width: 10,
          height: 10,
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
          style: { display: "block" },
        }, React.createElement("path", {
          d: "M3 8.5l3.4 3.4L13 5",
          fill: "none",
          stroke: "#ffffff",
          strokeWidth: 2.8,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        }))
        : null);
    }

    var PRIORITY_BUILTIN_NAMES = {
      "deepseek-account": "providerDeepseekAccount",
      "deepseek-official": "providerDeepseek",
    };

    function priorityFormat(value) {
      if (!value) return "0";
      if (value >= 1e6) return (value / 1e6).toFixed(value % 1e6 === 0 ? 0 : 1) + "M";
      if (value >= 1e3) return (value / 1e3).toFixed(value % 1e3 === 0 ? 0 : 1) + "K";
      return String(value);
    }

    /**
     * 限额输入框的"正在输入"草稿。
     *
     * 为什么需要它：输入框的值来自 `model.quotaTokens`（宿主状态），而用户
     * 清空输入框时那个值必须暂时**不等于**任何数字 —— 否则 React 会立刻把
     * "0" 写回去，用户永远删不掉。草稿只活在组件里，失焦时落成 0。
     *
     * 键是 `providerIndex:modelIndex`：列表重排时草稿跟着那一行走，不会串到
     * 别的模型上。存 `null` 表示"没有草稿"。
     */
    var quotaDrafts = {};

    function quotaDraftKey(providerIndex, modelIndex) {
      return providerIndex + ":" + modelIndex;
    }

    /** 供应商总限额那一行的草稿键（和模型行区分开，用前缀 p）。 */
    function providerDraftKey(providerIndex) {
      return "p" + providerIndex;
    }

    /** 读某一行的草稿；没有草稿返回 null。 */
    function quotaDraftOf(key) {
      return Object.prototype.hasOwnProperty.call(quotaDrafts, key) ? quotaDrafts[key] : null;
    }
    function setQuotaDraft(key, value) {
      if (value === null || value === undefined) delete quotaDrafts[key];
      else quotaDrafts[key] = value;
    }

    function priorityClone(state) {
      return Object.assign({}, state, {
        providers: (state.providers || []).map(function (entry) {
          return Object.assign({}, entry, {
            models: (entry.models || []).map(function (model) { return Object.assign({}, model); }),
          });
        }),
      });
    }
    function PriorityPanel(props) {
      var t = props.t;
      var stateHook = React.useState(undefined);
      var state = stateHook[0];
      var setState = stateHook[1];
      var statusHook = React.useState(undefined);
      var status = statusHook[0];
      var setStatus = statusHook[1];
      var errorHook = React.useState(undefined);
      var error = errorHook[0];
      var setError = errorHook[1];
      var busyHook = React.useState(false);
      var busy = busyHook[0];
      var setBusy = busyHook[1];
      var dragRef = React.useRef(undefined);
      var advancedHook = React.useState(false);
      var advanced = advancedHook[0];
      var setAdvanced = advancedHook[1];

      /*
       * 应用内对话框，替代 window.confirm。
       *
       * 原生 confirm 是浏览器/Electron 的窗口，配色、圆角、字体都跟设置页
       * 完全无关，夹在一堆卡片中间非常突兀。这里用一个状态 + Promise：
       * `askDialog(spec)` 把描述塞进 state 并返回 Promise，用户点某个按钮时
       * 用该按钮的 value 兑现。调用方拿到的仍然是"等用户回答"，只是画在了
       * 页面里，样式复用 .dmp-modal（和「高级设置」同一个外壳）。
       */
      var dialogHook = React.useState(null);
      var dialog = dialogHook[0];
      var setDialog = dialogHook[1];
      var dialogResolveRef = React.useRef(null);

      function askDialog(spec) {
        return new Promise(function (resolve) {
          dialogResolveRef.current = resolve;
          setDialog(spec);
        });
      }

      function closeDialog(value) {
        var resolve = dialogResolveRef.current;
        dialogResolveRef.current = null;
        setDialog(null);
        if (typeof resolve === "function") resolve(value);
      }

      function flash(message) {
        setStatus(message);
        setTimeout(function () { setStatus(undefined); }, 1800);
      }

      function load() {
        fetch(PRIORITY_STATE_URL, { credentials: "same-origin" })
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (data) { setState(data.state); dmpApplyVisualOptions(data.state); setError(undefined); })
          .catch(function (err) { setError(String(err && err.message || err)); });
      }

      React.useEffect(load, []);

      function commit(next) {
        setState(next);
        setBusy(true);
        fetch(PRIORITY_STATE_URL, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(next),
        })
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (data) { setState(data.state); dmpApplyVisualOptions(data.state); setError(undefined); flash(t("saved")); })
          .catch(function (err) { setError(String(err && err.message || err)); })
          .then(function () { setBusy(false); });
      }

      /**
       * 应用一次修改。
       *
       * ⚠️ 副作用（`commit` → POST）**绝不能**放进 `setState` 的更新器里：
       * React 18 严格模式会把更新器调用两次，等于每次改配置发两次请求、
       * 闪两次"已保存"。这里先基于当前 `state` 克隆出草稿、发出请求，
       * 再把结果交给 `setState`（只做赋值，纯函数）。
       */
      function patch(mutator) {
        if (!state) return;
        var draft = priorityClone(state);
        mutator(draft);
        commit(draft);
      }

      function moveProvider(from, to) {
        if (from === to || from < 0 || to < 0) return;
        patch(function (draft) {
          if (to >= draft.providers.length) return;
          var item = draft.providers.splice(from, 1)[0];
          draft.providers.splice(to, 0, item);
        });
      }

      function moveModel(providerIndex, from, to) {
        if (from === to || from < 0 || to < 0) return;
        patch(function (draft) {
          var models = draft.providers[providerIndex] && draft.providers[providerIndex].models;
          if (!models || to >= models.length) return;
          var item = models.splice(from, 1)[0];
          models.splice(to, 0, item);
        });
      }

      function resetModelUsage(providerIndex, modelIndex) {
        var entry = state && state.providers && state.providers[providerIndex];
        var target = entry && entry.models && entry.models[modelIndex];
        if (!target) return;
        var spent = target.usedTokens || 0;
        var capped = target.quotaTokens > 0;
        var remaining = capped ? Math.max(0, target.quotaTokens - spent) : 0;

        var apply = function (shrink) {
          patch(function (draft) {
            var model = draft.providers[providerIndex] && draft.providers[providerIndex].models[modelIndex];
            if (!model) return;
            if (shrink) model.quotaTokens = remaining;
            model.usedTokens = 0;
            model.exhausted = false;
            model.enabled = true;
          });
          setQuotaDraft(quotaDraftKey(providerIndex, modelIndex), null);
          flash(shrink ? t("resetShrunk") : t("resetDone"));
        };

        // 没设限额就没有"要不要下调限额"这个问题，直接重置。
        if (!capped) { apply(false); return; }
        askDialog({
          title: t("resetAskShrinkTitle"),
          body: t("resetAskShrinkBody")
            .replace("{used}", priorityFormat(spent))
            .replace("{left}", priorityFormat(remaining)),
          actions: [
            { value: "cancel", label: t("dialogCancel"), kind: "ghost" },
            { value: "only", label: t("resetAskShrinkOnly"), kind: "primary" },
            { value: "shrink", label: t("resetAskShrinkBoth"), kind: "primary" },
          ],
        }).then(function (choice) {
          if (choice === "only") apply(false);
          else if (choice === "shrink") apply(true);
        });
      }

      function resetProviderUsage(providerIndex) {
        patch(function (draft) {
          var entry = draft.providers[providerIndex];
          if (!entry) return;
          for (var i = 0; i < entry.models.length; i += 1) {
            entry.models[i].usedTokens = 0;
            entry.models[i].exhausted = false;
            entry.models[i].enabled = true;
          }
        });
        flash(t("resetDone"));
      }

      /**
       * 某个供应商的合计：所有模型的已用与限额之和。
       *
       * 限额按"设了才算"统计 —— 一个模型限额为 0 表示不限额，把它当 0 加进
       * 合计是对的（不贡献上限），但如果**所有**模型都不限额，合计就是 0，
       * 界面显示成"不限额"而不是"0 M"。
       */
      function providerTotals(provider) {
        var used = 0;
        var quota = 0;
        var capped = false;
        var models = (provider && provider.models) || [];
        for (var i = 0; i < models.length; i += 1) {
          used += models[i].usedTokens || 0;
          if (models[i].quotaTokens > 0) {
            quota += models[i].quotaTokens;
            capped = true;
          }
        }
        return { used: used, quota: capped ? quota : 0, capped: capped };
      }

      /** 把所有限额清零：模型自己的、以及供应商的总限额（= 全部改为不限额）。 */
      function resetAllQuotas() {
        patch(function (draft) {
          for (var i = 0; i < draft.providers.length; i += 1) {
            draft.providers[i].quotaTokens = 0;
            setQuotaDraft(providerDraftKey(i), null);
            var models = draft.providers[i].models || [];
            for (var j = 0; j < models.length; j += 1) {
              models[j].quotaTokens = 0;
              setQuotaDraft(quotaDraftKey(i, j), null);
            }
          }
        });
        flash(t("quotaResetAll"));
      }

      function resetAllUsage() {
        setBusy(true);
        fetch(PRIORITY_RESET_URL, { method: "POST", credentials: "same-origin" })
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (data) { setState(data.state); flash(t("resetDone")); })
          .catch(function (err) { setError(String(err && err.message || err)); })
          .then(function () { setBusy(false); });
      }

      function displayName(provider) {
        var key = PRIORITY_BUILTIN_NAMES[provider.provider];
        if (key) {
          var localized = t(key);
          if (typeof localized === "string" && localized.length > 0 && localized !== key) return localized;
        }
        return provider.name || provider.provider;
      }

      function onDrop(kind, providerIndex, index) {
        var drag = dragRef.current;
        dragRef.current = undefined;
        if (!drag || drag.kind !== kind) return;
        if (kind === "provider") moveProvider(drag.index, index);
        else if (drag.providerIndex === providerIndex) moveModel(providerIndex, drag.index, index);
      }

      var title = React.createElement("p", { className: "dmp-title" }, t("title"));

      if (!state) {
        return React.createElement("div", { className: "dmp-root" },
          React.createElement("div", { className: "dmp-panel" },
            React.createElement("div", { className: "dmp-head" }, title),
            React.createElement("div", { className: "dmp-body" },
              React.createElement("p", { className: error ? "dmp-status error" : "dmp-status" },
                error ? t("loadFailed").replace("{error}", error) : t("loading")))));
      }

      var providers = state.providers || [];

      function setAll(enabled) {
        patch(function (draft) {
          for (var i = 0; i < draft.providers.length; i += 1) {
            draft.providers[i].enabled = enabled;
            for (var j = 0; j < draft.providers[i].models.length; j += 1) {
              draft.providers[i].models[j].enabled = enabled;
            }
          }
        });
      }

      /** 当前关着的模型（不管是手动关的，还是被限额停用的）。 */
      function disabledModels() {
        var out = [];
        var list = (state && state.providers) || [];
        for (var i = 0; i < list.length; i += 1) {
          var models = list[i].models || [];
          for (var j = 0; j < models.length; j += 1) {
            if (models[j].enabled !== true) out.push({ p: i, m: j, exhausted: models[j].exhausted === true });
          }
        }
        return out;
      }

      /**
       * 一次性启用**所有**关着的模型。
       *
       * 分两种处理：
       *   · 被限额停用的 —— 连限额一起清零。否则它们下一次请求就会再次超限、
       *     再次被停用，开关看起来像坏的。
       *   · 手动关闭的 —— 只打开开关，**不动限额**（用户没要求改限额）。
       *
       * 顺带把输入草稿清空，让被清零的那些行立刻显示空。
       */
      function enableAllModels() {
        var targets = disabledModels();
        if (targets.length === 0) { flash(t("noDisabledModels")); return; }
        var cleared = 0;
        patch(function (draft) {
          for (var i = 0; i < targets.length; i += 1) {
            var entry = draft.providers[targets[i].p];
            var model = entry && entry.models && entry.models[targets[i].m];
            if (!model) continue;
            model.enabled = true;
            model.exhausted = false;
            if (targets[i].exhausted) {
              model.quotaTokens = 0;
              setQuotaDraft(quotaDraftKey(targets[i].p, targets[i].m), null);
              cleared += 1;
            }
          }
        });
        flash(cleared > 0
          ? t("enabledAllWithClear").replace("{n}", String(targets.length)).replace("{c}", String(cleared))
          : t("enabledAll").replace("{n}", String(targets.length)));
      }

      function renderModel(provider, providerIndex, model, modelIndex) {
        var classes = "dmp-model" + (model.enabled ? "" : " off");
        return React.createElement("div", {
          key: provider.provider + "::" + model.model,
          className: classes,
          draggable: provider.enabled,
          onDragStart: function (event) {
            event.stopPropagation();
            dragRef.current = { kind: "model", providerIndex: providerIndex, index: modelIndex };
            try { event.dataTransfer.effectAllowed = "move"; } catch (e) {}
          },
          onDragOver: function (event) {
            var drag = dragRef.current;
            if (!drag || drag.kind !== "model" || drag.providerIndex !== providerIndex) return;
            event.preventDefault();
            event.stopPropagation();
          },
          onDrop: function (event) {
            event.preventDefault();
            event.stopPropagation();
            onDrop("model", providerIndex, modelIndex);
          },
          onDragEnd: function () { dragRef.current = undefined; },
        },
        React.createElement("span", { className: "dmp-grip", title: t("dragToReorder") }, "\u283F"),
        PriorityCheckbox({
          checked: model.enabled,
          disabled: !provider.enabled,
          title: model.enabled ? t("disableModel") : t("enableModel"),
          onChange: function (checked) {
            /*
             * 重新启用一个**已达限额而被自动停用**的模型时：先说明情况，再把
             * 限额清零。理由是这个模型的额度已经用光，若只把开关打开、限额
             * 不动，它会在下一次请求后立刻又被停用 —— 用户会以为开关坏了。
             *
             * 用应用内对话框而不是 window.confirm：原生窗口的配色和字体跟设置
             * 页完全无关，夹在卡片中间很突兀。
             */
            if (checked && model.exhausted === true) {
              askDialog({
                title: t("reEnableExhaustedTitle"),
                body: t("reEnableExhaustedBody"),
                // 顺序：取消 / 启用全部 / 只启用这个。
                // 「启用全部模型」是批量操作，不该抢单个操作的高亮，所以用 ghost。
                actions: [
                  { value: "cancel", label: t("dialogCancel"), kind: "ghost" },
                  { value: "all", label: t("enableAllModels"), kind: "ghost" },
                  { value: "one", label: t("reEnableExhaustedOne"), kind: "primary" },
                ],
              }).then(function (choice) {
                if (choice === "one") {
                  patch(function (draft) {
                    var target = draft.providers[providerIndex] && draft.providers[providerIndex].models[modelIndex];
                    if (!target) return;
                    target.enabled = true;
                    target.exhausted = false;
                    target.quotaTokens = 0;
                    target.disabledBy = "";
                  });
                  // 清掉这一行可能残留的输入草稿，让输入框立刻显示空（= 不限额）。
                  setQuotaDraft(quotaDraftKey(providerIndex, modelIndex), null);
                  flash(t("quotaCleared"));
                  return;
                }
                if (choice === "all") enableAllModels();
              });
              return;
            }
            patch(function (draft) {
              var target = draft.providers[providerIndex] && draft.providers[providerIndex].models[modelIndex];
              if (!target) return;
              target.enabled = checked;
              // 记下"是谁关的"：手动 → manual，这样以后调限额不会把它偷偷打开。
              target.disabledBy = checked ? "" : "manual";
              if (checked) target.exhausted = false;
            });
          },
        }),
        React.createElement("span", { className: "dmp-mname", title: model.model },
          model.name || model.model,
          model.exhausted ? React.createElement("span", { className: "dmp-exhausted" }, " \u00b7 " + t("quotaReached")) : null),
        React.createElement("span", { className: "dmp-quota" },
          /*
           * 限额输入框：**受控但允许空串**。
           *
           * 以前 value 直接写成 `quotaTokens > 0 ? ... : 0`，于是清空后立刻被
           * 填回 0，用户得先删掉那个 0 才能输入 —— 这正是"默认还有个零"的由来。
           *
           * 现在：空串就是空串（显示 placeholder 0，不占位），只有失焦时才把
           * 空值落成 0。聚焦时自动选中全部，直接打字即可覆盖。
           */
          React.createElement("input", {
            type: "number",
            min: 0,
            step: 1,
            placeholder: "0",
            title: t("quotaTitle"),
            disabled: !provider.enabled,
            value: (function () {
              var draft = quotaDraftOf(quotaDraftKey(providerIndex, modelIndex));
              if (draft !== null) return draft;
              return model.quotaTokens > 0 ? Math.round(model.quotaTokens / 1e6) : "";
            })(),
            onFocus: function (event) {
              // 聚焦即全选：直接输入数字就会覆盖原来的值，不用先删 0。
              try { event.target.select(); } catch (error) { /* 老宿主没有 select */ }
            },
onChange: function (event) {
              /*
               * 只记草稿 + 重绘，**不提交**。
               *
               * 以前这里每敲一个键就 patch 一次，于是想打 "65" 时，刚下去的
               * "6" 会被当成最终限额提交给宿主，下一帧的用量核查立刻判超限、
               * 把模型停用 —— 后半截 "5" 还没敲完就已经挨了一刀。
               * 限额是"输入完才算数"的东西，所以提交时机挪到失焦。
               */
              setQuotaDraft(quotaDraftKey(providerIndex, modelIndex), event.target.value);
              // 草稿变了要让受控输入框重绘，否则 React 会把光标处的值弹回旧的。
              setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
            },
            onBlur: function (event) {
              var key = quotaDraftKey(providerIndex, modelIndex);
              var text = event.target.value;
              setQuotaDraft(key, null);
              // 离开编辑框才落盘：空串或 0 都表示"不限额"。
              var raw = text === "" ? 0 : Number(text);
              var next = isFinite(raw) && raw > 0 ? Math.floor(raw * 1e6) : 0;
              // 没变就不提交：省一次往返，也避免无谓地重新判定状态。
              if (next === model.quotaTokens) {
                setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
                return;
              }
              patch(function (draft) {
                var target = draft.providers[providerIndex] && draft.providers[providerIndex].models[modelIndex];
                if (!target) return;
                target.quotaTokens = next;
              });
            },
            onKeyDown: function (event) {
              // 回车 = 确认：直接失焦，走上面那条提交路径。
              if (event.key === "Enter") {
                event.preventDefault();
                try { event.target.blur(); } catch (error) { /* 忽略 */ }
              }
            },
          })),
        React.createElement("span", { className: "dmp-used", title: t("usedTitle") }, priorityFormat(model.usedTokens)),
        React.createElement("button", {
          type: "button",
          className: "dmp-reset",
          title: t("resetModel"),
          disabled: busy || model.usedTokens === 0,
          onClick: function (event) {
            event.stopPropagation();
            resetModelUsage(providerIndex, modelIndex);
          },
        }, "\u21BA"),
        React.createElement("div", { className: "dmp-arrows" },
          React.createElement("button", {
            type: "button",
            className: "dmp-arrow",
            disabled: !provider.enabled || modelIndex === 0,
            title: t("moveUp"),
            onClick: function (event) {
              event.stopPropagation();
              moveModel(providerIndex, modelIndex, modelIndex - 1);
            },
          }, "\u25B2"),
          React.createElement("button", {
            type: "button",
            className: "dmp-arrow",
            disabled: !provider.enabled || modelIndex === provider.models.length - 1,
            title: t("moveDown"),
            onClick: function (event) {
              event.stopPropagation();
              moveModel(providerIndex, modelIndex, modelIndex + 1);
            },
          }, "\u25BC")));
      }

      var failoverCards = [
        React.createElement("div", { className: "dmp-card", key: "failover" },
          React.createElement("div", { className: "dmp-card-head" },
            React.createElement("p", { className: "dmp-card-title" }, t("cardFailover")),
            React.createElement("p", { className: "dmp-card-desc" }, t("cardFailoverDesc"))),
          React.createElement("div", { className: "dmp-card-body" },
            /*
             * 卡片内的顺序按"先原因、后策略"排：
             *   ① 什么情况会把模型踢出轮次（失效 / 到限额）
             *   ② 被踢出之后，下一个候选按什么顺序找（先换模型 / 先换供应商）
             * 失效和到限额的结果完全一样 —— 模型离开轮次、请求走下一条路线 ——
             * 所以它们放在最上面，切换策略放在它们下面。
             */
            React.createElement("label", { className: "dmp-toggle" },
              PriorityCheckbox({
                checked: state.autoFailover,
                title: t("autoFailoverHint"),
                onChange: function (checked) { patch(function (d) { d.autoFailover = checked; }); },
              }), t("autoFailover")),
            React.createElement("span", { className: "dmp-hint" }, t("autoFailoverHint")),
            // 到限额也在这里：它和失效一样，都是"这个模型不能再用了"。
            React.createElement("label", { className: "dmp-toggle" },
              PriorityCheckbox({
                checked: state.autoDisableOnQuota !== false,
                title: t("autoDisableOnQuotaHint"),
                onChange: function (checked) { patch(function (d) { d.autoDisableOnQuota = checked; }); },
              }), t("autoDisableOnQuota")),
            React.createElement("span", { className: "dmp-hint" }, t("autoDisableOnQuotaHint")),
            // 上面的任意一种情况发生之后，按这里选的顺序去找下一条路线。
            React.createElement("div", { className: "dmp-strategy" },
              React.createElement("button", {
                type: "button",
                className: state.strategy === "model-first" ? "dmp-seg on" : "dmp-seg",
                title: t("strategyModelHint"),
                onClick: function () { patch(function (d) { d.strategy = "model-first"; }); },
              }, t("strategyModel")),
              React.createElement("button", {
                type: "button",
                className: state.strategy === "provider-first" ? "dmp-seg on" : "dmp-seg",
                title: t("strategyProviderHint"),
                onClick: function () { patch(function (d) { d.strategy = "provider-first"; }); },
              }, t("strategyProvider"))),
            React.createElement("span", { className: "dmp-hint" },
              state.strategy === "provider-first" ? t("hintProvider") : t("hintModel")),
            /*
             * Where the switch above takes effect. Off, an unusable route only
             * leaves the rotation for the NEXT conversation; on, the current
             * reply finishes and the user's next message moves.
             */
            React.createElement("label", { className: "dmp-toggle" },
              PriorityCheckbox({
                checked: state.immediateSwitch === true,
                title: t("immediateSwitch"),
                onChange: function (checked) { patch(function (d) { d.immediateSwitch = checked; }); },
              }), t("immediateSwitch")),
            React.createElement("span", { className: "dmp-hint" },
              state.immediateSwitch === true ? t("immediateSwitchOn") : t("immediateSwitchOff")))),
      ];

      /*
       * ── 聊天框外观 ──────────────────────────────────────────────────────
       *
       * The slider's own options live here, next to the two host-level ones,
       * because they are all "how the chat box looks". Upstream 2.0.1 opens
       * them from a right-click panel on the slider; this plugin does not ship
       * that panel (a context menu on the composer is intrusive and hard to
       * discover), so the same schema is laid out as rows in this card.
       *
       * Everything below writes through `dmpWriteSliderSetting`, which goes to
       * the slider's own storage — the slider reads it back and repaints.
       */
      var sliderSettings = dmpSliderSettings();

      var composerCard = React.createElement("div", { className: "dmp-card", key: "composer" },
        React.createElement("div", { className: "dmp-card-head" },
          React.createElement("p", { className: "dmp-card-title" }, t("cardComposer")),
          React.createElement("p", { className: "dmp-card-desc" }, t("cardComposerDesc"))),
        React.createElement("div", { className: "dmp-card-body" },
          // Row 1: the composer menu text, with a global scope checkbox trailing.
          React.createElement("div", { className: "dmp-line" },
            React.createElement("label", { className: "dmp-toggle" },
              PriorityCheckbox({
                checked: state.largerModelMenu === true,
                title: t("largerMenuHint"),
                onChange: function (checked) {
                  dmpApplyVisualOptions(Object.assign({}, state, { largerModelMenu: checked }));
                  patch(function (d) { d.largerModelMenu = checked; });
                },
              }), t("largerModelMenu")),
            React.createElement("button", {
              type: "button",
              className: state.largerMenuGlobal === true ? "dmp-seg on dmp-trail" : "dmp-seg dmp-trail",
              title: t("largerMenuGlobalHint"),
              disabled: state.largerModelMenu !== true,
              "aria-pressed": state.largerMenuGlobal === true ? "true" : "false",
              onClick: function () {
                var next = state.largerMenuGlobal !== true;
                dmpApplyVisualOptions(Object.assign({}, state, { largerMenuGlobal: next }));
                patch(function (d) { d.largerMenuGlobal = next; });
              },
            }, t("largerMenuGlobal"))),

          // Row 2: the slider particles, with the Advanced button trailing.
          React.createElement("div", { className: "dmp-line" },
            React.createElement("label", { className: "dmp-toggle" },
              PriorityCheckbox({
                checked: state.particleFx !== false,
                title: t("particleFxHint"),
                onChange: function (checked) {
                  dmpApplyVisualOptions(Object.assign({}, state, { particleFx: checked }));
                  patch(function (d) { d.particleFx = checked; });
                },
              }), t("particleFx")),
            React.createElement("button", {
              type: "button",
              className: "dmp-btn dmp-trail",
              onClick: function () { setAdvanced(true); },
            }, t("advancedSettings"))),

          // Rows 3-5: the 2.0.1 appearance options, inline so they are visible
          // without opening a dialog. The advanced dialog holds the rest —
          // including "custom symbol", which is both a shape choice and a text
          // field, so it does not belong on a card of one-click options.
          React.createElement("div", { className: "dmp-field" },
            React.createElement("span", { className: "dmp-card-title dmp-label" }, t("colorsLabel")),
            React.createElement("div", { className: "dmp-colors" },
              [["startColor", "colorStart"], ["midColor", "colorMid"], ["endColor", "colorEnd"]].map(function (pair) {
                return React.createElement("label", { key: pair[0], className: "dmp-color" },
                  React.createElement("span", null, t(pair[1])),
                  React.createElement("input", {
                    type: "color",
                    value: sliderSettings[pair[0]] || "#000000",
                    "aria-label": t(pair[1]),
                    onChange: function (event) {
                      dmpWriteSliderSetting({ [pair[0]]: event.target.value });
                      setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
                    },
                  }));
              }))),

          React.createElement("div", { className: "dmp-field" },
            React.createElement("span", { className: "dmp-card-title dmp-label" }, t("shapeLabel")),
            React.createElement("div", { className: "dmp-strategy" },
              // 三个基础形状。它们写的是 baseShape：自定义符号关闭时生效的就是它。
              // 自定义符号本身在「高级设置」里单独开关（见 glyphField）。
              ["dot", "diamond", "spark"].map(function (shape) {
                var on = sliderSettings.glyphEnabled !== true && sliderSettings.baseShape === shape;
                return React.createElement("button", {
                  key: shape,
                  type: "button",
                  className: on ? "dmp-seg on" : "dmp-seg",
                  // 自定义符号开着时，点基础形状 = 关掉自定义符号并切到它。
                  onClick: function () {
                    dmpWriteSliderSetting({ baseShape: shape, glyphEnabled: false });
                    setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
                  },
                }, t("shape_" + shape));
              }))),

          React.createElement("div", { className: "dmp-field" },
            React.createElement("span", { className: "dmp-card-title dmp-label" }, t("effectsLabel")),
            React.createElement("div", { className: "dmp-effects" },
              ["effectMeteor", "effectDepth", "effectTwinkle", "effectBurst"].map(function (key) {
                return React.createElement("label", { key: key, className: "dmp-toggle" },
                  PriorityCheckbox({
                    checked: sliderSettings[key] === true,
                    title: t(key + "Hint"),
                    onChange: function (checked) {
                      dmpWriteSliderSetting({ [key]: checked });
                      setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
                    },
                  }), t(key));
              }))))
      );

      var cards = failoverCards.concat([composerCard]);

      var group = providers.length === 0
        ? React.createElement("div", { className: "dmp-empty" }, t("empty"))
        : React.createElement("div", { className: "dmp-group" },
          providers.map(function (provider, providerIndex) {
            var modelsClass = provider.enabled ? "dmp-models" : "dmp-models muted";
            var totals = providerTotals(provider);
            var totalUsed = totals.used;
            return React.createElement("div", {
              key: provider.provider,
              className: "dmp-prov",
              onDragOver: function (event) {
                var drag = dragRef.current;
                if (!drag || drag.kind !== "provider") return;
                event.preventDefault();
              },
              onDrop: function (event) {
                var drag = dragRef.current;
                if (!drag || drag.kind !== "provider") return;
                event.preventDefault();
                onDrop("provider", providerIndex, providerIndex);
              },
              onDragEnd: function () { dragRef.current = undefined; },
            },
            React.createElement("div", {
              className: "dmp-prov-head",
              draggable: true,
              onDragStart: function (event) {
                event.stopPropagation();
                dragRef.current = { kind: "provider", index: providerIndex };
                try { event.dataTransfer.effectAllowed = "move"; } catch (e) {}
              },
            },
            React.createElement("span", { className: "dmp-grip", title: t("dragToReorder") }, "\u283F"),
            React.createElement("span", { className: "dmp-rank" }, String(providerIndex + 1)),
            PriorityCheckbox({
              checked: provider.enabled,
              title: provider.enabled ? t("disableProvider") : t("enableProvider"),
              onChange: function (checked) {
                /*
                 * 供应商这一格只负责**开关**。唯一会动限额的情况是：
                 * 它自己是被总限额停用的 —— 那时点开要先把额度清掉，
                 * 否则一启用，下一个请求立刻又把它踢下线，看起来像开关失灵。
                 *
                 * 其余情况（手动关掉再打开、压根没设限额）**一个字都不改**：
                 * 限额和模型状态原样保留。用户设过的东西不该因为点了下开关
                 * 就被清空。
                 */
                if (!checked) {
                  // 关：只关供应商自己，模型各自的状态保留。
                  patch(function (draft) {
                    var target = draft.providers[providerIndex];
                    if (!target) return;
                    target.enabled = false;
                    target.disabledBy = "manual";
                  });
                  return;
                }

                // 开，但只有"因总限额被停用"才走弹窗 + 整条线清零。
                if (provider.exhausted === true) {
                  askDialog({
                    title: t("reEnableProviderTitle"),
                    body: t("reEnableProviderBody"),
                    actions: [
                      { value: "cancel", label: t("dialogCancel"), kind: "ghost" },
                      { value: "all", label: t("reEnableProviderOne"), kind: "primary" },
                    ],
                  }).then(function (choice) {
                    if (choice !== "all") return;
                    patch(function (draft) {
                      var target = draft.providers[providerIndex];
                      if (!target) return;
                      target.enabled = true;
                      target.exhausted = false;
                      target.quotaTokens = 0;
                      setQuotaDraft(providerDraftKey(providerIndex), null);
                      for (var i = 0; i < target.models.length; i += 1) {
                        var model = target.models[i];
                        model.enabled = true;
                        model.exhausted = false;
                        model.quotaTokens = 0;
                        setQuotaDraft(quotaDraftKey(providerIndex, i), null);
                      }
                    });
                    flash(t("providerEnabledAll"));
                  });
                  return;
                }

                // 手动启用：只把开关打开，限额与模型一律不动。
                patch(function (draft) {
                  var target = draft.providers[providerIndex];
                  if (!target) return;
                  target.enabled = true;
                  target.disabledBy = "";
                });
              },
            }),
            React.createElement("span", { className: "dmp-pname", title: provider.provider },
              displayName(provider),
              // 供应商自己被限额停用时，和模型行一样标出来 —— 否则只看到对勾没了，
              // 不知道是额度用完了还是被手动关的。
              provider.exhausted === true
                ? React.createElement("span", { className: "dmp-exhausted" }, " \u00b7 " + t("quotaReached"))
                : null),
            /*
             * 供应商合计：和下面模型行的列宽完全一致（限额 96 / 已用 72），
             * 所以数字能纵向对齐成两列。统计的是这个供应商**全部模型**之和。
             */
            /*
             * 供应商总限额：和下面模型行一样是**可输入**的框。
             *
             * 语义和模型限额不同 —— 它是这个供应商下所有模型**合计**的上限，
             * 优先级高于模型自己的限额：一旦合计达到它，下面所有模型都会被停用
             * （包括自己限额为 0、即"不限额"的那些）。留空 = 不设供应商上限，
             * 此时各行仍按自己的限额走。
             */
            React.createElement("span", { className: "dmp-quota" },
              React.createElement("input", {
                type: "number",
                min: 0,
                step: 1,
                placeholder: "0",
                title: t("providerQuotaTitle"),
                value: (function () {
                  var draft = quotaDraftOf(providerDraftKey(providerIndex));
                  if (draft !== null) return draft;
                  return provider.quotaTokens > 0 ? Math.round(provider.quotaTokens / 1e6) : "";
                })(),
                onFocus: function (event) {
                  try { event.target.select(); } catch (error) { /* 老宿主没有 select */ }
                },
                /*
                 * 和下面模型行同一套规则：**只记草稿 + 重绘，不提交**，失焦才落盘。
                 *
                 * 以前这里每敲一个键就 patch 一次：想输 50 时，刚下去的 "5" 会被
                 * 当成 5M 提交 —— 如果这条线已经用掉 5M 以上，这一瞬间整条供应商
                 * 都会被停用（后面那位 "0" 还没敲完）。总限额同样属于"输入完才算数"
                 * 的东西，所以提交时机统一到失焦。
                 */
                onChange: function (event) {
                  setQuotaDraft(providerDraftKey(providerIndex), event.target.value);
                  setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
                },
                onBlur: function (event) {
                  var key = providerDraftKey(providerIndex);
                  var text = event.target.value;
                  var current = provider.quotaTokens || 0;
                  setQuotaDraft(key, null);
                  // 空串或 0 都表示"不设供应商上限"。
                  var raw = text === "" ? 0 : Number(text);
                  var next = isFinite(raw) && raw > 0 ? Math.floor(raw * 1e6) : 0;
                  // 没变就不提交：省一次往返，也避免无谓地重新判定状态。
                  if (next === current) {
                    setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
                    return;
                  }
                  patch(function (draft) {
                    var target = draft.providers[providerIndex];
                    if (!target) return;
                    target.quotaTokens = next;
                  });
                },
                onKeyDown: function (event) {
                  // 回车 = 确认：直接失焦，走上面那条提交路径。
                  if (event.key === "Enter") {
                    event.preventDefault();
                    try { event.target.blur(); } catch (error) { /* 忽略 */ }
                  }
                },
              })),
            React.createElement("span", {
              className: "dmp-used dmp-prov-used",
              title: t("providerUsedTitle"),
            }, priorityFormat(totals.used)),
            React.createElement("div", { className: "dmp-arrows" },
              React.createElement("button", {
                type: "button",
                className: "dmp-arrow",
                disabled: providerIndex === 0,
                title: t("moveUp"),
                onClick: function () { moveProvider(providerIndex, providerIndex - 1); },
              }, "\u25B2"),
              React.createElement("button", {
                type: "button",
                className: "dmp-arrow",
                disabled: providerIndex === providers.length - 1,
                title: t("moveDown"),
                onClick: function () { moveProvider(providerIndex, providerIndex + 1); },
              }, "\u25BC")),
            React.createElement("button", {
              type: "button",
              className: "dmp-reset",
              title: t("resetProvider"),
              disabled: busy || totalUsed === 0,
              onClick: function (event) {
                event.stopPropagation();
                resetProviderUsage(providerIndex);
              },
            }, "\u21BA")),
            provider.models.length === 0
              ? React.createElement("div", { className: modelsClass },
                React.createElement("div", { className: "dmp-model" },
                  React.createElement("span", { className: "dmp-mname" }, t("noModels"))))
              : React.createElement("div", { className: modelsClass },
                provider.models.map(function (model, modelIndex) {
                  return renderModel(provider, providerIndex, model, modelIndex);
                })));
          }));


      /*
       * The Advanced dialog holds the two slider options that are about feel
       * rather than looks: the animation curve and how reached tick marks are
       * drawn. The appearance options (colours, particle shape, effects) sit
       * inline in the chat-box appearance card above, where they are visible
       * without opening anything.
       *
       * Upstream 2.0.1 opens all of these from a right-click / long-press panel
       * on the slider. That panel is deliberately not part of this plugin: a
       * context menu on the composer is intrusive, and one settings surface is
       * easier to find.
       */
      var motionField = React.createElement("div", { className: "dmp-field" },
        React.createElement("span", { className: "dmp-card-title dmp-label" }, t("motionLabel")),
        React.createElement("div", { className: "dmp-strategy" },
          ["fast", "quick", "full", "smooth"].map(function (mode) {
            return React.createElement("button", {
              key: mode,
              type: "button",
              className: sliderSettings.motion === mode ? "dmp-seg on" : "dmp-seg",
              onClick: function () {
                dmpWriteSliderSetting({ motion: mode });
                setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
              },
            }, t("motion_" + mode));
          })));

      var ticksField = React.createElement("div", { className: "dmp-field" },
        React.createElement("span", { className: "dmp-card-title dmp-label" }, t("ticksLabel")),
        React.createElement("div", { className: "dmp-strategy" },
          ["highlight", "dim", "hidden"].map(function (mode) {
            return React.createElement("button", {
              key: mode,
              type: "button",
              className: sliderSettings.reachedTicks === mode ? "dmp-seg on" : "dmp-seg",
              onClick: function () {
                dmpWriteSliderSetting({ reachedTicks: mode });
                setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
              },
            }, t("ticks_" + mode));
          })));

      /*
       * 「自定义粒子符号」：一个开关 + 一个输入框。
       *
       * 默认**不启用**。启用后输入框才生效，形状变成自定义符号；点「不启用」
       * 立刻回到卡片上选的那个基础形状（baseShape 一直记着它，所以不需要
       * 再放一个"回退到圆点"之类的按钮 —— 那按钮本来就是形状和开关混在一起
       * 存才产生的补丁）。
       *
       * 写入仍然只有一个来源：`glyphEnabled` 和 `particleGlyph` 都进滑条自己
       * 的设置，生效形状由 shapeFor() 算。
       */
      var glyphOn = sliderSettings.glyphEnabled === true;
      var glyphField = React.createElement("div", { className: "dmp-field" },
        React.createElement("span", { className: "dmp-card-title dmp-label" }, t("glyphLabel")),
        React.createElement("div", { className: "dmp-strategy" },
          React.createElement("button", {
            type: "button",
            className: glyphOn ? "dmp-seg on" : "dmp-seg",
            "aria-pressed": glyphOn ? "true" : "false",
            onClick: function () {
              dmpWriteSliderSetting({ glyphEnabled: true });
              setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
            },
          }, t("glyphEnable")),
          React.createElement("button", {
            type: "button",
            className: glyphOn ? "dmp-seg" : "dmp-seg on",
            "aria-pressed": glyphOn ? "false" : "true",
            onClick: function () {
              dmpWriteSliderSetting({ glyphEnabled: false });
              setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
            },
          }, t("glyphDisable"))),
        React.createElement("input", {
          type: "text",
          className: "dmp-glyph",
          maxLength: 32,
          value: sliderSettings.particleGlyph || "",
          placeholder: t("glyphPlaceholder"),
          "aria-label": t("glyphLabel"),
          disabled: !glyphOn,
          onChange: function (event) {
            dmpWriteSliderSetting({ particleGlyph: event.target.value });
            setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
          },
        }),
        React.createElement("span", { className: "dmp-hint" },
          glyphOn ? t("glyphHintOn") : t("glyphHintOff")));

      var resetAppearance = React.createElement("button", {
        type: "button",
        className: "dmp-reset-appearance",
        onClick: function () {
          var defaults = { customPalette: false };
          for (var i = 0; i < SETTINGS_SCHEMA.length; i += 1) {
            var item = SETTINGS_SCHEMA[i];
            if (item.appearance) defaults[item.key] = item.default;
          }
          dmpWriteSliderSetting(defaults);
          setState(function (prev) { return prev ? Object.assign({}, prev) : prev; });
        },
      }, t("resetAllAppearance"));

      /*
       * 应用内对话框：复用「高级设置」的外壳（.dmp-modal），所以配色、圆角、
       * 字体、层次跟设置页里的卡片是同一套，不会像 window.confirm 那样突兀。
       *
       * 每个动作按钮把 value 交回 askDialog 的 Promise；点遮罩等同「取消」。
       */
      var askModal = dialog === null ? null
        : React.createElement("div", {
          className: "dmp-modal-backdrop",
          onClick: function () { closeDialog("cancel"); },
        },
          React.createElement("div", {
            className: "dmp-modal dmp-ask",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": dialog.title,
            onClick: function (event) { event.stopPropagation(); },
          },
          React.createElement("div", { className: "dmp-card-head dmp-modal-head" },
            React.createElement("p", { className: "dmp-card-title" }, dialog.title)),
          React.createElement("div", { className: "dmp-card-body dmp-modal-body" },
            React.createElement("p", { className: "dmp-ask-body" }, dialog.body),
            React.createElement("div", { className: "dmp-ask-actions" },
              (dialog.actions || []).map(function (action) {
                return React.createElement("button", {
                  key: action.value,
                  type: "button",
                  className: action.kind === "primary" ? "dmp-btn dmp-btn-primary" : "dmp-btn",
                  onClick: function () { closeDialog(action.value); },
                }, action.label);
              })))));

      var advancedModal = advanced
        ? React.createElement("div", { className: "dmp-modal-backdrop", onClick: function () { setAdvanced(false); } },
          React.createElement("div", {
            className: "dmp-modal",
            role: "dialog",
            "aria-modal": "true",
            onClick: function (event) { event.stopPropagation(); },
          },
          // The dialog reuses the card's own head/body classes, so it reads as
          // the same surface as the settings cards behind it instead of a
          // second, slightly different panel.
          React.createElement("div", { className: "dmp-card-head dmp-modal-head" },
            React.createElement("p", { className: "dmp-card-title" }, t("advancedSettings")),
            React.createElement("button", {
              type: "button",
              className: "dmp-modal-close",
              "aria-label": t("close"),
              onClick: function () { setAdvanced(false); },
            }, "\u00d7")),
          React.createElement("div", { className: "dmp-card-body dmp-modal-body" },
            motionField,
            ticksField,
            glyphField,
            resetAppearance,
            React.createElement("span", { className: "dmp-hint" }, t("advancedHint")))))
        : null;

      // The action row sits directly under the header, above the first card, but
      // still inside the outer panel border.
      /*
       * 每个按钮都带 title：鼠标停住后由浏览器/Electron 原生弹出说明，
       * 和下面每行的 ↺ 用的是同一套机制（不需要额外脚本或自绘浮层）。
       */
      var actionRow = React.createElement("div", { className: "dmp-row dmp-row-actions" },
        React.createElement("button", { type: "button", className: "dmp-btn", disabled: busy, onClick: function () { setAll(true); }, title: t("enableAllHint") }, t("enableAll")),
        React.createElement("button", { type: "button", className: "dmp-btn", disabled: busy, onClick: function () { setAll(false); }, title: t("disableAllHint") }, t("disableAll")),
        React.createElement("button", { type: "button", className: "dmp-btn", disabled: busy, onClick: load, title: t("refreshHint") }, t("refresh")),
        React.createElement("button", { type: "button", className: "dmp-btn", disabled: busy, onClick: resetAllQuotas, title: t("resetAllQuotasHint") }, t("resetAllQuotas")),
        React.createElement("button", { type: "button", className: "dmp-btn", disabled: busy, onClick: resetAllUsage, title: t("resetAllUsageHint") }, t("resetAllUsage")),
        status ? React.createElement("span", { className: "dmp-status" }, status) : null,
        error ? React.createElement("span", { className: "dmp-status error" }, error) : null);

      return React.createElement("div", { className: "dmp-root" },
        React.createElement("div", { className: "dmp-panel" },

          // Outer heading: this whole block is the plugin's settings section.
          React.createElement("div", { className: "dmp-head" }, title,
            React.createElement("p", { className: "dmp-sub" }, t("subtitle"))),

          React.createElement("div", { className: "dmp-body" },

            // Section 1: behaviour and appearance.
            React.createElement("div", { className: "dmp-card-row" }, cards),

            // Section 2: the ordering itself, with its own border and heading.
            React.createElement("div", { className: "dmp-section" },
              React.createElement("div", { className: "dmp-section-head" },
                React.createElement("p", { className: "dmp-card-title" }, t("priorityTitle")),
                React.createElement("p", { className: "dmp-card-desc" }, t("priorityDesc"))),
              React.createElement("div", { className: "dmp-section-body" },
                actionRow,

                // Column labels above the model rows: what each column means.
                React.createElement("div", { className: "dmp-cols" },
                  React.createElement("span", { className: "dmp-col-model" }, t("colModel")),
                  // 限额列表头：「限额 (M)」—— 单位直接跟在括号里，不再单独占一行小字。
                  React.createElement("span", { className: "dmp-col-quota" },
                    t("colQuota") + " (" + t("colQuotaUnitShort") + ")"),
                  React.createElement("span", { className: "dmp-col-used" }, t("colUsed")),
                  React.createElement("span", { className: "dmp-col-reset" }, t("colReset")),
                  React.createElement("span", { className: "dmp-col-move" }, "")),

                group)))), advancedModal, askModal);
    }


    /* ────────────────────────────────────────────────────────────────────
     * Larger text for the chat box model menu.
     *
     * A root attribute plus one stylesheet rule: the shipped menu markup is not
     * touched, and removing the attribute restores its exact original size.
     * ──────────────────────────────────────────────────────────────────── */
    var DMP_LARGER_ATTR = "data-dmp-larger-menu";

    /**
     * 「聊天框里的那个模型菜单」的标记。
     *
     * 非全局模式下，样式表的右半边是这个选择器：`html[data-dmp-larger-menu]
     * [data-dmp-menu] [role='menuitem']`。也就是说，光有根属性不够 —— 还得有人
     * **在菜单元素上打这个标记**，否则整条规则匹配不到任何元素（这正是"勾了
     * 更大字体但什么都没变"的原因：属性只有样式表在认，没有任何代码去写）。
     *
     * 谁来打：本块下面的 `dmpMarkComposerMenus()`。它只认官方语义属性：
     * composer 卡片（`data-composer-card`）里那颗 `aria-haspopup="menu"` 且
     * `aria-expanded="true"` 的席，以及它 `aria-controls` 指向的菜单。于是
     * 设置页、命令面板等其他菜单不会被顺带放大 —— 那正是「全局」开关的活。
     */
    var DMP_MENU_ATTR = "data-dmp-menu";

    /** 当前打了标记的菜单（每块 composer 卡片最多一个）。 */
    var dmpMarkedMenus = [];

    /** 观察"菜单开关"的两个信号源；只在「更大字体」开着时存在。 */
    var dmpMenuObserver = null;
    var dmpMenuClick = null;

    /** 摘掉所有标记（关掉选项、或菜单已关闭时调用）。 */
    function dmpClearMenuMarks() {
      for (var i = 0; i < dmpMarkedMenus.length; i += 1) {
        try {
          if (dmpMarkedMenus[i] && typeof dmpMarkedMenus[i].removeAttribute === "function") {
            dmpMarkedMenus[i].removeAttribute(DMP_MENU_ATTR);
          }
        } catch (error) { /* 元素可能已被 React 移除 */ }
      }
      dmpMarkedMenus = [];
    }

    /**
     * 重新计算"哪些菜单该打标记"，并同步到 DOM。
     *
     * 幂等：每次调用都把集合算一遍再对齐，所以菜单被 React 复用、重渲染、
     * 或者整块换掉都不会留下幽灵标记。拿不到 `data-composer-card`（宿主换了
     * 标记）时结果是空集合，样式自然不生效 —— 但也不会误伤别的菜单。
     */
    function dmpMarkComposerMenus() {
      var found = [];
      try {
        if (typeof document === "undefined" || !document.documentElement) return;
        var cards = document.querySelectorAll("[data-composer-card]");
        for (var i = 0; i < cards.length; i += 1) {
          var seats = cards[i].querySelectorAll('button[aria-haspopup="menu"][aria-expanded="true"]');
          for (var j = 0; j < seats.length; j += 1) {
            var menuId = seats[j].getAttribute("aria-controls");
            var menu = menuId && typeof document.getElementById === "function"
              ? document.getElementById(menuId)
              : null;
            if (!menu) continue;
            // 只认真正装着菜单项的面板：避免标记撞上一个同 id 的装饰容器。
            if (typeof menu.querySelector !== "function" || !menu.querySelector('[role="menuitem"]')) continue;
            if (found.indexOf(menu) < 0) found.push(menu);
          }
        }
      } catch (error) {
        /* 认不出就当没菜单：样式不生效，但绝不抛给宿主 */
      }

      for (var k = 0; k < dmpMarkedMenus.length; k += 1) {
        if (found.indexOf(dmpMarkedMenus[k]) >= 0) continue;
        try { dmpMarkedMenus[k].removeAttribute(DMP_MENU_ATTR); } catch (error) { /* 已移除 */ }
      }
      for (var m = 0; m < found.length; m += 1) {
        try { found[m].setAttribute(DMP_MENU_ATTR, ""); } catch (error) { /* 忽略 */ }
      }
      dmpMarkedMenus = found;
    }

    /**
     * 开/关"菜单标记"的观察。
     *
     * 为什么需要观察：样式表是**静态**的，而菜单是宿主在点击后才挂到 body 上的。
     * 只在打开设置页时扫一次，菜单还没出现在 DOM 里，标记就永远打不上。
     *
     * 订阅的信号刻意很窄，避免拖动 / 流式输出时每帧扫全文档：
     *   · `aria-expanded` / `aria-controls` 的属性变化 —— 菜单开、关就是这一下；
     *   · 捕获阶段的 `click` —— 点模型席打开菜单时，属性可能在同一帧稍后才落。
     * 两者都只是**安排一次**（rAF 合并），真正扫描只在"菜单可能变了"的时候发生。
     */
    function dmpWatchComposerMenus(enable) {
      if (enable !== true) {
        if (dmpMenuObserver !== null) {
          try { dmpMenuObserver.disconnect(); } catch (error) { /* 忽略 */ }
          dmpMenuObserver = null;
        }
        if (dmpMenuClick !== null) {
          try { document.removeEventListener("click", dmpMenuClick, true); } catch (error) { /* 忽略 */ }
          dmpMenuClick = null;
        }
        dmpClearMenuMarks();
        return;
      }

      if (dmpMenuObserver !== null || dmpMenuClick !== null) {
        // 已经开着：只需要按当前 DOM 对齐一次（切到「全局」时也走这里）。
        dmpMarkComposerMenus();
        return;
      }

      var pending = false;
      var schedule = function () {
        if (pending) return;
        pending = true;
        var run = function () {
          pending = false;
          dmpMarkComposerMenus();
        };
        try {
          if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(run);
          } else {
            setTimeout(run, 16);
          }
        } catch (error) {
          pending = false;
        }
      };

      try {
        var MO = (typeof window !== "undefined" && window.MutationObserver)
          || (typeof MutationObserver === "function" ? MutationObserver : null);
        if (typeof MO === "function" && document.body) {
          dmpMenuObserver = new MO(schedule);
          dmpMenuObserver.observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ["aria-expanded", "aria-controls"],
          });
        }
      } catch (error) {
        dmpMenuObserver = null;
      }

      try {
        dmpMenuClick = function () { schedule(); };
        document.addEventListener("click", dmpMenuClick, true);
      } catch (error) {
        dmpMenuClick = null;
      }

      // 开关刚被打开时菜单可能已经开着，先对齐一次。
      dmpMarkComposerMenus();
    }

    /**
     * Scoped by default: only the composer's own menu grows.
     *
     * The marker is set by the bridge on the menu it resolves from the composer's
     * trigger, so Settings menus and every other surface keep their size. When
     * the global switch is on the rules drop the marker and match everywhere.
     */
    function dmpLargerCss(global) {
      // Typography copied from the reasoning-slider plugin, applied to the shipped
      // menu instead of a custom one. Numbers are commented where they matter so a
      // later change can be checked against the source plugin.
      //
      //   global off -> only the composer's menu (marked by the bridge)
      //   global on  -> every menu, the behaviour this option originally had
      var scope = global
        ? "html[" + DMP_LARGER_ATTR + "] [role='menu']"
        : "html[" + DMP_LARGER_ATTR + "] [data-dmp-menu]";

      // The slider lives inside the effort row and carries its own metrics.
      var guard = ":not(.ces-inline):not(.ces-inline *)";

      var rows = [
        scope + " [role='menuitem']" + guard,
        scope + " [role='menuitemradio']" + guard,
        scope + " [role='menuitemcheckbox']" + guard,
        scope + " [role='option']" + guard,
      ].join(",\n");

      var spans = [
        scope + " [role='menuitem'] span" + guard,
        scope + " [role='menuitemradio'] span" + guard,
        scope + " [role='option'] span" + guard,
      ].join(",\n");

      // Group headings only. A bare "[role='menu'] > div" was too broad: it could
      // match the effort row's wrapper, which holds the slider.
      var groups = [
        scope + " [role='group'] > div" + guard,
        scope + " [role='group'] > span" + guard,
      ].join(",\n");

      // The slider needs no reset: every rule above carries the guard, so none of
      // them can reach .ces-inline. A reset block used to live here and it broke
      // the slider's rounded corners.
      return [
        // Option rows: the plugin's min-height and padding, so rows breathe the
        // same way its own rows do.
        rows + " {",
        "  min-height: 38px !important;",
        "  padding: 6px 8px !important;",
        "  gap: 8px !important;",
        "  border-radius: 10px !important;",
        "}",

        // Model names: 14px / 500 / 20px, exactly as .rsm-modelName.
        spans + " {",
        "  font-size: 14px !important;",
        "  font-weight: 500 !important;",
        "  line-height: 20px !important;",
        "}",

        // Provider group headings: 12px / 500, as .rsm-groupTitle.
        groups + " {",
        "  font-size: 12px !important;",
        "  font-weight: 500 !important;",
        "  line-height: 18px !important;",
        "}",

        // The menu surface itself: the plugin's radius and padding.
        (global
          ? "html[" + DMP_LARGER_ATTR + "] [role='menu'] {"
          : "html[" + DMP_LARGER_ATTR + "] [data-dmp-menu] {"),
        "  border-radius: 12px !important;",
        "  padding: 4px !important;",
        "}",

      ].join("\n");
    }


    /**
     * Apply the chat-box appearance options from one state object.
     *
     * This is the ONLY place the two host-level options are interpreted. Every
     * caller — startup, panel load, panel save, either toggle — goes through
     * here, so the behaviour cannot drift between paths.
     *
     * The slider's own options (motion, colours, particle shape, effects) are
     * not here: they live in the slider's storage and are read by the slider
     * itself, which is why the Advanced dialog writes through
     * `dmpWriteSliderSetting` instead.
     */
    function dmpApplyVisualOptions(state) {
      var source = state && typeof state === "object" ? state : {};
      dmpApplyLargerMenu(source.largerModelMenu === true, source.largerMenuGlobal === true);
      dmpSyncParticles(source);
    }

    /**
     * Read the saved state once and apply it.
     *
     * Runs at activation so a restart honours the saved switches without the
     * user having to open the settings page first.
     */
    function dmpBootstrapVisualOptions() {
      try {
        fetch("/dsh-model-priority/state", { credentials: "same-origin" })
          .then(function (res) { return res.ok ? res.json() : null; })
          .then(function (data) {
            if (data && data.state) dmpApplyVisualOptions(data.state);
          })
          .catch(function () { /* keep the defaults */ });
      } catch (error) { /* ignore */ }
    }

    function dmpApplyLargerMenu(enabled, global) {
      /*
       * 两件事各自独立，任一方失败都不能拖垮另一方：
       *   ① 挂 / 摘那条样式表（纯外观）；
       *   ② 给聊天框菜单打 / 摘标记（非全局模式匹配得到的前提）。
       */
      try {
        if (typeof document !== "undefined" && document.documentElement) {
          var root = document.documentElement;
          var id = "dsh-model-priority/larger-menu.css";
          var tag = document.querySelector('style[data-plugin-css="' + id + '"]');
          if (!enabled) {
            root.removeAttribute(DMP_LARGER_ATTR);
            if (tag && tag.parentNode) tag.parentNode.removeChild(tag);
          } else {
            // Rebuild the sheet when the scope changes, since the rules differ.
            var wanted = dmpLargerCss(global === true);
            if (tag && tag.getAttribute("data-dmp-scope") !== (global === true ? "global" : "menu")) {
              if (tag.parentNode) tag.parentNode.removeChild(tag);
              tag = null;
            }
            if (!tag) {
              tag = document.createElement("style");
              tag.setAttribute("data-plugin-css", id);
              tag.setAttribute("data-dmp-scope", global === true ? "global" : "menu");
              tag.textContent = wanted;
              document.head.appendChild(tag);
            }
            root.setAttribute(DMP_LARGER_ATTR, "");
          }
        }
      } catch (error) {
        /* cosmetic: never break the panel over it */
      }

      /*
       * 非全局模式必须有 [data-dmp-menu] 才匹配得到，所以这里启动"菜单标记"。
       * 全局模式用不到标记（规则里没有它），顺手关掉观察器把开销降到零。
       */
      try {
        dmpWatchComposerMenus(enabled === true && global !== true);
      } catch (error) {
        /* 标记失败只意味着不放大，绝不影响面板 */
      }
    }


    /**
     * Read the slider's own settings.
     *
     * The Advanced dialog is generated from the same schema the slider validates
     * against, so this returns the normalized object (every key present) rather
     * than a partial hand-written default.
     */
    function dmpSliderSettings() {
      try {
        if (typeof readSettings === "function") return readSettings();
      } catch (error) { /* fall through */ }
      try {
        if (typeof schemaDefaults === "function") return schemaDefaults();
      } catch (error) { /* fall through */ }
      return { motion: "full", reachedTicks: "hidden" };
    }

    /** Write one slider setting and notify the slider so it repaints. */
    function dmpWriteSliderSetting(patch) {
      try {
        if (typeof writeSettings === "function") writeSettings(patch);
      } catch (error) { /* ignore */ }
      // writeSettings already broadcasts; the explicit Event below covers the
      // case where localStorage refused the write and the cache still changed.
      try {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(new window.Event(
            typeof settingsEventName === "function" ? settingsEventName() : "dsh-model-priority:slider-settings",
          ));
        }
      } catch (error) { /* ignore */ }
    }

    /**
     * Whether the particle effect is on.
     *
     * One plain boolean, read on the observer hot path (every DOM mutation), so
     * it must not be an object indirection. Backed by the settings route and
     * refreshed by an event, so a change in the settings page takes effect on
     * the next render without a restart. A missing value defaults to ON,
     * matching the option's default.
     */
    var DMP_PARTICLES_ON = true;

    /** Whether the switch has ever been read from the host (first paint only). */
    var DMP_PARTICLES_LOADED = false;

    /** Adopt a state object as the authoritative particle switch. */
    function dmpSyncParticles(state) {
      if (!state) return;
      var next = state.particleFx !== false;
      if (next === DMP_PARTICLES_ON && DMP_PARTICLES_LOADED) return;
      DMP_PARTICLES_ON = next;
      DMP_PARTICLES_LOADED = true;
      dmpNotifyParticlesChanged();
    }

    /** Tell every mounted slider that the switch moved. */
    function dmpNotifyParticlesChanged() {
      try {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(new window.Event("dsh-model-priority:particles"));
        }
      } catch (error) { /* ignore */ }
    }

    var PRIORITY_DICTS = {
      "en": {
        "meta.title": "Default model priority",
        "meta.description": "Order providers and models, cap usage, and fail over automatically.",
        "title": "More model settings",
        "subtitle": "Failover, appearance, and the order new conversations start from.",
        "autoFailover": "Switch models automatically when one fails",
        "strategyModel": "Switch model first",
        "strategyProvider": "Switch provider first",
        "hintModel": "The model is treated as the fault: this provider’s remaining models are tried in order, then the next provider.",
        "hintProvider": "The provider is treated as the fault: the same model is looked for on the other providers first. If none has it, the next provider’s first model is used, then its models in order.",
        "cardFailover": "When a model fails",
        "cardFailoverDesc": "Which model takes over, and in what order.",
        "cardComposer": "Chat box appearance",
        "cardComposerDesc": "How the model menu and the reasoning slider look in the chat box.",
        "largerModelMenu": "Larger text in the model menu",
        "largerMenuHint": "Enlarge the model menu in the chat box only.",
        "composerHint": "These only change how the menu looks; the models it lists stay as DSH ships them.",
        "enableAll": "Enable all",
        "disableAll": "Disable all",
        "refresh": "Refresh",
        "resetProvider": "Reset this provider’s usage",
        "resetModel": "Reset this model’s usage",
        "resetDone": "Usage reset",
        "resetShrunk": "Usage reset and quota reduced",
        "loading": "Loading…",
        "loadFailed": "Could not load: {error}",
        "saved": "Saved",
        "empty": "No model provider is configured yet. Add one above first.",
        "noModels": "This provider advertises no models.",
        "quotaReached": "quota reached",
        "dragToReorder": "Drag to reorder",
        "moveUp": "Move up",
        "moveDown": "Move down",
        "enableModel": "Enable this model",
        "disableModel": "Disable this model",
        "enableProvider": "Enable this provider",
        "disableProvider": "Disable this provider",
        "quotaTitle": "Token ceiling in millions. 0 means no limit.",
        "usedTitle": "Measured tokens used",
        "colModel": "Provider / model",
        "colQuota": "Limit",
        "colUsed": "Used",
        "providerDeepseekAccount": "DeepSeek Account",
        "providerDeepseek": "DeepSeek",
        "particleFx": "Particles on the reasoning slider",
        "particleFxHint": "Particles grow with the reasoning level. Off restores the plain row.",
        "motionLabel": "Animation",
        "motion_fast": "Fast",
        "motion_quick": "Simple",
        "motion_full": "Full",
        "ticksLabel": "Reached tick marks",
        "ticks_highlight": "Highlighted",
        "ticks_dim": "Same as unreached",
        "ticks_hidden": "Hidden",
        "advancedSettings": "More settings",
        "advancedHint": "Animation, tick marks, particle symbol and the extra effects of the reasoning slider.",
        "close": "Close",
        "largerMenuGlobal": "All menus",
        "largerMenuGlobalHint": "Also enlarge every other menu, including the ones in Settings.",
        "priorityTitle": "Default model priority",
        "priorityDesc": "A new conversation starts on the first enabled model below. A model you pick in the chat box always wins for that session.",
        "sliderLabel": "Reasoning effort",
        "autoDisableOnQuota": "Disable a model when it reaches its quota",
        "autoDisableOnQuotaHint": "A model that hits its token quota leaves the rotation and the next request switches to another one, using the order above.",
        "immediateSwitch": "Switch immediately when a model fails or hits its limit",
        "immediateSwitchOff": "Off: when a model hits its limit or fails, the switch only happens when you start a new conversation.",
        "immediateSwitchOn": "On: when a model hits its limit or fails, it finishes the current reply, and the next message you send switches to another model.",
        "motion_smooth": "Smooth",
        "colorsLabel": "Slider colours",
        "colorStart": "Start",
        "colorMid": "Middle",
        "colorEnd": "Top level",
        "shapeLabel": "Particle shape",
        "shape_dot": "Dot",
        "shape_diamond": "Diamond",
        "shape_spark": "Four-point star",
        "shape_glyph": "Custom symbol",
        "glyphPlaceholder": "One character, e.g. ✦",
        "effectsLabel": "Extra particle effects",
        "effectMeteor": "Occasional meteor",
        "effectMeteorHint": "A short comet crosses the lit part of the track now and then.",
        "effectDepth": "Distant stars",
        "effectDepthHint": "A second, smaller layer of stars behind the main ones.",
        "effectTwinkle": "Twinkle",
        "effectTwinkleHint": "Stars brighten and dim out of step with each other.",
        "effectBurst": "Top-level dust",
        "effectBurstHint": "Entering the top level throws a brief burst of sparks from the knob.",
        "sliderAutoLabel": "Automatic reasoning effort; the slider only changes the decoration",
        "glyphEnable": "Enable",
        "glyphDisable": "Off",
        "glyphLabel": "Custom particle symbol",
        "glyphHintOn": "Every particle uses this symbol.",
        "glyphHintOff": "Off — particles use the shape selected in the chat box card.",
        "resetAllAppearance": "Restore defaults",
        "colQuotaUnitShort": "M",
        "colReset": "Reset",
        "quotaCleared": "Quota cleared",
        "dialogCancel": "Cancel",
        "reEnableExhaustedTitle": "Re-enable this model?",
        "reEnableExhaustedBody": "It ran out of quota and was disabled. Re-enabling sets its quota to 0 (no limit).",
        "reEnableExhaustedOne": "Only this one",
        "enableAllModels": "All models",
        "noDisabledModels": "No model is disabled",
        "enabledAll": "Enabled {n} models",
        "enabledAllWithClear": "Enabled {n} models, cleared quota on {c}",
        "resetAskShrinkTitle": "Reset usage?",
        "resetAskShrinkBody": "Used {used}. Resetting keeps the quota; lowering it would leave {left}.",
        "resetAskShrinkOnly": "Keep quota",
        "resetAskShrinkBoth": "Lower quota",
        "providerQuotaTitle": "Provider-wide cap: total tokens across all its models. Once reached, every model under it stops — even ones with no quota of their own.",
        "providerUsedTitle": "Tokens used by every model in this provider",
        "resetAllQuotas": "Reset limits",
        "resetAllQuotasHint": "Set every model's quota to 0 (no limit), including provider-wide caps",
        "resetAllUsage": "Reset usage",
        "quotaResetAll": "All quotas cleared",
        "enableAllHint": "Turn on every provider and every model",
        "disableAllHint": "Turn off every provider and every model",
        "refreshHint": "Reload the list and usage from the host, then re-check every quota and re-derive each model's state",
        "resetAllUsageHint": "Set the used tokens of every model back to 0",
        "reEnableProviderTitle": "Re-enable this provider?",
        "reEnableProviderBody": "It reached its provider-wide quota and was disabled. Re-enabling turns every model under it back on, and clears the quotas on the ones that ran out.",
        "reEnableProviderOne": "Enable all of them",
        "autoFailoverHint": "When a model fails, the next request goes to the next route below instead of stopping.",
        "strategyModelHint": "Treat the model as the fault: try this provider's remaining models first, then the next provider.",
        "strategyProviderHint": "Treat the provider as the fault: look for the same model on other providers first.",
        "providerEnabledAll": "Provider and its models enabled"
      },
      "zh": {
        "meta.title": "默认模型优先级",
        "meta.description": "对供应商与模型排序、设置用量上限，并在失效时自动切换。",
        "title": "更多模型设置",
        "subtitle": "失效切换、聊天框外观，以及新对话的起始顺序。",
        "autoFailover": "模型失效时自动切换",
        "strategyModel": "优先切换模型",
        "strategyProvider": "优先切换供应商",
        "hintModel": "认为模型出了问题：先把这个供应商剩下的模型按顺序试完，再换下一个供应商。",
        "hintProvider": "认为供应商出了问题：先在其他供应商里找同一个模型；都没有时，用下一个供应商的第一个模型，再依次往下。",
        "cardFailover": "模型失效时",
        "cardFailoverDesc": "由哪个模型接替，以及按什么顺序。",
        "cardComposer": "聊天框外观",
        "cardComposerDesc": "聊天框里模型菜单与推理滑条的样子。",
        "largerModelMenu": "聊天框模型菜单更大字体",
        "largerMenuHint": "只放大聊天框里的模型菜单。",
        "composerHint": "这里只改变菜单的外观，菜单里列出的模型仍由 DSH 决定。",
        "enableAll": "全部启用",
        "disableAll": "全部禁用",
        "refresh": "刷新",
        "resetProvider": "重置该供应商的用量",
        "resetModel": "重置该模型的用量",
        "resetDone": "用量已重置",
        "resetShrunk": "用量已重置，限额已下调",
        "loading": "加载中…",
        "loadFailed": "加载失败：{error}",
        "saved": "已保存",
        "empty": "还没有配置任何模型供应商，请先在上方添加。",
        "noModels": "该供应商未提供模型。",
        "quotaReached": "已达限额",
        "dragToReorder": "拖动以排序",
        "moveUp": "上移",
        "moveDown": "下移",
        "enableModel": "启用此模型",
        "disableModel": "禁用此模型",
        "enableProvider": "启用此供应商",
        "disableProvider": "禁用此供应商",
        "quotaTitle": "限额（单位 M）。填 0 表示不限额。",
        "usedTitle": "已统计的 token 用量",
        "colModel": "供应商 / 模型",
        "colQuota": "限额",
        "colUsed": "已用",
        "providerDeepseekAccount": "DeepSeek 账号",
        "providerDeepseek": "DeepSeek",
        "particleFx": "推理等级滑块粒子效果",
        "particleFxHint": "粒子随推理等级增强而变多；关闭后恢复官方原始那一行。",
        "motionLabel": "动画效果",
        "motion_fast": "快速动画",
        "motion_quick": "简洁动画",
        "motion_full": "完整动画",
        "ticksLabel": "已到达档位的刻度点",
        "ticks_highlight": "亮白显示",
        "ticks_dim": "与未到达同色",
        "ticks_hidden": "隐藏",
        "advancedSettings": "更多设置",
        "advancedHint": "推理滑块的动画、刻度点、粒子符号与叠加特效。",
        "close": "关闭",
        "largerMenuGlobal": "全局",
        "largerMenuGlobalHint": "同时放大其他所有菜单，包括设置页里的。",
        "priorityTitle": "默认模型优先级",
        "priorityDesc": "新对话从下方第一个已启用的模型开始。你在聊天框里选定的模型，对该会话始终优先。",
        "sliderLabel": "推理等级",
        "autoDisableOnQuota": "达到限额后自动停用",
        "autoDisableOnQuotaHint": "模型用完限额后自动退出轮次，下一次请求按上面选的顺序切换到其他模型。",
        "immediateSwitch": "模型失效或限额时立即切换",
        "immediateSwitchOff": "关：当模型限额或失效时，只有启用另一个新对话时才会自动切换。",
        "immediateSwitchOn": "开：当模型限额或失效时，它会完成当前这一段回答，你发的下一句话就会切换到其他模型。",
        "motion_smooth": "平滑吸附",
        "colorsLabel": "滑条配色",
        "colorStart": "起始色",
        "colorMid": "中段色",
        "colorEnd": "最高档",
        "shapeLabel": "粒子形状",
        "shape_dot": "圆点",
        "shape_diamond": "菱形",
        "shape_spark": "四角星",
        "shape_glyph": "自定义符号",
        "glyphPlaceholder": "一个字符，例如 ✦",
        "effectsLabel": "叠加粒子效果",
        "effectMeteor": "偶发流星",
        "effectMeteorHint": "点亮的轨道上偶尔划过一颗带尾的流星。",
        "effectDepth": "远景小星",
        "effectDepthHint": "在主粒子后面再加一层更小的星点，拉开层次。",
        "effectTwinkle": "星光微闪",
        "effectTwinkleHint": "星点错开明暗变化，让轨道有轻微闪烁。",
        "effectBurst": "最高档星尘",
        "effectBurstHint": "跨入最高档时，旋钮附近短暂迸发一簇星光。",
        "sliderAutoLabel": "自动推理等级，滑条仅控制装饰效果",
        "glyphEnable": "启用",
        "glyphDisable": "不启用",
        "glyphLabel": "自定义粒子符号",
        "glyphHintOn": "所有粒子都用这个符号。",
        "glyphHintOff": "不启用 —— 粒子使用聊天框外观卡片里选中的形状。",
        "resetAllAppearance": "恢复默认选项",
        "colQuotaUnitShort": "M",
        "colReset": "重置",
        "quotaCleared": "限额已清零",
        "dialogCancel": "取消",
        "reEnableExhaustedTitle": "重新启用这个模型？",
        "reEnableExhaustedBody": "它已用完限额被自动停用。重新启用会改为不限额。",
        "reEnableExhaustedOne": "只启用这个",
        "enableAllModels": "启用全部模型",
        "noDisabledModels": "没有已停用的模型",
        "enabledAll": "已启用 {n} 个模型",
        "enabledAllWithClear": "已启用 {n} 个模型，其中 {c} 个限额已清零",
        "resetAskShrinkTitle": "重置用量？",
        "resetAskShrinkBody": "已用 {used}。只重置则限额不变；下调后剩余 {left}。",
        "resetAskShrinkOnly": "限额不变",
        "resetAskShrinkBoth": "下调限额",
        "providerQuotaTitle": "供应商总限额：这个供应商下所有模型的合计上限。达到后下面所有模型都会停用，包括自己没设限额的。",
        "providerUsedTitle": "这个供应商下所有模型的已用 token 之和",
        "resetAllQuotas": "重置限额",
        "resetAllQuotasHint": "把所有模型的限额调为 0（= 不限额），供应商总限额也一并清零",
        "resetAllUsage": "重置已用",
        "quotaResetAll": "所有限额已清零",
        "enableAllHint": "启用所有供应商和所有模型",
        "disableAllHint": "禁用所有供应商和所有模型",
        "refreshHint": "从宿主重新读取列表与用量，并重新核对限额、重新判定每个模型的状态",
        "resetAllUsageHint": "把所有模型的已用 token 清零",
        "reEnableProviderTitle": "重新启用这个供应商？",
        "reEnableProviderBody": "它已达到供应商总限额被停用。重新启用会把下面所有模型一起打开，并把已经用完额度的模型限额清零。",
        "reEnableProviderOne": "全部启用",
        "autoFailoverHint": "模型失效时，下一次请求会改走下面的下一条路线，而不是直接停下。",
        "strategyModelHint": "认为模型出了问题：先把这个供应商剩下的模型试完，再换下一个供应商。",
        "strategyProviderHint": "认为供应商出了问题：先在其他供应商里找同一个模型。",
        "providerEnabledAll": "供应商及其模型已启用"
      }
    };

    function __dshPriorityApplySettings(ctx) {
      installPriorityStyles();

      // Apply the visual options now, not when the page is first opened.
      dmpBootstrapVisualOptions();

      // Register the dictionaries for anything else that reads this namespace.
      try {
        ctx.effect(function () {
          return ctx.locale.register(PRIORITY_NS, PRIORITY_DICTS);
        }, "dsh-model-priority: locale");
      } catch (error) {
        /* the local lookup below does not depend on it */
      }

      /** The active language id, or an empty string when unavailable. */
      function activeLocale() {
        try {
          var snapshot = ctx.locale.getLocale ? ctx.locale.getLocale() : ctx.locale.getSnapshot();
          if (typeof snapshot === "string") return snapshot;
          if (snapshot && typeof snapshot.id === "string") return snapshot.id;
          if (snapshot && typeof snapshot.locale === "string") return snapshot.locale;
        } catch (error) { /* fall through */ }
        try {
          if (typeof document !== "undefined" && document.documentElement) {
            return document.documentElement.getAttribute("lang") || "";
          }
        } catch (error) { /* fall through */ }
        return "";
      }

      /**
       * Pick a dictionary.
       *
       * Chinese ids look like zh, zh-CN or zh-Hans; anything else uses the
       * English dictionary, which is also the fallback for a missing key.
       */
      function dictFor(localeId) {
        var id = String(localeId || "").toLowerCase();
        if (id.indexOf("zh") === 0) return PRIORITY_DICTS.zh;
        return PRIORITY_DICTS.en;
      }

      /** Translate one key, preferring the active language then English. */
      function translateWith(localeId, key) {
        var primary = dictFor(localeId);
        if (primary && typeof primary[key] === "string") return primary[key];
        if (PRIORITY_DICTS.en && typeof PRIORITY_DICTS.en[key] === "string") return PRIORITY_DICTS.en[key];
        return key;
      }

      var Panel = function () {
        // Re-read the language on every render so a switch is picked up.
        var localeId = activeLocale();
        return React.createElement(PriorityPanel, {
          t: function (key) { return translateWith(localeId, key); },
        });
      };

      ctx.effect(function () {
        return ctx.slots.inject("settings.models.footer", function () {
          return ctx.slots.register({
            name: "settings.models.footer",
            id: "dsh-model-priority",
            order: 10,
          }, Panel);
        });
      }, "dsh-model-priority: settings footer");
    }

    return module.exports;
  },
});
