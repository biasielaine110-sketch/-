#!/usr/bin/env python3
"""
HappyWan 分镜与视频提示词自动化机检脚本 (HW1-HW21 · V3.6)
用法:
  python3 -B scripts/validate_happywan.py <prompt_file.md> [--allow-decimal] [--combat] [--strict]
"""

import argparse
import re
import sys
from pathlib import Path


REQUIRED_SECTIONS = [
    "【概要】",
    "【整体设定】",
    "【站位声明 (00:00)】",
    "【分镜时间轴】",
    "【负向与全局约束】",
]

FORBIDDEN_NEGATIVE_ROOTS = [
    "严禁",
    "绝非",
    "不要",
    "禁止",
    "不发光",
    "绝不",
    "切忌",
    "不可",
    "不能",
]

COMBAT_HIGH_RISK_WORDS = [
    "刀鞘",
    "剑鞘",
    "双刀",
    "双剑",
    "两柄",
    "两把刀",
]

COMBAT_ABSTRACT_WORDS = [
    "打作一团",
    "挥拳打去",
    "快速对打",
    "一脚踢飞",
    "90度正侧拍",
    "90°正侧拍",
    "90°正侧面平拍",
]

SLOWMO_WORDS = [
    "慢动作",
    "升格",
    "48fps",
    "60fps",
    "120fps",
    "慢放",
    "凝滞微顿",
    "时间变慢",
]

INTERNAL_JARGON_WORDS = [
    "Blocking First",
    "Eye Life",
    "Sound Compiler",
    "Lighting Priority",
    "Stanislavski",
    "Performance Engine",
    "No Premature Knowledge",
    "No Coverage Padding",
]

ABSTRACT_PROSE_WORDS = [
    "氛围感",
    "波澜不惊",
    "暗流涌动",
    "神色复杂",
    "压迫剪影感",
    "意境深远",
    "后足蹬地",
    "拧腰发力",
    "拧腰送肩",
    "脊柱传导",
    "震开失衡",
    "崩防线",
    "重心微沉",
]

ANTI_EMOTION_WORDS = [
    "笑意收掉",
    "笑意自然收掉",
    "不再微笑",
    "收敛笑容",
    "收起笑容",
    "收起笑意",
    "止住笑意",
]

STATUE_BG_WORDS = [
    "垂手站着",
    "静立不动",
    "站在原地不动",
    "一动不动站着",
    "垂手静立",
]

SAME_FURNITURE_FG_PATTERNS = [
    r"借方桌一角",
    r"借木桌一角",
    r"借圆桌一角",
    r"借长桌一角",
    r"以方桌一角作前景",
    r"以木桌一角作前景",
]

DYNAMIC_CAMERA_HINTS = [
    "推",
    "拉",
    "摇",
    "移",
    "跟",
    "升",
    "降",
    "环",
    "转",
    "甩",
    "手持",
    "俯冲",
    "贴身",
]

STATIC_CAMERA_HINTS = [
    "固定",
    "稳镜",
    "静止",
    "定机位",
]

SCAR_WORDS = ["刀疤", "眉尾疤", "断眉", "伤疤"]
OUTDOOR_BLEED_WORDS = ["沥青", "柏油路", "马路", "街灯", "人行道", "红绿灯"]
EMPTY_SHOT_HINTS = ["空镜", "定场", "无人", "纯景", "门头特写", "街道空镜"]
ANCHOR_HINTS = ["旁", "前", "后", "靠", "门", "桌", "墙", "椅", "柱", "柜", "窗", "台", "栏", "阶", "树", "碑", "桥"]


def parse_sections(text: str) -> dict[str, str]:
    headers = list(re.finditer(r"^(【[^】]+】)", text, flags=re.MULTILINE))
    sections: dict[str, str] = {}
    for i, match in enumerate(headers):
        name = match.group(1).strip()
        start = match.end()
        end = headers[i + 1].start() if i + 1 < len(headers) else len(text)
        sections[name] = text[start:end].strip()
    return sections


def parse_timestamp(ts: str) -> float:
    parts = ts.split(":")
    if len(parts) != 2:
        raise ValueError(f"Invalid timestamp: {ts}")
    return int(parts[0]) * 60 + float(parts[1])


