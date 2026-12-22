import i18n from "@/i18n";
import {
    findPackByNamespacedId,
    localSkillPackDisplayName,
    mapBuiltinArgs,
    namespacedToolName,
    parseNamespacedToolName,
    renderSkillTemplate,
    type LocalSkillPack,
} from "@/lib/chat-skill-pack";
import { buildNodeMentionReferences, collectMentionedReferences } from "@/lib/canvas/canvas-resource-references";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export type ChatSkillTool = {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
        strict?: boolean;
    };
};

export type ChatSkillDefinition = {
    id: string;
    /** i18n key under canvas.chat.skills.* — builtin only */
    nameKey?: string;
    descriptionKey?: string;
    name?: string;
    /** 用户备注名（仅本地技能）；展示优先于 name */
    alias?: string;
    description?: string;
    source: "builtin" | "local";
    /** local: pack = 带工具的包；doc = 纯说明（SKILL.md），没有工具 */
    kind?: "pack" | "doc";
    systemHint?: string;
    tools: ChatSkillTool[];
    removable?: boolean;
};

export type ChatSkillGenerateResult = {
    ok: boolean;
    node_id: string;
    type?: string;
    title?: string;
    status: string;
    hasMedia?: boolean;
    mediaUrl?: string;
    thumbnailUrl?: string;
    /** 成片是否已嵌进当前助手气泡，便于用户看着图用文字提修改意见。 */
    embeddedInChat?: boolean;
    error?: string;
    promptPreview?: string;
};

export type ChatSkillCanvasContext = {
    chatNodeId: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    /** 当前用户这轮原文：用于把 @图片N 收窄到对应 node_id，避免一次改光全部连线图。 */
    userMessage?: string;
    updateNodeMetadata?: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    selectNode?: (nodeId: string) => void;
    /**
     * 建一个文本节点（agent 真正「动手」的入口之一）。返回新节点 id；
     * 没有接线（例如别处复用了这套工具但没给画布原语）返回 null。
     */
    createTextNode?: (input: { title?: string; text: string }) => string | null;
    /** 建空白图片节点（带提示词），用于对话驱动画布生图。 */
    createImageNode?: (input: {
        title?: string;
        prompt: string;
        size?: string;
        model?: string;
        /** character / scene / prop — 决定 9:16 / 16:9 硬规则 */
        assetRole?: string;
        /** asset | keyframe — 排布列；省略则按标题/角色推断 */
        imageKind?: string;
        /** 镜头号：关键帧列与视频列按同号对齐 */
        shotNo?: number;
        referenceNodeIds?: string[];
    }) => string | null;
    /** 批量建图：一次落盘，对齐脚本生成器。优先于循环 createImageNode。 */
    createImageNodesBatch?: (
        items: Array<{
            title?: string;
            prompt: string;
            size?: string;
            model?: string;
            assetRole?: string;
            imageKind?: string;
            shotNo?: number;
            referenceNodeIds?: string[];
        }>,
    ) => string[];
    /** 建空白视频节点（带提示词），用于对话驱动画布生视频。 */
    createVideoNode?: (input: {
        title?: string;
        prompt: string;
        size?: string;
        model?: string;
        seconds?: string;
        vquality?: string;
        /** 镜头号：有同号关键帧时视频排在该关键帧右侧 */
        shotNo?: number;
        referenceNodeIds?: string[];
    }) => string | null;
    /** 批量建视频：一次落盘。 */
    createVideoNodesBatch?: (
        items: Array<{
            title?: string;
            prompt: string;
            model?: string;
            seconds?: string;
            shotNo?: number;
            referenceNodeIds?: string[];
        }>,
    ) => string[];
    /**
     * 建「视频合并」节点，并把若干视频/MochiAni 节点按顺序写入时间线并连线。
     * `videoNodeIds` 为空时由实现侧按本对话关联镜头自动收集。
     */
    createVideoMergeNode?: (input: { title?: string; videoNodeIds?: string[] }) => { nodeId: string; clipNodeIds: string[] } | null;
    /**
     * 对已存在的图片/视频节点触发生成，并等到本轮结束（成功或失败）。
     * 先建节点写提示词，再在这些节点上跑——不要「看不见节点的后台偷跑」。
     */
    generateNode?: (input: { nodeId: string; mode?: "image" | "video"; prompt?: string }) => Promise<ChatSkillGenerateResult>;
    /** 把 A 连到 B（A 的输出 → B 的输入）；返回 false 表示这对节点不允许连 / 节点不存在。 */
    connectNodes?: (fromNodeId: string, toNodeId: string) => boolean;
    /** 批量连线：一次落盘。多条资产连线时优先用这个。 */
    connectNodesBatch?: (edges: Array<{ fromNodeId: string; toNodeId: string }>) => number;
    /**
     * 把本轮已写入 nodesRef/connectionsRef 的画布变更立刻刷进 React state。
     * 批量建节点后、触发生成前调用，避免逐节点 setState，并对齐脚本生成器「一次落盘」。
     */
    flushCanvasMutations?: () => void;
};

const chatText = (key: string, options?: Record<string, unknown>) => i18n.t(`canvas.chat.${key}`, options);

/** Default skill ids enabled on new chat nodes (and when metadata.chatSkillIds is unset). */
export const DEFAULT_CHAT_SKILL_IDS = ["canvas"] as const;

export function resolveChatSkillIds(skillIds: string[] | undefined | null): string[] {
    return skillIds ?? [...DEFAULT_CHAT_SKILL_IDS];
}

