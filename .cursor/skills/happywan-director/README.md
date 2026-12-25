<div align="center">

# 🎬 HappyWan Director · 纯分镜与视频提示词导演

**把剧本翻成 AI 一眼能画出来的画面——给 AI 看的大白话，不是给人看的分析**

`V3.6` ｜ 9:16 / 16:9 ｜ 2–45s ｜ 原生 70 路引用槽 ｜ HW1~HW21 机检

![Version](https://img.shields.io/badge/%E7%89%88%E6%9C%AC-V3.6-6a5acd?style=for-the-badge)
![Model](https://img.shields.io/badge/HappyWan-%E5%8E%9F%E7%94%9F%E8%A7%84%E6%A0%BC-9d4edd?style=for-the-badge)
![Aspect](https://img.shields.io/badge/%E7%94%BB%E5%B9%85-9%3A16%20%7C%2016%3A9-38bdf8?style=for-the-badge)
![Segment](https://img.shields.io/badge/%E6%AE%B5%E9%95%BF-2~45s-00b4d8?style=for-the-badge)
![QC](https://img.shields.io/badge/%E6%9C%BA%E6%A3%80-HW1~HW21-ff6b6b?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-ffca3a?style=for-the-badge)

</div>

> **一句话**：只做一件事——把剧本变成「摄影机直接拍得出来」的 HappyWan 视频提示词。不写剧本、不出图、不做白模、不碰剪辑。

---

## 🧭 这是什么

一套面向 **阿里 HappyWan** 的工业级**纯分镜与视频提示词导演系统**（Agent Skill）。以电影级**表演引擎 × Blocking First 空间调度**为大脑，核心贯彻**「写给 AI 看的纯画面语言」**：

> 每写一句只问一句——**这句话摄影机能直接拍出来吗？**
> 给人看的内部发力词、心理词、抽象状态词全部剔除，换成肉眼可见的动作轨迹、打到哪儿、被打的人怎么歪、怎么飞、怎么倒。

**触发场景**：剧本 / 小说片段 → HappyWan 电影级分镜；挂 `@图N / @视频N / @音频N` 的参考项目写防穿帮提示词；对已有稿跑 HW1~HW21 机检并修复穿帮。

## 🎯 启动锁定（缺项先问，已指定直接开工）

| 锁 | 取值 | 说明 |
|:---:|:---|:---|
| **画幅** | 9:16 竖屏 / 16:9 横屏 | 全片统一，二选一 |
| **视觉画风** | 写实电影 / 国漫 3D 半写实 / 2D 动画 | 室内外光源与材质严格隔离 |
| **素材挂载** | 纯文生 / `@图N` `@视频N` `@音频N` | 有素材时输出【参考素材绑定】，写明每张的唯一职责与禁用边界 |
| **戏份类型** | 纯文戏（默认）/ 打斗动作 | 打斗定档 R1 写实克制 / R2 传统武侠 / R3 玄幻仙侠；可含 1v2 / 1v3 / 2v2 |

## 🔥 导演五根支柱

| 支柱 | 内容 |
|:---|:---|
| **AI 可视大白话** | 只写摄影机拍得到的画面；情绪一律正向直写面部可见变化 |
| **构图 × 景别阶梯** | 八级景别（远/全/中全/中/中近/近/特写/大特写微距）× 八大电影构图；相邻镜头景别差 ≥1–2 级或 ≥30° 机位角；禁齐脖颈裁切 |
| **动静相生运镜** | 推拉摇移跟升降环转甩；纯固定机位占比 **≤35%**，禁连续 3 镜同一运镜 |
| **Blocking First** | 先定三维片场真实尺寸与唯一轴线，再排镜头 |
| **物理因果 × 唯一光源 × 同期声** | 全程 **1x 常速实拍**；唯一主光源物理锁（特写沿用同侧光不补面光）；声音透视衰减、默认无 BGM |

### 实测防穿帮六铁律

1. **位移先于特写**（防幽灵手与来回瞬移）
2. **后景配角反木桩**（必给警戒微反应与视线追踪，三人以上错峰 0.3–0.5s）
3. **双人同侧避过肩**（防手臂嫁接）
4. **手部大特写锁死双手**（防多手残影）
5. **禁借同类核心家具前景**（防家具增殖与切头）
6. **结尾出画锁门槛方向**（防人物撞门框）

## ⚙️ 导演四步工作流

1. **Step 1 · 导演意图与表演拆解** → 读 `director-decision.md`（戏眼、全员活人微反应、目标/阻碍/策略/节拍）
2. **Step 2 · Blocking First 空间拓扑** → 读 `blocking-and-spatial.md` + `camera-and-blocking.md`（超 45s 拆段时输出《跨段空间交接卡》）
3. **Step 3 · 翻译成给 AI 看的纯画面提示词** → 读 `pacing-dialogue-sound.md` + `happywan-native-spec.md`（打戏加载 `combat-*`）
4. **Step 4 · 机检 HW1~HW21** → 跑到 `0 FAIL` 才交付

## 📂 模块索引（按需加载）

| 模块 | 触发 |
|:---|:---|
| `references/director-decision.md` | 每次必读 · 表演引擎 × AI 可视语言转译 |
| `references/blocking-and-spatial.md` | 每次必读 · Blocking First 防穿帮体系 |
| `references/camera-and-blocking.md` | 每次必读 · 八级景别 × 八大构图 × 十运镜 |
| `references/pacing-dialogue-sound.md` | 每次必读 · 声音透视与节奏预算 |
| `references/happywan-native-spec.md` | 每次必读 · HappyWan 原生规格 |
| `references/combat-core-and-physics.md` | 打斗必读 · R1/R2/R3 三档定级 |
| `references/combat-moves-library.md` | 打斗选招按需 · 实战招式弹药库 |
| `references/combat-scenes-and-multi.md` | 打斗场景 / 多人围攻 · 二十大场景 + 1v2 / 2v2 调度 |

## 🛠 脚本工具链

```bash
# ① 按需模块路由切片（返回本场必读模块清单）
python3 -B scripts/slice_context.py --ratio 16:9 --scene dialogue
python3 -B scripts/slice_context.py --ratio 16:9 --scene combat --tier R1 --multi

# ② 出稿前门内机检（HW1~HW21，FAIL = 0 才交付）
python3 -B scripts/validate_happywan.py <提示词.md>
python3 -B scripts/validate_happywan.py <打斗.md> --combat --allow-decimal

# ③ 技能包完整性自检
python3 -B scripts/check_package.py
```

> 回归夹具在 `scripts/tests/`：坏稿 `bad_case_bloopers.md` 必红（7 FAIL），好稿 `good_case_pass.md` 必绿（21 PASS）。

## 📦 结构

```
happywan-director/
├── SKILL.md                        主控：支柱 · 锁定 · 路由 · 工作流 · 输出骨架
├── references/                     8 份执行级模块
│   ├── director-decision.md        表演引擎 × AI 可视语言转译
│   ├── blocking-and-spatial.md     Blocking First · 防穿帮六铁律
│   ├── camera-and-blocking.md      景别 × 构图 × 运镜 · 光源锁
│   ├── pacing-dialogue-sound.md    声音透视 · 节奏预算
│   ├── happywan-native-spec.md     2–45s · 70 路引用 · 原生符号
│   ├── combat-core-and-physics.md  R1/R2/R3 · 1x 常速
│   ├── combat-moves-library.md     招式弹药库
│   └── combat-scenes-and-multi.md  二十大场景 · 多人调度
└── scripts/
    ├── slice_context.py            按需模块路由
    ├── validate_happywan.py        HW1~HW21 机检
    ├── check_package.py            包完整性自检
    └── tests/                      good / bad 回归夹具
```

## 🧾 边界

- **纯分镜出词**：不写剧本、不出图、不做白模、不碰剪辑
- **HappyWan 原生规格**：2–45s / 24fps / 20,000 字符上限 / 70 路 1 基参考引用 / 原生台词·音效符号
- **全程 1x 常速实拍**：不用慢动作或升格漂浮
- **素材职责隔离**：每张 `@` 只给唯一职责，不用到无关底色、分格线与文字标注

## 📄 License

[MIT](./LICENSE)

---

<div align="center">

# 🇬🇧 English Overview

## HappyWan Director · Pure Storyboard & Video Prompt Director

**Turn a script into what the camera can literally shoot — plain visual language for AI, not internal analysis for humans.**

`V3.6` · 9:16 / 16:9 · 2–45 s · 70 one-based reference slots · HW1–HW21 QC

</div>

**What it is**: an industrial **storyboard-and-video-prompt director skill** for Alibaba **HappyWan**. Built on a cinematic acting engine and Blocking-First spatial blocking, it enforces one rule: every sentence must be something the camera can photograph — internal force terms, psychological words and abstract states get translated into visible motion, impact and reaction.

**When to use**: script / novel fragment → HappyWan cinematic storyboard; projects carrying `@imageN / @videoN / @audioN` references needing anti-blooper prompts; running HW1–HW21 QC on an existing draft and repairing jump cuts, teleporting or multi-hand artifacts.

**Startup locks**: aspect (9:16 / 16:9, one per film) · visual style · reference-material state (text-only or mounted refs) · scene type (dialogue / combat with R1–R3 intensity tiers).

**Five pillars**

| Pillar | Content |
|:---|:---|
| **Visible-only language** | Only what the camera can see; emotions written forward as visible facial changes |
| **Shot-size ladder × composition** | Eight shot sizes × eight cinematic compositions; adjacent shots differ by ≥1–2 sizes or ≥30°; no neck-level cropping |
| **Dynamic camera** | Push / pull / pan / truck / follow / rise / descend / orbit / rotate / whip; static shots ≤35 %, never three identical moves in a row |
| **Blocking First** | Real 3-D set dimensions and a single axis before any shot is planned |
| **Physics, single light source, diegetic sound** | 1× real-time throughout; one physical key light (close-ups keep the same side light); sound perspective falloff, no BGM by default |

**Six field-tested anti-blooper laws**: move before close-up · background cast never freeze (stagger 0.3–0.5 s for 3+ people) · avoid over-the-shoulder when both are on the same side · lock both hands in hand close-ups · no same-type furniture as foreground framing · door-frame exit direction at the end.

**Four-step workflow**: director intent & acting breakdown → Blocking First spatial topology → translate into visible-only prompt (load native spec and combat modules as needed) → run `validate_happywan.py` to 0 FAIL.

```bash
python3 -B scripts/slice_context.py --ratio 16:9 --scene dialogue
python3 -B scripts/validate_happywan.py prompt.md
python3 -B scripts/validate_happywan.py fight.md --combat --allow-decimal
python3 -B scripts/check_package.py
```

**Structure**: 1 `SKILL.md` + 8 reference modules + 3 scripts (routing slice, HW1–HW21 lint, package check) with good/bad regression fixtures.

**Scope**: storyboard prompts only — no scriptwriting, no image generation, no white-model, no editing. **License**: MIT.