def run_checks(text: str, allow_decimal: bool = False, combat: bool = False):
    results = []  # list of (code, status, message)

    def add(code: str, status: str, msg: str):
        results.append((code, status, msg))

    sections = parse_sections(text)

    # HW1: 结构、字符数、画幅、时长
    missing = [s for s in REQUIRED_SECTIONS if s not in sections]
    char_len = len(text)
    overview = sections.get("【概要】", "")
    has_ratio = bool(re.search(r"(9:16|16:9)", overview))
    dur_match = re.search(r"(\d+)\s*秒", overview)
    declared_dur = int(dur_match.group(1)) if dur_match else None

    hw1_errs = []
    if missing:
        hw1_errs.append(f"缺少必选区块: {', '.join(missing)}")
    if char_len > 20000:
        hw1_errs.append(f"总字符数 {char_len} 超过 HappyWan 20,000 上限")
    if not has_ratio:
        hw1_errs.append("【概要】未明确标注 9:16 或 16:9 画幅")
    if declared_dur is None:
        hw1_errs.append("【概要】未明确标注总时长(秒)")
    elif not (2 <= declared_dur <= 45):
        hw1_errs.append(f"单段时长 {declared_dur}s 超出 HappyWan 2-45s 范围")

    if hw1_errs:
        add("HW1", "FAIL", "；".join(hw1_errs))
    else:
        add("HW1", "PASS", f"结构完整，画幅有效，时长 {declared_dur}s，总字数 {char_len}/20000")

    # HW2: 时间轴连续性 & 整秒检查
    timeline = sections.get("【分镜时间轴】", "")
    shot_matches = list(
        re.finditer(
            r"^\[(\d{2}:\d{2}(?:\.\d+)?)-(\d{2}:\d{2}(?:\.\d+)?)\]\s*(.*)$",
            timeline,
            flags=re.MULTILINE,
        )
    )
    shots = []
    hw2_errs = []
    decimal_hits = []
    if not shot_matches:
        hw2_errs.append("未解析到标准 [MM:SS-MM:SS] 镜头时间轴")
    else:
        prev_end = 0.0
        for idx, m in enumerate(shot_matches, 1):
            s_raw, e_raw, body = m.group(1), m.group(2), m.group(3)
            if ("." in s_raw or "." in e_raw) and not allow_decimal:
                decimal_hits.append(f"镜头{idx}({s_raw}-{e_raw})")
            s_val = parse_timestamp(s_raw)
            e_val = parse_timestamp(e_raw)
            if e_val <= s_val:
                hw2_errs.append(f"镜头{idx} 起止时间倒挂 ({s_raw}-{e_raw})")
            if idx == 1 and abs(s_val - 0.0) > 1e-6:
                hw2_errs.append(f"镜头1 未从 00:00 开始 ({s_raw})")
            elif idx > 1 and abs(s_val - prev_end) > 0.05:
                hw2_errs.append(f"镜头{idx} 时间轴断档或重叠 (上镜止 {prev_end}s，本镜起 {s_val}s)")
            prev_end = e_val
            shots.append((idx, s_val, e_val, e_val - s_val, body))

        if declared_dur is not None and abs(prev_end - declared_dur) > 0.1:
            hw2_errs.append(f"时间轴末镜止于 {prev_end:g}s，与【概要】声明 {declared_dur}s 不一致")

    if decimal_hits:
        hw2_errs.append(f"日常分镜误用小数秒(需整秒，打斗闪切请加 --allow-decimal): {', '.join(decimal_hits[:4])}")

    if hw2_errs:
        add("HW2", "FAIL", "；".join(hw2_errs))
    else:
        add("HW2", "PASS", f"共 {len(shots)} 镜，时间轴连续无断档")

    # HW3: 镜数密度检查
    if shots and declared_dur is not None:
        long_shots = [f"镜头{i}({d:g}s)" for i, _, _, d, _ in shots if d > 7.5]
        if declared_dur >= 30 and len(shots) < 8:
            add("HW3", "FAIL", f"{declared_dur}s 仅 {len(shots)} 镜，低于 8-14 镜节奏下限")
        elif declared_dur >= 15 and len(shots) < 4:
            add("HW3", "FAIL", f"{declared_dur}s 仅 {len(shots)} 镜，节奏过稀")
        elif long_shots:
            add("HW3", "WARN", f"存在超 7.5 秒单镜，请确认非监控式拖沓: {', '.join(long_shots)}")
        else:
            add("HW3", "PASS", f"{declared_dur}s 共 {len(shots)} 镜，节奏密度合理")
    else:
        add("HW3", "WARN", "因缺少有效时间轴或时长，跳过镜数密度检查")

    # HW4: 开场空镜 <= 2s
    if shots:
        idx, _, _, dur, body = shots[0]
        is_empty = any(k in body for k in EMPTY_SHOT_HINTS)
        if is_empty and dur > 2.0 + 1e-6:
            add("HW4", "FAIL", f"镜头1 为开场空镜且时长 {dur:g}s > 2s 上限")
        elif is_empty:
            add("HW4", "PASS", f"镜头1 开场空镜 {dur:g}s (符合 <=2s 上限)")
        else:
            add("HW4", "PASS", f"镜头1 直接进主体 ({dur:g}s)")
    else:
        add("HW4", "WARN", "无镜头可检")

    # HW5: 声音符号纯净度 (禁 Seedance {} 台词串台)
    seedance_mix = re.findall(r"(?:说|喊|问|答|低声|嘶吼|独白|旁白|冷笑)\s*[:：]?\s*\{[^}]+\}", timeline)
    if seedance_mix:
        add("HW5", "FAIL", f"检测到 Seedance 风格 {{}} 台词串台: {', '.join(seedance_mix[:3])}")
    else:
        add("HW5", "PASS", "未检测到 {} 台词串台，符号符合 HappyWan 原生规范")

    # HW6: 对白语速检查
    over_hard = []
    over_soft = []
    for idx, _, _, dur, body in shots:
        dialogues = re.findall(r"「([^」]+)」", body)
        clean_chars = 0
        for d in dialogues:
            d_clean = re.sub(r"<[^>]+>", "", d)
            d_clean = re.sub(r"[\s，。！？、；：“”‘’…—,.!?;:\-\"']", "", d_clean)
            clean_chars += len(d_clean)
        if clean_chars > 0 and dur > 0:
            cps = clean_chars / dur
            if cps > 10.0:
                over_hard.append(f"镜头{idx}({clean_chars}字/{dur:g}s={cps:.1f}字/秒)")
            elif cps > 6.5:
                over_soft.append(f"镜头{idx}({clean_chars}字/{dur:g}s={cps:.1f}字/秒)")
    if over_hard:
        add("HW6", "FAIL", f"对白语速突破官方 10 字/秒硬上限: {', '.join(over_hard)}")
    elif over_soft:
        add("HW6", "WARN", f"部分镜头语速偏快(>6.5字/秒): {', '.join(over_soft)}")
    else:
        add("HW6", "PASS", "各镜对白语速均在合理区间内")

    # HW7: @图N / @视频N / @音频N 绑定对齐
    bind_sec = sections.get("【参考素材绑定】", "")
    declared_refs = set(re.findall(r"@(?:图|视频|音频)\d+", bind_sec))
    used_refs = set(re.findall(r"@(?:图|视频|音频)\d+", timeline + "\n" + sections.get("【站位声明 (00:00)】", "")))
    undeclared = sorted(used_refs - declared_refs)
    unused = sorted(declared_refs - used_refs)
    zero_refs = re.findall(r"@(?:图|视频|音频)0\b", text)

    hw7_errs = []
    if zero_refs:
        hw7_errs.append(f"检测到 0 基非法编号: {', '.join(zero_refs)}")
    if undeclared:
        hw7_errs.append(f"正文引用了未在【参考素材绑定】声明的素材: {', '.join(undeclared)}")
    if hw7_errs:
        add("HW7", "FAIL", "；".join(hw7_errs))
    elif unused:
        add("HW7", "WARN", f"【参考素材绑定】中有未在正文使用的编号: {', '.join(unused)}")
    elif not declared_refs and not used_refs:
        add("HW7", "PASS", "纯文生模式（无 @素材 引用）")
    else:
        add("HW7", "PASS", f"共 {len(declared_refs)} 项参考素材 1 基编号对齐")

    # HW8: 站位声明 <= 200 字
    blocking = sections.get("【站位声明 (00:00)】", "")
    blocking_len = len(re.sub(r"\s+", "", blocking))
    if blocking_len == 0:
        add("HW8", "FAIL", "【站位声明 (00:00)】为空")
    elif blocking_len > 200:
        add("HW8", "FAIL", f"【站位声明 (00:00)】实字数 {blocking_len} > 200 字上限")
    else:
        add("HW8", "PASS", f"【站位声明 (00:00)】实字数 {blocking_len}/200")

    # HW9: 正向正文零否定词根
    pos_text = blocking + "\n" + timeline
    neg_hits = [w for w in FORBIDDEN_NEGATIVE_ROOTS if w in pos_text]
    if neg_hits:
        add("HW9", "FAIL", f"站位/分镜正向正文混入否定词根(须移至负向栏): {', '.join(neg_hits)}")
    else:
        add("HW9", "PASS", "正向分镜正文零否定词根")

    # HW10: 打戏高危词 & 抽象打斗词检查
    is_combat = combat or any(k in text for k in ["挥刀", "劈砍", "格挡", "挥剑", "拔刀", "搏斗", "交锋", "直拳", "扫踢"])
    if is_combat:
        risk_hits = [w for w in COMBAT_HIGH_RISK_WORDS if w in pos_text]
        abs_hits = [w for w in COMBAT_ABSTRACT_WORDS if w in pos_text]
        errs = []
        if risk_hits:
            errs.append(f"出现高危穿模词: {', '.join(risk_hits)}")
        if abs_hits:
            errs.append(f"出现抽象/扁平打斗词(须展开力学轨迹或斜角): {', '.join(abs_hits)}")
        if errs:
            add("HW10", "FAIL", "；".join(errs))
        else:
            add("HW10", "PASS", "打斗戏无刀鞘/双持高危词及抽象打斗词")
    else:
        add("HW10", "PASS", "非打斗戏（跳过打戏专项拦截）")

    # HW11: 伤疤自添预警
    scar_hits = [w for w in SCAR_WORDS if w in text]
    if scar_hits:
        add("HW11", "WARN", f"出现面部伤疤词({', '.join(scar_hits)})，请确认系原剧本明确要求")
    else:
        add("HW11", "PASS", "未私自添加面部伤疤词")

    # HW12: 纯室内戏画风串味检查
    overall = sections.get("【整体设定】", "")
    if "纯室内" in overall or "纯室内戏" in overview:
        bleed = [w for w in OUTDOOR_BLEED_WORDS if w in pos_text]
        if bleed:
            add("HW12", "FAIL", f"纯室内戏混入室外环境词(STYLE-BLEED): {', '.join(bleed)}")
        else:
            add("HW12", "PASS", "纯室内戏无室外环境串味词")
    else:
        add("HW12", "PASS", "含外景或转场戏（已通过画风串味检查）")

    # HW13: 单一方位权威 & 首镜防双头同框/悬空指代
    hw13_warns = []
    hw13_fails = []
    lr_hits = re.findall(r"(?:位于|站在|处于)画面(?:左|右)(?:侧|边)?", timeline)
    if lr_hits:
        hw13_warns.append(f"镜行重复声明绝对画面左右({', '.join(lr_hits[:3])})，建议遵循段首单一方位权威改用位移增量+背景锚")
    if shots:
        shot1 = shots[0][4]
        if "同框" in shot1:
            hw13_fails.append("镜头1 出现「同框」并列主体句式，易诱发单人双头")
        if re.search(r"(?:这只手|那张脸)", shot1):
            hw13_fails.append("镜头1 出现无归属悬空指代(这只手/那张脸)，须补属主")
    if hw13_fails:
        add("HW13", "FAIL", "；".join(hw13_fails))
    elif hw13_warns:
        add("HW13", "WARN", "；".join(hw13_warns))
    else:
        add("HW13", "PASS", "遵循段首单一方位权威，首镜无双头同框/悬空指代风险")

    # HW14: OTS 过肩几何镜像 & 单镜视线多跳检查
    hw14_fails = []
    for idx, _, _, _, body in shots:
        if ("过左肩" in body and "左前景" in body) or ("过右肩" in body and "右前景" in body):
            hw14_fails.append(f"镜头{idx} OTS 过肩几何镜像写反(过左肩应占右前景，过右肩应占左前景)")
        if re.search(r"先看.{1,10}再(?:看|转|扫)|依次扫过", body):
            hw14_fails.append(f"镜头{idx} 出现单镜多跳视线，须拆镜或锁单一视线方向")
    if hw14_fails:
        add("HW14", "FAIL", "；".join(hw14_fails))
    else:
        add("HW14", "PASS", "无 OTS 过肩几何镜像写反或单镜多跳视线")

    # HW15: 站位刚性背景锚点 & 禁 ASCII 空间图入投喂
    hw15_errs = []
    if blocking and not any(k in blocking for k in ANCHOR_HINTS):
        hw15_errs.append("【站位声明 (00:00)】缺少刚性背景参照物(门/桌/墙/柱/窗/柜等)，易悬空漂移")
    if re.search(r"[┌┐└┘├┤┬┴┼─│═║]{2,}", text):
        hw15_errs.append("检测到 ASCII 空间图混入投喂提示词(图只留在内部，投喂只写纯文本站位)")
    if hw15_errs:
        add("HW15", "FAIL", "；".join(hw15_errs))
    else:
        add("HW15", "PASS", "站位已绑定刚性背景锚点，无 ASCII 图污染")

    # HW16: 全程 1x 常速锁 (正向区块严禁慢动作/升格/微顿漂浮)
    non_neg_text = overview + "\n" + overall + "\n" + pos_text
    slowmo_hits = [w for w in SLOWMO_WORDS if w in non_neg_text]
    if slowmo_hits:
        add("HW16", "FAIL", f"正向正文出现慢动作/升格漂浮词(须全程1x常速实拍): {', '.join(slowmo_hits)}")
    else:
        add("HW16", "PASS", "全段严格保持 1x 常速实拍，无升格慢放词")

    # HW17: 零内部导演术语泄漏 & 去抽象文学词
    jargon_hits = [w for w in INTERNAL_JARGON_WORDS if w in non_neg_text]
    e_code_hits = re.findall(r"\bE(?:0[1-9]|1[0-5])\b", non_neg_text)
    abs_prose_hits = [w for w in ABSTRACT_PROSE_WORDS if w in non_neg_text]
    hw17_errs = []
    if jargon_hits or e_code_hits:
        hw17_errs.append(f"泄漏内部导演术语/编号: {', '.join(jargon_hits + e_code_hits)}")
    if abs_prose_hits:
        hw17_errs.append(f"出现抽象文学词(须用大白话物理轨迹改写): {', '.join(abs_prose_hits)}")
    if hw17_errs:
        add("HW17", "FAIL", "；".join(hw17_errs))
    else:
        add("HW17", "PASS", "零内部导演术语泄漏，且无抽象文学词")

    # HW18: 正向情绪直写(禁反义情绪词) & 后景配角反木桩
    anti_emo_hits = [w for w in ANTI_EMOTION_WORDS if w in pos_text]
    statue_hits = [w for w in STATUE_BG_WORDS if w in pos_text]
    hw18_errs = []
    if anti_emo_hits:
        hw18_errs.append(f"出现反义情绪词(AI会反向大笑，须正向直写): {', '.join(anti_emo_hits)}")
    if statue_hits:
        hw18_errs.append(f"出现后景配角木桩词(须给警戒微反应与视线追踪): {', '.join(statue_hits)}")
    if hw18_errs:
        add("HW18", "FAIL", "；".join(hw18_errs))
    else:
        add("HW18", "PASS", "遵循正向情绪直写与后景配角活人微反应法则")

    # HW19: 实测防穿帮结构检查 (同类家具前景拦截 + 45s 多镜空间过载预警)
    hw19_fails = []
    hw19_warns = []
    for pat in SAME_FURNITURE_FG_PATTERNS:
        if re.search(pat, pos_text):
            hw19_fails.append(f"命中同类家具前景风险({pat})，易凭空多生桌椅与切头，请改异类前景或净镜")
    if declared_dur is not None and declared_dur >= 40 and len(shots) > 12:
        hw19_warns.append(f"{declared_dur}s 单段包含 {len(shots)} 镜，多人高频切镜易在 15s 后触发空间记忆过载，建议精简至 8-10 镜单轴推进或拆 3×15s")
    if hw19_fails:
        add("HW19", "FAIL", "；".join(hw19_fails))
    elif hw19_warns:
        add("HW19", "WARN", "；".join(hw19_warns))
    else:
        add("HW19", "PASS", "通过同类家具前景拦截与长段空间记忆负载检查")

    # HW20: 动感运镜激活检查 (纯固定机位 <= 35% & 禁连续 3 镜纯固定)
    if len(shots) >= 6:
        static_flags = []
        for idx, _, _, _, body in shots:
            head = body.split("。")[0]
            has_dyn = any(k in head for k in DYNAMIC_CAMERA_HINTS)
            has_static = any(k in head for k in STATIC_CAMERA_HINTS)
            static_flags.append(has_static and not has_dyn)
        static_cnt = sum(static_flags)
        static_ratio = static_cnt / len(shots)
        run_3_static = any(
            static_flags[i] and static_flags[i + 1] and static_flags[i + 2]
            for i in range(len(static_flags) - 2)
        )
        hw20_errs = []
        if static_ratio > 0.35 + 1e-6:
            hw20_errs.append(f"纯固定机位占比 {static_ratio:.0%} ({static_cnt}/{len(shots)}) > 35% 上限，请按动静相生改为缓推/侧跟/微环")
        if run_3_static:
            hw20_errs.append("出现连续 3 镜纯固定机位，请穿插动态运镜激活画面节奏")
        if hw20_errs:
            add("HW20", "FAIL", "；".join(hw20_errs))
        else:
            add("HW20", "PASS", f"动静运镜配比合理（纯固定机位 {static_ratio:.0%} <= 35%）")
    else:
        add("HW20", "PASS", "短段（<6镜），跳过固定机位占比统计")


    # HW21: 打斗爆发镜防停手(禁塞长台词) & 防软绵拍推
    combat_strike_pat = r"(?:重拳|摆拳|直拳|挥刀|劈砍|挥剑|膝顶|顶进|正踹|狠踹|扫踢|肘顶|砸在|踹在|狠摔)"
    soft_tap_pat = r"(?:拍在.{0,8}肩|轻轻一推|轻推一下|轻拍)"
    hw21_fails = []
    for idx, _, _, _, body in shots:
        if re.search(combat_strike_pat, body):
            ds = re.findall(r"「([^」]+)」", body)
            c_len = sum(len(re.sub(r"[\s，。！？、；：“”‘’…—,.!?;:\-\"']", "", re.sub(r"<[^>]+>", "", d))) for d in ds)
            if c_len > 10:
                hw21_fails.append(f"镜头{idx} 打斗爆发镜塞入 {c_len} 字长台词(易停手站桩等念词，请压至 ≤6 字短吼或移出打斗镜)")
        if is_combat and re.search(soft_tap_pat, body):
            hw21_fails.append(f"镜头{idx} 出现小幅度拍推词(易画成软绵轻碰，请改用大弧度重击与大幅受击变形)")
    if hw21_fails:
        add("HW21", "FAIL", "；".join(hw21_fails))
    else:
        add("HW21", "PASS", "打斗镜无长台词停手干扰，无软绵拍推词")

    return results