const BUILTIN_CHAT_SKILLS: ChatSkillDefinition[] = [
    {
        id: "canvas",
        source: "builtin",
        nameKey: "skillCanvas",
        descriptionKey: "skillCanvasDesc",
        tools: [
            {
                type: "function",
                function: {
                    name: "list_canvas_nodes",
                    description: "List nodes on the current canvas. Optionally filter by type (image, text, video, audio, chat, group, etc.).",
                    parameters: {
                        type: "object",
                        properties: {
                            type: { type: "string", description: "Optional node type filter" },
                            limit: { type: "number", description: "Max nodes to return (default 40)" },
                        },
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "read_node",
                    description: "Read a canvas node's title, type, status, and text/prompt content by node id.",
                    parameters: {
                        type: "object",
                        properties: {
                            node_id: { type: "string", description: "Canvas node id" },
                        },
                        required: ["node_id"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "search_canvas",
                    description: "Search canvas nodes by title, prompt, or text content.",
                    parameters: {
                        type: "object",
                        properties: {
                            query: { type: "string", description: "Search keyword" },
                            limit: { type: "number", description: "Max matches (default 20)" },
                        },
                        required: ["query"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "get_chat_connections",
                    description:
                        "List nodes connected to the current chat node (upstream/downstream) plus mentions: {label, node_id} for @图片N / 视频N. When the user cites a label, use that node_id only.",
                    parameters: {
                        type: "object",
                        properties: {},
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "update_node_prompt",
                    description:
                        "Write text into a canvas node's prompt/input box (video, image, audio, config composer) or text-node body. For a SINGLE node revision you may update here then generate_node — or pass prompt directly to generate_node. When revising MULTIPLE shots/images, do NOT call this repeatedly; put every revised prompt into generate_nodes in one call instead.",
                    parameters: {
                        type: "object",
                        properties: {
                            node_id: { type: "string", description: "Target canvas node id" },
                            prompt: { type: "string", description: "Full prompt/text to write into the node" },
                            mode: {
                                type: "string",
                                description: "replace (default) or append to existing text",
                                enum: ["replace", "append"],
                            },
                        },
                        required: ["node_id", "prompt"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "connect_nodes",
                    description:
                        "Connect one node's output into another node's input (from → to). For MULTIPLE links prefer connect_nodes_batch. Use after create_* when you need wiring beyond the default chat link.",
                    parameters: {
                        type: "object",
                        properties: {
                            from_node_id: { type: "string", description: "Upstream node id" },
                            to_node_id: { type: "string", description: "Downstream node id" },
                        },
                        required: ["from_node_id", "to_node_id"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "connect_nodes_batch",
                    description:
                        "PREFERRED for multiple wirings. Connect many from→to pairs in one call (one canvas flush). Use when linking several assets/images/videos at once.",
                    parameters: {
                        type: "object",
                        properties: {
                            edges: {
                                type: "array",
                                description: "Connection pairs",
                                items: {
                                    type: "object",
                                    properties: {
                                        from_node_id: { type: "string" },
                                        to_node_id: { type: "string" },
                                    },
                                    required: ["from_node_id", "to_node_id"],
                                    additionalProperties: false,
                                },
                            },
                        },
                        required: ["edges"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "create_image_nodes",
                    description:
                        "PREFERRED for multiple images. TWO intents: (A) only create nodes + write prompts → generate=false (default), returns immediately; (B) also generate images → generate=true: create ALL nodes first, then run generate on those nodes in parallel and wait until finished. Layout: col1 assets, col2 keyframes. Set asset_role; keyframes need image_kind=keyframe + shot_no. Never pass chat/text model as model.",
                    parameters: {
                        type: "object",
                        properties: {
                            generate: {
                                type: "boolean",
                                description: "false (default)=only create nodes + write prompts. true=after create, run image generation on those nodes and wait for results. Use true only when user explicitly asks to 生成/出图.",
                            },
                            images: {
                                type: "array",
                                description: "One entry per image to create together",
                                items: {
                                    type: "object",
                                    properties: {
                                        prompt: { type: "string", description: "Image generation prompt" },
                                        title: { type: "string", description: "Node title (include 镜头N关键帧 when it is a shot keyframe)" },
                                        asset_role: {
                                            type: "string",
                                            enum: ["character", "scene", "prop"],
                                            description: "Asset kind → column1 + size hard rule (character 9:16, scene/prop 16:9).",
                                        },
                                        image_kind: {
                                            type: "string",
                                            enum: ["asset", "keyframe"],
                                            description: "Layout column. asset→col1; keyframe→col2. Omit to infer from asset_role/title.",
                                        },
                                        shot_no: {
                                            type: "integer",
                                            description: "Shot number for keyframes (and later matching videos). Required for keyframe shots when possible.",
                                        },
                                        size: {
                                            type: "string",
                                            description: "Only for non-asset images. Character/scene/prop sizes are forced (9:16 / 16:9) and ignore this field.",
                                        },
                                        model: { type: "string", description: "Optional IMAGE model id only when the user names one" },
                                        reference_node_ids: {
                                            type: "array",
                                            items: { type: "string" },
                                            description: "Optional upstream image node ids to use as references",
                                        },
                                    },
                                    required: ["prompt"],
                                    additionalProperties: false,
                                },
                            },
                        },
                        required: ["images"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "create_image_node",
                    description:
                        "ONLY for a SINGLE image. Prefer create_image_nodes for batches. generate=false (default): create+write prompt only. generate=true: create node then generate on it and wait. Set asset_role / image_kind+shot_no as needed. Never pass chat/text model as model.",
                    parameters: {
                        type: "object",
                        properties: {
                            generate: {
                                type: "boolean",
                                description: "false (default)=create+write prompt only. true=also generate on this node and wait. true only when user asks to 生成/出图.",
                            },
                            prompt: { type: "string", description: "Image generation prompt" },
                            title: { type: "string", description: "Node title" },
                            asset_role: {
                                type: "string",
                                enum: ["character", "scene", "prop"],
                                description: "Asset kind → column1 + size hard rule.",
                            },
                            image_kind: {
                                type: "string",
                                enum: ["asset", "keyframe"],
                                description: "Layout column. asset→col1; keyframe→col2.",
                            },
                            shot_no: {
                                type: "integer",
                                description: "Shot number for keyframes (matched by later videos).",
                            },
                            size: {
                                type: "string",
                                description: "Only for non-asset images. Character/scene/prop sizes are forced and ignore this field.",
                            },
                            model: { type: "string", description: "Optional IMAGE model id only when the user names one; omit to use the canvas gear / preference. Never the chat/text model." },
                            reference_node_ids: {
                                type: "array",
                                items: { type: "string" },
                                description: "Optional upstream image node ids to use as references",
                            },
                        },
                        required: ["prompt"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "create_video_nodes",
                    description:
                        "PREFERRED for multiple videos. When laying out a script, group multiple consecutive shots into each video node so the combined duration is about 40 or 45 seconds (prefer 45; use about 40 when source durations fit better). Never create one video node per shot or split one shot into its own node. Each prompt must cover every shot in that group. Match each shot's asset images and audio by exact canvas node names and script order; include all matching node ids in reference_node_ids so they connect to the video node. Set seconds to 40 or 45 for each grouped video. TWO intents: (A) create nodes + prompts → generate=false (default); (B) also generate → generate=true: create ALL nodes first, then generate in parallel and wait. Never generate without visible nodes. Layout col3. Aspect/resolution from Canvas gear only.",
                    parameters: {
                        type: "object",
                        properties: {
                            generate: {
                                type: "boolean",
                                description: "false (default)=only create video nodes + write prompts. true=after nodes exist, run video generation on them and wait. Use true only when user explicitly asks to 生成/出片/生成视频.",
                            },
                            videos: {
                                type: "array",
                                description: "One entry per video to create together",
                                items: {
                                    type: "object",
                                    properties: {
                                        prompt: { type: "string", description: "Video generation prompt" },
                                        title: { type: "string", description: "Node title (include 镜头N when possible)" },
                                        shot_no: {
                                            type: "integer",
                                            description: "Shot number — places this video beside the matching keyframe in column2.",
                                        },
                                        model: { type: "string", description: "Optional VIDEO model / workflow id only when the user names one" },
                                        seconds: { type: "string", description: "Duration in seconds. For a script video chain / 铺视频链路 use 45 (or 40 when the grouped shots fit better); otherwise e.g. 5 / 10 / 15" },
                                        reference_node_ids: {
                                            type: "array",
                                            items: { type: "string" },
                                            description: "Optional upstream image/audio node ids as references",
                                        },
                                    },
                                    required: ["prompt"],
                                    additionalProperties: false,
                                },
                            },
                        },
                        required: ["videos"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "create_video_node",
                    description:
                        "ONLY for a SINGLE video. Prefer create_video_nodes for batches. generate=false (default): create+write prompt only. generate=true: create the video node then generate on it and wait. Aspect/resolution from Canvas gear only. If the user asks to lay out a script video chain / 铺视频链路, do not call this once per shot; use create_video_nodes and group consecutive shots into about 40- or 45-second videos.",
                    parameters: {
                        type: "object",
                        properties: {
                            generate: {
                                type: "boolean",
                                description: "false (default)=create+write prompt only. true=also generate on this node and wait. true only when user asks to 生成/出片.",
                            },
                            prompt: { type: "string", description: "Video generation prompt" },
                            title: { type: "string", description: "Node title" },
                            shot_no: {
                                type: "integer",
                                description: "Shot number — places this video beside the matching keyframe.",
                            },
                            model: { type: "string", description: "Optional VIDEO model / workflow id only when the user names one; omit to use the canvas gear / preference. Never the chat/text model." },
                            seconds: { type: "string", description: "Duration in seconds. For a script video chain / 铺视频链路 use 45 (or 40 when the grouped shots fit better); otherwise e.g. 5 / 10 / 15" },
                            reference_node_ids: {
                                type: "array",
                                items: { type: "string" },
                                description: "Optional upstream image/audio node ids as references",
                            },
                        },
                        required: ["prompt"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "create_video_merge_node",
                    description:
                        "Create a video-merge (timeline) node and feed shot videos into it. Use when the user asks to 创建视频合并 / merge these shots. Pass video_node_ids in timeline order when known; omit to auto-collect video nodes linked to this chat (by shot_no). Does NOT generate or re-encode — only creates the merge node and wires clips.",
                    parameters: {
                        type: "object",
                        properties: {
                            video_node_ids: {
                                type: "array",
                                items: { type: "string" },
                                description: "Video / MochiAni node ids to put on the timeline, in order. Omit to auto-pick chat-related shot videos.",
                            },
                            title: { type: "string", description: "Optional merge node title" },
                        },
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "generate_nodes",
                    description:
                        "PREFERRED when revising/regenerating MULTIPLE existing image/video nodes. ONE call: write all prompts first, then run generation on those nodes in parallel and wait until finished. NEVER loop generate_node one-by-one. Single node only → generate_node. If the user @图片N / cites one mention label, include ONLY that mention's node_id — do not regenerate every upstream image.",
                    parameters: {
                        type: "object",
                        properties: {
                            nodes: {
                                type: "array",
                                description: "All nodes to revise/regenerate together",
                                items: {
                                    type: "object",
                                    properties: {
                                        node_id: { type: "string", description: "Image or video node id" },
                                        mode: {
                                            type: "string",
                                            enum: ["image", "video"],
                                            description: "Override generation mode; default from node type",
                                        },
                                        prompt: {
                                            type: "string",
                                            description: "Full revised prompt for this node (recommended on feedback). Written before generate.",
                                        },
                                    },
                                    required: ["node_id"],
                                    additionalProperties: false,
                                },
                            },
                        },
                        required: ["nodes"],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: "function",
                function: {
                    name: "generate_node",
                    description:
                        "ONLY for a SINGLE existing image/video node (re)generate and wait until finished. Multi-node → generate_nodes. Resolve @图片N via get_chat_connections.mentions → node_id. Media embeds in the assistant bubble when done.",
                    parameters: {
                        type: "object",
                        properties: {
                            node_id: { type: "string", description: "Image or video node id" },
                            mode: {
                                type: "string",
                                enum: ["image", "video"],
                                description: "Override generation mode; default from node type",
                            },
                            prompt: {
                                type: "string",
                                description: "Optional prompt override for this run; otherwise uses the node's current prompt",
                            },
                        },
                        required: ["node_id"],
                        additionalProperties: false,
                    },
                },
            },
        ],
    },
    {
        id: "utils",
        source: "builtin",
        nameKey: "skillUtils",
        descriptionKey: "skillUtilsDesc",
        tools: [
            {
                type: "function",
                function: {
                    name: "get_current_time",
                    description: "Return the current local date-time and timezone.",
                    parameters: {
                        type: "object",
                        properties: {},
                        additionalProperties: false,
                    },
                },
            },
        ],
    },
];

/** @deprecated use listChatSkills(); kept for callers expecting a constant array of builtins */
export const CHAT_SKILLS = BUILTIN_CHAT_SKILLS;

function localPackToDefinition(pack: LocalSkillPack): ChatSkillDefinition {
    const displayName = localSkillPackDisplayName(pack);
    return {
        id: pack.id,
        source: "local",
        kind: pack.kind === "doc" ? "doc" : "pack",
        name: pack.name,
        alias: pack.alias,
        description: pack.description,
        systemHint: pack.systemHint,
        removable: true,
        tools: pack.tools.map((tool) => ({
            type: "function" as const,
            function: {
                name: namespacedToolName(pack.id, tool.name),
                description: `[${displayName}] ${tool.description}`,
                parameters: tool.parameters || { type: "object", properties: {}, additionalProperties: false },
            },
        })),
    };
}

export function listChatSkills(): ChatSkillDefinition[] {
    const store = useChatSkillPacksStore.getState();
    return orderChatSkillsById([...BUILTIN_CHAT_SKILLS, ...store.packs.map(localPackToDefinition)], store.skillOrder);
}

/**
 * 按用户拖出来的顺序排；没登记的 id 保持原有相对顺序排在最后。
 * `Array#sort` 在现代 V8 里是稳定的，所以「没登记」那批不会被打乱。
 */
export function orderChatSkillsById<T extends { id: string }>(items: readonly T[], order: readonly string[] | null | undefined): T[] {
    const rank = new Map<string, number>();
    for (const raw of order || []) {
        const id = String(raw || "").trim();
        if (!id || rank.has(id)) continue;
        rank.set(id, rank.size);
    }
    if (!rank.size) return [...items];
    return [...items].sort((a, b) => {
        const ra = rank.get(a.id);
        const rb = rank.get(b.id);
        if (ra === undefined && rb === undefined) return 0;
        if (ra === undefined) return 1;
        if (rb === undefined) return -1;
        return ra - rb;
    });
}

/** 当前保存的顺序（内置 + 本地混排）。 */
export function listChatSkillOrder(): string[] {
    return useChatSkillPacksStore.getState().skillOrder || [];
}

/** 当前被隐藏的技能 id（内置 + 本地都按 id 记）。 */
export function listHiddenChatSkillIds(): string[] {
    return useChatSkillPacksStore.getState().hiddenSkillIds || [];
}

export function isChatSkillHidden(skillId: string): boolean {
    return listHiddenChatSkillIds().includes(skillId);
}

/**
 * 配置导出 / 备份用的「技能清单」条目：内置技能也在里面。
 *
 * 只导出 `skillOrder` + `hiddenSkillIds` 两个 id 数组是不够的 —— 这两个数组是**增量**记录：
 * 用户没拖动过就是空数组，新装的技能也不会进排序。文件到了另一台机器上就变成
 * 「顺序没继承、有些技能像消失了」。所以额外把「当前这一版完整列表」拍成快照，
 * 每项带 name / alias / kind / hidden / order，人打开 JSON 也看得懂。
 */
export type ExportedChatSkill = {
    id: string;
    name: string;
    source: "builtin" | "local";
    /** 本地技能：按工具包还是纯文档；内置技能没有这个字段 */
    kind?: "pack" | "doc";
    /** 用户备注名（仅本地技能） */
    alias?: string;
    hidden: boolean;
    /** 列表里的位置（0 起），与 AI 对话窗口里看到的顺序一致 */
    order: number;
};

/** 当前技能列表快照：顺序 = `listChatSkills()`，也就是 AI 对话窗口里渲染的那一版。 */
export function buildChatSkillManifest(): ExportedChatSkill[] {
    const hiddenIds = new Set(listHiddenChatSkillIds());
    return listChatSkills().map((skill, index) => {
        const alias = String(skill.alias || "").trim();
        return {
            id: skill.id,
            name: getChatSkillDisplayName(skill),
            source: skill.source,
            ...(skill.kind ? { kind: skill.kind } : {}),
            ...(alias ? { alias } : {}),
            hidden: hiddenIds.has(skill.id),
            order: index,
        };
    });
}

/** 导出 / 备份三件套：清单 + **完整**排序 id + 完整隐藏 id。 */
export function buildChatSkillSnapshot(): { skills: ExportedChatSkill[]; order: string[]; hiddenIds: string[] } {
    const skills = buildChatSkillManifest();
    return {
        skills,
        // 写成全量而不是只写用户拖过的那几个：半截排序到另一台机器上会把没登记的技能甩到末尾。
        order: skills.map((skill) => skill.id),
        hiddenIds: skills.filter((skill) => skill.hidden).map((skill) => skill.id),
    };
}

/** 导入侧的清单归一化：只收对象 + 字符串 id，按 order 稳定排序，重排 0…N-1。 */
export function normalizeExportedChatSkills(value: unknown): ExportedChatSkill[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const entries: ExportedChatSkill[] = [];
    for (const raw of value) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Record<string, unknown>;
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const alias = typeof item.alias === "string" ? item.alias.trim().slice(0, 80) : "";
        const order = Number(item.order);
        const kind = item.kind === "doc" || item.kind === "pack" ? item.kind : undefined;
        entries.push({
            id,
            name: typeof item.name === "string" ? item.name.trim().slice(0, 120) || id : id,
            source: item.source === "local" ? "local" : "builtin",
            ...(kind ? { kind } : {}),
            ...(alias ? { alias } : {}),
            hidden: item.hidden === true,
            order: Number.isFinite(order) ? order : entries.length,
        });
    }
    return entries
        .map((entry, index) => ({ entry, index }))
        .sort((a, b) => a.entry.order - b.entry.order || a.index - b.index)
        .map(({ entry }, index) => ({ ...entry, order: index }));
}

/**
 * 把两段排序拼成一段：先按 primary，再把 tail 里没出现过的 id 补在后面。
 * 用途是兼容「上一版只导出了半截排序」的文件 —— 不补的话这些技能会掉到最后。
 */
export function mergeChatSkillOrder(primary: readonly unknown[], tail: readonly unknown[]): string[] {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const raw of [...primary, ...tail]) {
        const id = typeof raw === "string" ? raw.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
    }
    return ids;
}

/**
 * 配置 / 备份导入时还原技能视图（排序 + 显示隐藏）。
 *
 * 取值优先级：`chatSkillOrder` / `chatSkillHiddenIds` 两个显式字段 → 退回技能清单快照。
 * 只有两处都没有（旧版文件）时才返回空对象，让调用方保留本地设置、一个字节都不动。
 */
export function resolveImportedChatSkillView(payload?: {
    chatSkills?: unknown;
    chatSkillOrder?: unknown;
    chatSkillHiddenIds?: unknown;
}): { order?: string[]; hiddenIds?: string[]; skillCount: number } {
    const manifest = normalizeExportedChatSkills(payload?.chatSkills);
    const manifestOrder = manifest.map((skill) => skill.id);
    const orderField = Array.isArray(payload?.chatSkillOrder) ? (payload?.chatSkillOrder as unknown[]) : null;
    const hiddenField = Array.isArray(payload?.chatSkillHiddenIds) ? (payload?.chatSkillHiddenIds as unknown[]) : null;
    const order = orderField ? mergeChatSkillOrder(orderField, manifestOrder) : manifestOrder;
    // 隐式字段是「完整集合」，显式字段给了就以它为准（文件里两个字段本来就同源）。
    const hiddenIds = hiddenField !== null ? mergeChatSkillOrder(hiddenField, []) : manifest.filter((skill) => skill.hidden).map((skill) => skill.id);
    const hasOrder = order.length > 0 || orderField !== null;
    const hasHidden = hiddenField !== null || manifest.length > 0;
    return {
        ...(hasOrder ? { order } : {}),
        ...(hasHidden ? { hiddenIds } : {}),
        skillCount: manifest.length,
    };
}

/**
 * 按「词库」那套口径把技能分成可见 / 已隐藏两组。
 *
 * 关键一条：**已经在本节点勾选的技能，即使被隐藏也留在可见组**。否则用户勾过它、
 * 列表里却看不见，既无法取消也搞不懂那些工具为什么还在，只能靠数字 3 对不上来猜。
 */
export function splitChatSkillsByVisibility(skills: ChatSkillDefinition[], enabledSkillIds: readonly string[] = []) {
    const hiddenIds = new Set(listHiddenChatSkillIds());
    const activeIds = new Set(enabledSkillIds);
    const visible: ChatSkillDefinition[] = [];
    const hidden: ChatSkillDefinition[] = [];
    for (const skill of skills) {
        if (!hiddenIds.has(skill.id)) {
            visible.push(skill);
            continue;
        }
        hidden.push(skill);
        if (activeIds.has(skill.id)) visible.push(skill);
    }
    return { visible, hidden };
}

export function resolveChatSkillTools(skillIds: string[] | undefined): ChatSkillTool[] {
    const selected = new Set(resolveChatSkillIds(skillIds));
    return listChatSkills()
        .filter((skill) => selected.has(skill.id))
        .flatMap((skill) => skill.tools);
}

/**
 * 技能 → system 提示词。
 *
 * 三块内容各自可选，**不能再用「没有工具就整段丢掉」这个判断**：
 * 文档技能（SKILL.md 导入）天生没有工具，它全部的价值就是这段正文，
 * 一旦被 `!tools.length` 挡掉，用户装了技能却毫无反应。
 */
export function chatSkillsSystemHint(skillIds: string[] | undefined) {
    const selected = new Set(resolveChatSkillIds(skillIds));
    const skills = listChatSkills().filter((skill) => selected.has(skill.id));
    const tools = skills.flatMap((skill) => skill.tools);
    const hints = skills.filter((skill) => skill.source === "local" && skill.systemHint);
    if (!tools.length && !hints.length) return "";

    const blocks: string[] = [];
    if (tools.length) {
        blocks.push(chatText("skillsSystemHint", { tools: tools.map((tool) => tool.function.name).join(", ") }));
    }
    if (hints.length) {
        // 工具包只有一句补充说明，压成一行；文档技能是整篇规程，单独起块。
        const packLines = hints.filter((skill) => skill.kind !== "doc").map((skill) => `- ${skill.name || skill.id}: ${skill.systemHint}`);
        const docBlocks = hints.filter((skill) => skill.kind === "doc").map((skill) => `### 技能 · ${skill.name || skill.id}\n${skill.systemHint}`);
        const body = [...(packLines.length ? [packLines.join("\n")] : []), ...docBlocks].join("\n\n");
        blocks.push(`${chatText("skillsLocalPackHints")}\n${body}`);
    }
    return blocks.join("\n\n");
}

export function getChatSkillDisplayName(skill: ChatSkillDefinition) {
    const alias = String(skill.alias || "").trim();
    if (alias) return alias;
    if (skill.name) return skill.name;
    if (skill.nameKey) return chatText(skill.nameKey);
    return skill.id;
}

/** 列表副标题：截断描述，避免长文档把选项撑爆。 */
export function getChatSkillListHint(skill: ChatSkillDefinition, maxChars = 36) {
    const raw = getChatSkillDisplayDescription(skill).replace(/\s+/g, " ").trim();
    if (!raw) return "";
    if (raw.length <= maxChars) return raw;
    return `${raw.slice(0, maxChars)}…`;
}

export function getChatSkillDisplayDescription(skill: ChatSkillDefinition) {
    if (skill.description) return skill.description;
    if (skill.descriptionKey) return chatText(skill.descriptionKey);
    return "";
}

export async function executeChatSkillTool(
    name: string,
    args: Record<string, unknown>,
    context: ChatSkillCanvasContext,
): Promise<string> {
    try {
        const builtinResult = await executeBuiltinTool(name, args, context);
        if (builtinResult !== null) return builtinResult;

        const localResult = await executeLocalPackTool(name, args, context);
        if (localResult !== null) return localResult;

        return jsonResult({ error: chatText("skillsUnknownTool", { name }) });
    } catch (error) {
        return jsonResult({ error: error instanceof Error ? error.message : String(error) });
    }
}

async function executeBuiltinTool(name: string, args: Record<string, unknown>, context: ChatSkillCanvasContext): Promise<string | null> {
    switch (name) {
        case "list_canvas_nodes":
            return jsonResult(listCanvasNodes(context, args));
        case "read_node":
            return jsonResult(readNode(context, String(args.node_id || "")));
        case "search_canvas":
            return jsonResult(searchCanvas(context, String(args.query || ""), Number(args.limit)));
        case "get_chat_connections":
            return jsonResult(getChatConnections(context));
        case "update_node_prompt":
            return jsonResult(updateNodePrompt(context, String(args.node_id || ""), String(args.prompt ?? ""), String(args.mode || "replace")));
        case "create_text_node":
            return jsonResult(createTextNode(context, args));
        case "connect_nodes":
            return jsonResult(connectNodes(context, String(args.from_node_id || ""), String(args.to_node_id || "")));
        case "connect_nodes_batch":
            return jsonResult(connectNodesBatch(context, args));
        case "create_image_nodes":
            return jsonResult(await createImageNodes(context, args));
        case "create_image_node":
            return jsonResult(await createImageNode(context, args));
        case "create_video_nodes":
            return jsonResult(await createVideoNodes(context, args));
        case "create_video_node":
            return jsonResult(await createVideoNode(context, args));
        case "create_video_merge_node":
            return jsonResult(createVideoMergeNode(context, args));
        case "generate_nodes":
            return jsonResult(await generateNodes(context, args));
        case "generate_node":
            return jsonResult(await generateNode(context, args));
        case "get_current_time":
            return jsonResult({
                iso: new Date().toISOString(),
                local: new Date().toLocaleString(),
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            });
        default:
            return null;
    }
}

async function executeLocalPackTool(name: string, args: Record<string, unknown>, context: ChatSkillCanvasContext): Promise<string | null> {
    const parsed = parseNamespacedToolName(name);
    if (!parsed) return null;
    const pack = findPackByNamespacedId(useChatSkillPacksStore.getState().packs, parsed.packId);
    if (!pack) return jsonResult({ error: chatText("skillsPackNotFound", { id: parsed.packId }) });
    const tool = pack.tools.find((item) => sanitizeToolMatch(item.name) === parsed.toolName);
    if (!tool) return jsonResult({ error: chatText("skillsUnknownTool", { name }) });

    const action = tool.action;
    if (action.type === "template") {
        return jsonResult({
            ok: true,
            packId: pack.id,
            tool: tool.name,
            text: renderSkillTemplate(action.template, args),
        });
    }
    if (action.type === "static") {
        return jsonResult({ ok: true, packId: pack.id, tool: tool.name, result: action.result });
    }
    if (action.type === "return_args") {
        return jsonResult({ ok: true, packId: pack.id, tool: tool.name, args });
    }
    if (action.type === "builtin") {
        const mapped = mapBuiltinArgs(args, action.argMap);
        const result = await executeBuiltinTool(action.builtin, mapped, context);
        if (result === null) return jsonResult({ error: chatText("skillsUnknownTool", { name: action.builtin }) });
        return result;
    }
    return jsonResult({ error: chatText("skillsUnknownTool", { name }) });
}

function jsonResult(value: unknown) {
    return JSON.stringify(value, null, 2);
}

function listCanvasNodes(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    const typeFilter = String(args.type || "")
        .trim()
        .toLowerCase();
    const limit = clampLimit(args.limit, 40);
    const nodes = context.nodes
        .filter((node) => !typeFilter || String(node.type).toLowerCase() === typeFilter)
        .slice(0, limit)
        .map((node) => summarizeNode(node, false));
    return { count: nodes.length, nodes };
}

function readNode(context: ChatSkillCanvasContext, nodeId: string) {
    const node = context.nodes.find((item) => item.id === nodeId);
    if (!node) return { error: chatText("skillsNodeNotFound", { id: nodeId }) };
    return summarizeNode(node, true);
}

function searchCanvas(context: ChatSkillCanvasContext, query: string, limitArg: number) {
    const needle = query.trim().toLowerCase();
    if (!needle) return { count: 0, nodes: [] };
    const limit = clampLimit(limitArg, 20);
    const nodes = context.nodes
        .filter((node) => {
            const haystack = [node.title, node.metadata?.content, node.metadata?.prompt, node.metadata?.composerContent]
                .filter(Boolean)
                .join("\n")
                .toLowerCase();
            return haystack.includes(needle);
        })
        .slice(0, limit)
        .map((node) => summarizeNode(node, false));
    return { count: nodes.length, query, nodes };
}

function getChatConnections(context: ChatSkillCanvasContext) {
    const chatId = context.chatNodeId;
    const chatNode = context.nodes.find((node) => node.id === chatId);
    const upstreamIds = context.connections.filter((item) => item.toNodeId === chatId).map((item) => item.fromNodeId);
    const downstreamIds = context.connections.filter((item) => item.fromNodeId === chatId).map((item) => item.toNodeId);
    const byId = new Map(context.nodes.map((node) => [node.id, node]));
    const mentions = chatNode
        ? buildNodeMentionReferences(chatNode, context.nodes, context.connections)
              .filter((reference) => reference.active && reference.nodeId !== chatId)
              .map((reference) => ({
                  label: reference.label,
                  node_id: reference.nodeId,
                  kind: reference.kind,
                  title: reference.title,
              }))
        : [];
    return {
        chatNodeId: chatId,
        upstream: upstreamIds.map((id) => summarizeNode(byId.get(id), false)).filter(Boolean),
        downstream: downstreamIds.map((id) => summarizeNode(byId.get(id), false)).filter(Boolean),
        /** 与对话输入框 @图片N 同编号：用户点名某标签时，generate_node(s) 只能动对应 node_id。 */
        mentions,
        mention_rule:
            "If the user cites 图片N / @图片N / 视频N, ONLY regenerate or edit that mention's node_id. Never batch-generate all upstream images unless the user explicitly asks for every linked image.",
    };
}

function updateNodePrompt(context: ChatSkillCanvasContext, nodeId: string, prompt: string, modeRaw: string) {
    if (!context.updateNodeMetadata) {
        return { error: chatText("skillsWriteUnavailable") };
    }
    const node = context.nodes.find((item) => item.id === nodeId);
    if (!node) return { error: chatText("skillsNodeNotFound", { id: nodeId }) };
    if (node.type === CanvasNodeType.Chat || node.type === CanvasNodeType.Group) {
        return { error: chatText("skillsWriteUnsupportedType", { type: node.type }) };
    }

    const mode = modeRaw.trim().toLowerCase() === "append" ? "append" : "replace";
    const existing =
        node.type === CanvasNodeType.Text
            ? node.metadata?.content || node.metadata?.prompt || node.metadata?.composerContent || ""
            : node.metadata?.composerContent || node.metadata?.prompt || node.metadata?.content || "";
    const nextText = mode === "append" ? `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}${prompt}` : prompt;
    const stamp = Date.now();

    if (node.type === CanvasNodeType.Text) {
        context.updateNodeMetadata(nodeId, {
            content: nextText,
            prompt: nextText,
            composerContent: nextText,
            promptSyncAt: stamp,
        });
    } else {
        context.updateNodeMetadata(nodeId, {
            prompt: nextText,
            composerContent: nextText,
            promptSyncAt: stamp,
        });
    }

    context.selectNode?.(nodeId);

    return {
        ok: true,
        node_id: nodeId,
        type: node.type,
        title: node.title,
        mode,
        promptLength: nextText.length,
        promptPreview: nextText.slice(0, 240),
    };
}

/**
 * 对话窗口不再落文本节点：普通回复留在聊天气泡里；
 * 只有生图 / 生视频才建新节点。自定义技能若仍声明此工具，这里统一拒绝。
 */
function createTextNode(_context: ChatSkillCanvasContext, _args: Record<string, unknown>) {
    return { error: chatText("skillsTextNodeDisabled") };
}

function connectNodes(context: ChatSkillCanvasContext, fromNodeId: string, toNodeId: string) {
    if (!context.connectNodes) return { error: chatText("skillsWriteUnavailable") };
    if (!fromNodeId || !toNodeId) return { error: chatText("skillsConnectFailed", { from: fromNodeId || "?", to: toNodeId || "?" }) };
    const ok = context.connectNodes(fromNodeId, toNodeId);
    // 不在这里强制 flush：同轮并行多条 connect_nodes 靠 microtask 合并成一次 setConnections。
    return ok
        ? { ok: true, from: fromNodeId, to: toNodeId }
        : { error: chatText("skillsConnectFailed", { from: fromNodeId, to: toNodeId }) };
}

function connectNodesBatch(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    const raw = args.edges;
    const edges = Array.isArray(raw)
        ? raw
              .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
              .map((item) => ({
                  fromNodeId: String(item.from_node_id || "").trim(),
                  toNodeId: String(item.to_node_id || "").trim(),
              }))
              .filter((item) => item.fromNodeId && item.toNodeId)
        : [];
    if (!edges.length) return { error: chatText("skillsConnectFailed", { from: "?", to: "?" }) };
    if (context.connectNodesBatch) {
        const added = context.connectNodesBatch(edges);
        return { ok: true, count: edges.length, added, edges };
    }
    if (!context.connectNodes) return { error: chatText("skillsWriteUnavailable") };
    let okCount = 0;
    for (const edge of edges) {
        if (context.connectNodes(edge.fromNodeId, edge.toNodeId)) okCount += 1;
    }
    context.flushCanvasMutations?.();
    return { ok: true, count: edges.length, added: okCount, edges };
}

function readReferenceNodeIds(args: Record<string, unknown>) {
    const raw = args.reference_node_ids;
    if (!Array.isArray(raw)) return [] as string[];
    return raw.map((item) => String(item || "").trim()).filter(Boolean);
}

function readShotNo(args: Record<string, unknown>): number | undefined {
    const raw = args.shot_no ?? args.shotNo;
    const value = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return Math.floor(value);
}

function readImageBatchItems(args: Record<string, unknown>) {
    const raw = args.images;
    if (!Array.isArray(raw)) return [] as Record<string, unknown>[];
    return raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

function readVideoBatchItems(args: Record<string, unknown>) {
    const raw = args.videos;
    if (!Array.isArray(raw)) return [] as Record<string, unknown>[];
    return raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

/**
 * 两种意图必须分开：
 * - 创建节点 + 写提示词 → generate=false（默认）
 * - 创建节点 + 写提示词 + 生成 → generate=true（先建可见节点，再在节点上跑并等待）
 */
function readWantGenerate(args: Record<string, unknown>, fallback = false): boolean {
    if (!("generate" in args)) return fallback;
    const raw = args.generate;
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "number") return raw !== 0;
    const text = String(raw ?? "").trim().toLowerCase();
    if (!text) return fallback;
    if (["false", "0", "no", "off"].includes(text)) return false;
    if (["true", "1", "yes", "on"].includes(text)) return true;
    return fallback;
}

/**
 * 多张图：一次建齐节点写词；仅当 generate=true 时在这些节点上并行生成并等待。
 */
async function createImageNodes(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.createImageNode && !context.createImageNodesBatch) return { error: chatText("skillsWriteUnavailable") };
    const items = readImageBatchItems(args);
    if (!items.length) return { error: chatText("skillsEmptyPrompt") };
    const wantGenerate = readWantGenerate(args, false);
    const prepared = items
        .map((item) => {
            const prompt = String(item.prompt ?? "").trim();
            if (!prompt) return null;
            return {
                title: String(item.title ?? "").trim() || undefined,
                prompt,
                size: String(item.size ?? "").trim() || undefined,
                model: String(item.model ?? "").trim() || undefined,
                assetRole: String(item.asset_role ?? "").trim() || undefined,
                imageKind: String(item.image_kind ?? "").trim() || undefined,
                shotNo: readShotNo(item),
                referenceNodeIds: readReferenceNodeIds(item),
            };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (!prepared.length) return { error: chatText("skillsEmptyPrompt") };
    const created: { nodeId: string; prompt: string; title?: string }[] = [];
    if (context.createImageNodesBatch) {
        // 真批量：一次落盘，对齐脚本生成器。
        const nodeIds = context.createImageNodesBatch(prepared);
        nodeIds.forEach((nodeId, index) => {
            const item = prepared[index];
            if (!nodeId || !item) return;
            created.push({ nodeId, prompt: item.prompt, title: item.title });
        });
    } else {
        for (const item of prepared) {
            const nodeId = context.createImageNode!(item);
            if (!nodeId) continue;
            created.push({ nodeId, prompt: item.prompt, title: item.title });
        }
        context.flushCanvasMutations?.();
    }
    if (!created.length) return { error: chatText("skillsWriteUnavailable") };
    if (created.length === 1) context.selectNode?.(created[0].nodeId);
    const base = {
        ok: true,
        count: created.length,
        node_ids: created.map((item) => item.nodeId),
        type: CanvasNodeType.Image,
        generate_requested: wantGenerate,
    };
    if (!wantGenerate) {
        return {
            ...base,
            generates: created.map((item) => ({
                node_id: item.nodeId,
                title: item.title,
                promptPreview: item.prompt.slice(0, 240),
                generate: { ok: true, node_id: item.nodeId, status: "idle", hasMedia: false },
            })),
            next: "Intent A done: image nodes created with prompts only. Do NOT claim images finished. If user later asks to generate, call generate_nodes on these node_ids.",
        };
    }
    if (!context.generateNode) {
        return {
            ...base,
            generates: created.map((item) => ({
                ok: false,
                node_id: item.nodeId,
                error: chatText("skillsGenerateUnavailable"),
            })),
        };
    }
    // Intent B：节点已在画布上，再对这些节点并行生成并等待结束。
    const generates = await Promise.all(
        created.map(async (item) => {
            const generate = await context.generateNode!({ nodeId: item.nodeId, mode: "image", prompt: item.prompt });
            return { node_id: item.nodeId, title: item.title, promptPreview: item.prompt.slice(0, 240), generate };
        }),
    );
    return {
        ...base,
        generates,
        next: "Intent B done: all image nodes were created first, then generated on those nodes in parallel. Report status/hasMedia/embeddedInChat honestly.",
    };
}

async function createImageNode(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.createImageNode) return { error: chatText("skillsWriteUnavailable") };
    const prompt = String(args.prompt ?? "").trim();
    if (!prompt) return { error: chatText("skillsEmptyPrompt") };
    const wantGenerate = readWantGenerate(args, false);
    const nodeId = context.createImageNode({
        title: String(args.title ?? "").trim() || undefined,
        prompt,
        size: String(args.size ?? "").trim() || undefined,
        model: String(args.model ?? "").trim() || undefined,
        assetRole: String(args.asset_role ?? "").trim() || undefined,
        imageKind: String(args.image_kind ?? "").trim() || undefined,
        shotNo: readShotNo(args),
        referenceNodeIds: readReferenceNodeIds(args),
    });
    if (!nodeId) return { error: chatText("skillsWriteUnavailable") };
    // 仅生成前强制落盘；纯建节点靠 microtask 合并，避免同轮并行 create_image_node 反复 setState。
    if (wantGenerate) context.flushCanvasMutations?.();
    context.selectNode?.(nodeId);
    const base = {
        ok: true,
        node_id: nodeId,
        type: CanvasNodeType.Image,
        promptPreview: prompt.slice(0, 240),
        generate_requested: wantGenerate,
    };
    if (!wantGenerate) {
        return {
            ...base,
            generate: { ok: true, node_id: nodeId, status: "idle", hasMedia: false },
            next: "Image node created with prompt only. Prefer create_image_nodes for batches.",
        };
    }
    if (!context.generateNode) return { ...base, generate: { ok: false, error: chatText("skillsGenerateUnavailable") } };
    const generated = await context.generateNode({ nodeId, mode: "image", prompt });
    return {
        ...base,
        generate: generated,
        next: "Image node created then generated on that node. Prefer create_image_nodes for batches.",
    };
}

/** 多段视频：一次建齐写词；仅 generate=true 时在这些节点上并行生成并等待。 */
async function createVideoNodes(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.createVideoNode && !context.createVideoNodesBatch) return { error: chatText("skillsWriteUnavailable") };
    const items = readVideoBatchItems(args);
    if (!items.length) return { error: chatText("skillsEmptyPrompt") };
    const wantGenerate = readWantGenerate(args, false);
    const prepared = items
        .map((item) => {
            const prompt = String(item.prompt ?? "").trim();
            if (!prompt) return null;
            return {
                title: String(item.title ?? "").trim() || undefined,
                prompt,
                model: String(item.model ?? "").trim() || undefined,
                seconds: String(item.seconds ?? "").trim() || undefined,
                shotNo: readShotNo(item),
                referenceNodeIds: readReferenceNodeIds(item),
            };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (!prepared.length) return { error: chatText("skillsEmptyPrompt") };
    const created: { nodeId: string; prompt: string; title?: string }[] = [];
    if (context.createVideoNodesBatch) {
        const nodeIds = context.createVideoNodesBatch(prepared);
        nodeIds.forEach((nodeId, index) => {
            const item = prepared[index];
            if (!nodeId || !item) return;
            created.push({ nodeId, prompt: item.prompt, title: item.title });
        });
    } else {
        for (const item of prepared) {
            const nodeId = context.createVideoNode!(item);
            if (!nodeId) continue;
            created.push({ nodeId, prompt: item.prompt, title: item.title });
        }
        context.flushCanvasMutations?.();
    }
    if (!created.length) return { error: chatText("skillsWriteUnavailable") };
    if (created.length === 1) context.selectNode?.(created[0].nodeId);
    const base = {
        ok: true,
        count: created.length,
        node_ids: created.map((item) => item.nodeId),
        type: CanvasNodeType.Video,
        generate_requested: wantGenerate,
    };
    if (!wantGenerate) {
        return {
            ...base,
            generates: created.map((item) => ({
                node_id: item.nodeId,
                title: item.title,
                promptPreview: item.prompt.slice(0, 240),
                generate: { ok: true, node_id: item.nodeId, status: "idle", hasMedia: false },
            })),
            next: "Intent A done: video nodes created with prompts only. Reply immediately; do NOT claim clips finished. Later generate → generate_nodes on these ids.",
        };
    }
    if (!context.generateNode) {
        return {
            ...base,
            generates: created.map((item) => ({
                ok: false,
                node_id: item.nodeId,
                error: chatText("skillsGenerateUnavailable"),
            })),
        };
    }
    // Intent B：先露出节点，再在节点上并发生成并等待（不是后台偷跑）。
    const generates = await Promise.all(
        created.map(async (item) => {
            const generate = await context.generateNode!({ nodeId: item.nodeId, mode: "video", prompt: item.prompt });
            return { node_id: item.nodeId, title: item.title, promptPreview: item.prompt.slice(0, 240), generate };
        }),
    );
    return {
        ...base,
        generates,
        next: "Intent B done: all video nodes were created on canvas first, then generated on those nodes in parallel. Report status/hasMedia/embeddedInChat honestly.",
    };
}

async function createVideoNode(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.createVideoNode) return { error: chatText("skillsWriteUnavailable") };
    const prompt = String(args.prompt ?? "").trim();
    if (!prompt) return { error: chatText("skillsEmptyPrompt") };
    const wantGenerate = readWantGenerate(args, false);
    const nodeId = context.createVideoNode({
        title: String(args.title ?? "").trim() || undefined,
        prompt,
        model: String(args.model ?? "").trim() || undefined,
        seconds: String(args.seconds ?? "").trim() || undefined,
        shotNo: readShotNo(args),
        referenceNodeIds: readReferenceNodeIds(args),
    });
    if (!nodeId) return { error: chatText("skillsWriteUnavailable") };
    if (wantGenerate) context.flushCanvasMutations?.();
    context.selectNode?.(nodeId);
    const base = {
        ok: true,
        node_id: nodeId,
        type: CanvasNodeType.Video,
        promptPreview: prompt.slice(0, 240),
        generate_requested: wantGenerate,
    };
    if (!wantGenerate) {
        return {
            ...base,
            generate: { ok: true, node_id: nodeId, status: "idle", hasMedia: false },
            next: "Video node created with prompt only. Prefer create_video_nodes for batches.",
        };
    }
    if (!context.generateNode) return { ...base, generate: { ok: false, error: chatText("skillsGenerateUnavailable") } };
    const generated = await context.generateNode({ nodeId, mode: "video", prompt });
    return {
        ...base,
        generate: generated,
        next: "Video node created then generated on that node. Prefer create_video_nodes for batches.",
    };
}

function createVideoMergeNode(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.createVideoMergeNode) return { error: chatText("skillsWriteUnavailable") };
    const rawIds = args.video_node_ids;
    const videoNodeIds = Array.isArray(rawIds) ? rawIds.map((item) => String(item || "").trim()).filter(Boolean) : undefined;
    const title = String(args.title ?? "").trim() || undefined;
    const created = context.createVideoMergeNode({ title, videoNodeIds });
    if (!created) return { error: chatText("skillsWriteUnavailable") };
    context.selectNode?.(created.nodeId);
    return {
        ok: true,
        node_id: created.nodeId,
        type: CanvasNodeType.VideoMerge,
        clip_count: created.clipNodeIds.length,
        clip_node_ids: created.clipNodeIds,
        next: "Video-merge node created; listed videos are on its timeline (connected). User can export / render from the merge node. Do not call generate_node on the merge node.",
    };
}

function readGenerateBatchItems(args: Record<string, unknown>) {
    const raw = args.nodes;
    if (!Array.isArray(raw)) return [] as Record<string, unknown>[];
    return raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

/** 用户正文点名了 @图片N 时，把生成目标收窄到这些 node_id，避免一次改光全部连线图。 */
function mentionedNodeIdSet(context: ChatSkillCanvasContext): Set<string> | null {
    const chatNode = context.nodes.find((node) => node.id === context.chatNodeId);
    const text = String(context.userMessage || "").trim();
    if (!chatNode || !text) return null;
    const mentions = collectMentionedReferences(
        text,
        buildNodeMentionReferences(chatNode, context.nodes, context.connections).filter((reference) => reference.active && reference.nodeId !== context.chatNodeId),
    );
    if (!mentions.length) return null;
    return new Set(mentions.map((reference) => reference.nodeId));
}

/**
 * 多节点改词 + 重生：先写齐提示词，再在这些已有节点上并行生成并等待。
 */
async function generateNodes(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.generateNode) return { error: chatText("skillsGenerateUnavailable") };
    const items = readGenerateBatchItems(args);
    if (!items.length) return { error: chatText("skillsEmptyPrompt") };

    /**
     * 同一个 node_id 只留一个 job：模型经常在 items 里重复列同一个节点，
     * 不去重就会对**同一个资产**并发跑 2～3 次生图（用户只改一张图，画布上却出现多张）。
     * 后出现的条目覆盖前面的 —— 通常是模型最后给出的那版修订 prompt。
     */
    const jobByNodeId = new Map<string, { nodeId: string; mode?: "image" | "video"; prompt?: string }>();
    for (const item of items) {
        const nodeId = String(item.node_id || "").trim();
        if (!nodeId) continue;
        const prompt = String(item.prompt ?? "").trim() || undefined;
        if (prompt) {
            // 批量改词：先落盘，再并发生成（generate 回调也会带 prompt 兜底）。
            const written = updateNodePrompt(context, nodeId, prompt, "replace");
            const writeFailed = Boolean(written && typeof written === "object" && "error" in written && written.error);
            if (writeFailed) {
                jobByNodeId.set(nodeId, { nodeId, prompt });
                continue;
            }
        }
        const modeRaw = String(item.mode || "").trim().toLowerCase();
        const mode = modeRaw === "video" || modeRaw === "image" ? modeRaw : undefined;
        jobByNodeId.set(nodeId, { nodeId, mode, prompt });
    }
    let jobs = [...jobByNodeId.values()];
    if (!jobs.length) return { error: chatText("skillsNodeNotFound", { id: "?" }) };

    const mentionedIds = mentionedNodeIdSet(context);
    if (mentionedIds) {
        const narrowed = jobs.filter((job) => mentionedIds.has(job.nodeId));
        if (!narrowed.length) {
            return {
                error: "User cited specific @图片N / media mentions; none of the requested node_ids match. Call get_chat_connections and use mentions[].node_id.",
                mentions: [...mentionedIds],
            };
        }
        jobs = narrowed;
    }

    if (jobs.length === 1) context.selectNode?.(jobs[0].nodeId);

    const generates = await Promise.all(
        jobs.map(async (job) => {
            try {
                const generate = await context.generateNode!({ nodeId: job.nodeId, mode: job.mode, prompt: job.prompt });
                return { node_id: job.nodeId, generate };
            } catch (error) {
                return {
                    node_id: job.nodeId,
                    generate: {
                        ok: false,
                        node_id: job.nodeId,
                        status: "error",
                        error: error instanceof Error ? error.message : String(error),
                    } satisfies ChatSkillGenerateResult,
                };
            }
        }),
    );

    return {
        ok: true,
        count: generates.length,
        node_ids: generates.map((item) => item.node_id),
        generates,
        next: "Prompts written (if given); all listed nodes were regenerated on the canvas in parallel. Summarize successes/failures; do not regenerate the same set one-by-one.",
    };
}

async function generateNode(context: ChatSkillCanvasContext, args: Record<string, unknown>) {
    if (!context.generateNode) return { error: chatText("skillsGenerateUnavailable") };
    const nodeId = String(args.node_id || "").trim();
    if (!nodeId) return { error: chatText("skillsNodeNotFound", { id: nodeId || "?" }) };
    const mentionedIds = mentionedNodeIdSet(context);
    if (mentionedIds && !mentionedIds.has(nodeId)) {
        return {
            error: "User cited specific @图片N / media mentions; this node_id is not among them. Call get_chat_connections and use mentions[].node_id.",
            mentions: [...mentionedIds],
            requested: nodeId,
        };
    }
    // 不依赖可能过期的 context.nodes：刚 create 的节点只在 nodesRef 里，交给 generateNode 回调校验。
    const modeRaw = String(args.mode || "").trim().toLowerCase();
    const mode = modeRaw === "video" || modeRaw === "image" ? modeRaw : undefined;
    const prompt = String(args.prompt ?? "").trim() || undefined;
    if (prompt) updateNodePrompt(context, nodeId, prompt, "replace");
    context.selectNode?.(nodeId);
    return context.generateNode({ nodeId, mode, prompt });
}

function summarizeNode(node: CanvasNodeData | undefined, includeContent: boolean) {
    if (!node) return null;
    const text = (node.metadata?.content || node.metadata?.prompt || node.metadata?.composerContent || "").trim();
    const mediaUrl = String(node.metadata?.content || "").trim();
    return {
        id: node.id,
        type: node.type,
        title: node.title,
        status: node.metadata?.status || "idle",
        hasMedia: Boolean(mediaUrl || node.metadata?.storageKey),
        model: node.metadata?.model || undefined,
        size: node.metadata?.size || undefined,
        seconds: node.metadata?.seconds || undefined,
        errorDetails: node.metadata?.errorDetails || undefined,
        messageCount: node.metadata?.messages?.length || 0,
        ...(includeContent
            ? {
                  contentPreview: text.slice(0, 4000),
                  contentLength: text.length,
                  prompt: (node.metadata?.prompt || "").slice(0, 2000),
                  composerContent: (node.metadata?.composerContent || "").slice(0, 2000),
                  mediaUrl: mediaUrl ? mediaUrl.slice(0, 240) : "",
                  thumbnailUrl: String(node.metadata?.thumbnailContent || "").slice(0, 240),
              }
            : {
                  contentPreview: text ? text.slice(0, 160) : "",
              }),
    };
}

function clampLimit(value: unknown, fallback: number) {
    const numeric = Math.round(Number(value));
    if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
    return Math.min(100, numeric);
}

function sanitizeToolMatch(value: string) {
    return value.replace(/[^a-zA-Z0-9_]/g, "_");
}
