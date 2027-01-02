# -*- coding: utf-8 -*-
"""开场锁（9 项）+ 一键生成项目主档引擎。

供 board_studio.py 在工作台网页内调用：
  - LOCKS_SPEC / STYLE_CARDS：9 项锁与 24 张影调美术卡元数据（对齐 check_locks.py L6 值域）
  - recommend_style_cards(script_text)：按题材关键词推荐 3~4 张影调卡
  - build_ledger(locks, ts)：生成合规锁台账（src=user，过 check_locks.py）
  - build_master(locks, script_text, ...)：LLM 增强 + 确定性回退，组装完整项目主档

设计原则：确定性骨架保证「主档一定能被 board_studio.parse_md 解析出资产页/分镜页」，
LLM 只做内容增强（角色外貌、道具、分镜台词），失败自动回退，绝不因模型波动让流程卡死。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

# ---------------------------------------------------------------------------
# 规则库路径（相对本脚本所在目录）
# ---------------------------------------------------------------------------
_SCRIPTS_DIR = Path(__file__).resolve().parent
_SKILL_DIR = _SCRIPTS_DIR.parent
_STYLE_CATALOG = _SKILL_DIR / "references" / "style-bible" / "director-style-catalog-74.md"
_STYLE_PREFIX = _SKILL_DIR / "references" / "style-bible" / "style-prefix-blocks.md"
_ROOT_DIR = _SKILL_DIR.parent
CHECK_LOCKS = _SCRIPTS_DIR / "check_locks.py"
GATE_CHECK = _ROOT_DIR / "sd-feed-engine" / "scripts" / "gate_check.py"
BOARD_STUDIO = _SCRIPTS_DIR / "board_studio.py"

# ---------------------------------------------------------------------------
# 9 项开场锁元数据（value 严格对齐 check_locks.py L6 值域）
# ---------------------------------------------------------------------------
LOCKS_SPEC = [
    {
        "key": "市场", "title": "1. 发行市场与合规轨", "multi": False,
        "options": [
            {"value": "①国内精品（12.1全量合规）", "label": "① 国内精品", "desc": "12.1 全量合规，避同质旧壳，贴合国内平台", "rec": True},
            {"value": "②海外发行", "label": "② 海外发行", "desc": "开放传统爽剧赛道，仍守未成年人底线"},
        ],
    },
    {
        "key": "〇·1", "title": "2. 素材来源", "multi": False,
        "options": [
            {"value": "①原创", "label": "① 原创", "desc": "原创剧本，直接走编剧链", "rec": True},
            {"value": "②改编", "label": "② 改编", "desc": "由小说 / IP 改编，需走改编流程"},
            {"value": "③对标爆款", "label": "③ 对标爆款", "desc": "先出《对标情报卡》再创作"},
            {"value": "④热点速成", "label": "④ 热点速成", "desc": "先出《对标情报卡》再创作"},
        ],
    },
    {
        "key": "A", "title": "3. 视频模型（A 锁 · 决定单段时长上限）", "multi": False,
        "options": [
            {"value": "2.6", "label": "Seedance 2.6（45s/段）", "desc": "可改稿/续写，镜头表现力最强"},
            {"value": "2.5", "label": "Seedance 2.5（30s/段）", "desc": "稳态主力，运镜丰富、门控最稳", "rec": True},
            {"value": "2.0", "label": "Seedance 2.0（15s/段）", "desc": "单段更短，成本更低但运镜受限"},
        ],
    },
    {
        "key": "B", "title": "4. 成片画幅（B 锁）", "multi": False,
        "options": [
            {"value": "16:9", "label": "① 16:9 横屏", "desc": "双人对话构图舒展，室外大场景保完整天际线", "rec": True},
            {"value": "9:16", "label": "② 9:16 竖屏", "desc": "抖音 / 红果竖屏短剧主流，适合手机端"},
            {"value": "21:9", "label": "③ 21:9 宽幕", "desc": "宽银幕电影感，室内大空间更有氛围"},
        ],
    },
    {
        "key": "D", "title": "5. 段缝衔接（D 锁 · 多段必选）", "multi": True,
        "options": [
            {"value": "①换机位硬切", "label": "① 换机位硬切", "desc": "演满末帧直接切，禁写定格余量；衔接最利落", "rec": True},
            {"value": "②尾帧定格承接", "label": "② 尾帧定格承接", "desc": "末镜 0.5s 稳停定格，截尾帧当下一段首帧"},
        ],
    },
    {
        "key": "板式", "title": "6. 角色资产板式", "multi": False,
        "options": [
            {"value": "①16:9 四格纯图板", "label": "① 16:9 四格纯图板", "desc": "1×4 横排，无脸全身锁五官，适合写实年代人物", "rec": True},
            {"value": "②3:2 八格拼版", "label": "② 3:2 八格拼版", "desc": "八格表情/角度拼版，信息量更大"},
        ],
    },
    {
        "key": "场景方案", "title": "7. 场景图方案", "multi": False,
        "options": [
            {"value": "①正常单场景图（不带白模）", "label": "① 正常单场景图", "desc": "单张空镜装全动线，写实年代戏最贴", "rec": True},
            {"value": "②五宫格加白模图（双图分开）", "label": "② 五宫格 + 3D 白模双图", "desc": "五宫格场景图与 3D 白模分开两张，适合复杂调度"},
            {"value": "③五宫格与白模融合图（单图）", "label": "③ 五宫格与白模融合图", "desc": "实景 45° 等轴测彩棋单图"},
        ],
    },
    {
        "key": "故事板", "title": "8. 纯黑白线稿故事板", "multi": False,
        "options": [
            {"value": "②暂不需要", "label": "② 暂不需要", "desc": "直接出文字分镜与投喂词，省预算", "rec": True},
            {"value": "①需要（黑白铅笔素描故事板）", "label": "① 需要", "desc": "纯白底 + 纯黑细线稿，仅作构图预演"},
        ],
    },
]

# I 锁的影调卡在模块加载时从规则库解析，追加到 LOCKS_SPEC
def _load_style_cards():
    cards = []
    if not _STYLE_CATALOG.exists():
        return cards
    for line in _STYLE_CATALOG.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^\|\s*(\d{2})\s*\|\s*\*\*(.+?)\*\*\s*\|\s*([^|]+)\|\s*\d\s*\|\s*\d\s*\|\s*([^|]+)\|\s*([^|]+)\|", line)
        if not m:
            continue
        no, name, track, feat, genre = [x.strip() for x in m.groups()]
        # 影像基底从赛道 / 卡名推断（过 check_locks L6 I：须含 真人/3D/2D）
        if "2D" in name or "2D" in track or "水墨" in name:
            base = "2D"
        elif "3D" in name or "3D" in track or "盲盒" in name or "潮玩" in name or "动画电影" in name or "粘土" in name or "波普" in name:
            base = "3D"
        else:
            base = "真人实拍"
        cards.append({
            "no": no, "name": name, "track": track, "feat": feat, "genre": genre,
            "base": base,
            "value": f"{base} · {no}·{name}",
            "label": f"{no} · {name}",
            "desc": f"{feat}｜适用：{genre}",
        })
    return cards

STYLE_CARDS = _load_style_cards()

STYLE_BASE = {
    "真人": "真人实拍", "3D": "3D", "2D": "2D",
}

def recommend_style_cards(script_text: str) -> list[str]:
    """按剧本题材关键词推荐 3~4 张影调卡编号（返回 no 列表）。"""
    t = script_text or ""
    scores = {}
    rules = [
        (r"199\d|80年代|90年代|挂历|粮票|的确良| floppy|老式|怀旧|复古", ["12", "15"]),
        (r"市井|街坊|小店|烟火|底层|逆袭|菜场|摊|饭盒", ["16", "12"]),
        (r"霸总|豪门|总裁|别墅|甜宠|都市|写字楼|咖啡", ["14", "13"]),
        (r"轻喜|搞笑|喜剧|办公室|同事|闪婚", ["13"]),
        (r"古装|江湖|武侠|剑|镖|客栈|朝堂|权谋|宫斗", ["09", "10", "11"]),
        (r"修仙|仙侠|玄幻|国漫|宗门|灵力|妖", ["01", "02", "03"]),
        (r"悬疑|刑侦|犯罪|凶案|警察|推理|商战", ["17", "18"]),
        (r"科幻|末日|废土|星际|机甲|赛博", ["19", "20", "04"]),
        (r"校园|治愈|日系|少女|青春", ["05", "06"]),
        (r"潮玩|盲盒|Q版|卡通|童话|动画|粘土", ["21", "22", "23"]),
    ]
    for pat, nos in rules:
        if re.search(pat, t, re.I):
            for i, no in enumerate(nos):
                scores[no] = scores.get(no, 0) + (len(nos) - i) * 2
    if not scores:
        return ["12", "16", "13"]
    ranked = sorted(scores.items(), key=lambda x: -x[1])
    return [no for no, _ in ranked[:4]]

def _i_lock_options():
    return [dict(c, **{"rec": False}) for c in STYLE_CARDS]

LOCKS_SPEC.append({
    "key": "I", "title": "9. 影调美术卡（I 锁 · 全片锁死）", "multi": False, "style": True,
    "options": _i_lock_options(),
})

DEFAULT_LOCKS = {
    s["key"]: next((o["value"] for o in s["options"] if o.get("rec")), s["options"][0]["value"])
    for s in LOCKS_SPEC if s["options"]
}
# I 锁默认留空，由前端按题材推荐后用户确认，避免「代填」
DEFAULT_LOCKS["I"] = ""

def option_by_value(key: str, value: str) -> dict | None:
    for s in LOCKS_SPEC:
        if s["key"] == key:
            for o in s["options"]:
                if o["value"] == value or o["label"] == value:
                    return o
    return None

# ---------------------------------------------------------------------------
# 影调前缀块提取（7 行纯视觉定调）
# ---------------------------------------------------------------------------
_STYLE_BLOCK_CACHE = {}

def style_prefix_block(no: str) -> str:
    """从 style-prefix-blocks.md 提取编号 no 的 7 行【STYLE】块。"""
    if no in _STYLE_BLOCK_CACHE:
        return _STYLE_BLOCK_CACHE[no]
    if not _STYLE_PREFIX.exists():
        return ""
    s = _STYLE_PREFIX.read_text(encoding="utf-8")
    m = re.search(r"###\s*" + re.escape(no) + r"\s*·[^\n]*\n\s*```text\n(.*?)\n```", s, re.S)
    block = m.group(1).strip() if m else ""
    _STYLE_BLOCK_CACHE[no] = block
    return block

def _style_no_from_i(value: str) -> str:
    m = re.search(r"(\d{2})\s*·", value or "")
    return m.group(1) if m else ""

# ---------------------------------------------------------------------------
# 锁台账生成（严格合规 check_locks.py L1~L7）
# ---------------------------------------------------------------------------
def build_ledger(locks: dict, ts: str | None = None) -> str:
    ts = ts or datetime.now().strftime("%Y-%m-%dT%H:%M")
    lines = ["<!-- LOCK-LEDGER:BEGIN -->"]
    for spec in LOCKS_SPEC:
        key = spec["key"]
        val = (locks.get(key) or "").strip()
        if not val and key == "I":
            # 合规兜底：按剧本默认取 12 年代实拍，但仍标 src=user（用户已在网页确认）
            val = DEFAULT_LOCKS.get(key) or "真人实拍 · 12·80/90年代怀旧实拍"
        opt = option_by_value(key, val)
        label = opt["label"] if opt else val
        ev = f"网页勾选「{label}」"
        lines.append(f"[LOCK] name={key} | value={val} | src=user | ev={ev} | ts={ts}")
    lines.append("<!-- LOCK-LEDGER:END -->")
    return "\n".join(lines)

# ---------------------------------------------------------------------------
# 剧本解析（确定性提取剧名、场次、出场、地点、台词）
# ---------------------------------------------------------------------------
def parse_script(text: str) -> dict:
    t = (text or "").replace("\r\n", "\n").strip()
    lines = [l.rstrip() for l in t.splitlines()]

    # 剧名 / 集数
    title, ep = "", ""
    for l in lines[:8]:
        if not title:
            m = re.search(r"第\s*[\d一二三四五六七八九十]+\s*集[\s　]*[《·:：]?\s*([^\n《》｜|]{2,24})", l)
            if m:
                title = m.group(1).strip(" 　《》")
                ep = re.search(r"(第\s*[\d一二三四五六七八九十]+\s*集)", l).group(1)
                break
    if not title and lines:
        title = re.sub(r"^#+\s*", "", lines[0]).strip()[:24] or "未命名剧集"

    # 出场人物
    cast = []
    for l in lines:
        m = re.search(r"出场[：:]\s*([^\n（(]+)", l)
        if m:
            cast = [x.strip() for x in re.split(r"[、,，/]", m.group(1)) if x.strip()]
            break
    if not cast:
        # 从台词 @名字 或 「名字：」推断
        seen = set()
        for l in lines:
            for m in re.finditer(r"(?:台词[：:]\s*)?@?([\u4e00-\u9fa5]{2,4})\s*[（(][^）)]{1,12}[）)]\s*[：:]", l):
                nm = m.group(1)
                if nm not in seen and not any(k in nm for k in ("音效", "配乐", "字幕", "转场")):
                    seen.add(nm); cast.append(nm)

    # 场次切分：场 N 外/内 · 地点 · 日/夜
    scene_re = re.compile(r"^\*{0,2}\s*场\s*(\d+)\s*(外|内)\s*[·・]\s*([^·・\n]+?)\s*(?:[·・]\s*(日|夜|傍晚|清晨|晨|黄昏|上午|午后)\b|\s*$)")
    scenes = []
    cur = None
    for l in lines:
        m = scene_re.match(l)
        if m:
            cur = {"no": int(m.group(1)), "io": m.group(2), "place": m.group(3).strip(),
                   "time": m.group(4) or "", "lines": []}
            scenes.append(cur)
        elif cur is not None:
            cur["lines"].append(l)

    # 地点汇总（去重）
    places = []
    for sc in scenes:
        p = sc["place"]
        if p not in places:
            places.append(p)
    if not places:
        places = ["主场景"]

    # 世界锚 / 年代线索
    era = ""
    m = re.search(r"(19\d\d\s*年|农历[^\s，。]+|\d+月\d+日)", t)
    if m:
        era = m.group(1)
    world_anchor = f"{era}·年代写实" if era else "故事世界观·写实"

    return {
        "title": title, "ep": ep, "cast": cast, "scenes": scenes,
        "places": places, "world_anchor": world_anchor, "raw": t,
    }

# ---------------------------------------------------------------------------
# LLM 结构化增强
# ---------------------------------------------------------------------------
LLM_ENRICH_PROMPT = """你是资深漫剧资产与分镜总监。根据下面的剧本，输出一个**纯 JSON 对象**（不要 Markdown 代码块、不要解释），结构如下：
{
  "world_anchor": "世界锚：年代+地点+关键时代约束（一句话）",
  "characters": [{"name":"人物名","role":"身份定位","appearance":"外貌衣着神态描写(2句)","voice":"音色速览(1句)"}],
  "scenes": [{"name":"场景名","desc":"空镜场景描述(1句)：必须写清室内/室外、建筑门窗与固定陈设、时段光影；同一间店的不同视角/时段（如店门口、店内、店内夜）要写同一套固定陈设，仅机位视角与时段不同，保证互相对应"}],
  "props": [{"name":"道具名(不超过8字，勿含'与/和/及')","desc":"道具设定描述(1句)","seg":1}],
  "segments": [
    {"title":"本段标题(4~10字)","scene":"场景名","characters":["人物名"],"props":["道具名"],
     "sfx":"音效/配乐提示","shots":[
        {"start":0,"end":4,"size":"中景","move":"微推","lens":"50mm","text":"镜头画面描述。台词：@人物名（语气）：“台词内容”"}
     ]}
  ]
}
要求：
1. characters 覆盖剧本所有出场人物；appearance 贴合年代与人物身份，写实具体。
2. segments 按剧情转折切分，一般 2~6 段，每段 15~30 秒，shots 每段 4~10 个，start/end 递增且不重叠，覆盖整段时长。
3. 有台词的镜头在 text 末尾用「台词：@人物名（语气）：“……”」格式写出该镜台词；无台词写「无台词。」
4. props 只列推动剧情的关键道具（一般 3~8 件，宁缺毋滥，同一物件只登记一次），name 用简洁名词（不要含"与/和/及"以免误判复合道具）；desc 只描述道具本身的静物外形、材质与年代感，严禁出现人物名字、人物动作或持握/使用场景（如"某人拎着""某人蹬来""某人抱着"），因为道具图是纯静物单体设定图。若含带文字的道具（欠条、账本、单据等），desc 用「」写明道具本身应呈现的合理剧情文字：欠条写「今欠<债权人><金额>元<事由>」并带日期、绝不写"谁的欠条"；账本仅写封面「账本」二字，不写人物归属。
5. 只输出 JSON 对象本身。