def main():
    parser = argparse.ArgumentParser(description="HappyWan 分镜提示词自动化机检 (HW1-HW21 · V3.6)")
    parser.add_argument("file", help="待检查的 HappyWan 分镜提示词 Markdown/文本文件路径")
    parser.add_argument("--allow-decimal", action="store_true", help="允许小数秒时间轴(打斗 0.5s 亮面闪切或 MV 卡点)")
    parser.add_argument("--combat", action="store_true", help="强制开启打戏专项检查")
    parser.add_argument("--strict", action="store_true", help="严格模式：将 WARN 也视为失败退出码")
    args = parser.parse_args()

    path = Path(args.file)
    if not path.exists():
        print(f"[ERROR] 文件不存在: {path}", file=sys.stderr)
        sys.exit(2)

    text = path.read_text(encoding="utf-8")
    results = run_checks(text, allow_decimal=args.allow_decimal, combat=args.combat)

    fails = sum(1 for _, s, _ in results if s == "FAIL")
    warns = sum(1 for _, s, _ in results if s == "WARN")
    passes = sum(1 for _, s, _ in results if s == "PASS")

    print(f"=== HappyWan 机检报告 (V3.6 HW1-HW21): {path.name} ===")
    for code, status, msg in results:
        print(f"[{status:4s}] {code}: {msg}")
    print(f"--- 汇总: PASS={passes} | WARN={warns} | FAIL={fails} ---")

    if fails > 0 or (args.strict and warns > 0):
        sys.exit(1)
    sys.exit(0)


if __name__ == "__main__":
    main()
