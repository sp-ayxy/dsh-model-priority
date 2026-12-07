# 第三方作品声明 / Third-Party Notices

`dsh-model-priority` 包含（并修改了）以下两个第三方 MIT 许可项目的代码。
两份上游许可证都**允许**修改与再分发，唯一要求是保留版权声明与许可全文——本文件即为该要求的履行。
以下声明对"本项目的哪一部分来自哪里"给出对应关系。

This project contains code from, and modifications of, the two MIT-licensed
projects below. Both upstream licenses **permit** modification and
redistribution; the only condition is that the copyright notice and the full
permission notice are retained. This file satisfies that condition, and records
which part of this project comes from which upstream.

---

## 1. dsh-codex-effort-slider v2.0.1

- 仓库 / Repository: <https://github.com/Microqian2th/dsh-codex-effort-slider>
- 版本 / Version: `v2.0.1`（tag `v2.0.1`，2026-12-04）
- 许可证 / License: MIT
- 版权 / Copyright: `Copyright (c) 2026 dsh-codex-effort-slider contributors`

### 本项目中用到的部分

`client.js` 的 §1–§6（推理等级滑条本体）：样式表与设计令牌、滑条设置
schema 与校验、几何与运动引擎（`motionStep` / `motionParamsForMode` 等）、
配色与星空粒子的纯函数、官方模型目录访问器与模型菜单那一行的 DOM 桥、
`CodexEffortSlider` 组件本体。这些代码以 2.0.1 引擎为基础移植进本插件。

### 本项目的修改（Modifications）

- 移除滑条的右键 / 长按设置面板：同一批选项改由本插件的「更多设置」对话框
  与「聊天框外观」卡片承担，滑条因此不再吃掉宿主的上下文菜单与长按手势。
- 移除"模型按钮渐变环"（`composerBar`）选项——本插件不画那一圈。
- 设置存储改用本插件自己的键（`dsh-model-priority.slider-settings`），
  避免与仍然安装着的上游包互相覆盖；旧键（`dsh-codex-effort-slider.settings`）
  仅作为一次性迁移来源读取。
- 设置 schema 升到 v5：粒子形状拆成 `baseShape` + `glyphEnabled`，由
  `shapeFor()` 推导最终生效形状；老数据按新 schema 迁移而不丢弃。
- 粒子与刻度的取值、动效参数保留上游 2.0.1 的标定，仅在注释中补记了本插件
  适配时踩到的问题。

### 上游许可证全文 / Upstream license

```
MIT License

Copyright (c) 2026 dsh-codex-effort-slider contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. dsh-reasoning-slider v0.1

- 仓库 / Repository: <https://github.com/qjcnmd/dsh-reasoning-slider>
- 版本 / Version: `v0.1`
- 许可证 / License: MIT
- 版权 / Copyright: `Copyright (c) 2026 qjcnmd`

### 本项目中用到的部分

「聊天框模型菜单更大字体」这一项的排版取值：菜单项的最小行高、内边距、
圆角，模型名的字号 / 字重 / 行高，以及供应商分组标题的字号与字重，均沿用
该插件的视觉约定（`client.js` 中 `dmpLargerCss()` 处已逐条注明来源）。
此外，模型目录访问与注入服务声明的若干工程细节（`remote` /
`remote.session` 等）也参考了该插件的实现与它踩过的坑。

### 本项目的修改（Modifications）

- 只借用排版数值，不复制其滑条组件：本插件的滑条来自上面第 1 项。
- 用一条作用域样式表 + 根属性（`data-dmp-larger-menu`）实现放大，
  不替换、不重绘宿主菜单的 DOM，关掉即恢复宿主原样。
- 增加"仅聊天框内菜单 / 全部菜单"两级作用域，默认只影响聊天框。

### 上游许可证全文 / Upstream license

```
MIT License

Copyright (c) 2026 qjcnmd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