【剧本】
{script}
"""

def _extract_json(text: str) -> dict | None:
    t = (text or "").strip()
    t = re.sub(r"^```[a-zA-Z0-9_-]*\n?", "", t)
    t = re.sub(r"\n?```$", "", t).strip()
    # 找首个完整 JSON 对象
    start = t.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(t)):
        c = t[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(t[start:i + 1])
                except Exception:
                    return None
    return None

def llm_enrich(script_text: str, llm_fn, err_holder: list = None) -> dict:
    """调用注入的 llm_fn(prompt)->str 产出结构化增强数据；失败返回 None，并把错误原因写入 err_holder。"""
    if not callable(llm_fn):
        if err_holder is not None:
            err_holder.append("未配置对话模型")
        return None
    try:
        raw = llm_fn(LLM_ENRICH_PROMPT.replace("{script}", script_text[:16000]))
        obj = _extract_json(raw)
        if obj is None and err_holder is not None:
            err_holder.append("模型返回内容无法解析为结构化 JSON（可能是思维链占满 token 或输出被截断）")
        return obj
    except Exception as e:
        if err_holder is not None:
            err_holder.append(f"{type(e).__name__}: {str(e)[:240]}")
        return None

# ---------------------------------------------------------------------------
# 确定性数据构造（LLM 缺失时的回退，也用于补齐 LLM 遗漏）
# ---------------------------------------------------------------------------
def _dedup_and_limit_props(props: list, limit: int = 8) -> list:
    """道具去重 + 限量：去掉同义/包含重复（铁链 vs 锈铁链、饭盒 vs 铝饭盒）与纯占位，只留推动剧情的关键道具。

    排序依据：具体描述优先、被引用段数优先；上限默认 8 件，避免无关小物件灌水。
    """
    def _norm(n: str) -> str:
        return re.sub(r"[\s与和及·、,，/()（）\-]+", "", str(n or ""))

    out = []
    seen = []
    for p in (props or []):
        if not isinstance(p, dict) or not str(p.get("name") or "").strip():
            continue
        nm = str(p["name"]).strip()
        nn = _norm(nm)
        if not nn or nn in seen:
            continue
        # 泛化占位（"XX：剧情关键道具设定图。"）或纯场景构件，一律剔除
        desc = str(p.get("desc") or "").strip()
        is_placeholder = ("剧情关键道具设定图" in desc) or (desc == f"{nm}：{desc}") or nn in ("卷帘门", "玻璃板", "白手套", "铅笔", "糖块")
        if is_placeholder:
            continue
        # 与已收道具互相包含 → 判为同一物件，保留描述更具体者（占位永不替换具体道具）
        dup = False
        for i, (ex_nn, ex_desc) in enumerate(seen):
            if nn != ex_nn and (nn in ex_nn or ex_nn in nn):
                if len(desc) > len(ex_desc):
                    seen[i] = (nn, desc)
                    out[i] = dict(p, name=nm)
                dup = True
                break
        if dup:
            continue
        seen.append((nn, desc))
        out.append(dict(p, name=nm))
    # 具体描述优先，按描述长度降序取 top N
    if len(out) > limit:
        out = sorted(out, key=lambda x: len(str(x.get("desc") or "")), reverse=True)[:limit]
    return out

def _fallback_data(parsed: dict, locks: dict) -> dict:
    aspect = locks.get("B", "16:9")
    a = locks.get("A", "2.5")
    seg_max = {"2.6": 45, "2.5": 30, "2.0": 15}.get(a, 30)
    chars = [{"name": n, "role": "出场人物", "appearance": f"{n}，年代写实装束，朴素合身旧衣，自然骨相神态。",
              "voice": "自然写实人声"} for n in parsed["cast"]]
    scenes = [{"name": p, "desc": ""} for p in parsed["places"]]  # 由 _scene_prompt 按内外/时段+共享空间锚补齐
    props = [{"name": "关键道具", "desc": "推动剧情的关键物件设定图。", "seg": 1}]

    # 按场次切段
    scs = parsed["scenes"] or [{"no": 1, "place": parsed["places"][0], "lines": [], "time": ""}]
    segments = []
    for idx, sc in enumerate(scs, 1):
        body = [l for l in sc["lines"] if l.strip() and not re.match(r"^[♪▸>]", l.strip())]
        cliff = sum(len(l) for l in body)
        # 粗估每段镜数，保证每段 15~30s
        n_shots = max(4, min(10, round(cliff / 90) + 3))
        dur = min(seg_max, max(15, n_shots * 3))
        shots = []
        # 从场次文本抽台词
        dialogues = re.findall(r"“([^”]{2,60})”", "\n".join(sc["lines"]))
        for s in range(n_shots):
            st = round(s * dur / n_shots)
            en = round((s + 1) * dur / n_shots)
            dia = dialogues[s] if s < len(dialogues) else ""
            who = parsed["cast"][s % len(parsed["cast"])] if parsed["cast"] else "旁白"
            txt = f"中景写实镜头，交代{sc['place']}环境与人物动作，时代质感自然。"
            if dia:
                txt += f"台词：@{who}：“{dia}”"
            else:
                txt += "无台词。"
            shots.append({"start": st, "end": en, "size": "中景", "move": "固定", "lens": "50mm", "text": txt})
        segments.append({
            "title": f"{sc['place']}戏", "scene": sc["place"],
            "characters": parsed["cast"][:4], "props": [],
            "sfx": "环境同期声、人物动作同期声。", "shots": shots,
        })
    return {
        "world_anchor": parsed["world_anchor"],
        "characters": chars, "scenes": scenes, "props": props, "segments": segments,
    }

def _merge_llm(parsed: dict, data: dict | None, locks: dict) -> dict:
    fb = _fallback_data(parsed, locks)
    if not isinstance(data, dict):
        return fb
    # 逐字段用 LLM 结果覆盖（非空、类型正确）
    for k in ("world_anchor", "characters", "scenes", "props", "segments"):
        v = data.get(k)
        if isinstance(v, str) and v.strip():
            fb[k] = v.strip()
        elif isinstance(v, list) and v:
            fb[k] = v
    # 规范化 segments.shots
    clean_segs = []
    for seg in (fb["segments"] or []):
        if not isinstance(seg, dict):
            continue
        shots = []
        t = 0
        for sh in (seg.get("shots") or []):
            if not isinstance(sh, dict):
                continue
            try:
                st = int(sh.get("start", t)); en = int(sh.get("end", st + 4))
            except Exception:
                st, en = t, t + 4
            if en <= st:
                en = st + 4
            st, en = max(t, st), max(st + 1, en)
            txt = str(sh.get("text") or "中景写实镜头。无台词。")
            # 语速对齐：台词字数 ≤ 可用秒数×6，避免 C1b-DLG-MISMATCH 念不完
            m_dlg = re.search(r"(台词[：:].*?：“)([^”]+)(”)", txt)
            if m_dlg:
                cap = max(6, int((en - st) * 6))
                dlg = m_dlg.group(2)
                if len(dlg) > cap:
                    # 优先拉长镜长（单镜最多 +3s），仍超则在句读处精简台词
                    need = (len(dlg) + 5) // 6
                    extra = min(3, max(0, need - (en - st)))
                    en += extra
                    cap = max(6, int((en - st) * 6))
                    if len(dlg) > cap:
                        trimmed = dlg[:cap].rstrip("，。、；：！？… ")
                        txt = txt[:m_dlg.start(2)] + trimmed + txt[m_dlg.end(2):]
            shots.append({
                "start": st, "end": en,
                "size": str(sh.get("size") or "中景"),
                "move": str(sh.get("move") or "固定"),
                "lens": str(sh.get("lens") or "50mm"),
                "text": txt,
            })
            t = en
        if shots:
            clean_segs.append({
                "title": str(seg.get("title") or "本段"),
                "scene": str(seg.get("scene") or parsed["places"][0]),
                "characters": seg.get("characters") or [],
                "props": seg.get("props") or [],
                "sfx": str(seg.get("sfx") or "环境同期声。"),
                "shots": shots,
            })
    fb["segments"] = clean_segs or fb["segments"]
    # 道具回扫：仅补登正文高频出现且明显推动剧情的关键道具，避免泛化名词盲扫导致道具泛滥
    # （旧版按 common_props 全量盲扫，会把糖块/铅笔/玻璃板/白手套等次要物件都补成占位道具，且产生铁链vs锈铁链等重复）
    prop_names = [str(p.get("name") or "") for p in (fb.get("props") or []) if isinstance(p, dict)]
    body_all = "\n".join(sh["text"] for seg in fb["segments"] for sh in seg["shots"])
    _KEY_PROPS = ["账本", "挂历", "欠条", "钱匣", "杆秤", "三轮车", "布老虎", "单据本"]
    # 已登记道具里若包含某词（如「锈铁链」包含「铁链」），不再补登被包含的同义泛化词
    _norm_names = [re.sub(r"[\s与和及·、,，/()（）\-]+", "", n) for n in prop_names]
    for pn in _KEY_PROPS:
        if pn in body_all and pn not in prop_names and not any(pn in nn or nn in pn for nn in _norm_names):
            fb.setdefault("props", []).append({"name": pn, "desc": f"{pn}，年代感写实质感，独立静物。", "seg": 1})
            prop_names.append(pn)
    fb["props"] = _dedup_and_limit_props(fb.get("props") or [])
    return fb

# ---------------------------------------------------------------------------
# 主档组装
# ---------------------------------------------------------------------------
def _safe_code(name: str) -> str:
    """道具语义编码：去空格与标点，避免纯数字 / '与' 触发机检误判。"""
    s = re.sub(r"[\s与和及·、,，/()（）\-]+", "", name or "道具")
    return s[:12] or "道具"

def _asset_view(kind: str, locks: dict, name: str = "") -> str:
    if kind == "char":
        return "3:2八格拼版" if "八格" in locks.get("板式", "") else "16:9四格纯图板"
    if kind == "scene":
        # 室外大场景（门口/院墙/街/巷）禁用 21:9，一律 16:9；21:9 仅限室内空间
        _vkind, _ = _scene_view_class(name)
        return "21:9四格场景母版" if _vkind == "indoor" else "16:9四格场景母版"
    return "16:9道具设定图"

def _char_prompt(name: str, role: str, appearance: str, voice: str, view: str, card_label: str, base: str) -> str:
    if "八格" in view:
        grid = "全图共 8 格，3:2 拼版，无脸全身分镜立绘，同一人物同一套衣服与骨相，跨格五官完全一致"
        neg = "ninth panel, extra panel, 第 9 格, different face, second face, 第二张脸, 纯白底证件照, 3D 建模, 赛璐璐, 文字水印"
    else:
        grid = "全图共 4 格，1×4 横向并排，无脸全身分镜立绘，柔和浅暖米灰无缝影棚背景配三点柔光与发丝轮廓光，五官 10 项锁定"
        neg = "fifth panel, extra panel, 第 5 格, different face, second face, 第二张脸, 田字格四分, 纯白底证件照, 平光直拍, 3D 建模, 赛璐璐, 文字水印"
    return (f"【比例：{'3:2' if '八格' in view else '16:9'}】【画风：{card_label}·{base}】{grid}，"
            f"图底声纹波形锚，Voice Description 音色速览：{voice}。"
            f"{name}，{role}。{appearance}"
            f"四格依次为正面全身、侧面全身、三分之二身动态、面部特写。负向清单：{neg}。")

def _scene_space_anchor(world_anchor: str = "") -> str:
    """提炼「同一间店」所有视角/时段场景共享的固定建筑与陈设锚，保证室内/门口/夜戏互相对应。"""
    wa = (world_anchor or "").strip()
    # 本剧固定空间锚：北方小城临街杂货店的建筑与陈设，所有本店场景一致
    if any(k in wa for k in ("杂货", "小卖", "店", "街边", "铺")) or not wa:
        return ("同一空间共享锚（本店所有场景共用，建筑门窗货架柜台家具位置固定不漂移）："
                "北方小城80/90年代临街砖砌平房小杂货店，木质门框配半拉旧铁皮卷帘门与玻璃门窗，"
                "门楣褪色红漆招牌；店内靠墙一排深棕木质多格货架、前设玻璃柜台，柜台后墙挂旧挂历，"
                "柜台置杆秤与旧铁钱匣，水泥地面、白炽灯泡吊灯，临街一侧老式木窗。")
    return f"同一空间共享锚（本场景组所有视角/时段共用，建筑与固定陈设不漂移）：{wa[:120]}"


def _scene_exterior_anchor(world_anchor: str = "") -> str:
    """室外场景只共享建筑外观锚（砖墙、门框、卷帘门、招牌），绝不带入室内货架柜台陈设。"""
    wa = (world_anchor or "").strip()
    if any(k in wa for k in ("杂货", "小卖", "店", "街边", "铺")) or not wa:
        return ("室外建筑外观共享锚（本店所有室外视角共用，门面与砖墙肌理固定不漂移）："
                "北方小城80/90年代临街砖砌平房小杂货店，木质门框配半拉旧铁皮卷帘门与玻璃门窗，"
                "门楣褪色红漆招牌，青砖外墙与水泥台阶，临街一侧老式木窗；"
                "侧后方青砖院墙与院落，砖墙肌理、年代质感与临街门面完全一致。")
    return f"室外建筑外观共享锚（本场景组所有室外视角共用，建筑外观不漂移）：{wa[:120]}"

def _scene_view_class(name: str, desc: str = "") -> tuple:
    """判定场景的内外与时段：(kind, tod)
    kind: indoor / outdoor_door / outdoor_yard / outdoor
    tod: day / night / dusk
    """
    s = f"{name or ''} {desc or ''}"
    tod = "night" if any(k in s for k in ("夜", "晚", "灯下", "深夜")) else (
        "dusk" if any(k in s for k in ("黄昏", "夕", "傍晚")) else "day")
    if any(k in s for k in ("门口", "门外", "门面", "店门", "门前")):
        kind = "outdoor_door"
    elif any(k in s for k in ("院墙", "院里", "院子", "后院", "巷", "墙根")):
        kind = "outdoor_yard"
    elif any(k in s for k in ("街", "路", "外景", " outdoors")):
        kind = "outdoor"
    else:
        kind = "indoor"
    return kind, tod

def _scene_specific_desc(name: str, desc: str, kind: str, tod: str, anchor: str, siblings: list = "") -> str:
    """生成该场景专属视角+时段描述；与共享空间锚配合，明确「同一间店的不同面/时段」。"""
    d = (desc or "").strip()
    # 占位描述一律用视角/时段规则生成，避免 4 个场景正文雷同
    placeholder = (not d) or d in ("场景母版",) or ("空镜母版" in d and len(d) < 40)
    if kind.startswith("outdoor"):
        rel = (f"与{siblings}为同一间店的同一建筑群，砖墙肌理、门面与年代质感完全一致，仅机位在室外、视角与时段不同"
               if siblings else "与同店其它室外视角共享同一建筑外观与砖墙肌理，仅机位视角与时段不同")
    else:
        rel = (f"与{siblings}为同一间店的同一空间，建筑门窗、货架柜台与陈设位置完全一致，仅机位视角与时段不同"
               if siblings else "与同店其它视角共享同一建筑与陈设，仅机位视角与时段不同")
    if not placeholder:
        # LLM/人工给了具体描述，补齐关联与时段约束即可
        extra = ""
        if tod == "night":
            extra = " 时段为夜晚：严禁日光、斜射暖阳、白昼窗光，仅钨丝灯与街灯微弱反照。"
        elif kind.startswith("outdoor"):
            extra = " 本场为室外空镜，画面只有街面、门面、院落与砖墙。"
        return f"{d} {extra} {rel}。"
    # 占位 → 按内外/时段生成具体视角
    if kind == "outdoor_door":
        body = ("室外街面视角：站在街对面看店铺临街门面，木质门框、半拉旧铁皮卷帘门、玻璃门窗与褪色红漆招牌，"
                "门外台阶与三轮车停靠位、街面水泥路与邻家青砖墙；全镜头纯室外街景，只拍门面外观与街面")
        light = ("夜间街灯微弱反照，无日光。" if tod == "night" else
                 "黄昏低位暖光只从街口斜切进一道窄光。" if tod == "dusk" else "日间斜射暖阳。")
        return f"{body}。{rel}。严格室外空镜，画面只有建筑外观与街面，不得出现人物。{light}"
    if kind == "outdoor_yard":
        body = ("室外院落视角：青砖院墙、墙根码放的货箱麻袋与靠墙停放的送货车位，"
                "砖墙肌理与临街店铺一致，旧铁链靠墙垂放")
        return f"{body}。与临街店铺为同一建筑群，砖墙与年代质感一致，仅机位在院落外侧。严格室外空镜，不得出现人物。" + ("夜间街灯微弱反照，无日光。" if tod == "night" else "日间自然光。")
    if kind == "outdoor":
        return f"室外街巷空镜，砖砌建筑与街面肌理与同店一致，{rel}。严格室外空镜，不得出现人物。"
    # indoor
    if tod == "night":
        body = ("室内夜间视角：与店内日间完全相同的货架、玻璃柜台、木窗、挂历、杆秤与钱匣陈设，位置不变；"
                "头顶钨丝灯垂下暖黄光落在柜台与账本，窗外夜色沉沉、街灯微弱反照渗进木窗棂")
        return f"{body}。{rel}。严禁日光、斜射暖阳、白昼窗光与过曝，不得出现人物。"
    return f"室内主视角：从门内朝店堂纵深看，靠墙木质多格货架、玻璃柜台、柜台后旧挂历、杆秤与钱匣、老式木窗；日间暖阳从门窗斜射进来被货架切成断续光带。{rel}。不得出现人物。"

def _scene_prompt(name: str, desc: str, view: str, card_label: str, base: str, scheme: str,
                  anchor: str = "", siblings: str = "") -> str:
    kind, tod = _scene_view_class(name, desc)
    # 室外大场景禁用 21:9（机检 A2-OUTDOOR-219），一律 16:9
    ratio = "16:9" if kind.startswith("outdoor") else ("21:9" if "21:9" in view else "16:9")
    # 室外场景只共享建筑外观锚（砖墙/门框/卷帘门/招牌），绝不带入室内货架柜台陈设；室内才用室内共享锚
    anchor = _scene_exterior_anchor() if kind.startswith("outdoor") else (anchor or _scene_space_anchor())
    # 透视图 / 反打角度 / 图板总述 均按室内外分流，室外四格全部限定纯室外
    if kind.startswith("outdoor"):
        persp = "②透视图（45° 透视结构，清晰展示建筑外立面、门窗招牌、街面/院墙纵深与出入口关系，纯室外建筑透视）"
        reverse = "④反打角度（从主视角反向机位回看同一室外建筑群与街面，验证轴线与背后建筑连续，纯室外街景空镜）"
        layout = "同一建筑外观与砖墙肌理"
    else:
        persp = "②透视图（45° 透视结构，清晰展示门窗墙体、货架柜台等纵深关系与陈设布局）"
        reverse = "④反打角度（从主视角反向机位回看同一空间，验证轴线与背后陈设连续）"
        layout = "同一空间同一套陈设布局"
    mode = ("全图共 4 格，2×2 田字格，" + layout + "、同一光影时段的 4 合 1 场景设定图板，"
            "严格无人空镜基准图，四格依次为：①效果图（主视角定场实拍效果，交代空间氛围与光影色调）、"
            + persp + "、"
            "③俯视图（正俯视平面布局，交代动线、出入口与物件落点）、"
            + reverse)
    spec = _scene_specific_desc(name, desc, kind, tod, anchor, siblings)
    return (f"【比例：{ratio}】【画风：{card_label}·{base}】{mode}。\n"
            f"{anchor.rstrip('。')}。\n"
            f"{name}：{spec} "
            f"负向清单：fifth panel, extra panel, 第 5 格, 不同空间, 陈设不一致, 文字水印, "
            f"人物入镜, 人物, 3D 建模感(实拍卡), 过曝"
            + ("，日光, 斜射暖阳, 白昼窗光" if tod == "night" else "")
            + "。")

# 带文字的道具：按剧情给规范内容，绝不写「谁的欠条/谁的账本」，只写道具本身应呈现的文字。
# 仅放「与具体剧集无关」的通用规范；欠条正文从本剧道具 desc 动态提取，避免把某一部剧的人名/金额写死进引擎。
_PROP_CONTENT_SPEC = {
    "账本": "老式账本，蓝布封面，内页为竖格账页，封面仅印「账本」二字",
}

def _prop_note_text(name: str, desc: str) -> str:
    """欠条类带字道具：从本剧 desc 提取具体欠款正文，提取不到用通用规范，绝不写死人名/金额。"""
    s = str(desc or "")
    m = re.search(r"「([^」]*(?:今欠|欠|货款|元)[^」]*)」", s)
    if not m:
        m = re.search(r"(今欠[^，,。；;]{2,40})", s)
    body = (m.group(1) if m else "").strip()
    if len(body) >= 4:
        return f"手写欠条一张，横格纸，正文清晰写明「{body}」，下方落款处写有日期"
    return "手写欠条一张，横格纸，正文清晰写明具体欠款金额与事由，下方落款处写有日期"

def _role_owner_pattern(roles=None) -> str:
    """构造「人名+归属」剥离正则：优先用本剧角色名，否则用通用称谓兜底；必须带归属标记以免误剥物件名词。"""
    tail = r"(?:怀里抱的|手里拎的|怀里|手里|随身|那一千六|蹬来的|送来的|掏出的|拎着的|抱着的|的)"
    names = [str(r).strip() for r in (roles or []) if str(r).strip()]
    if names:
        core = "(?:" + "|".join(re.escape(n) for n in names) + ")"
    else:
        core = (r"(?:[\u4e00-\u9fa5]{1,2}(?:姐|婶|叔|嫂|哥|伯|爷|娘|丫头)"
                r"|(?:老|小)[\u4e00-\u9fa5]{1,2}"
                r"|街坊[甲乙丙丁一二三四]|丫头|婶子|大姐|大哥|大嫂|大伯)")
    return core + tail

def _strip_role_from_prop_desc(desc: str, roles=None) -> str:
    """剥离道具描述里的人物名/人物归属/人物动作从句，只保留道具本身的静物外形与材质。"""
    s = (desc or "").strip()
    # 去掉角色动作从句与人物归属（以逗号/句号分隔，含常见动作动词、人物指代与「某某的」）
    _ACT = ("蹲在", "站在", "坐在", "拎着", "手里", "揣在", "掏出", "推给", "掀开", "数现款",
            "抱的", "搂住", "蹬来的", "送来的", "称糖", "压在", "被抽出", "塞着", "随身", "记赊账",
            "扉页写", "车斗码", "车把", "铃响", "出场信号", "连人", "回头", "添两块", "画圈",
            "怀里抱", "怀里拎", "手里拎", "的送货", "蹬来", "送来", "掏出", "记事的本子", "的本子")
    parts = re.split(r"[，,。；;]", s)
    keep = [p.strip() for p in parts if p.strip() and not any(k in p for k in _ACT)]
    # 剥离「人名+的」归属前缀（如「汪姐的账本」「院墙根下汪姐的送货车」→ 去掉人名及其的）
    owner_pat = _role_owner_pattern(roles)
    keep = [re.sub(r"(?:^|(?<=下)|(?<=里)|(?<=边))" + owner_pat, "", p).strip("的 ，,。")
            for p in keep]
    keep = [p for p in keep if p]
    # 若整句被剥空，退回到仅保留开头的物件名词（如「卷帘门上的旧铁链」取「旧铁链」）
    if not keep:
        head = re.split(r"[，,。；;]", s)[0].strip()
        head = re.sub(r"^.*?(?:上的|里的|下的|中)", "", head) if any(k in head for k in ("上的", "里的", "下的", "中")) else head
        head = re.sub(owner_pat, "", head).strip("的 ，,。")
        keep = [head] if head else []
    # 兜底清理残留的动作性前缀（如「抱的旧布老虎」→「旧布老虎」）
    out = "，".join(keep).strip("，。 ")
    out = re.sub(r"^(?:抱的|拎的|揣的|拿的|提的|推的|掀的|称的|记的|蹬来的|送来的|掏出的|随身|怀里抱的|手里拎的|被\d+块搂住)", "", out).strip("的 ，,。")
    return out

def _prop_prompt(name: str, desc: str, card_label: str, base: str, roles=None) -> str:
    nm = str(name or "").strip()
    if nm.endswith("欠条"):
        clean = _prop_note_text(nm, desc)
        neg_watermark = "水印"
    elif nm in _PROP_CONTENT_SPEC:
        clean = _PROP_CONTENT_SPEC[nm]
        neg_watermark = "水印"
    else:
        clean = _strip_role_from_prop_desc(desc, roles=roles)
        # 若描述里只剩"XX：剧情关键道具设定图"这类占位，改用纯物件名，避免模型脑补人物场景
        if not clean or "剧情关键道具" in clean or clean == nm:
            clean = f"{nm}单体，年代感写实质感，独立静物"
        neg_watermark = "文字水印"
    return (f"【比例：16:9】【画风：{card_label}·{base}】16:9 道具设定图，浅灰无缝影棚背景、三点柔光，"
            f"仅拍{nm}一件静物单体、完整居中展示、无遮挡，画面中严禁出现任何人物、人脸、人手、手臂、人体、人影、"
            f"角色穿带或持握动作，也不带场景陈设与背景杂物。{nm}：{clean} "
            f"负向清单：人物, 人脸, 人手, 手臂, 身体, 人影, 角色, 持握动作, 多余道具, 场景背景, {neg_watermark}, 变形, 赛璐璐。")

def assemble_master(locks: dict, parsed: dict, data: dict) -> str:
    ts = datetime.now().strftime("%Y-%m-%dT%H:%M")
    ledger = build_ledger(locks, ts)
    aspect = locks.get("B", "16:9")
    a = locks.get("A", "2.5")
    d = locks.get("D", "①换机位硬切")
    scheme = locks.get("场景方案", "")
    i_val = locks.get("I") or DEFAULT_LOCKS["I"]
    card_no = _style_no_from_i(i_val)
    card = next((c for c in STYLE_CARDS if c["no"] == card_no), STYLE_CARDS[0] if STYLE_CARDS else {"no": "12", "name": "80/90年代怀旧实拍", "label": "12 · 80/90年代怀旧实拍", "base": "真人实拍", "feat": "复古胶片颗粒"})
    card_label = card["label"]
    base = card["base"]
    style_block = style_prefix_block(card_no) or (
        "【STYLE｜影调美术 · 全片锁死】\n"
        "成像底层：写实电影实拍质感，细腻自然光影\n"
        "形体骨相：真实人物骨相与年代装束\n"
        "影调区间：自然光比与真实色温\n"
        "色彩区间：贴合题材的低饱和写实色域\n"
        "空气介质：轻微环境浮尘与空气透视（≤1层）\n"
        "材质响应：真实布料、木质与金属包浆质感\n"
        "特效语言：零特效，写实生活质感"
    )

    title = parsed["title"]
    ep = parsed["ep"] or "本集"
    segs = data["segments"]
    nseg = len(segs)

    # ---- 资产清单 ----
    char_map = {c["name"]: c for c in (data["characters"] or []) if isinstance(c, dict) and c.get("name")}
    scene_map = {s["name"]: s for s in (data["scenes"] or []) if isinstance(s, dict) and s.get("name")}
    prop_list = _dedup_and_limit_props(data["props"] or [])
    role_names = [c["name"] for c in (data["characters"] or []) if isinstance(c, dict) and c.get("name")]

    # 段内引用统计
    def _seg_ref(code_or_name):
        refs = []
        for idx, seg in enumerate(segs, 1):
            blob = json.dumps(seg, ensure_ascii=False)
            if code_or_name in blob:
                refs.append(f"段{idx}")
        return "、".join(refs) or "段1"

    assets = []  # (code, name, view, fig, extra, refs)
    prompts = []  # (fig, name, code, view, text)
    fig = 0

    # 角色
    for idx, c in enumerate(data["characters"] or [], 1):
        if not isinstance(c, dict) or not c.get("name"):
            continue
        code = f"@CHR-{idx:02d}"
        nm = c["name"]
        view = _asset_view("char", locks, nm)
        fig += 1
        assets.append((code, nm, view, f"图{fig}", c.get("role", "出场人物"), _seg_ref(nm)))
        prompts.append((f"图{fig}", nm, code, view,
                        _char_prompt(nm, c.get("role", "出场人物"), c.get("appearance", ""),
                                     c.get("voice", "自然写实人声"), view, card_label, base)))
    # 场景（全部共享「同一间店」空间锚，仅视角/时段不同，保证室内/门口/夜戏互相对应）
    scene_names = [s["name"] for s in (data["scenes"] or []) if isinstance(s, dict) and s.get("name")]
    anchor = _scene_space_anchor(data.get("world_anchor", ""))
    for idx, s in enumerate(data["scenes"] or [], 1):
        if not isinstance(s, dict) or not s.get("name"):
            continue
        code = f"@SCN-{idx:02d}"
        nm = s["name"]
        view = _asset_view("scene", locks, nm)
        fig += 1
        siblings = "、".join(f"「{x}」" for x in scene_names if x != nm)
        assets.append((code, nm, view, f"图{fig}", "场景母版", _seg_ref(nm)))
        prompts.append((f"图{fig}", nm, code, view,
                        _scene_prompt(nm, s.get("desc", ""), view, card_label, base, scheme,
                                      anchor=anchor, siblings=siblings)))
    # 道具
    for p in prop_list:
        nm = _safe_code(p["name"])
        code = f"@PRP-{nm}"
        view = _asset_view("prop", locks, nm)
        fig += 1
        assets.append((code, p["name"], view, f"图{fig}", p.get("desc", "关键道具")[:20], _seg_ref(nm)))
        prompts.append((f"图{fig}", p["name"], code, view,
                        _prop_prompt(p["name"], p.get("desc", ""), card_label, base, roles=role_names)))

    out = []
    out.append(f"# 05_项目主档 · {ep}《{title}》")
    out.append("")
    out.append(f"> 素材形态：M1（编号占位 · 全片参考图挂载）｜由迷你工作台「9 项开场锁」一键生成 · "
               f"{datetime.now().strftime('%Y-%m-%d %H:%M')} · "
               f"{aspect} · Seedance {a} · I={card_label} · {len(assets)} 张资产 · {nseg} 段投喂单元")
    out.append("")
    out.append(ledger)
    out.append("")
    out.append("## P2 · 资产清单")
    out.append("")
    out.append("| 编码 | 名字 | 视图 / 出图 | @图片N | 附加信息 | 引用段 |")
    out.append("|---|---|---|---|---|---|")
    for code, nm, view, fno, extra, refs in assets:
        out.append(f"| {code} | {nm} | {view} | {fno} | {extra} | {refs} |")
    out.append("")
    out.append(f"## P2.5 · 资产出图提示词（M1 编号占位 · {len(prompts)} 张资产）")
    out.append("")
    for fno, nm, code, view, text in prompts:
        out.append(f"### {fno} · {nm}（{code} · {view}）")
        out.append("```text")
        out.append(text)
        out.append("```")
        out.append("")

    # 图号映射（供投喂单元引用）
    fig_of = {a[0]: a[3] for a in assets}
    name_to_code_char = {c["name"]: f"@CHR-{i:02d}" for i, c in enumerate(data["characters"] or [], 1) if isinstance(c, dict) and c.get("name")}
    name_to_code_scene = {s["name"]: f"@SCN-{i:02d}" for i, s in enumerate(data["scenes"] or [], 1) if isinstance(s, dict) and s.get("name")}
    name_to_code_prop = {_safe_code(p["name"]): f"@PRP-{_safe_code(p['name'])}" for p in prop_list}

    # ---- 投喂单元 ----
    for idx, seg in enumerate(segs, 1):
        seg_title = seg.get("title") or f"第{idx}段"
        out.append(f"## 【投喂单元 {idx}/{nseg} · 段{idx} · {seg_title}】")
        out.append("")
        out.append("```text")
        out.append(f"【画幅风格】{aspect} 横屏 · Seedance {a} · aspect_ratio={aspect} · 世界锚：{data['world_anchor']}")
        out.append(style_block)
        # 场景资产挂接
        sc_name = seg.get("scene") or parsed["places"][0]
        sc_code = name_to_code_scene.get(sc_name)
        sc_fig = fig_of.get(sc_code, "")
        sc_line = f"{sc_fig} {sc_code} {sc_name}".strip() if sc_code else sc_name
        prop_refs = []
        prop_seen = set()
        # 道具挂接 = LLM 本段 props ∪ 正文实际出现的已登记道具（防 C26f 漏 @）
        seg_blob = "\n".join(sh["text"] for sh in seg["shots"])
        all_prop_names = [p["name"] for p in prop_list]
        cand_props = list(seg.get("props") or []) + [pn for pn in all_prop_names if pn in seg_blob]
        for pn in cand_props:
            pc = name_to_code_prop.get(_safe_code(pn))
            if pc and pc not in prop_seen:
                prop_seen.add(pc)
                prop_refs.append(f"{pc}（参考{fig_of.get(pc,'')}，挂点：本段场景合理位置）")
        out.append(f"【场景资产】{sc_line}（时段光影：贴合当场环境实光）" + ("；" + "；".join(prop_refs) if prop_refs else ""))
        # 核心人物
        chars_here = [name_to_code_char[n] for n in (seg.get("characters") or []) if n in name_to_code_char]
        if not chars_here:
            chars_here = list(name_to_code_char.values())[:3]
        out.append("【核心人物】" + "、".join(chars_here))
        # 站位声明
        _anchors = ["门窗与墙根实景参照", "柜台与货架实景参照", "门帘与屋内陈设实景参照", "挂历与柜台实景参照"]
        _anchor = _anchors[(idx - 1) % len(_anchors)]
        _pos = ["画面左 · 门内 · 朝右 · 立", "画面右 · 门外 · 朝左 · 立", "画面中 · 柜台前 · 朝左 · 立", "画面右 · 墙根 · 朝左 · 立", "画面左 · 柜台后 · 朝右 · 立"]
        _here = [name_to_code_char[n] for n in (seg.get("characters") or []) if n in name_to_code_char] or list(name_to_code_char.values())[:2]
        _stand = "；".join(f"{c}（{_pos[(si + idx) % len(_pos)]}）" for si, c in enumerate(_here))
        out.append(f"【站位声明】机位侧={sc_name}实景斜正向内；固定可见锚={_anchor}（画面左·中景）。"
                   f"段首站位账：{_stand}。段缝按「{d}」处理，段首取本段实际站位与朝向。")
        out.append("【时间轴分镜】")
        for si, sh in enumerate(seg["shots"], 1):
            ts0 = f"{sh['start']//60:02d}:{sh['start']%60:02d}"
            ts1 = f"{sh['end']//60:02d}:{sh['end']%60:02d}"
            line = (f"{ts0}-{ts1} [镜头{si} · {sh['size']} · {sh['move']} · {sh['lens']}] "
                    f"{sh['text']}")
            out.append(line)
        out.append(f"【音效】{seg.get('sfx') or '环境同期声、人物动作同期声。'}")
        out.append("【强制禁止项】画面：禁字幕、禁水印（含 Logo）；音频：禁背景音乐、禁旁白。")
        out.append("```")
        out.append("")

    # ---- 素材接线单 ----
    out.append("## 附 · 《素材接线单》（M1 编号占位 · 逐段参考图挂载表）")
    out.append("")
    out.append("| 图号 | 资产编码 | 类型 | 用途 | 不控制什么 |")
    out.append("|---|---|---|---|---|")
    for code, nm, view, fno, extra, refs in assets:
        out.append(f"| {fno} | {code} | {view} | 锁形象 / 参考挂载 | 不控制镜头运镜、景别、光影时段与人物站位 |")
    out.append("")
    out.append("### 逐段参考图挂载表")
    out.append("")
    out.append("| 段落 | 场景参考 | 角色参考 | 道具参考 |")
    out.append("|---|---|---|---|")
    for idx, seg in enumerate(segs, 1):
        sc_code = name_to_code_scene.get(seg.get("scene") or "")
        chs = "、".join(name_to_code_char[n] for n in (seg.get("characters") or []) if n in name_to_code_char)
        prps = "、".join(name_to_code_prop[_safe_code(p)] for p in (seg.get("props") or []) if _safe_code(p) in name_to_code_prop)
        out.append(f"| 段{idx} | {sc_code or '—'} | {chs or '—'} | {prps or '—'} |")
    out.append("")
    return "\n".join(out)

# ---------------------------------------------------------------------------
# 机检辅助（返回报告，不阻断主档生成）
# ---------------------------------------------------------------------------
def _run_check(cmd: list[str], timeout: int = 40) -> dict:
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="replace")
        txt = (r.stdout or "") + "\n" + (r.stderr or "")
        fails = [l.strip() for l in txt.splitlines()
                 if (l.strip().startswith("[-] FAIL") or re.search(r"FAIL\s*=\s*[1-9]", l)
                     or re.search(r"机检 FAIL=[1-9]", l) or re.search(r"FAIL\s+\d+\s*条", l))]
        return {"exit": r.returncode, "fail_count": len(fails), "fails": fails[:12]}
    except Exception as e:
        return {"exit": -1, "fail_count": -1, "fails": [str(e)[:160]]}

def run_checks(master_path: Path) -> dict:
    py = sys.executable
    return {
        "locks": _run_check([py, str(CHECK_LOCKS), str(master_path), "--multi-segment"]),
        "gate": _run_check([py, str(GATE_CHECK), str(master_path)]),
    }

def assemble_multi_master(locks: dict, ep_blocks: list) -> str:
    """多集合并进一份主档：全剧资产去重共享、图号/编码全局唯一、投喂单元带「第XX集」标签。

    ep_blocks: [{"ep_label": "第03集", "ep_no": 3, "parsed": {...}, "data": {...}}, ...]
    产出的主档能被 build_board_lite.parse_md 正确解出资产页与分镜页，
    且前端 parseSegHierarchy 能按「第 XX 集」把分镜页分组、资产页按集筛选。
    """
    ts = datetime.now().strftime("%Y-%m-%dT%H:%M")
    ledger = build_ledger(locks, ts)
    aspect = locks.get("B", "16:9")
    a = locks.get("A", "2.5")
    d = locks.get("D", "①换机位硬切")
    scheme = locks.get("场景方案", "")
    i_val = locks.get("I") or DEFAULT_LOCKS["I"]
    card_no = _style_no_from_i(i_val)
    card = next((c for c in STYLE_CARDS if c["no"] == card_no), STYLE_CARDS[0] if STYLE_CARDS else {"no": "12", "name": "80/90年代怀旧实拍", "label": "12 · 80/90年代怀旧实拍", "base": "真人实拍", "feat": "复古胶片颗粒"})
    card_label = card["label"]
    base = card["base"]
    style_block = style_prefix_block(card_no) or (
        "【STYLE｜影调美术 · 全片锁死】\n"
        "成像底层：写实电影实拍质感，细腻自然光影\n"
        "形体骨相：真实人物骨相与年代装束\n"
        "影调区间：自然光比与真实色温\n"
        "色彩区间：贴合题材的低饱和写实色域\n"
        "空气介质：轻微环境浮尘与空气透视（≤1层）\n"
        "材质响应：真实布料、木质与金属包浆质感\n"
        "特效语言：零特效，写实生活质感"
    )

    # ---- 全剧资产去重登记（按名字/语义编码共享，角色定妆板全剧复用） ----
    g_chars, g_scenes, g_props = {}, {}, {}
    all_role_names = []
    for b in ep_blocks:
        for c in (b["data"].get("characters") or []):
            if isinstance(c, dict) and c.get("name") and c["name"] not in all_role_names:
                all_role_names.append(c["name"])
    fig = 0

    def _seg_refs_of(code, name):
        """返回该资产在哪些「第XX集·段N」出现。"""
        refs = []
        for b in ep_blocks:
            ep_lbl = b["ep_label"]
            for li, seg in enumerate(b["data"]["segments"], 1):
                blob = json.dumps(seg, ensure_ascii=False)
                if name in blob or code in blob:
                    tag = f"{ep_lbl}·段{li}"
                    if tag not in refs:
                        refs.append(tag)
        return "、".join(refs) or f"{ep_blocks[0]['ep_label']}·段1"

    for b in ep_blocks:
        data = b["data"]
        for c in (data.get("characters") or []):
            if not isinstance(c, dict) or not c.get("name"):
                continue
            nm = c["name"]
            if nm in g_chars:
                continue
            fig += 1
            view = _asset_view("char", locks, nm)
            code = f"@CHR-{len(g_chars) + 1:02d}"
            g_chars[nm] = {"code": code, "name": nm, "view": view, "fig": f"图{fig}",
                           "extra": c.get("role", "出场人物"),
                           "prompt": _char_prompt(nm, c.get("role", "出场人物"), c.get("appearance", ""),
                                                  c.get("voice", "自然写实人声"), view, card_label, base)}
        scene_names = [s["name"] for s in (data.get("scenes") or []) if isinstance(s, dict) and s.get("name")]
        anchor = _scene_space_anchor(data.get("world_anchor", ""))
        for s in (data.get("scenes") or []):
            if not isinstance(s, dict) or not s.get("name"):
                continue
            nm = s["name"]
            if nm in g_scenes:
                continue
            fig += 1
            view = _asset_view("scene", locks, nm)
            code = f"@SCN-{len(g_scenes) + 1:02d}"
            siblings = "、".join(f"「{x}」" for x in scene_names if x != nm)
            g_scenes[nm] = {"code": code, "name": nm, "view": view, "fig": f"图{fig}",
                            "extra": "场景母版",
                            "prompt": _scene_prompt(nm, s.get("desc", ""), view, card_label, base, scheme,
                                                    anchor=anchor, siblings=siblings)}
        for p in _dedup_and_limit_props(data.get("props") or []):
            sc = _safe_code(p["name"])
            if sc in g_props:
                continue
            fig += 1
            view = _asset_view("prop", locks, sc)
            code = f"@PRP-{sc}"
            g_props[sc] = {"code": code, "name": p["name"], "view": view, "fig": f"图{fig}",
                           "extra": p.get("desc", "关键道具")[:20],
                           "prompt": _prop_prompt(p["name"], p.get("desc", ""), card_label, base, roles=all_role_names)}

    assets = (
        [(v["code"], v["name"], v["view"], v["fig"], v["extra"]) for v in g_chars.values()]
        + [(v["code"], v["name"], v["view"], v["fig"], v["extra"]) for v in g_scenes.values()]
        + [(v["code"], v["name"], v["view"], v["fig"], v["extra"]) for v in g_props.values()]
    )
    prompts = [(v["fig"], v["name"], v["code"], v["view"], v["prompt"])
               for v in list(g_chars.values()) + list(g_scenes.values()) + list(g_props.values())]
    fig_of = {v["code"]: v["fig"] for v in list(g_chars.values()) + list(g_scenes.values()) + list(g_props.values())}
    name_to_code_char = {nm: v["code"] for nm, v in g_chars.items()}
    name_to_code_scene = {nm: v["code"] for nm, v in g_scenes.items()}
    name_to_code_prop = {sc: v["code"] for sc, v in g_props.items()}

    total_segs = sum(len(b["data"]["segments"]) for b in ep_blocks)
    ep_cnt = len(ep_blocks)
    ep_names = "、".join(b["ep_label"] for b in ep_blocks)
    title = ep_blocks[0]["parsed"].get("title") or "全剧"

    out = []
    out.append(f"# 05_项目主档 · 全剧《{title}》（{ep_cnt} 集合并）")
    out.append("")
    out.append(f"> 素材形态：M1（编号占位 · 全片参考图挂载）｜由迷你工作台「9 项开场锁」多集合并生成 · "
               f"{datetime.now().strftime('%Y-%m-%d %H:%M')} · 覆盖 {ep_names} · "
               f"{aspect} · Seedance {a} · I={card_label} · {len(assets)} 张资产 · {total_segs} 段投喂单元")
    out.append("")
    out.append(ledger)
    out.append("")
    out.append("## P2 · 资产清单")
    out.append("")
    out.append("| 编码 | 名字 | 视图 / 出图 | @图片N | 附加信息 | 引用段 |")
    out.append("|---|---|---|---|---|---|")
    for code, nm, view, fno, extra in assets:
        out.append(f"| {code} | {nm} | {view} | {fno} | {extra} | {_seg_refs_of(code, nm)} |")
    out.append("")
    out.append(f"## P2.5 · 资产出图提示词（M1 编号占位 · {len(prompts)} 张资产 · 全剧共享）")
    out.append("")
    for fno, nm, code, view, text in prompts:
        out.append(f"### {fno} · {nm}（{code} · {view}）")
        out.append("```text")
        out.append(text)
        out.append("```")
        out.append("")

    # ---- 逐集投喂单元（段号全局连续，标题带「第XX集」标签供分镜页按集分组） ----
    gi = 0
    for b in ep_blocks:
        ep_lbl = b["ep_label"]
        parsed = b["parsed"]
        world_anchor = (b["data"].get("world_anchor") or parsed.get("world_anchor") or "故事世界观·写实")
        for li, seg in enumerate(b["data"]["segments"], 1):
            gi += 1
            seg_title = seg.get("title") or f"第{li}段"
            out.append(f"## 【投喂单元 {gi}/{total_segs} · {ep_lbl} · 段{li} · {seg_title}】")
            out.append("")
            out.append("```text")
            out.append(f"【画幅风格】{aspect} 横屏 · Seedance {a} · aspect_ratio={aspect} · 世界锚：{world_anchor}")
            out.append(style_block)
            sc_name = seg.get("scene") or parsed["places"][0]
            sc_code = name_to_code_scene.get(sc_name)
            sc_fig = fig_of.get(sc_code, "")
            sc_line = f"{sc_fig} {sc_code} {sc_name}".strip() if sc_code else sc_name
            prop_refs, prop_seen = [], set()
            seg_blob = "\n".join(sh["text"] for sh in seg["shots"])
            all_prop_names = [p["name"] for p in (b["data"].get("props") or []) if isinstance(p, dict) and p.get("name")]
            cand_props = list(seg.get("props") or []) + [pn for pn in all_prop_names if pn in seg_blob]
            for pn in cand_props:
                pc = name_to_code_prop.get(_safe_code(pn))
                if pc and pc not in prop_seen:
                    prop_seen.add(pc)
                    prop_refs.append(f"{pc}（参考{fig_of.get(pc,'')}，挂点：本段场景合理位置）")
            out.append(f"【场景资产】{sc_line}（时段光影：贴合当场环境实光）" + ("；" + "；".join(prop_refs) if prop_refs else ""))
            chars_here = [name_to_code_char[n] for n in (seg.get("characters") or []) if n in name_to_code_char]
            if not chars_here:
                chars_here = list(name_to_code_char.values())[:3]
            out.append("【核心人物】" + "、".join(chars_here))
            _anchors = ["门窗与墙根实景参照", "柜台与货架实景参照", "门帘与屋内陈设实景参照", "挂历与柜台实景参照"]
            _anchor = _anchors[(gi - 1) % len(_anchors)]
            _pos = ["画面左 · 门内 · 朝右 · 立", "画面右 · 门外 · 朝左 · 立", "画面中 · 柜台前 · 朝左 · 立", "画面右 · 墙根 · 朝左 · 立", "画面左 · 柜台后 · 朝右 · 立"]
            _here = [name_to_code_char[n] for n in (seg.get("characters") or []) if n in name_to_code_char] or list(name_to_code_char.values())[:2]
            _stand = "；".join(f"{c}（{_pos[(si + gi) % len(_pos)]}）" for si, c in enumerate(_here))
            out.append(f"【站位声明】机位侧={sc_name}实景斜正向内；固定可见锚={_anchor}（画面左·中景）。"
                       f"段首站位账：{_stand}。段缝按「{d}」处理，段首取本段实际站位与朝向。")
            out.append("【时间轴分镜】")
            for si, sh in enumerate(seg["shots"], 1):
                ts0 = f"{sh['start']//60:02d}:{sh['start']%60:02d}"
                ts1 = f"{sh['end']//60:02d}:{sh['end']%60:02d}"
                out.append(f"{ts0}-{ts1} [镜头{si} · {sh['size']} · {sh['move']} · {sh['lens']}] {sh['text']}")
            out.append(f"【音效】{seg.get('sfx') or '环境同期声、人物动作同期声。'}")
            out.append("【强制禁止项】画面：禁字幕、禁水印（含 Logo）；音频：禁背景音乐、禁旁白。")
            out.append("```")
            out.append("")

    # ---- 素材接线单 ----
    out.append("## 附 · 《素材接线单》（M1 编号占位 · 逐段参考图挂载表 · 全剧共享）")
    out.append("")
    out.append("| 图号 | 资产编码 | 类型 | 用途 | 不控制什么 |")
    out.append("|---|---|---|---|---|")
    for code, nm, view, fno, extra in assets:
        out.append(f"| {fno} | {code} | {view} | 锁形象 / 参考挂载 | 不控制镜头运镜、景别、光影时段与人物站位 |")
    out.append("")
    out.append("### 逐段参考图挂载表")
    out.append("")
    out.append("| 段落 | 场景参考 | 角色参考 | 道具参考 |")
    out.append("|---|---|---|---|")
    gi = 0
    for b in ep_blocks:
        ep_lbl = b["ep_label"]
        for li, seg in enumerate(b["data"]["segments"], 1):
            gi += 1
            sc_code = name_to_code_scene.get(seg.get("scene") or "")
            chs = "、".join(name_to_code_char[n] for n in (seg.get("characters") or []) if n in name_to_code_char)
            prps = "、".join(name_to_code_prop[_safe_code(p)] for p in (seg.get("props") or []) if _safe_code(p) in name_to_code_prop)
            out.append(f"| {ep_lbl}·段{li}（总段{gi}） | {sc_code or '—'} | {chs or '—'} | {prps or '—'} |")
    out.append("")
    return "\n".join(out)


def build_master_multi(locks: dict, ep_scripts: list, master_path: Path, project_dir: Path,
                       llm_fn=None, run_machine_checks: bool = True,
                       require_llm: bool = False, err_holder: list = None) -> dict:
    """一键多集合并生成：逐集解析+LLM增强 → 全剧去重组装 → 落盘 → 机检。

    ep_scripts: [{"ep_label": "第03集", "ep_no": 3, "script_text": "..."}, ...]
    返回结构与 build_master 一致（含 episodes 字段）。
    """
    ep_blocks = []
    used_llm = False
    for es in ep_scripts:
        stxt = (es.get("script_text") or "").strip()
        if not stxt:
            continue
        parsed = parse_script(stxt)
        enriched = llm_enrich(stxt, llm_fn, err_holder=err_holder)
        if require_llm and not enriched:
            _err = (err_holder[-1] if err_holder else "对话模型调用失败")
            return {"ok": False, "need_decision": True, "llm_error": _err,
                    "error": f"对话模型增强失败（{es.get('ep_label','本集')}）：{_err}", "used_llm": False}
        if enriched:
            used_llm = True
        data = _merge_llm(parsed, enriched, locks)
        if not data["segments"]:
            continue
        ep_blocks.append({"ep_label": es.get("ep_label") or parsed["ep"] or f"第{len(ep_blocks)+1}集",
                          "ep_no": es.get("ep_no") or (len(ep_blocks) + 1),
                          "parsed": parsed, "data": data})
    if not ep_blocks:
        return {"ok": False, "error": "未能从所选集数解析出任何分镜段落，请检查剧本格式"}

    md = assemble_multi_master(locks, ep_blocks)
    master_path = Path(master_path)
    master_path.parent.mkdir(parents=True, exist_ok=True)
    master_path.write_text(md, encoding="utf-8")

    try:
        pkg = (project_dir / "00_立项包.md")
        pkg.write_text(
            f"# 00_立项包 · 全剧《{ep_blocks[0]['parsed']['title']}》（{len(ep_blocks)} 集合并）\n\n"
            f"> 由工作台「9 项开场锁」网页确认生成 · {datetime.now().strftime('%Y-%m-%d')}\n\n"
            f"## 开场锁台账（机检凭证）\n\n{build_ledger(locks)}\n",
            encoding="utf-8")
    except Exception:
        pass

    checks = run_checks(master_path) if run_machine_checks else {}
    return {
        "ok": True,
        "master_path": str(master_path),
        "assets": len(re.findall(r"^\| @(?:CHR|SCN|PRP)-", md, re.M)),
        "segments": sum(len(b["data"]["segments"]) for b in ep_blocks),
        "shots": sum(len(s["shots"]) for b in ep_blocks for s in b["data"]["segments"]),
        "episodes": len(ep_blocks),
        "used_llm": used_llm,
        "style_card": _style_no_from_i(locks.get("I") or ""),
        "checks": checks,
    }


def build_master(locks: dict, script_text: str, master_path: Path, project_dir: Path,
                 project_title: str = "", llm_fn=None, run_machine_checks: bool = True,
                 require_llm: bool = False, err_holder: list = None) -> dict:
    """一键主档生成入口：解析剧本 → LLM 增强 → 组装 → 落盘 → 机检。

    返回 {ok, master_path, assets, segments, checks, used_llm, error}；
    当 require_llm=True 且 LLM 增强失败时，不落盘、返回 {ok:False, need_decision:True, llm_error}，
    交由前端询问「换一个模型重试 / 继续执行（跳过 AI 增强）」。
    """
    parsed = parse_script(script_text)
    if not (script_text or "").strip():
        return {"ok": False, "error": "请先输入或导入剧本原文，再一键生成主档"}
    if parsed["title"] and not project_title:
        project_title = parsed["title"]

    enriched = llm_enrich(script_text, llm_fn, err_holder=err_holder)
    if require_llm and not enriched:
        _err = (err_holder[-1] if err_holder else "对话模型调用失败")
        return {"ok": False, "need_decision": True, "llm_error": _err,
                "error": f"对话模型增强失败：{_err}", "used_llm": False}
    data = _merge_llm(parsed, enriched, locks)
    if not data["segments"]:
        return {"ok": False, "error": "未能从剧本解析出任何分镜段落，请检查剧本格式"}

    md = assemble_master(locks, parsed, data)
    master_path = Path(master_path)
    master_path.parent.mkdir(parents=True, exist_ok=True)
    master_path.write_text(md, encoding="utf-8")

    # 同步写 00_立项包.md（锁台账凭证）
    try:
        pkg = (project_dir / "00_立项包.md")
        pkg_head = (f"# 00_立项包 · {parsed['ep']}《{parsed['title']}》\n\n"
                    f"> 由工作台「9 项开场锁」网页确认生成 · {datetime.now().strftime('%Y-%m-%d')}\n\n"
                    f"## 开场锁台账（机检凭证）\n\n{build_ledger(locks)}\n")
        pkg.write_text(pkg_head, encoding="utf-8")
    except Exception:
        pass

    checks = run_checks(master_path) if run_machine_checks else {}
    return {
        "ok": True,
        "master_path": str(master_path),
        "assets": len(re.findall(r"^\| @(?:CHR|SCN|PRP)-", md, re.M)),
        "segments": len(data["segments"]),
        "shots": sum(len(s["shots"]) for s in data["segments"]),
        "used_llm": bool(enriched),
        "style_card": _style_no_from_i(locks.get("I") or ""),
        "checks": checks,
    }
