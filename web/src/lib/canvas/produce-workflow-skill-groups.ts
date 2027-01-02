/**
 * 出片工作流相关技能的联动分组。
 * 在对话技能列表里勾选其中一个，同组其余技能一起勾上；取消其中一个，同组一起取消。
 * 原版、完整版、HappyWan、漫剧老李各自成组，互不连带。
 */
import { HAPPYWAN_COMBAT_SKILL_IDS, HAPPYWAN_CORE_SKILL_IDS } from "@/lib/canvas/produce-workflow-happywan";
import { PRODUCE_FULL_SCRIPT_SKILL_IDS, PRODUCE_FULL_SHOT_SKILL_IDS } from "@/lib/canvas/produce-workflow-full-skills";
import { PRODUCE_SCRIPT_SKILL_IDS, PRODUCE_SHOT_SKILL_IDS } from "@/lib/canvas/produce-workflow-skills";
import { LAOLI_ASSET_SKILL_IDS, LAOLI_COMBAT_SKILL_IDS, LAOLI_SCRIPT_SKILL_IDS, LAOLI_SHOT_SKILL_IDS } from "@/lib/canvas/manju-laoli-skills";
import { CAPTAIN_ASSET_SKILL_IDS, CAPTAIN_REVIEW_SKILL_IDS, CAPTAIN_SCRIPT_SKILL_IDS, CAPTAIN_SHOT_SKILL_IDS } from "@/lib/canvas/captain-drama-skills";
import { OLDX3D_SCRIPT_SKILL_IDS } from "@/lib/canvas/oldx3d-storyboard-skills";
import { ZHIGUAI_ASSET_SKILL_IDS, ZHIGUAI_REVIEW_SKILL_IDS, ZHIGUAI_SCRIPT_SKILL_IDS, ZHIGUAI_SHOT_SKILL_IDS } from "@/lib/canvas/zhiguai-drama-skills";

const PRODUCE_SKILL_GROUPS: readonly (readonly string[])[] = [
    PRODUCE_SCRIPT_SKILL_IDS,
    PRODUCE_SHOT_SKILL_IDS,
    PRODUCE_FULL_SCRIPT_SKILL_IDS,
    PRODUCE_FULL_SHOT_SKILL_IDS,
    HAPPYWAN_CORE_SKILL_IDS,
    HAPPYWAN_COMBAT_SKILL_IDS,
    LAOLI_SCRIPT_SKILL_IDS,
    LAOLI_ASSET_SKILL_IDS,
    LAOLI_SHOT_SKILL_IDS,
    LAOLI_COMBAT_SKILL_IDS,
    ZHIGUAI_SCRIPT_SKILL_IDS,
    ZHIGUAI_ASSET_SKILL_IDS,
    ZHIGUAI_SHOT_SKILL_IDS,
    ZHIGUAI_REVIEW_SKILL_IDS,
    CAPTAIN_SCRIPT_SKILL_IDS,
    CAPTAIN_ASSET_SKILL_IDS,
    CAPTAIN_SHOT_SKILL_IDS,
    CAPTAIN_REVIEW_SKILL_IDS,
    OLDX3D_SCRIPT_SKILL_IDS,
];

/** 漫剧老李总控同时属于剧本、资产和分镜。点它时，这三组一起开关。 */
function groupsForSkill(skillId: string) {
    return PRODUCE_SKILL_GROUPS.filter((group) => group.includes(skillId));
}

function linkedSkillIds(skillId: string) {
    const groups = groupsForSkill(skillId);
    if (!groups.length) return [skillId];
    return Array.from(new Set(groups.flat()));
}

export function toggleProduceWorkflowSkillIds(selectedIds: readonly string[], skillId: string) {
    const selected = new Set(selectedIds);
    const linked = linkedSkillIds(skillId);
    const turningOff = selected.has(skillId);
    if (!turningOff) {
        for (const id of linked) selected.add(id);
        return Array.from(selected);
    }
    for (const id of linked) selected.delete(id);
    // 取消某一组时，共用技能如果还被另一组用着，就留着。
    for (const group of PRODUCE_SKILL_GROUPS) {
        if (!group.some((id) => selected.has(id))) continue;
        for (const id of group) {
            if (groupsForSkill(id).length > 1) selected.add(id);
        }
    }
    return Array.from(selected);
}
