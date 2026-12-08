import { Suspense, lazy, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent as ReactChangeEvent, Dispatch, DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, SetStateAction } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { saveAs } from "file-saver";
import { Group, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
    isEmptyChatAnswer,
    isMidjourneyModel,
    modelSupportsNativeChatVideo,
    requestEdit,
    requestGeneration,
    requestImageQuestion,
    requestMidjourneyUpscale,
    resolveChatVideoAttachmentUrl,
    type AiTextContentPart,
    type AiTextMessage,
    type GeneratedImageResult,
} from "@/services/api/image";
import {
    chatSkillsSystemHint,
    executeChatSkillTool,
    resolveChatSkillIds,
    resolveChatSkillTools,
    type ChatSkillGenerateResult,
} from "@/lib/chat-skills";
import { buildCanvasAgentSystemPrompt, resolveCanvasAgent } from "@/constant/canvas-agents";
import { useCanvasAgentsStore } from "@/stores/use-canvas-agents-store";
import { requestAudioGeneration, storeGeneratedAudio } from "@/services/api/audio";
import { isJusuanhubUpscaleTarget, requestVideoGeneration, requestVideoUpscale, resolveUpscaleSourceVideoUrl, resumeVideoGeneration, storeGeneratedVideo, uploadProviderMediaFile } from "@/services/api/video";
import { defaultConfig, encodeChannelModel, isCursorAgentModel, modelOptionLabel, resolveModelForCapability, resolveModelRequestConfig, resolveModelScript, selectableModelsByCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { parseComfyApiWorkflow, resolveNativeH3VideoSettingDefaults, shouldUseNativeComfyUi } from "@/lib/comfyui-native";
import { autodlH3DurationSeconds, isAutodlH3ComfyVideoModel, normalizeAutodlH3Resolution, resolveAutodlH3VideoSettingDefaults } from "@/lib/autodl-h3-comfy";
import { cancelNativeVideoQueueJobsForNodes, enqueueNativeComfyVideoJob, getNativeVideoQueueSnapshot, isSerializedNativeVideoBaseUrl, pickNativeVideoQueueEntryForNode, subscribeNativeVideoQueue } from "@/lib/canvas/native-video-job-queue";
import { uploadImage, imageToDataUrl, refreshImageUrl, warmLocalMediaLibraryAccess } from "@/services/image-storage";
import { isDeadBlobUrl, isUsableMediaUrl } from "@/lib/object-url";
import { getMediaBlob, resolveMediaUrl, resolvePlayableVideoUrl, setMediaBlob, uploadMediaFile } from "@/services/file-storage";
import { materializeLocalFile } from "@/services/durable-blob-store";
import { subscribeLocalMediaLibraryAccess } from "@/services/local-media-library";
import { warnStoragePressure, formatStorageBytes } from "@/services/storage-persistence";
import { onMediaNotPersisted } from "@/lib/canvas/media-persist-notice";
import { nanoid } from "nanoid";
import { captureVideoFramesDataUrls, CHAT_VIDEO_UNDERSTANDING_FRAME_RATIOS, getDataUrlByteSize, isApiSafeChatImageUrl, readImageMeta } from "@/lib/image-utils";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useAssetStore } from "@/stores/use-asset-store";
import { useChatSkillPacksStore } from "@/stores/use-chat-skill-packs-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { cropDataUrl, mergeDataUrls, resizeDataUrlByPercent, splitDataUrl, upscaleDataUrl, adjustDataUrl, type ImageAdjustParams } from "@/lib/canvas/canvas-image-data";
import { isVideoUpscalerModel, loadVideoBlob, resolveUpscaleResolutionForRequest, scaleVideoBlob, VIDEO_SCALE_SHORTCUT_PERCENT } from "@/lib/canvas/canvas-video-tools";
import { downgradePublicGatewayUrl, isLocalGatewayPublicUrl } from "@/lib/local-gateway";
import { canUseLocalNetworkDirectly } from "@/lib/local-network-access";
import { fitNodeSize, nodeSizeFromRatio, sizeFromDisplayScalePercent } from "@/lib/canvas/canvas-node-size";
import { collectReplaceMediaBatchTargets, collectReplacePrimaryCandidates, collectReplaceVideoCandidates, type ReplaceMediaBatchTarget, type ReplacePrimaryCandidate } from "@/lib/canvas/canvas-replace-primary";
import { App, Button, Modal } from "antd";
import { DEFAULT_CANVAS_FONT_SIZE, NODE_DEFAULT_SIZE, getNodeSpec } from "@/constant/canvas";
import { buildStylePromptText, composeStyledPrompt, getStyleTemplate } from "@/constant/style-templates";
import { buildCameraSelectionPrompt } from "@/constant/camera-options";
import {
    addScriptNameLockForCell,
    applyGhostVideoScriptOverlay,
    applyMashuVideoScriptOverlay,
    applyMomanVideoScriptOverlay,
    applyMuseVideoScriptOverlay,
    applyNovideoVideoPromptOverlay,
    backfillStoryScriptCastNames,
    describeMomanSourceOverlay,
    applyStoryScriptTemplateOverlay,
    applyStoryScriptTemplateOverlayToShot,
    blankPreciseAssetColumns,
    buildMergedVideoNodePrompt,
    buildScheme04PipelineVideoPrompt,
    stripDirectorBlockingCompositionLines,
    buildStoryScriptAssetFillTask,
    buildStoryScriptRowTask,
    buildStoryScriptSchemeFormatHint,
    buildStoryScriptTask,
    buildScriptTotalSecondsBlockFromMetadata,
    buildVideoNodePrompt,
    collectStoryScriptAssetFillTargets,
    countStoryScriptTemplateShots,
    createStoryScriptVoiceLookup,
    dedupeStoryScriptAssetDescriptions,
    getStoryScriptColumns,
    getStoryScriptColumnsWithExtras,
    getStoryScriptPreset,
    groupStoryScriptRows,
    hasScriptGenerationPrompt,
    hasStoryScriptShotTemplate,
    matchScriptRowAssetsByRole,
    mergeStoryScriptAssetFill,
    normalizeStoryScriptDirectorRows,
    normalizeStoryScriptExtraColumns,
    normalizeStoryScriptGhostRows,
    normalizeStoryScriptMashuRows,
    normalizeStoryScriptMergeGroups,
    normalizeStoryScriptMomanRows,
    normalizeStoryScriptMuseRows,
    orderScriptRefIds,
    parseStoryScriptOutput,
    resolveScriptAssetRole,
    resolveScriptAssetMountMode,
    resolveScriptSystemPrompt,
    resolveScriptTotalSeconds,
    resolveStoryScriptMergeMode,
    resolveScriptPipelineMergeEvery,
    SCRIPT_PIPELINE_MERGE_ALL,
    SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP,
    isScriptShotsPerClipAll,
    withScriptVariantNamesInVideoPrompt,
    resolveStoryScriptPresetId,
    resolveStoryScriptImageSize,
    resolveStoryScriptVideoRatio,
    resolveStoryScriptShotSeconds,
    resolveStoryScriptShotCount,
    scriptAssetColumnRole,
    scriptNodeLockName,
    scriptCellAssetIds,
    scriptNameLockIds,
    scriptRowAssetIds,
    scriptRowAudioIds,
    scriptShotPreciseAssetRefs,
    appendScriptCellAssetToSameNameRows,
    normalizeStoryScriptCellAssetMap,
    syncSingletonNameCellAssetsToLocks,
    setStoryScriptCellAssetIds,
    setStoryScriptNameLock,
    setStoryScriptRowAssetIds,
    setStoryScriptRowAudioIds,
    setStoryScriptRowNote,
    storyScriptGroupDuration,
    storyScriptToMarkdown,
    syncStoryScriptNameLocks,
    type ScriptAssetRole,
    type ScriptRefLinkKind,
    type StoryScriptRow,
} from "@/constant/story-script";
import { asScriptSchemeId, buildScriptSchemeSeed, resolveScriptPromptValues, resolveScriptSchemeId } from "@/constant/script-scheme";
import { buildMochianiNodeConfig, isMochianiVideoEngine, MOCHIANI_VIDEO_ENGINE, resolveMochianiPreference } from "@/constant/mochiani-video";
import { ActiveConnectionPath, ConnectionPath } from "@/components/canvas/canvas-connections";
import { CanvasConfigComposer } from "@/components/canvas/canvas-config-composer";
import { CanvasConfigNodePanel } from "@/components/canvas/canvas-config-node-panel";
import { CanvasNodeContextMenu } from "@/components/canvas/canvas-context-menu";
import { CanvasH3OptimizeDialog } from "@/components/canvas/canvas-h3-optimize-dialog";
import { CanvasH3OptimizeProgress } from "@/components/canvas/canvas-h3-optimize-progress";
import type { ImageToolHandlers } from "@/components/canvas/canvas-image-toolbar-tools";
import { useCopyText } from "@/hooks/use-copy-text";
import { saveBlobAs } from "@/lib/fs/save-blob";
import { CANVAS_VIDEO_STORAGE_HEALED_EVENT, type CanvasVideoStorageHealedDetail } from "@/components/canvas/canvas-node";
import { CANVAS_IMAGE_CONTENT_RESTORED_EVENT, type CanvasImageContentRestoredDetail } from "@/lib/canvas/canvas-display-image";
import { CanvasNodeAngleDialog, type CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { PanoramaCapturePayload } from "@/components/canvas/canvas-node-panorama-dialog";

/**
 * 全景看图弹窗**按需加载**：它是全站唯一静态引 `three`（540KB）的地方，
 * 而全景查看是低频操作 —— 留在首包里等于每次打开画布都白下一遍 three。
 */
const CanvasNodePanoramaDialog = lazy(() => import("@/components/canvas/canvas-node-panorama-dialog").then((module) => ({ default: module.CanvasNodePanoramaDialog })));
import { CanvasNodeCropDialog, type CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import { CanvasNodeMaskEditDialog, type CanvasImageMaskEditPayload } from "@/components/canvas/canvas-node-mask-edit-dialog";
import { CanvasNodeAnnotateDialog, type CanvasAnnotateInpaintPayload, type CanvasAnnotateSavePayload } from "@/components/canvas/canvas-node-annotate-dialog";
import { CanvasNodeSplitDialog, type CanvasImageSplitParams } from "@/components/canvas/canvas-node-split-dialog";
import { CanvasMergeNodeContent } from "@/components/canvas/canvas-merge-node-content";
import { CanvasVideoMergeNodeContent } from "@/components/canvas/canvas-video-merge-node-content";
import { CanvasJianyingExportDialog } from "@/components/canvas/canvas-jianying-export-dialog";
import { CanvasJianyingConflictDialog } from "@/components/canvas/canvas-jianying-conflict-dialog";
import { CanvasScriptNodeContent, type ScriptAssetCandidate, type ScriptAssetLinkSelection, type ScriptGenAction } from "@/components/canvas/canvas-script-node-content";
import { CanvasNodeUpscaleDialog, type CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import { CanvasNodeMjUpscaleDialog } from "@/components/canvas/canvas-node-mj-upscale-dialog";
import { CanvasNodeScaleDialog } from "@/components/canvas/canvas-node-scale-dialog";
import { CanvasNodeAdjustDialog } from "@/components/canvas/canvas-node-adjust-dialog";
import { CanvasNodeVideoToolsDialog, type VideoToolsTab, type VideoToolsFrameResult, type VideoToolsScaleResult, type VideoToolsTrimResult, type VideoToolsUpscaleResult } from "@/components/canvas/canvas-node-video-tools-dialog";
import { CanvasNodeAudioToolsDialog, type AudioToolsTrimResult } from "@/components/canvas/canvas-node-audio-tools-dialog";
import { CanvasNodeAudioMergeDialog, type AudioMergeCandidate } from "@/components/canvas/canvas-node-audio-merge-dialog";
import { CanvasImagePreviewModal } from "@/components/canvas/canvas-image-preview-modal";
import { buildNodeGenerationContext, buildNodeGenerationInputs, buildNodeResponseMessages, hydrateNodeGenerationContext, type NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "@/components/canvas/canvas-node-hover-toolbar";
import { AtelierCanvas } from "@/components/canvas/atelier-canvas";
import { Minimap } from "@/components/canvas/canvas-mini-map";
import { CanvasNode, getCanvasMediaToggle } from "@/components/canvas/canvas-node";
import { CanvasDraftSaveDialog } from "@/components/canvas/canvas-draft-save-dialog";
import { CanvasTextEditDialog } from "@/components/canvas/canvas-text-edit-dialog";
import { CanvasTextClipboardMenu, blurActiveCanvasTextInput, copyTextToClipboard, isCanvasTextInteractionTarget, isCanvasTextPasteTarget } from "@/components/canvas/canvas-text-clipboard-menu";
import { isImeComposing, keyLower } from "@/lib/keyboard-event";
import {
    getCanvasDraftDirectory,
    getCanvasDraftHandle,
    getCanvasDraftMeta,
    overwriteCanvasDraft,
    pickCanvasDraftDirectory,
    pickCanvasDraftFile,
    safeDraftFileName,
    saveCanvasDraftFallbackDownload,
    saveCanvasDraftToDirectory,
    saveCanvasDraftToHandle,
    supportsDirectoryPicker,
    supportsFileSystemAccess,
    type CanvasDraftMeta,
} from "@/lib/canvas/canvas-draft";
import { startCanvasWorkbuddyBridge } from "@/lib/canvas/canvas-workbuddy-bridge";
import { CanvasNodePromptPanel, type CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { CanvasMochianiPanel } from "@/components/canvas/canvas-mochiani-panel";
import { CanvasMochianiNodeContent, prewarmMochianiBridge } from "@/components/canvas/canvas-mochiani-node-content";
import { CanvasReverseVideoNodeContent, type ReverseVideoLinkedText } from "@/components/canvas/canvas-reverse-video-node-content";
import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { CanvasSidePanel } from "@/components/canvas/canvas-side-panel";
import { CanvasChatDock } from "@/components/canvas/canvas-chat-dock";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { DirectorPanel } from "@/components/canvas/director-panel";
import { flushCanvasStorePersist, pauseCanvasStorePersist, resumeCanvasStorePersist, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { buildCanvasTextEditOptimizeOptions, buildTextNodeBodyPatch } from "@/lib/canvas/canvas-text-edit-optimize-options";
import { useGenerationHistoryStore, type GenerationHistoryImage } from "@/stores/canvas/use-generation-history-store";
import { buildNodeMentionReferences, collectMentionedReferences, resolveCanvasReferenceImages, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { CANVAS_FREE_SPACE_GAP, collectCanvasOccupied, findFreeColumnX, planRightwardChainSlots } from "@/lib/canvas/canvas-free-space";
import { findChatCanvasLayoutSlot, resolveChatCanvasPlacement } from "@/lib/canvas/canvas-chat-layout";
import { widenLegacyScriptNodes } from "@/lib/canvas/script-node-width";
import { buildAbShotPipelineVideoPrompt, buildAbShotPromptFromVideoNode, isAbShotFormattedPrompt } from "@/lib/canvas/ab-shot-prompt-format";
import { transcodeVideoToH264 } from "@/lib/canvas/video-transcode";
import { withVideoComplianceSuffix } from "@/lib/canvas/video-compliance-suffix";
import { reorderConnectionsForTargets } from "@/lib/canvas/canvas-reference-order";
import { collectH3OptimizeTargets, collectScheme04FormatTargets, readNodePromptText, type H3OptimizeTarget } from "@/lib/canvas/h3-prompt-optimize";
import { REVERSE_VIDEO_DEFAULT_GEN_MODEL_CHANNEL_HINTS, REVERSE_VIDEO_DEFAULT_GEN_MODEL_NAMES, VIDEO_REVERSE_LANGUAGE_RULE, VIDEO_REVERSE_REWRITE_PROMPT, appendReverseVideoLinkedScriptIds, buildVideoReversePrompt, cascadeReverseVideoStages, cleanVideoReverseScriptOutput, collectReverseVideoLinkedScriptIds, describeReverseVideoStages, needsChineseRewrite, pickVideoReverseSkill, readReverseVideoChatModel, readReverseVideoEpisodeSeconds, readReverseVideoNovelToScript, readReverseVideoScript, readReverseVideoSkill, readReverseVideoTarget, resolveReverseVideoQuality, resolveReverseVideoShotsPerClip, resolveReverseVideoSize, resolveReverseVideoStyleTemplateId, reverseVideoPromptFlagsPatch, type ReverseVideoStages, type VideoReverseMode, type VideoReversePromptMode, type VideoReverseResult } from "@/lib/canvas/video-reverse";
import { EPISODE_BAND_COMPACT_ROWS, EPISODE_BAND_ESTIMATE_RATIO, EPISODE_BAND_GAP_Y, EPISODE_BAND_ROW_SLACK, EPISODE_LANE_ROW_GAP_Y, EPISODE_LANE_ROW_HEIGHT, EPISODE_SEGMENT_SECONDS, EPISODE_SPLIT_SKILL_HINTS, EPISODE_SPLIT_SKILL_LABEL, buildEpisodeSplitPrompt, describeEpisodeSplit, estimateScriptSeconds, planEpisodeStackSlots, resolveEpisodeDraftSeconds, resolveEpisodeNovelChars, resolveEpisodeSeconds, resolveEpisodeSourceType, segmentsPerEpisode, splitScriptByDuration, splitScriptSegments } from "@/lib/canvas/video-reverse-episodes";
import { listChatSkills } from "@/lib/chat-skills";
import { isH3OptimizeQueueRunning, startH3OptimizeQueue } from "@/lib/canvas/h3-optimize-runner";
import { CHANGAN_FORMAT_SYSTEM, finalizeChanganPrompt, splitChanganAssetLockBlock } from "@/lib/canvas/changan-prompt-format";
import { SCHEME04_FORMAT_SYSTEM, buildScheme04FormatUserMessage, finalizeScheme04Prompt } from "@/lib/canvas/scheme04-prompt-format";
import { buildScriptAssetBindingPrompt, buildScriptAssetLockPrompt, buildScriptAssetNameLockPrompt, buildScriptCharacterLockMap, buildScriptSceneLockMap, withScriptAssetBinding, withScriptCharacterAssetLocks, withScriptSceneAssetLock, withVideoAssetLockBinding } from "@/lib/canvas/script-asset-binding";
import { buildScriptBlockingPrompt, stripScriptBlockingAppearance, withScriptBlockingBlock } from "@/lib/canvas/script-blocking";
import {
    applyScriptAssetDirectDecorations,
    buildScriptAssetBatchMounts,
    buildScriptAssetDirectItems,
    buildScriptAssetBatchItems,
    collectScriptAssetOccupied,
    describeScriptAssetAspectMismatch,
    collectScriptProductThemeTitles,
    matchScriptAssetReferences,
    mergeScriptAssetBatchLockedIds,
    mountScriptAssetToCells,
    planScriptAssetGrid,
    resolveScriptAssetDirectSize,
    resolveScriptAssetSizeForRole,
    resolveMissingScriptAssetViewTemplates,
    resolveScriptImageQuality,
    scriptAssetLaneRight,
    SCRIPT_ASSET_LAUNCH_BATCH,
    type ScriptAssetBatchItem,
    type ScriptAssetReference,
} from "@/lib/canvas/script-asset-batch";
import { applyScriptCharacterLook } from "@/lib/canvas/script-character-look";
import { buildScriptAssetInheritPlan, buildScriptAssetSharePlan, collectScriptAssetGroupPeers, collectScriptInheritSources, isScriptAssetGroupCarrier, resolveScriptAssetGroupId, scriptAssetGroupIdOf, scriptRowAssetNames, sortScriptAssetGroupNodes, type ScriptAssetInheritOptions } from "@/lib/canvas/script-asset-inherit";
import { planScriptAssetAlignSkipChange, planScriptAssetAlignment, shouldApplyScriptAssetAlignment } from "@/lib/canvas/script-asset-align";
import {
    isRowMountedAudio,
    isScriptGlobalAudioTitle,
    planScriptVoiceAlignment,
    resolveScriptGroupVoiceAudioIds,
    shouldApplyScriptVoiceAlignment,
} from "@/lib/canvas/script-voice-align";
import { listStuckVideoTaskNodes, settleStuckGenerationNodes } from "@/lib/canvas/settle-stuck-generation";
import { stripScriptAssetReferences } from "@/lib/canvas/script-asset-detach";
import { planScriptPipelineGenerateOrder, readScriptPipelineVideoOutcome, resolveScriptPipelineRetryModel, SCRIPT_PIPELINE_GENERATE_INTERVAL_MS, waitScriptPipelineGenerateSlot } from "@/lib/canvas/script-pipeline-run";
import {
    ONE_CLICK_IMAGE_FALLBACK_CHANNEL_HINTS,
    ONE_CLICK_IMAGE_FALLBACK_MODEL_NAMES,
    ONE_CLICK_IMAGE_STAGE_TIMEOUT_MS,
    ONE_CLICK_POLL_INTERVAL_MS,
    ONE_CLICK_SCRIPT_RETRY_CHANNEL_HINTS,
    ONE_CLICK_SCRIPT_RETRY_MODEL_NAMES,
    ONE_CLICK_STAGE_TIMEOUT_MS,
    pickOneClickModel,
    withDeadline,
    type OneClickVideoRun,
} from "@/lib/canvas/one-click-video";
/**
 * 三颗按钮的「再点一次 = 暂停」口径（用户 2026-11-18）见模块头注释：
 * 令牌按 `nodeId::kind` 分槽 —— 一键视频内部自己会去调一键生图 / 铺链路，共用一个槽会互相掐。
 */
import {
    clearScriptTaskPause,
    isScriptTaskPauseRequested,
    requestScriptTaskPause,
    scriptTaskKey,
    type ScriptTaskKind,
    type ScriptTaskRun,
} from "@/lib/canvas/script-task-run";
import {
    CHAT_CANVAS_DEFAULT_VIDEO_SIZE,
    extractPromptFromReply,
    resolveChatCanvasImageAssetKind,
    resolveChatCanvasImageSizeForAsset,
    resolveChatCanvasVideoSize,
    resolveChatCanvasVideoVquality,
    type ChatSendOptions,
} from "@/lib/canvas/canvas-chat-helpers";
import { CanvasChatContent, type ChatCanvasGenSettingsPatch } from "@/components/canvas/canvas-chat-content";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { buildJianyingBundle, secondsToMicro, type JianyingDraftClip } from "@/lib/canvas/jianying-draft";
import {
    cleanWindowsPathSegment,
    ensureJianyingWritePermission,
    jianyingDraftFolderExists,
    jianyingDraftFolderName,
    joinDraftPath,
    loadJianyingRootPath,
    looksLikeAbsoluteDraftRoot,
    readStoredJianyingRoot,
    resolveJianyingPlaceholders,
    saveJianyingRootPath,
    storeJianyingRoot,
    suggestAvailableDraftFolderName,
    supportsJianyingDirectWrite,
    writeJianyingDraft,
    type JianyingDraftFile,
} from "@/lib/canvas/jianying-direct";
import { createZip } from "@/lib/zip";
import { captureMergeCover, isVideoMergeSourceNode, mediaExtension, mergeClipFileBase, normalizeMergeClip, probeImageSize, probeVideoMeta, resolveMergeCanvasSize, videoMergeClipFromNode, type ResolvedVideoMergeClip } from "@/lib/canvas/video-merge";
import { canRenderMergedVideo, MERGE_RENDER_EMPTY, MERGE_RENDER_UNSUPPORTED, renderMergedVideo, type MergeRenderClip } from "@/lib/canvas/video-merge-render";
import { BATCH_VIDEO_GENERATE_GAP_MS, buildBatchGeneratePlan, isBatchGeneratableNode, planBatchGenerateSchedule } from "@/lib/canvas/batch-generate";
import { buildVideoBatchPatch, collectVideoBatchTargets, hasVideoBatchChange, planVideoBatchPatches, unionChoices, type VideoBatchPatchInput } from "@/lib/canvas/video-batch-settings";
import { buildImageBatchPatch, collectImageBatchTargets, hasImageBatchChange, imageBatchMetadataPatch, type ImageBatchPatchInput } from "@/lib/canvas/image-batch-settings";
import { videoResolutionChoicesFor, videoSecondsChoicesFor, videoSecondsMaxFor, videoSizeChoicesFor } from "@/components/video-settings-panel";
import { CanvasVideoBatchDialog } from "@/components/canvas/canvas-video-batch-dialog";
import { CanvasImageBatchDialog } from "@/components/canvas/canvas-image-batch-dialog";
import { attachNodesToGroup, collectGroupMembers, isGroupableNode, resolveGroupFrame } from "@/lib/canvas/canvas-grouping";
import { applyNodeConfigPatch, audioMetadata, buildAudioGenerationMetadata, buildImageGenerationMetadata, canvasNodeImageFromUpload, createCanvasNode, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { findContainingGroupId, findGroupDropTarget, findGroupDropTargetOffset, getConnectionTargetAnchor, getGroupMemberNodes, normalizeConnection, resolveConnectionPairs, canConnectNodes, snapNodesIntoGroup } from "@/lib/canvas/canvas-node-geometry";
import {
    buildDragBaseMap,
    clearNodeDragPaintSession,
    createNodeDragPaintSession,
    paintNodeDragLive,
    refreshNodeDragPaintSession,
    type NodeDragPaintSession,
} from "@/lib/canvas/paint-node-drag";
import {
    applyHydratedMedia,
    audioExtension,
    buildAngleLabel,
    buildAnglePrompt,
    buildGenerationConfig,
    clearRestoringMedia,
    findRetrySourceNode,
    generationReferenceUrls,
    getGenerationCount,
    getInputSummary,
    hydrateAssistantImages,
    hydrateCanvasImages,
    hydrateCanvasMediaDeferred,
    hydrateChatNodeMessageMedia,
    backfillCanvasImageThumbnails,
    imageExtension,
    isAudioFile,
    isGenerationCanceled,
    markRestoringMedia,
    resetInterruptedGeneration,
    resolveMetadataReferences,
    settleRestoringMedia,
    videoExtension,
} from "@/lib/canvas/canvas-generation-helpers";
import { isMediaMissingDetail, needsMediaRecovery, recoverMissingMedia, recoverNodeMedia } from "@/lib/canvas/media-recovery";
import { dropStaleSchedules, isScheduleDueToRun } from "@/lib/canvas/schedule-guard";
import { buildDocxBlob, buildMarkdownBlob, isDocumentFile, readDocumentAsText, type TextExportFormat } from "@/lib/canvas/document-text";
import { clipboardTextSnapshot, extractClipboardRemoteImage, extractClipboardRemoteVideo, isPasteableNodeFile, mediaFileFromClipboardText, resolveClipboardMediaKind } from "@/lib/canvas/clipboard-paste";
import { getNodeDefinition, isBuiltinNodeType as isBuiltinType } from "@/lib/canvas/node-registry";
import { convertNodeType, convertedNodeKeptMedia, nodeConversionTargets } from "@/lib/canvas/node-type-conversion";
import { registerBuiltinNodes } from "@/components/canvas/nodes/builtin-nodes";
import { CanvasRefreshShell } from "@/components/canvas/canvas-refresh-shell";
import { CanvasMediaLibraryNotice } from "@/components/canvas/canvas-media-library-notice";
import { CanvasLocalNetworkNotice } from "@/components/canvas/canvas-local-network-notice";
import { CanvasTopBar } from "@/components/canvas/canvas-top-bar";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import {
    CanvasNodeType,
    type CanvasAnnotation,
    type CanvasAssistantImage,
    type CanvasAssistantMessage,
    type CanvasAssistantSession,
    type CanvasConnection,
    type CanvasNodeData,
    type CanvasNodeImage,
    type CanvasNodeMetadata,
    type CanvasNodeTypeId,
    type CanvasVideoMergeClip,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
    type ViewportTransform,
} from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio } from "@/types/media";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
};

type CanvasHistoryEntry = Pick<CanvasClipboard, "nodes" | "connections"> & {
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
};

type CanvasGenerationRequest = {
    /** Unique per submit — allows several native-video jobs to stay tracked without aborting peers. */
    jobId: string;
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

/**
 * 剪映直写这一份导出的完整内容 —— 素材已经读成 blob，JSON 还是**占位符版**（写盘时才换成绝对路径）。
 * 存在 ref 里是为了「弹窗要用户粘路径 / 授权目录」这段异步交互期间不丢数据。
 */
type JianyingExportPayload = {
    mergeNodeId: string;
    draftName: string;
    /** 草稿文件夹名（稳定，同一个节点重复导出 = 覆盖）。 */
    folderName: string;
    files: JianyingDraftFile[];
    clipCount: number;
    totalSeconds: number;
    skipped: number;
};

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;
// Stable empty reference array prevents `... || []` from invalidating CanvasNode's React.memo on every render.
const EMPTY_REFERENCES: CanvasResourceReference[] = [];
const EMPTY_ANNOTATIONS: CanvasAnnotation[] = [];
const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;
const NODE_STATUS_IDLE = "idle" as const;
const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;
/** Soft cap so same-panel re-generations do not grow without bound. */
const MAX_IMAGE_NODE_HISTORY = 24;
/**
 * 04 剧集批量：集与集之间「启动资产图生成」的最小间隔。
 *
 * 每集第一波固定打 `SCRIPT_ASSET_LAUNCH_BATCH`（10）张，八集挤在同一 tick 里打出去就是 80 并发，
 * 用户那几条渠道很容易被限流成一片失败（失败还要各自两轮重试，反而更慢）。
 * 错开半秒仍然**整体并行**（只是不同时撞在同一瞬间），单集内部还是按该常量一波。
 */
const EPISODE_ASSET_LAUNCH_GAP_MS = 600;

/**
 * 打开项目时「媒体恢复」的收口上限。
 *
 * 首屏已经不再等全量恢复（先画「恢复中」的节点，再逐节点贴回媒体），这个常量只决定：
 * 一直在转圈、始终没恢复出内容的节点，多久之后收成 error。真读回来时合并会把状态改回 success。
 *
 * 25 秒：IndexedDB 读几十 MB 通常也就一两秒，超过这个时间基本就是本地真没字节了。
 * 收成 error 也不可怕 —— 错误态有「找回本地文件」（只读、免费），用户点一下就能再确认一次。
 */
const PROJECT_MEDIA_RESTORE_SETTLE_MS = 8_000;

/**
 * 浮层（弹窗 / 下拉 / 选择器）里的 mousedown 是否应该放行给浮层自己处理。
 *
 * React 19 的 portal 事件沿**组件树**冒泡，而不是 DOM 树：节点内部渲染的 antd Modal 会被 portal 到
 * `document.body`，DOM 上早已脱离节点，但 React 事件仍然从弹窗内容一路冒到节点外壳的
 * `onMouseDownCapture` / `onMouseDown`。后果是「在弹窗里点一下 / 拖一下」被当成在拖画布节点——
 * 表现为「弹窗里只能移动窗口、输入框点不了」。这里按目标是否落在浮层容器内统一拦掉。
 */
function isOverlayEventTarget(target: EventTarget | null): boolean {
    return target instanceof Element && Boolean(target.closest(".ant-modal, .ant-drawer, .ant-popover, .ant-dropdown, .ant-select-dropdown, .ant-picker-dropdown, .ant-tooltip, .canvas-style-picker, .canvas-h3-optimize-progress"));
}

/** Remap edges for copied nodes, keeping links to uncopied neighbors (AâB becomes A'âB). */
/** 与对话节点双向连线的图片 / 视频节点（画布配置弹窗同步目标）。 */
function collectChatLinkedMediaNodeIds(chatNodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const imageIds = new Set<string>();
    const videoIds = new Set<string>();
    for (const conn of connections) {
        const otherId = conn.fromNodeId === chatNodeId ? conn.toNodeId : conn.toNodeId === chatNodeId ? conn.fromNodeId : "";
        if (!otherId) continue;
        const other = byId.get(otherId);
        if (!other) continue;
        if (other.type === CanvasNodeType.Image) imageIds.add(other.id);
        else if (other.type === CanvasNodeType.Video) videoIds.add(other.id);
    }
    return { imageIds, videoIds };
}

function cloneConnectionsForCopiedNodes(connections: CanvasConnection[], idMap: Map<string, string>, stamp = Date.now()): CanvasConnection[] {
    if (!idMap.size) return [];
    const seen = new Set<string>();
    const next: CanvasConnection[] = [];
    connections.forEach((connection, index) => {
        const fromCopied = idMap.has(connection.fromNodeId);
        const toCopied = idMap.has(connection.toNodeId);
        if (!fromCopied && !toCopied) return;
        const fromNodeId = idMap.get(connection.fromNodeId) ?? connection.fromNodeId;
        const toNodeId = idMap.get(connection.toNodeId) ?? connection.toNodeId;
        if (fromNodeId === toNodeId) return;
        const key = `${fromNodeId}\0${toNodeId}`;
        if (seen.has(key)) return;
        seen.add(key);
        next.push({
            id: `conn-${stamp}-${index}-${Math.random().toString(36).slice(2, 7)}`,
            fromNodeId,
            toNodeId,
        });
    });
    return next;
}

/** 刷新/落盘后 content 常被 scrub，只剩 storageKey —— 折叠历史必须认本地 key，否则重生成会把旧图/视频整段丢掉。 */
function imageSlotHasRetainedMedia(image: Pick<CanvasNodeImage, "content" | "storageKey" | "thumbnailContent" | "thumbnailStorageKey"> | undefined): boolean {
    if (!image) return false;
    return Boolean(
        String(image.content || "").trim() ||
            String(image.storageKey || "").trim() ||
            String(image.thumbnailContent || "").trim() ||
            String(image.thumbnailStorageKey || "").trim(),
    );
}

function collectSuccessfulImageHistory(node: CanvasNodeData | undefined): CanvasNodeImage[] {
    if (!node) return [];
    const listed = (node.metadata?.images || []).filter((image) => imageSlotHasRetainedMedia(image) && image.status !== NODE_STATUS_LOADING);
    if (listed.length) return listed;
    if (!imageSlotHasRetainedMedia(node.metadata)) return [];
    return [
        {
            id: node.metadata.primaryImageId || `legacy-${node.id}`,
            status: NODE_STATUS_SUCCESS,
            content: node.metadata.content || "",
            storageKey: node.metadata.storageKey || "",
            thumbnailContent: node.metadata.thumbnailContent || "",
            thumbnailStorageKey: node.metadata.thumbnailStorageKey || "",
            naturalWidth: node.metadata.naturalWidth || 0,
            naturalHeight: node.metadata.naturalHeight || 0,
            bytes: node.metadata.bytes || 0,
            mimeType: node.metadata.mimeType || "",
        },
    ];
}

/**
 * ???????????**???????**??????????
 * ???? / ???? / ??????????? primary ????????????????? images[0]?
 */
function orderImagesPrimaryLast(images: CanvasNodeImage[], primaryId: string | undefined | null): CanvasNodeImage[] {
    if (!images.length) return images;
    const resolved =
        primaryId && images.some((image) => image.id === primaryId) ? primaryId : images[images.length - 1]?.id;
    if (!resolved) return images;
    const primary = images.find((image) => image.id === resolved);
    if (!primary) return images;
    return [...images.filter((image) => image.id !== resolved), primary];
}

function collapseBatchNode(nodeId: string, setExpanded: Dispatch<SetStateAction<Set<string>>>) {
    setExpanded((current) => {
        if (!current.has(nodeId)) return current;
        const next = new Set(current);
        next.delete(nodeId);
        return next;
    });
}

/** Resolve original media pixel size from primary image / metadata / cached DOM image. */
function resolveNodeMediaNaturalSize(node: CanvasNodeData): { width: number; height: number } | null {
    const listed = node.metadata?.images || [];
    const primaryId =
        (node.metadata?.primaryImageId && listed.some((image) => image.id === node.metadata?.primaryImageId)
            ? node.metadata.primaryImageId
            : undefined) || listed[listed.length - 1]?.id;
    const primary = listed.find((image) => image.id === primaryId) || listed[listed.length - 1];
    const content = primary?.content || node.metadata?.content || node.metadata?.thumbnailContent || "";
    let width = Number(primary?.naturalWidth || node.metadata?.naturalWidth || 0);
    let height = Number(primary?.naturalHeight || node.metadata?.naturalHeight || 0);

    if ((!width || !height) && content) {
        try {
            const probe = new Image();
            probe.src = content;
            if (probe.complete && probe.naturalWidth > 0 && probe.naturalHeight > 0) {
                width = probe.naturalWidth;
                height = probe.naturalHeight;
            }
        } catch {
            // Ignore probe failures; fall through.
        }
    }

    // Last resort: keep current frame aspect so free-resize / corner-scale can still snap back to a fit box.
    if ((!width || !height) && node.width > 0 && node.height > 0) {
        width = node.width;
        height = node.height;
    }

    if (!(width > 0 && height > 0)) return null;
    return { width, height };
}

function defaultFitSizeForNode(node: CanvasNodeData, natural: { width: number; height: number }) {
    if (node.type === CanvasNodeType.Video) {
        return fitNodeSize(natural.width, natural.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
    }
    return sizeFromDisplayScalePercent(natural.width, natural.height, 100);
}

/** Browsers often only accept image/png in ClipboardItem — re-encode other formats. */
async function ensureClipboardImageBlob(blob: Blob) {
    if (blob.type === "image/png") return blob;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) {
        bitmap.close();
        return new Blob([blob], { type: "image/png" });
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return png || new Blob([blob], { type: "image/png" });
}

/**
 * 剪贴板 html 里内嵌的图片（`<img src="data:image/...">`）。
 *
 * 从 Word / 飞书 / 语雀 / 多数网页编辑器「复制图片」时，剪贴板里**只有 text/html**，
 * 没有 `kind === "file"` 的项——只看 files 的话这类图片永远贴不进来。
 */
function extractClipboardDataImage(html: string): string {
    if (!html) return "";
    const match = html.match(/<img[^>]+src\s*=\s*["'](data:image\/[^"']+)["']/i);
    return match?.[1] || "";
}

/** 富文本 → 纯文本（没有 `text/plain` 时兜底，别把 HTML 源码整段塞进文本节点）。 */
function clipboardHtmlToText(html: string): string {
    if (!html) return "";
    try {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        return parsed.body?.textContent?.trim() || "";
    } catch {
        return "";
    }
}

/** `data:image/...` → File（图片节点要走 `createImageFileNode`，它只收 File）。 */
function dataUrlToClipboardFile(dataUrl: string): File | null {
    if (!/^data:image\//i.test(dataUrl)) return null;
    try {
        const [head, payload] = dataUrl.split(",");
        if (!payload) return null;
        const mime = head.match(/^data:([^;,]+)/i)?.[1] || "image/png";
        const extension = mime.split("/")[1]?.split(";")[0]?.replace(/\+.*$/, "") || "png";
        if (/;base64$/i.test(head)) {
            const binary = atob(payload);
            const bytes = new Uint8Array(binary.length);
            for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
            return new File([bytes], `clipboard-image.${extension}`, { type: mime });
        }
        return new File([decodeURIComponent(payload)], `clipboard-image.${extension}`, { type: mime });
    } catch {
        return null;
    }
}

async function uploadGeneratedImage(image: Pick<GeneratedImageResult, "dataUrl" | "fallbackUrls">) {
    const candidates = [...new Set([image.dataUrl, ...(image.fallbackUrls || [])].filter(Boolean).map((value) => String(value).trim()))];
    // 无论最终是靠 https / dataURL / blob 入库，节点 content 都尽量保留远程 https，刷新才能兼容。
    const remoteUrl = candidates.find((value) => /^https?:\/\//i.test(value));
    let lastError: unknown;
    for (const candidate of candidates) {
        try {
            const uploaded = await uploadImage(candidate);
            return remoteUrl ? { ...uploaded, url: remoteUrl } : uploaded;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError instanceof Error ? lastError : new Error("Image could not be loaded");
}

/** 出图结果里能立刻上屏的预览（https 或 data:image），用来先结束「生成中」再后台入库。 */
function generationPreviewUrl(image: Pick<GeneratedImageResult, "dataUrl" | "fallbackUrls">) {
    const candidates = [...new Set([image.dataUrl, ...(image.fallbackUrls || [])].filter(Boolean).map((value) => String(value).trim()))];
    return candidates.find((value) => /^https?:\/\//i.test(value) || /^data:image\//i.test(value));
}

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
        /**
         * 画布页一打开就预热到 MochiAni 桥的连接。
         * Tailscale Funnel 的 TLS 握手实测 ~1.9s（直连也一样，跟本机代理无关），热连接一次往返只要 ~0.5s ——
         * 提前握手能把这两秒藏进页面加载，用户点开 MochiAni 节点时不用再等。
         */
        prewarmMochianiBridge();
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <AtelierCanvasPage />;
}

function AtelierCanvasPage() {
    const { message, modal } = App.useApp();
    const { t } = useTranslation();
    const copyText = useCopyText();
    const params = useParams<{ id: string }>();
    const navigate = useNavigate();
    const projectId = params.id || "";
    const containerRef = useRef<HTMLDivElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position } | null>(null);
    const clipboardRef = useRef<CanvasClipboard | null>(null);
    /** 最近一次 Ctrl+C 写进系统剪贴板的那段文字 + 时间，用来区分内部复制和外部内容。 */
    const clipboardFingerprintRef = useRef<{ text: string; at: number } | null>(null);
    const historyRef = useRef<{ past: CanvasHistoryEntry[]; future: CanvasHistoryEntry[] }>({ past: [], future: [] });
    const lastHistoryRef = useRef<CanvasHistoryEntry | null>(null);
    const historyCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const applyingHistoryRef = useRef(false);
    const historyPausedRef = useRef(false);
    /** Mute project→IndexedDB sync while opening/hydrating so media batches don't rewrite tens of MB. */
    const persistMutedRef = useRef(false);
    const didInitialCenterRef = useRef(false);
    const rafRef = useRef<number | null>(null);
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<{
        isDraggingNode: boolean;
        hasMoved: boolean;
        isAltCopyDrag: boolean;
        copySpawned: boolean;
        startX: number;
        startY: number;
        initialSelectedNodes: { id: string; x: number; y: number }[];
        initialById: Map<string, { x: number; y: number }>;
        liveDx: number;
        liveDy: number;
        liveDropTargetId: string | null;
        liveActive: boolean;
        paintSession: NodeDragPaintSession | null;
    }>({
        isDraggingNode: false,
        hasMoved: false,
        isAltCopyDrag: false,
        copySpawned: false,
        startX: 0,
        startY: 0,
        initialSelectedNodes: [],
        initialById: new Map(),
        liveDx: 0,
        liveDy: 0,
        liveDropTargetId: null,
        liveActive: false,
        paintSession: null,
    });

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    /**
     * 画布技能库：第六 / 第七 / 第八套方案的分镜提示词正文从这里取（不是词库）。
     * 生成脚本时必须和节点组件用**同一份**实时来源，否则「改了技能内容、生成还是老的」。
     */
    const chatSkillPacks = useChatSkillPacksStore((state) => state.packs);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const addAsset = useAssetStore((state) => state.addAsset);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCanvasStore((state) => state.createProject);
    const openProject = useCanvasStore((state) => state.openProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId));
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const nodesRef = useRef<CanvasNodeData[]>([]);
    const nodeByIdRef = useRef(new Map<string, CanvasNodeData>());
    const connectionsRef = useRef<CanvasConnection[]>([]);
    const chatSessionsRef = useRef<CanvasAssistantSession[]>([]);
    const [nodes, setNodesState] = useState<CanvasNodeData[]>([]);
    const [connections, setConnectionsState] = useState<CanvasConnection[]>([]);
    const [chatSessions, setChatSessionsState] = useState<CanvasAssistantSession[]>([]);
    /**
     * 包装 setState：更新时立刻同步 ref。
     * 否则 pagehide / 草稿快照会读到「React 已有新值、ref 还是旧值」的中间态，
     * 表现为保存成功、一刷新又滚回旧画布（2026-12-08）。
     */
    const setNodes = useCallback((update: SetStateAction<CanvasNodeData[]>) => {
        setNodesState((prev) => {
            const next = typeof update === "function" ? update(prev) : update;
            nodesRef.current = next;
            nodeByIdRef.current = new Map(next.map((node) => [node.id, node]));
            return next;
        });
    }, []);
    const setConnections = useCallback((update: SetStateAction<CanvasConnection[]>) => {
        setConnectionsState((prev) => {
            const next = typeof update === "function" ? update(prev) : update;
            connectionsRef.current = next;
            return next;
        });
    }, []);
    const setChatSessions = useCallback((update: SetStateAction<CanvasAssistantSession[]>) => {
        setChatSessionsState((prev) => {
            const next = typeof update === "function" ? update(prev) : update;
            chatSessionsRef.current = next;
            return next;
        });
    }, []);
    const [activeChatId, setActiveChatId] = useState<string | null>(null);
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [canvasTool, setCanvasTool] = useState<"select" | "pan">("pan");
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(null);
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    /** Bumped whenever generationRequestsRef changes so isNodeGenerating can re-render. */
    const [generationEpoch, setGenerationEpoch] = useState(0);
    const [isMiniMapOpen, setIsMiniMapOpen] = useState(false);
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>("lines");
    const [showImageInfo, setShowImageInfo] = useState(false);
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    /** 双击对话空白后吸附到主区左侧 2/5；右侧保留画布。 */
    const [dockedChatNodeId, setDockedChatNodeId] = useState<string | null>(null);
    /** Nodes whose generation panel the user dismissed by clicking empty canvas space while they were generating. */
    const [dismissedGeneratingNodeIds, setDismissedGeneratingNodeIds] = useState<Set<string>>(new Set());
    const directorPanelNode = nodes.find((node) => node.id === dialogNodeId && node.type === CanvasNodeType.Director);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [annotateNodeId, setAnnotateNodeId] = useState<string | null>(null);
    const [textEditNodeId, setTextEditNodeId] = useState<string | null>(null);
    const [draftDialogOpen, setDraftDialogOpen] = useState(false);
    const [draftSaving, setDraftSaving] = useState(false);
    const [draftMeta, setDraftMeta] = useState<CanvasDraftMeta | null>(null);
    const [draftPickerHandle, setDraftPickerHandle] = useState<FileSystemFileHandle | null>(null);
    const [draftPickerDirectory, setDraftPickerDirectory] = useState<FileSystemDirectoryHandle | null>(null);
    const [splitNodeId, setSplitNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [mjUpscaleNodeId, setMjUpscaleNodeId] = useState<string | null>(null);
    const [scaleNodeId, setScaleNodeId] = useState<string | null>(null);
    const [adjustNodeId, setAdjustNodeId] = useState<string | null>(null);
    const [videoToolsNodeId, setVideoToolsNodeId] = useState<string | null>(null);
    const [videoToolsInitialTab, setVideoToolsInitialTab] = useState<VideoToolsTab>("trim");
    const [audioToolsNodeId, setAudioToolsNodeId] = useState<string | null>(null);
    const [audioMergeOpen, setAudioMergeOpen] = useState(false);
    const [audioMergeSelected, setAudioMergeSelected] = useState<string[]>([]);
    const [audioMergePicking, setAudioMergePicking] = useState(false);
    /** 正在打包剪映工程包的节点 id —— 只用来把按钮换成 loading。 */
    const [videoMergeExportingNodeId, setVideoMergeExportingNodeId] = useState<string | null>(null);
    /**
     * 剪映草稿「直写」：待落盘的这一份导出内容（素材已读成 blob）。
     * 弹窗是异步的（用户要先粘路径、选目录），所以数据先攒在这里，用户确认后继续写。
     */
    const jianyingPendingRef = useRef<JianyingExportPayload | null>(null);
    /** 这次要写到哪儿（目录句柄 + 绝对路径）：重名弹窗里点「覆盖 / 换名」后还要拿它落盘。 */
    const jianyingTargetRef = useRef<{ handle: FileSystemDirectoryHandle; rootPath: string } | null>(null);
    /** 重名弹窗：撞车的文件夹名 + 预填的替代名。非空 = 弹窗打开。 */
    const [jianyingConflict, setJianyingConflict] = useState<{ folderName: string; draftName: string; suggestedName: string } | null>(null);
    /** 弹窗里要显示的那几个数（渲染期读 ref 不响应，单独存一份 state）。 */
    const [jianyingDialogMeta, setJianyingDialogMeta] = useState<{ draftName: string; folderName: string; clipCount: number; totalSeconds: number } | null>(null);
    const [jianyingDialogOpen, setJianyingDialogOpen] = useState(false);
    const [jianyingWriting, setJianyingWriting] = useState(false);
    /** 正在本地渲染合并 mp4 的节点 id + 进度（0–1）。 */
    const [videoMergeRenderingNodeId, setVideoMergeRenderingNodeId] = useState<string | null>(null);
    const [videoMergeRenderProgress, setVideoMergeRenderProgress] = useState(0);
    /** 视频合并节点里用到的素材 id → 可直接播放的 url（blob 失效后由 storageKey 重建）。 */
    const [videoMergeMediaUrls, setVideoMergeMediaUrls] = useState<Record<string, string>>({});
    const [superResolveNodeId, setSuperResolveNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [panoramaNodeId, setPanoramaNodeId] = useState<string | null>(null);
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [previewImageId, setPreviewImageId] = useState<string | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
    const [expandedImageNodeIds, setExpandedImageNodeIds] = useState<Set<string>>(new Set());
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [isNodeResizing, setIsNodeResizing] = useState(false);
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);

    /**
     * 拖入/上传等本地文件入库后立刻落盘，避免只靠防抖导致刷新丢文件。
     * 🔴 必须顺带带上 `connectionsRef`：只写 nodes 再 flush 会把 IndexedDB 里的连线定格在旧版
     * （生图 / 导入资产后常见「界面上有线、一刷新就断」）。
     */
    const commitNodesNow = useCallback(
        async (nextNodes: CanvasNodeData[]) => {
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            updateProject(projectId, {
                nodes: nextNodes,
                connections: connectionsRef.current,
                chatSessions: chatSessionsRef.current,
            });
            await flushCanvasStorePersist({ urgent: true });
        },
        [projectId, updateProject],
    );
    /**
     * 🔴 04「一集一条横带」的登记表：`scriptNodeId → { baseX, top, textId, label }`。
     *
     * 为什么要一个 ref 而不是从节点 metadata 里读：`handleBuildScriptPipeline` 每次被调用时都要
     * 「这一集的链路从哪开始铺」，而这个 x 必须是**整批共用**的一个值（列线锁死），否则每集各自
     * `findFreeColumnX` 就会往右让出阶梯 —— 那正是用户看到的「全挤到一起 / 乱放」。
     *
     * 登记在拆集时写（`planEpisodeStackSlots` 的 band 分支已经算好 baseX / top），铺链路时读。
     * 单集手工点「铺视频链路」照样能读到（节点 id 是 band 的 key），读不到就退回老的空地查找。
     */
    const episodeBandsRef = useRef<Map<string, { baseX: number; top: number; height: number; textId?: string; label?: string }>>(new Map());
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const hoveredNodeIdRef = useRef(hoveredNodeId);
    const toolbarNodeIdRef = useRef(toolbarNodeId);
    const viewportRef = useRef(viewport);
    const focusAnimRef = useRef<number | null>(null);
    const generateNodeRef = useRef<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => Promise<void>) | null>(null);
    const connectingParamsRef = useRef(connectingParams);
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const audioMergePickingRef = useRef(false);
    const audioMergeSelectedRef = useRef<string[]>([]);
    const selectionBoxRef = useRef(selectionBox);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);
    /** Keyed by jobId (not targetNodeId) so queued native-video submits do not abort the running job. */
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    /** True when this video config hits a native ComfyUI / H3 graph (must be serialized). */
    const isNativeComfyVideoConfig = useCallback((config: AiConfig) => {
        const model = config.model || config.videoModel || "";
        const request = resolveModelRequestConfig(config, model);
        const script = resolveModelScript(config, model);
        return shouldUseNativeComfyUi(request.baseUrl, model, script) || Boolean(parseComfyApiWorkflow(script));
    }, []);
    /**
     * True only when the job must wait in the FIFO. The queue belongs to the 公司h3 pod, not to the
     * model: the same model on another channel (RunningHub / Metaso / a different pod) submits
     * right away, and its own submits do not replace each other's target either.
     */
    const isQueuedVideoConfig = useCallback(
        (config: AiConfig) => {
            if (!isNativeComfyVideoConfig(config)) return false;
            const model = config.model || config.videoModel || "";
            return isSerializedNativeVideoBaseUrl(resolveModelRequestConfig(config, model).baseUrl);
        },
        [isNativeComfyVideoConfig],
    );
    const mouseWorldRef = useRef<Position | null>(null);
    const draftMetaRef = useRef<CanvasDraftMeta | null>(null);
    const draftSavingRef = useRef(false);
    const DRAFT_AUTO_SAVE_MS = 10 * 60 * 1000;

    const createHistoryEntry = useCallback(
        (): CanvasHistoryEntry => ({
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            chatSessions,
            activeChatId,
            backgroundMode,
            showImageInfo,
        }),
        [activeChatId, backgroundMode, chatSessions, showImageInfo],
    );

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, history: historyRef.current, lastHistory: lastHistoryRef.current });
        },
        [cleanupAssetImages],
    );

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController(), options?: { replaceTarget?: boolean }) => {
        // Default replaceTarget=true keeps prior behaviour (re-generate aborts the same target).
        // Native H3 video FIFO passes replaceTarget=false so queueing the next clip does not
        // abort()/interrupt the job that is still running on the pod.
        const replaceTarget = options?.replaceTarget !== false;
        if (replaceTarget) {
            for (const [jobId, request] of [...generationRequestsRef.current]) {
                if (request.targetNodeId === targetNodeId && request.controller !== controller) {
                    request.controller.abort();
                    generationRequestsRef.current.delete(jobId);
                }
            }
        }
        const jobId = nanoid(10);
        generationRequestsRef.current.set(jobId, {
            jobId,
            targetNodeId,
            originNodeId,
            runningNodeId: runningId,
            controller,
        });
        setGenerationEpoch((value) => value + 1);
        return controller;
    }, []);

    const finishGenerationRequest = useCallback((_targetNodeId: string, controller: AbortController) => {
        for (const [jobId, request] of [...generationRequestsRef.current]) {
            if (request.controller === controller) {
                generationRequestsRef.current.delete(jobId);
                setGenerationEpoch((value) => value + 1);
                return;
            }
        }
    }, []);

    const stopGenerationForNode = useCallback(
        (nodeId: string) => {
            const affectedNodeIds = new Set<string>([nodeId]);
            const runningIdsToClear = new Set<string>();
            for (const [jobId, request] of [...generationRequestsRef.current]) {
                if (request.runningNodeId !== nodeId && request.originNodeId !== nodeId && request.targetNodeId !== nodeId) continue;
                request.controller.abort();
                generationRequestsRef.current.delete(jobId);
                affectedNodeIds.add(request.targetNodeId);
                affectedNodeIds.add(request.originNodeId);
                runningIdsToClear.add(request.runningNodeId);
            }
            // Drop FIFO entries immediately so remaining badges re-number (2/3 → 1/2).
            cancelNativeVideoQueueJobsForNodes(affectedNodeIds);
            setRunningNodeId((current) => (current && (current === nodeId || runningIdsToClear.has(current) || affectedNodeIds.has(current)) ? null : current));
            setGenerationEpoch((value) => value + 1);
            setNodes((prev) =>
                prev.map((node) =>
                    affectedNodeIds.has(node.id) && (node.metadata?.status === NODE_STATUS_LOADING || node.metadata?.images?.some((image) => image.status === NODE_STATUS_LOADING) || node.metadata?.nativeVideoQueuePosition != null)
                        ? {
                              ...node,
                              metadata: {
                                  ...node.metadata,
                                  status: node.metadata?.status === NODE_STATUS_LOADING ? NODE_STATUS_IDLE : node.metadata?.status,
                                  errorDetails: undefined,
                                  nativeVideoQueuePosition: undefined,
                                  nativeVideoQueueTotal: undefined,
                                  nativeVideoQueuePhase: undefined,
                                  images: node.metadata.images?.map((image) => (image.status === NODE_STATUS_LOADING ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("common.requestCanceled") } : image)),
                              },
                          }
                        : node,
                ),
            );
        },
        [t],
    );

    const isNodeGenerating = useCallback(
        (nodeId: string) => {
            if (runningNodeId === nodeId) return true;
            for (const request of generationRequestsRef.current.values()) {
                if (request.runningNodeId === nodeId || request.originNodeId === nodeId || request.targetNodeId === nodeId) return true;
            }
            return false;
        },
        [generationEpoch, runningNodeId],
    );

    // Once a dismissed node stops generating, drop it from the dismissal set so a future
    // generation for the same node opens its panel again.
    useEffect(() => {
        setDismissedGeneratingNodeIds((prev) => {
            if (!prev.size) return prev;
            const stillGenerating = new Set<string>();
            generationRequestsRef.current.forEach((request) => {
                stillGenerating.add(request.runningNodeId);
                stillGenerating.add(request.originNodeId);
                stillGenerating.add(request.targetNodeId);
            });
            if (runningNodeId) stillGenerating.add(runningNodeId);
            const filtered = new Set([...prev].filter((id) => stillGenerating.has(id)));
            return filtered.size === prev.size ? prev : filtered;
        });
    }, [generationEpoch, runningNodeId]);

    // Mirror native-video FIFO order onto node metadata (live store is primary for badges).
    useEffect(() => {
        const syncQueueLabels = () => {
            const snap = getNativeVideoQueueSnapshot();
            const nodeIds = new Set(snap.map((job) => job.targetNodeId));
            setNodes((prev) => {
                let changed = false;
                const next = prev.map((node) => {
                    const job = nodeIds.has(node.id) ? pickNativeVideoQueueEntryForNode(snap, node.id) : undefined;
                    const prevPos = node.metadata?.nativeVideoQueuePosition;
                    const prevTotal = node.metadata?.nativeVideoQueueTotal;
                    const prevPhase = node.metadata?.nativeVideoQueuePhase;
                    if (!job) {
                        if (prevPos == null && prevTotal == null && !prevPhase) return node;
                        changed = true;
                        return {
                            ...node,
                            metadata: {
                                ...node.metadata,
                                nativeVideoQueuePosition: undefined,
                                nativeVideoQueueTotal: undefined,
                                nativeVideoQueuePhase: undefined,
                            },
                        };
                    }
                    if (prevPos === job.position && prevTotal === job.total && prevPhase === job.phase) return node;
                    changed = true;
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            nativeVideoQueuePosition: job.position,
                            nativeVideoQueueTotal: job.total,
                            nativeVideoQueuePhase: job.phase,
                        },
                    };
                });
                return changed ? next : prev;
            });
        };
        syncQueueLabels();
        return subscribeNativeVideoQueue(syncQueueLabels);
    }, []);

    const isNodeGeneratingRef = useRef(isNodeGenerating);
    useEffect(() => {
        isNodeGeneratingRef.current = isNodeGenerating;
    }, [isNodeGenerating]);

    // 定时生成调度器：每秒扫描带 scheduledAt 的节点，到点后走与手动点击完全相同的生成入口。
    // 🔴 只在「到点 + 容忍窗口内」补跑：过期太久的排期一律不生成（否则隔夜打开项目 = 批量扣费）。
    //    判断口径见 `schedule-guard.ts`，打开项目时还会再清洗一遍陈旧排期（双保险）。
    const scheduleClaimRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        const timer = window.setInterval(() => {
            const now = Date.now();
            const due = nodesRef.current.filter((node) => isScheduleDueToRun(node.metadata?.scheduledAt, now));
            if (!due.length) return;
            for (const node of due) {
                if (scheduleClaimRef.current.has(node.id)) continue;
                if (isNodeGeneratingRef.current(node.id)) continue;
                scheduleClaimRef.current.add(node.id);
                window.setTimeout(() => scheduleClaimRef.current.delete(node.id), 120_000);
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, scheduledAt: undefined } } : item)));
                const mode: CanvasNodeGenerationMode = node.metadata?.generationMode || (node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image");
                const prompt = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
                void generateNodeRef.current?.(node.id, mode, prompt);
            }
        }, 1000);
        return () => window.clearInterval(timer);
    }, []);

    // 恢复流程只跑一次，`message` / `t` 不能进 effect 依赖数组（引用一变就会整项目重开）；
    // 用 ref 拿最新引用，既拿到最新文案，也不会把恢复流程重新触发一遍。
    const restoreNoticeRef = useRef<(recovered: number) => void>(() => {});
    useEffect(() => {
        restoreNoticeRef.current = (recovered: number) => {
            if (recovered > 0) message.success(t("canvas.mediaRecover.recoveredMany", { count: recovered }));
        };
    }, [message, t]);

    useEffect(() => {
        if (!hydrated) return;
        setProjectLoaded(false);
        const project = openProject(projectId);
        if (!project) {
            navigate("/canvas", { replace: true });
            return;
        }

        const thumbAbort = new AbortController();
        persistMutedRef.current = true;
        pauseCanvasStorePersist();
        const restore = async () => {
            // Fast hydrate: primary media only âdo not block first paint on every history blob.
            // `widenLegacyScriptNodes`：老画布里的脚本节点还停在旧默认宽 760（配置态挤成三行），
            // 一次性加宽到 1520；有下游紧贴右侧时不动，避免盖住铺链路出来的视频节点。
            // 🔴 首屏**不等**全量媒体恢复：大项目那一步要十几秒以上，等它画布就一直空着（用户看到的是骨架屏）。
            // 也不能到点就把原始节点直接画出来 —— 里面的 `blob:` URL 刷新后已经死了，画出来就是满屏
            // `ERR_FILE_NOT_FOUND` + 破图。现在的口径：先画「死 blob 已清空、媒体标成恢复中」的节点，
            // 再每恢复完一个节点就贴回去（见下方 onNode）。
            // 🔴 打开项目先丢掉过期排期：调度器的老口径是「过期就补跑」，
            // 一个画布攒了几百条历史排期的话，隔夜打开一次画布就是几百次付费生成。
            // 现在超过容忍窗口一律丢弃（不生成、不扣费），见 `schedule-guard.ts`。
            const scheduleCleaned = dropStaleSchedules(resetInterruptedGeneration(project.nodes));
            if (scheduleCleaned.dropped.length) {
                console.warn(`[canvas] 已丢弃 ${scheduleCleaned.dropped.length} 个过期排期（不会自动生成、不产生费用）`, scheduleCleaned.dropped.slice(0, 10));
            }
            const restoredBase = widenLegacyScriptNodes(
                markRestoringMedia(scheduleCleaned.nodes).map((node) =>
                    node.type === CanvasNodeType.Chat && (node.height === 520 || node.height === 1040 || node.width === 420) ? { ...node, width: 840, height: 1387 } : node.type === CanvasNodeType.Text && node.height === 240 ? { ...node, height: 480 } : node,
                ),
            );
            setNodes(restoredBase);
            setConnections(project.connections);
            setChatSessions(project.chatSessions || []);
            setActiveChatId(project.activeChatId || null);
            setBackgroundMode(project.backgroundMode);
            setShowImageInfo(project.showImageInfo || false);
            setViewport(project.viewport);
            // 已恢复项目视口：禁止后面 ResizeObserver 首屏居中把它盖回「世界中心」。
            didInitialCenterRef.current = true;
            historyRef.current = { past: [], future: [] };
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
            lastHistoryRef.current = {
                nodes: restoredBase,
                connections: project.connections,
                chatSessions: project.chatSessions || [],
                activeChatId: project.activeChatId || null,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
            };
            setHistoryState({ canUndo: false, canRedo: false });
            setProjectLoaded(true);

            // 渐进恢复：每恢复完一个节点贴一次（120ms 合批，几百个节点也不会把 setState 打爆）。
            let flushTimer = 0;
            const pendingMedia = new Map<string, CanvasNodeData>();
            const flushMedia = () => {
                flushTimer = 0;
                if (pendingMedia.size === 0) return;
                const batch = [...pendingMedia.values()];
                pendingMedia.clear();
                if (thumbAbort.signal.aborted) return;
                setNodes((prev) => clearRestoringMedia(applyHydratedMedia(prev, batch)));
            };
            // 兜底：迟迟没恢复出内容的节点到点收成 error，别让「恢复中」永久转圈；
            // 之后真读回来时下面的合并会把状态改回 success。
            const settleTimer = window.setTimeout(() => {
                if (thumbAbort.signal.aborted) return;
                setNodes((prev) => settleRestoringMedia(prev));
            }, PROJECT_MEDIA_RESTORE_SETTLE_MS);

            const hydratedMediaNodes = await hydrateCanvasImages(restoredBase, {
                mode: "fast",
                onNode: (node) => {
                    if (thumbAbort.signal.aborted) return;
                    pendingMedia.set(node.id, node);
                    if (!flushTimer) flushTimer = window.setTimeout(flushMedia, 120);
                },
            }).catch((error) => {
                console.warn("[canvas] 项目媒体恢复失败，先保留原始节点", error);
                return restoredBase;
            });
            // 气泡成片依赖节点 storageKey / sourceNodeId：须在画布媒体 hydrate 之后再贴 URL。
            const restoredNodes = await hydrateChatNodeMessageMedia(hydratedMediaNodes).catch((error) => {
                console.warn("[canvas] 对话气泡媒体恢复失败，先保留节点", error);
                return hydratedMediaNodes;
            });
            window.clearTimeout(settleTimer);
            if (flushTimer) window.clearTimeout(flushTimer);
            flushTimer = 0;
            if (thumbAbort.signal.aborted) return;
            flushMedia();
            const settledNodes = settleRestoringMedia(clearRestoringMedia(applyHydratedMedia(nodesRef.current, restoredNodes)));
            setNodes(settledNodes);
            if (lastHistoryRef.current) {
                lastHistoryRef.current = { ...lastHistoryRef.current, nodes: settleRestoringMedia(clearRestoringMedia(applyHydratedMedia(lastHistoryRef.current.nodes, restoredNodes))) };
            }

            // Fast path finished — allow a single coalesced persist. Background media work below
            // still mutates nodes, but store writes are debounced/coalesced + fingerprint-skipped.
            persistMutedRef.current = false;
            // 🔴 用 connectionsRef：首开恢复期间用户若已连线，写回闭包里的 `project.connections` 会把新线盖掉。
            updateProject(projectId, {
                nodes: settledNodes,
                connections: connectionsRef.current,
                chatSessions: chatSessionsRef.current,
                activeChatId: project.activeChatId || null,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
                viewport: viewportRef.current,
            });
            resumeCanvasStorePersist();
            // 首屏恢复结束立刻落盘：否则用户马上改两下就刷新，会撞上大库 1–4s 防抖窗口丢进度。
            void flushCanvasStorePersist({ urgent: true });

            // 🔴 找回（**不生成、不花钱**）：`hydrateCanvasImages` 走的是带缓存的 resolveImageUrl，
            // 缓存里那条 object URL 一旦被 revoke，之后每次「恢复」都会拿到同一个死 URL ——
            // 节点永远显示「缓存已失效」，用户只能点重试 → 重新生成。
            // 这里强制重读本地字节重建一次 URL，把还能找回的全部找回来；剩下的才是真没了。
            void (async () => {
                if (thumbAbort.signal.aborted) return;
                // 配额快满时提醒一次（不会自动清理任何字节）：浏览器清存储会直接吃掉这些本地片。
                const storageHealth = await warnStoragePressure();
                const recovery = await recoverMissingMedia(nodesRef.current).catch(() => null);
                if (!recovery || thumbAbort.signal.aborted) return;
                if (recovery.recovered > 0) {
                    const withChatMedia = await hydrateChatNodeMessageMedia(recovery.nodes).catch(() => recovery.nodes);
                    if (thumbAbort.signal.aborted) return;
                    setNodes((prev) => applyHydratedMedia(prev, withChatMedia));
                    // 正向反馈：让用户看见「这是找回来的，不是重新生成的」。
                    restoreNoticeRef.current(recovery.recovered);
                }
                if (recovery.missingIds.length) {
                    // 只报数、不动手：绝不因为「找不到」就自动重新生成。
                    // 日志里带上存储健康度：下次再「丢了」，一眼能分清是**配额被浏览器清掉**还是**写盘失败**。
                    const storageText = storageHealth && storageHealth.quota
                        ? `存储 ${storageHealth.persisted ? "已持久化" : "未持久化"}，已用 ${formatStorageBytes(storageHealth.usage)} / ${formatStorageBytes(storageHealth.quota)}（${Math.round(storageHealth.ratio * 100)}%）`
                        : "存储用量未知";
                    console.warn(`[canvas] 媒体体检：本地找回 ${recovery.recovered} 个，仍有 ${recovery.missingIds.length} 个本地无字节（未发起任何生成；${storageText}）`, recovery.missingIds.slice(0, 20));
                }
            })();

            // Background: chat image refs + remaining video/image history versions.
            void (async () => {
                if (thumbAbort.signal.aborted) return;
                const restoredSessions = await hydrateAssistantImages(project.chatSessions || []).catch((error) => {
                    console.warn("[canvas] 对话图片恢复失败，先跳过", error);
                    return project.chatSessions || [];
                });
                if (thumbAbort.signal.aborted) return;
                setChatSessions(restoredSessions);
                if (lastHistoryRef.current) {
                    lastHistoryRef.current = { ...lastHistoryRef.current, chatSessions: restoredSessions };
                }

                const fullNodes = await hydrateCanvasMediaDeferred(restoredNodes, thumbAbort.signal).catch((error) => {
                    console.warn("[canvas] 历史版本媒体补全失败，忽略", error);
                    return restoredNodes;
                });
                if (thumbAbort.signal.aborted) return;
                setNodes((prev) => {
                    const byId = new Map(fullNodes.map((node) => [node.id, node]));
                    const merged = prev.map((node) => {
                        const next = byId.get(node.id);
                        if (!next?.metadata?.images?.length) return node;
                        // 🔴 用户可能已在后台补全完成前「替换首图」：绝不能用打开时的旧 images/content 整表盖回去。
                        const liveImages = node.metadata?.images || [];
                        const livePrimaryId = node.metadata?.primaryImageId;
                        const openedImages = next.metadata?.images || [];
                        const liveIds = new Set(liveImages.map((image) => image.id));
                        const mergedImages = [
                            ...liveImages,
                            ...openedImages.filter((image) => image?.id && !liveIds.has(image.id)),
                        ];
                        const liveHasPrimary =
                            Boolean(livePrimaryId) && mergedImages.some((image) => image.id === livePrimaryId);
                        return {
                            ...node,
                            metadata: {
                                ...node.metadata,
                                content: node.metadata?.content || next.metadata?.content,
                                storageKey: node.metadata?.storageKey || next.metadata?.storageKey,
                                thumbnailContent: node.metadata?.thumbnailContent || next.metadata?.thumbnailContent,
                                thumbnailStorageKey: node.metadata?.thumbnailStorageKey || next.metadata?.thumbnailStorageKey,
                                images: mergedImages.length ? mergedImages : openedImages,
                                primaryImageId: liveHasPrimary ? livePrimaryId : node.metadata?.primaryImageId || next.metadata?.primaryImageId,
                            },
                        };
                    });
                    // 🔴 历史版本补全也走完了：还挂着「恢复中」的单图说明字节真的读不出来，
                    // 到点必须判 error，否则那张历史版本会永久显示「正在读取本地文件」。
                    // 先 clear 再 settle：full hydrate 会把「本就可见」的槽位带着旧 loading 带回来，
                    // 只 settle 不看可见性的话，这些已经能显示的版本会被误判成 error。
                    return settleRestoringMedia(clearRestoringMedia(merged));
                });
            })();

            // Legacy projects: generate missing thumbnails in the background without blocking the canvas.
            void backfillCanvasImageThumbnails(
                restoredNodes,
                (nodeId, patch) => {
                    if (thumbAbort.signal.aborted) return;
                    setNodes((prev) =>
                        prev.map((node) => {
                            if (node.id !== nodeId) return node;
                            // Skip if the user already has a newer thumbnail or cleared the media.
                            if (!node.metadata?.storageKey && !(node.metadata?.images || []).length) return node;
                            const images = patch.images
                                ? (node.metadata?.images || []).map((image) => {
                                      const next = patch.images?.find((item) => item.id === image.id);
                                      if (!next || image.thumbnailStorageKey) return image;
                                      return { ...image, thumbnailContent: next.thumbnailContent, thumbnailStorageKey: next.thumbnailStorageKey };
                                  })
                                : node.metadata?.images;
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    ...(node.metadata?.thumbnailStorageKey
                                        ? {}
                                        : {
                                              thumbnailContent: patch.thumbnailContent ?? node.metadata?.thumbnailContent,
                                              thumbnailStorageKey: patch.thumbnailStorageKey ?? node.metadata?.thumbnailStorageKey,
                                          }),
                                    ...(images ? { images } : {}),
                                },
                            };
                        }),
                    );
                },
                thumbAbort.signal,
            ).catch((error) => {
                console.warn("[canvas] 缩略图后台补齐失败，忽略", error);
            });
        };
        void restore().catch((error) => {
            // 最后一道保险：restore 自身出任何意外都必须把画布放出来，不能停在骨架屏。
            console.error("[canvas] 项目恢复失败，强制放行画布", error);
            persistMutedRef.current = false;
            resumeCanvasStorePersist();
            setProjectLoaded(true);
        });
        return () => {
            thumbAbort.abort();
            persistMutedRef.current = false;
            resumeCanvasStorePersist();
        };
    }, [hydrated, navigate, openProject, projectId, updateProject]);

    useEffect(() => {
        if (!projectLoaded || applyingHistoryRef.current || historyPausedRef.current) return;
        const next = createHistoryEntry();
        const previous = lastHistoryRef.current;
        if (
            previous?.nodes === next.nodes &&
            previous.connections === next.connections &&
            previous.chatSessions === next.chatSessions &&
            previous.activeChatId === next.activeChatId &&
            previous.backgroundMode === next.backgroundMode &&
            previous.showImageInfo === next.showImageInfo
        )
            return;

        if (historyCommitTimerRef.current) clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = setTimeout(() => {
            const current = createHistoryEntry();
            const last = lastHistoryRef.current;
            if (!last) return;
            historyRef.current.past = [...historyRef.current.past.slice(-49), last];
            historyRef.current.future = [];
            setHistoryState({ canUndo: true, canRedo: false });
            lastHistoryRef.current = current;
            historyCommitTimerRef.current = null;
        }, 180);

        return () => {
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
        };
    }, [activeChatId, backgroundMode, chatSessions, connections, createHistoryEntry, nodes, projectLoaded, showImageInfo]);

    // Debounce project JSON sync — the persisted library can be tens of MB, and every
    // updateProject triggers a full stringify. Drag already pauses via historyPausedRef;
    // open/hydrate mutes via persistMutedRef; this also coalesces heal/thumbnail bursts.
    useEffect(() => {
        if (!projectLoaded || historyPausedRef.current || persistMutedRef.current) return;
        const timer = window.setTimeout(() => {
            if (historyPausedRef.current || persistMutedRef.current) return;
        updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
        }, 800);
        return () => window.clearTimeout(timer);
    }, [activeChatId, backgroundMode, chatSessions, connections, nodes, projectId, projectLoaded, showImageInfo, updateProject]);

    /**
     * 刷新 / 关页 / 切后台前把活快照立刻写入 IndexedDB。
     * 这是「不点保存也能刷新保留进度」的最后一道闸：防抖窗口内刷新、hydrate 暂停写盘期间改过的内容，都靠这里兜住。
     * pagehide 比 beforeunload 更稳（移动端 / bfcache 也走它）；beforeunload 再补一刀给桌面 Chrome。
     */
    useEffect(() => {
        if (!projectLoaded) return;
        const flushLive = () => {
            // 🔴 即使 persistMuted（媒体恢复中）也要写：用户可能已经连线 / 铺链路，
            // 跳过的话刷新会滚回打开瞬间的旧快照。
            updateProject(projectId, {
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                chatSessions: chatSessionsRef.current,
                activeChatId,
                backgroundMode,
                showImageInfo,
                viewport: viewportRef.current,
            });
            void flushCanvasStorePersist({ urgent: true });
        };
        const onVisibility = () => {
            if (document.visibilityState === "hidden") flushLive();
        };
        window.addEventListener("pagehide", flushLive);
        window.addEventListener("beforeunload", flushLive);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("pagehide", flushLive);
            window.removeEventListener("beforeunload", flushLive);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [activeChatId, backgroundMode, projectId, projectLoaded, showImageInfo, updateProject]);

    /**
     * 播放器后台把「只有远程 URL」的成片补进 IndexedDB 后，把 storageKey 写回节点，
     * 避免刷新后又变回「能播不能下」。memoryKey = nodeId 或 `nodeId:imageId`。
     */
    useEffect(() => {
        const onHealed = (event: Event) => {
            const detail = (event as CustomEvent<CanvasVideoStorageHealedDetail>).detail;
            if (!detail?.memoryKey || !detail.storageKey) return;
            const [nodeId, imageId] = detail.memoryKey.split(":");
            if (!nodeId) return;
            setNodes((prev) => {
                let changed = false;
                const next = prev.map((node) => {
                    if (node.id !== nodeId) return node;
                    if (imageId && imageId !== "primary") {
                        const images = (node.metadata?.images || []).map((image) => {
                            if (image.id !== imageId) return image;
                            const sameKey = image.storageKey === detail.storageKey;
                            const nextContent = detail.content || image.content;
                            const contentChanged = Boolean(detail.content) && detail.content !== image.content;
                            const clearingRestore = Boolean(image.mediaRestoring || image.status === "loading" || image.status === "error");
                            if (sameKey && !contentChanged && !clearingRestore) return image;
                            changed = true;
                            return {
                                ...image,
                                storageKey: detail.storageKey,
                                content: nextContent,
                                bytes: detail.bytes || image.bytes,
                                mimeType: detail.mimeType || image.mimeType,
                                status: "success" as const,
                                mediaRestoring: undefined,
                                errorDetails: undefined,
                            };
                        });
                        const nodeClearing = Boolean(node.metadata?.mediaRestoring || node.metadata?.status === "loading");
                        if (!changed && !nodeClearing) return node;
                        changed = true;
                        return {
                            ...node,
                            metadata: {
                                ...node.metadata,
                                images,
                                ...(nodeClearing || detail.content
                                    ? {
                                          content: detail.content || node.metadata?.content,
                                          status: "success" as const,
                                          mediaRestoring: undefined,
                                          errorDetails: undefined,
                                      }
                                    : {}),
                            },
                        };
                    }
                    const sameKey = node.metadata?.storageKey === detail.storageKey;
                    const nextContent = detail.content || node.metadata?.content;
                    const contentChanged = Boolean(detail.content) && detail.content !== node.metadata?.content;
                    const clearingRestore = Boolean(node.metadata?.mediaRestoring || node.metadata?.status === "loading" || node.metadata?.status === "error");
                    if (sameKey && !contentChanged && !clearingRestore) return node;
                    changed = true;
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            storageKey: detail.storageKey,
                            content: nextContent,
                            bytes: detail.bytes || node.metadata?.bytes,
                            mimeType: detail.mimeType || node.metadata?.mimeType,
                            status: "success" as const,
                            mediaRestoring: undefined,
                            errorDetails: undefined,
                        },
                    };
                });
                return changed ? next : prev;
            });
        };
        window.addEventListener(CANVAS_VIDEO_STORAGE_HEALED_EVENT, onHealed);
        return () => window.removeEventListener(CANVAS_VIDEO_STORAGE_HEALED_EVENT, onHealed);
    }, [setNodes]);

    /**
     * 画布图从 storageKey 重建出活 blob 后写回 content / 清恢复标记。
     * 否则节点上看得到图，引用 chip 和双击放大仍拿不到可见 URL（2026-12-08）。
     */
    useEffect(() => {
        const onRestored = (event: Event) => {
            const detail = (event as CustomEvent<CanvasImageContentRestoredDetail>).detail;
            const key = String(detail?.storageKey || "").trim();
            const content = String(detail?.content || "").trim();
            if (!key || !content) return;
            setNodes((prev) => {
                let changed = false;
                const next = prev.map((node) => {
                    const meta = node.metadata;
                    if (!meta) return node;
                    let nodeChanged = false;
                    const images = (meta.images || []).map((image) => {
                        if (image.storageKey !== key && image.thumbnailStorageKey !== key) return image;
                        if (image.content === content && !image.mediaRestoring && image.status !== "loading" && image.status !== "error") return image;
                        nodeChanged = true;
                        return {
                            ...image,
                            content: image.storageKey === key || !image.content ? content : image.content,
                            thumbnailContent: image.thumbnailStorageKey === key ? content : image.thumbnailContent,
                            status: "success" as const,
                            mediaRestoring: undefined,
                            errorDetails: undefined,
                        };
                    });
                    const keyHit = meta.storageKey === key || meta.thumbnailStorageKey === key;
                    const needClear = Boolean(meta.mediaRestoring || meta.status === "loading" || meta.status === "error");
                    const contentMissing = !meta.content || isDeadBlobUrl(meta.content);
                    if (!keyHit && !nodeChanged) return node;
                    if (keyHit && !contentMissing && !needClear && !nodeChanged) return node;
                    changed = true;
                    return {
                        ...node,
                        metadata: {
                            ...meta,
                            ...(nodeChanged ? { images } : {}),
                            ...(keyHit
                                ? {
                                      content: meta.storageKey === key || contentMissing ? content : meta.content,
                                      thumbnailContent: meta.thumbnailStorageKey === key ? content : meta.thumbnailContent,
                                      status: "success" as const,
                                      mediaRestoring: undefined,
                                      errorDetails: undefined,
                                  }
                                : needClear
                                  ? { status: "success" as const, mediaRestoring: undefined, errorDetails: undefined }
                                  : {}),
                        },
                    };
                });
                return changed ? next : prev;
            });
        };
        window.addEventListener(CANVAS_IMAGE_CONTENT_RESTORED_EVENT, onRestored);
        return () => window.removeEventListener(CANVAS_IMAGE_CONTENT_RESTORED_EVENT, onRestored);
    }, [setNodes]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (!projectLoaded || persistMutedRef.current) return;
        if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        // Viewport-only patches still rewrite the whole multi-MB library — wait until pan/zoom settles.
        viewportSaveTimerRef.current = setTimeout(() => {
            if (persistMutedRef.current) return;
            updateProject(projectId, { viewport: viewportRef.current });
            viewportSaveTimerRef.current = null;
        }, 2000);
        return () => {
            if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        };
    }, [projectId, projectLoaded, updateProject, viewport]);

    useEffect(() => {
        draftMetaRef.current = draftMeta;
    }, [draftMeta]);

    useEffect(() => {
        draftSavingRef.current = draftSaving;
    }, [draftSaving]);

    useEffect(() => {
        let cancelled = false;
        setDraftMeta(null);
        setDraftPickerHandle(null);
        setDraftPickerDirectory(null);
        setDraftDialogOpen(false);
        if (!projectId) return;
        void (async () => {
            const [meta, directory, handle] = await Promise.all([getCanvasDraftMeta(projectId), getCanvasDraftDirectory(projectId), getCanvasDraftHandle(projectId)]);
            if (cancelled) return;
            setDraftMeta(meta);
            // 刷新后把已绑定的文件夹/文件句柄灌回内存，保存时直接覆盖，不要再偷偷调选择器（Modal 下常不弹窗却一直转圈）。
            if (directory) setDraftPickerDirectory(directory);
            if (handle) setDraftPickerHandle(handle);
        })();
        return () => {
            cancelled = true;
        };
    }, [projectId]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        nodeByIdRef.current = new Map(nodes.map((node) => [node.id, node]));
        chatSessionsRef.current = chatSessions;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        hoveredNodeIdRef.current = hoveredNodeId;
        toolbarNodeIdRef.current = toolbarNodeId;
        viewportRef.current = viewport;
        connectingParamsRef.current = connectingParams;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [nodes, chatSessions, connections, selectedNodeIds, hoveredNodeId, toolbarNodeId, viewport, connectingParams, connectionTargetNodeId, pendingConnectionCreate]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    /**
     * Re-resolve media that was unreadable while the bound local folder had no permission.
     * Runs on every successful (re-)authorization so the canvas recovers without a page reload —
     * media fields only, so the viewport, undo history, and in-progress edits are left untouched.
     */
    const rehydrateLocalMedia = useCallback(async () => {
        const currentNodes = nodesRef.current;
        if (currentNodes.length) {
            const restoredMedia = await hydrateCanvasImages(currentNodes, { mode: "fast" });
            const restored = await hydrateChatNodeMessageMedia(restoredMedia).catch(() => restoredMedia);
            setNodes((prev) => applyHydratedMedia(prev, restored));
        }
        const sessions = chatSessionsRef.current;
        if (!sessions.length) return;
        const restoredSessions = await hydrateAssistantImages(sessions);
        setChatSessions(restoredSessions);
        if (lastHistoryRef.current) {
            lastHistoryRef.current = { ...lastHistoryRef.current, chatSessions: restoredSessions };
        }
    }, []);

    useEffect(() => subscribeLocalMediaLibraryAccess(() => void rehydrateLocalMedia()), [rehydrateLocalMedia]);

    /**
     * 「成片只留远程 URL、没落进本地库」必须当场让用户知道（2026-12-07「怎么又丢我生成的视频了」）。
     *
     * `storeGeneratedVideo` 在落库失败时会退回「只留 URL、storageKey 为空」—— 钱已经花了，不能把
     * 成片整个丢掉，但用户毫不知情的话，下次刷新就是黑屏 +「正在读取本地文件」，而库里**从来没有过
     * 副本**，所以「媒体体检」永远是「本地找回 0 个」。这里订阅一次并节流：批量生成几十条时只弹
     * 一条汇总，直接告诉用户现在就下载。
     */
    const notPersistedRef = useRef<{ local: number; remote: number; timer: number }>({ local: 0, remote: 0, timer: 0 });
    useEffect(() => {
        const off = onMediaNotPersisted((detail) => {
            const bucket = notPersistedRef.current;
            if (detail.reason === "local-gateway") bucket.local += 1;
            else bucket.remote += 1;
            console.warn("[canvas] 成片没有落进本地库（只保留远程地址）", detail);
            if (bucket.timer) return;
            bucket.timer = window.setTimeout(() => {
                const { local } = bucket;
                const total = local + bucket.remote;
                bucket.local = 0;
                bucket.remote = 0;
                bucket.timer = 0;
                if (!total) return;
                // 全部都是本机网关地址时说得更具体：那个地址网关一重启就是死链。
                message.warning(t(local === total ? "canvas.storage.notPersistedLocal" : "canvas.storage.notPersisted", { count: total }), 10);
            }, 900);
        });
        return () => {
            off();
            const bucket = notPersistedRef.current;
            if (bucket.timer) {
                window.clearTimeout(bucket.timer);
                bucket.timer = 0;
            }
            bucket.local = 0;
            bucket.remote = 0;
        };
    }, [message, t]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
            // 仅「从未恢复过项目视口」时才落到世界中心；打开项目后 didInitialCenterRef 已 true。
            if (!didInitialCenterRef.current) {
                didInitialCenterRef.current = true;
                setViewport({ x: rect.width / 2, y: rect.height / 2, k: 1 });
            }
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, []);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const getCreateNodePosition = useCallback(() => mouseWorldRef.current || getCanvasCenter(), [getCanvasCenter]);

    /**
     * 粘贴用的落点。
     *
     * `mouseWorldRef` 由**window 级** mousemove 更新，所以指针停在右侧面板 / 工具栏上时，
     * 它记的是「侧栏那一列对应的世界坐标」——直接在粘贴时用它，节点会落在可视区外面，
     * 用户看到的现象就是「粘贴了但什么都没有」。这里把落点夹回画布可视范围，超出就用视口中心。
     */
    const getPastePosition = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        const world = mouseWorldRef.current;
        if (rect && world) {
            const topLeft = screenToCanvas(rect.left, rect.top);
            const bottomRight = screenToCanvas(rect.right, rect.bottom);
            if (world.x >= topLeft.x && world.x <= bottomRight.x && world.y >= topLeft.y && world.y <= bottomRight.y) return world;
        }
        return getCanvasCenter();
    }, [getCanvasCenter, screenToCanvas]);

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, []);

    const keepNodeToolbar = useCallback(
        (nodeId: string) => {
            if (nodeDraggingRef.current || nodeImageSettingsOpen || !selectedNodeIdsRef.current.has(nodeId)) return;
            setToolbarNodeId(nodeId);
        },
        [nodeImageSettingsOpen],
    );

    const hideNodeToolbar = useCallback(() => {}, []);

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            if (current.nodeId === targetNodeId) return;

            const nodesSnapshot = nodesRef.current;
            const pairs = resolveConnectionPairs(current.nodeId, targetNodeId, nodesSnapshot, current.handleType);
            if (!pairs.length) {
                const anchor = nodesSnapshot.find((node) => node.id === current.nodeId);
                const target = nodesSnapshot.find((node) => node.id === targetNodeId);
                const emptyGroup = (anchor?.type === CanvasNodeType.Group && getGroupMemberNodes(anchor.id, nodesSnapshot).length === 0) || (target?.type === CanvasNodeType.Group && getGroupMemberNodes(target.id, nodesSnapshot).length === 0);
                message.warning(t(emptyGroup ? "canvas.projectPage.emptyGroupConnection" : "canvas.projectPage.configConnection"));
                return;
            }

            setConnections((prev) => {
                const existing = new Set(prev.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), fromNodeId: pair.fromNodeId, toNodeId: pair.toNodeId }));
                const next = additions.length ? [...prev, ...additions] : prev;
                // 立刻同步 ref：否则紧跟着的 nodes flush 仍会读到旧连线并写进 IndexedDB。
                connectionsRef.current = next;
                return next;
            });

            /**
             * 连线即拾取：把视频 / 图片接进视频合并节点，就直接进它的时间线。
             *
             * 这是「选中合并节点按 X，再逐个点素材节点」那条路的落点 —— 保留 X 的批量拾取手感，
             * 又不用再额外点一次「拾取画布素材」。反向（从时间线移出）在 `deleteConnection` /
             * 节点内「移出时间线」里做，两边对称才不会出现「有线但没段 / 有段但没线」。
             */
            const clipAdds = pairs.flatMap((pair) => {
                const target = nodesSnapshot.find((node) => node.id === pair.toNodeId);
                const source = nodesSnapshot.find((node) => node.id === pair.fromNodeId);
                if (target?.type !== CanvasNodeType.VideoMerge || !source || !isVideoMergeSourceNode(source)) return [];
                return [{ mergeId: target.id, source }];
            });
            if (clipAdds.length) {
                setNodes((prev) =>
                    prev.map((node) => {
                        const adds = clipAdds.filter((item) => item.mergeId === node.id);
                        if (!adds.length) return node;
                        const clips = node.metadata?.videoMergeClips || [];
                        const known = new Set(clips.map((clip) => clip.nodeId));
                        const appended = [...clips];
                        for (const { source } of adds) {
                            if (known.has(source.id)) continue;
                            const created = videoMergeClipFromNode(source);
                            if (!created) continue;
                            known.add(source.id);
                            appended.push(created);
                        }
                        return appended.length === clips.length ? node : { ...node, metadata: { ...node.metadata, videoMergeClips: appended } };
                    }),
                );
            }

            // Annotate âImage: load the first linked image into the annotate node.
            for (const { fromNodeId, toNodeId } of pairs) {
                const fromNode = nodesSnapshot.find((node) => node.id === fromNodeId);
                const toNode = nodesSnapshot.find((node) => node.id === toNodeId);
                const annotateTarget = toNode?.type === CanvasNodeType.Annotate ? toNode : fromNode?.type === CanvasNodeType.Annotate ? fromNode : null;
                const imageSource = annotateTarget ? (annotateTarget.id === toNodeId ? fromNode : toNode) : null;
                const sourceMeta = imageSource?.metadata;
                const canLoadIntoAnnotate = annotateTarget && imageSource && imageSource.id !== annotateTarget.id && (imageSource.type === CanvasNodeType.Image || imageSource.type === CanvasNodeType.Annotate) && Boolean(sourceMeta?.content);
                if (!canLoadIntoAnnotate || !sourceMeta) continue;

                const primary = sourceMeta.images?.find((image) => image.id === (sourceMeta.primaryImageId || sourceMeta.images?.[0]?.id) && image.content);
                const content = primary?.content || sourceMeta.content;
                const storageKey = primary?.storageKey || sourceMeta.storageKey;
                const thumbnailContent = primary?.thumbnailContent || sourceMeta.thumbnailContent;
                const thumbnailStorageKey = primary?.thumbnailStorageKey || sourceMeta.thumbnailStorageKey;
                const naturalWidth = primary?.naturalWidth || sourceMeta.naturalWidth || imageSource.width;
                const naturalHeight = primary?.naturalHeight || sourceMeta.naturalHeight || imageSource.height;
                const bytes = primary?.bytes || sourceMeta.bytes || 0;
                const mimeType = primary?.mimeType || sourceMeta.mimeType || "image/png";
                const size = fitNodeSize(naturalWidth || annotateTarget.width, naturalHeight || annotateTarget.height, Math.max(annotateTarget.width, 320), Math.max(annotateTarget.height, 240));
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === annotateTarget.id
                            ? {
                                  ...node,
                                  position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                                  ...size,
                                  metadata: {
                                      ...node.metadata,
                                      content,
                                      storageKey,
                                      thumbnailContent,
                                      thumbnailStorageKey,
                                      naturalWidth,
                                      naturalHeight,
                                      bytes,
                                      mimeType,
                                      status: NODE_STATUS_SUCCESS,
                                      errorDetails: undefined,
                                      annotations: content === node.metadata?.content ? node.metadata?.annotations || [] : [],
                                  },
                              }
                            : node,
                    ),
                );
                break;
            }
            setContextMenu(null);
        },
        [message, t],
    );

    const createConnectedNode = useCallback(
        (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio | CanvasNodeType.Merge, pending: PendingConnectionCreate) => {
            const metadata = type === CanvasNodeType.Config ? { model: effectiveConfig.imageModel || effectiveConfig.model, size: effectiveConfig.size, count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count) } : undefined;
            const newNode = createCanvasNode(type, pending.position, metadata);
            const connection = normalizeConnection(pending.connection.nodeId, newNode.id, [...nodesRef.current, newNode], pending.connection.handleType);
            if (!connection) {
                message.warning(t("canvas.projectPage.configConnection"));
                return;
            }
            setNodes((prev) => [...prev, newNode]);
            setConnections((prev) => [...prev, { id: nanoid(), ...connection }]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.Merge) setDialogNodeId(newNode.id);
            setPendingConnectionCreate(null);
            setConnecting(null);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message, setConnecting, t],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
    }, [setConnecting]);

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const world = screenToCanvas(clientX, clientY);
            const scale = Math.max(viewportRef.current.k, 0.05);
            const padding = CONNECTION_NODE_HIT_PADDING / scale;
            const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
            let isNearNode = false;
            let bestNodeId: string | null = null;
            let bestPriority = Number.POSITIVE_INFINITY;

            [...nodesRef.current].reverse().forEach((node) => {
                const anchor = getConnectionTargetAnchor(node, current);
                const dx = world.x - anchor.x;
                const dy = world.y - anchor.y;
                const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
                const hitsInside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
                const hitsExpanded = world.x >= node.position.x - padding && world.x <= node.position.x + node.width + padding && world.y >= node.position.y - padding && world.y <= node.position.y + node.height + padding;

                if (!hitsHandle && !hitsInside && !hitsExpanded) return;
                isNearNode = true;
                if (node.id === current.nodeId || !canConnectNodes(current.nodeId, node.id, nodesRef.current, current.handleType)) return;

                const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
                if (priority < bestPriority) {
                    bestNodeId = node.id;
                    bestPriority = priority;
                }
            });

            return { nodeId: bestNodeId, isNearNode };
        },
        [screenToCanvas],
    );

    // Nodes that recently left the viewport stay mounted for a short grace period. Without it,
    // small back-and-forth pans/zooms repeatedly mount/unmount edge nodes, which re-decodes
    // their images/videos every time — the main "many images feel laggy" culprit.
    const visibleNodesGraceRef = useRef<Map<string, number>>(new Map());
    const visibleNodes = useMemo(() => {
        const padding = 280;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const viewLeft = -viewport.x / viewport.k - padding;
        const viewTop = -viewport.y / viewport.k - padding;
        const viewRight = viewLeft + width / viewport.k + padding * 2;
        const viewBottom = viewTop + height / viewport.k + padding * 2;

        const GRACE_MS = 2000;
        const now = Date.now();
        const history = visibleNodesGraceRef.current;
        const inView = new Set<string>();
        const result = nodes.filter((node) => {
            const inViewport = node.position.x + node.width > viewLeft && node.position.x < viewRight && node.position.y + node.height > viewTop && node.position.y < viewBottom;
            if (inViewport) {
                inView.add(node.id);
                return true;
            }
            const lastSeen = history.get(node.id);
            return Boolean(lastSeen && now - lastSeen < GRACE_MS);
        });
        const nextHistory = new Map<string, number>();
        for (const id of inView) nextHistory.set(id, now);
        for (const [id, ts] of history) {
            if (!inView.has(id) && now - ts < GRACE_MS) nextHistory.set(id, ts);
        }
        visibleNodesGraceRef.current = nextHistory;
        return result;
    }, [nodes, size.height, size.width, viewport.k, viewport.x, viewport.y]);

    const visibleConnections = useMemo(() => {
        const padding = 320;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const viewLeft = -viewport.x / viewport.k - padding;
        const viewTop = -viewport.y / viewport.k - padding;
        const viewRight = viewLeft + width / viewport.k + padding * 2;
        const viewBottom = viewTop + height / viewport.k + padding * 2;
        const nodeMap = new Map(nodes.map((node) => [node.id, node]));

        return connections.filter((connection) => {
            const from = nodeMap.get(connection.fromNodeId);
            const to = nodeMap.get(connection.toNodeId);
            if (!from || !to) return false;
            const left = Math.min(from.position.x, to.position.x);
            const top = Math.min(from.position.y, to.position.y);
            const right = Math.max(from.position.x + from.width, to.position.x + to.width);
            const bottom = Math.max(from.position.y + from.height, to.position.y + to.height);
            return right > viewLeft && left < viewRight && bottom > viewTop && top < viewBottom;
        });
    }, [connections, nodes, size.height, size.width, viewport.k, viewport.x, viewport.y]);

    const getViewportScale = useCallback(() => viewportRef.current.k || 1, []);
    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

    const ensureNodeDragPaintSession = useCallback(() => {
        const drag = dragRef.current;
        const root = containerRef.current || document;
        const ids = drag.initialSelectedNodes.map((item) => item.id);
        if (!ids.length) return null;
        if (!drag.paintSession) {
            drag.paintSession = createNodeDragPaintSession(ids, connectionsRef.current, root);
        }
        return drag.paintSession;
    }, []);

    const paintLiveNodeDrag = useCallback(() => {
        const drag = dragRef.current;
        if (!drag.liveActive || !drag.initialSelectedNodes.length) return;
        const session = ensureNodeDragPaintSession();
        if (!session) return;
        paintNodeDragLive(
            { dx: drag.liveDx, dy: drag.liveDy, baseById: drag.initialById },
            session,
            (id) => nodeByIdRef.current.get(id),
            drag.liveDropTargetId,
            containerRef.current || document,
        );
    }, [ensureNodeDragPaintSession]);

    // CSS vars survive React style commits; still re-paint / refresh handles after alt-copy mounts.
    useLayoutEffect(() => {
        const drag = dragRef.current;
        if (!drag.liveActive) return;
        const ids = drag.initialSelectedNodes.map((item) => item.id);
        if (drag.paintSession && ids.some((id) => !drag.paintSession!.nodeEls.has(id))) {
            refreshNodeDragPaintSession(drag.paintSession, ids, connectionsRef.current, containerRef.current || document);
        }
        paintLiveNodeDrag();
    }, [nodes, connections, paintLiveNodeDrag]);
    // The toolbar follows a single selected node selected by click, creation, marquee, or keyboard.
    // It stays hidden for multi-selection and while isNodeDragging is true.
    const singleSelectedNodeId = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
    const toolbarNode = (toolbarNodeId ? nodeById.get(toolbarNodeId) || null : null) || (singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null);
    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const cropNode = cropNodeId ? nodeById.get(cropNodeId) || null : null;
    const maskEditNode = maskEditNodeId ? nodeById.get(maskEditNodeId) || null : null;
    const annotateNode = annotateNodeId ? nodeById.get(annotateNodeId) || null : null;
    const textEditNode = textEditNodeId ? nodeById.get(textEditNodeId) || null : null;
    const splitNode = splitNodeId ? nodeById.get(splitNodeId) || null : null;
    const upscaleNode = upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null;
    const mjUpscaleNode = mjUpscaleNodeId ? nodeById.get(mjUpscaleNodeId) || null : null;
    const scaleNode = scaleNodeId ? nodeById.get(scaleNodeId) || null : null;
    const adjustNode = adjustNodeId ? nodeById.get(adjustNodeId) || null : null;
    const videoToolsNode = videoToolsNodeId ? nodeById.get(videoToolsNodeId) || null : null;
    const audioToolsNode = audioToolsNodeId ? nodeById.get(audioToolsNodeId) || null : null;
    const superResolveNode = superResolveNodeId ? nodeById.get(superResolveNodeId) || null : null;
    const angleNode = angleNodeId ? nodeById.get(angleNodeId) || null : null;
    const panoramaNode = panoramaNodeId ? nodeById.get(panoramaNodeId) || null : null;
    const previewNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    /**
     * 双击放大用的地址：跨机 / 刷新草稿后 `content` 常被 scrub，画布靠 storageKey 自愈显示，
     * 但弹窗以前只读 content → `open={Boolean(previewContent)}` 一直是 false（2026-12-08）。
     */
    const [previewContent, setPreviewContent] = useState("");
    useEffect(() => {
        if (!previewNode) {
            setPreviewContent("");
            return;
        }
        const batchImage = previewImageId ? previewNode.metadata?.images?.find((image) => image.id === previewImageId) : null;
        const direct = String(batchImage?.content || (!previewImageId ? previewNode.metadata?.content : "") || "").trim();
        if (direct && isUsableMediaUrl(direct) && !isDeadBlobUrl(direct)) {
            setPreviewContent(direct);
            return;
        }
        const key = String(
            batchImage?.storageKey ||
                batchImage?.thumbnailStorageKey ||
                (!previewImageId ? previewNode.metadata?.storageKey || previewNode.metadata?.thumbnailStorageKey : "") ||
                "",
        ).trim();
        if (!key) {
            const thumb = String(batchImage?.thumbnailContent || (!previewImageId ? previewNode.metadata?.thumbnailContent : "") || "").trim();
            setPreviewContent(thumb && isUsableMediaUrl(thumb) ? thumb : "");
            return;
        }
        let cancelled = false;
        setPreviewContent("");
        void refreshImageUrl(key)
            .then((url) => {
                if (!cancelled) setPreviewContent(url && isUsableMediaUrl(url) ? url : "");
            })
            .catch(() => {
                if (!cancelled) setPreviewContent("");
            });
        return () => {
            cancelled = true;
        };
    }, [previewNode, previewImageId, previewNode?.metadata?.content, previewNode?.metadata?.storageKey, previewNode?.metadata?.thumbnailContent, previewNode?.metadata?.thumbnailStorageKey, previewNode?.metadata?.images]);
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const groupChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId) map.set(groupId, (map.get(groupId) || 0) + 1);
        });
        return map;
    }, [nodes]);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        nodeIds.add(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            nodeIds.add(connection.fromNodeId);
            nodeIds.add(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections]);

    // Lazy per-node generation inputs (only Config/Merge nodes need them). Eager building
    // invalidates `renderNodePanel`/`renderNodeContentPanel` on every node/connection edit and
    // forces all nodes to re-render; compute on demand instead.
    const configInputsCacheRef = useRef<{ nodes: CanvasNodeData[]; connections: CanvasConnection[]; map: Map<string, NodeGenerationInput[]> } | null>(null);
    const getConfigInputs = useCallback(
        (nodeId: string) => {
            const cache = configInputsCacheRef.current;
            if (!cache || cache.nodes !== nodes || cache.connections !== connections) {
                configInputsCacheRef.current = { nodes, connections, map: new Map() };
            }
            const current = configInputsCacheRef.current!;
            const hit = current.map.get(nodeId);
            if (hit) return hit;
            const node = nodeById.get(nodeId);
            if (!node || (node.type !== CanvasNodeType.Config && node.type !== CanvasNodeType.Merge)) return [];
            const inputs = buildNodeGenerationInputs(nodeId, nodes, connections);
            current.map.set(nodeId, inputs);
            return inputs;
        },
        [connections, nodeById, nodes],
    );
    // Lazy, per-node mention references. Building this eagerly for every node is O(N²) over
    // connections and nodes, and the map's reference changing on any node/connection edit
    // invalidates `renderNodePanel` and forces EVERY node to re-render. Compute on demand and
    // cache per node, invalidating only when nodes/connections actually change.
    const mentionCacheRef = useRef<{ nodes: CanvasNodeData[]; connections: CanvasConnection[]; map: Map<string, ReturnType<typeof buildNodeMentionReferences>> } | null>(null);
    const getMentionReferences = useCallback(
        (nodeId: string) => {
            const cache = mentionCacheRef.current;
            if (!cache || cache.nodes !== nodes || cache.connections !== connections) {
                mentionCacheRef.current = { nodes, connections, map: new Map() };
            }
            const current = mentionCacheRef.current!;
            const hit = current.map.get(nodeId);
            if (hit) return hit;
            const node = nodeById.get(nodeId);
            if (!node) return EMPTY_REFERENCES;
            const refs = buildNodeMentionReferences(node, nodes, connections);
            current.map.set(nodeId, refs);
            return refs;
        },
        [connections, nodeById, nodes],
    );
    // 脚本节点：上游（连线接入）的文本，是「剧本原文」没手填时的兜底来源。与上面两个缓存同理，
    // 按节点懒计算，避免每次节点/连线变动把整张画布重算一遍。
    const scriptSourceCacheRef = useRef<{ nodes: CanvasNodeData[]; connections: CanvasConnection[]; map: Map<string, { text: string; count: number }> } | null>(null);
    const getScriptSource = useCallback(
        (nodeId: string) => {
            const cache = scriptSourceCacheRef.current;
            if (!cache || cache.nodes !== nodes || cache.connections !== connections) {
                scriptSourceCacheRef.current = { nodes, connections, map: new Map() };
            }
            const current = scriptSourceCacheRef.current!;
            const hit = current.map.get(nodeId);
            if (hit) return hit;
            const texts = buildNodeGenerationInputs(nodeId, nodes, connections)
                .filter((input) => input.type === "text" && Boolean(input.text?.trim()))
                .map((input) => (input.text || "").trim());
            const value = { text: texts.join("\n\n"), count: texts.length };
            current.map.set(nodeId, value);
            return value;
        },
        [connections, nodes],
    );
    /**
     * 脚本节点：「沿用资产」的候选来源 —— 画布上其它脚本节点，各自把「可沿用的资产」算出来。
     *
     * 缩略图从「引用条」那套预览里补（与资产池缩略图完全同源），这里只做一次 id → 地址的映射，
     * 不自己拼 storageKey → URL —— 那条链路有代理 / 本地缓存的坑，见项目备忘。
     */
    const getScriptInheritSources = useCallback(
        (targetId: string) => {
            const sources = collectScriptInheritSources({ targetId, nodes, connections });
            if (!sources.length) return [];
            return sources.map((source) => {
                const previews = new Map(getMentionReferences(source.nodeId).map((reference) => [reference.nodeId, reference.previewUrl]));
                return { ...source, assets: source.assets.map((asset) => ({ ...asset, previewUrl: previews.get(asset.nodeId) })) };
            });
        },
        [connections, getMentionReferences, nodes],
    );
    /**
     * 反推视频节点：解析「接入的视频」+ 「连进来的参考图」。
     * 连线优先 —— 用户当下看得见的那根线比他 N 天前从列表里挑的记录更可信；
     * 没有连线才回落到 `metadata.reverseVideoSourceId`（手动接入）。两者都失效就是没接入。
     *
     * 参考图（`references`）只认**连线**：02/03 跑一键视频时，名字对上道具的会在分镜表出来后
     * 直接挂成道具资产（`mountReferenceAssetsToScript`），所以这里要把它显示出来，
     * 用户才知道「我连的这张产品图被认到了」。
     */
    type ReverseVideoSource = {
        videoId: string;
        source: "connection" | "manual";
        references: Array<{ id: string; title: string; url: string }>;
    };
    const reverseVideoSourceCacheRef = useRef<{ nodes: CanvasNodeData[]; connections: CanvasConnection[]; map: Map<string, ReverseVideoSource | null> } | null>(null);
    const getReverseVideoSource = useCallback(
        (nodeId: string) => {
            const cache = reverseVideoSourceCacheRef.current;
            if (!cache || cache.nodes !== nodes || cache.connections !== connections) {
                reverseVideoSourceCacheRef.current = { nodes, connections, map: new Map() };
            }
            const current = reverseVideoSourceCacheRef.current!;
            const hit = current.map.get(nodeId);
            if (hit !== undefined) return hit;
            const isUsableVideo = (id: string) => {
                const candidate = nodeById.get(id);
                return candidate?.type === CanvasNodeType.Video && Boolean(candidate.metadata?.content);
            };
            const edge = connections.find((connection) => connection.toNodeId === nodeId && isUsableVideo(connection.fromNodeId));
            const manualId = nodeById.get(nodeId)?.metadata?.reverseVideoSourceId || "";
            // 参考图：连进本节点的图片节点（去重、按连线顺序 = 用户连接顺序）。
            const references: ReverseVideoSource["references"] = [];
            for (const connection of connections) {
                if (connection.toNodeId !== nodeId) continue;
                const candidate = nodeById.get(connection.fromNodeId);
                if (candidate?.type !== CanvasNodeType.Image || !candidate.metadata?.content) continue;
                if (references.some((item) => item.id === candidate.id)) continue;
                references.push({ id: candidate.id, title: candidate.title || "参考图", url: candidate.metadata.content });
            }
            const resolved: ReverseVideoSource | null = edge
                ? { videoId: edge.fromNodeId, source: "connection", references }
                : manualId && isUsableVideo(manualId)
                  ? { videoId: manualId, source: "manual", references }
                  : null;
            current.map.set(nodeId, resolved);
            return resolved;
        },
        [connections, nodeById, nodes],
    );
    /**
     * 04 的剧本来源：连进反推节点的**文本节点**（用户 2026-11-18：「这个聚集剧本文本框可手动输入，
     * 也可以链接文本节点进行写入」）。
     *
     * 只认 `Text`（取 `metadata.content`）：对话节点的回复、图片节点的提示词都不算剧本正文。
     * 与 `getReverseVideoSource` 分开是因为那个函数「没有视频就返回 null」——04 恰恰不需要视频，
     * 但一样要能读到连进来的文字。
     */
    const getReverseVideoLinkedTexts = useCallback(
        (nodeId: string): ReverseVideoLinkedText[] => {
            const out: ReverseVideoLinkedText[] = [];
            for (const connection of connections) {
                if (connection.toNodeId !== nodeId) continue;
                const candidate = nodeById.get(connection.fromNodeId);
                if (candidate?.type !== CanvasNodeType.Text) continue;
                const content = String(candidate.metadata?.content ?? "").trim();
                if (!content) continue;
                if (out.some((item) => item.id === candidate.id)) continue;
                out.push({ id: candidate.id, title: candidate.title || "文本节点", content });
            }
            return out;
        },
        [connections, nodeById],
    );
    const createNode = useCallback(
        (type: CanvasNodeTypeId, position?: Position) => {
            const targetPosition = position || getCreateNodePosition();
            const configMetadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          size: effectiveConfig.size,
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : type === CanvasNodeType.Chat
                      ? {
                            model: resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text"),
                            imageModel: resolveModelForCapability(effectiveConfig, effectiveConfig.imageModel, "image"),
                            chatTextEnabled: true,
                            chatImageEnabled: false,
                            status: NODE_STATUS_IDLE,
                            messages: [],
                        }
                      : undefined;
            const newNode = createCanvasNode(type, targetPosition, configMetadata);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            const definition = getNodeDefinition(type);
            // Display-only plugin nodes with hidePanel do not open a panel; custom Panels require autoOpenPanel on creation.
            // Plugin nodes declaring useBuiltinPanel open the built-in generation panel on creation, like image nodes.
            // Built-in image, video, and config nodes retain their existing open-on-create behavior.
            const wantsPanel = definition?.hidePanel
                ? false
                : definition?.useBuiltinPanel
                  ? true
                  : isBuiltinType(type) && type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.Group && type !== CanvasNodeType.Chat && type !== CanvasNodeType.Merge;
            if (wantsPanel) setDialogNodeId(newNode.id);
            return newNode.id;
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, effectiveConfig.textModel, getCreateNodePosition],
    );

    const createBridgeTextNode = useCallback(
        (content: string, position?: Position) => {
            const nodeId = createNode(CanvasNodeType.Text, position);
            const patch = { content, prompt: content, composerContent: content, promptSyncAt: Date.now() };
            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node)));
            nodesRef.current = nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node));
            return nodeId;
        },
        [createNode],
    );

    const createBridgeImageNode = useCallback(
        async (imageUrl: string, prompt?: string, position?: Position) => {
            const uploaded = await uploadImage(imageUrl);
            const nodeId = createNode(CanvasNodeType.Image, position);
            const patch = {
                ...imageMetadata(uploaded),
                ...(prompt ? { prompt, composerContent: prompt, promptSyncAt: Date.now() } : {}),
            };
            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node)));
            nodesRef.current = nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node));
            return nodeId;
        },
        [createNode],
    );

    const createBridgeVideoNode = useCallback(
        async (videoUrl: string, prompt?: string, position?: Position, hostNodeId?: string) => {
            const nodeId = createNode(CanvasNodeType.Video, position);
            /**
             * MochiAni 回来的是它自己 CDN 上的临时地址（`tencentcloud.mochiani.com/temporary/…`），
             * 过一阵就失效。先落到本机媒体库（objectURL + storageKey），画布上的节点才是
             * 能导出、能被「视频合并」吃、重启后还在的；下载失败（跨域被拦）才退回远程地址。
             */
            let content = videoUrl;
            let mediaFields: { storageKey?: string; bytes?: number; mimeType?: string; durationMs?: number } = {};
            if (/^https?:\/\//i.test(videoUrl)) {
                try {
                    const media = await uploadMediaFile(videoUrl, "video");
                    content = media.url;
                    mediaFields = {
                        storageKey: media.storageKey,
                        bytes: media.bytes,
                        mimeType: media.mimeType,
                        durationMs: media.durationMs,
                    };
                } catch {
                    // 拿不回来就先用远程地址播，至少能看、能手动另存。
                }
            }
            const patch = {
                content,
                status: NODE_STATUS_SUCCESS,
                ...mediaFields,
                ...(prompt ? { prompt, composerContent: prompt, promptSyncAt: Date.now() } : {}),
            };
            /**
             * MochiAni 节点**自己也留一份媒体引用**（用户 2026-11-10 第 01 条：输出照旧接进视频合并节点）。
             *
             * 为什么不能只靠刚落画布的那个视频节点：脚本链路里的合并节点连的是 **MochiAni 窗口本身**
             * （铺链路时建的），而 MochiAni 的产物以前只落成旁边一个新视频节点、跟那条连线无关 ——
             * 于是合并节点永远「缺素材」。把 media 字段镜像到宿主节点上，时间线就能直接读到这段视频。
             *
             * ⚠️ 只写媒体字段，**不写 `status` / 提示词**：宿主节点的状态与提示词归它自己的面板管，
             * 这两样一改，节点会显示成「成功」而丢掉运行快照。
             */
            const hostPatch = hostNodeId
                ? { content, ...mediaFields }
                : null;
            const applyPatch = (node: CanvasNodeData): CanvasNodeData => {
                if (node.id === nodeId) return { ...node, metadata: { ...node.metadata, ...patch } };
                if (hostPatch && node.id === hostNodeId) return { ...node, metadata: { ...node.metadata, ...hostPatch } };
                return node;
            };
            setNodes((prev) => prev.map(applyPatch));
            nodesRef.current = nodesRef.current.map(applyPatch);
            return nodeId;
        },
        [createNode],
    );

    /**
     * 从 MochiAni（画布 / 漫剧编辑器）把一条已有的图 / 视频**拉回我们画布**，落成对应节点。
     *
     * 与 `createBridgeVideoNode` 的区别只有两点：① 图片也能进；② **标题沿用 MochiAni 那边的名字**
     * （素材叫「女模」，回来节点就叫「女模」）—— 用户 2026-12-06 明确要求「回来的节点保持原名」。
     *
     * 🔴 第三参是 **Blob（字节）**，不是 URL：远程桥要 `x-mochiani-token` 头，而
     *    `<img src>` / `uploadImage(url)` 都带不上自定义头。所以字节由节点自己取好再交进来。
     */
    const createBridgeMediaNode = useCallback(
        async (kind: "image" | "video", blob: Blob, title?: string, position?: Position) => {
            const name = (title || "").trim() || (kind === "video" ? "MochiAni 视频" : "MochiAni 图片");
            const nodeId = createNode(kind === "video" ? CanvasNodeType.Video : CanvasNodeType.Image, position);
            let mediaFields: {
                storageKey?: string;
                bytes?: number;
                mimeType?: string;
                durationMs?: number;
                thumbnailContent?: string;
                thumbnailStorageKey?: string;
                naturalWidth?: number;
                naturalHeight?: number;
                content?: string;
            } = {};
            // 落地失败要把真实原因丢回给调用方（它汇总成一条提示）；以前这里吞成 warn，
            // 结果用户只看到「节点建出来了但一片空白」。
            if (kind === "video") {
                const media = await uploadMediaFile(blob, "video");
                mediaFields = {
                    content: media.url,
                    storageKey: media.storageKey,
                    bytes: media.bytes,
                    mimeType: media.mimeType,
                    durationMs: media.durationMs,
                    naturalWidth: media.width,
                    naturalHeight: media.height,
                };
            } else {
                const image = await uploadImage(blob);
                mediaFields = {
                    content: image.url,
                    storageKey: image.storageKey,
                    bytes: image.bytes,
                    mimeType: image.mimeType,
                    thumbnailContent: image.thumbnailUrl,
                    thumbnailStorageKey: image.thumbnailStorageKey,
                    naturalWidth: image.width,
                    naturalHeight: image.height,
                };
            }
            const patch: Partial<CanvasNodeMetadata> = { status: NODE_STATUS_SUCCESS, ...mediaFields };
            const applyPatch = (node: CanvasNodeData): CanvasNodeData =>
                node.id === nodeId ? { ...node, title: name, metadata: { ...node.metadata, ...patch } } : node;
            setNodes((prev) => prev.map(applyPatch));
            nodesRef.current = nodesRef.current.map(applyPatch);
            return nodeId;
        },
        [createNode],
    );

    const createMergeNode = useCallback(
        (position?: Position, sourceImageIds?: string[]) => {
            const mergeId = createNode(CanvasNodeType.Merge, position);
            const sources = sourceImageIds || nodesRef.current.filter((node) => selectedNodeIds.has(node.id) && node.type === CanvasNodeType.Image && node.metadata?.content).map((node) => node.id);
            if (sources.length) {
                const layoutCount = Math.max(4, sources.length);
                const columns = Math.ceil(Math.sqrt(layoutCount));
                const rows = Math.ceil(layoutCount / columns);
                const slotIds = Array.from({ length: rows * columns }, (_, index) => sources[index] || null);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === mergeId
                            ? {
                                  ...node,
                                  metadata: {
                                      ...node.metadata,
                                      mergeOrientation: "grid",
                                      mergeRows: rows,
                                      mergeColumns: columns,
                                      mergeSlotIds: slotIds,
                                  },
                              }
                            : node,
                    ),
                );
                setConnections((prev) => [...prev, ...sources.map((fromNodeId) => ({ id: nanoid(), fromNodeId, toNodeId: mergeId }))]);
            }
            return mergeId;
        },
        [createNode, selectedNodeIds],
    );

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const allIds = new Set(ids);
            setNodes((prev) => {
                const next = prev.filter((node) => !allIds.has(node.id));
                return next.map((node) => {
                    // 合并节点的时间线跟着连线走：源节点被删 = 线也没了，时间线上那段一起收掉，
                    // 否则会留下一条永远连不回来的「源节点已删除」幽灵行。
                    const clips = node.metadata?.videoMergeClips;
                    const pruned = clips?.some((clip) => allIds.has(clip.nodeId)) ? { ...node, metadata: { ...node.metadata, videoMergeClips: clips.filter((clip) => !allIds.has(clip.nodeId)) } } : node;
                    // 脚本节点同理：素材节点被删 = 连线也没了，表里那几份引用（按格 / 按名 / 逐镜 / 分类）
                    // 也该跟着摘干净 —— 否则格子里会留一个「图已删除」的空占位，还挡着重新生成。
                    const detach = pruned.type === CanvasNodeType.Script ? stripScriptAssetReferences(pruned.metadata, [...allIds]) : {};
                    const cleaned = Object.keys(detach).length ? { ...pruned, metadata: { ...pruned.metadata, ...detach } } : pruned;
                    const groupId = cleaned.metadata?.groupId;
                    if (groupId && allIds.has(groupId)) return { ...cleaned, metadata: { ...cleaned.metadata, groupId: undefined } };
                    return cleaned;
                });
            });
            setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
            setToolbarNodeId((current) => (current && allIds.has(current) ? null : current));
            setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
            setDockedChatNodeId((current) => (current && allIds.has(current) ? null : current));
            setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
            setCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setMaskEditNodeId((current) => (current && allIds.has(current) ? null : current));
            setAnnotateNodeId((current) => (current && allIds.has(current) ? null : current));
            setTextEditNodeId((current) => (current && allIds.has(current) ? null : current));
            setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
            setPanoramaNodeId((current) => (current && allIds.has(current) ? null : current));
            setAdjustNodeId((current) => (current && allIds.has(current) ? null : current));
            setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
            setRunningNodeId((current) => (current && allIds.has(current) ? null : current));
            setExpandedImageNodeIds((current) => new Set([...current].filter((nodeId) => !allIds.has(nodeId))));
            setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
            cleanupCanvasFiles({ projectId, nodes: nodesRef.current.filter((node) => !allIds.has(node.id)), chatSessions });
        },
        [chatSessions, cleanupCanvasFiles, projectId],
    );

    const deleteConnection = useCallback((connectionId: string) => {
        // 「连线即拾取」的反向：断开连进合并节点的线，等于把那段素材从时间线移出。
        const removed = connectionsRef.current.find((conn) => conn.id === connectionId);
        if (removed) {
            /**
             * 🔴 断线 ≠ 只删一条线（用户 2026-11-15 报障：「断开链接图片后，表格中的图还是没有断开的」）。
             *
             * 只在画布上删连线时，脚本节点的四份引用（按格 `scriptCellAssets` / 按名 `scriptNameLocks` /
             * 逐镜 `scriptRowAssets` / 分类 `scriptAssetRoles`）**全都没动**，于是表里照旧显示那张图 ——
             * 因为格子的图大部分是名字锁落下来的、而批量生成还按每一镜各写了一条按格引用。
             * 缩略图上的「解除链接」早就在清（`handleScriptAssetRemove`），偏偏最自然的「拖走连线 / 按 Delete」
             * 这条没清。现在两条路都走 `stripScriptAssetReferences`，口径一致。
             */
            const fromNodeId = removed.fromNodeId;
            setNodes((prev) =>
                prev.map((node) => {
                    if (node.id !== removed.toNodeId) return node;
                    const clips = node.metadata?.videoMergeClips;
                    const nextClips = clips?.some((clip) => clip.nodeId === fromNodeId) ? clips.filter((clip) => clip.nodeId !== fromNodeId) : clips;
                    const detach = node.type === CanvasNodeType.Script ? stripScriptAssetReferences(node.metadata, fromNodeId) : {};
                    if (nextClips === clips && !Object.keys(detach).length) return node;
                    return { ...node, metadata: { ...node.metadata, ...(nextClips !== clips ? { videoMergeClips: nextClips } : {}), ...detach } };
                }),
            );
        }
        setConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setSelectedConnectionId((current) => (current === connectionId ? null : current));
        setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
    }, []);

    // Reorder the connections feeding a node so its "linked media" thumbnails, mention labels
    // (图1/图2) and the API reference_images order all follow the user's drag order.
    //
    // 两条已经踩过的坑，都表现为「拖了没反应 / 像卡住」：
    // 1. 旧实现要求「命中条数 === 新顺序条数」，chip 里只要少一条（上游图还没出结果、素材被停用）
    //    就直接 `return prev`，静默失效。现在命中几条就排几条，认不得的原封不动。
    // 2. 参考图可能不是直连本节点，而是挂在**本节点所接的 Config 汇流点**上（`getMentionResourceNodes`
    //    在直连为空时会回落到 hub）。只认直连时 `incoming.length` 恒为 0，同样静默失效。
    const handleReorderLinkedMedia = useCallback((nodeId: string, orderedNodeIds: string[]) => {
        setConnections((prev) => {
            const hubIds = prev.filter((conn) => conn.fromNodeId === nodeId && nodesRef.current.some((node) => node.id === conn.toNodeId && node.type === CanvasNodeType.Config)).map((conn) => conn.toNodeId);
            return reorderConnectionsForTargets(prev, [nodeId, ...new Set(hubIds)], orderedNodeIds) ?? prev;
        });
    }, []);

    // Detach one reference chip from a panel. A reference can be wired straight into the node, or
    // into a shared Config hub that feeds it — drop whichever connection actually carries that
    // media so the chip disappears without hand-dragging the wire off the node.
    const handleRemoveLinkedMedia = useCallback((nodeId: string, referenceNodeId: string) => {
        setConnections((prev) => {
            const targetIds = new Set<string>([nodeId]);
            prev.forEach((conn) => {
                if (conn.fromNodeId !== nodeId) return;
                if (nodesRef.current.find((node) => node.id === conn.toNodeId)?.type === CanvasNodeType.Config) targetIds.add(conn.toNodeId);
            });
            const next = prev.filter((conn) => !(conn.fromNodeId === referenceNodeId && targetIds.has(conn.toNodeId)));
            return next.length === prev.length ? prev : next;
        });
    }, []);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
        // Keep pan-tool blank clicks consistent with the pointer path: also collapse panels still generating.
        const generatingIds = new Set<string>();
        generationRequestsRef.current.forEach((request) => {
            generatingIds.add(request.runningNodeId);
            generatingIds.add(request.originNodeId);
            generatingIds.add(request.targetNodeId);
        });
        if (generatingIds.size) setDismissedGeneratingNodeIds((prev) => new Set([...prev, ...generatingIds]));
    }, [cancelPendingConnectionCreate]);

    const clearCanvas = useCallback(() => {
        setNodes([]);
        setConnections([]);
        setInfoNodeId(null);
        setCropNodeId(null);
        setMaskEditNodeId(null);
        setAnnotateNodeId(null);
        setTextEditNodeId(null);
        setAngleNodeId(null);
        setPanoramaNodeId(null);
        setAdjustNodeId(null);
        setPreviewNodeId(null);
        setRunningNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
        cleanupCanvasFiles({ projectId, nodes: [], chatSessions: [] });
    }, [cleanupCanvasFiles, deselectCanvas, projectId]);

    const duplicateNode = useCallback((nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;

        const id = `${source.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const next: CanvasNodeData = {
            ...source,
            id,
            title: `${source.title} Copy`,
            position: { x: source.position.x + 36, y: source.position.y + 36 },
        };
        const nextConnections = cloneConnectionsForCopiedNodes(connectionsRef.current, new Map([[nodeId, id]]));

        setNodes((prev) => [...prev, next]);
        if (nextConnections.length) {
            setConnections((prev) => {
                const keys = new Set(prev.map((connection) => `${connection.fromNodeId}\0${connection.toNodeId}`));
                return [...prev, ...nextConnections.filter((connection) => !keys.has(`${connection.fromNodeId}\0${connection.toNodeId}`))];
            });
        }
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        if (next.type !== CanvasNodeType.Group) setDialogNodeId(id);
    }, []);

    // Image and video nodes are the same generation slot in two flavours, so either can become the
    // other. The node is rewritten in place rather than recreated: its id survives, and with it every
    // connection, group membership, merge slot and mention label. The payload of the type being left
    // is parked in metadata (see lib/canvas/node-type-conversion) instead of dropped, so converting
    // back brings the previous media and knobs with it and the asset cleanup keeps the file.
    /**
     * 把一个**选区**批量转成同一种类型（用户 2026-12-06：「选择多个视频节点需要能够批量转成 mochiani 节点，
     * 现在批量点只有第一个视频节点窗口转成了」）。
     *
     * 以前右键菜单只把「光标下那个节点」交给 `convertNodeTypeById`，多选也是点一次转一个 ——
     * 其余节点看起来「没有任何变化」。现在按选区来：
     *  · 先过滤：类型允许转成目标的才参与（视频→MochiAni / 视频→图像 / 图像→视频），
     *    正在生成的跳过并统一提示一次（生成结果按 id 回写，换掉类型会把字节写到错的地方）；
     *  · 再逐个就地转换（id 不变，连线 / 分组 / 合并槽位全跟着走）；
     *  · **尺寸变大时重新落位**：视频节点 → MochiAni 会从 420×236 涨到 560×820，
     *    原地不动就会盖住右边的邻居（用户明确要求「主要避免叠压」）。
     *    锚点保留原中心，压到东西就往右让到第一列空地（`findFreeColumnX`，落位只走这一套）。
     */
    const convertNodesToType = useCallback(
        (nodeIds: readonly string[], targetType: CanvasNodeType) => {
            const ids = new Set(nodeIds.filter(Boolean));
            if (!ids.size) return;
            const candidates = nodesRef.current.filter((node) => ids.has(node.id) && nodeConversionTargets(node.type).includes(targetType));
            if (!candidates.length) return;
            const busy = candidates.filter((node) => isNodeGenerating(node.id));
            const ready = candidates.filter((node) => !isNodeGenerating(node.id));
            if (!ready.length) {
                message.warning(t("canvas.controls.convertBusy"));
                return;
            }
            if (busy.length) message.warning(t("canvas.controls.convertBusySkipped", { count: busy.length }));

            // 占位：除了这次要转的节点以外，画布上所有实体（组框不算，见 collectCanvasOccupied）
            const occupied = collectCanvasOccupied(
                nodesRef.current,
                ready.map((node) => node.id),
            );
            const patches = new Map<string, CanvasNodeData>();
            let keptMedia = false;
            for (const node of ready) {
            const converted = convertNodeType(node, targetType);
                if (converted === node) continue;
                if (convertedNodeKeptMedia(converted, node.type as CanvasNodeType)) keptMedia = true;
                // 只有尺寸变了才重新落位（同尺寸原地换类型，保持用户摆好的位置）
                if (converted.width !== node.width || converted.height !== node.height) {
                    const centerX = node.position.x + node.width / 2;
                    const centerY = node.position.y + node.height / 2;
                    const top = Math.round(centerY - converted.height / 2);
                    const x = findFreeColumnX({
                        desiredX: Math.round(centerX - converted.width / 2),
                        width: converted.width,
                        top,
                        height: converted.height,
                        occupied,
                        gap: CANVAS_FREE_SPACE_GAP,
                    });
                    converted.position = { x, y: top };
                    occupied.push({ x, y: top, width: converted.width, height: converted.height });
                }
                patches.set(node.id, converted);
            }
            if (!patches.size) return;
            setNodes((prev) => prev.map((item) => patches.get(item.id) || item));
            nodesRef.current = nodesRef.current.map((item) => patches.get(item.id) || item);
            if (keptMedia) message.info(t("canvas.controls.convertKeptMedia"));
        },
        [isNodeGenerating, message, t],
    );

    /** 单节点转换（老的调用点保留）：直接走上面那条批量，语义完全一致。 */
    const convertNodeTypeById = useCallback(
        (nodeId: string, targetType: CanvasNodeType) => {
            convertNodesToType([nodeId], targetType);
        },
        [convertNodesToType],
    );

    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return;

        const copiedNodes = nodesRef.current
            .filter((node) => selectedIds.has(node.id))
            .map((node) => ({
                ...node,
                position: { ...node.position },
                metadata: node.metadata ? { ...node.metadata } : undefined,
            }));

        if (!copiedNodes.length) return;

        clipboardRef.current = {
            nodes: copiedNodes,
            // Keep internal edges and edges to unselected neighbors so paste can reattach them.
            connections: connectionsRef.current.filter((connection) => selectedIds.has(connection.fromNodeId) || selectedIds.has(connection.toNodeId)).map((connection) => ({ ...connection })),
        };

        // 同步把「这段剪贴板是画布自己的」这个事实写进系统剪贴板：粘贴时用它区分内部复制与外部内容。
        // 失败（iframe / 未授权）不影响内部 Ctrl+V —— `clipboardFingerprintRef.at` 还有一段宽限窗口。
        const snapshot = clipboardTextSnapshot(copiedNodes);
        clipboardFingerprintRef.current = { text: snapshot, at: Date.now() };

        /**
         * 单选图片 / 视频时，尽量把真实媒体写进系统剪贴板，方便在外部应用粘贴。
         * 浏览器对 video/* 支持很差，失败时至少保留 text 指纹（画布内 Ctrl+V 仍可用）。
         */
        const only = copiedNodes.length === 1 ? copiedNodes[0] : null;
        void (async () => {
            try {
                if (only?.type === CanvasNodeType.Image && only.metadata?.content) {
                    const primary = only.metadata.images?.find((image) => image.id === (only.metadata?.primaryImageId || only.metadata?.images?.[0]?.id) && image.content) || null;
                    const dataUrl = await imageToDataUrl({
                        url: primary?.content || only.metadata.content,
                        storageKey: primary?.storageKey || only.metadata.storageKey,
                    });
                    const sourceBlob = await (await fetch(dataUrl)).blob();
                    const clipboardBlob = await ensureClipboardImageBlob(sourceBlob);
                    try {
                        await navigator.clipboard.write([new ClipboardItem({ [clipboardBlob.type]: clipboardBlob })]);
                    } catch {
                        await navigator.clipboard.writeText(snapshot);
                    }
                    message.success(t("canvas.projectPage.clipboardMediaCopied"));
                    return;
                }
                if (only?.type === CanvasNodeType.Video && (only.metadata?.content || only.metadata?.storageKey)) {
                    const playUrl = await resolvePlayableVideoUrl({
                        url: only.metadata.content,
                        storageKey: only.metadata.storageKey,
                    });
                    let videoBlob: Blob | null = null;
                    if (only.metadata.storageKey) {
                        try {
                            videoBlob = await getMediaBlob(only.metadata.storageKey);
                        } catch {
                            videoBlob = null;
                        }
                    }
                    if (!videoBlob && playUrl) {
                        try {
                            videoBlob = await (await fetch(playUrl)).blob();
                        } catch {
                            videoBlob = null;
                        }
                    }
                    if (videoBlob && videoBlob.size > 0) {
                        try {
                            const type = videoBlob.type.startsWith("video/") ? videoBlob.type : "video/mp4";
                            await navigator.clipboard.write([new ClipboardItem({ [type]: videoBlob })]);
                            message.success(t("canvas.projectPage.clipboardMediaCopied"));
                            return;
                        } catch {
                            // 多数浏览器不支持 video/* 剪贴板，退回 URL 文本。
                        }
                    }
                    await navigator.clipboard.writeText(playUrl || snapshot);
                    message.success(t("canvas.projectPage.clipboardMediaCopied"));
                    return;
                }
                await navigator.clipboard?.writeText(snapshot);
            } catch {
                try {
                    await navigator.clipboard?.writeText(snapshot);
                } catch {
                    // 写入失败时不清空指纹：宽限窗口内的粘贴仍按内部复制处理。
                }
                if (only?.type === CanvasNodeType.Image || only?.type === CanvasNodeType.Video) {
                    message.warning(t("canvas.projectPage.clipboardMediaCopyFailed"));
                }
            }
        })();
    }, [message, t]);

    const copyNodeImageToClipboard = useCallback(
        async (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning(t("canvas.shortcut.copyImageNeedSelect"));
                return;
            }
            try {
                const primary = node.metadata.images?.find((image) => image.id === (node.metadata?.primaryImageId || node.metadata?.images?.[0]?.id) && image.content) || null;
                const dataUrl = await imageToDataUrl({
                    url: primary?.content || node.metadata.content,
                    storageKey: primary?.storageKey || node.metadata.storageKey,
                });
                const sourceBlob = await (await fetch(dataUrl)).blob();
                const clipboardBlob = await ensureClipboardImageBlob(sourceBlob);
                await navigator.clipboard.write([new ClipboardItem({ [clipboardBlob.type]: clipboardBlob })]);
                message.success(t("canvas.shortcut.copyImageDone"));
            } catch (error) {
                message.error(error instanceof Error ? error.message : t("canvas.shortcut.copyImageFailed"));
            }
        },
        [message, t],
    );

    /**
     * C: 复制创建选中节点的内容。
     *
     * - 图 / 视频 / 音频（已出片）：新建一个**只带素材内容**的同类节点（旧行为，保持）；
     * - 其余所有类型（文本 / 脚本 / 配置 / 合并 / 对话 / 分组 / 标注…）：整节点克隆。文本带正文、
     *   脚本带整张分镜表、配置带模型与提示词；分组会把组内子节点一起复制并重挂 groupId。
     */
    const duplicateSelectedMediaAsNode = useCallback(() => {
        if (selectedNodeIdsRef.current.size !== 1) {
            message.warning(t("canvas.shortcut.copyNodeNeedSelect"));
            return;
        }
        const nodeId = Array.from(selectedNodeIdsRef.current)[0];
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node) return;

        // 只有「纯素材」三类走快捷复制：只有它们的内容能完整塞进一个新节点。
        // 标注（Annotate）虽然也带图，但笔画存在别的字段里，走素材分支会把标注丢干净 → 归到整节点克隆。
        const isMediaType = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio;
        // 非媒体节点（以及还没生成内容的媒体节点）：整节点克隆 —— 任何类型都能复制出一份。
        if (!isMediaType || !node.metadata?.content) {
            const stamp = Date.now();
            const members = node.type === CanvasNodeType.Group ? nodesRef.current.filter((item) => item.id === node.id || item.metadata?.groupId === node.id) : [node];
            const idMap = new Map<string, string>();
            const clones = members.map((item, index) => {
                const id = `${item.type}-${stamp}-${index}-${Math.random().toString(36).slice(2, 7)}`;
                idMap.set(item.id, id);
                return {
                    ...item,
                    id,
                    title: item.title.endsWith(" Copy") ? item.title : `${item.title} Copy`,
                    position: { ...item.position },
                    // 深拷贝：脚本节点的 rows / 图位表都是嵌套对象，浅拷贝会让副本和原件共用同一份数据。
                    metadata: item.metadata ? (JSON.parse(JSON.stringify(item.metadata)) as CanvasNodeData["metadata"]) : undefined,
                };
            });
            const dx = node.width + 48;
            const placed = clones.map((item) => {
                const groupId = item.metadata?.groupId;
                const remapped = groupId ? idMap.get(groupId) : undefined;
                return {
                    ...item,
                    position: { x: item.position.x + dx, y: item.position.y },
                    metadata: remapped ? { ...item.metadata, groupId: remapped } : item.metadata,
                };
            });
            setNodes((prev) => [...prev, ...placed]);
            nodesRef.current = [...nodesRef.current, ...placed];
            setSelectedNodeIds(new Set(placed.map((item) => item.id)));
            setSelectedConnectionId(null);
            message.success(t("canvas.shortcut.copyImageNodeDone"));
            return;
        }

        const metadata = node.metadata;
        const primary = metadata.images?.find((image) => image.id === (metadata.primaryImageId || metadata.images?.[0]?.id) && image.content) || null;
        const content = primary?.content || metadata.content;
        const storageKey = primary?.storageKey || metadata.storageKey;
        const thumbnailContent = primary?.thumbnailContent || metadata.thumbnailContent;
        const thumbnailStorageKey = primary?.thumbnailStorageKey || metadata.thumbnailStorageKey;
        const naturalWidth = primary?.naturalWidth || metadata.naturalWidth || node.width;
        const naturalHeight = primary?.naturalHeight || metadata.naturalHeight || node.height;
        const bytes = primary?.bytes || metadata.bytes || 0;
        const isAudio = node.type === CanvasNodeType.Audio;
        const isVideo = node.type === CanvasNodeType.Video;
        const mimeType = primary?.mimeType || metadata.mimeType || (isVideo ? "video/mp4" : isAudio ? "audio/mpeg" : "image/png");
        const size = isAudio
            ? { width: node.width, height: node.height }
            : isVideo
              ? fitNodeSize(naturalWidth || node.width, naturalHeight || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
              : fitNodeSize(naturalWidth || node.width, naturalHeight || node.height, Math.max(node.width, NODE_DEFAULT_SIZE[CanvasNodeType.Image].width), Math.max(node.height, NODE_DEFAULT_SIZE[CanvasNodeType.Image].height));
        const id = `${isVideo ? CanvasNodeType.Video : isAudio ? CanvasNodeType.Audio : CanvasNodeType.Image}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const copy: CanvasNodeData = {
            id,
            type: isVideo ? CanvasNodeType.Video : isAudio ? CanvasNodeType.Audio : CanvasNodeType.Image,
            title: node.title,
            position: { x: node.position.x + node.width + 48, y: node.position.y + node.height / 2 - size.height / 2 },
            ...size,
            metadata: {
                content,
                storageKey,
                thumbnailContent,
                thumbnailStorageKey,
                naturalWidth,
                naturalHeight,
                bytes,
                mimeType,
                status: NODE_STATUS_SUCCESS,
                durationMs: isVideo || isAudio ? metadata.durationMs : undefined,
            },
        };
        setNodes((prev) => [...prev, copy]);
        nodesRef.current = [...nodesRef.current, copy];
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
        message.success(t("canvas.shortcut.copyImageNodeDone"));
    }, [message, t]);

    const pasteCopiedNodes = useCallback(() => {
        const clipboard = clipboardRef.current;
        if (!clipboard?.nodes.length) return false;

        const center = getCanvasCenter();
        const bounds = clipboard.nodes.reduce(
            (acc, node) => ({
                left: Math.min(acc.left, node.position.x),
                top: Math.min(acc.top, node.position.y),
                right: Math.max(acc.right, node.position.x + node.width),
                bottom: Math.max(acc.bottom, node.position.y + node.height),
            }),
            { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
        );
        const dx = center.x - (bounds.left + bounds.right) / 2;
        const dy = center.y - (bounds.top + bounds.bottom) / 2;
        const idMap = new Map<string, string>();
        const nextNodes = clipboard.nodes.map((node, index) => {
            const id = `${node.type}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
            idMap.set(node.id, id);
            return {
                ...node,
                id,
                title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
                position: {
                    x: node.position.x + dx,
                    y: node.position.y + dy,
                },
                metadata: node.metadata ? { ...node.metadata } : undefined,
            };
        });

        const pastedNodes = nextNodes.map((node) => {
            const groupId = node.metadata?.groupId;
            if (!groupId) return node;
            return { ...node, metadata: { ...node.metadata, groupId: idMap.get(groupId) } };
        });

        const remappedIds = new Set(idMap.values());
        const existingIds = new Set(nodesRef.current.map((node) => node.id));
        const nextConnections = cloneConnectionsForCopiedNodes(clipboard.connections, idMap).filter(
            (connection) => (remappedIds.has(connection.fromNodeId) || existingIds.has(connection.fromNodeId)) && (remappedIds.has(connection.toNodeId) || existingIds.has(connection.toNodeId)),
        );

        setNodes((prev) => [...prev, ...pastedNodes]);
        if (nextConnections.length) {
            setConnections((prev) => {
                const keys = new Set(prev.map((connection) => `${connection.fromNodeId}\0${connection.toNodeId}`));
                return [...prev, ...nextConnections.filter((connection) => !keys.has(`${connection.fromNodeId}\0${connection.toNodeId}`))];
            });
        }
        setSelectedNodeIds(new Set(pastedNodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(pastedNodes[0]?.type === CanvasNodeType.Group ? null : pastedNodes[0]?.id || null);
        return true;
    }, [getCanvasCenter]);

    const resetViewport = useCallback(() => {
        setViewport({ x: size.width / 2, y: size.height / 2, k: 1 });
        setContextMenu(null);
    }, [size.height, size.width]);

    const focusNode = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node) return;
            const worldX = node.position.x + node.width / 2;
            const worldY = node.position.y + node.height / 2;
            const k = Math.min(Math.max(Math.min((size.width * 0.85) / node.width, (size.height * 0.85) / node.height), 0.05), 5);
            const target = { x: size.width / 2 - worldX * k, y: size.height / 2 - worldY * k, k };
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            setContextMenu(null);

            if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
            const start = { ...viewportRef.current };
            const duration = 450;
            const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
            let startTime: number | null = null;
            const step = (now: number) => {
                if (startTime === null) startTime = now;
                const progress = Math.min((now - startTime) / duration, 1);
                const t = easeOutCubic(progress);
                setViewport({ x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t, k: start.k + (target.k - start.k) * t });
                focusAnimRef.current = progress < 1 ? requestAnimationFrame(step) : null;
            };
            focusAnimRef.current = requestAnimationFrame(step);
        },
        [size.height, size.width],
    );

    useEffect(() => () => void (focusAnimRef.current && cancelAnimationFrame(focusAnimRef.current)), []);

    const cancelFocusAnimation = useCallback(() => {
        if (focusAnimRef.current) {
            cancelAnimationFrame(focusAnimRef.current);
            focusAnimRef.current = null;
        }
    }, []);

    const handleViewportChange = useCallback(
        (next: ViewportTransform) => {
            // A manual pan/zoom cancels any in-flight focus animation so the two competing
            // setViewport loops cannot make the viewport jump.
            cancelFocusAnimation();
            setViewport(next);
            setContextMenu(null);
        },
        [cancelFocusAnimation],
    );

    const handleUserInteract = useCallback(() => {
        // Cancel focus animation the instant the user starts panning/zooming — before the
        // viewport is committed — so a running focus tween cannot keep overwriting the pan anchor.
        cancelFocusAnimation();
    }, [cancelFocusAnimation]);

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = Math.min(Math.max(scale, 0.05), 5);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [size.height, size.width],
    );

    const applyHistory = useCallback((entry: CanvasHistoryEntry) => {
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
        }
        applyingHistoryRef.current = true;
        setNodes(entry.nodes);
        setConnections(entry.connections);
        setChatSessions(entry.chatSessions);
        setActiveChatId(entry.activeChatId);
        setBackgroundMode(entry.backgroundMode);
        setShowImageInfo(entry.showImageInfo);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setTimeout(() => {
            lastHistoryRef.current = entry;
            applyingHistoryRef.current = false;
            setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
        });
    }, []);

    const undoCanvas = useCallback(() => {
        const previous = historyRef.current.past.pop();
        const current = lastHistoryRef.current;
        if (!previous || !current) return;
        historyRef.current.future.push(current);
        applyHistory(previous);
    }, [applyHistory]);

    const redoCanvas = useCallback(() => {
        const next = historyRef.current.future.pop();
        const current = lastHistoryRef.current;
        if (!next || !current) return;
        historyRef.current.past.push(current);
        applyHistory(next);
    }, [applyHistory]);

    const createAndOpenProject = useCallback(() => {
        const id = createProject(t("canvas.defaultTitle", { count: useCanvasStore.getState().projects.length + 1 }));
        navigate(`/canvas/${id}`);
    }, [createProject, navigate, t]);

    const deleteCurrentProject = useCallback(() => {
        deleteProjects([projectId]);
        cleanupAssetImages();
        navigate("/canvas");
    }, [cleanupAssetImages, deleteProjects, navigate, projectId]);

    const exportCurrentProject = useCallback(async () => {
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (!project) return message.error(t("canvas.projectPage.notFound"));
        const hide = message.loading(t("canvas.projectPage.exporting"), 0);
        try {
            await exportCanvasProjects([project], project.title || t("canvas.title"));
            message.success(t("canvas.projectPage.exported"));
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
        }
    }, [message, projectId, t]);

    const buildLiveProjectSnapshot = useCallback(() => {
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (!project) return null;
        return {
            ...project,
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            chatSessions: chatSessionsRef.current,
            updatedAt: new Date().toISOString(),
        };
    }, [projectId]);

    const overwriteBoundDraft = useCallback(
        async (quiet = false) => {
            // 刷新读的是 IndexedDB 项目库，不是草稿 zip。必须先把**活快照**写进 store 再紧急落盘，
            // 不能先 flush 旧队列（那会把「保存前」的旧画布又盖回磁盘）。
            const project = buildLiveProjectSnapshot();
            if (!project) {
                if (!quiet) message.error(t("canvas.projectPage.notFound"));
                return false;
            }
            updateProject(projectId, {
                nodes: project.nodes,
                connections: project.connections,
                chatSessions: project.chatSessions,
                activeChatId: project.activeChatId,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo,
                viewport: project.viewport,
            });
            await flushCanvasStorePersist({ urgent: true });
            if (draftSavingRef.current) return false;
            draftSavingRef.current = true;
            setDraftSaving(true);
            // 手动保存会打包本地媒体 + heal OPFS，超时要放宽；自动保存只 heal + JSON。
            const hide = quiet ? null : message.loading(t("canvas.draft.saving"), 0);
            const DRAFT_SAVE_TIMEOUT_MS = quiet ? 20_000 : 90_000;
            let timer = 0;
            try {
                const meta = await Promise.race([
                    overwriteCanvasDraft(project, { quiet }),
                    new Promise<null>((_, reject) => {
                        timer = window.setTimeout(() => reject(new Error("DRAFT_SAVE_TIMEOUT")), DRAFT_SAVE_TIMEOUT_MS);
                    }),
                ]);
                if (!meta) {
                    // Autosave must never download a new file; ask the user to rebind when they save manually.
                    if (!quiet) setDraftDialogOpen(true);
                    else setDraftMeta((current) => (current ? { ...current, hasHandle: false } : current));
                    return false;
                }
                // zip 成功后再对齐一次（保存期间若又有改动，以当前 ref 为准）。
                const latest = buildLiveProjectSnapshot() || project;
                updateProject(projectId, {
                    nodes: latest.nodes,
                    connections: latest.connections,
                    chatSessions: latest.chatSessions,
                    activeChatId: latest.activeChatId,
                    backgroundMode: latest.backgroundMode,
                    showImageInfo: latest.showImageInfo,
                    viewport: latest.viewport,
                });
                await flushCanvasStorePersist({ urgent: true });
                setDraftMeta(meta);
                if (!quiet) message.success(t("canvas.draft.saved", { name: meta.fileName }));
                return true;
            } catch (error) {
                console.error(error);
                const code = error instanceof Error ? error.message : "";
                if (quiet) {
                    // 超时 / 权限失效：只摘掉 hasHandle，别一直占着 saving 锁。
                    setDraftMeta((current) => (current ? { ...current, hasHandle: false } : current));
                    return false;
                }
                if (code === "DRAFT_SAVE_TIMEOUT") {
                    message.error(t("canvas.draft.saveFailed"));
                    setDraftDialogOpen(true);
                } else if (code === "FILE_PERMISSION_DENIED") {
                    message.warning(t("canvas.draft.permissionDenied"));
                    setDraftDialogOpen(true);
                } else {
                    message.error(error instanceof Error ? error.message : t("canvas.draft.saveFailed"));
                    setDraftDialogOpen(true);
                }
                return false;
            } finally {
                if (timer) window.clearTimeout(timer);
                hide?.();
                draftSavingRef.current = false;
                setDraftSaving(false);
            }
        },
        [buildLiveProjectSnapshot, message, projectId, t, updateProject],
    );

    const handleDraftPickPath = useCallback(
        async (draftName: string) => {
            try {
                if (supportsDirectoryPicker()) {
                    const directory = await pickCanvasDraftDirectory();
                    setDraftPickerDirectory(directory);
                    setDraftPickerHandle(null);
                    return;
                }
                const handle = await pickCanvasDraftFile(draftName || currentProject?.title || t("canvas.project.untitled"));
                setDraftPickerHandle(handle);
                setDraftPickerDirectory(null);
            } catch (error) {
                if (error instanceof DOMException && error.name === "AbortError") return;
                console.error(error);
                message.error(t("canvas.draft.pickFailed"));
            }
        },
        [currentProject?.title, message, t],
    );

    const handleDraftConfirm = useCallback(
        async (draftName: string) => {
            const project = buildLiveProjectSnapshot();
            if (!project) {
                message.error(t("canvas.projectPage.notFound"));
                return;
            }
            // 若上一次保存卡死遗留了 saving 锁，允许这次强制重入，否则按钮会一直转圈点不动。
            draftSavingRef.current = true;
            setDraftSaving(true);
            const hide = message.loading(t("canvas.draft.saving"), 0);
            let timer = 0;
            try {
                let meta: CanvasDraftMeta;
                const saveWork = async () => {
                    // 1) 已绑定文件句柄：直接覆盖，绝不再调选择器（Modal 下 Chrome 常不弹窗却挂死）。
                    const existingHandle = draftPickerHandle || (await getCanvasDraftHandle(project.id));
                    const existingDirectory = draftPickerDirectory || (await getCanvasDraftDirectory(project.id));
                    if (existingHandle) {
                        const next = await saveCanvasDraftToHandle(project, existingHandle, existingDirectory, {
                            promptLocalLibrary: false,
                            promptPermission: true,
                        });
                        setDraftPickerHandle(existingHandle);
                        if (existingDirectory) setDraftPickerDirectory(existingDirectory);
                        return next;
                    }
                    // 2) 已绑定文件夹：在该文件夹写入/覆盖 zip。
                    if (existingDirectory) {
                        const next = await saveCanvasDraftToDirectory(project, existingDirectory, draftName || project.title);
                        setDraftPickerDirectory(existingDirectory);
                        return next;
                    }
                    // 3) 首次绑定：才打开文件夹选择器（已加超时）。
                    if (supportsDirectoryPicker()) {
                        const directory = await pickCanvasDraftDirectory();
                        const next = await saveCanvasDraftToDirectory(project, directory, draftName || project.title);
                        setDraftPickerDirectory(directory);
                        setDraftPickerHandle(null);
                        return next;
                    }
                    if (supportsFileSystemAccess()) {
                        const handle = await pickCanvasDraftFile(draftName || project.title);
                        const next = await saveCanvasDraftToHandle(project, handle, null, { promptLocalLibrary: false, promptPermission: true });
                        setDraftPickerHandle(handle);
                        return next;
                    }
                    return saveCanvasDraftFallbackDownload(project, draftName || project.title);
                };
                meta = await Promise.race([
                    saveWork(),
                    new Promise<never>((_, reject) => {
                        timer = window.setTimeout(() => reject(new Error("DRAFT_SAVE_TIMEOUT")), 90_000);
                    }),
                ]);
                setDraftMeta(meta);
                setDraftDialogOpen(false);
                message.success(t("canvas.draft.bound", { name: meta.folderName ? `${meta.folderName}/${meta.fileName}` : meta.fileName }));
            } catch (error) {
                if (error instanceof DOMException && error.name === "AbortError") return;
                console.error(error);
                const code = error instanceof Error ? error.message : "";
                // 选择器超时 / 权限失败：降级浏览器下载，保证用户总能存下一份。
                if (code === "FILE_SYSTEM_ACCESS_UNSUPPORTED" || code === "FILE_PICKER_TIMEOUT" || code === "FILE_PERMISSION_DENIED" || code === "DRAFT_SAVE_TIMEOUT" || code === "DRAFT_ZIP_TIMEOUT") {
                    try {
                        const fallback = await saveCanvasDraftFallbackDownload(project, draftName || project.title);
                        setDraftMeta(fallback);
                        setDraftDialogOpen(false);
                        message.success(t("canvas.draft.boundFallback", { name: fallback.fileName }));
                        return;
                    } catch (fallbackError) {
                        console.error(fallbackError);
                    }
                }
                if (code === "FILE_PERMISSION_DENIED") message.warning(t("canvas.draft.permissionDenied"));
                else message.error(error instanceof Error ? error.message : t("canvas.draft.saveFailed"));
            } finally {
                if (timer) window.clearTimeout(timer);
                hide();
                draftSavingRef.current = false;
                setDraftSaving(false);
            }
        },
        [buildLiveProjectSnapshot, draftPickerDirectory, draftPickerHandle, message, t],
    );

    const handleDraftShortcut = useCallback(async () => {
        if (draftMetaRef.current) {
            await overwriteBoundDraft(false);
            return;
        }
        setDraftDialogOpen(true);
    }, [overwriteBoundDraft]);

    useEffect(() => {
        if (!projectLoaded || !draftMeta?.hasHandle) return;
        const timer = window.setInterval(() => {
            if (!draftMetaRef.current?.hasHandle || draftSavingRef.current) return;
            void overwriteBoundDraft(true).then((ok) => {
                if (ok) message.success(t("canvas.draft.autoSaved"));
            });
        }, DRAFT_AUTO_SAVE_MS);
        return () => window.clearInterval(timer);
    }, [DRAFT_AUTO_SAVE_MS, draftMeta?.hasHandle, message, overwriteBoundDraft, projectLoaded, t]);

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            setContextMenu(null);
            setNodeCreatePosition(null);
            setHoveredNodeId(null);
            setToolbarNodeId(null);
            setDialogNodeId(null);
            // Clicking empty canvas space also collapses generation panels that are still running,
            // so the prompt editor does not stay open during generation.
            const generatingIds = new Set<string>();
            generationRequestsRef.current.forEach((request) => {
                generatingIds.add(request.runningNodeId);
                generatingIds.add(request.originNodeId);
                generatingIds.add(request.targetNodeId);
            });
            if (generatingIds.size) setDismissedGeneratingNodeIds((prev) => new Set([...prev, ...generatingIds]));
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            if (event.button !== 0) return;

            // Sticky X linking stays active until X/Esc âblank-canvas clicks do not cancel it.
            if (connectingParamsRef.current?.sticky) {
                const anchorId = connectingParamsRef.current.nodeId;
                setSelectedNodeIds(new Set([anchorId]));
                setToolbarNodeId(anchorId);
                setSelectedConnectionId(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive: event.shiftKey,
                initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!event.shiftKey) {
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, screenToCanvas],
    );

    // Selection-only logic shared by the bubbling drag entry point and outer capture handler.
    // Returns the single target ID after the click, or null for multi-selection or deselection, to sync the toolbar.
    const selectNodeByEvent = useCallback((event: Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">, nodeId: string) => {
        const nextSelected = new Set(selectedNodeIdsRef.current);
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }
        setSelectedNodeIds(nextSelected);
        const soloId = nextSelected.size === 1 && nextSelected.has(nodeId) ? nodeId : null;
        setToolbarNodeId(soloId);
        return { nextSelected, soloId };
    }, []);

    // Capture-phase selection lets any inner element, including textarea or iframe, select the node and show its toolbar.
    // It only selects; body onMouseDown still starts dragging, so text selection inside editors does not drag the node.
    // Cache the capture result for the following bubbling drag handler to avoid applying shift-selection twice.
    const pendingSelectionRef = useRef<Set<string> | null>(null);

    /**
     * 时间线的「已解析视图」：clip 只是元数据，真要显示 / 导出还得回头找源节点的 URL。
     *
     * URL 优先取 `metadata.content`（视频节点本来就靠它渲染）；被导出 / 草稿往返洗掉 blob URL 的
     * 节点只剩 `storageKey`，那条路要走异步 `resolveMediaUrl`，结果缓存在 `videoMergeMediaUrls` 里
     * —— 别在 render 里 await。
     */
    const videoMergeResolvedByNodeId = useMemo(() => {
        const map = new Map<string, ResolvedVideoMergeClip[]>();
        for (const node of nodes) {
            if (node.type !== CanvasNodeType.VideoMerge) continue;
            const clips = node.metadata?.videoMergeClips || [];
            map.set(
                node.id,
                clips.map((clip) => {
                    const source = nodeById.get(clip.nodeId);
                    const url = String(source?.metadata?.content || "") || videoMergeMediaUrls[clip.nodeId] || "";
                    return {
                        clip,
                        url,
                        storageKey: source?.metadata?.storageKey,
                        // 节点尺寸是缩放后的显示尺寸，但视频/图片节点保持比例，拿它定画幅够用。
                        width: source?.width,
                        height: source?.height,
                        missing: !source || !isVideoMergeSourceNode(source) || (!url && !source.metadata?.storageKey),
                    };
                }),
            );
        }
        return map;
    }, [nodeById, nodes, videoMergeMediaUrls]);

    // 只补「有 storageKey 但没有 URL」那部分；同一个 key 试过一次就不再试，避免拖节点时刷屏。
    const videoMergeUrlAttemptsRef = useRef<Set<string>>(new Set());
    useEffect(() => {
        const pending: { nodeId: string; storageKey: string }[] = [];
        for (const node of nodes) {
            if (node.type !== CanvasNodeType.VideoMerge) continue;
            for (const clip of node.metadata?.videoMergeClips || []) {
                const source = nodeById.get(clip.nodeId);
                const storageKey = source?.metadata?.storageKey;
                if (!storageKey || source?.metadata?.content) continue;
                const attemptKey = `${clip.nodeId}:${storageKey}`;
                if (videoMergeUrlAttemptsRef.current.has(attemptKey)) continue;
                videoMergeUrlAttemptsRef.current.add(attemptKey);
                pending.push({ nodeId: clip.nodeId, storageKey });
            }
        }
        if (!pending.length) return;
        let cancelled = false;
        void Promise.all(pending.map(async (item) => ({ nodeId: item.nodeId, url: await resolveMediaUrl(item.storageKey, "") }))).then((results) => {
            if (cancelled) return;
            const usable = results.filter((item) => item.url);
            if (!usable.length) return;
            setVideoMergeMediaUrls((prev) => {
                const next = { ...prev };
                for (const item of usable) next[item.nodeId] = item.url;
                return next;
            });
        });
        return () => {
            cancelled = true;
        };
    }, [nodeById, nodes]);

    /**
     * 时间线 → 连线 的反向收口（节点内「移出时间线 / 清空时间线」用）。
     *
     * 时间线是显式列表、连线是它的镜像：节点里删了段，对应的线也得断，
     * 否则会留下「线还连着、段没了」的半截状态 —— 再想加回来还得先手动断线。
     */
    const handleDetachVideoMergeClips = useCallback((mergeNodeId: string, sourceNodeIds: string[]) => {
        if (!sourceNodeIds.length) return;
        const dropped = new Set(sourceNodeIds);
        setConnections((prev) => prev.filter((conn) => !(conn.toNodeId === mergeNodeId && dropped.has(conn.fromNodeId))));
    }, []);

    /**
     * 把攒好的剪映导出内容打成 zip 下载。
     *
     * 这是**兜底**那条路：浏览器不支持目录授权（Firefox / Safari）、或用户在配置弹窗里
     * 主动点「还是下载压缩包」。包内仍带 install.bat，双击即可装入剪映。
     */
    const packageJianyingPayload = useCallback(
        async (payload: JianyingExportPayload) => {
            const zip = await createZip(payload.files.map((file) => ({ name: file.name, data: file.data as BlobPart })));
            const safeName = payload.draftName.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) || "jianying-draft";
            saveAs(zip, `${safeName}_剪映草稿.zip`);
            message.success(t("canvas.videoMerge.exportSuccess"));
        },
        [message, t],
    );

    /**
     * 直写剪映草稿目录：占位符换成绝对路径 → 清掉同名旧草稿 → 逐文件落盘。
     *
     * 落盘前把 `install.bat` / `README.txt` 剔掉 —— 那两个文件只服务「下载 zip 再双击」那条路，
     * 写进草稿目录只是脏东西（剪映不读，但用户点开文件夹会困惑）。
     */
    const writeJianyingPayload = useCallback(
        async (payload: JianyingExportPayload, target: { handle: FileSystemDirectoryHandle; rootPath: string }) => {
            const draftDir = joinDraftPath(target.rootPath, payload.folderName);
            const hide = message.loading(t("canvas.videoMerge.exportWriting"), 0);
            setJianyingWriting(true);
            try {
                // 授权句柄与路径一起记住：下次导出就不用再问（路径是给 JSON 用的，句柄是给写盘用的）
                saveJianyingRootPath(target.rootPath);
                await storeJianyingRoot(target.handle);
                const files = payload.files
                    .filter((file) => file.name !== "install.bat" && file.name !== "README.txt")
                    .map((file) => (file.name.endsWith(".json") && typeof file.data === "string" ? { name: file.name, data: resolveJianyingPlaceholders(file.data, draftDir, target.rootPath) } : file));
                await writeJianyingDraft(target.handle, payload.folderName, files);
                jianyingPendingRef.current = null;
                jianyingTargetRef.current = null;
                setJianyingConflict(null);
                setJianyingDialogMeta(null);
                setJianyingDialogOpen(false);
                hide();
                message.success(t("canvas.videoMerge.exportDirectSuccess", { folder: payload.folderName }));
            } catch (error) {
                hide();
                message.error(t("canvas.videoMerge.exportDirectFailed", { message: error instanceof Error ? error.message : String(error) }));
            } finally {
                setJianyingWriting(false);
            }
        },
        [message, t],
    );

    /**
     * 直写之前的**重名闸门**：先探一下草稿目录里是不是已经有同名文件夹。
     *
     *  - 没有 → 直接写（常见路径：当天第一次导出，或换了一天）。
     *  - 有 → 弹重名框，让用户选「覆盖」还是「换个名字」；两个按钮的回调见下面两个 handler。
     *
     * 为什么不在 `writeJianyingPayload` 里做：那个函数是「确定要写了」之后的事，
     * 而这里要在写之前把选择权交给用户（覆盖会丢用户在剪映里手改的内容）。
     */
    const startJianyingDirectWrite = useCallback(
        async (payload: JianyingExportPayload, target: { handle: FileSystemDirectoryHandle; rootPath: string }) => {
            jianyingTargetRef.current = target;
            const exists = await jianyingDraftFolderExists(target.handle, payload.folderName);
            if (!exists) {
                await writeJianyingPayload(payload, target);
                return;
            }
            // 预填一个没被占用的替代名，用户想换名时基本点一下就完事。
            const suggestedName = await suggestAvailableDraftFolderName(target.handle, payload.folderName);
            setJianyingDialogOpen(false);
            setJianyingConflict({ folderName: payload.folderName, draftName: payload.draftName, suggestedName });
        },
        [writeJianyingPayload],
    );

    /** 重名框里选「覆盖」：沿用原文件夹名，`writeJianyingDraft` 会先递归删掉再重建。 */
    const handleJianyingConflictOverwrite = useCallback(() => {
        const payload = jianyingPendingRef.current;
        const target = jianyingTargetRef.current;
        // 框先不关：写盘期间它继续显示 loading，成功后由 `writeJianyingPayload` 收掉。
        if (payload && target) void writeJianyingPayload(payload, target);
    }, [writeJianyingPayload]);

    /**
     * 重名框里选「换名」：再校验一次（用户可能手打了一个同样被占用的名字），
     * 通过才改 `payload.folderName` 落盘。返回 `null` 表示已开始写，返回字符串是给框里显示的错误。
     */
    const handleJianyingConflictRename = useCallback(
        async (nextName: string) => {
            const payload = jianyingPendingRef.current;
            const target = jianyingTargetRef.current;
            if (!payload || !target) return t("canvas.videoMerge.exportFailed");
            const cleaned = cleanWindowsPathSegment(nextName).slice(0, 40);
            if (!cleaned) return t("canvas.videoMerge.exportNameRequired");
            if (await jianyingDraftFolderExists(target.handle, cleaned)) return t("canvas.videoMerge.exportNameTaken", { name: cleaned });
            payload.folderName = cleaned;
            await writeJianyingPayload(payload, target);
            return null;
        },
        [t, writeJianyingPayload],
    );

    /**
     * 一键导出剪映草稿包。
     *
     * 产物是一个 zip：`draft_content.json` + `draft_meta_info.json` + `materials/` + `install.bat`。
     * 浏览器拿不到用户磁盘的绝对路径，所以 JSON 里先写 `__DRAFT_DIR__` 占位符，由 `install.bat`
     * 在本机替换成真实路径再交给剪映。素材原样打包、**不重新编码** —— 裁剪只写进 in/out 区间。
     */
    const handleVideoMergeExport = useCallback(
        async (mergeNodeId: string) => {
            const mergeNode = nodesRef.current.find((node) => node.id === mergeNodeId);
            const clips = mergeNode?.metadata?.videoMergeClips || [];
            if (!mergeNode || !clips.length) {
                message.warning(t("canvas.videoMerge.exportEmpty"));
                return;
            }
            setVideoMergeExportingNodeId(mergeNodeId);
            const hide = message.loading(t("canvas.videoMerge.exporting"), 0);
            const createdUrls: string[] = [];
            try {
                const sources = new Map(nodesRef.current.map((node) => [node.id, node]));
                const files: JianyingDraftFile[] = [];
                const draftClips: JianyingDraftClip[] = [];
                const clipSizes: { width?: number; height?: number }[] = [];
                let skipped = 0;
                let coverBlob: Blob | null = null;
                let coverAttempts = 0;

                for (let index = 0; index < clips.length; index += 1) {
                    const clip = clips[index];
                    const source = sources.get(clip.nodeId);
                    if (!source || !isVideoMergeSourceNode(source)) {
                        skipped += 1;
                        continue;
                    }
                    const storageKey = source.metadata?.storageKey;
                    const url = String(source.metadata?.content || "") || (storageKey ? await resolveMediaUrl(storageKey, "") : "");
                    /**
                     * 剪映草稿导出同样只能走 `loadVideoBlob`（与合并渲染同一条取字节链）。
                     * 裸 `fetch(url)` 遇到 qf 那种 `127.0.0.1:17800` 成片时会被 LNA 直接拒掉，
                     * 这一段就会被静默丢进 `materials/` 之外，草稿里凭空少片。见 2026-11-30 报障。
                     */
                    const blob = url || storageKey ? await loadVideoBlob(url, storageKey).catch(() => null) : null;
                    if (!blob) {
                        skipped += 1;
                        continue;
                    }
                    // 探测（时长 / 像素尺寸 / 封面）都从**本地字节**开一个 blob URL：不再回网络。
                    const probeUrl = URL.createObjectURL(blob);
                    createdUrls.push(probeUrl);
                    if (!coverBlob && coverAttempts < 2) {
                        coverAttempts += 1;
                        coverBlob = await captureMergeCover(probeUrl, clip.kind);
                    }

                    let sourceDurationSec = 0;
                    let width = Math.max(2, Math.round(Number(source.width) || 1920));
                    let height = Math.max(2, Math.round(Number(source.height) || 1080));
                    if (clip.kind === "video") {
                        const meta = await probeVideoMeta(probeUrl);
                        sourceDurationSec = meta.durationSec || Number(clip.durationSec) || 0;
                        if (meta.width > 0 && meta.height > 0) {
                            width = meta.width;
                            height = meta.height;
                        }
                    } else {
                        const size = await probeImageSize(blob, { width, height });
                        width = size.width;
                        height = size.height;
                    }

                    const trimmed = normalizeMergeClip({ ...clip, durationSec: sourceDurationSec || clip.durationSec });
                    const inUs = secondsToMicro(trimmed.inSec);
                    const outUs = secondsToMicro(trimmed.outSec);
                    if (outUs - inUs < 1000) {
                        skipped += 1;
                        continue;
                    }
                    // 标题以源节点为准：拾取时抄的那份可能已经过时（用户改过节点名）。
                    const fileName = `${mergeClipFileBase(source.title || clip.title, index, clip.kind)}.${mediaExtension(blob.type, clip.kind)}`;
                    files.push({ name: `materials/${fileName}`, data: blob });
                    draftClips.push({
                        fileName,
                        kind: clip.kind,
                        // 图片的「源时长」就是它在时间线上占的长度；视频必须给全片长度，否则剪映会截断。
                        sourceDurationUs: clip.kind === "video" ? secondsToMicro(sourceDurationSec || trimmed.outSec) : outUs - inUs,
                        inUs,
                        outUs,
                        width,
                        height,
                        hasAudio: clip.kind === "video",
                    });
                    clipSizes.push({ width, height });
                }

                if (!draftClips.length) {
                    message.error(t("canvas.videoMerge.exportEmpty"));
                    return;
                }

                const draftName = String(mergeNode.title || t("canvas.nodeTypes.videoMerge")).trim() || "canvas-draft";
                const canvasSize = resolveMergeCanvasSize(mergeNode.metadata?.videoMergeAspect, clipSizes);
                const bundle = buildJianyingBundle({
                    name: draftName,
                    canvasWidth: canvasSize.width,
                    canvasHeight: canvasSize.height,
                    clips: draftClips,
                    coverFileName: coverBlob ? "draft_cover.jpg" : undefined,
                });
                if (coverBlob) files.push({ name: "draft_cover.jpg", data: coverBlob });
                files.push({ name: "draft_content.json", data: JSON.stringify(bundle.draftContent, null, 2) });
                files.push({ name: "draft_meta_info.json", data: JSON.stringify(bundle.draftMetaInfo, null, 2) });
                // install.bat 必须是纯 ASCII：UTF-8 BOM / 中文在不带 BOM 的 cmd 里会乱码成语法错误。
                files.push({ name: "install.bat", data: bundle.installScript });
                files.push({ name: "README.txt", data: `\ufeff${bundle.readme}` });

                // 草稿文件夹名 = 节点名 + 日期（`约会_1107`）：同一天重复导出是覆盖，换一天是新草稿。
                const folderName = jianyingDraftFolderName(draftName);
                // 攒成一份 payload：直写与「下载压缩包」都要它（弹窗要用户粘路径 / 授权时先放 ref 里）。
                const payload: JianyingExportPayload = {
                    mergeNodeId,
                    draftName,
                    folderName,
                    files,
                    clipCount: draftClips.length,
                    totalSeconds: bundle.totalSeconds,
                    skipped,
                };
                jianyingPendingRef.current = payload;
                hide();
                if (skipped > 0) message.warning(t("canvas.videoMerge.exportMissing", { count: skipped }));
                // ① 浏览器不支持目录授权（Firefox / Safari）→ 直接退回压缩包，并说明原因
                if (!supportsJianyingDirectWrite()) {
                    message.info(t("canvas.videoMerge.exportUnsupported"));
                    await packageJianyingPayload(payload);
                    return;
                }
                // ② 已经配置过「草稿路径 + 目录授权」→ 一键直写，不再弹窗。
                // ⚠️ 这里先 `queryPermission`（不弹系统框）再决定写不写：授权还在就直接写；
                // 授权过期才弹配置框，让用户在**新手势**里重新选目录（requestPermission 需要用户手势）。
                const storedHandle = await readStoredJianyingRoot();
                const storedPath = loadJianyingRootPath();
                if (storedHandle && looksLikeAbsoluteDraftRoot(storedPath)) {
                    const granted = await ensureJianyingWritePermission(storedHandle);
                    if (granted) {
                        await startJianyingDirectWrite(payload, { handle: storedHandle, rootPath: storedPath.trim().replace(/[\\/]+$/, "") });
                        return;
                    }
                }
                // ③ 首次 / 授权失效 → 弹窗里粘一次草稿路径、选一次草稿文件夹
                setJianyingDialogMeta({ draftName, folderName, clipCount: draftClips.length, totalSeconds: bundle.totalSeconds });
                setJianyingDialogOpen(true);
            } catch (error) {
                hide();
                message.error(error instanceof Error ? error.message : t("canvas.videoMerge.exportFailed"));
            } finally {
                for (const url of createdUrls) URL.revokeObjectURL(url);
                setVideoMergeExportingNodeId((current) => (current === mergeNodeId ? null : current));
            }
        },
        [message, packageJianyingPayload, startJianyingDirectWrite, t],
    );

    /**
     * 视频合并 → 真渲染成一条 mp4，并落成画布上的新视频节点。
     *
     * 与「导出到剪映」是**两条不同的路**：导出只写 in/out 元数据、不重编码（剪映自己解）；
     * 这条要能在画布里直接播放、被别的节点引用，所以必须真编码一次（H.264 + AAC）。
     * 素材取法与导出一致：`storageKey` 优先（blob URL 刷新即失效），退回节点上的 `content`。
     */
    const handleVideoMergeRender = useCallback(
        async (mergeNodeId: string) => {
            const mergeNode = nodesRef.current.find((node) => node.id === mergeNodeId);
            const clips = mergeNode?.metadata?.videoMergeClips || [];
            if (!mergeNode || !clips.length) {
                message.warning(t("canvas.videoMerge.renderEmpty"));
                return;
            }
            if (!canRenderMergedVideo()) {
                message.error(t("canvas.videoMerge.renderUnsupported"));
                return;
            }
            setVideoMergeRenderingNodeId(mergeNodeId);
            setVideoMergeRenderProgress(0);
            const hide = message.loading(t("canvas.videoMerge.rendering"), 0);
            const createdUrls: string[] = [];
            try {
                const sources = new Map(nodesRef.current.map((node) => [node.id, node]));
                const renderClips: MergeRenderClip[] = [];
                const clipSizes: { width?: number; height?: number }[] = [];
                let skipped = 0;

                for (const clip of clips) {
                    const source = sources.get(clip.nodeId);
                    if (!source || !isVideoMergeSourceNode(source)) {
                        skipped += 1;
                        continue;
                    }
                    const storageKey = source.metadata?.storageKey;
                    const url = String(source.metadata?.content || "") || (storageKey ? await resolveMediaUrl(storageKey, "") : "");
                    /**
                     * 🔴 取字节只走 `loadVideoBlob(url, storageKey)`，**绝不裸 `fetch(url)`**
                     * （2026-11-30 用户报「合并视频节点无法播放读取 qf 成片」）。
                     *
                     * qf 渠道的成片地址是 `http://127.0.0.1:17800/v1/files/…`。公网页面直连 loopback
                     * 在 Chrome 里要 LNA 授权，没授权时裸 `fetch` 直接抛 → `blob` 为 null → 这一段被
                     * 当成「源节点已删除或内容为空」跳过，导出直接报「没有可渲染的片段」；
                     * 而同一份字节经内置的「本机网关 → 公网入口」映射是取得回来的。
                     * `loadVideoBlob` 的候选链已经包含 IndexedDB 副本 / 站点代理 / `portableMediaUrls`，
                     * 而且对 blocked 的 loopback 会先走公开入口 —— 别再在这里手写第二条取字节路径。
                     */
                    const blob = url || storageKey ? await loadVideoBlob(url, storageKey).catch(() => null) : null;
                    if (!blob || !blob.size) {
                        skipped += 1;
                        continue;
                    }
                    // 画布尺寸要真实像素：original 画幅跟随第一段，所以顺手探一次。
                    if (clip.kind === "video") {
                        /**
                         * 元数据也从**本地字节**探（blob: + `probeVideoMeta`）：走网络会再遇一次
                         * loopback / Funnel 选路，慢不说，取不到时画幅会退回节点显示尺寸。
                         */
                        const probeUrl = URL.createObjectURL(blob);
                        createdUrls.push(probeUrl);
                        const meta = await probeVideoMeta(probeUrl);
                        clipSizes.push({ width: meta.width || source.width, height: meta.height || source.height });
                    } else {
                        const size = await probeImageSize(blob, { width: source.width, height: source.height });
                        clipSizes.push(size);
                    }
                    renderClips.push({ kind: clip.kind, blob, inSec: clip.inSec, outSec: clip.outSec, title: source.title || clip.title });
                }

                if (!renderClips.length) {
                    // 提前 return 也要把 loading 关掉，否则「渲染中」会一直挂在屏幕上。
                    hide();
                    /**
                     * 🔴 全失败时必须说清「为什么」并给一个能点的动作（2026-11-30 用户反复报障）。
                     * 本机网关直连没授权、公网入口（Tailscale Funnel）又不通时，用户只看到
                     * 「时间线里还没有可渲染的素材」，完全不知道该去点顶部「允许直连」。
                     */
                    const needsGrant = clips.some((clip) => {
                        const content = String(sources.get(clip.nodeId)?.metadata?.content || "");
                        if (!isLocalGatewayPublicUrl(content)) return false;
                        const local = downgradePublicGatewayUrl(content);
                        return !local || !canUseLocalNetworkDirectly(local);
                    });
                    message.error(
                        needsGrant
                            ? `${t("canvas.videoMerge.renderEmpty")}：这些成片在本机网关里，但浏览器还没授权直连本机，公网入口（Tailscale）当前也不通。请点画布顶部「允许直连」并在浏览器弹窗里选允许，刷新后再试。`
                            : t("canvas.videoMerge.renderEmpty"),
                    );
                    return;
                }

                const canvasSize = resolveMergeCanvasSize(mergeNode.metadata?.videoMergeAspect, clipSizes);
                const rendered = await renderMergedVideo({
                    clips: renderClips,
                    width: canvasSize.width,
                    height: canvasSize.height,
                    onProgress: (value) => setVideoMergeRenderProgress(value),
                });
                const video = await storeGeneratedVideo({ blob: rendered.blob });
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const size = fitNodeSize(video.width || rendered.width, video.height || rendered.height, spec.width, spec.height);
                const childId = nanoid();
                const title = `${mergeNode.title || t("canvas.nodeTypes.videoMerge")} ${t("canvas.videoMerge.mergedSuffix")}`;
                const child: CanvasNodeData = {
                    id: childId,
                    type: CanvasNodeType.Video,
                    title,
                    // 放合并节点正下方：它右边一般已经排满被拾取的素材节点。
                    position: { x: mergeNode.position.x, y: mergeNode.position.y + mergeNode.height + 96 },
                    width: size.width,
                    height: size.height,
                    metadata: { ...videoMetadata(video), videoMergeFrom: mergeNodeId },
                };
                setNodes((prev) => [...prev, child]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: mergeNodeId, toNodeId: childId }]);
                setSelectedNodeIds(new Set([childId]));
                hide();
                if (skipped > 0) message.warning(t("canvas.videoMerge.exportMissing", { count: skipped }));
                message.success(t("canvas.videoMerge.renderSuccess"));
            } catch (error) {
                hide();
                const code = error instanceof Error ? error.message : "";
                if (code === MERGE_RENDER_UNSUPPORTED) message.error(t("canvas.videoMerge.renderUnsupported"));
                else if (code === MERGE_RENDER_EMPTY) message.error(t("canvas.videoMerge.renderEmpty"));
                else message.error(error instanceof Error ? error.message : t("canvas.videoMerge.renderFailed"));
            } finally {
                for (const url of createdUrls) URL.revokeObjectURL(url);
                setVideoMergeRenderingNodeId((current) => (current === mergeNodeId ? null : current));
                setVideoMergeRenderProgress(0);
            }
        },
        [t],
    );

    // Toggle an audio node into/out of the merge selection while "pick" mode is active.
    const toggleAudioMergePick = useCallback((nodeId: string) => {
        setAudioMergeSelected((prev) => {
            const next = prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId];
            audioMergeSelectedRef.current = next;
            return next;
        });
    }, []);

    const handleNodeSelectCapture = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            if (event.button !== 0) return;
            // 弹窗 / 浮层内的按下不参与画布选中，也不该抢走浮层里输入框的焦点。
            if (isOverlayEventTarget(event.target)) return;
            // Audio-merge "pick" mode: clicking an audio node toggles it in/out of the merge list,
            // instead of performing normal canvas selection.
            if (audioMergePickingRef.current) {
                const clicked = nodesRef.current.find((node) => node.id === nodeId);
                if (clicked?.type === CanvasNodeType.Audio) {
                    event.preventDefault();
                    toggleAudioMergePick(nodeId);
                    pendingSelectionRef.current = null;
                    return;
                }
            }
            // 视频合并不再有「拾取模式」：素材靠连线进来（选中合并节点按 X，再点素材节点）。
            // Keep Alt+drag from focusing the browser menu bar (Windows).
            if (event.altKey) event.preventDefault();
            blurActiveCanvasTextInput(event.target);
            setContextMenu(null);
            setHoveredNodeId(null);
            setSelectedConnectionId(null);
            const currentConnection = connectingParamsRef.current;
            // Sticky X mode: keep the anchor node selected and link every clicked peer until X/Esc.
            // Shift+click a group member expands to the whole group (same as clicking the group frame).
            if (currentConnection?.sticky) {
                if (currentConnection.nodeId !== nodeId) {
                    let targetId = nodeId;
                    if (event.shiftKey) {
                        const clicked = nodesRef.current.find((node) => node.id === nodeId);
                        const groupId = clicked?.type === CanvasNodeType.Group ? clicked.id : clicked?.metadata?.groupId;
                        if (groupId) targetId = groupId;
                    }
                    connectNodes(currentConnection, targetId);
                }
                const keep = new Set([currentConnection.nodeId]);
                setSelectedNodeIds(keep);
                setToolbarNodeId(currentConnection.nodeId);
                pendingSelectionRef.current = keep;
                return;
            }
            if (currentConnection && currentConnection.nodeId !== nodeId) {
                connectNodes(currentConnection, nodeId);
                setConnecting(null);
                setPendingConnectionCreate(null);
            }
            const { nextSelected } = selectNodeByEvent(event, nodeId);
            pendingSelectionRef.current = nextSelected;
        },
        [connectNodes, selectNodeByEvent, setConnecting, toggleAudioMergePick],
    );

    const handleNodeMouseDown = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            event.stopPropagation();
            // 中键 / 右键不拖节点：中键留给面板内滚动画布或内容滚动，右键留给菜单。
            if (event.button !== 0) return;
            /**
             * 已经有文字选区时让位给「扩选」（2026-12-07）：
             * 在可选中文字的区块里（文本节点 / 脚本单元格）双击选了词、再 Shift+拖想扩选，
             * 若这里还启动节点拖拽，节点一移动选区就没了 —— 用户看到的是「选不住、复制不上」。
             * 全新的一次按下（没有选区）仍然按原样拖节点，手感不变。
             */
            const activeSelection = window.getSelection();
            if (activeSelection && !activeSelection.isCollapsed && activeSelection.toString().trim()) {
                const anchor = activeSelection.anchorNode;
                const anchorElement = anchor instanceof Element ? anchor : anchor?.parentElement || null;
                const inSelectableText = anchorElement?.closest("[data-canvas-selectable-text]") || (event.target instanceof Element ? event.target.closest("[data-canvas-selectable-text]") : null);
                if (inSelectableText) {
                    pendingSelectionRef.current = null;
                    return;
                }
            }
            // 弹窗 / 浮层内的按下不能开始拖节点：portal 事件沿组件树冒泡，弹窗挂在节点子树里时会误触。
            if (isOverlayEventTarget(event.target)) return;
            // Audio-merge "pick" mode: a click on an audio node only toggles it in the merge list and
            // must never start a node drag.
            if (audioMergePickingRef.current) {
                const clicked = nodesRef.current.find((node) => node.id === nodeId);
                if (clicked?.type === CanvasNodeType.Audio) {
                    pendingSelectionRef.current = null;
                    return;
                }
            }
            // While sticky-linking, clicks only create edges âdo not start a drag on the clicked peer.
            if (connectingParamsRef.current?.sticky) {
                pendingSelectionRef.current = null;
                return;
            }
            // Windows: Alt+click otherwise focuses the browser menu bar and can cancel the drag.
            if (event.altKey) event.preventDefault();
            // Capture already selected the node; this only starts dragging, with a fallback selection if capture did not run.
            const currentNodes = nodesRef.current;
            const nextSelected = pendingSelectionRef.current ?? selectNodeByEvent(event, nodeId).nextSelected;
            pendingSelectionRef.current = null;
            const dragIds = new Set(nextSelected);
            currentNodes.forEach((node) => {
                if (!nextSelected.has(node.id)) return;
                if (node.type === CanvasNodeType.Group) {
                    currentNodes.forEach((child) => {
                        if (child.metadata?.groupId === node.id) dragIds.add(child.id);
                    });
                }
            });
            const initialSelectedNodes = currentNodes.filter((node) => dragIds.has(node.id)).map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
            dragRef.current = {
                isDraggingNode: true,
                hasMoved: false,
                isAltCopyDrag: event.altKey,
                copySpawned: false,
                startX: event.clientX,
                startY: event.clientY,
                initialSelectedNodes,
                initialById: buildDragBaseMap(initialSelectedNodes),
                liveDx: 0,
                liveDy: 0,
                liveDropTargetId: null,
                liveActive: false,
                paintSession: null,
            };
            historyPausedRef.current = true;
            nodeDraggingRef.current = true;
            setHoveredNodeId(null);
            // Do NOT setIsNodeDragging(true) yet — a plain click would flip it true→false and
            // re-render every visible node (suppressHover / toolbar). Promote only after move.
        },
        [selectNodeByEvent],
    );

    const spawnAltCopyDragNodes = useCallback(() => {
        const sourceIds = new Set(dragRef.current.initialSelectedNodes.map((item) => item.id));
        if (!sourceIds.size) return false;

        const sources = nodesRef.current.filter((node) => sourceIds.has(node.id));
        if (!sources.length) return false;

        const idMap = new Map<string, string>();
        const stamped = Date.now();
        const clones = sources.map((node, index) => {
            const id = `${node.type}-${stamped}-${index}-${Math.random().toString(36).slice(2, 7)}`;
            idMap.set(node.id, id);
            return {
                ...node,
                id,
                title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
                position: { ...node.position },
                metadata: node.metadata ? { ...node.metadata } : undefined,
            };
        });

        const pastedNodes = clones.map((node) => {
            const groupId = node.metadata?.groupId;
            if (!groupId) return node;
            const remapped = idMap.get(groupId);
            return remapped ? { ...node, metadata: { ...node.metadata, groupId: remapped } } : node;
        });

        const nextConnections = cloneConnectionsForCopiedNodes(connectionsRef.current, idMap, stamped);

        // Must update React state (not only nodesRef): layout sync overwrites nodesRef from state,
        // and drag-preview only paints nodes present in state.
        nodesRef.current = [...nodesRef.current, ...pastedNodes];
        setNodes((prev) => {
            const ids = new Set(prev.map((node) => node.id));
            const missing = pastedNodes.filter((node) => !ids.has(node.id));
            return missing.length ? [...prev, ...missing] : prev;
        });
        if (nextConnections.length) {
            const keys = new Set(connectionsRef.current.map((connection) => `${connection.fromNodeId}\0${connection.toNodeId}`));
            const uniqueConnections = nextConnections.filter((connection) => !keys.has(`${connection.fromNodeId}\0${connection.toNodeId}`));
            if (uniqueConnections.length) {
                connectionsRef.current = [...connectionsRef.current, ...uniqueConnections];
                setConnections((prev) => [...prev, ...uniqueConnections]);
            }
        }
        setSelectedNodeIds(new Set(pastedNodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        const nextInitial = pastedNodes.map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
        dragRef.current.initialSelectedNodes = nextInitial;
        dragRef.current.initialById = buildDragBaseMap(nextInitial);
        dragRef.current.copySpawned = true;
        // New clone ids — rebuild cached DOM handles on the next paint frame.
        if (dragRef.current.paintSession) {
            refreshNodeDragPaintSession(
                dragRef.current.paintSession,
                nextInitial.map((item) => item.id),
                connectionsRef.current,
                containerRef.current || document,
            );
        } else {
            dragRef.current.paintSession = null;
        }
        return true;
    }, []);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (!dragRef.current.isDraggingNode) return;

        const wasAltCopy = dragRef.current.isAltCopyDrag;
        const copySpawned = dragRef.current.copySpawned;
        const wasClick = !dragRef.current.hasMoved && dragRef.current.initialSelectedNodes.length === 1 && !(wasAltCopy && copySpawned);
        const clickedNodeId = dragRef.current.initialSelectedNodes[0]?.id;
        const currentViewport = viewportRef.current;
        const dx = clientX == null ? 0 : (clientX - dragRef.current.startX) / currentViewport.k;
        const dy = clientY == null ? 0 : (clientY - dragRef.current.startY) / currentViewport.k;
        const initialPositions = dragRef.current.initialSelectedNodes;
        const initialById = dragRef.current.initialById;

        historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        dragRef.current.liveActive = false;
        clearNodeDragPaintSession(dragRef.current.paintSession);
        dragRef.current.paintSession = null;
        setIsNodeDragging((was) => (was ? false : was));
        setDropTargetGroupId(null);
        if (dragRef.current.hasMoved && clientX != null && clientY != null && (!wasAltCopy || copySpawned)) {
            const movedIds = new Set(initialPositions.map((item) => item.id));
            setNodes((prev) => {
                const ids = new Set(prev.map((node) => node.id));
                const missing = nodesRef.current.filter((node) => movedIds.has(node.id) && !ids.has(node.id));
                const base = missing.length ? [...prev, ...missing] : prev;
                const moved = base.map((node) => {
                    const initial = initialById.get(node.id);
                    return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                });
                const targetGroup = findGroupDropTarget(movedIds, moved);
                if (targetGroup) return snapNodesIntoGroup(movedIds, moved, targetGroup);
                return moved.map((node) => {
                    if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
                    const groupId = findContainingGroupId(node, moved);
                    if (node.metadata?.groupId === groupId) return node;
                    return { ...node, metadata: { ...node.metadata, groupId } };
                });
            });
        }

        dragRef.current.isDraggingNode = false;
        dragRef.current.hasMoved = false;
        dragRef.current.isAltCopyDrag = false;
        dragRef.current.copySpawned = false;
        dragRef.current.initialSelectedNodes = [];
        dragRef.current.initialById = new Map();
        dragRef.current.liveDx = 0;
        dragRef.current.liveDy = 0;
        dragRef.current.liveDropTargetId = null;
        dragRef.current.paintSession = null;
        if (wasClick && clickedNodeId) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            const clickedDefinition = clickedNode ? getNodeDefinition(clickedNode.type) : undefined;
            // Defer panel mount so selection chrome paints first (video nodes are especially heavy).
            startTransition(() => {
            if (clickedDefinition?.hidePanel) {
                // Clicking a display-only plugin node selects it without opening a lower panel.
                setDialogNodeId((current) => (current === clickedNodeId ? current : null));
            } else if (clickedNode?.type !== CanvasNodeType.Group) {
                setDialogNodeId(clickedNodeId);
                setDismissedGeneratingNodeIds((prev) => (prev.has(clickedNodeId) ? new Set([...prev].filter((id) => id !== clickedNodeId)) : prev));
            }
            });
        }
    }, []);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            const currentViewport = viewportRef.current;

            if (dragRef.current.isDraggingNode) {
                // Skip screenToCanvas / getBoundingClientRect on the drag hot path — dx/dy only needs client delta.
                const dx = (event.clientX - dragRef.current.startX) / currentViewport.k;
                const dy = (event.clientY - dragRef.current.startY) / currentViewport.k;
                if (Math.abs(event.clientX - dragRef.current.startX) > 3 || Math.abs(event.clientY - dragRef.current.startY) > 3) {
                    if (!dragRef.current.hasMoved) {
                    dragRef.current.hasMoved = true;
                        setIsNodeDragging(true);
                    }
                }

                // Alt+drag: keep originals still until the copy is spawned past the move threshold.
                if (dragRef.current.isAltCopyDrag && !dragRef.current.copySpawned) {
                    if (!dragRef.current.hasMoved) return;
                    if (!spawnAltCopyDragNodes()) return;
                }

                // DOM-only preview — zero React setState on the hot path (drop highlight is DOM too).
                if (rafRef.current) cancelAnimationFrame(rafRef.current);
                rafRef.current = requestAnimationFrame(() => {
                    const drag = dragRef.current;
                    const movedIds = drag.initialById;
                    const movedIdSet = new Set(movedIds.keys());
                    const nextDropTargetId =
                        findGroupDropTargetOffset(movedIdSet, nodesRef.current, drag.initialById, dx, dy)?.id || null;
                    drag.liveDx = dx;
                    drag.liveDy = dy;
                    drag.liveDropTargetId = nextDropTargetId;
                    drag.liveActive = true;
                    paintLiveNodeDrag();
                    rafRef.current = null;
                });
                return;
            }

            const nextWorld = screenToCanvas(event.clientX, event.clientY);
            mouseWorldRef.current = nextWorld;

            if (connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(nextWorld);
            }
        },
        [getConnectionDropTarget, paintLiveNodeDrag, screenToCanvas, spawnAltCopyDragNodes],
    );

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;

            if (event.buttons === 0) {
                selectionBoxRef.current = null;
                setSelectionBox(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current.forEach((node) => {
                const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;

                if (intersects) nextSelected.add(node.id);
            });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            // Only update selection when the set actually changed; a marquee that slides over the
            // same nodes would otherwise re-render every node on each pointermove.
            const prevSelected = selectedNodeIdsRef.current;
            const changed = nextSelected.size !== prevSelected.size || Array.from(nextSelected).some((id) => !prevSelected.has(id));
            if (changed) setSelectedNodeIds(nextSelected);
        },
        [screenToCanvas],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            finishNodeDrag(event.clientX, event.clientY);

            selectionBoxRef.current = null;
            setSelectionBox(null);

            if (pendingConnectionCreateRef.current) return;

            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                // Sticky X mode already links on mousedown capture; mouseup must not clear or re-link.
                if (currentConnection.sticky) return;
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (dropTarget.isNearNode) {
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                    setPendingConnectionCreate({ connection: currentConnection, position: screenToCanvas(event.clientX, event.clientY) });
                }
            }
        },
        [connectNodes, finishNodeDrag, getConnectionDropTarget, screenToCanvas, setConnecting],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => finishNodeDrag(event.clientX, event.clientY);
        const cancelNodeDrag = () => finishNodeDrag();
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancelNodeDrag);
        window.addEventListener("blur", cancelNodeDrag);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        return () => {
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancelNodeDrag);
            window.removeEventListener("blur", cancelNodeDrag);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
        };
    }, [finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove]);

    const createImageFileNode = useCallback(
        async (file: File, position: Position) => {
            const image = await uploadImage(file);
            const size = fitNodeSize(image.width, image.height);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const newNode: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: file.name,
                position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                width: size.width,
                height: size.height,
                metadata: imageMetadata(image),
            };
            await commitNodesNow([...nodesRef.current, newNode]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [commitNodesNow],
    );

    const createVideoFileNode = useCallback(
        async (file: File, position: Position) => {
            const video = await uploadMediaFile(file, "video");
            const size = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
            const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            await commitNodesNow([
                ...nodesRef.current,
                {
                    id,
                    type: CanvasNodeType.Video,
                    title: file.name,
                    position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                    width: size.width,
                    height: size.height,
                    metadata: videoMetadata(video),
                },
            ]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [commitNodesNow],
    );

    const createAudioFileNode = useCallback(
        async (file: File, position: Position) => {
            const audio = await uploadMediaFile(file, "audio");
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
            const id = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            await commitNodesNow([
                ...nodesRef.current,
                {
                    id,
                    type: CanvasNodeType.Audio,
                    title: file.name,
                    position: { x: position.x - spec.width / 2, y: position.y - spec.height / 2 },
                    width: spec.width,
                    height: spec.height,
                    metadata: audioMetadata(audio),
                },
            ]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
        },
        [commitNodesNow],
    );

    const createDocumentTextNode = useCallback(
        async (file: File, position: Position) => {
            try {
                const content = await readDocumentAsText(file);
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                const node = {
                    ...createCanvasNode(CanvasNodeType.Text, position, { content, status: NODE_STATUS_SUCCESS, fontSize: DEFAULT_CANVAS_FONT_SIZE }),
                    title: file.name.replace(/\.[^.]+$/, "").slice(0, 48) || file.name,
                    position: { x: position.x - spec.width / 2, y: position.y - spec.height / 2 },
                };
                setNodes((prev) => [...prev, node]);
                setSelectedNodeIds(new Set([node.id]));
                setSelectedConnectionId(null);
                setDialogNodeId(node.id);
                return true;
            } catch (error) {
                message.error(error instanceof Error ? error.message : t("canvas.projectPage.documentReadFailed"));
                return false;
            }
        },
        [message, t],
    );

    const applyDocumentToTextNode = useCallback(
        async (nodeId: string, file: File) => {
            try {
                const content = await readDocumentAsText(file);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId
                            ? {
                                  ...node,
                                  type: CanvasNodeType.Text,
                                  title: file.name.replace(/\.[^.]+$/, "").slice(0, 48) || file.name,
                                  metadata: { ...node.metadata, content, status: NODE_STATUS_SUCCESS, errorDetails: undefined },
                              }
                            : node,
                    ),
                );
                setSelectedNodeIds(new Set([nodeId]));
                setSelectedConnectionId(null);
                setDialogNodeId(nodeId);
                return true;
            } catch (error) {
                message.error(error instanceof Error ? error.message : t("canvas.projectPage.documentReadFailed"));
                return false;
            }
        },
        [message, t],
    );

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const node = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || t("canvas.projectPage.clipboardText"),
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter, t],
    );

    const pasteClipboardImageFile = useCallback(
        (file: File, position: Position = getPastePosition()) => {
            /**
             * 🔴 以前这里是 `if (!file.type.startsWith("image/")) return false;` —— 静默丢弃。
             *    剪贴板里的图**有一半情况 MIME 是空的**（Windows 截图工具、从某些软件复制的位图、
             *    PNG 剪贴板只给 `image/png` 的 `getType` 失败），用户在画布上 Ctrl+V 半天没反应，
             *    也不知道是被拒了还是卡住了。现在：认不出类型也照样往下试，真解不开再报真因。
             */
            void (async () => {
                try {
                    await createImageFileNode(file, position);
                    message.success(t("canvas.projectPage.clipboardImageAdded"));
                } catch (error) {
                    console.error("[canvas] clipboard image failed", error);
                    // 把真实原因带出来（HEIC 浏览器解不了 / 8 秒读取超时 / 落库失败），别只剩一句笼统话
                    const detail = error instanceof Error ? error.message.trim() : "";
                    message.error(detail || t("canvas.projectPage.clipboardImageFailed"));
                }
            })();
            return true;
        },
        [createImageFileNode, getPastePosition, message, t],
    );

    /**
     * 一批文件 → 节点（按类型分流：文档 / 音频 / 视频 / 图片），拖拽与粘贴共用。
     * 多个文件按 40px 阶梯错开，避免精确叠在同一处。
     */
    const createNodesFromFiles = useCallback(
        async (files: File[], basePosition: Position) => {
            const STAGGER = 40;
            // 必须串行：并行时多个 commitNodesNow 会互相覆盖 nodesRef，刷新只剩最后一张。
            // 入库前再 materialize 一次：粘贴 / 拖入共用，确保不是 DataTransfer 抽空后的空壳 File。
            // 整批 await 到 flush：拖入后立刻刷新也不能丢掉刚写入的 storageKey。
            for (let index = 0; index < files.length; index += 1) {
                const position = { x: basePosition.x + index * STAGGER, y: basePosition.y + index * STAGGER };
                try {
                    const file = await materializeLocalFile(files[index]!);
                    const kind = resolveClipboardMediaKind(file);
                    if (kind === "document") await createDocumentTextNode(file, position);
                    else if (kind === "audio") await createAudioFileNode(file, position);
                    else if (kind === "video") await createVideoFileNode(file, position);
                    else await createImageFileNode(file, position);
                } catch (error) {
                    console.error("[canvas] file node failed", error);
                    // 上传层给的才是真原因（「视频保存失败：这条是 ProRes 编码……」），
                    // 以前一律吞成「剪贴板图片添加失败」，用户只知道「拖不进去」。
                    const detail = error instanceof Error ? error.message.trim() : "";
                    message.error(detail || t("canvas.projectPage.clipboardImageFailed"));
                }
            }
        },
        [createAudioFileNode, createDocumentTextNode, createImageFileNode, createVideoFileNode, message, t],
    );

    /**
     * 剪贴板 html 里只有远程图地址时，把图抓回来落成图片节点。
     *
     * 走 `imageToDataUrl`（内部已有代理兜底），比 `fetch` 直连更能过掉没给 CORS 的站点；
     * 抓不下来就明确报错，别让用户对着空白画布猜。
     */
    const pasteRemoteImage = useCallback(
        async (url: string, position: Position = getPastePosition()) => {
            try {
                const dataUrl = await imageToDataUrl({ url });
                const file = dataUrlToClipboardFile(dataUrl);
                if (!file) throw new Error(t("canvas.projectPage.clipboardImageFailed"));
                await createImageFileNode(file, position);
                message.success(t("canvas.projectPage.clipboardImageAdded"));
            } catch (error) {
                console.warn("[canvas] clipboard remote image failed", url, error);
                message.error(t("canvas.projectPage.clipboardImageFailed"));
            }
        },
        [createImageFileNode, getPastePosition, message, t],
    );

    /** 剪贴板里的远程视频地址 → 下载后落成视频节点。 */
    const pasteRemoteVideo = useCallback(
        async (url: string, position: Position = getPastePosition()) => {
            try {
                const response = await fetch(url);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const blob = await response.blob();
                const mime = blob.type || "video/mp4";
                const extension = mime.split("/")[1]?.split(";")[0] || url.split("?")[0].split(".").pop() || "mp4";
                const file = new File([blob], `clipboard-video.${extension}`, { type: mime.startsWith("video/") ? mime : "video/mp4" });
                await createVideoFileNode(file, position);
                message.success(t("canvas.projectPage.clipboardVideoAdded"));
            } catch (error) {
                console.warn("[canvas] clipboard remote video failed", url, error);
                message.error(t("canvas.projectPage.clipboardVideoFailed"));
            }
        },
        [createVideoFileNode, getPastePosition, message, t],
    );

    const pasteSystemClipboard = useCallback(async () => {
        if (!navigator.clipboard?.read) return;
        try {
            const items = await navigator.clipboard.read();
            const imageItem = items.find((item) => item.types.some((type) => type.startsWith("image/")));
            if (imageItem) {
                const imageType = imageItem.types.find((type) => type.startsWith("image/"));
                if (!imageType) return;
                const blob = await imageItem.getType(imageType);
                // 扩展名跟着真实 MIME 走：以前一律叫 `.png`，HEIC / JPEG 会被贴错名字
                // （HEIC 顶着 .png 更像「格式不支持」而不是「名字写错了」）。
                const subtype = imageType.split("/")[1]?.split(";")[0]?.replace(/\+.*$/, "") || "png";
                const file = new File([blob], `clipboard-image.${subtype}`, { type: imageType });
                pasteClipboardImageFile(file);
                return;
            }
            const videoItem = items.find((item) => item.types.some((type) => type.startsWith("video/")));
            if (videoItem) {
                const videoType = videoItem.types.find((type) => type.startsWith("video/"));
                if (videoType) {
                    const blob = await videoItem.getType(videoType);
                    const extension = videoType.split("/")[1]?.split(";")[0] || "mp4";
                    const file = new File([blob], `clipboard-video.${extension}`, { type: videoType });
                    await createVideoFileNode(file, getPastePosition());
                    message.success(t("canvas.projectPage.clipboardVideoAdded"));
                    return;
                }
            }

            const text = await navigator.clipboard.readText();
            const remoteVideo = extractClipboardRemoteVideo(text);
            if (remoteVideo) {
                await pasteRemoteVideo(remoteVideo, getPastePosition());
                return;
            }
            if (createTextNodeFromClipboard(text)) message.success(t("canvas.projectPage.clipboardTextAdded"));
        } catch (error) {
            // `clipboard.read()` 在 Firefox 没实现、在 iframe / 未授权时抛 NotAllowedError。
            // 这里只当兜底，失败不该静默：至少让用户知道该用 Ctrl+V 或拖拽。
            console.warn("[canvas] async clipboard read failed", error);
            message.warning(t("canvas.projectPage.clipboardReadBlocked"));
        }
    }, [createTextNodeFromClipboard, createVideoFileNode, getPastePosition, message, pasteClipboardImageFile, pasteRemoteVideo, t]);

    const resetSelectedNodesToOriginalSize = useCallback(
        (explicitIds?: Iterable<string>) => {
            const selectedIds = new Set(explicitIds || selectedNodeIdsRef.current);
            if (!selectedIds.size) {
                const fallbackId = toolbarNodeIdRef.current || hoveredNodeIdRef.current;
                if (fallbackId) selectedIds.add(fallbackId);
            }
            if (!selectedIds.size) {
                message.warning(t("canvas.shortcut.selectNodeToResetSize"));
                return;
            }

            const eligible = nodesRef.current.filter((node) => {
                if (!selectedIds.has(node.id)) return false;
                if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Annotate) return false;
                return Boolean(resolveNodeMediaNaturalSize(node));
            });

            if (!eligible.length) {
                message.warning(t("canvas.shortcut.resetSizeNeedMedia"));
                return;
            }

            const eligibleIds = new Set(eligible.map((node) => node.id));
            setNodes((prev) =>
                prev.map((node) => {
                    if (!eligibleIds.has(node.id)) return node;
                    const natural = resolveNodeMediaNaturalSize(node);
                    if (!natural) return node;
                    const size = defaultFitSizeForNode(node, natural);
                    const nextWidth = Math.max(1, Math.round(size.width));
                    const nextHeight = Math.max(1, Math.round(size.height));
                    const centerX = node.position.x + node.width / 2;
                    const centerY = node.position.y + node.height / 2;
                    return {
                        ...node,
                        width: nextWidth,
                        height: nextHeight,
                        position: { x: centerX - nextWidth / 2, y: centerY - nextHeight / 2 },
                        metadata: {
                            ...node.metadata,
                            freeResize: false,
                            naturalWidth: node.metadata?.naturalWidth || natural.width,
                            naturalHeight: node.metadata?.naturalHeight || natural.height,
                        },
                    };
                }),
            );
            message.success(t("canvas.shortcut.restoreSizeDone", { count: eligible.length }));
        },
        [message, t],
    );

    // Backquote shortcut: put the selected node window(s) back to the size they were created
    // with. Media nodes are filled into a per-type default box the moment their content
    // arrives — every generation path funnels through fitNodeSize(natural, NODE_DEFAULT_SIZE
    // ...) — so restoring "the initial size" means restoring that very same box. The 640×640
    // "100% display" box used by the media scale menu is deliberately NOT reused here: it makes
    // an image window jump to a size the user never saw (that is what the "." shortcut and the
    // image toolbar "original size" action do). Every non-media node falls back to its registry
    // default size. Windows keep their centre and the free-resize lock is restored.
    const resetSelectedNodesWindowSize = useCallback(
        (explicitIds?: Iterable<string>) => {
            const selectedIds = new Set(explicitIds || selectedNodeIdsRef.current);
            if (!selectedIds.size) {
                const fallbackId = toolbarNodeIdRef.current || hoveredNodeIdRef.current;
                if (fallbackId) selectedIds.add(fallbackId);
            }
            if (!selectedIds.size) {
                message.warning(t("canvas.shortcut.selectNodeToResetWindow"));
                return;
            }

            const targetSizeFor = (node: CanvasNodeData) => {
                const spec = getNodeSpec(node.type);
                if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Annotate) {
                    const natural = resolveNodeMediaNaturalSize(node);
                    if (natural && natural.width > 0 && natural.height > 0) {
                        if (node.type === CanvasNodeType.Video) return fitNodeSize(natural.width, natural.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                        return fitNodeSize(natural.width, natural.height, spec.width, spec.height);
                    }
                }
                return { width: spec.width, height: spec.height };
            };

            const eligible = nodesRef.current.filter((node) => {
                if (!selectedIds.has(node.id)) return false;
                // A group is a container region, not a window: shrinking it would strand its children.
                if (node.type === CanvasNodeType.Group) return false;
                const target = targetSizeFor(node);
                const sizeChanged = Math.abs(target.width - node.width) >= 1 || Math.abs(target.height - node.height) >= 1;
                return sizeChanged || Boolean(node.metadata?.freeResize);
            });

            if (!eligible.length) {
                message.info(t("canvas.shortcut.resetWindowAlready"));
                return;
            }

            const eligibleIds = new Set(eligible.map((node) => node.id));
            setNodes((prev) =>
                prev.map((node) => {
                    if (!eligibleIds.has(node.id)) return node;
                    const target = targetSizeFor(node);
                    const nextWidth = Math.max(1, Math.round(target.width));
                    const nextHeight = Math.max(1, Math.round(target.height));
                    const centerX = node.position.x + node.width / 2;
                    const centerY = node.position.y + node.height / 2;
                    return {
                        ...node,
                        width: nextWidth,
                        height: nextHeight,
                        position: { x: centerX - nextWidth / 2, y: centerY - nextHeight / 2 },
                        metadata: { ...node.metadata, freeResize: false },
                    };
                }),
            );
            message.success(t("canvas.shortcut.resetWindowDone", { count: eligible.length }));
        },
        [message, t],
    );

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            // Let native copy/paste/select work inside text fields and edit dialogs.
            // Do not treat data-canvas-no-zoom as a shortcut blocker (videos/prompt chrome use it only to disable wheel zoom).
            if (
                event.target instanceof HTMLInputElement ||
                event.target instanceof HTMLTextAreaElement ||
                event.target instanceof HTMLSelectElement ||
                target?.closest("[contenteditable],[data-canvas-text-input],[data-canvas-shortcuts-ignore],.ant-modal,.ant-input,.ant-input-textarea")
            ) {
                return;
            }

            const key = keyLower(event);
            const isModifierShortcut = event.metaKey || event.ctrlKey;

            // "." is the media-only "100% display box" reset shared with the image toolbar
            // ("original size"): it re-fits media into fitNodeSize(natural, 640, 640).
            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === ".") {
                event.preventDefault();
                resetSelectedNodesToOriginalSize();
                return;
            }

            // "`" (and Backquote on layouts where key is remapped) restores the selected node
            // window(s) to the size they were created with (per-type default box for media,
            // registry default for everything else). "." stays separate: it is the media-only
            // "100% display box" action shared with the image toolbar.
            if (!isModifierShortcut && !event.altKey && !event.shiftKey && (event.key === "`" || event.code === "Backquote")) {
                event.preventDefault();
                resetSelectedNodesWindowSize();
                return;
            }

            if (isModifierShortcut && (key === "c" || key === "v" || key === "x" || key === "a") && isCanvasTextInteractionTarget(event.target)) return;
            /**
             * 画布内选中的文字优先走我们自己的复制（2026-12-07 修「很多复制不上」）。
             *
             * 🔴 以前这里是「writeText 之后直接 return，不 preventDefault」，结果浏览器原生 copy
             * 紧接着还会再跑一遍，它是从**当前焦点元素**取选区 —— 而焦点经常还停在某个输入框 /
             * 搜索框里（用户点过输入框又回画布拖选）。那个输入框的选区是空的，于是刚写进剪贴板
             * 的文字被原生 copy 覆盖成空 → 表现就是「明明选中了，粘贴出来什么都没有」。
             *
             * 现在：只要选区不在可编辑控件里，就由我们接管并 **preventDefault**，
             * 用同步的 execCommand 通道写剪贴板（`copy-to-clipboard`），
             * 不再依赖异步的 `navigator.clipboard`（它会在失焦 / 无权限时静默失败）。
             */
            if (isModifierShortcut && !event.altKey && key === "c") {
                const selection = window.getSelection();
                const selectedText = selection?.toString() || "";
                if (selectedText.trim()) {
                    const anchor = selection?.anchorNode;
                    const anchorElement = anchor instanceof Element ? anchor : anchor?.parentElement || null;
                    // 选区本身在输入框 / textarea / contenteditable 里：交回原生，别抢（否则复制不全）。
                    if (!isCanvasTextPasteTarget(anchorElement)) {
                        event.preventDefault();
                        copyTextToClipboard(selectedText);
                        return;
                    }
                }
            }

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "s") {
                event.preventDefault();
                void handleDraftShortcut();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "c") {
                event.preventDefault();
                copySelectedNodes();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "v") {
                // **绝不在这里 `preventDefault()`**：一旦拦掉，原生 paste 事件就不触发，只剩
                // `navigator.clipboard.read()` 一条路（Firefox 没实现、iframe / 未授权直接
                // NotAllowedError），外部图片和文字就「总粘贴不上」。
                // 内部节点粘贴现在由 window paste 监听按「剪贴板指纹」判断（见 copySelectedNodes
                // 写指纹 + handlePaste 第 2 步），所以这里只让位、什么都不做。
                return;
            }

            if (event.altKey && !isModifierShortcut && !event.shiftKey && key === "q") {
                event.preventDefault();
                if (selectedNodeIdsRef.current.size) deleteNodes(new Set(selectedNodeIdsRef.current));
                else if (selectedConnectionId) deleteConnection(selectedConnectionId);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "q") {
                event.preventDefault();
                createNode(CanvasNodeType.Chat);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "e") {
                event.preventDefault();
                createNode(CanvasNodeType.Text);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "w") {
                event.preventDefault();
                createNode(CanvasNodeType.Image);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "r") {
                event.preventDefault();
                createNode(CanvasNodeType.Video);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "t") {
                event.preventDefault();
                createNode(CanvasNodeType.Audio);
                return;
            }

            // Z = 脚本生成器（分镜脚本节点）。Ctrl/Cmd+Z 是撤销，上面已提前 return，不会冲突。
            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "z") {
                event.preventDefault();
                createNode(CanvasNodeType.Script);
                return;
            }

            // V = 反推视频节点。Ctrl/Cmd+V 是粘贴，上面已提前 return，不会冲突。
            // 注意：视频合并节点的「往时间线加素材」已让位给 Shift+B（见下方），V 不再兼职。
            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "v") {
                event.preventDefault();
                createNode(CanvasNodeType.ReverseVideo);
                return;
            }

            // B = 新建视频合并节点，和 Q/E/W/R/T/Z/V 同属「新建节点」这一档。
            // 「往时间线里加素材」是同一字母的 Shift 档（见下方拾取分支）—— 两条分支各自把
            // shiftKey 写死在条件里，一次按键只会命中一条，绝不会又建节点又进拾取。
            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "b") {
                event.preventDefault();
                createNode(CanvasNodeType.VideoMerge);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "f") {
                event.preventDefault();
                // 未选节点：视角回到画布原点中心（与缩放控件「重置」同一口径）。
                // 选中恰好 1 个：最大化定位到该节点；多选仍提示先只留一个。
                if (selectedNodeIdsRef.current.size === 0) {
                    resetViewport();
                    return;
                }
                if (selectedNodeIdsRef.current.size !== 1) {
                    message.warning(t("canvas.shortcut.selectNodeToFocus"));
                    return;
                }
                focusNode(Array.from(selectedNodeIdsRef.current)[0]);
                return;
            }

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "c") {
                event.preventDefault();
                duplicateSelectedMediaAsNode();
                return;
            }

            /**
             * 起一条 sticky 连线：选中的节点当锚点，之后连点其他节点即可逐个接上。
             * X（通用连线）与 Shift+B（视频合并拾取）共用这一份，别各写一遍 —— 两处的锚点方向
             * （分组按 source、其余按 target）必须完全一致，复制一份迟早走偏。
             */
            const beginPickConnect = () => {
                if (selectedNodeIdsRef.current.size !== 1) {
                    message.warning(t("canvas.shortcut.selectNodeToConnect"));
                    return;
                }
                const outputNodeId = Array.from(selectedNodeIdsRef.current)[0];
                const outputNode = nodesRef.current.find((node) => node.id === outputNodeId);
                if (!outputNode) {
                    message.warning(t("canvas.shortcut.selectNodeToConnect"));
                    return;
                }
                // Sticky: selected node stays the receiver; click many providers until the key/Esc again.
                // 脚本节点**不走特例**：选中脚本节点后逐个点其他节点，即可把它们连进脚本节点 ——
                // 连进来的素材就成了「整表资产池」，这正是「拾取节点加入资产池」。
                // 想用弹窗添加资产，请点节点里的「+ 添加资产」按钮（节点内容区的 assetEntryRow）。
                //
                // ⚠️ 分组是唯一例外：它是**一捆素材**，键打在组上时用户想的是「把这组接到我刚点的节点」，
                // 所以按 source 起线（组 → 点到的节点），展开后就是 每个成员 → 目标。
                // 想反过来（把某个源推给组里每个成员），拖手柄连组即可，不用快捷键。
                const anchorHandleType = outputNode.type === CanvasNodeType.Group ? "source" : "target";
                setMouseWorld({ x: anchorHandleType === "source" ? outputNode.position.x + outputNode.width : outputNode.position.x, y: outputNode.position.y + outputNode.height / 2 });
                setConnecting({ nodeId: outputNodeId, handleType: anchorHandleType, sticky: true });
                setSelectedNodeIds(new Set([outputNodeId]));
                setToolbarNodeId(outputNodeId);
                setSelectedConnectionId(null);
                setPendingConnectionCreate(null);
                message.info(t("canvas.shortcut.connectHint"));
            };

            if (!isModifierShortcut && !event.altKey && !event.shiftKey && key === "x") {
                event.preventDefault();
                if (connectingParamsRef.current) {
                    setConnecting(null);
                    setPendingConnectionCreate(null);
                    message.info(t("canvas.shortcut.connectCanceled"));
                    return;
                }
                beginPickConnect();
                return;
            }

            // Shift+B = 「往时间线里加素材」：只对**选中的单个视频合并节点**生效，
            // 其他情况一律让位（连 preventDefault 都不做），免得占掉别处的 Shift+B。
            // 方向与 X 一致（合并节点是 target，点到的素材是 source），所以复用同一份起线动作。
            // （裸 B 已归「新建视频合并节点」，所以拾取只能挂在 Shift 档上。）
            if (!isModifierShortcut && !event.altKey && event.shiftKey && key === "b") {
                if (connectingParamsRef.current) {
                    event.preventDefault();
                    setConnecting(null);
                    setPendingConnectionCreate(null);
                    message.info(t("canvas.shortcut.connectCanceled"));
                    return;
                }
                const singleId = selectedNodeIdsRef.current.size === 1 ? Array.from(selectedNodeIdsRef.current)[0] : null;
                const singleNode = singleId ? nodesRef.current.find((node) => node.id === singleId) : null;
                if (singleNode?.type !== CanvasNodeType.VideoMerge) return;
                event.preventDefault();
                beginPickConnect();
                return;
            }

            if (event.key === "Delete" || event.key === "Backspace") {
                event.preventDefault();
                if (selectedNodeIdsRef.current.size) {
                    deleteNodes(new Set(selectedNodeIdsRef.current));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (event.key === "Escape") {
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setNodeCreatePosition(null);
                setSelectionBox(null);
                setConnecting(null);
                setHoveredNodeId(null);
                setToolbarNodeId(null);
                setDialogNodeId(null);
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setAnnotateNodeId(null);
                setPanoramaNodeId(null);
                setAdjustNodeId(null);
                setTextEditNodeId(null);
                setPendingConnectionCreate(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [
        copySelectedNodes,
        createNode,
        deleteConnection,
        deleteNodes,
        duplicateSelectedMediaAsNode,
        focusNode,
        handleDraftShortcut,
        message,
        pasteCopiedNodes,
        pasteSystemClipboard,
        redoCanvas,
        resetSelectedNodesToOriginalSize,
        resetSelectedNodesWindowSize,
        resetViewport,
        selectedConnectionId,
        setConnecting,
        t,
        undoCanvas,
    ]);

    // Space toggles the active media node (an activated video, or a single-selected audio). This
    // runs in the capture phase so it can consume the event before the canvas pan listener (also
    // on window, bubble phase) turns Space into a pan. No active media → the event falls through
    // and Space pans as usual.
    useEffect(() => {
        const handleMediaSpace = (event: KeyboardEvent) => {
            if (event.code !== "Space" || event.metaKey || event.ctrlKey || event.altKey) return;
            const target = event.target instanceof Element ? event.target : null;
            if (
                event.target instanceof HTMLInputElement ||
                event.target instanceof HTMLTextAreaElement ||
                event.target instanceof HTMLSelectElement ||
                target?.closest("[contenteditable],[data-canvas-text-input],[data-canvas-shortcuts-ignore],.ant-modal,.ant-input,.ant-input-textarea")
            ) {
                return;
            }
            const selectedId = selectedNodeIdsRef.current.size === 1 ? Array.from(selectedNodeIdsRef.current)[0] : null;
            const activeMedia = selectedId ? getCanvasMediaToggle(selectedId) : null;
            // A video still showing its poster registers no `toggle`, so Space stays canvas-pan.
            if (!activeMedia?.toggle) return;
            event.preventDefault();
            event.stopPropagation();
            activeMedia.toggle();
        };
        window.addEventListener("keydown", handleMediaSpace, true);
        return () => window.removeEventListener("keydown", handleMediaSpace, true);
    }, []);

    useEffect(() => {
        /**
         * **外部内容进画布的唯一可靠通道**：原生 paste 事件 + `event.clipboardData`。
         *
         * 它是同步的、不弹权限、Firefox / Safari / iframe 里都能用；而 `navigator.clipboard.read()`
         * 在 Firefox 根本没实现、在 iframe 或「拒绝了剪贴板权限」时抛 `NotAllowedError` ——
         * 之前 Ctrl+V 被 `preventDefault()` 干掉后只剩那条路，于是图片和文字「总粘贴不上」。
         *
         * 这里按 图片文件 → 内嵌 data: 图片 → 纯文本 的顺序消费；都没命中才退回异步 API。
         */
        const handlePaste = (event: ClipboardEvent) => {
            // 生图/生视频提示词、最大化编辑弹窗里粘贴时，绝不能被画布「落成文本节点」抢走。
            // 同时检查 event.target 与 document.activeElement（弹窗 focus trap 下 target 偶发不准）。
            if (isCanvasTextPasteTarget(event.target) || isCanvasTextPasteTarget(document.activeElement)) {
                return;
            }
            // 编辑弹窗 portal 可能挂在 body，再扫一遍 DOM 标记兜底。
            if (document.querySelector("[data-canvas-text-edit-dialog] .ant-modal-root, [data-canvas-text-edit-dialog]")) {
                const active = document.activeElement;
                if (active instanceof Element && active.closest("[data-canvas-text-edit-dialog],.ant-modal-root,.ant-modal-wrap")) {
                    return;
                }
            }

            const data = event.clipboardData;
            if (!data) {
                void pasteSystemClipboard();
                return;
            }

            const position = getPastePosition();

            // 1) 文件类：截图 / 从资源管理器复制 / 网页右键「复制图片」都会走到这里（Word、飞书不一定，见第 2 步）。
            const itemFiles = Array.from(data.items || [])
                .filter((item) => item.kind === "file")
                .map((item) => item.getAsFile())
                .filter((file): file is File => Boolean(file));
            const dropped = Array.from(data.files || []);
            const candidates = dropped.length ? dropped : itemFiles;
            const files = candidates.filter(isPasteableNodeFile);
            if (files.length) {
                event.preventDefault();
                // 剪贴板里的图常常没有文件名（`File.name === ""`），补一个，否则节点标题会是空白。
                const named = files.map((file, index) => {
                    if (file.name) return file;
                    /**
                     * 扩展名按 MIME 猜；MIME 也空就给个中性的 `image` ——
                     * 以前写 `bin`，会导致「拦截器判成图片 → 用 .bin 名字去解码 → 报格式不支持」，
                     * 用户完全看不懂。现在至少名字不误导，真解不开由解码层说清原因。
                     */
                    const extension = file.type.split("/")[1]?.split(";")[0] || "image";
                    return new File([file], `clipboard-${Date.now()}-${index + 1}.${extension}`, { type: file.type || "image/png" });
                });
                createNodesFromFiles(named, position);
                return;
            }

            const plain = data.getData("text/plain") || "";
            const html = data.getData("text/html");
            const plainText = plain.trim();
            /**
             * 剪贴板里同时带正文和一张图时（网页 / Word / 飞书复制整段），正文才是用户要的东西：
             * 只有「没有正文」或「正文就是这个图片地址」才把图单独落成节点，否则落到第 5 步当文本。
             * 少了这个判断，复制一段带插图的文章会只贴出一张图，看起来就是「文字没识别上」。
             */
            const onlyImageSource = (src: string) => !plainText || plainText === src;

            // 2) 画布内部复制：只有确认「剪贴板里这段文字是我们写的」才当成节点复制，否则一律当外部内容。
            //    以前这一步在 keydown 里无条件抢占，导致复制过节点之后所有外部粘贴都失效。
            const fingerprint = clipboardFingerprintRef.current;
            const internalNodes = Boolean(clipboardRef.current?.nodes.length);
            if (internalNodes) {
                const ownText = Boolean(fingerprint) && plain.trim() === fingerprint?.text.trim();
                // 刚按完 Ctrl+C（writeText 可能还没落地 / 被拒），且剪贴板里没有可用的外部内容。
                const justCopied = Boolean(fingerprint) && Date.now() - (fingerprint?.at || 0) < 800;
                if (ownText || (!plain.trim() && !html)) {
                    event.preventDefault();
                    pasteCopiedNodes();
                    return;
                }
                if (justCopied && !plain.trim()) {
                    event.preventDefault();
                    pasteCopiedNodes();
                    return;
                }
            }

            // 3) html 里内嵌的 data: 图（Word / 飞书 / 语雀 / 网页编辑器）。
            const embeddedImage = extractClipboardDataImage(html);
            if (embeddedImage && onlyImageSource(embeddedImage)) {
                const embeddedFile = dataUrlToClipboardFile(embeddedImage);
                if (embeddedFile) {
                    event.preventDefault();
                    pasteClipboardImageFile(embeddedFile, position);
                    return;
                }
            }

            // 4) html 里的远程图地址：剪贴板既没有 file 项、src 也不是 data:（网页正文最常见的形状）。
            const remoteImage = extractClipboardRemoteImage(html);
            if (remoteImage && onlyImageSource(remoteImage)) {
                event.preventDefault();
                void pasteRemoteImage(remoteImage, position);
                return;
            }

            // 4b) 远程 / 纯文本视频链接（浏览器「复制视频地址」、画布复制视频失败时的 URL 回退）。
            const remoteVideo = extractClipboardRemoteVideo(plain) || extractClipboardRemoteVideo(html);
            if (remoteVideo && (!plainText || plainText === remoteVideo || onlyImageSource(remoteVideo))) {
                event.preventDefault();
                void pasteRemoteVideo(remoteVideo, position);
                return;
            }

            // 5) 文本 / 富文本。纯文本本身就是 data: 媒体时按媒体节点落，别塞成一段 base64 文字。
            const text = plain.trim() ? plain : clipboardHtmlToText(html);
            const mediaFile = mediaFileFromClipboardText(text.trim());
            if (mediaFile) {
                event.preventDefault();
                createNodesFromFiles([mediaFile], position);
                return;
            }
            if (createTextNodeFromClipboard(text)) {
                event.preventDefault();
                message.success(t("canvas.projectPage.clipboardTextAdded"));
                return;
            }

            // 6) clipboardData 里什么都没有（部分内嵌 WebView / 扩展）：先试内部节点，再退回异步 Clipboard API。
            if (pasteCopiedNodes()) {
                event.preventDefault();
                return;
            }
            if (!plain && !html) void pasteSystemClipboard();
        };

        window.addEventListener("paste", handlePaste);
        return () => window.removeEventListener("paste", handlePaste);
    }, [createNodesFromFiles, createTextNodeFromClipboard, getPastePosition, message, pasteClipboardImageFile, pasteCopiedNodes, pasteRemoteImage, pasteRemoteVideo, pasteSystemClipboard, t]);

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting({ nodeId, handleType });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting],
    );

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, width, height, position: position || node.position } : node)));
    }, []);

    const handleNodeResizeStart = useCallback(() => {
        setIsNodeResizing(true);
    }, []);
    const handleNodeResizeEnd = useCallback(() => {
        setIsNodeResizing(false);
        // Corner-resize often leaves focus inside the prompt panel; blur so G/F shortcuts work right after.
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest("[data-canvas-shortcuts-ignore],[contenteditable],[data-canvas-text-input]")) {
            active.blur();
        }
    }, []);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, []);

    const scaleImageNodeDisplay = useCallback(
        async (node: CanvasNodeData, percent: number, options?: { silent?: boolean }) => {
            if (!node.metadata?.content) {
                if (!options?.silent) message.warning(t("canvas.shortcut.scaleNeedMedia"));
                return false;
            }
            if (percent >= 100) {
                if (!options?.silent) {
                    message.info(t("canvas.editors.scaleAlreadyFull"));
                    setScaleNodeId(null);
                }
                return false;
            }
            try {
                const sourceDataUrl = await imageToDataUrl({
                    url: node.metadata.content,
                    storageKey: node.metadata.storageKey,
                });
                const resized = await resizeDataUrlByPercent(sourceDataUrl, percent);
                if (!resized.changed) {
                    if (!options?.silent) {
                        message.info(t("canvas.editors.scaleAlreadyFull"));
                        setScaleNodeId(null);
                    }
                    return false;
                }
                const uploaded = await uploadImage(resized.dataUrl);
                const size = fitNodeSize(uploaded.width, uploaded.height);
                const centerX = node.position.x + node.width / 2;
                const centerY = node.position.y + node.height / 2;
                setNodes((prev) => {
                    const next = prev.map((item) => {
                        if (item.id !== node.id) return item;
                        const primaryId = item.metadata?.primaryImageId;
                        const images = item.metadata?.images?.map((image) =>
                            image.id === primaryId || (!primaryId && image.content === item.metadata?.content)
                                ? {
                                      ...image,
                                      content: uploaded.url,
                                      storageKey: uploaded.storageKey,
                                      naturalWidth: uploaded.width,
                                      naturalHeight: uploaded.height,
                                      bytes: uploaded.bytes,
                                      mimeType: uploaded.mimeType || image.mimeType,
                                      thumbnailContent: undefined,
                                      thumbnailStorageKey: undefined,
                                  }
                                : image,
                        );
                        return {
                            ...item,
                            width: size.width,
                            height: size.height,
                            position: { x: centerX - size.width / 2, y: centerY - size.height / 2 },
                            metadata: {
                                ...item.metadata,
                                ...imageMetadata(uploaded),
                                freeResize: false,
                                images,
                                primaryImageId: primaryId || item.metadata?.primaryImageId,
                                prompt: item.metadata?.prompt,
                                status: NODE_STATUS_SUCCESS,
                                errorDetails: undefined,
                            },
                        };
                    });
                    nodesRef.current = next;
                    return next;
                });
                if (!options?.silent) {
                    setScaleNodeId(null);
                    message.success(t("canvas.projectPage.scaleApplied", { percent, width: uploaded.width, height: uploaded.height }));
                }
                return true;
            } catch (error) {
                if (options?.silent) throw error;
                message.error(error instanceof Error ? error.message : t("canvas.editors.scaleFailed"));
                return false;
            }
        },
        [message, t],
    );

    /**
     * G（图片分支）：一次性把选中的图片 / 标注节点降到 99% 并覆盖。
     *
     * `options.silentIfEmpty`：G 现在还要顺带处理视频 —— 只选了视频时不该再弹
     * 「选中的节点没有可缩放的图片」，所以「选空 / 没图片」这两种情况静默返回 0；
     * 真的动了图（成功 / 已是原尺寸 / 出错）照旧给提示。
     * 返回成功张数（外层要合并两条分支的结果）。
     */
    const downscaleSelectedImagesTo99 = useCallback(async (options?: { silentIfEmpty?: boolean }) => {
        const selectedIds = new Set(selectedNodeIdsRef.current);
        if (!selectedIds.size) {
            const fallbackId = toolbarNodeIdRef.current || hoveredNodeIdRef.current;
            if (fallbackId) selectedIds.add(fallbackId);
        }
        if (!selectedIds.size) {
            if (!options?.silentIfEmpty) message.warning(t("canvas.shortcut.selectNodeToResetSize"));
            return 0;
        }

        const eligible = nodesRef.current.filter((node) => selectedIds.has(node.id) && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Annotate) && Boolean(node.metadata?.content));
        if (!eligible.length) {
            if (!options?.silentIfEmpty) message.warning(t("canvas.shortcut.scaleNeedMedia"));
            return 0;
        }

        let successCount = 0;
        let lastError: unknown;
        for (const node of eligible) {
            const latest = nodesRef.current.find((item) => item.id === node.id) || node;
            try {
                const ok = await scaleImageNodeDisplay(latest, 99, { silent: true });
                if (ok) successCount += 1;
            } catch (error) {
                lastError = error;
            }
        }

        if (successCount) {
            message.success(t("canvas.shortcut.resetSizeDone", { count: successCount }));
            return successCount;
        }
        if (lastError) {
            message.error(lastError instanceof Error ? lastError.message : t("canvas.editors.scaleFailed"));
            return 0;
        }
        message.info(t("canvas.editors.scaleAlreadyFull"));
        return 0;
    }, [message, scaleImageNodeDisplay, t]);

    // Capture-phase G 的键盘监听放在下面（`scaleSelectedVideosTo60` 之后）：视频分支要用的
    // `storeVideoToolResult` / `createAdjacentVideoNode` 在本文件更靠后的位置定义，
    // 提前挂依赖会踩 TDZ（渲染期就报 ReferenceError）。

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content } } : node)));
    }, []);

    /** Text double-click dialog / AI optimize: keep content + composer/prompt in lockstep. */
    const syncTextNodeBody = useCallback((nodeId: string, text: string) => {
        const patch = buildTextNodeBodyPatch(text);
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node)));
        nodesRef.current = nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node));
    }, []);
    const syncTextNodeBodyRef = useRef(syncTextNodeBody);
    syncTextNodeBodyRef.current = syncTextNodeBody;

    const textEditOptimizeOptions = useMemo(() => {
        if (!textEditNode || textEditNode.type !== CanvasNodeType.Text) {
            return { h3Optimize: null, violationOptimize: null, promptEdit: null, changanFormat: null, scheme04Format: null };
        }
        const nodeId = textEditNode.id;
        return buildCanvasTextEditOptimizeOptions({
            node: textEditNode,
            globalConfig: effectiveConfig,
            skillPacks: chatSkillPacks,
            textPrompts: effectiveConfig.textPrompts,
            applyOptimized: (text) => syncTextNodeBodyRef.current(nodeId, text),
        });
    }, [chatSkillPacks, effectiveConfig, textEditNode]);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, []);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        setExpandedImageNodeIds((current) => {
            const next = new Set(current);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    }, []);

    const setBatchPrimary = useCallback((nodeId: string, imageId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const image = node.metadata?.images?.find((item) => item.id === imageId);
                // ??? content ?? scrub??? storageKey ?? ??????????
                if (!image || !imageSlotHasRetainedMedia(image)) return node;
                const edge = Math.max(node.width, node.height);
                const size = node.metadata?.freeResize || (!image.naturalWidth && !image.naturalHeight)
                    ? { width: node.width, height: node.height }
                    : fitNodeSize(image.naturalWidth, image.naturalHeight, edge, edge);
                // ???????? = ????????????????????
                const images = orderImagesPrimaryLast(node.metadata?.images || [], image.id);
                return {
                    ...node,
                    position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                    ...size,
                    metadata: {
                        ...node.metadata,
                        content: image.content || undefined,
                        storageKey: image.storageKey || undefined,
                        thumbnailContent: image.thumbnailContent || undefined,
                        thumbnailStorageKey: image.thumbnailStorageKey || undefined,
                        naturalWidth: image.naturalWidth || undefined,
                        naturalHeight: image.naturalHeight || undefined,
                        bytes: image.bytes || undefined,
                        mimeType: image.mimeType || undefined,
                        images,
                        primaryImageId: image.id,
                        status: NODE_STATUS_SUCCESS,
                        errorDetails: undefined,
                    },
                };
            }),
        );
        collapseBatchNode(nodeId, setExpandedImageNodeIds);
    }, []);

    const duplicateBatchImage = useCallback((node: CanvasNodeData, imageId: string) => {
        const image = node.metadata?.images?.find((item) => item.id === imageId);
        if (!image?.content) return;
        const id = nanoid();
        const isVideo = node.type === CanvasNodeType.Video;
        const size = isVideo
            ? fitNodeSize(image.naturalWidth || node.width, image.naturalHeight || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
            : fitNodeSize(image.naturalWidth, image.naturalHeight, Math.max(node.width, node.height), Math.max(node.width, node.height));
        const copy: CanvasNodeData = {
            id,
            type: isVideo ? CanvasNodeType.Video : CanvasNodeType.Image,
            title: node.title,
            position: { x: node.position.x + node.width * 2 + 96, y: node.position.y + node.height / 2 - size.height / 2 },
            ...size,
            metadata: {
                content: image.content,
                storageKey: image.storageKey,
                thumbnailContent: image.thumbnailContent,
                thumbnailStorageKey: image.thumbnailStorageKey,
                naturalWidth: image.naturalWidth,
                naturalHeight: image.naturalHeight,
                bytes: image.bytes,
                mimeType: image.mimeType,
                status: NODE_STATUS_SUCCESS,
                prompt: node.metadata?.prompt,
                generationType: node.metadata?.generationType,
                model: node.metadata?.model,
                size: node.metadata?.size,
                quality: node.metadata?.quality,
                background: node.metadata?.background,
                references: node.metadata?.references,
                seconds: node.metadata?.seconds,
                vquality: node.metadata?.vquality,
                generateAudio: node.metadata?.generateAudio,
                watermark: node.metadata?.watermark,
            },
        };
        setNodes((prev) => [...prev, copy]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        // 与对话 createVideoNode / updateNodePrompt 同口径：prompt 与 composerContent 一起写，避免面板优先读 composer 时把改稿弹回。
        setNodes((prev) =>
            prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt, composerContent: prompt } } : node)),
        );
    }, []);

    const handleConfigNodeChange = useCallback(
        (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
            setNodes((prev) =>
                prev.map((node) => {
                    if (node.id !== nodeId) return node;
                    const basePatch = patch || {};
                    let nextPatch = basePatch;
                    // Switching video model → snap to that family's default resolution/audio mode.
                    // Manual vquality / audioMode edits after that stay until the next model switch
                    // (explicit values in the same patch win over the family default).
                    if (typeof basePatch.model === "string" && basePatch.model) {
                        const mode = node.metadata?.generationMode || (node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : node.type === CanvasNodeType.Text ? "text" : "image");
                        if (mode === "video" || node.type === CanvasNodeType.Video) {
                            const nativeDefaults = resolveNativeH3VideoSettingDefaults(basePatch.model, resolveModelScript(effectiveConfig, basePatch.model));
                            const autodlDefaults = resolveAutodlH3VideoSettingDefaults(basePatch.model);
                            // AutoDL 族默认优先（如 adl_int8 → 768p横 · 15s）；同 patch 里显式带的值不覆盖。
                            const vquality = basePatch.vquality ?? autodlDefaults.vquality ?? nativeDefaults.vquality;
                            const seconds = basePatch.seconds ?? autodlDefaults.videoSeconds;
                            nextPatch = {
                                ...basePatch,
                                ...(vquality !== undefined ? { vquality } : {}),
                                ...(seconds !== undefined ? { seconds } : {}),
                                ...(nativeDefaults.videoAudioMode && basePatch.audioMode === undefined ? { audioMode: nativeDefaults.videoAudioMode } : {}),
                            };
                        }
                    }
                    return applyNodeConfigPatch(node, nextPatch);
                }),
            );
        },
        [effectiveConfig],
    );

    /**
     * 反推节点上的「转格式04提示词 / 人物站位」：写回本节点，并同步到关联出的脚本生成器。
     * 关联范围见 `collectReverseVideoLinkedScriptIds`（历次创建登记 + 最近一次产物 + 资产组 + 下游连线）。
     */
    const handleReverseScriptPromptFlagsChange = useCallback(
        (
            reverseNodeId: string,
            patch: Pick<
                CanvasNodeMetadata,
                "scriptScheme04FormatPrompt" | "scriptAbShotFormatPrompt" | "scriptIncludeBlockingPrompt" | "scriptOmitBlockingCompositionPrompt"
            >,
        ) => {
            const reverse = nodesRef.current.find((item) => item.id === reverseNodeId);
            if (!reverse || reverse.type !== CanvasNodeType.ReverseVideo) {
                handleConfigNodeChange(reverseNodeId, patch);
                return;
            }
            const linkedIds = collectReverseVideoLinkedScriptIds(reverse, nodesRef.current, connectionsRef.current);
            const targetIds = new Set<string>([reverseNodeId, ...linkedIds]);
            const apply = (item: CanvasNodeData): CanvasNodeData => (targetIds.has(item.id) ? applyNodeConfigPatch(item, patch) : item);
            nodesRef.current = nodesRef.current.map(apply);
            setNodes((prev) => prev.map(apply));
        },
        [handleConfigNodeChange],
    );

    /** 02 / 03 / 04 建出脚本后：把 id 登记回反推节点，之后开关才能同步到它们。 */
    const stampReverseVideoLinkedScripts = useCallback((reverseNodeId: string | undefined, scriptIds: readonly string[]) => {
        if (!reverseNodeId || !scriptIds.length) return;
        const apply = (item: CanvasNodeData): CanvasNodeData => {
            if (item.id !== reverseNodeId) return item;
            return {
                ...item,
                metadata: {
                    ...item.metadata,
                    reverseVideoLinkedScriptIds: appendReverseVideoLinkedScriptIds(item.metadata?.reverseVideoLinkedScriptIds, scriptIds),
                },
            };
        };
        nodesRef.current = nodesRef.current.map(apply);
        setNodes((prev) => prev.map(apply));
    }, []);

    const downloadNodeImage = useCallback(
        async (node: CanvasNodeData, options?: { textFormat?: TextExportFormat }) => {
            try {
                if (node.type === CanvasNodeType.Text) {
                    const content = (node.metadata?.content || node.metadata?.prompt || "").trim();
                    if (!content) return message.error(t("canvas.projectPage.noTextToSave"));
                    const rawName = (node.title || t("canvas.projectPage.canvasText")).trim() || "document";
                    const safeName =
                        rawName
                            .replace(/[\\/:*?"<>|]+/g, "_")
                            .replace(/\s+/g, " ")
                            .trim()
                            .slice(0, 48) || "document";
                    // Word is the default: the node's markdown is turned into real headings/lists, so
                    // the .docx opens formatted rather than showing raw "#" and "**" markers.
                    // Markdown is kept verbatim for people who want the source.
                    const format: TextExportFormat = options?.textFormat ?? "docx";
                    const blob = format === "md" ? buildMarkdownBlob(content) : buildDocxBlob(content, { title: rawName });
                    const result = await saveBlobAs(blob, `${safeName}.${format === "md" ? "md" : "docx"}`, { projectId });
                    if (result.method === "draft") {
                        message.success(t("canvas.draft.savedToFolder", { name: result.fileName, folder: result.folderName || "" }));
                    } else {
                        // 🔴 默认走浏览器下载（用户 2026-11-24）：落在浏览器默认下载目录，不再劝用户去绑草稿文件夹。
                        message.success(t("canvas.nodeToolbar.exportDocumentDone", { name: result.fileName }));
                    }
                    return;
                }
                if ((node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Annotate && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) || !node.metadata?.content) return;
                // mp4 for a WebM/Audio payload would be a container the bytes do not have, so ask the
                // mime: save-blob re-types the blob after the extension it is given.
                const extension = node.type === CanvasNodeType.Video ? videoExtension(node.metadata.mimeType) : node.type === CanvasNodeType.Audio ? audioExtension(node.metadata.mimeType) : imageExtension(node.metadata.content);
                /**
                 * 🔴 必须把节点的本地副本键带下去：视频节点的 `metadata.content` 经常是**上次会话**
                 * 创建的对象 URL（`blob:`），刷新页面就失效，`fetch` 只回一句 `Failed to fetch`，
                 * 而字节就在 IndexedDB 里 —— 用户报的「下载失败: Failed to fetch」正是这一种。
                 * 批图节点的内容取首图那份副本（表格/播放器也是这个口径）。
                 */
                const primaryImageKey = node.metadata.primaryImageId
                    ? node.metadata.images?.find((image) => image.id === node.metadata?.primaryImageId)?.storageKey
                    : undefined;
                const contentUrl = String(node.metadata.content || "").trim();
                const result = await saveBlobAs(contentUrl, `canvas-${node.type}-${node.id}.${extension}`, {
                    projectId,
                    storageKey: primaryImageKey || node.metadata.storageKey,
                    // 存量本机网关成片（`127.0.0.1:17800/v1/files/x.mp4`）靠它找回公开地址再取一次。
                    model: node.metadata.model,
                    fallbackRemoteUrl: /^https?:\/\//i.test(contentUrl) ? contentUrl : undefined,
                });
                if (result.method === "draft") {
                    message.success(t("canvas.draft.savedToFolder", { name: result.fileName, folder: result.folderName || "" }));
                } else if (result.method === "link") {
                    message.warning(t("common.downloadOpenedRemoteLink"));
                }
                // 默认是浏览器下载（落到浏览器默认下载目录），浏览器自己会弹下载条，这里不再多弹提示。
            } catch (error) {
                // A dead blob URL, a lost folder permission or a CORS-blocked remote URL used to
                // escape as an unhandled rejection and the click appeared to do nothing.
                message.error(`${t("common.downloadFailed")}: ${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [message, projectId, t],
    );

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text) {
                const content = node.metadata?.content?.trim();
                if (!content) return message.error(t("canvas.projectPage.noTextToSave"));
                addAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasText"), coverUrl: "", tags: [], source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
                message.success(t("common.addedToAssets"));
                return;
            }
            if (node.type === CanvasNodeType.Video) {
                if (!node.metadata?.content) return message.error(t("canvas.projectPage.noVideoToSave"));
                addAsset({
                    kind: "video",
                    title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasVideo"),
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { url: node.metadata.content, storageKey: node.metadata.storageKey, width: node.width, height: node.height, bytes: node.metadata.bytes || 0, mimeType: node.metadata.mimeType || "video/mp4" },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                });
                message.success(t("common.addedToAssets"));
                return;
            }
            if (!node.metadata?.content) return message.error(t("canvas.projectPage.noImageToSave"));
            const dataUrl = node.metadata.storageKey ? "" : node.metadata.content;
            addAsset({
                kind: "image",
                title: node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasImage"),
                coverUrl: node.metadata.content,
                tags: [],
                source: "Canvas",
                data: {
                    dataUrl,
                    storageKey: node.metadata.storageKey,
                    width: node.metadata.naturalWidth || node.width,
                    height: node.metadata.naturalHeight || node.height,
                    bytes: node.metadata.bytes || getDataUrlByteSize(dataUrl),
                    mimeType: node.metadata.mimeType || "image/png",
                },
                metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
            });
            message.success(t("common.addedToAssets"));
        },
        [addAsset, message, t],
    );

    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning(t("canvas.projectPage.emptyReverse"));
                return;
            }

            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const configSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Config];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(
                    CanvasNodeType.Text,
                    { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY },
                    { content: t("canvas.projectPage.reversePreset"), prompt: t("canvas.projectPage.reversePreset"), status: NODE_STATUS_SUCCESS, fontSize: DEFAULT_CANVAS_FONT_SIZE },
                ),
                title: t("canvas.projectPage.reverseTitle"),
            };
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: textNode.position.x + textNode.width + gap + configSpec.width / 2, y: centerY },
                    {
                        generationMode: "text",
                        model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        count: 1,
                        composerContent: t("canvas.reverseComposer", { imageId: node.id, textId: textNode.id }),
                    },
                ),
                title: t("canvas.projectPage.reverseConfigTitle"),
            };

            setNodes((prev) => [...prev, textNode, configNode]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id }, { id: nanoid(), fromNodeId: textNode.id, toNodeId: configNode.id }]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
            setContextMenu(null);
        },
        [effectiveConfig.model, effectiveConfig.textModel, message, t],
    );

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect) => {
        if (!node.metadata?.content) return;
        const cropped = await cropDataUrl(node.metadata.content, crop);
        const image = await uploadImage(cropped);
        const width = Math.min(node.width, Math.max(220, image.width));
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Cropped Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width,
            height: width * (image.height / image.width),
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        setCropNodeId(null);
    }, []);

    const adjustImageNode = useCallback(async (node: CanvasNodeData, params: ImageAdjustParams) => {
        if (!node.metadata?.content) return;
        const adjusted = await adjustDataUrl(node.metadata.content, params);
        const image = await uploadImage(adjusted);
        const size = fitNodeSize(image.width, image.height);
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Adjusted Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        setAdjustNodeId(null);
    }, []);

    const openVideoTools = useCallback(
        (node: CanvasNodeData, initialTab: VideoToolsTab = "trim") => {
            if (!node.metadata?.content && !node.metadata?.storageKey) {
                message.warning(t("canvas.node.emptyVideo"));
                return;
            }
            setVideoToolsInitialTab(initialTab);
            setVideoToolsNodeId(node.id);
        },
        [message, t],
    );

    const openAudioTools = useCallback(
        (node: CanvasNodeData) => {
            if (!node.metadata?.content) {
                message.warning(t("canvas.node.emptyAudio"));
                return;
            }
            setAudioToolsNodeId(node.id);
        },
        [message, t],
    );

    const createAdjacentVideoNode = useCallback(async (source: CanvasNodeData, videoFile: Awaited<ReturnType<typeof storeGeneratedVideo>>, title: string) => {
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
        const width = Math.min(Math.max(spec.width, source.width), 640);
        const height = videoFile.width && videoFile.height ? width * (videoFile.height / videoFile.width) : spec.height;
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Video,
            title,
            position: { x: source.position.x + source.width + 96, y: source.position.y },
            width,
            height,
            metadata: {
                ...videoMetadata(videoFile),
                prompt: source.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: source.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setVideoToolsNodeId(null);
        return childId;
    }, []);

    // Extra outputs one generation run produced (e.g. RunningHub storyboard workflows return every
    // frame at once): upload each and drop standalone image nodes to the right of the anchor node,
    // connected to it so the lineage stays visible. One failed upload skips only its own frame.
    const spawnExtraImageNodes = useCallback(async (baseNodeId: string, dataUrls: string[], meta?: { prompt?: string; model?: string }) => {
        if (!dataUrls.length) return;
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        let stackOffsetY = 0;
        for (const dataUrl of dataUrls) {
            try {
                const uploaded = await uploadGeneratedImage({ dataUrl });
                const imageSize = fitNodeSize(uploaded.width, uploaded.height, spec.width, spec.height);
                const item = canvasNodeImageFromUpload(nanoid(), uploaded);
                const nodeId = nanoid();
                const anchor = nodesRef.current.find((node) => node.id === baseNodeId);
                // Compute anchor fallbacks without re-narrowing `anchor` inside a ternary false branch
                // (this TS version types the narrowed-undefined optional chain as `never`).
                const anchorX = (anchor?.position.x ?? 0) + (anchor ? anchor.width + 96 : 0);
                const anchorY = anchor?.position.y ?? 0;
                const position = { x: anchorX, y: anchorY + stackOffsetY };
                stackOffsetY += imageSize.height + 48;
                const extra: CanvasNodeData = {
                    id: nodeId,
                    type: CanvasNodeType.Image,
                    title: (meta?.prompt || "").slice(0, 32) || "Storyboard",
                    position,
                    width: imageSize.width,
                    height: imageSize.height,
                    metadata: {
                        ...(meta?.prompt ? { prompt: meta.prompt } : {}),
                        ...(meta?.model ? { model: meta.model } : {}),
                        ...imageMetadata(uploaded),
                        images: [item],
                        primaryImageId: item.id,
                    },
                };
                setNodes((prev) => [...prev, extra]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: baseNodeId, toNodeId: nodeId }]);
            } catch {
                // Skip this frame only; keep placing the rest.
            }
        }
    }, []);

    // Videos a multi-output image workflow produced alongside the frames (e.g. RunningHub
    // storyboard): store each and drop standalone video nodes below the anchor node, connected
    // to it. One failed download skips only its own video.
    const spawnExtraVideoNodes = useCallback(async (baseNodeId: string, videoUrls: string[], meta?: { prompt?: string; model?: string }) => {
        if (!videoUrls.length) return;
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
        let stackOffsetY = 0;
        for (const url of videoUrls) {
            try {
                const uploaded = await storeGeneratedVideo({ url, mimeType: "video/mp4" });
                const videoSize = fitNodeSize(uploaded.width || spec.width, uploaded.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                const versionId = nanoid();
                const version: CanvasNodeImage = {
                    id: versionId,
                    status: NODE_STATUS_SUCCESS,
                    content: uploaded.url,
                    storageKey: uploaded.storageKey || "",
                    naturalWidth: uploaded.width || 0,
                    naturalHeight: uploaded.height || 0,
                    bytes: uploaded.bytes || 0,
                    mimeType: uploaded.mimeType || "video/mp4",
                };
                const nodeId = nanoid();
                const anchor = nodesRef.current.find((node) => node.id === baseNodeId);
                const anchorX = anchor?.position.x ?? 0;
                const anchorY = (anchor?.position.y ?? 0) + (anchor ? anchor.height + 96 : 0);
                const position = { x: anchorX, y: anchorY + stackOffsetY };
                stackOffsetY += videoSize.height + 48;
                const extra: CanvasNodeData = {
                    id: nodeId,
                    type: CanvasNodeType.Video,
                    title: (meta?.prompt || "").slice(0, 32) || "Video",
                    position,
                    width: videoSize.width,
                    height: videoSize.height,
                    metadata: {
                        ...(meta?.prompt ? { prompt: meta.prompt } : {}),
                        ...(meta?.model ? { model: meta.model } : {}),
                        ...videoMetadata(uploaded),
                        images: [version],
                        primaryImageId: versionId,
                    },
                };
                setNodes((prev) => [...prev, extra]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: baseNodeId, toNodeId: nodeId }]);
            } catch {
                // Skip this video only; keep placing the rest.
            }
        }
    }, []);

    /**
     * 视频工具产物落盘。IndexedDB 配额满时**不能让整单失败**（本地文件夹还有副本时
     * `persistMediaBlob` 自己会吞掉，但延迟镜像那条路会把配额错抛出来），所以这里兜一层：
     * 退回内存 objectURL，节点照常出现，只是刷新后这一版会丢。
     */
    const storeVideoToolResult = useCallback(
        async (blob: Blob) => {
            try {
                return await storeGeneratedVideo({ blob, mimeType: "video/mp4" });
            } catch (error) {
                const url = URL.createObjectURL(blob);
                message.warning(`本地存储写入失败，这一版只在内存里（刷新会丢）：${error instanceof Error ? error.message : String(error)}`);
                return { url, storageKey: "", bytes: blob.size, mimeType: "video/mp4" };
            }
        },
        [message],
    );

    const handleVideoTrim = useCallback(
        async (result: VideoToolsTrimResult) => {
            const source = videoToolsNode;
            if (!source) return;
            const stored = await storeVideoToolResult(result.blob);
            await createAdjacentVideoNode(source, stored, t("canvas.videoTools.trimSuccess"));
            message.success(t("canvas.videoTools.trimSuccess"));
        },
        [createAdjacentVideoNode, message, storeVideoToolResult, t, videoToolsNode],
    );

    /** 按原尺寸百分比缩放：同样落一个相邻视频节点，标题带百分比，便于一眼看出是哪一版。 */
    const handleVideoScale = useCallback(
        async (result: VideoToolsScaleResult) => {
            const source = videoToolsNode;
            if (!source) return;
            const stored = await storeVideoToolResult(result.blob);
            const title = `${t("canvas.videoTools.tabs.scale")} ${result.percent}%`;
            await createAdjacentVideoNode(source, stored, title);
            message.success(t("canvas.videoTools.scaleSuccess"));
        },
        [createAdjacentVideoNode, message, storeVideoToolResult, t, videoToolsNode],
    );

    /** G 快捷键防重入：视频缩放要重编码、几秒钟跑不完，连按不该叠出两批产物。 */
    const scaleShortcutRunningRef = useRef(false);

    /**
     * G（视频分支）：把选中的视频直接缩放到 **60%**（用户 2026-11-11 第 02 条：
     * 「对画布中的视频按 g，可直接执行将其视频大小缩放之百分之 60 的命令」）。
     *
     * 走的是「视频工具 → 缩放」那条同一条链路（`loadVideoBlob` → `scaleVideoBlob` → 存盘 →
     * 落一个相邻视频节点），只是**跳过弹窗**直接按 60% 跑；产物是**新节点**，原视频不动。
     * 🔴 读字节只能走 `loadVideoBlob(url, storageKey)`：远程直链多半没有 CORS，`fetch` 拿不到。
     *
     * 没选中视频时静默返回 0（外层已经判过一次「有没有素材」）；一旦真的动手就自己汇报
     * 进度 / 成功 / 失败 —— 重编码要几秒，不给反馈会让人以为按坏了。
     */
    const scaleSelectedVideosTo60 = useCallback(async () => {
        const selectedIds = new Set(selectedNodeIdsRef.current);
        if (!selectedIds.size) {
            const fallbackId = toolbarNodeIdRef.current || hoveredNodeIdRef.current;
            if (fallbackId) selectedIds.add(fallbackId);
        }
        if (!selectedIds.size) return 0;

        const eligible = nodesRef.current.filter((node) => selectedIds.has(node.id) && node.type === CanvasNodeType.Video && Boolean(node.metadata?.content));
        if (!eligible.length) return 0;

        let successCount = 0;
        let lastError: unknown;
        const notice = message.loading({ content: t("canvas.shortcut.scaleVideoRunning"), duration: 0 });
        try {
            for (const node of eligible) {
                const latest = nodesRef.current.find((item) => item.id === node.id) || node;
                try {
                    const blob = await loadVideoBlob(latest.metadata?.content || "", latest.metadata?.storageKey);
                    const scaled = await scaleVideoBlob(blob, VIDEO_SCALE_SHORTCUT_PERCENT);
                    const stored = await storeVideoToolResult(scaled.blob);
                    await createAdjacentVideoNode(latest, stored, `${t("canvas.videoTools.tabs.scale")} ${scaled.percent}%`);
                    successCount += 1;
                } catch (error) {
                    lastError = error;
                }
            }
        } finally {
            notice();
        }

        if (successCount) message.success(t("canvas.shortcut.scaleVideosDone", { count: successCount }));
        else message.error(lastError instanceof Error ? lastError.message : t("canvas.editors.scaleFailed"));
        return successCount;
    }, [createAdjacentVideoNode, message, storeVideoToolResult, t]);

    /**
     * G 的**总入口**：图片 → 99% 覆盖（原方案，一个字没改）；视频 → 60%（新节点）。
     *
     * 两条分支各自汇报：同时选中图片和视频时两条都跑（各弹一句）；只选了视频时
     * 图片分支用 `silentIfEmpty` 闭嘴，不会冒出「没有可缩放的图片」的误报。
     */
    const handleScaleShortcut = useCallback(async () => {
        const selectedIds = new Set(selectedNodeIdsRef.current);
        if (!selectedIds.size) {
            const fallbackId = toolbarNodeIdRef.current || hoveredNodeIdRef.current;
            if (fallbackId) selectedIds.add(fallbackId);
        }
        if (!selectedIds.size) {
            message.warning(t("canvas.shortcut.selectNodeToResetSize"));
            return;
        }
        const selected = nodesRef.current.filter((node) => selectedIds.has(node.id));
        const hasVideo = selected.some((node) => node.type === CanvasNodeType.Video && Boolean(node.metadata?.content));
        const hasImage = selected.some((node) => (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Annotate) && Boolean(node.metadata?.content));
        if (!hasVideo && !hasImage) {
            message.warning(t("canvas.shortcut.scaleNeedMedia"));
            return;
        }
        scaleShortcutRunningRef.current = true;
        try {
            await downscaleSelectedImagesTo99({ silentIfEmpty: hasVideo });
            if (hasVideo) await scaleSelectedVideosTo60();
        } finally {
            scaleShortcutRunningRef.current = false;
        }
    }, [downscaleSelectedImagesTo99, message, scaleSelectedVideosTo60, t]);

    // Capture-phase G（IME-safe KeyG）：图片 99% 覆盖 / 视频 60% 缩放。
    useEffect(() => {
        const handleScaleShortcutKeyDown = (event: KeyboardEvent) => {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            if (event.code !== "KeyG" && keyLower(event) !== "g") return;
            if (isImeComposing(event)) return;

            const target = event.target;
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
            if (target instanceof HTMLElement && target.isContentEditable) return;
            if (target instanceof Element && target.closest(".ant-modal")) return;

            event.preventDefault();
            event.stopImmediatePropagation();
            // 视频缩放要重编码，可能跑几秒：连按不该叠出两批任务。
            if (scaleShortcutRunningRef.current) return;
            blurActiveCanvasTextInput();
            void handleScaleShortcut();
        };

        window.addEventListener("keydown", handleScaleShortcutKeyDown, true);
        return () => window.removeEventListener("keydown", handleScaleShortcutKeyDown, true);
    }, [handleScaleShortcut]);

    const handleAudioTrim = useCallback(
        async (result: AudioToolsTrimResult) => {
            const source = audioToolsNode;
            if (!source?.metadata?.content) return;
            const format = result.blob.type.includes("wav") ? "wav" : "mp3";
            const stored = await storeGeneratedAudio(result.blob, format);
            const previous = {
                content: source.metadata.content,
                storageKey: source.metadata.storageKey,
                mimeType: source.metadata.mimeType,
                bytes: source.metadata.bytes,
                durationMs: source.metadata.durationMs,
            };
            setNodes((prev) =>
                prev.map((node) => {
                    if (node.id !== source.id) return node;
                    const history = [...(node.metadata?.audioHistory || []), previous].slice(-8);
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            ...audioMetadata(stored),
                            audioHistory: history,
                            errorDetails: undefined,
                        },
                    };
                }),
            );
            message.success(t("canvas.audioTools.trimSuccess"));
        },
        [audioToolsNode, message, t],
    );

    const handleAudioRestore = useCallback(() => {
        const source = audioToolsNode;
        if (!source) return;
        const history = source.metadata?.audioHistory || [];
        const previous = history[history.length - 1];
        if (!previous?.content) {
            message.warning(t("canvas.audioTools.restoreEmpty"));
            return;
        }
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== source.id) return node;
                const nextHistory = history.slice(0, -1);
                return {
                    ...node,
                    metadata: {
                        ...node.metadata,
                        content: previous.content,
                        storageKey: previous.storageKey,
                        mimeType: previous.mimeType,
                        bytes: previous.bytes,
                        durationMs: previous.durationMs,
                        audioHistory: nextHistory.length ? nextHistory : undefined,
                        status: NODE_STATUS_SUCCESS,
                        errorDetails: undefined,
                    },
                };
            }),
        );
        message.success(t("canvas.audioTools.restoreSuccess"));
    }, [audioToolsNode, message, t]);

    const audioMergeCandidates = useMemo<AudioMergeCandidate[]>(
        () =>
            nodes
                // Empty audio nodes are listed too (marked "empty") so users can still open the
                // dialog and pick nodes; nodes without content are skipped at merge time.
                .filter((node) => node.type === CanvasNodeType.Audio)
                .map((node) => ({
                    id: node.id,
                    title: node.metadata?.content ? node.title || t("canvas.nodeTypes.audio") : `${node.title || t("canvas.nodeTypes.audio")}（空）`,
                    url: node.metadata?.content || "",
                    durationMs: node.metadata?.durationMs,
                    empty: !node.metadata?.content,
                })),
        [nodes, t],
    );

    const openAudioMerge = useCallback(() => {
        if (audioMergeCandidates.length < 2) {
            message.warning(t("canvas.audioMerge.notEnough"));
            return;
        }
        // Pre-select the currently selected audio nodes when possible; otherwise select all.
        const preSelected = audioMergeCandidates.filter((candidate) => selectedNodeIdsRef.current.has(candidate.id)).map((candidate) => candidate.id);
        const initial = preSelected.length >= 2 ? preSelected : audioMergeCandidates.map((candidate) => candidate.id);
        setAudioMergeSelected(initial);
        audioMergeSelectedRef.current = initial;
        setAudioMergePicking(false);
        audioMergePickingRef.current = false;
        setAudioMergeOpen(true);
    }, [audioMergeCandidates, message, t]);

    const handleAudioMerge = useCallback(
        async (blob: Blob) => {
            const format = blob.type.includes("wav") ? "wav" : "mp3";
            const stored = await storeGeneratedAudio(blob, format);
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
            const childId = nanoid();
            const child: CanvasNodeData = {
                id: childId,
                type: CanvasNodeType.Audio,
                title: t("canvas.audioMerge.resultTitle"),
                position: { x: 0, y: 0 },
                width: spec.width,
                height: spec.height,
                metadata: audioMetadata(stored),
            };
            setNodes((prev) => [...prev, child]);
            setSelectedNodeIds(new Set([childId]));
            setAudioMergeOpen(false);
            setAudioMergePicking(false);
            audioMergePickingRef.current = false;
            message.success(t("canvas.audioMerge.success"));
        },
        [message, t],
    );

    const handleVideoFrame = useCallback(
        async (result: VideoToolsFrameResult) => {
            const source = videoToolsNode;
            if (!source) return;
            const image = await uploadImage(result.dataUrl);
            const width = Math.min(source.width, Math.max(220, image.width));
            const childId = nanoid();
            const child: CanvasNodeData = {
                id: childId,
                type: CanvasNodeType.Image,
                title: t("canvas.videoTools.frameSuccess"),
                position: { x: source.position.x + source.width + 96, y: source.position.y },
                width,
                height: width * (image.height / image.width),
                metadata: {
                    ...imageMetadata(image),
                    prompt: source.metadata?.prompt,
                },
            };
            setNodes((prev) => [...prev, child]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: source.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setVideoToolsNodeId(null);
            message.success(t("canvas.videoTools.frameSuccess"));
        },
        [message, t, videoToolsNode],
    );

    const handleVideoUpscale = useCallback(
        async (result: VideoToolsUpscaleResult, signal?: AbortSignal) => {
            const source = videoToolsNode;
            if (!source?.metadata?.content && !source?.metadata?.storageKey) return;
            const blob = await loadVideoBlob(source.metadata.content || "", source.metadata.storageKey);
            const upscaleConfig = { ...effectiveConfig, model: result.model, videoModel: result.model };
            // hfsyapi video-upscale：公网链路径必须带 .mp4 等后缀；本地 / 无后缀 / 过期链一律重传成 source.mp4。
            // 🔴 聚算 Hub 的 seedvr2-7b 例外：门户不提供素材上传（/v1/assets/input 明确回不可用），
            //    源片统一交给 requestVideoUpscale 内部挂本站 /api/temp-media，这里别先去 provider 白撞。
            const sourceUrl = source.metadata.content || "";
            const publicUrl = isJusuanhubUpscaleTarget(upscaleConfig, result.model)
                ? sourceUrl || "source.mp4"
                : await resolveUpscaleSourceVideoUrl(upscaleConfig, sourceUrl || "source.mp4", { signal, blob });
            const generated = await requestVideoUpscale(upscaleConfig, { videoUrl: publicUrl, resolution: result.resolution, signal, blob });
            const stored = await storeGeneratedVideo(generated);
            await createAdjacentVideoNode(source, stored, t("canvas.videoTools.upscaleSuccess"));
            message.success(t("canvas.videoTools.upscaleSuccess"));
        },
        [createAdjacentVideoNode, effectiveConfig, message, t, videoToolsNode],
    );

    const splitImageNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageSplitParams) => {
            if (!node.metadata?.content) return;
            setSplitNodeId(null);
            const pieces = await splitDataUrl(node.metadata.content, params);
            const gap = 16;
            const cellWidth = node.width / params.columns;
            const cellHeight = node.height / params.rows;
            const startX = node.position.x + node.width + 96;
            const startY = node.position.y;
            const groupId = nanoid();
            const childNodes = await Promise.all(
                pieces.map(async (piece) => {
                    const image = await uploadImage(piece.dataUrl);
                    const id = nanoid();
                    return {
                        id,
                        type: CanvasNodeType.Image,
                        title: t("canvas.projectPage.splitTitle", { name: node.title || t("assets.kinds.image"), row: piece.row + 1, column: piece.column + 1 }),
                        position: { x: startX + piece.column * (cellWidth + gap), y: startY + piece.row * (cellHeight + gap) },
                        width: cellWidth,
                        height: cellHeight,
                        metadata: {
                            ...imageMetadata(image),
                            prompt: node.metadata?.prompt,
                            grid: {
                                groupId,
                                row: piece.row,
                                column: piece.column,
                                rows: params.rows,
                                columns: params.columns,
                            },
                        },
                    } satisfies CanvasNodeData;
                }),
            );
            setNodes((prev) => [...prev, ...childNodes]);
            setConnections((prev) => [...prev, ...childNodes.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
            setSelectedNodeIds(new Set(childNodes.map((child) => child.id)));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            message.success(t("canvas.projectPage.splitSuccess", { count: childNodes.length }));
        },
        [message, t],
    );

    const runMergeNode = useCallback(
        async (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node || node.type !== CanvasNodeType.Merge) return;
            const inputs = buildNodeGenerationInputs(nodeId, nodesRef.current, connectionsRef.current).filter((input) => input.type === "image" && input.image?.dataUrl);
            if (inputs.length < 2) {
                message.warning(t("canvas.projectPage.mergeNeedImages"));
                return;
            }
            const rows = Math.max(1, node.metadata?.mergeRows || 2);
            const columns = Math.max(1, node.metadata?.mergeColumns || 2);
            const capacity = rows * columns;
            const preferred = (node.metadata?.mergeSlotIds || []).slice(0, capacity);
            const used = new Set<string>();
            const slots: Array<string | null> = Array.from({ length: capacity }, (_, index) => {
                const id = preferred[index] || null;
                if (id && inputs.some((input) => input.nodeId === id) && !used.has(id)) {
                    used.add(id);
                    return id;
                }
                return null;
            });
            for (const input of inputs) {
                if (used.has(input.nodeId)) continue;
                const empty = slots.findIndex((item) => !item);
                if (empty < 0) break;
                slots[empty] = input.nodeId;
                used.add(input.nodeId);
            }
            const inputById = new Map(inputs.map((input) => [input.nodeId, input]));
            const offsets = node.metadata?.mergeOffsets || {};
            const pieces = slots
                .map((sourceId, index) => {
                    if (!sourceId) return null;
                    const input = inputById.get(sourceId);
                    if (!input?.image?.dataUrl) return null;
                    const focus = offsets[sourceId] || { x: 0.5, y: 0.5 };
                    return {
                        row: Math.floor(index / columns),
                        column: index % columns,
                        dataUrl: input.image.dataUrl,
                        offsetX: focus.x,
                        offsetY: focus.y,
                    };
                })
                .filter(Boolean) as Array<{ row: number; column: number; dataUrl: string; offsetX: number; offsetY: number }>;
            if (pieces.length < 2) {
                message.warning(t("canvas.projectPage.mergeNeedImages"));
                return;
            }

            setRunningNodeId(nodeId);
            setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
            try {
                const merged = await mergeDataUrls({
                    rows,
                    columns,
                    pieces,
                    aspectRatio: node.metadata?.mergeAspectRatio || null,
                });
                const uploaded = await uploadImage(merged);
                const size = fitNodeSize(uploaded.width, uploaded.height);
                const childId = nanoid();
                const child: CanvasNodeData = {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: t("canvas.projectPage.mergeResult"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: size.width,
                    height: size.height,
                    metadata: {
                        ...imageMetadata(uploaded),
                    },
                };
                const sourceIds = pieces.map((_, index) => slots[index]).filter((id): id is string => Boolean(id));
                setNodes((prev) => [...prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : item)), child]);
                setConnections((prev) => [...prev, ...sourceIds.map((fromNodeId) => ({ id: nanoid(), fromNodeId, toNodeId: childId }))]);
                setSelectedNodeIds(new Set([childId]));
                setSelectedConnectionId(null);
                message.success(t("canvas.projectPage.mergeSuccess", { count: pieces.length }));
            } catch (error) {
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.mergeFailed");
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                setRunningNodeId(null);
            }
        },
        [message, t],
    );

    const maskEditImageNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1", size: node.metadata?.size || "auto" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const userPrompt = payload.prompt.trim();
            const prompt = t("canvas.projectPage.maskPrompt", { prompt: userPrompt });
            const childId = nanoid();
            const source = { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey };
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [source]);
            setMaskEditNodeId(null);
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: userPrompt.slice(0, 32) || t("canvas.projectPage.maskResult"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: node.width,
                    height: node.height,
                    metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);

            try {
                const image = await requestEdit(generationConfig, prompt, [source], { id: `${node.id}-mask`, name: "mask.png", type: "image/png", dataUrl: payload.maskDataUrl }, { signal: controller.signal }).then((items) => items[0]);
                const uploaded = await uploadGeneratedImage(image);
                const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.maskFailed");
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const saveAnnotateNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasAnnotateSavePayload) => {
            // 「仅保存标注」：只把矢量标注挂回当前节点，下次打开还能继续编辑，图像素本身不动。
            if (!payload.bakedDataUrl) {
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      annotations: payload.annotations,
                                  },
                              }
                            : item,
                    ),
                );
                setAnnotateNodeId(null);
                message.success(t("canvas.projectPage.annotateSaved"));
                return;
            }
            // 🔴「确认标记」= **另存一份**（用户 2026-11-21）：烘焙后的像素只落在新复制出来的
            // 图片节点上，原图必须保持干净 —— 既不叠 SVG 标注，也不改它的媒体内容。
            // 早先这里把 `payload.annotations` 同时写回原节点，等于原图也被打上标记，与预期相反。
            const uploaded = await uploadImage(payload.bakedDataUrl);
            const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
            const childId = nanoid();
            setNodes((prev) => [
                ...prev.map((item) => {
                    // 顺手清掉原图上「上次仅保存标注」留下的矢量标记，保证原图零标记。
                    if (item.id !== node.id || !item.metadata?.annotations?.length) return item;
                    return { ...item, metadata: { ...item.metadata, annotations: [] } };
                }),
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: t("canvas.projectPage.annotateBaked"),
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: size.width,
                    height: size.height,
                    metadata: { ...imageMetadata(uploaded), prompt: node.metadata?.prompt },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setAnnotateNodeId(null);
            message.success(t("canvas.projectPage.annotateBakedSuccess"));
        },
        [message, t],
    );

    const inpaintAnnotateNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasAnnotateInpaintPayload) => {
            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, annotations: payload.annotations } } : item)));
            setAnnotateNodeId(null);
            await maskEditImageNode(node, { prompt: payload.prompt, maskDataUrl: payload.maskDataUrl });
        },
        [maskEditImageNode],
    );

    const addTextNodeFromAnnotate = useCallback(
        (node: CanvasNodeData, text: string) => {
            const textNode = createCanvasNode(
                CanvasNodeType.Text,
                {
                    x: node.position.x + node.width + 96 + getNodeSpec(CanvasNodeType.Text).width / 2,
                    y: node.position.y + getNodeSpec(CanvasNodeType.Text).height / 2,
                },
                { content: text, status: "idle", fontSize: DEFAULT_CANVAS_FONT_SIZE },
            );
            setNodes((prev) => [...prev, textNode]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: textNode.id }]);
            setSelectedNodeIds(new Set([textNode.id]));
            message.success(t("canvas.projectPage.annotateTextNodeAdded"));
        },
        [message, t],
    );

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams) => {
        if (!node.metadata?.content) return;
        setUpscaleNodeId(null);
        const upscaled = await upscaleDataUrl(node.metadata.content, params);
        const image = await uploadImage(upscaled);
        const size = fitNodeSize(image.width, image.height);
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Upscaled Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
    }, []);

    const openImageUpscale = useCallback((node: CanvasNodeData) => {
        const primary = node.metadata?.primaryImageId ? node.metadata.images?.find((image) => image.id === node.metadata?.primaryImageId) : undefined;
        const taskId = node.metadata?.midjourneyTaskId || primary?.midjourneyTaskId || node.metadata?.images?.find((image) => image.midjourneyTaskId)?.midjourneyTaskId;
        if (taskId) {
            setMjUpscaleNodeId(node.id);
            return;
        }
        setUpscaleNodeId(node.id);
    }, []);

    const midjourneyUpscaleImageNode = useCallback(
        async (node: CanvasNodeData, index: number) => {
            const primary = node.metadata?.primaryImageId ? node.metadata.images?.find((image) => image.id === node.metadata?.primaryImageId) : undefined;
            const taskId = node.metadata?.midjourneyTaskId || primary?.midjourneyTaskId || node.metadata?.images?.find((image) => image.midjourneyTaskId)?.midjourneyTaskId;
            if (!taskId) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            setMjUpscaleNodeId(null);
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title: `Upscale U${index}`,
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { prompt: node.metadata?.prompt, status: NODE_STATUS_LOADING, model: generationConfig.model },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const image = await requestMidjourneyUpscale(generationConfig, taskId, index, { signal: controller.signal }).then((items) => items[0]);
                if (!image?.dataUrl) throw new Error(t("canvas.projectPage.generationFailed"));
                const uploaded = await uploadGeneratedImage(image);
                const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === childId
                            ? {
                                  ...item,
                                  ...size,
                                  position: {
                                      x: node.position.x + node.width + 96,
                                      y: node.position.y + node.height / 2 - size.height / 2,
                                  },
                                  metadata: {
                                      ...item.metadata,
                                      ...imageMetadata(uploaded),
                                      prompt: node.metadata?.prompt,
                                      model: generationConfig.model,
                                      status: NODE_STATUS_SUCCESS,
                                      errorDetails: undefined,
                                  },
                              }
                            : item,
                    ),
                );
                message.success(t("canvas.projectPage.mjUpscaleSuccess", { index }));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
                message.error(errorDetails);
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, startGenerationRequest, t],
    );

    const generateAngleNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageAngleParams) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = buildAngleLabel(params);
            const prompt = buildAnglePrompt(params);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [
                { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey },
            ]);
            setAngleNodeId(null);
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title,
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const image = await requestEdit(
                    generationConfig,
                    prompt,
                    [{ id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey }],
                    undefined,
                    { signal: controller.signal },
                ).then((items) => items[0]);
                const uploaded = await uploadGeneratedImage(image);
                const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, openConfigDialog, startGenerationRequest, t],
    );

    const capturePanoramaShot = useCallback(
        async (node: CanvasNodeData, payload: PanoramaCapturePayload) => {
            const uploaded = await uploadImage(payload.dataUrl);
            const size = fitNodeSize(uploaded.width, uploaded.height, Math.max(node.width, 420), Math.max(node.height, 240));
            const childId = nanoid();
            const child: CanvasNodeData = {
                id: childId,
                type: CanvasNodeType.Image,
                title: payload.label,
                position: { x: node.position.x + node.width + 96, y: node.position.y },
                width: size.width,
                height: size.height,
                metadata: {
                    ...imageMetadata(uploaded),
                    prompt: node.metadata?.prompt,
                },
            };
            setNodes((prev) => [...prev, child]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            message.success(t("canvas.projectPage.panoramaCaptured"));
        },
        [message, t],
    );

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        const next = Math.max(10, Math.min(48, Math.round(fontSize)));
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize: next } } : node)));
    }, []);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position) => {
        uploadTargetRef.current = { nodeId, position };
        imageInputRef.current?.click();
    }, []);

    const handleImageInputChange = useCallback(
        async (event: ReactChangeEvent<HTMLInputElement>) => {
            const files = Array.from(event.target.files || []).filter(isPasteableNodeFile);
            if (!files.length) {
                uploadTargetRef.current = null;
                event.target.value = "";
                return;
            }

            const target = uploadTargetRef.current;
            const basePosition = target?.position || screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const STAGGER = 40; // Offset between multiple imported files.
            // 选文件对话框的 File 一般更稳，但同样先拷成独立字节，避免个别环境下刷新丢图。
            const durableFiles = await Promise.all(files.map((file) => materializeLocalFile(file)));

            const createByFile = async (file: File, position: Position) => {
                // 与拖入共用 resolveClipboardMediaKind：避免 .webm 被 isAudioFile 抢成音频。
                const kind = resolveClipboardMediaKind(file);
                if (kind === "document") await createDocumentTextNode(file, position);
                else if (kind === "audio") await createAudioFileNode(file, position);
                else if (kind === "video") await createVideoFileNode(file, position);
                else await createImageFileNode(file, position);
            };

            // When replacing a target node, use the first file as the replacement and create the rest nearby.
            if (target?.nodeId) {
                const [first, ...rest] = durableFiles;
                const targetNode = nodesRef.current.find((node) => node.id === target.nodeId);

                const firstKind = resolveClipboardMediaKind(first);
                if (firstKind === "document") {
                    if (targetNode?.type === CanvasNodeType.Text) await applyDocumentToTextNode(target.nodeId, first);
                    else await createDocumentTextNode(first, basePosition);
                } else if (firstKind === "audio") {
                    const audio = await uploadMediaFile(first, "audio");
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    await commitNodesNow(
                        nodesRef.current.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Audio,
                                      title: first.name,
                                      position: { x: node.position.x + node.width / 2 - spec.width / 2, y: node.position.y + node.height / 2 - spec.height / 2 },
                                      width: spec.width,
                                      height: spec.height,
                                      metadata: { ...node.metadata, ...audioMetadata(audio), errorDetails: undefined },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                } else if (firstKind === "video") {
                    const video = await uploadMediaFile(first, "video");
                    const nextSize = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    await commitNodesNow(
                        nodesRef.current.map((node) =>
                            node.id === target.nodeId
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Video,
                                      title: first.name,
                                      position: { x: node.position.x + node.width / 2 - nextSize.width / 2, y: node.position.y + node.height / 2 - nextSize.height / 2 },
                                      width: nextSize.width,
                                      height: nextSize.height,
                                      metadata: { ...node.metadata, ...videoMetadata(video), errorDetails: undefined },
                                  }
                                : node,
                        ),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                } else {
                    const image = await uploadImage(first);
                    const s = fitNodeSize(image.width, image.height);
                    const keepAnnotate = targetNode?.type === CanvasNodeType.Annotate;
                    await commitNodesNow(
                        nodesRef.current.map((node) => {
                            if (node.id !== target.nodeId) return node;
                            return {
                                ...node,
                                type: keepAnnotate ? CanvasNodeType.Annotate : CanvasNodeType.Image,
                                title: first.name,
                                width: s.width,
                                height: s.height,
                                metadata: {
                                    ...node.metadata,
                                    ...imageMetadata(image),
                                    errorDetails: undefined,
                                    freeResize: false,
                                    images: undefined,
                                    generationType: undefined,
                                    model: undefined,
                                    size: undefined,
                                    quality: undefined,
                                    count: undefined,
                                    references: undefined,
                                    primaryImageId: undefined,
                                    annotations: keepAnnotate ? node.metadata?.annotations || [] : undefined,
                                },
                            };
                        }),
                    );
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                    if (keepAnnotate) setAnnotateNodeId(target.nodeId);
                }

                // Create the remaining files near the target node（串行，避免互相覆盖落盘）。
                for (let i = 0; i < rest.length; i++) {
                    await createByFile(rest[i]!, { x: basePosition.x + (i + 1) * STAGGER, y: basePosition.y + (i + 1) * STAGGER });
                }
            } else {
                // Without a replacement target, create all files near the canvas center.
                for (let i = 0; i < durableFiles.length; i++) {
                    await createByFile(durableFiles[i]!, { x: basePosition.x + i * STAGGER, y: basePosition.y + i * STAGGER });
                }
            }

            uploadTargetRef.current = null;
            event.target.value = "";
        },
        [applyDocumentToTextNode, commitNodesNow, createAudioFileNode, createDocumentTextNode, createImageFileNode, createVideoFileNode, screenToCanvas, size.height, size.width],
    );

    const handleDrop = useCallback(
        (event: ReactDragEvent<HTMLDivElement>) => {
            event.preventDefault();
            const dropped = Array.from(event.dataTransfer.files);
            /**
             * 🔴 用 `isPasteableNodeFile` 而不是 `type.startsWith("video/")`：
             *    Windows 资源管理器拖出的 .mp4 / .mov 常常 MIME 为空，旧写法直接把它们丢掉，
             *    而且**连提示都没有**（2026-12-06 用户报的「mp4 和 mov 拖不进画布」）。
             */
            const files = dropped.filter(isPasteableNodeFile);
            if (!files.length && dropped.length) {
                // 有文件但全被判成不支持 —— 必须说清是什么，别让用户以为鼠标坏了
                const names = dropped.map((item) => item.name).filter(Boolean).slice(0, 3).join("、");
                message.warning(`这些文件的格式画布收不了：${names}${dropped.length > 3 ? " 等" : ""}`);
                return;
            }
            if (!files.length) {
                // 拖进来的是纯文本 / 网页片段：落成文本节点
                const plainText = event.dataTransfer.getData("text/plain")?.trim();
                if (plainText) {
                    const pos = screenToCanvas(event.clientX, event.clientY);
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                    const node = {
                        ...createCanvasNode(CanvasNodeType.Text, pos, { content: plainText, status: NODE_STATUS_SUCCESS, fontSize: DEFAULT_CANVAS_FONT_SIZE }),
                        title: plainText.slice(0, 32) || t("canvas.projectPage.clipboardText"),
                        position: { x: pos.x - spec.width / 2, y: pos.y - spec.height / 2 },
                    };
                    setNodes((prev) => [...prev, node]);
                    setSelectedNodeIds(new Set([node.id]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(node.id);
                }
                return;
            }

            const dropPosition = screenToCanvas(event.clientX, event.clientY);
            // 🔴 必须在 drop 同步栈里立刻启动 arrayBuffer：事件返回后 Chrome 可能抽空 DataTransfer File，
            // 仅 Array.from 拿到引用不够，异步入库时读到的是空壳 → 刷新「本地文件缺失」。
            const materializing = files.map((file) => materializeLocalFile(file));
            void (async () => {
                try {
                    const durableFiles = await Promise.all(materializing);
                    await createNodesFromFiles(durableFiles, dropPosition);
                } catch (error) {
                    console.error("[canvas] drop materialize failed", error);
                    message.error(t("canvas.projectPage.clipboardImageFailed"));
                }
            })();
        },
        [createNodesFromFiles, message, screenToCanvas, t],
    );

    const startTitleEditing = useCallback(() => {
        setTitleDraft(currentProject?.title || t("canvas.projectPage.untitledCanvas"));
        setTitleEditing(true);
    }, [currentProject?.title, t]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    const handleCanvasContextMenu = useCallback(
        (event: ReactMouseEvent) => {
            if (isCanvasTextInteractionTarget(event.target)) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-canvas-no-zoom],[data-node-id],[data-connection-id]")) return;
            event.preventDefault();
            setContextMenu(null);
            setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
        },
        [screenToCanvas],
    );

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => {
            const sourceNode = nodesRef.current.find((node) => node.id === nodeId);
            const generationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            // 点生成的瞬间预热本地库权限（有用户手势）。出图后的 persist 只后台镜像，绝不在这里卡「生成中」。
            void warmLocalMediaLibraryAccess();

            // useBuiltinPanel.writeBackToSelf reuses built-in generation while writing the result back to the plugin node.
            // Image mode currently supports display-only nodes such as panoramas, with a useBuiltinPanel.promptPrefix.
            const builtinPanel = sourceNode ? getNodeDefinition(sourceNode.type)?.useBuiltinPanel : undefined;
            if (sourceNode && builtinPanel?.writeBackToSelf && builtinPanel.mode === "image") {
                const scene = prompt.trim();
                if (!scene) return;
                setRunningNodeId(nodeId);
                const controller = startGenerationRequest(nodeId, nodeId, nodeId);
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt: scene, status: NODE_STATUS_LOADING, mediaRestoring: undefined, errorDetails: undefined } } : node)));
                try {
                    const fullPrompt = (builtinPanel.promptPrefix || "") + scene;
                    // Upstream image nodes become references; without them this is text-to-image.
                    const upstreamNodes = connectionsRef.current
                        .filter((conn) => conn.toNodeId === nodeId)
                        .map((conn) => nodesRef.current.find((node) => node.id === conn.fromNodeId))
                        .filter((node): node is CanvasNodeData => Boolean(node));
                    const refs = upstreamNodes.flatMap((up) =>
                        typeof up.metadata?.content === "string" && up.metadata.content && up.type !== sourceNode.type
                            ? [{ id: up.id, name: `${up.title || up.id}.png`, type: up.metadata.mimeType || "image/png", dataUrl: up.metadata.content, storageKey: up.metadata.storageKey }]
                            : [],
                    );
                    const items = refs.length
                        ? await requestEdit({ ...generationConfig, count: "1" }, fullPrompt, refs, undefined, { signal: controller.signal })
                        : await requestGeneration({ ...generationConfig, count: "1" }, fullPrompt, { signal: controller.signal });
                    if (items[0]?.videoUrls?.length) {
                        // The request produced a clip and no image (the H3 four-view card's previews
                        // and the 氛围感短视频 graph's only output both come back this way): leave the
                        // node content as-is, mark the round done and spawn the video instead.
                        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt: scene, model: generationConfig.model, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                        void spawnExtraVideoNodes(nodeId, items[0].videoUrls, { prompt: scene, model: generationConfig.model });
                        setDialogNodeId(null);
                    } else {
                        const uploaded = await uploadGeneratedImage(items[0]);
                        setNodes((prev) =>
                            prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...imageMetadata(uploaded), prompt: scene, model: generationConfig.model, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)),
                        );
                        if (items.length > 1) {
                            void spawnExtraImageNodes(
                                nodeId,
                                items.slice(1).map((item) => item.dataUrl),
                                { prompt: scene, model: generationConfig.model },
                            );
                        }
                        if (items[0]?.extraVideos?.length) {
                            void spawnExtraVideoNodes(nodeId, items[0].extraVideos, { prompt: scene, model: generationConfig.model });
                        }
                        setDialogNodeId(null);
                    }
                } catch (error) {
                    if (!isGenerationCanceled(error)) {
                        const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                        message.error(errorDetails);
                        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } } : node)));
                    }
                } finally {
                    finishGenerationRequest(nodeId, controller);
                    setRunningNodeId((current) => (current === nodeId ? null : current));
                }
                return;
            }

            setRunningNodeId(nodeId);
            // 公司h3 pod FIFO: do not abort an in-flight job when another submit is queued.
            const queuedVideoSerial = mode === "video" && isQueuedVideoConfig(generationConfig);
            const runController = startGenerationRequest(nodeId, nodeId, nodeId, new AbortController(), queuedVideoSerial ? { replaceTarget: false } : undefined);
            // 立刻标 loading（在 hydrate 之前）：提示栏已读秒时，节点画面同步挂读秒/取消。
            if ((sourceNode?.type === CanvasNodeType.Image && mode === "image") || (sourceNode?.type === CanvasNodeType.Video && mode === "video")) {
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId
                            ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, mediaRestoring: undefined, errorDetails: undefined } }
                            : node,
                    ),
                );
            }
            const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
            const editingTextNode = mode === "text" && Boolean(sourceTextContent);
            const generationContext = await hydrateNodeGenerationContext(
                buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, editingTextNode ? t("canvas.projectPage.editTextPrompt", { source: sourceTextContent, prompt }) : prompt),
            );
            const effectivePrompt = generationContext.prompt.trim();
            // 风格模板：图片 + 视频都生效（用户 2026-11-08 第 04 条「视频窗口添加图片节点的风格模板」）。
            // 摄像机只有图片节点有这个控件，视频传空串。
            // 合成方式见 `composeStyledPrompt`：本体在前、修饰在后（只设了修饰时也不能把本体丢掉）。
            const styleTemplateApplies = mode === "image" || mode === "video";
            const styleTemplate = styleTemplateApplies ? getStyleTemplate(sourceNode?.metadata?.styleTemplateId) : undefined;
            const stylePromptText = styleTemplate ? buildStylePromptText(styleTemplate) : "";
            const cameraPrompt = mode === "image" ? buildCameraSelectionPrompt(sourceNode?.metadata?.cameraSelection) : "";
            const modelPrompt = composeStyledPrompt(effectivePrompt, stylePromptText, cameraPrompt);
            if (runController.signal.aborted) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image && !editingTextNode;
            if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            let pendingChildIds: string[] = [];
            if (markSourceStatus)
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...(node.type === CanvasNodeType.Config ? {} : { prompt }), status: NODE_STATUS_LOADING, mediaRestoring: undefined, errorDetails: undefined } } : node)));
            // 图片节点以前跳过 markSourceStatus，要等 hydrate 完才写 loading —— 中间几秒请求已在跑、
            // 面板有读秒、节点却没有「生成中」。点生成立刻标 loading，读秒胶囊马上出现。
            if (sourceNode?.type === CanvasNodeType.Image && mode === "image") {
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId
                            ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, mediaRestoring: undefined, errorDetails: undefined } }
                            : node,
                    ),
                );
            }
            // 视频节点同口径：hydrate 参考可能要几秒，期间也要立刻读秒。
            if (sourceNode?.type === CanvasNodeType.Video && mode === "video") {
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId
                            ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, mediaRestoring: undefined, errorDetails: undefined } }
                            : node,
                    ),
                );
            }

            try {
                if (mode === "image") {
                    const count = getGenerationCount(generationConfig.count);
                    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                    // Image nodes always write back into themselves so the same panel can re-run
                    // without chaining a new node off the previous result.
                    const writeImageToSelf = isImageNode;
                    // Only upstream connected images count as references ânever this node's own result
                    // or nodes previously generated from this panel.
                    const selfStorageKey = sourceNode?.metadata?.storageKey;
                    const selfContent = sourceNode?.metadata?.content;
                    const generatedChildIds = new Set(connectionsRef.current.filter((connection) => connection.fromNodeId === nodeId).map((connection) => connection.toNodeId));
                    let referenceImages = generationContext.referenceImages.filter((ref) => ref.id !== nodeId && !generatedChildIds.has(ref.id) && ref.storageKey !== selfStorageKey && ref.dataUrl !== selfContent);
                    if (isImageNode && sourceNode?.metadata?.content && !referenceImages.length && sourceNode.metadata.generationType === "edit") {
                        // Upstream may have been disconnected; reuse original edit refs but still exclude self.
                        const savedRefs = (await resolveMetadataReferences(sourceNode.metadata)) || [];
                        referenceImages = savedRefs.filter((ref) => ref.storageKey !== selfStorageKey && ref.dataUrl !== selfContent);
                    }
                    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                    const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages);
                    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                    const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const rootId = writeImageToSelf ? nodeId : nanoid();
                    const imageIds = Array.from({ length: count }, () => nanoid());
                    // 用最新 nodesRef：hydrate 前后 metadata 可能只剩 storageKey，闭包里的 sourceNode 也一样要走 storageKey 口径。
                    const historySource = writeImageToSelf ? nodesRef.current.find((item) => item.id === nodeId) || sourceNode : undefined;
                    const previousImages = writeImageToSelf ? collectSuccessfulImageHistory(historySource) : [];
                    const appendImageHistory = writeImageToSelf && previousImages.length > 0;
                    const retainedImages = appendImageHistory && previousImages.length + count > MAX_IMAGE_NODE_HISTORY ? previousImages.slice(Math.max(0, previousImages.length - (MAX_IMAGE_NODE_HISTORY - count))) : previousImages;
                    const loadingImages: CanvasNodeImage[] = imageIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "", storageKey: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" }));
                    const nextImages = appendImageHistory ? [...retainedImages, ...loadingImages] : loadingImages;
                    const retainedPrimaryId = appendImageHistory ? sourceNode?.metadata?.primaryImageId || retainedImages[0]?.id : undefined;
                    const retainedPrimary = retainedPrimaryId ? retainedImages.find((image) => image.id === retainedPrimaryId) || retainedImages[0] : undefined;
                    pendingChildIds = [rootId];
                    /**
                     * 🔴 资产名保护（用户 2026-11-23：「大量资产图生成后名字还是提示词」）。
                     *
                     * 写回自身（writeImageToSelf）时，节点标题若**不是上一轮提示词的自动名**
                     * （即用户起的名 / 资产名），本轮不许用「提示词前 32 字」顶掉。根因：
                     * 各生成入口（批量 / 逐镜 / 格子）虽然都有「生成完把标题改回来」的 finally 补丁，
                     * 但**一键生图 / 一键视频的换模型重试轮（retryBatch）没有补丁**——重试过的
                     * 资产图标题全变提示词；且补丁只改 state，任何一轮从 nodesRef 出发的写回
                     * 都会把提示词名带回来。在管线里收口一次，所有调用点（含重试）都保住名字。
                     *
                     * 判据用「上一轮的提示词自动名」对比节点当前标题：普通图片节点没改过名 →
                     * 继续跟提示词改名（老行为不变）；改过名 / 资产名 → 保住。
                     */
                    const prevTitle = sourceNode?.title || "";
                    const prevAutoTitle = (sourceNode?.metadata?.prompt || "").slice(0, 32);
                    const keepSelfTitle = Boolean(writeImageToSelf && prevTitle && prevTitle !== prevAutoTitle);
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: {
                            x: writeImageToSelf ? parentPosition.x : parentPosition.x + parentConfig.width + 96,
                            y: writeImageToSelf ? parentPosition.y : parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2,
                        },
                        width: writeImageToSelf ? sourceNode?.width || imageConfig.width : imageConfig.width,
                        height: writeImageToSelf ? sourceNode?.height || imageConfig.height : imageConfig.height,
                        metadata: {
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            mediaRestoring: undefined,
                            images: nextImages,
                            ...(appendImageHistory && retainedPrimary
                                ? {
                                      content: retainedPrimary.content,
                                      storageKey: retainedPrimary.storageKey,
                                      naturalWidth: retainedPrimary.naturalWidth,
                                      naturalHeight: retainedPrimary.naturalHeight,
                                      bytes: retainedPrimary.bytes,
                                      mimeType: retainedPrimary.mimeType,
                                      primaryImageId: retainedPrimary.id,
                                  }
                                : {}),
                            ...generationMetadata,
                        },
                    };

                    if (appendImageHistory) {
                        // Keep prior versions folded so the user can expand and switch later.
                        setExpandedImageNodeIds((current) => {
                            if (!current.has(nodeId)) return current;
                            const next = new Set(current);
                            next.delete(nodeId);
                            return next;
                        });
                    }

                    setNodes((prev) => [
                        ...prev.map((node) =>
                            node.id === nodeId
                                ? isConfigNode
                                    ? {
                                          ...node,
                                          metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined },
                                      }
                                    : writeImageToSelf
                                      ? {
                                            ...node,
                                            position: rootNode.position,
                                            width: rootNode.width,
                                            height: rootNode.height,
                                            // 资产名保护：改过名 / 资产名的节点不跟提示词改名（见上面 keepSelfTitle 注释）。
                                            title: keepSelfTitle ? node.title || rootNode.title : rootNode.title,
                                            metadata: appendImageHistory
                                                ? {
                                                      ...node.metadata,
                                                      ...rootNode.metadata,
                                                      content: retainedPrimary?.content || node.metadata?.content,
                                                      storageKey: retainedPrimary?.storageKey || node.metadata?.storageKey,
                                                      primaryImageId: retainedPrimary?.id || node.metadata?.primaryImageId,
                                                      images: nextImages,
                                                      mediaRestoring: undefined,
                                                      errorDetails: undefined,
                                                  }
                                                : {
                                                      ...node.metadata,
                                                      ...rootNode.metadata,
                                                      content: undefined,
                                                      storageKey: undefined,
                                                      primaryImageId: undefined,
                                                      mediaRestoring: undefined,
                                                      errorDetails: undefined,
                                                  },
                                        }
                                      : {
                                            ...node,
                                            type: CanvasNodeType.Text,
                                            title: prompt.slice(0, 32) || "Prompt",
                                            width: parentConfig.width,
                                            height: parentConfig.height,
                                            metadata: { ...node.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS, fontSize: DEFAULT_CANVAS_FONT_SIZE, errorDetails: undefined },
                                        }
                                : node,
                        ),
                        ...(writeImageToSelf ? [] : [rootNode]),
                    ]);
                    if (!writeImageToSelf) {
                        const link = { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId };
                        connectionsRef.current = [...connectionsRef.current, link];
                        setConnections(connectionsRef.current);
                    }
                    setSelectedNodeIds(new Set([nodeId]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(nodeId);

                    const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                    let hasSuccess = false;
                    let hasFailure = false;
                    let firstError = "";
                    const succeededImages: GenerationHistoryImage[] = [];
                    // 出图后画幅自检收口（用户 2026-11-08 第 07 条外挂）：只记一次，最后汇总成一条提示。
                    // 为什么在这里而不在生图请求里：`size` 有没有被上游听见**只有返回的像素能证明**。
                    const aspectMismatches: string[] = [];
                    const newImageIdSet = new Set(imageIds);
                    const applyGeneratedSlot = async (imageId: string, image: GeneratedImageResult) => {
                        // 乐观显示：https / data:image 先上屏并结束「生成中」，入库绝不挡 UI。
                        // 本地库授权/写盘曾被 await 进这条链，导致再次永久「生成中」（2026-12-01）。
                        const previewUrl = generationPreviewUrl(image);
                        const remoteHttps = previewUrl && /^https?:\/\//i.test(previewUrl) ? previewUrl : undefined;
                        if (previewUrl) {
                            hasSuccess = true;
                            setNodes((prev) =>
                                prev.map((node) => {
                                    if (node.id !== rootId) return node;
                                    const images =
                                        node.metadata?.images?.map((current) =>
                                            current.id === imageId
                                                ? {
                                                      ...current,
                                                      status: NODE_STATUS_SUCCESS,
                                                      content: previewUrl,
                                                      errorDetails: undefined,
                                                  }
                                                : current,
                                        ) || [];
                                    return {
                                        ...node,
                                        metadata: {
                                            ...node.metadata,
                                            content: previewUrl,
                                            images,
                                            primaryImageId: imageId,
                                            status: NODE_STATUS_SUCCESS,
                                            errorDetails: undefined,
                                        },
                                    };
                                }),
                            );
                            if (isConfigNode) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                        }
                        let uploaded: Awaited<ReturnType<typeof uploadGeneratedImage>>;
                        try {
                            uploaded = await uploadGeneratedImage(image);
                        } catch (error) {
                            // 预览已贴上时，入库失败不要把节点打回错误态；但必须后台再试一次写盘，
                            // 否则刷新只剩可能过期的 https，用户会觉得「一刷新全没了」。
                            if (previewUrl) {
                                console.warn("[canvas] image persist failed after preview; retrying in background", error);
                                void uploadGeneratedImage(image)
                                    .then(async (retryUploaded) => {
                                        const retryContent = remoteHttps || retryUploaded.url;
                                        const retryItem = canvasNodeImageFromUpload(imageId, retryUploaded, {
                                            midjourneyTaskId: image.midjourneyTaskId,
                                            midjourneyIndex: image.midjourneyIndex,
                                            content: retryContent,
                                        });
                                        const retryNodes = nodesRef.current.map((node) => {
                                            if (node.id !== rootId) return node;
                                            const images = node.metadata?.images?.map((current) => (current.id === imageId ? retryItem : current)) || [];
                                            return {
                                                ...node,
                                                metadata: {
                                                    ...node.metadata,
                                                    content: retryContent,
                                                    storageKey: retryUploaded.storageKey,
                                                    thumbnailContent: retryUploaded.thumbnailUrl,
                                                    thumbnailStorageKey: retryUploaded.thumbnailStorageKey,
                                                    images,
                                                    primaryImageId: imageId,
                                                    status: NODE_STATUS_SUCCESS,
                                                },
                                            };
                                        });
                                        nodesRef.current = retryNodes;
                                        setNodes(retryNodes);
                                        updateProject(projectId, {
                                            nodes: retryNodes,
                                            connections: connectionsRef.current,
                                            chatSessions: chatSessionsRef.current,
                                        });
                                        await flushCanvasStorePersist({ urgent: true });
                                    })
                                    .catch((retryError) => console.warn("[canvas] image persist retry failed", retryError));
                                return;
                            }
                            throw error;
                        }
                        const imageSize = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                        // 持久化友好：优先 https；其次 data:；绝不把 blob: 当成「可刷新地址」
                        // （blob 刷新即死；项目 JSON 落盘时也会被 scrub 掉）。
                        const uploadedUrl = String(uploaded.url || "").trim();
                        const durableContent =
                            remoteHttps ||
                            (/^https?:\/\//i.test(uploadedUrl) || /^data:image\//i.test(uploadedUrl) ? uploadedUrl : "") ||
                            (previewUrl && (/^https?:\/\//i.test(previewUrl) || /^data:image\//i.test(previewUrl)) ? previewUrl : "") ||
                            uploadedUrl;
                        const item = canvasNodeImageFromUpload(imageId, uploaded, {
                            midjourneyTaskId: image.midjourneyTaskId,
                            midjourneyIndex: image.midjourneyIndex,
                            ...(durableContent ? { content: durableContent } : {}),
                        });
                        // 函数式合并：多槽并行时若都读 nodesRef 再整表覆盖，会互相踩掉已成功的槽，
                        // 留下永久 loading → 前台无限读秒（后台其实已经出图）。
                        setNodes((prev) => {
                            const nextNodes = prev.map((node) => {
                            if (node.id === nodeId && isConfigNode) {
                                return { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } };
                            }
                            if (node.id !== rootId) return node;
                            const mapped = node.metadata?.images?.map((current) => (current.id === imageId ? item : current)) || [];
                            const promoteNew = newImageIdSet.has(imageId);
                            if (!promoteNew && node.metadata?.primaryImageId) {
                                return { ...node, metadata: { ...node.metadata, images: orderImagesPrimaryLast(mapped, node.metadata.primaryImageId) } };
                            }
                            const images = orderImagesPrimaryLast(mapped, imageId);
                            const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                            return {
                                ...node,
                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                ...imageSize,
                                metadata: {
                                    ...node.metadata,
                                    content: durableContent || item.content,
                                    storageKey: item.storageKey,
                                    thumbnailContent: item.thumbnailContent,
                                    thumbnailStorageKey: item.thumbnailStorageKey,
                                    naturalWidth: item.naturalWidth,
                                    naturalHeight: item.naturalHeight,
                                    bytes: item.bytes,
                                    mimeType: item.mimeType,
                                    midjourneyTaskId: item.midjourneyTaskId,
                                    midjourneyIndex: item.midjourneyIndex,
                                    images,
                                    primaryImageId: imageId,
                                    status: NODE_STATUS_SUCCESS,
                                        mediaRestoring: undefined,
                                },
                            };
                        });
                            updateProject(projectId, {
                                nodes: nextNodes,
                                connections: connectionsRef.current,
                                chatSessions: chatSessionsRef.current,
                            });
                            void flushCanvasStorePersist({ urgent: true });
                            return nextNodes;
                        });
                        collapseBatchNode(rootId, setExpandedImageNodeIds);
                        hasSuccess = true;
                        succeededImages.push({ storageKey: uploaded.storageKey, mimeType: uploaded.mimeType, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes });
                        // 画幅没按要求的来（偏差 > 12%）→ 收集，末尾统一提示一次：这说明这家模型/中转
                        // 不吃 `size`，光靠提示词也只是尽量掰，换模型才是真解。
                        const aspectMismatch = describeScriptAssetAspectMismatch(generationConfig.size, uploaded.width, uploaded.height);
                        if (aspectMismatch) aspectMismatches.push(aspectMismatch);
                    };
                    const markSlotError = (imageId: string, errorDetails: string) => {
                        if (!firstError) firstError = errorDetails;
                        hasFailure = true;
                        setNodes((prev) =>
                            prev.map((node) =>
                                node.id === rootId
                                    ? {
                                          ...node,
                                          metadata: {
                                              ...node.metadata,
                                              images: node.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)),
                                          },
                                      }
                                    : node,
                            ),
                        );
                    };
                    const useMidjourneyBatch = isMidjourneyModel(generationConfig.model || "") && !referenceImages.length;
                    if (useMidjourneyBatch) {
                        try {
                            const items = await requestGeneration({ ...generationConfig, count: String(count) }, modelPrompt, { signal: controller.signal });
                            const pairCount = Math.min(imageIds.length, items.length);
                            if (items.length < imageIds.length) {
                                const keepIds = new Set(imageIds.slice(0, pairCount));
                                setNodes((prev) =>
                                    prev.map((node) =>
                                        node.id === rootId
                                            ? {
                                                  ...node,
                                                  metadata: {
                                                      ...node.metadata,
                                                      images: node.metadata?.images?.filter((image) => !newImageIdSet.has(image.id) || keepIds.has(image.id)),
                                                  },
                                              }
                                            : node,
                                    ),
                                );
                            }
                            await Promise.all(
                                imageIds.slice(0, pairCount).map(async (imageId, index) => {
                                    try {
                                        await applyGeneratedSlot(imageId, items[index]);
                                    } catch (error) {
                                        if (isGenerationCanceled(error)) return;
                                        markSlotError(imageId, error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                    }
                                }),
                            );
                            if (!pairCount) {
                                hasFailure = true;
                                if (!firstError) firstError = t("canvas.projectPage.generationFailed");
                            }
                        } catch (error) {
                            if (!isGenerationCanceled(error)) {
                                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                firstError = errorDetails;
                                hasFailure = true;
                                setNodes((prev) =>
                                    prev.map((node) =>
                                        node.id === rootId
                                            ? {
                                                  ...node,
                                                  metadata: {
                                                      ...node.metadata,
                                                      images: node.metadata?.images?.map((image) => (newImageIdSet.has(image.id) ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)),
                                                  },
                                              }
                                            : node,
                                    ),
                                );
                            }
                        }
                    } else {
                        await Promise.all(
                            imageIds.map(async (imageId) => {
                                try {
                                    const items = referenceImages.length
                                        ? await requestEdit({ ...generationConfig, count: "1" }, modelPrompt, referenceImages, undefined, { signal: controller.signal })
                                        : await requestGeneration({ ...generationConfig, count: "1" }, modelPrompt, { signal: controller.signal });
                                    if (items[0]?.videoUrls?.length) {
                                        // The request produced a clip and no image: the slot has
                                        // nothing to fill — park it as done (not an error) and spawn
                                        // the video node instead.
                                        hasSuccess = true;
                                        setNodes((prev) =>
                                            prev.map((node) =>
                                                node.id === rootId ? { ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((current) => (current.id === imageId ? { ...current, status: NODE_STATUS_SUCCESS } : current)) } } : node,
                                            ),
                                        );
                                        void spawnExtraVideoNodes(rootId, items[0].videoUrls, { prompt: effectivePrompt, model: generationConfig.model });
                                    } else {
                                        await applyGeneratedSlot(imageId, items[0]);
                                        // Storyboard-style workflows return every frame regardless of the count
                                        // param; place the leftovers instead of silently dropping them.
                                        if (items.length > 1) {
                                            void spawnExtraImageNodes(
                                                rootId,
                                                items.slice(1).map((item) => item.dataUrl),
                                                { prompt: effectivePrompt, model: generationConfig.model },
                                            );
                                        }
                                        if (items[0]?.extraVideos?.length) {
                                            void spawnExtraVideoNodes(rootId, items[0].extraVideos, { prompt: effectivePrompt, model: generationConfig.model });
                                        }
                                    }
                                } catch (error) {
                                    if (isGenerationCanceled(error)) return;
                                    markSlotError(imageId, error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                }
                            }),
                        );
                    }
                    if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                    if (succeededImages.length) {
                        useGenerationHistoryStore.getState().addRecord({
                            prompt: effectivePrompt,
                            model: generationConfig.model || "",
                            images: succeededImages,
                            successCount: succeededImages.length,
                            failCount: count - succeededImages.length,
                        });
                    }
                    if (controller.signal.aborted) {
                        setNodes((prev) => prev.map((node) => (node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        return;
                    }
                    if (hasFailure) {
                        message.error(hasSuccess ? t("canvas.projectPage.partialFailed") : firstError || t("canvas.projectPage.generationFailed"));
                    }
                    if (aspectMismatches.length) {
                        message.warning(
                            t("canvas.projectPage.imageAspectMismatch", {
                                requested: generationConfig.size,
                                actual: aspectMismatches[0],
                                count: aspectMismatches.length,
                                model: generationConfig.model || "-",
                            }),
                            6,
                        );
                    }
                    // 🔴 收口本轮仍卡在 loading 的槽：只改节点 status 不够，images[] 残留 loading
                    // 会让 `imagesGenerating` 永真 → 成片已出仍无限读秒（2026-12-08）。
                    setNodes((prev) =>
                        prev.map((node) => {
                            if (node.id === nodeId && isConfigNode) {
                                return {
                                        ...node,
                                        metadata: {
                                            ...node.metadata,
                                        status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                        errorDetails: hasSuccess ? undefined : t("canvas.projectPage.generationFailed"),
                                        mediaRestoring: undefined,
                                    },
                                };
                            }
                            if (node.id !== rootId) return node;
                            const images = (node.metadata?.images || []).map((image) => {
                                if (!newImageIdSet.has(image.id) || image.status !== NODE_STATUS_LOADING) return image;
                                return {
                                    ...image,
                                    status: NODE_STATUS_ERROR,
                                    errorDetails: image.errorDetails || firstError || t("canvas.projectPage.generationFailed"),
                                    mediaRestoring: undefined,
                                };
                            });
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    images,
                                            // Keep prior versions visible if this round failed entirely.
                                            status: hasSuccess || appendImageHistory ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                            errorDetails: hasSuccess || appendImageHistory ? undefined : t("canvas.projectPage.allFailed"),
                                    mediaRestoring: undefined,
                                        },
                            };
                        }),
                    );
                    return;
                }

                if (mode === "video") {
                    const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                    const isVideoNode = sourceNode?.type === CanvasNodeType.Video;
                    // Same panel re-generate: write back into the video node; never use its own result as a reference.
                    const writeVideoToSelf = isVideoNode;
                    const selfStorageKey = sourceNode?.metadata?.storageKey;
                    const selfContent = sourceNode?.metadata?.content;
                    const generatedChildIds = new Set(connectionsRef.current.filter((connection) => connection.fromNodeId === nodeId).map((connection) => connection.toNodeId));
                    const referenceImages = generationContext.referenceImages.filter((ref) => ref.id !== nodeId && !generatedChildIds.has(ref.id) && ref.storageKey !== selfStorageKey && ref.dataUrl !== selfContent);
                    const videoId = writeVideoToSelf ? nodeId : nanoid();
                    const versionId = nanoid();
                    const historySource = writeVideoToSelf ? nodesRef.current.find((item) => item.id === nodeId) || sourceNode : undefined;
                    const previousVideos = writeVideoToSelf ? collectSuccessfulImageHistory(historySource) : [];
                    const appendVideoHistory = writeVideoToSelf && previousVideos.length > 0;
                    const retainedVideos = appendVideoHistory && previousVideos.length + 1 > MAX_IMAGE_NODE_HISTORY ? previousVideos.slice(Math.max(0, previousVideos.length - (MAX_IMAGE_NODE_HISTORY - 1))) : previousVideos;
                    const loadingVideo: CanvasNodeImage = { id: versionId, status: NODE_STATUS_LOADING, content: "", storageKey: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" };
                    const nextImages = appendVideoHistory ? [...retainedVideos, loadingVideo] : [loadingVideo];
                    const retainedPrimaryId = appendVideoHistory ? sourceNode?.metadata?.primaryImageId || retainedVideos[0]?.id : undefined;
                    const retainedPrimary = retainedPrimaryId ? retainedVideos.find((image) => image.id === retainedPrimaryId) || retainedVideos[0] : undefined;
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const videoNode: CanvasNodeData = {
                        id: videoId,
                        type: CanvasNodeType.Video,
                        title: effectivePrompt.slice(0, 32) || "Generated Video",
                        position: writeVideoToSelf && sourceNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                        width: writeVideoToSelf && sourceNode ? sourceNode.width : spec.width,
                        height: writeVideoToSelf && sourceNode ? sourceNode.height : spec.height,
                        metadata: {
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            mediaRestoring: undefined,
                            model: generationConfig.model,
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            references: generationReferenceUrls({ ...generationContext, referenceImages }),
                            images: nextImages,
                            ...(appendVideoHistory && retainedPrimary
                                ? {
                                      content: retainedPrimary.content,
                                      storageKey: retainedPrimary.storageKey,
                                      naturalWidth: retainedPrimary.naturalWidth,
                                      naturalHeight: retainedPrimary.naturalHeight,
                                      bytes: retainedPrimary.bytes,
                                      mimeType: retainedPrimary.mimeType,
                                      primaryImageId: retainedPrimary.id,
                                  }
                                : { content: undefined, storageKey: undefined, primaryImageId: undefined }),
                        },
                    };
                    pendingChildIds = [videoId];
                    if (appendVideoHistory) {
                        setExpandedImageNodeIds((current) => {
                            if (!current.has(nodeId)) return current;
                            const next = new Set(current);
                            next.delete(nodeId);
                            return next;
                        });
                    }
                    setNodes((prev) =>
                        writeVideoToSelf
                            ? prev.map((node) =>
                                  node.id === nodeId
                                      ? {
                                            ...node,
                                            ...videoNode,
                                            metadata: appendVideoHistory
                                                ? {
                                                      ...node.metadata,
                                                      ...videoNode.metadata,
                                                      content: retainedPrimary?.content || node.metadata?.content,
                                                      storageKey: retainedPrimary?.storageKey || node.metadata?.storageKey,
                                                      primaryImageId: retainedPrimary?.id || node.metadata?.primaryImageId,
                                                      images: nextImages,
                                                      mediaRestoring: undefined,
                                                      errorDetails: undefined,
                                                  }
                                                : {
                                                      ...node.metadata,
                                                      ...videoNode.metadata,
                                                      content: undefined,
                                                      storageKey: undefined,
                                                      primaryImageId: undefined,
                                                      mediaRestoring: undefined,
                                                      errorDetails: undefined,
                                                  },
                                        }
                                      : node,
                              )
                            : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode],
                    );
                    if (!writeVideoToSelf) {
                        const link = { id: nanoid(), fromNodeId: nodeId, toNodeId: videoId };
                        connectionsRef.current = [...connectionsRef.current, link];
                        setConnections(connectionsRef.current);
                    }
                    setDialogNodeId(nodeId);
                    // Own AbortController per child clip; replaceTarget=false so queueing the next
                    // native job never abort()/interrupt the one still running on the pod.
                    const controller = videoId === nodeId ? runController : startGenerationRequest(videoId, nodeId, nodeId, new AbortController(), queuedVideoSerial ? { replaceTarget: false } : undefined);
                    const runNativeVideoJob = async () => {
                        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                        // 视频也吃风格模板；超分模型则走 requestVideoUpscale（接入参考视频或本节点成片）。
                        const upscaleModelSelected = isVideoUpscalerModel(generationConfig.model || "");
                        let videoResult: Awaited<ReturnType<typeof requestVideoGeneration>>;
                        if (upscaleModelSelected) {
                            const refVideo = (generationContext.referenceVideos || []).find((item) => item.url || item.storageKey);
                            const sourceUrl = String(refVideo?.url || sourceNode?.metadata?.content || "").trim();
                            const sourceKey = String(refVideo?.storageKey || sourceNode?.metadata?.storageKey || "").trim();
                            if (!sourceUrl && !sourceKey) {
                                throw new Error(t("canvas.videoTools.upscaleNeedSource"));
                            }
                            const blob = await loadVideoBlob(sourceUrl, sourceKey || undefined);
                            const resolution = resolveUpscaleResolutionForRequest(generationConfig.model || "", generationConfig.vquality);
                            const upscaleConfig = { ...generationConfig, model: generationConfig.model, videoModel: generationConfig.model };
                            const publicUrl = isJusuanhubUpscaleTarget(upscaleConfig, generationConfig.model || "")
                                ? sourceUrl || "source.mp4"
                                : await resolveUpscaleSourceVideoUrl(upscaleConfig, sourceUrl || "source.mp4", { signal: controller.signal, blob });
                            videoResult = await requestVideoUpscale(upscaleConfig, { videoUrl: publicUrl, resolution, signal: controller.signal, blob });
                        } else {
                            videoResult = await requestVideoGeneration(generationConfig, modelPrompt, referenceImages, {
                                signal: controller.signal,
                                referenceAudios: generationContext.referenceAudios || [],
                                // A clip wired into the video node is a real reference (not just a frame):
                                // the RunningHub graph maps it onto `ref_videos.ref_video_0`.
                                referenceVideos: generationContext.referenceVideos || [],
                                onTaskCreated: (task) => {
                                    const stamp = {
                                        id: task.id,
                                        provider: task.provider,
                                        model: task.model,
                                        ...(task.apiKey ? { apiKey: task.apiKey } : {}),
                                        createdAt: Date.now(),
                                    };
                                    const next = nodesRef.current.map((item) =>
                                        item.id === videoId ? { ...item, metadata: { ...item.metadata, videoTask: stamp } } : item,
                                    );
                                    nodesRef.current = next;
                                    setNodes(next);
                                    // 立刻落盘：卡死刷新后还能凭 task id 重新取回成片。
                                    // 顺带带上连线，避免只写 nodes 把 IndexedDB 里较新的 connections 冲回旧版。
                                    updateProject(projectId, {
                                        nodes: next,
                                        connections: connectionsRef.current,
                                        chatSessions: chatSessionsRef.current,
                                    });
                                    void flushCanvasStorePersist({ urgent: true });
                                },
                            });
                        }
                        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                        const video = await storeGeneratedVideo(videoResult);
                        const videoSize = fitNodeSize(video.width || spec.width, video.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                        const meta = videoMetadata(video);
                        const version: CanvasNodeImage = {
                            id: versionId,
                            status: NODE_STATUS_SUCCESS,
                            content: meta.content || "",
                            storageKey: meta.storageKey || "",
                            naturalWidth: meta.naturalWidth || 0,
                            naturalHeight: meta.naturalHeight || 0,
                            bytes: meta.bytes || 0,
                            mimeType: meta.mimeType || "video/mp4",
                        };
                        // 与生图同口径：函数式合并，避免后台回来时与 onTaskCreated 等写回互踩留下 loading。
                        setNodes((prev) => {
                            const nextNodes = prev.map((node) =>
                            node.id === videoId
                                ? {
                                      ...node,
                                      width: videoSize.width,
                                      height: videoSize.height,
                                          position: {
                                              x: node.position.x + node.width / 2 - videoSize.width / 2,
                                              y: node.position.y + node.height / 2 - videoSize.height / 2,
                                          },
                                      metadata: {
                                          ...node.metadata,
                                          ...meta,
                                          prompt: effectivePrompt,
                                          model: generationConfig.model,
                                          size: generationConfig.size,
                                          seconds: generationConfig.videoSeconds,
                                          vquality: generationConfig.vquality,
                                          generateAudio: generationConfig.videoGenerateAudio,
                                          watermark: generationConfig.videoWatermark,
                                          references: generationReferenceUrls({ ...generationContext, referenceImages }),
                                          images: orderImagesPrimaryLast(
                                              (node.metadata?.images || []).map((image) => (image.id === versionId ? version : image)),
                                              versionId,
                                          ),
                                          primaryImageId: versionId,
                                              status: NODE_STATUS_SUCCESS,
                                              mediaRestoring: undefined,
                                          errorDetails: undefined,
                                              videoTask: undefined,
                                      },
                                  }
                                : node,
                        );
                            updateProject(projectId, {
                                nodes: nextNodes,
                                connections: connectionsRef.current,
                                chatSessions: chatSessionsRef.current,
                            });
                            void flushCanvasStorePersist({ urgent: true });
                            return nextNodes;
                        });
                        collapseBatchNode(videoId, setExpandedImageNodeIds);
                        if (videoResult.extraImages?.length) {
                            void spawnExtraImageNodes(videoId, videoResult.extraImages, { prompt: effectivePrompt, model: generationConfig.model });
                        }
                    };
                    try {
                        // Native H3: only start the next /prompt after this job writes back or fails.
                        // Success and error both release the FIFO (tail always advances) so a failure
                        // cannot stall later queued generates. replaceTarget:false + no blind
                        // /interrupt keep the running job from being killed when more are queued.
                        if (isQueuedVideoConfig(generationConfig)) {
                            await enqueueNativeComfyVideoJob(runNativeVideoJob, {
                                targetNodeId: videoId,
                                versionId,
                                signal: controller.signal,
                            });
                        } else {
                            await runNativeVideoJob();
                        }
                    } catch (error) {
                        if (!isGenerationCanceled(error)) {
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            setNodes((prev) =>
                                prev.map((node) =>
                                    node.id === videoId
                                        ? {
                                              ...node,
                                              metadata: {
                                                  ...node.metadata,
                                                  status: appendVideoHistory ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                                  errorDetails: appendVideoHistory ? undefined : errorDetails,
                                                  images: (node.metadata?.images || []).map((image) => (image.id === versionId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)),
                                              },
                                          }
                                        : node,
                                ),
                            );
                            message.error(errorDetails);
                        }
                    } finally {
                        if (videoId !== nodeId) finishGenerationRequest(videoId, controller);
                    }
                    return;
                }

                if (mode === "audio") {
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    const isAudioNode = sourceNode?.type === CanvasNodeType.Audio;
                    // Same panel re-generate: write back into the audio node; never use its own result as a reference.
                    const writeAudioToSelf = isAudioNode;
                    const selfStorageKey = sourceNode?.metadata?.storageKey;
                    const selfContent = sourceNode?.metadata?.content;
                    const generatedChildIds = new Set(connectionsRef.current.filter((connection) => connection.fromNodeId === nodeId).map((connection) => connection.toNodeId));
                    const referenceAudios = (generationContext.referenceAudios || []).filter((ref) => ref.id !== nodeId && !generatedChildIds.has(ref.id) && ref.storageKey !== selfStorageKey && ref.url !== selfContent);
                    const audioId = writeAudioToSelf ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const audioNode: CanvasNodeData = {
                        id: audioId,
                        type: CanvasNodeType.Audio,
                        title: effectivePrompt.slice(0, 32) || "Generated Audio",
                        position: writeAudioToSelf && sourceNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                        width: writeAudioToSelf && sourceNode ? sourceNode.width : spec.width,
                        height: writeAudioToSelf && sourceNode ? sourceNode.height : spec.height,
                        metadata: {
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            ...buildAudioGenerationMetadata(generationConfig),
                            references: generationReferenceUrls({ referenceImages: [], referenceVideos: [], referenceAudios }),
                            // Keep previous playback until the new clip arrives when rewriting self.
                            ...(writeAudioToSelf && sourceNode?.metadata?.content
                                ? {
                                      content: sourceNode.metadata.content,
                                      storageKey: sourceNode.metadata.storageKey,
                                      mimeType: sourceNode.metadata.mimeType,
                                      bytes: sourceNode.metadata.bytes,
                                      durationMs: sourceNode.metadata.durationMs,
                                  }
                                : {}),
                        },
                    };
                    pendingChildIds = [audioId];
                    setNodes((prev) =>
                        writeAudioToSelf
                            ? prev.map((node) => (node.id === nodeId ? { ...node, ...audioNode, metadata: { ...node.metadata, ...audioNode.metadata, errorDetails: undefined } } : node))
                            : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode],
                    );
                    if (!writeAudioToSelf) {
                        const link = { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId };
                        connectionsRef.current = [...connectionsRef.current, link];
                        setConnections(connectionsRef.current);
                    }
                    const controller = audioId === nodeId ? runController : startGenerationRequest(audioId, nodeId, nodeId, runController);
                    try {
                        const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, effectivePrompt, { signal: controller.signal, referenceAudios }), generationConfig.audioFormat);
                        setNodes((prev) =>
                            prev.map((node) =>
                                node.id === audioId
                                    ? {
                                          ...node,
                                          metadata: {
                                              ...node.metadata,
                                              ...audioMetadata(audio),
                                              prompt: effectivePrompt,
                                              ...buildAudioGenerationMetadata(generationConfig),
                                              references: generationReferenceUrls({ referenceImages: [], referenceVideos: [], referenceAudios }),
                                              status: NODE_STATUS_SUCCESS,
                                              errorDetails: undefined,
                                          },
                                      }
                                    : node,
                            ),
                        );
                    } catch (error) {
                        if (!isGenerationCanceled(error)) {
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            setNodes((prev) =>
                                prev.map((node) =>
                                    node.id === audioId
                                        ? {
                                              ...node,
                                              metadata: {
                                                  ...node.metadata,
                                                  status: writeAudioToSelf && node.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                                  errorDetails: writeAudioToSelf && node.metadata?.content ? undefined : errorDetails,
                                              },
                                          }
                                        : node,
                                ),
                            );
                            message.error(errorDetails);
                        }
                    } finally {
                        if (audioId !== nodeId) finishGenerationRequest(audioId, controller);
                    }
                    return;
                }

                let streamed = "";
                const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                const textCount = getGenerationCount(String(sourceNode?.metadata?.textCount || 1));
                const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : CanvasNodeType.Text];
                const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                const childIds = isConfigNode || editingTextNode || textCount > 1 ? Array.from({ length: textCount }, () => nanoid()) : [];
                pendingChildIds = childIds;
                if (childIds.length) {
                    const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
                        id,
                        type: CanvasNodeType.Text,
                        title: effectivePrompt.slice(0, 32) || "Generated Text",
                        position: {
                            x: parentPosition.x + parentConfig.width + 96,
                            y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 + (index - (textCount - 1) / 2) * (textConfig.height + 36),
                        },
                        width: textConfig.width,
                        height: textConfig.height,
                        metadata: { prompt: effectivePrompt, status: NODE_STATUS_LOADING, fontSize: DEFAULT_CANVAS_FONT_SIZE, model: generationConfig.model, reasoningEffort: generationConfig.reasoningEffort },
                    }));
                    setNodes((prev) => [...prev.map((node) => (node.id === nodeId && isConfigNode ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)), ...childNodes]);
                    setConnections((prev) => [...prev, ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: nodeId, toNodeId: childId }))]);
                }

                const controller = runController;
                const textTargetIds = childIds.length ? childIds : [nodeId];
                textTargetIds.forEach((targetNodeId) => startGenerationRequest(targetNodeId, nodeId, nodeId, controller));
                const answers = await Promise.all(
                    textTargetIds.map((targetNodeId) => {
                        let localStreamed = "";
                        return requestImageQuestion(
                            generationConfig,
                            buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }),
                            (text) => {
                                localStreamed = text;
                                streamed = text;
                                if (isConfigNode) return;
                                setNodes((prev) => prev.map((node) => (node.id === targetNodeId ? { ...node, type: CanvasNodeType.Text, metadata: { ...node.metadata, content: text, status: NODE_STATUS_LOADING } } : node)));
                            },
                            { signal: controller.signal },
                        )
                            .then((answer) => ({ nodeId: targetNodeId, content: answer || localStreamed }))
                            .finally(() => finishGenerationRequest(targetNodeId, controller));
                    }),
                );
                if (controller.signal.aborted) return;
                const answerByNodeId = new Map(answers.map((item) => [item.nodeId, item.content]));
                setNodes((prev) =>
                    prev.map((node) =>
                        childIds.includes(node.id)
                            ? { ...node, metadata: { ...node.metadata, content: answerByNodeId.get(node.id) || streamed, status: NODE_STATUS_SUCCESS } }
                            : node.id === nodeId && isConfigNode
                              ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } }
                              : node.id === nodeId && !editingTextNode
                                ? {
                                      ...node,
                                      type: CanvasNodeType.Text,
                                      title: prompt.slice(0, 32) || "Generated Text",
                                      metadata: { ...node.metadata, content: answerByNodeId.get(node.id) || streamed, model: generationConfig.model, reasoningEffort: generationConfig.reasoningEffort, status: NODE_STATUS_SUCCESS },
                                  }
                                : node,
                    ),
                );
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((node) => (node.id === nodeId || pendingChildIds.includes(node.id) ? (node.id === nodeId && !markSourceStatus ? node : { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } }) : node)),
                );
            } finally {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, isQueuedVideoConfig, message, openConfigDialog, startGenerationRequest, t],
    );
    useEffect(() => {
        generateNodeRef.current = handleGenerateNode;
    }, [handleGenerateNode]);

    useEffect(() => {
        if (!projectLoaded || !projectId) return;
        return startCanvasWorkbuddyBridge({
            projectId,
            getNodes: () => nodesRef.current,
            createTextNode: createBridgeTextNode,
            createImageNode: createBridgeImageNode,
            createVideoNode: createBridgeVideoNode,
            setPrompt: (nodeId, prompt) => {
                handleConfigNodeChange(nodeId, { prompt, composerContent: prompt, promptSyncAt: Date.now() });
                nodesRef.current = nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt, composerContent: prompt } } : node));
            },
            setSize: (nodeId, size) => {
                handleConfigNodeChange(nodeId, { size });
                nodesRef.current = nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, size } } : node));
            },
            generate: (nodeId, mode, prompt) => generateNodeRef.current?.(nodeId, mode, prompt) || Promise.resolve(),
        });
    }, [createBridgeImageNode, createBridgeTextNode, createBridgeVideoNode, handleConfigNodeChange, projectId, projectLoaded]);

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData, imageId?: string) => {
            // 🔴 「本地文件缺失」≠ 生成失败。
            // 用户口径（2026-11-19）：「找不到的图你帮我找回，而不是重新生成」——
            // 重试按钮以前一步直达生成接口，一个画布几百张图点下去就是几百次付费调用。
            // 现在的顺序：① 强制重读本地字节（免费）；② 真没了才让用户明确确认「会重新生成、会产生费用」。
            //
            // 注意 `singleMissing`：批量图节点里只缺其中一张时，`needsMediaRecovery(整节点)` 是 false
            // （因为别的图还能显示），但那张图本地也许还有字节 —— 单张重试同样要先找回。
            const singleMissing =
                imageId !== undefined &&
                (() => {
                    const target = (node.metadata?.images || []).find((image) => image.id === imageId);
                    if (!target) return false;
                    const hasLocal = Boolean(target.storageKey || target.thumbnailStorageKey);
                    return hasLocal && !target.content && !target.thumbnailContent;
                })();
            if (isMediaMissingDetail(node.metadata?.errorDetails) || needsMediaRecovery(node) || singleMissing) {
                const fixed = await recoverNodeMedia(node).catch(() => null);
                const targetFixed = imageId !== undefined ? Boolean(fixed?.metadata?.images?.find((image) => image.id === imageId)?.content) : Boolean(fixed);
                if (fixed && targetFixed) {
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? fixed : item)));
                    message.success(t("canvas.mediaRecover.recoveredOne"));
                    return;
                }
                const proceed = await new Promise<boolean>((resolve) => {
                    modal.confirm({
                        title: t("canvas.mediaRecover.goneTitle"),
                        content: t("canvas.mediaRecover.goneBody"),
                        okText: t("canvas.mediaRecover.goneOk"),
                        cancelText: t("common.cancel"),
                        onOk: () => resolve(true),
                        onCancel: () => resolve(false),
                    });
                });
                if (!proceed) return;
            }
            const sourceNode = findRetrySourceNode(node.id, nodesRef.current, connectionsRef.current) || node;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? node.metadata : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...effectiveConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality,
                          size: savedImageMetadata.size || effectiveConfig.size,
                          background: savedImageMetadata.background ?? effectiveConfig.background,
                          count: "1",
                      }
                    : { ...buildGenerationConfig(effectiveConfig, sourceNode, node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }

            const context = hasSavedImageMetadata ? null : await hydrateNodeGenerationContext(buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, sourceNode.metadata?.prompt || node.metadata?.prompt || ""));
            const prompt = (savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt) {
                message.warning(t("canvas.projectPage.retryPromptMissing"));
                return;
            }
            /**
             * 重试也要吃节点上的「风格模板」（图片是重跑这张图、视频是重跑这段片子，出片口径必须和首次一致）。
             * 写回 metadata 的仍是干净的 `prompt`，`modelPrompt` 只进请求；`composeStyledPrompt` 幂等，
             * 老节点的 `savedImageMetadata.prompt` 里若已经带了风格段也不会叠第二遍。
             */
            const retryStyleId = node.metadata?.styleTemplateId || sourceNode.metadata?.styleTemplateId;
            const retryStyleTemplate = getStyleTemplate(retryStyleId);
            const retryPrompt =
                node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video
                    ? composeStyledPrompt(
                          prompt,
                          retryStyleTemplate ? buildStylePromptText(retryStyleTemplate) : "",
                          node.type === CanvasNodeType.Image ? buildCameraSelectionPrompt(node.metadata?.cameraSelection || sourceNode.metadata?.cameraSelection) : "",
                      )
                    : prompt;
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const resolvedRetryRefs = hasSavedImageMetadata && savedImageMetadata ? await resolveMetadataReferences(savedImageMetadata) : useReferenceImages ? context?.referenceImages || [] : [];
            const retryImages = (resolvedRetryRefs || []).filter((ref) => ref.id !== node.id && ref.storageKey !== node.metadata?.storageKey && ref.dataUrl !== node.metadata?.content);
            if (useReferenceImages && !retryImages.length) {
                message.error(t("canvas.projectPage.referenceMissing"));
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : t("canvas.projectPage.referenceMissing"),
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.referenceMissing") } : image)),
                                  },
                              }
                            : item,
                    ),
                );
                return;
            }

            setRunningNodeId(node.id);
            setNodes((prev) =>
                prev.map((item) =>
                    item.id === node.id
                        ? {
                              ...item,
                              metadata: {
                                  ...item.metadata,
                                  status: NODE_STATUS_LOADING,
                                  mediaRestoring: undefined,
                                  errorDetails: undefined,
                                  images: item.metadata?.images?.map((image) =>
                                      image.id === imageId
                                          ? { ...image, status: NODE_STATUS_LOADING, mediaRestoring: undefined, errorDetails: undefined }
                                          : image,
                                  ),
                              },
                          }
                        : item,
                ),
            );
            const queuedVideoSerial = node.type === CanvasNodeType.Video && isQueuedVideoConfig(generationConfig);
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id, new AbortController(), queuedVideoSerial ? { replaceTarget: false } : undefined);

            try {
                if (node.type === CanvasNodeType.Text) {
                    if (!context) return;
                    let streamed = "";
                    const answer = await requestImageQuestion(
                        generationConfig,
                        buildNodeResponseMessages({ ...context, prompt }),
                        (text) => {
                            streamed = text;
                            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: text, status: NODE_STATUS_LOADING } } : item)));
                        },
                        { signal: controller.signal },
                    );
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: answer || streamed, prompt, status: NODE_STATUS_SUCCESS } } : item)));
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    const runRetryVideoJob = async () => {
                        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                        const videoResult = await requestVideoGeneration(generationConfig, retryPrompt, retryImages, {
                            signal: controller.signal,
                            referenceAudios: context?.referenceAudios || [],
                            referenceVideos: context?.referenceVideos || [],
                            onTaskCreated: (task) => {
                                const stamp = {
                                    id: task.id,
                                    provider: task.provider,
                                    model: task.model,
                                    ...(task.apiKey ? { apiKey: task.apiKey } : {}),
                                    createdAt: Date.now(),
                                };
                                const next = nodesRef.current.map((item) =>
                                    item.id === node.id ? { ...item, metadata: { ...item.metadata, videoTask: stamp } } : item,
                                );
                                nodesRef.current = next;
                                setNodes(next);
                                updateProject(projectId, {
                                    nodes: next,
                                    connections: connectionsRef.current,
                                    chatSessions: chatSessionsRef.current,
                                });
                                void flushCanvasStorePersist({ urgent: true });
                            },
                        });
                        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                        const video = await storeGeneratedVideo(videoResult);
                        const videoSize = fitNodeSize(video.width || node.width, video.height || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                        const meta = videoMetadata(video);
                        const retryVideo: CanvasNodeImage = {
                            id: imageId || node.metadata?.primaryImageId || nanoid(),
                            status: NODE_STATUS_SUCCESS,
                            content: meta.content || "",
                            storageKey: meta.storageKey || "",
                            naturalWidth: meta.naturalWidth || 0,
                            naturalHeight: meta.naturalHeight || 0,
                            bytes: meta.bytes || 0,
                            mimeType: meta.mimeType || "video/mp4",
                        };
                        setNodes((prev) =>
                            prev.map((item) => {
                                if (item.id !== node.id) return item;
                                const makePrimary = !imageId || !item.metadata?.content || item.metadata?.primaryImageId === retryVideo.id;
                                const images = item.metadata?.images?.some((current) => current.id === retryVideo.id)
                                    ? item.metadata.images.map((current) => (current.id === retryVideo.id ? retryVideo : current))
                                    : item.metadata?.images?.length
                                      ? [...item.metadata.images, retryVideo]
                                      : [retryVideo];
                                return {
                                    ...item,
                                    ...(makePrimary
                                        ? {
                                              width: videoSize.width,
                                              height: videoSize.height,
                                              position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 },
                                          }
                                        : {}),
                                    metadata: {
                                        ...item.metadata,
                                        ...(makePrimary ? meta : { status: NODE_STATUS_SUCCESS }),
                                        prompt,
                                        model: generationConfig.model,
                                        size: generationConfig.size,
                                        seconds: generationConfig.videoSeconds,
                                        vquality: generationConfig.vquality,
                                        generateAudio: generationConfig.videoGenerateAudio,
                                        watermark: generationConfig.videoWatermark,
                                        images,
                                        primaryImageId: makePrimary ? retryVideo.id : item.metadata?.primaryImageId,
                                        errorDetails: undefined,
                                        videoTask: undefined,
                                    },
                                };
                            }),
                        );
                        if (videoResult.extraImages?.length) {
                            void spawnExtraImageNodes(node.id, videoResult.extraImages, { prompt, model: generationConfig.model });
                        }
                    };
                    if (isQueuedVideoConfig(generationConfig)) {
                        await enqueueNativeComfyVideoJob(runRetryVideoJob, {
                            targetNodeId: node.id,
                            versionId: imageId,
                            signal: controller.signal,
                        });
                    } else {
                        await runRetryVideoJob();
                    }
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    try {
                        const selfStorageKey = node.metadata?.storageKey;
                        const selfContent = node.metadata?.content;
                        const generatedChildIds = new Set(connectionsRef.current.filter((connection) => connection.fromNodeId === node.id).map((connection) => connection.toNodeId));
                        const referenceAudios = (context?.referenceAudios || []).filter((ref) => ref.id !== node.id && !generatedChildIds.has(ref.id) && ref.storageKey !== selfStorageKey && ref.url !== selfContent);
                        const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, prompt, { signal: controller.signal, referenceAudios }), generationConfig.audioFormat);
                        setNodes((prev) =>
                            prev.map((item) =>
                                item.id === node.id
                                    ? {
                                          ...item,
                                          metadata: {
                                              ...item.metadata,
                                              ...audioMetadata(audio),
                                              prompt,
                                              ...buildAudioGenerationMetadata(generationConfig),
                                              references: generationReferenceUrls({ referenceImages: [], referenceVideos: [], referenceAudios }),
                                              status: NODE_STATUS_SUCCESS,
                                              errorDetails: undefined,
                                          },
                                      }
                                    : item,
                            ),
                        );
                    } catch (error) {
                        if (!isGenerationCanceled(error)) {
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            setNodes((prev) =>
                                prev.map((item) =>
                                    item.id === node.id
                                        ? {
                                              ...item,
                                              metadata: {
                                                  ...item.metadata,
                                                  status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                                  errorDetails: item.metadata?.content ? undefined : errorDetails,
                                              },
                                          }
                                        : item,
                                ),
                            );
                            message.error(errorDetails);
                        }
                    }
                    return;
                }

                const retryItems = useReferenceImages ? await requestEdit(generationConfig, retryPrompt, retryImages, undefined, { signal: controller.signal }) : await requestGeneration(generationConfig, retryPrompt, { signal: controller.signal });
                if (retryItems[0]?.videoUrls?.length) {
                    // The request produced a clip and no image: nothing to fill the image slot
                    // with — mark the round done and spawn the video node instead.
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : item)));
                    void spawnExtraVideoNodes(node.id, retryItems[0].videoUrls, { prompt, model: generationConfig.model });
                    return;
                }
                const image = retryItems[0];
                const uploadedImage = await uploadGeneratedImage(image);
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const retryImage = canvasNodeImageFromUpload(imageId || node.metadata?.primaryImageId || nanoid(), uploadedImage);
                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          generationType: savedImageMetadata.generationType,
                          model: generationConfig.model,
                          size: generationConfig.size,
                          quality: generationConfig.quality,
                          ...(generationConfig.background ? { background: generationConfig.background } : {}),
                          count: savedImageMetadata.count || 1,
                          references: savedImageMetadata.references,
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                setNodes((prev) =>
                    prev.map((item) => {
                        if (item.id !== node.id) return item;
                        const makePrimary = !imageId || !item.metadata?.content;
                        const edge = imageId ? Math.max(item.width, item.height) : 0;
                        const imageSize =
                            imageId && item.metadata?.freeResize
                                ? { width: item.width, height: item.height }
                                : imageId
                                  ? fitNodeSize(uploadedImage.width, uploadedImage.height, edge, edge)
                                  : fitNodeSize(uploadedImage.width, uploadedImage.height, imageConfig.width, imageConfig.height);
                        return {
                            ...item,
                            type: CanvasNodeType.Image,
                            ...(makePrimary
                                ? { width: imageSize.width, height: imageSize.height, ...(imageId ? { position: { x: item.position.x + item.width / 2 - imageSize.width / 2, y: item.position.y + item.height / 2 - imageSize.height / 2 } } : {}) }
                                : {}),
                            metadata: {
                                ...item.metadata,
                                ...(makePrimary ? imageMetadata(uploadedImage) : { status: NODE_STATUS_SUCCESS }),
                                images: item.metadata?.images?.map((current) => (current.id === retryImage.id ? retryImage : current)),
                                primaryImageId: makePrimary ? retryImage.id : item.metadata?.primaryImageId,
                                prompt,
                                ...generationMetadata,
                            },
                        };
                    }),
                );
                if (retryItems.length > 1) {
                    void spawnExtraImageNodes(
                        node.id,
                        retryItems.slice(1).map((item) => item.dataUrl),
                        { prompt, model: generationConfig.model },
                    );
                }
                if (retryItems[0]?.extraVideos?.length) {
                    void spawnExtraVideoNodes(node.id, retryItems[0].extraVideos, { prompt, model: generationConfig.model });
                }
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : errorDetails,
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)),
                                  },
                              }
                            : item,
                    ),
                );
            } finally {
                finishGenerationRequest(node.id, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, isQueuedVideoConfig, message, modal, openConfigDialog, startGenerationRequest, t],
    );

    const deleteBatchImage = useCallback((nodeId: string, imageId: string | string[]) => {
        const removeIds = new Set(Array.isArray(imageId) ? imageId : [imageId]);
        if (!removeIds.size) return;
        const node = nodesRef.current.find((item) => item.id === nodeId);
        const remaining = (node?.metadata?.images || []).filter((image) => !removeIds.has(image.id));
        if (remaining.length <= 1) setExpandedImageNodeIds((current) => new Set([...current].filter((id) => id !== nodeId)));
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const images = (item.metadata?.images || []).filter((image) => !removeIds.has(image.id));
                if (!images.length) {
                    // Also covers single-media nodes that only store content on metadata (no images[]).
                    return {
                        ...item,
                        metadata: {
                            ...item.metadata,
                            images: undefined,
                            count: undefined,
                            primaryImageId: undefined,
                            content: undefined,
                            storageKey: undefined,
                            thumbnailContent: undefined,
                            thumbnailStorageKey: undefined,
                            naturalWidth: undefined,
                            naturalHeight: undefined,
                            bytes: undefined,
                            mimeType: undefined,
                            durationMs: undefined,
                            status: NODE_STATUS_IDLE,
                            errorDetails: undefined,
                        },
                    };
                }
                const currentPrimaryId = item.metadata?.primaryImageId || images[0]?.id;
                const primaryRemoved = !images.some((image) => image.id === currentPrimaryId);
                const nextPrimary = primaryRemoved ? images.find((image) => image.content) || images[0] : images.find((image) => image.id === currentPrimaryId) || images[0];
                if (!primaryRemoved && nextPrimary.id === item.metadata?.primaryImageId) {
                    return { ...item, metadata: { ...item.metadata, images, count: images.length, primaryImageId: nextPrimary.id } };
                }
                const edge = Math.max(item.width, item.height);
                const size =
                    item.metadata?.freeResize || !nextPrimary.naturalWidth || !nextPrimary.naturalHeight
                        ? { width: item.width, height: item.height }
                        : item.type === CanvasNodeType.Video
                          ? fitNodeSize(nextPrimary.naturalWidth, nextPrimary.naturalHeight, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
                          : fitNodeSize(nextPrimary.naturalWidth, nextPrimary.naturalHeight, edge, edge);
                return {
                    ...item,
                    position: { x: item.position.x + item.width / 2 - size.width / 2, y: item.position.y + item.height / 2 - size.height / 2 },
                    ...size,
                    metadata: {
                        ...item.metadata,
                        images,
                        count: images.length,
                        primaryImageId: nextPrimary.id,
                        content: nextPrimary.content || undefined,
                        storageKey: nextPrimary.storageKey || undefined,
                        thumbnailContent: nextPrimary.thumbnailContent || undefined,
                        thumbnailStorageKey: nextPrimary.thumbnailStorageKey || undefined,
                        naturalWidth: nextPrimary.naturalWidth || undefined,
                        naturalHeight: nextPrimary.naturalHeight || undefined,
                        bytes: nextPrimary.bytes || undefined,
                        mimeType: nextPrimary.mimeType || undefined,
                        status: nextPrimary.content ? NODE_STATUS_SUCCESS : nextPrimary.status === NODE_STATUS_ERROR ? NODE_STATUS_ERROR : item.metadata?.status,
                        errorDetails: nextPrimary.errorDetails,
                    },
                };
            }),
        );
    }, []);

    const retryBatchImage = useCallback((node: CanvasNodeData, imageId: string) => void handleRetryNode(node, imageId), [handleRetryNode]);

    const generateImageFromTextNode = useCallback(
        (node: CanvasNodeData) => {
            const prompt = (node.metadata?.content || node.metadata?.prompt || "").trim();
            if (!prompt) {
                message.warning(t("canvas.projectPage.emptyTextImage"));
                return;
            }
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const nodeSize = getNodeSpec(CanvasNodeType.Config);
            const configNode = createCanvasNode(
                CanvasNodeType.Config,
                {
                    x: sourceNode.position.x + sourceNode.width + 96 + nodeSize.width / 2,
                    y: sourceNode.position.y + sourceNode.height / 2,
                },
                {
                    prompt: "",
                    model: effectiveConfig.imageModel || effectiveConfig.model,
                    size: effectiveConfig.size,
                    count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                },
            );
            const connection = { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: configNode.id };
            const nextNodes = nodesRef.current.map((item) => (item.id === sourceNode.id ? { ...item, metadata: { ...item.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS } } : item)).concat(configNode);
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message, t],
    );

    const createChatFromTextNode = useCallback(
        (node: CanvasNodeData) => {
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const context = (sourceNode.metadata?.content || sourceNode.metadata?.prompt || "").trim();
            const chatNode = createCanvasNode(
                CanvasNodeType.Chat,
                {
                    x: sourceNode.position.x + sourceNode.width + 96 + getNodeSpec(CanvasNodeType.Chat).width / 2,
                    y: sourceNode.position.y + sourceNode.height / 2,
                },
                {
                    status: NODE_STATUS_IDLE,
                    messages: [],
                    chatTextEnabled: true,
                    chatImageEnabled: false,
                    model: resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text"),
                    imageModel: resolveModelForCapability(effectiveConfig, effectiveConfig.imageModel, "image"),
                    content: context,
                },
            );
            const connection = { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: chatNode.id };
            const nextNodes = [...nodesRef.current, chatNode];
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([chatNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
        },
        [effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.textModel],
    );

    /**
     * 对话排队（按顺序执行）。
     *
     * 上一轮还在跑（`status === loading`）时用户又发一条 —— 以前是**直接丢掉**（`return ""`），
     * 用户看到自己发出去的消息消失、或以为模型不理人。现在挂进队列：
     * 先把这条消息以「排队中」的样子放进气泡，等当前这轮 `finally` 收尾后自动取一条接着跑。
     */
    const chatSendQueueRef = useRef(new Map<string, { text: string; options: ChatSendOptions; messageId: string }[]>());
    const chatQueueBusyRef = useRef(new Set<string>());
    const drainChatSendQueueRef = useRef<(nodeId: string, attempt?: number) => void>(() => undefined);
    const sendChatMessageRef = useRef<
        ((nodeId: string, text: string, options?: ChatSendOptions, internal?: { queuedMessageId?: string }) => Promise<string>) | null
    >(null);

    /**
     * 取队首接着跑。
     *
     * ⚠️ 不能「节点在跑就直接 return」：`nodesRef` 是在 effect 里跟着 `nodes` 同步的，
     * `finally` 里刚 `setNodes(status: success)` 时 ref 还停在 `loading`，直接返回 =
     * 队列永远卡住（用户看到「排队中」一直不跑）。
     * 所以这里带重试：还在 loading 就过 250ms 再看，最多 60 次（≈15s），
     * 真卡死也只放弃这一轮，不会无限空转。
     */
    const drainChatSendQueue = useCallback((nodeId: string, attempt = 0) => {
        if (chatQueueBusyRef.current.has(nodeId)) return;
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node) {
            // 节点被删了：这条队列作废。
            chatSendQueueRef.current.delete(nodeId);
            return;
        }
        if (node.metadata?.status === NODE_STATUS_LOADING) {
            if (attempt >= 60) return;
            /**
             * 🔴 必须把 `attempt + 1` 传下去。以前这里只传 `nodeId`，`attempt` 每次都重新从 0 起算，
             * 「最多 60 次」这条上限从来没生效过 —— 节点真卡住时会 250ms 一次永远空转。
             */
            window.setTimeout(() => drainChatSendQueueRef.current(nodeId, attempt + 1), 250);
            return;
        }
        const queue = chatSendQueueRef.current.get(nodeId);
        if (!queue?.length) {
            chatSendQueueRef.current.delete(nodeId);
            return;
        }
        const next = queue.shift();
        if (!queue.length) chatSendQueueRef.current.delete(nodeId);
        if (!next) return;
        chatQueueBusyRef.current.add(nodeId);
        void Promise.resolve(sendChatMessageRef.current?.(nodeId, next.text, next.options, { queuedMessageId: next.messageId }))
            .catch(() => "")
            .finally(() => {
                chatQueueBusyRef.current.delete(nodeId);
                /**
                 * 兜底：这条要是**根本没跑起来**（模型配置没就绪 → `openConfigDialog` 后早退、
                 * 节点中途被删），气泡会永远停在「排队中」，用户以为它还在等。
                 * 这里把它从「排队中」翻成一条错误提示，别让人干等。
                 */
                const latest = nodesRef.current.find((item) => item.id === nodeId);
                const stuck = latest?.metadata?.messages?.some((message) => message.id === next.messageId && message.queued);
                if (latest && stuck) {
                    setNodes((prev) =>
                        prev.map((node) => {
                            if (node.id !== nodeId) return node;
                            const messages = (node.metadata?.messages || []).map((message) => {
                                if (message.id !== next.messageId || !message.queued) return message;
                                return { ...message, queued: false, role: "error" as const, text: `${message.text}\n\n${t("canvas.chat.queueSkipped")}` };
                            });
                            return { ...node, metadata: { ...node.metadata, messages } };
                        }),
                    );
                }
                // 这一条可能压根没跑起来（配置没就绪 / 节点中途被删），继续排下一条。
                window.setTimeout(() => drainChatSendQueueRef.current(nodeId), 0);
            });
    }, [t]);
    drainChatSendQueueRef.current = drainChatSendQueue;

    const sendChatMessage = useCallback(
        /**
         * 返回值 = 这次对话的**回复正文**（拿不到就是空串）。
         * 「反推视频」这类编排要拿它去建文本节点，所以不能只靠 `metadata.messages` 回读 ——
         * 状态更新是异步的，`await` 回来时 `nodesRef` 未必已经有那条 assistant 消息。
         */
        async (
            nodeId: string,
            text: string,
            options: ChatSendOptions = { text: true, image: false },
            internal?: { queuedMessageId?: string },
        ): Promise<string> => {
            const { text: runText, image: runImage, linkedMedia = [] } = options;
            if (!runText && !runImage) return "";

            const sourceNode = nodesRef.current.find((item) => item.id === nodeId);
            if (!sourceNode || sourceNode.type !== CanvasNodeType.Chat) return "";
            if (sourceNode.metadata?.status === NODE_STATUS_LOADING) {
                /**
                 * 这一轮还在跑 → **排队**，不丢。
                 * 入队时就把这条消息挂进气泡（带 `queued`），用户能看见「已收下、等着执行」；
                 * 真正轮到它时 `queuedMessageId` 会把它复用成当前这轮的用户消息。
                 */
                const queuedText = text.trim();
                if (!internal?.queuedMessageId && queuedText) {
                    const messageId = nanoid();
                    const queue = chatSendQueueRef.current.get(nodeId) || [];
                    queue.push({ text: queuedText, options, messageId });
                    chatSendQueueRef.current.set(nodeId, queue);
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId
                                ? {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          messages: [...(node.metadata?.messages || []), { id: messageId, role: "user" as const, text: queuedText, queued: true }],
                                      },
                                  }
                                : node,
                        ),
                    );
                }
                return "";
            }

            const linkedContext = await hydrateNodeGenerationContext(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, ""));
            const linkedText = linkedContext.prompt.trim() || (sourceNode.metadata?.content || "").trim();
            const typedText = text.trim();
            // Media pinned in the composer (the "linked images" chips) that may not be wired as a connection
            // or spelled out in the prompt — these must still reach image generation, e.g. Seedream reference images.
            const composerLinkedImages = linkedMedia.length ? await resolveCanvasReferenceImages(linkedMedia, nodesRef.current) : [];
            const hasLinkedMedia = (linkedContext.imageCount || 0) > 0 || (linkedContext.videoCount || 0) > 0 || composerLinkedImages.length > 0;
            const userText = typedText || linkedText || (hasLinkedMedia ? t("canvas.chat.defaultMediaPrompt") : "");
            if (!userText) return "";

            const queuedMessageId = internal?.queuedMessageId;
            const assistantId = nanoid();
            const assistantMessage: CanvasAssistantMessage = { id: assistantId, role: "assistant", text: "" };
            const previousMessages = sourceNode.metadata?.messages || [];
            /** 排队那条消息入队时就挂进气泡了：这里复用并把标记清掉，别再加一条重复的用户消息。 */
            const reuseQueued = Boolean(queuedMessageId) && previousMessages.some((message) => message.id === queuedMessageId);
            /** 复用的那条不再进 history —— 否则本轮正文会以「历史 + 当前」出现两遍。 */
            const historySource = reuseQueued ? previousMessages.filter((message) => message.id !== queuedMessageId) : previousMessages;
            const userMessage: CanvasAssistantMessage = { id: nanoid(), role: "user", text: userText };
            const nextMessages = reuseQueued
                ? [...previousMessages.map((message) => (message.id === queuedMessageId ? { ...message, text: userText, queued: false } : message)), assistantMessage]
                : [...previousMessages, userMessage, assistantMessage];

            const rollbackMessages = () => {
                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id !== nodeId) return node;
                        return { ...node, metadata: { ...node.metadata, messages: previousMessages, status: NODE_STATUS_IDLE, errorDetails: undefined } };
                    }),
                );
            };

            setNodes((prev) =>
                prev.map((node) =>
                    node.id === nodeId
                        ? {
                              ...node,
                              metadata: {
                                  ...node.metadata,
                                  messages: nextMessages,
                                  chatTextEnabled: runText,
                                  chatImageEnabled: runImage,
                                  status: NODE_STATUS_LOADING,
                                  errorDetails: undefined,
                              },
                          }
                        : node,
                ),
            );

            const textNode = { ...sourceNode, metadata: { ...sourceNode.metadata, generationMode: "text" as const } };
            const imageModel = resolveModelForCapability(effectiveConfig, sourceNode.metadata?.imageModel, "image");
            const imageNode = { ...sourceNode, metadata: { ...sourceNode.metadata, model: imageModel, generationMode: "image" as const } };
            const textConfig = runText ? buildGenerationConfig(effectiveConfig, textNode, "text") : null;
            const imageConfig = runImage ? buildGenerationConfig(effectiveConfig, imageNode, "image") : null;

            if (runText && textConfig && !isAiConfigReady(textConfig, textConfig.model)) {
                openConfigDialog(true);
                rollbackMessages();
                return "";
            }
            if (runImage && imageConfig && !isAiConfigReady(imageConfig, imageConfig.model)) {
                openConfigDialog(true);
                rollbackMessages();
                return "";
            }

            const controller = new AbortController();
            setRunningNodeId(nodeId);
            startGenerationRequest(nodeId, nodeId, nodeId, controller);

            /**
             * 「Agent 写词 + 出图」：对话与生图都开、且节点上开了这个开关时，两路从并行改成串行 ——
             * 先跑 agent / 文本模型，把它的产物当作生图提示词。默认关闭，行为与以前完全一致。
             */
            const imageUsesAgentPrompt = runText && runImage && Boolean(sourceNode.metadata?.chatImageUseAgentPrompt);
            /**
             * agent 在这次发送里真正写到画布上的提示词（update_node_prompt 的正文 / 新建文本节点的正文）。
             * 它比 agent 回复的「汇报」更接近要出图的那段词，所以优先用它。
             */
            let agentWrittenPrompt = "";

            const updateAssistantMessage = (patch: Partial<CanvasAssistantMessage>) => {
                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id !== nodeId) return node;
                        const messages = (node.metadata?.messages || []).map((message) => {
                            if (message.id !== assistantId) return message;
                            const next = { ...message };
                            if (patch.text !== undefined) next.text = patch.text;
                            if (patch.images !== undefined) next.images = patch.images;
                            if (patch.role !== undefined) next.role = patch.role;
                            return next;
                        });
                        return { ...node, metadata: { ...node.metadata, messages, status: NODE_STATUS_LOADING } };
                    }),
                );
            };

            const runTextTask = async () => {
                const historyMessages: AiTextMessage[] = historySource.filter((message) => message.role === "user" || message.role === "assistant").map((message) => ({ role: message.role as "user" | "assistant", content: message.text }));

                const mentionRefs = buildNodeMentionReferences(sourceNode, nodesRef.current, connectionsRef.current).filter((reference) => reference.active);
                // 最长别名优先：`@图片10` 只命中图片10，不会误带图片1。
                const mentionedRefs = collectMentionedReferences(userText, mentionRefs);
                const mentionedImages = mentionedRefs.filter((reference) => reference.kind === "image");
                const mentionedVideos = mentionedRefs.filter((reference) => reference.kind === "video");
                const linkedImages = linkedContext.referenceImages || [];
                const linkedVideos = linkedContext.referenceVideos || [];
                const resolvedMentionImages = mentionedImages.length ? await resolveCanvasReferenceImages(mentionedImages, nodesRef.current) : [];
                const hasExplicitMediaMention = mentionedImages.length > 0 || mentionedVideos.length > 0;

                const videoSources = [
                    ...(hasExplicitMediaMention
                        ? []
                        : linkedVideos.map((video) => ({ id: video.id, title: video.name || video.id, url: video.url, storageKey: video.storageKey }))),
                    ...mentionedVideos
                        .map((reference) => {
                            const videoNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                            const content = String(videoNode?.metadata?.content || "").trim();
                            const storageKey = String(videoNode?.metadata?.storageKey || "").trim();
                            return content || storageKey
                                ? { id: reference.nodeId, title: reference.title, url: content, storageKey: storageKey || undefined }
                                : null;
                        })
                        .filter((item): item is NonNullable<typeof item> => Boolean(item)),
                ];
                const uniqueVideos = Array.from(new Map(videoSources.map((item) => [item.id, item])).values());
                const playableVideos = (
                    await Promise.all(
                        uniqueVideos.map(async (video) => {
                            const playUrl = await resolvePlayableVideoUrl({ url: video.url, storageKey: video.storageKey });
                            return playUrl ? { ...video, playUrl } : null;
                        }),
                    )
                ).filter((item): item is (typeof uniqueVideos)[number] & { playUrl: string } => Boolean(item));
                const nativeChatVideo = modelSupportsNativeChatVideo(textConfig);
                const videoParts: Extract<AiTextContentPart, { type: "video_url" }>[] = [];
                // 反推 / 看片：优先传完整视频（内联 data:video 或可拉取 https），不要一上来就抽帧。
                // 抽帧会丢掉运镜、时长、音频与连续动作，只适合整段实在传不上去时的兜底。
                if (nativeChatVideo && playableVideos.length) {
                    for (const video of playableVideos) {
                        try {
                            const attachmentUrl = await resolveChatVideoAttachmentUrl(video.playUrl, controller.signal);
                            if (attachmentUrl) videoParts.push({ type: "video_url", video_url: { url: attachmentUrl } });
                            } catch {
                            // 单个视频失败不拖垮整次对话；下面在「整段一个都没挂上」时再抽帧兜底。
                        }
                    }
                }
                // 反推要完整时间轴：只要挂上了任意一段原片，就不再抽帧干扰模型。
                // 模型不支持原生视频、或全部原片都传失败时，才退回多帧画面。
                const shouldSampleFrames = playableVideos.length > 0 && videoParts.length === 0;
                const videoFrames: ReferenceImage[] = shouldSampleFrames
                    ? (
                            await Promise.all(
                              playableVideos.map(async (video) => {
                                  const frames = await captureVideoFramesDataUrls(video.playUrl, CHAT_VIDEO_UNDERSTANDING_FRAME_RATIOS);
                                  return frames.map(
                                      (frame, index) =>
                                          ({
                                              id: `video-frame:${video.id}:${index}`,
                                              name: `${video.title || video.id}-frame-${index + 1}.jpg`,
                                        type: "image/jpeg",
                                        dataUrl: frame,
                                          }) satisfies ReferenceImage,
                                  );
                                }),
                            )
                      ).flat()
                    : [];

                /**
                 * 去重键：同一张图会从两条路同时进来 ——
                 *  ① 连线：`readReferenceImage` 给的 `id` 是**裸 nodeId**；
                 *  ② `@图片N` 的 mention 解析：`resolveCanvasReferenceImages` 给的 `id` 是 `canvas:nodeId`。
                 * 两个 id 前缀不同，直接拿 `id` 当键就会让同一张图被发**两遍**（白烧 token，
                 * 模型还会以为给了两张参考图 —— 反推 02/03 现在正是「参考图连线 + 文案里点名 @图片1」同时成立，
                 * 一定会撞上）。所以先剥掉 `canvas:` 前缀再比，都没有 id 才退化成比 dataUrl。
                 */
                const referenceImageKey = (image: ReferenceImage) => String(image.id || "").replace(/^canvas:/, "") || image.dataUrl;
                // 正文点名了 @图片N：只发这些图，不要把其余连线图一起塞给模型（否则会改错/一次带多张）。
                const outboundImages = mentionedImages.length ? resolvedMentionImages : linkedImages;
                // 出站只留 http(s) / data:image…;base64,——空串、blob: 会被中转打成 Unsupported image_url format。
                const referenceImages = Array.from(
                    new Map(
                        [...outboundImages, ...videoFrames]
                            .filter((image) => isApiSafeChatImageUrl(image?.dataUrl))
                            .map((image) => [referenceImageKey(image), image]),
                    ).values(),
                );

                const videoTitles = uniqueVideos.map((item) => item.title).join("、");
                const videoNote = uniqueVideos.length
                    ? `\n\n${
                          videoParts.length
                              ? t("canvas.chat.linkedVideoNativeNote", { count: videoParts.length, titles: videoTitles })
                              : videoFrames.length
                                ? t("canvas.chat.linkedVideoNote", { count: videoFrames.length, titles: videoTitles })
                                : t("canvas.chat.linkedVideoUnreadableNote", { titles: videoTitles })
                      }`
                    : "";
                const promptText = `${userText}${videoNote}`;
                const mediaParts: AiTextContentPart[] = [...referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } })), ...videoParts];
                const userContent: AiTextMessage["content"] = mediaParts.length ? [{ type: "text" as const, text: promptText }, ...mediaParts] : promptText;

                const requestMessages: AiTextMessage[] = [
                    ...(typedText && linkedText && typedText !== linkedText ? [{ role: "system" as const, content: `${t("canvas.chat.contextLabel")}:\n${linkedText}` }] : []),
                    ...historyMessages,
                    { role: "user", content: userContent },
                ];
                /**
                 * Agent：绑定了 agent 的 Chat 节点不再只是「聊天」，而是一次发送就把整套技能跑完。
                 *  - 提示词：agent 的人设（含自主执行纪律）+ 技能说明，都放在 system 里；
                 *  - 技能：节点自己勾的 **∪** agent 自带的（并集，不会把用户勾的吞掉）；
                 *  - 轮数：agent 自己的 maxToolRounds（普通对话仍是默认 6 轮），多步任务才跑得完。
                 */
                const usingCursorAgent = isCursorAgentModel(textConfig?.model);
                const agent = resolveCanvasAgent(sourceNode.metadata?.agentId, useCanvasAgentsStore.getState().agents);
                const nodeSkillIds = resolveChatSkillIds(sourceNode.metadata?.chatSkillIds);
                const skillIds = agent ? Array.from(new Set([...nodeSkillIds, ...agent.skillIds])) : nodeSkillIds;
                // Cursor Agent 与普通对话共用画布技能；Cursor 侧经 SDK customTools + SSE 回传执行。
                const skillTools = resolveChatSkillTools(skillIds);
                const skillsHint = chatSkillsSystemHint(skillIds);
                const agentHint = agent ? buildCanvasAgentSystemPrompt(agent) : "";
                const messagesWithSkills: AiTextMessage[] = [...(agentHint ? [{ role: "system" as const, content: agentHint }] : []), ...(skillsHint ? [{ role: "system" as const, content: skillsHint }] : []), ...requestMessages];
                const hasCanvasGenTools = skillTools.some((tool) =>
                    /^(create_image_nodes?|create_video_nodes?|create_video_merge_node|generate_nodes?)$/.test(tool.function.name),
                );
                const toolRoundBudget = Math.max(agent?.maxToolRounds ?? 6, hasCanvasGenTools ? 12 : 6);
                /**
                 * 对话画布三列排布：
                 * ① 角色/场景/道具资产图；② 镜头关键帧；③ 对应镜头视频（有关键帧时贴在同号关键帧右侧）。
                 */
                const placeChatGenNode = (input: {
                    media: "image" | "video";
                    assetRole?: string;
                    imageKind?: string;
                    shotNo?: number;
                    title?: string;
                    prompt?: string;
                    size?: { width: number; height: number };
                }) => {
                    const chat = nodesRef.current.find((item) => item.id === nodeId) || sourceNode;
                    const placement = resolveChatCanvasPlacement({
                        media: input.media,
                        assetRole: input.assetRole,
                        imageKind: input.imageKind,
                        shotNo: input.shotNo,
                        title: input.title,
                        prompt: input.prompt,
                    });
                    const spec = getNodeSpec(input.media === "video" ? CanvasNodeType.Video : CanvasNodeType.Image);
                    const slot = findChatCanvasLayoutSlot({
                        chatNode: chat,
                        media: input.media,
                        size: input.size || { width: spec.width, height: spec.height },
                        placement,
                        nodes: nodesRef.current,
                        occupied: collectCanvasOccupied(nodesRef.current),
                        gap: CANVAS_FREE_SPACE_GAP,
                    });
                    return { slot, placement };
                };
                /**
                 * 本轮对话的「生成闸门」：同一个 node_id 只允许真正跑一次。
                 * 模型经常对同一个资产既调 generate_nodes 又调 generate_node（或在 items 里重复列同一个 node_id），
                 * 放开并发就是「一张图被改 2～3 次」——用户只提了一句修改，画布上却生成多张。
                 */
                const chatGenerationRuns = new Map<string, { prompt: string; run: Promise<ChatSkillGenerateResult> }>();
                const answer = await requestImageQuestion(textConfig!, messagesWithSkills, (streamed) => updateAssistantMessage({ text: streamed }), {
                    signal: controller.signal,
                    ...(usingCursorAgent
                        ? {
                              cursorAgentId: sourceNode.metadata?.cursorAgentId,
                              onCursorAgentId: (cursorAgentId) => {
                                  setNodes((prev) => {
                                      const next = prev.map((node) =>
                                          node.id === nodeId ? { ...node, metadata: { ...node.metadata, cursorAgentId } } : node,
                                      );
                                      nodesRef.current = next;
                                      return next;
                                  });
                              },
                          }
                        : {}),
                    ...(skillTools.length ? { maxToolRounds: toolRoundBudget } : agent ? { maxToolRounds: agent.maxToolRounds } : {}),
                    ...(skillTools.length
                        ? {
                              tools: skillTools,
                              executeTool: (name, args) =>
                                  executeChatSkillTool(name, args, {
                                      chatNodeId: nodeId,
                                      nodes: nodesRef.current,
                                      connections: connectionsRef.current,
                                      userMessage: userText,
                                      updateNodeMetadata: (targetId, patch) => {
                                          // 记住 agent 写过的提示词，「写词出图」开关用它当生图提示词。
                                          const written = typeof patch.prompt === "string" ? patch.prompt.trim() : "";
                                          if (written) agentWrittenPrompt = written;
                                          setNodes((prev) => {
                                              const next = prev.map((node) => (node.id === targetId ? applyNodeConfigPatch(node, patch) : node));
                                              nodesRef.current = next;
                                              return next;
                                          });
                                      },
                                      selectNode: (targetId) => {
                                          setSelectedNodeIds(new Set([targetId]));
                                          setDialogNodeId(targetId);
                                      },
                                      /**
                                       * 对话窗口不落文本节点：普通回复留在气泡里。
                                       * 这里**不能**用上面的 `createNode`：它只 setNodes 不同步 nodesRef，
                                       * 同一轮里紧接着的 connect_nodes 会找不到刚建的节点。
                                       */
                                      createImageNode: ({ title, prompt, size, model, assetRole, imageKind, shotNo, referenceNodeIds }) => {
                                          const written = (prompt || "").trim();
                                          if (!written) return null;
                                          agentWrittenPrompt = written;
                                          const chat = nodesRef.current.find((item) => item.id === nodeId) || sourceNode;
                                          /**
                                           * 模型优先级：齿轮配置 → 工具参数里**合法的生图模型** → 偏好。
                                           * 对话模型常把顶部「对话模型」名塞进 model，绝不能盖过齿轮/偏好里的生图模型。
                                           */
                                          const gearImageModel = String(chat.metadata?.chatCanvasImageModel || "").trim();
                                          const argImageModel = String(model || "").trim();
                                          const validArgImageModel = argImageModel && selectableModelsByCapability(effectiveConfig, "image").includes(argImageModel) ? argImageModel : "";
                                          const stampModel =
                                              gearImageModel || validArgImageModel || resolveModelForCapability(effectiveConfig, undefined, "image");
                                          /** 角色 9:16、场景/道具 16:9；其它才跟齿轮 / 参数。 */
                                          const assetKind = resolveChatCanvasImageAssetKind({ assetRole, title, prompt: written });
                                          const stampSize = resolveChatCanvasImageSizeForAsset(assetKind, chat.metadata, size);
                                          const stampQuality = String(chat.metadata?.chatCanvasImageQuality || "").trim() || "high";
                                          const stampStyleTemplateId = String(chat.metadata?.chatCanvasStyleTemplateId || "").trim();
                                          const { slot, placement } = placeChatGenNode({
                                              media: "image",
                                              assetRole,
                                              imageKind,
                                              shotNo,
                                              title,
                                              prompt: written,
                                          });
                                          const created = {
                                              ...applyNodeConfigPatch(
                                                  createCanvasNode(
                                                      CanvasNodeType.Image,
                                                      slot,
                                                      {
                                                          prompt: written,
                                                          composerContent: written,
                                                          promptSyncAt: Date.now(),
                                                          status: NODE_STATUS_IDLE,
                                                          chatLayoutColumn: placement.column,
                                                          ...(placement.shotNo ? { chatShotNo: placement.shotNo } : {}),
                                                          ...(stampQuality ? { quality: stampQuality } : {}),
                                                          ...(stampModel ? { model: stampModel } : {}),
                                                          ...(stampStyleTemplateId ? { styleTemplateId: stampStyleTemplateId } : {}),
                                                      },
                                                  ),
                                                  { size: stampSize },
                                              ),
                                              ...(title ? { title } : {}),
                                          };
                                          nodesRef.current = [...nodesRef.current, created];
                                          setNodes(nodesRef.current);
                                          const linkIds = [...(referenceNodeIds || []), nodeId];
                                          for (const fromId of linkIds) {
                                              const pairs = resolveConnectionPairs(fromId, created.id, nodesRef.current, "source");
                                              if (!pairs.length) continue;
                                              const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                                              const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
                                              if (!additions.length) continue;
                                              connectionsRef.current = [...connectionsRef.current, ...additions];
                                          }
                                          setConnections(connectionsRef.current);
                                          return created.id;
                                      },
                                      createVideoNode: ({ title, prompt, model, seconds, shotNo, referenceNodeIds }) => {
                                          const written = (prompt || "").trim();
                                          if (!written) return null;
                                          agentWrittenPrompt = written;
                                          const chat = nodesRef.current.find((item) => item.id === nodeId) || sourceNode;
                                          /** 同生图：齿轮优先；工具参数仅在其为合法视频模型时才采纳，避免对话模型名污染。 */
                                          const gearVideoModel = String(chat.metadata?.chatCanvasVideoModel || "").trim();
                                          const argVideoModel = String(model || "").trim();
                                          const validArgVideoModel = argVideoModel && selectableModelsByCapability(effectiveConfig, "video").includes(argVideoModel) ? argVideoModel : "";
                                          const stampModel =
                                              gearVideoModel || validArgVideoModel || resolveModelForCapability(effectiveConfig, undefined, "video");
                                          /** 视频画幅 / 分辨率只跟齿轮配置（含默认），不吃工具参数里的 size/vquality。 */
                                          const stampSize = resolveChatCanvasVideoSize(chat.metadata);
                                          const stampStyleTemplateId = String(chat.metadata?.chatCanvasStyleTemplateId || "").trim();
                                          const rawVquality = resolveChatCanvasVideoVquality(chat.metadata, stampModel);
                                          // 分辨率按当前模型白名单吸附（H3 → 768p横/竖；其它族保留 720/480…）。
                                          const videoChoiceConfig = { ...effectiveConfig, model: stampModel };
                                          const resolutionChoices = videoResolutionChoicesFor(videoChoiceConfig);
                                          const sizeChoices = videoSizeChoicesFor(videoChoiceConfig);
                                          const resolvedSize = sizeChoices.some((item) => item.value === stampSize)
                                              ? stampSize
                                              : sizeChoices.find((item) => item.value === CHAT_CANVAS_DEFAULT_VIDEO_SIZE)?.value ||
                                                sizeChoices[0]?.value ||
                                                stampSize;
                                          let stampVquality = rawVquality;
                                          if (!resolutionChoices.some((item) => item.value === stampVquality)) {
                                              const normalized = normalizeAutodlH3Resolution(rawVquality, stampModel, resolvedSize);
                                              stampVquality = resolutionChoices.some((item) => item.value === normalized)
                                                  ? normalized
                                                  : resolutionChoices.find((item) => /768p横|^720$|^720p$/i.test(item.value))?.value ||
                                                    resolutionChoices[0]?.value ||
                                                    rawVquality;
                                          }
                                          const { slot, placement } = placeChatGenNode({
                                              media: "video",
                                              shotNo,
                                              title,
                                              prompt: written,
                                          });
                                          const created = {
                                              ...applyNodeConfigPatch(
                                                  createCanvasNode(
                                                      CanvasNodeType.Video,
                                                      slot,
                                                      {
                                                          prompt: written,
                                                          composerContent: written,
                                                          promptSyncAt: Date.now(),
                                                          status: NODE_STATUS_IDLE,
                                                          chatLayoutColumn: placement.column,
                                                          ...(placement.shotNo ? { chatShotNo: placement.shotNo } : {}),
                                                          ...(stampModel ? { model: stampModel } : {}),
                                                          ...(seconds ? { seconds } : {}),
                                                          ...(stampVquality ? { vquality: stampVquality } : {}),
                                                          ...(stampStyleTemplateId ? { styleTemplateId: stampStyleTemplateId } : {}),
                                                      },
                                                  ),
                                                  { size: resolvedSize },
                                              ),
                                              ...(title ? { title } : {}),
                                          };
                                          nodesRef.current = [...nodesRef.current, created];
                                          setNodes(nodesRef.current);
                                          const linkIds = [...(referenceNodeIds || []), nodeId];
                                          for (const fromId of linkIds) {
                                              const pairs = resolveConnectionPairs(fromId, created.id, nodesRef.current, "source");
                                              if (!pairs.length) continue;
                                              const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                                              const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
                                              if (!additions.length) continue;
                                              connectionsRef.current = [...connectionsRef.current, ...additions];
                                          }
                                          setConnections(connectionsRef.current);
                                          return created.id;
                                      },
                                      createVideoMergeNode: ({ title, videoNodeIds }) => {
                                          const chat = nodesRef.current.find((item) => item.id === nodeId) || sourceNode;
                                          const relatedIds = new Set<string>([nodeId]);
                                          for (const conn of connectionsRef.current) {
                                              if (conn.fromNodeId === nodeId) relatedIds.add(conn.toNodeId);
                                              if (conn.toNodeId === nodeId) relatedIds.add(conn.fromNodeId);
                                          }
                                          const isShotVideo = (node: (typeof nodesRef.current)[number]) =>
                                              node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Mochiani;
                                          const requested = (videoNodeIds || []).map((id) => String(id || "").trim()).filter(Boolean);
                                          let clipSources = requested
                                              .map((id) => nodesRef.current.find((item) => item.id === id))
                                              .filter((item): item is NonNullable<typeof item> => Boolean(item && isShotVideo(item)));
                                          if (!clipSources.length) {
                                              clipSources = nodesRef.current
                                                  .filter((item) => isShotVideo(item) && (relatedIds.has(item.id) || Number(item.metadata?.chatShotNo) > 0))
                                                  .sort((left, right) => {
                                                      const leftShot = Number(left.metadata?.chatShotNo) || 0;
                                                      const rightShot = Number(right.metadata?.chatShotNo) || 0;
                                                      if (leftShot !== rightShot) return leftShot - rightShot;
                                                      if (left.position.y !== right.position.y) return left.position.y - right.position.y;
                                                      return left.position.x - right.position.x;
                                                  });
                                          }
                                          // 去重并保序
                                          const seen = new Set<string>();
                                          clipSources = clipSources.filter((item) => {
                                              if (seen.has(item.id)) return false;
                                              seen.add(item.id);
                                              return true;
                                          });
                                          const mergeSpec = NODE_DEFAULT_SIZE[CanvasNodeType.VideoMerge];
                                          const anchors = clipSources.length ? clipSources : [chat];
                                          const rightmost = Math.max(...anchors.map((item) => item.position.x + item.width));
                                          const top = Math.min(...anchors.map((item) => item.position.y));
                                          const bottom = Math.max(...anchors.map((item) => item.position.y + item.height));
                                          const clips = clipSources.map((item) => {
                                              const fromNode = videoMergeClipFromNode(item);
                                              if (fromNode) return fromNode;
                                              return {
                                                  nodeId: item.id,
                                                  kind: "video" as const,
                                                  title: item.title || item.id,
                                                  durationSec: undefined,
                                                  inSec: 0,
                                                  outSec: Number(item.metadata?.seconds) || 5,
                                                  autoDuration: true,
                                              };
                                          });
                                          const created = {
                                              ...createCanvasNode(
                                                  CanvasNodeType.VideoMerge,
                                                  {
                                                      x: rightmost + CANVAS_FREE_SPACE_GAP,
                                                      y: top + (bottom - top - mergeSpec.height) / 2,
                                                  },
                                                  {
                                                      status: NODE_STATUS_IDLE,
                                                      videoMergeClips: clips,
                                                  },
                                              ),
                                              title: title || t("canvas.scriptNode.pipelineMergeTitle", { count: Math.max(1, clipSources.length) }),
                                              width: mergeSpec.width,
                                              height: mergeSpec.height,
                                          };
                                          nodesRef.current = [...nodesRef.current, created];
                                          setNodes(nodesRef.current);
                                          const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                                          const additions = clipSources
                                              .map((item) => ({ id: nanoid(), fromNodeId: item.id, toNodeId: created.id }))
                                              .filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`));
                                          // 也把合并节点挂回对话，方便后续 @ / 关联。
                                          if (!existing.has(`${created.id}->${nodeId}`)) {
                                              additions.push({ id: nanoid(), fromNodeId: created.id, toNodeId: nodeId });
                                          }
                                          if (additions.length) {
                                              connectionsRef.current = [...connectionsRef.current, ...additions];
                                              setConnections(connectionsRef.current);
                                          }
                                          return { nodeId: created.id, clipNodeIds: clipSources.map((item) => item.id) };
                                      },
                                      generateNode: async ({ nodeId: targetId, mode, prompt }) => {
                                          const latest = nodesRef.current.find((item) => item.id === targetId);
                                          if (!latest) {
                                              return { ok: false, node_id: targetId, status: "idle", error: t("canvas.chat.skillsNodeNotFound", { id: targetId }) };
                                          }
                                          const resolvedMode = mode || (latest.type === CanvasNodeType.Video ? "video" : "image");
                                          const nextPrompt = (prompt || latest.metadata?.composerContent || latest.metadata?.prompt || "").trim();
                                          if (!nextPrompt) {
                                              return { ok: false, node_id: targetId, status: String(latest.metadata?.status || "idle"), error: t("canvas.chat.skillsEmptyPrompt") };
                                          }
                                          /**
                                           * 同一轮对话里同一个节点只真跑一次：
                                           *  - 提示词没变 → 直接复用本轮已经跑出来的结果，绝不发第二次请求；
                                           *  - 确实换了词 → 等上一跑收尾后再跑这一次（串行，不并发）。
                                           * 模型经常对同一个资产既调 generate_nodes 又调 generate_node，
                                           * 放开并发就是「一张图被改 2～3 次」。
                                           */
                                          const priorRun = chatGenerationRuns.get(targetId);
                                          if (priorRun && priorRun.prompt === nextPrompt) return priorRun.run;
                                          if (priorRun) await priorRun.run.catch(() => undefined);
                                          let settleRun: (value: ChatSkillGenerateResult) => void = () => undefined;
                                          const run = new Promise<ChatSkillGenerateResult>((resolve) => {
                                              settleRun = resolve;
                                          });
                                          chatGenerationRuns.set(targetId, { prompt: nextPrompt, run });
                                          try {
                                              await generateNodeRef.current?.(targetId, resolvedMode, nextPrompt);
                                          } catch (error) {
                                              const failed = nodesRef.current.find((item) => item.id === targetId);
                                              const failedResult: ChatSkillGenerateResult = {
                                                  ok: false,
                                                  node_id: targetId,
                                                  type: failed?.type || latest.type,
                                                  title: failed?.title || latest.title,
                                                  status: String(failed?.metadata?.status || "error"),
                                                  hasMedia: Boolean(failed?.metadata?.content || failed?.metadata?.storageKey),
                                                  error: error instanceof Error ? error.message : String(error),
                                                  promptPreview: nextPrompt.slice(0, 240),
                                              };
                                              settleRun(failedResult);
                                              return failedResult;
                                          }
                                          const done = nodesRef.current.find((item) => item.id === targetId) || latest;
                                          const status = String(done.metadata?.status || "idle");
                                          const mediaUrl = String(done.metadata?.content || "").trim();
                                          const hasMedia = Boolean(mediaUrl || done.metadata?.storageKey);
                                          const errorDetails = String(done.metadata?.errorDetails || "").trim();
                                          const ok = status === "success" && hasMedia;
                                          /**
                                           * 成片回填对话气泡：用户不用切到画布也能看到结果，并点图继续改。
                                           * 同时把成片节点连回对话（成片 → Chat），下一轮 @/链接媒体才能带上它。
                                           */
                                          if (ok && hasMedia) {
                                              const pairs = resolveConnectionPairs(targetId, nodeId, nodesRef.current, "source");
                                              if (pairs.length) {
                                                  const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                                                  const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
                                                  if (additions.length) {
                                                      connectionsRef.current = [...connectionsRef.current, ...additions];
                                                      setConnections(connectionsRef.current);
                                                  }
                                              }
                                              const kind = done.type === CanvasNodeType.Video || resolvedMode === "video" ? ("video" as const) : ("image" as const);
                                              const chatImage: CanvasAssistantImage = {
                                                  id: `${assistantId}-${targetId}-${Date.now()}`,
                                                  dataUrl: mediaUrl,
                                                  storageKey: done.metadata?.storageKey,
                                                  prompt: nextPrompt,
                                                  kind,
                                                  sourceNodeId: targetId,
                                                  thumbnailUrl: String(done.metadata?.thumbnailContent || "").trim() || undefined,
                                              };
                                              setNodes((prev) => {
                                                  const next = prev.map((item) => {
                                                      if (item.id !== nodeId) return item;
                                                      const messages = (item.metadata?.messages || []).map((message) => {
                                                          if (message.id !== assistantId) return message;
                                                          const images = [...(message.images || []).filter((image) => image.sourceNodeId !== targetId), chatImage];
                                                          return { ...message, images };
                                                      });
                                                      return { ...item, metadata: { ...item.metadata, messages } };
                                                  });
                                                  nodesRef.current = next;
                                                  return next;
                                              });
                                          }
                                          const doneResult: ChatSkillGenerateResult = {
                                              ok,
                                              node_id: targetId,
                                              type: done.type,
                                              title: done.title,
                                              status,
                                              hasMedia,
                                              mediaUrl: mediaUrl ? mediaUrl.slice(0, 240) : "",
                                              thumbnailUrl: String(done.metadata?.thumbnailContent || "").slice(0, 240),
                                              embeddedInChat: ok && hasMedia,
                                              error: status === "error" ? errorDetails || t("canvas.projectPage.generationFailed") : undefined,
                                              promptPreview: nextPrompt.slice(0, 240),
                                          };
                                          settleRun(doneResult);
                                          return doneResult;
                                      },
                                      connectNodes: (fromNodeId, toNodeId) => {
                                          const pairs = resolveConnectionPairs(fromNodeId, toNodeId, nodesRef.current, "source");
                                          if (!pairs.length) return false;
                                          const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                                          const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
                                          if (!additions.length) return true;
                                          const next = [...connectionsRef.current, ...additions];
                                          connectionsRef.current = next;
                                          setConnections(next);
                                          return true;
                                      },
                                  }),
                              onToolStart: (name) => updateAssistantMessage({ text: t("canvas.chat.skillsUsing", { name }) }),
                          }
                        : {}),
                });
                updateAssistantMessage({ text: answer });
                return answer;
            };

            /** promptOverride：写词出图时传 agent 写好的提示词；不传就是原来的「用户原话 + 上游文本」。 */
            const runImageTask = async (promptOverride?: string) => {
                const imagePrompt = (promptOverride || "").trim() || userText;
                const imageContext = await hydrateNodeGenerationContext(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, imagePrompt));
                const mentionRefs = buildNodeMentionReferences(sourceNode, nodesRef.current, connectionsRef.current).filter((reference) => reference.active);
                const mentionedRefs = collectMentionedReferences(userText, mentionRefs);
                const mentionedImages = mentionedRefs.filter((reference) => reference.kind === "image");
                const mentionedVideos = mentionedRefs.filter((reference) => reference.kind === "video");
                const resolvedMentions = mentionedImages.length ? await resolveCanvasReferenceImages(mentionedImages, nodesRef.current) : [];
                const hasExplicitMediaMention = mentionedImages.length > 0 || mentionedVideos.length > 0;
                const videoSources = [
                    ...(hasExplicitMediaMention
                        ? []
                        : (imageContext.referenceVideos || []).map((video) => ({
                              id: video.id,
                              title: video.name || video.id,
                              url: video.url,
                              storageKey: video.storageKey,
                          }))),
                    ...mentionedVideos
                        .map((reference) => {
                            const videoNode = nodesRef.current.find((item) => item.id === reference.nodeId);
                            const content = String(videoNode?.metadata?.content || "").trim();
                            const storageKey = String(videoNode?.metadata?.storageKey || "").trim();
                            return content || storageKey
                                ? { id: reference.nodeId, title: reference.title, url: content, storageKey: storageKey || undefined }
                                : null;
                        })
                        .filter((item): item is NonNullable<typeof item> => Boolean(item)),
                ];
                const uniqueVideos = Array.from(new Map(videoSources.map((item) => [item.id, item])).values());
                const videoFrames = (
                    await Promise.all(
                        uniqueVideos.map(async (video) => {
                            const playUrl = await resolvePlayableVideoUrl({ url: video.url, storageKey: video.storageKey });
                            if (!playUrl) return [];
                            const frames = await captureVideoFramesDataUrls(playUrl);
                            return frames.map(
                                (frame, index) =>
                                    ({
                                        id: `video-frame:${video.id}:${index}`,
                                        name: `${video.title || video.id}-frame-${index + 1}.jpg`,
                                        type: "image/jpeg",
                                        dataUrl: frame,
                                    }) satisfies ReferenceImage,
                            );
                        }),
                    )
                ).flat();
                // 点名 @图片N 时只用这些参考图；勿再并入全部 linkedMedia（会一次改多张/改错图）。
                const referenceImageKey = (image: ReferenceImage) => String(image.id || "").replace(/^canvas:/, "") || image.dataUrl;
                const baseImages = mentionedImages.length
                    ? resolvedMentions
                    : [...composerLinkedImages, ...(imageContext.referenceImages || [])];
                const referenceImages = Array.from(
                    new Map(
                        [...baseImages, ...videoFrames]
                            .filter((image) => Boolean(image?.dataUrl))
                            .map((image) => [referenceImageKey(image), image]),
                    ).values(),
                );
                const finalPrompt = imageContext.prompt || imagePrompt;
                const results = referenceImages.length
                    ? await requestEdit({ ...imageConfig!, count: "1" }, finalPrompt, referenceImages, undefined, { signal: controller.signal })
                    : await requestGeneration({ ...imageConfig!, count: "1" }, finalPrompt, { signal: controller.signal });
                const uploadedImages = await Promise.all(results.map(async (item) => uploadGeneratedImage(item)));
                const chatImages = uploadedImages.map((uploaded, index) => ({
                    id: `${assistantId}-${index}`,
                    dataUrl: uploaded.url,
                    storageKey: uploaded.storageKey,
                    prompt: finalPrompt,
                }));
                updateAssistantMessage(
                    runText
                        ? { images: chatImages }
                        : {
                              text: t("canvas.chat.generatedImageResult", { count: chatImages.length }),
                              images: chatImages,
                          },
                );
                return chatImages;
            };

            /** 把单个任务包成 allSettled 的形状，串行模式复用下面同一段收尾逻辑（不重复写错误合并）。 */
            const settleTask = <T,>(task: Promise<T>): Promise<PromiseSettledResult<T>> =>
                task.then(
                    (value) => ({ status: "fulfilled" as const, value }),
                    (reason: unknown) => ({ status: "rejected" as const, reason }),
                );

            try {
                // 写词出图：必须等文字/agent 那一路跑完，才知道要拿哪段提示词去出图。
                const settled = imageUsesAgentPrompt
                    ? await (async () => {
                          const textResult = await settleTask(runText ? runTextTask() : Promise.resolve(null));
                          if (controller.signal.aborted) return null;
                          // 优先用 agent 写进节点的词；它没写节点就退一步用回复正文（剥掉围栏/前缀）。
                          // 两者都拿不到时 runImageTask 会回落到用户原话 —— 出图绝不能拿到空提示词。
                          const promptForImage = agentWrittenPrompt.trim() || extractPromptFromReply(textResult.status === "fulfilled" ? textResult.value : "");
                          // agent 那一路失败也不挡出图。
                          const imageResult = await settleTask(runImage ? runImageTask(promptForImage) : Promise.resolve(null));
                          return [textResult, imageResult] as const;
                      })()
                    : await Promise.allSettled([runText ? runTextTask() : Promise.resolve(null), runImage ? runImageTask() : Promise.resolve(null)]);
                if (!settled) return "";
                const [textResult, imageResult] = settled;

                // 「反推视频」要拿这段正文去建文本节点：这里是唯一可靠的取词点（runTextTask 的返回值）。
                const textAnswer = textResult.status === "fulfilled" ? String(textResult.value || "").trim() : "";

                if (controller.signal.aborted) return "";

                const errors: string[] = [];
                if (textResult.status === "rejected") {
                    const reason = textResult.reason;
                    if (!isGenerationCanceled(reason)) errors.push(reason instanceof Error ? reason.message : String(reason));
                }
                if (imageResult.status === "rejected") {
                    const reason = imageResult.reason;
                    if (!isGenerationCanceled(reason)) errors.push(reason instanceof Error ? reason.message : String(reason));
                }

                if (controller.signal.aborted) return "";

                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id !== nodeId) return node;
                        const currentAssistant = (node.metadata?.messages || []).find((message) => message.id === assistantId);
                        const hasText = Boolean(currentAssistant?.text?.trim());
                        const hasImages = Boolean(currentAssistant?.images?.length);
                        const allFailed = errors.length > 0 && !hasText && !hasImages;

                        if (allFailed) {
                            const messages = (node.metadata?.messages || []).map((message) => (message.id === assistantId ? { ...message, role: "error" as const, text: errors.join("\n") } : message));
                            return { ...node, metadata: { ...node.metadata, messages, status: NODE_STATUS_ERROR, errorDetails: errors.join("\n") } };
                        }

                        let nextText = currentAssistant?.text || "";
                        if (errors.length) {
                            const note = t("canvas.chat.partialError", { error: errors.join("\n") });
                            nextText = nextText ? `${nextText}\n\n${note}` : note;
                        }

                        const messages = (node.metadata?.messages || []).map((message) => (message.id === assistantId ? { ...message, text: nextText || message.text, role: "assistant" as const } : message));
                        return {
                            ...node,
                            metadata: {
                                ...node.metadata,
                                messages,
                                status: NODE_STATUS_SUCCESS,
                                errorDetails: errors.length ? errors.join("\n") : undefined,
                            },
                        };
                    }),
                );
                return textAnswer;
            } catch (error) {
                if (isGenerationCanceled(error) || controller.signal.aborted) return "";
                const errorDetails = error instanceof Error ? error.message : String(error);
                setNodes((prev) =>
                    prev.map((node) => {
                        if (node.id !== nodeId) return node;
                        const messages = (node.metadata?.messages || []).map((message) => (message.id === assistantId ? { ...message, role: "error" as const, text: errorDetails } : message));
                        return { ...node, metadata: { ...node.metadata, messages, status: NODE_STATUS_ERROR, errorDetails } };
                    }),
                );
                return "";
            } finally {
                finishGenerationRequest(nodeId, controller);
                setRunningNodeId((current) => (current === nodeId ? null : current));
                // 收尾后接着跑队列里的下一条（用户在这轮跑的时候又发的）。
                drainChatSendQueue(nodeId);
            }
        },
        [drainChatSendQueue, effectiveConfig, finishGenerationRequest, isAiConfigReady, openConfigDialog, startGenerationRequest, t],
    );
    sendChatMessageRef.current = sendChatMessage;

    /**
     * 「15秒-小说转剧本分镜」共用执行体：建带技能的对话 → 改写 → 可选写回指定文本节点 / 新建文本节点。
     * 文本节点按钮与反推 01/02/03「小说转剧本」勾选共用这一份，避免两套提示词 / 技能口径。
     */
    const runNovelToScriptSkill = useCallback(
        async (params: {
            scriptText: string;
            anchorNode: CanvasNodeData;
            chatModel?: string;
            /** 写回已有文本节点；不传 = 在小说转剧本对话窗口右侧新建一份（反推链路 / 节点按钮同口径）。 */
            writeToTextNodeId?: string;
            resultTitle?: string;
            quiet?: boolean;
        }): Promise<{ ok: true; body: string; chatNodeId: string; textNodeId: string } | { ok: false; error: string }> => {
            const scriptText = params.scriptText.trim();
            if (!scriptText) return { ok: false, error: t("canvas.node.novelToScriptEmpty") };
            const splitSkill = pickVideoReverseSkill(listChatSkills(), EPISODE_SPLIT_SKILL_HINTS);
            if (!splitSkill) return { ok: false, error: t("canvas.node.novelToScriptNoSkill", { skill: EPISODE_SPLIT_SKILL_LABEL }) };

            const chatSpec = getNodeSpec(CanvasNodeType.Chat);
            const textSpec = getNodeSpec(CanvasNodeType.Text);
            /** 小说转剧本：对话窗 ↔ 剧本文本窗；先前误用「半宽 + gap」当右缘，两窗会叠半个身位。 */
            const novelScriptGapX = 200;
            const chatModel =
                (params.chatModel || "").trim() || resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text");
            const chatNode = createCanvasNode(
                CanvasNodeType.Chat,
                {
                    x: params.anchorNode.position.x + params.anchorNode.width + novelScriptGapX + chatSpec.width / 2,
                    y: params.anchorNode.position.y + params.anchorNode.height / 2,
                },
                {
                    status: NODE_STATUS_IDLE,
                    messages: [],
                    chatTextEnabled: true,
                    chatImageEnabled: false,
                    model: chatModel,
                    imageModel: resolveModelForCapability(effectiveConfig, effectiveConfig.imageModel, "image"),
                    chatSkillIds: [splitSkill.id],
                },
            );
            const linkToChat = { id: nanoid(), fromNodeId: params.anchorNode.id, toNodeId: chatNode.id };
            nodesRef.current = [...nodesRef.current, chatNode];
            connectionsRef.current = [...connectionsRef.current, linkToChat];
            setNodes(nodesRef.current);
            setConnections(connectionsRef.current);

            try {
                let body = (
                    await sendChatMessage(
                        chatNode.id,
                        buildEpisodeSplitPrompt({
                            script: scriptText,
                            skillLabel: splitSkill.name || EPISODE_SPLIT_SKILL_LABEL,
                            languageRule: VIDEO_REVERSE_LANGUAGE_RULE,
                            sourceType: "novel",
                        }),
                        { text: true, image: false },
                    )
                ).trim();
                if (body && needsChineseRewrite(body)) {
                    const rewritten = (await sendChatMessage(chatNode.id, VIDEO_REVERSE_REWRITE_PROMPT, { text: true, image: false })).trim();
                    if (rewritten) body = rewritten;
                }
                if (!body) return { ok: false, error: "empty" };

                if (params.writeToTextNodeId) {
                    const patch = buildTextNodeBodyPatch(body);
                    const writeId = params.writeToTextNodeId;
                    const apply = (item: CanvasNodeData): CanvasNodeData =>
                        item.id === writeId
                            ? {
                                  ...item,
                                  title: params.resultTitle || item.title,
                                  metadata: { ...item.metadata, ...patch, status: NODE_STATUS_SUCCESS },
                              }
                            : item;
                    nodesRef.current = nodesRef.current.map(apply);
                    setNodes((prev) => prev.map(apply));
                    const linkChatToText = { id: nanoid(), fromNodeId: chatNode.id, toNodeId: writeId };
                    if (!connectionsRef.current.some((conn) => conn.fromNodeId === chatNode.id && conn.toNodeId === writeId)) {
                        connectionsRef.current = [...connectionsRef.current, linkChatToText];
                        setConnections(connectionsRef.current);
                    }
                    return { ok: true, body, chatNodeId: chatNode.id, textNodeId: writeId };
                }

                // createCanvasNode 入参是中心点；chatNode.position 已是左上角，右缘 = left + width。
                const resultNode = {
                    ...createCanvasNode(
                        CanvasNodeType.Text,
                        {
                            x: chatNode.position.x + chatNode.width + novelScriptGapX + textSpec.width / 2,
                            y: chatNode.position.y + chatNode.height / 2,
                        },
                        {
                            ...buildTextNodeBodyPatch(body),
                            status: NODE_STATUS_SUCCESS,
                        },
                    ),
                    title: params.resultTitle || `${params.anchorNode.title || t("canvas.node.novelToScript")} · 剧本`,
                };
                const linkToText = { id: nanoid(), fromNodeId: chatNode.id, toNodeId: resultNode.id };
                nodesRef.current = [...nodesRef.current, resultNode];
                connectionsRef.current = [...connectionsRef.current, linkToText];
                setNodes(nodesRef.current);
                setConnections(connectionsRef.current);
                setSelectedNodeIds(new Set([resultNode.id]));
                return { ok: true, body, chatNodeId: chatNode.id, textNodeId: resultNode.id };
            } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
        },
        [effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.textModel, sendChatMessage, t],
    );

    /**
     * 文本节点「小说转剧本」按钮：调用技能后在右侧新建剧本文本节点。
     */
    const convertNovelToScriptFromTextNode = useCallback(
        async (node: CanvasNodeData) => {
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const scriptText = (sourceNode.metadata?.content || sourceNode.metadata?.prompt || "").trim();
            if (!scriptText) {
                message.warning(t("canvas.node.novelToScriptEmpty"));
                return;
            }
            setDialogNodeId(null);
            const hide = message.loading(t("canvas.node.novelToScriptRunning", { skill: EPISODE_SPLIT_SKILL_LABEL }), 0);
            try {
                const outcome = await runNovelToScriptSkill({
                    scriptText,
                    anchorNode: sourceNode,
                    resultTitle: `${sourceNode.title || t("canvas.node.novelToScript")} · 剧本`,
                });
                if (!outcome.ok) {
                    message.error(t("canvas.node.novelToScriptFailed", { error: outcome.error }));
                    return;
                }
                message.success(t("canvas.node.novelToScriptDone"));
            } finally {
                hide();
            }
        },
        [message, runNovelToScriptSkill, t],
    );

    const insertAssistantImage = useCallback(
        async (image: CanvasAssistantImage) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            if (image.kind === "video") {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const nextSize = fitNodeSize(spec.width, spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const node: CanvasNodeData = {
                    id,
                    type: CanvasNodeType.Video,
                    title: image.prompt.slice(0, 32) || t("canvas.chat.generatedVideo"),
                    position: { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2 },
                    width: nextSize.width,
                    height: nextSize.height,
                    metadata: {
                        content: image.dataUrl,
                        storageKey: image.storageKey,
                        thumbnailContent: image.thumbnailUrl,
                        prompt: image.prompt,
                        status: NODE_STATUS_SUCCESS,
                    },
                };
                setNodes((prev) => [...prev, node]);
                setSelectedNodeIds(new Set([id]));
                setSelectedConnectionId(null);
                setDialogNodeId(id);
                message.success(t("canvas.chat.mediaCopyCreated"));
                return;
            }
            const storedImage = image.storageKey ? { url: image.dataUrl, storageKey: image.storageKey, width: 1, height: 1, bytes: 0, mimeType: "image/png" } : await uploadGeneratedImage(image);
            const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
            const config = fitNodeSize(meta.width, meta.height);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const node: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: image.prompt.slice(0, 32) || t("canvas.chat.generatedImage"),
                position: { x: center.x - config.width / 2, y: center.y - config.height / 2 },
                width: config.width,
                height: config.height,
                metadata: { ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }), prompt: image.prompt },
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
            message.success(t("canvas.chat.mediaCopyCreated"));
        },
        [message, screenToCanvas, size.height, size.width, t],
    );

    const insertAssistantText = useCallback(
        (text: string, title?: string) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: text, status: NODE_STATUS_SUCCESS }),
                title: title || text.slice(0, 32) || "Assistant Text",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [screenToCanvas, size.height, size.width],
    );

    const handleAssetInsert = useCallback(
        (payload: InsertAssetPayload) => {
            if (payload.kind === "text") {
                insertAssistantText(payload.content, payload.title);
            } else if (payload.kind === "video") {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const nextSize = fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                setNodes((prev) => [
                    ...prev,
                    {
                        id,
                        type: CanvasNodeType.Video,
                        title: payload.title,
                        position: { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2 },
                        width: nextSize.width,
                        height: nextSize.height,
                        metadata: { content: payload.url, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS, naturalWidth: payload.width, naturalHeight: payload.height },
                    },
                ]);
                setSelectedNodeIds(new Set([id]));
            } else {
                insertAssistantImage({ id: `asset-${Date.now()}`, prompt: payload.title, dataUrl: payload.dataUrl, storageKey: payload.storageKey });
            }
            setAssetPickerOpen(false);
        },
        [insertAssistantImage, insertAssistantText, screenToCanvas, size.height, size.width],
    );

    // Memoize every callback and render function passed to CanvasNode.
    // CanvasNode uses React.memo, but new prop references would invalidate it on every render and rerender every node
    // during click, hover, or viewport changes, which is especially expensive for Markdown. These useCallback values
    // and their memoized map/handler dependencies remain stable during interaction, so unchanged nodes do not rerender.
    const handleNodeHoverStart = useCallback((nodeId: string) => {
        if (nodeDraggingRef.current) return;
        setHoveredNodeId(nodeId);
    }, []);
    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        // Must match hover-start: mid-drag leave events must not setState (would thrash the whole page).
        if (nodeDraggingRef.current) return;
        setHoveredNodeId((current) => (current === nodeId ? null : current));
    }, []);
    /** Stable getter — avoid `suppressHover={isNodeDragging}` re-rendering every video node on click. */
    const getNodeHoverSuppressed = useCallback(() => nodeDraggingRef.current, []);
    const handleNodeViewImage = useCallback((node: CanvasNodeData, imageId?: string) => {
        setPreviewNodeId(node.id);
        setPreviewImageId(imageId || null);
    }, []);
    const handleNodeRetry = useCallback((node: CanvasNodeData) => void handleRetryNode(node), [handleRetryNode]);

    /**
     * 「找回本地文件」：只读 IndexedDB 强制重读字节（`refresh*Url` 绕开已经死掉的 object URL 缓存）。
     *
     * 🔴 这里**绝不调用任何生成接口**。用户口径（2026-11-19）：
     * 「找不到的图你帮我找回，而不是重新生成」—— 一个画布几百张图，缺一张就重生成一次
     * 等于几百次付费调用。找不回就如实告诉用户「本地也没有了」，把重新生成留给用户显式决定。
     */
    const handleRecoverNodeMedia = useCallback(
        async (node: CanvasNodeData) => {
            const fixed = await recoverNodeMedia(node).catch(() => null);
            if (fixed) {
                setNodes((prev) => prev.map((item) => (item.id === node.id ? fixed : item)));
                message.success(t("canvas.mediaRecover.recoveredOne"));
                return;
            }
            message.warning(t("canvas.mediaRecover.goneInline"));
        },
        [message, t],
    );

    /**
     * 「转码成 H.264」：把这条浏览器播不了的视频（HEVC / ProRes / MPEG-4 Part2…）交给本机
     * `tools/video-transcode` 服务转一遍，成功后**原地替换**节点字节。
     *
     * 🔴 为什么必须交给本机服务：Chrome 没有 HEVC 解码器，前端连解帧都做不到（详见
     *    `lib/canvas/video-transcode.ts` 顶部说明）。服务不在线就如实报错，绝不假装在转。
     * 🔴 替换时保留原 storageKey 不变、只覆盖字节：连线 / 引用 / 下游节点全按 id + storageKey
     *    找文件，换 key 会让下游全部断链。
     */
    const handleTranscodeVideoNode = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Video) return;
            const latest = nodesRef.current.find((item) => item.id === node.id) || node;
            const storageKey = String(latest.metadata?.storageKey || "").trim();
            const transcode = latest.metadata?.transcodeNeeded;
            if (!storageKey) {
                message.warning("这条视频本地没有字节可转（可能已被清理），只能重新导入或重新生成");
                return;
            }
            const raw = await getMediaBlob(storageKey);
            if (!raw || !raw.size) {
                message.warning("本地找不到这条视频的原始字节，无法转码");
                return;
            }
            const hide = message.loading("正在检查本机转码服务…", 0);
            try {
                const result = await transcodeVideoToH264(raw, { fileName: transcode?.fileName || latest.title });
                hide();
                const replaced = await setMediaBlob(storageKey, result.blob);
                if (!replaced) throw new Error("转码成功但写回本地库失败（存储空间可能已满）");
                // 宽高沿用原节点（转码不缩放）；只把字节 / 格式 / 待转码标记换掉。
                const patchMetadata = (item: CanvasNodeData["metadata"]) => ({
                    ...item,
                    content: replaced,
                    status: NODE_STATUS_SUCCESS,
                    mimeType: "video/mp4",
                    bytes: result.blob.size,
                    // 转完了就必须把「待转码」摘掉，否则 UI 会一直挂着按钮。
                    transcodeNeeded: undefined,
                    errorDetails: undefined,
                    mediaRestoring: undefined,
                });
                setNodes((prev) => prev.map((item) => (item.id === latest.id ? { ...item, metadata: patchMetadata(item.metadata) } : item)));
                nodesRef.current = nodesRef.current.map((item) => (item.id === latest.id ? { ...item, metadata: patchMetadata(item.metadata) } : item));
                message.success(`转码完成（${(result.durationMs / 1000).toFixed(1)}s），已替换为 H.264`);
            } catch (error) {
                hide();
                const detail = error instanceof Error ? error.message.trim() : "";
                message.error(detail || "转码失败");
            }
        },
        [message],
    );

    /**
     * 只掐掉该节点上卡住的旧轮询 / FIFO，**不**把节点打成「已取消」。
     * 「重新取回成片」专用：若走 stopGenerationForNode，会先变 idle + requestCanceled，
     * 续查还没跑完界面就像没反应，成功结果也可能被取消态盖掉。
     */
    const abortGenerationControllersForNode = useCallback((nodeId: string) => {
        const affectedNodeIds = new Set<string>([nodeId]);
        for (const [jobId, request] of [...generationRequestsRef.current]) {
            if (request.runningNodeId !== nodeId && request.originNodeId !== nodeId && request.targetNodeId !== nodeId) continue;
            request.controller.abort();
            generationRequestsRef.current.delete(jobId);
            affectedNodeIds.add(request.targetNodeId);
            affectedNodeIds.add(request.originNodeId);
        }
        cancelNativeVideoQueueJobsForNodes(affectedNodeIds);
        setGenerationEpoch((value) => value + 1);
    }, []);

    /**
     * 「重新取回成片」：用节点上已存的上游 task id 再查一次，**不重新提交**。
     * 先掐掉卡住的旧轮询，再 resume；适合后台已出片、前台一直转圈。
     */
    const handleRefetchVideoTask = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Video) return;
            // 用 ref 里最新快照：按钮闭包里的 node 可能还是点下去那一帧的旧 props。
            const latest = nodesRef.current.find((item) => item.id === node.id) || node;
            const taskMeta = latest.metadata?.videoTask;
            if (!taskMeta?.id) {
                message.warning(t("canvas.videoTaskRecover.missing"));
                return;
            }
            if (taskMeta.provider === "plugin") {
                message.warning(t("canvas.videoTaskRecover.pluginExpired"));
                return;
            }
            abortGenerationControllersForNode(latest.id);
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, latest, "video"), count: "1" };
            // 渠道 / Key 以节点当前视频模型为准；task.model 在 AutoDL 上可能是 workflowId，不能拿去判就绪。
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const controller = startGenerationRequest(latest.id, latest.id);
            message.info(t("canvas.videoTaskRecover.fetching"));
            setNodes((prev) =>
                prev.map((item) => {
                    if (item.id !== latest.id) return item;
                    const images = item.metadata?.images?.length
                        ? item.metadata.images.map((image, index) =>
                              index === item.metadata!.images!.length - 1 || image.id === item.metadata?.primaryImageId
                                  ? { ...image, status: NODE_STATUS_LOADING, errorDetails: undefined }
                                  : image,
                          )
                        : item.metadata?.images;
                    return {
                        ...item,
                        metadata: {
                            ...item.metadata,
                            status: NODE_STATUS_LOADING,
                            errorDetails: undefined,
                            mediaRestoring: undefined,
                            images,
                            // 保留 videoTask，续查还要用
                            videoTask: item.metadata?.videoTask || taskMeta,
                        },
                    };
                }),
            );
            try {
                const videoResult = await resumeVideoGeneration(
                    generationConfig,
                    {
                        id: taskMeta.id,
                        provider: taskMeta.provider,
                        model: taskMeta.model || generationConfig.model,
                        ...(taskMeta.apiKey ? { apiKey: taskMeta.apiKey } : {}),
                    },
                    { signal: controller.signal },
                );
                if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                const video = await storeGeneratedVideo(videoResult);
                const videoSize = fitNodeSize(video.width || latest.width, video.height || latest.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                const meta = videoMetadata(video);
                const versionId =
                    latest.metadata?.primaryImageId ||
                    latest.metadata?.images?.find((image) => image.status === "loading")?.id ||
                    nodesRef.current.find((item) => item.id === latest.id)?.metadata?.primaryImageId ||
                    nanoid();
                const version: CanvasNodeImage = {
                    id: versionId,
                    status: NODE_STATUS_SUCCESS,
                    content: meta.content || "",
                    storageKey: meta.storageKey || "",
                    naturalWidth: meta.naturalWidth || 0,
                    naturalHeight: meta.naturalHeight || 0,
                    bytes: meta.bytes || 0,
                    mimeType: meta.mimeType || "video/mp4",
                };
                const nextNodes = nodesRef.current.map((item) => {
                    if (item.id !== latest.id) return item;
                    const images = item.metadata?.images?.length
                        ? item.metadata.images.map((image) => (image.id === versionId || image.status === "loading" ? version : image))
                        : [version];
                    return {
                        ...item,
                        width: videoSize.width,
                        height: videoSize.height,
                        position: {
                            x: item.position.x + item.width / 2 - videoSize.width / 2,
                            y: item.position.y + item.height / 2 - videoSize.height / 2,
                        },
                        metadata: {
                            ...item.metadata,
                            ...meta,
                            images,
                            primaryImageId: version.id,
                            status: NODE_STATUS_SUCCESS,
                            errorDetails: undefined,
                            mediaRestoring: undefined,
                            videoTask: undefined,
                        },
                    };
                });
                // 与正常出片同口径：同步 ref + 项目 JSON，避免下一拍 autosave 用旧快照把成片盖掉。
                nodesRef.current = nextNodes;
                setNodes(nextNodes);
                updateProject(projectId, {
                    nodes: nextNodes,
                    connections: connectionsRef.current,
                    chatSessions: chatSessionsRef.current,
                });
                await flushCanvasStorePersist({ urgent: true });
                message.success(t("canvas.videoTaskRecover.success"));
            } catch (error) {
                if (isGenerationCanceled(error)) {
                    // 只有续查自己的 controller 被取消才提示；掐旧轮询的 Abort 不应误伤这里。
                    if (controller.signal.aborted) message.warning(t("common.requestCanceled"));
                    return;
                }
                const detail = error instanceof Error ? error.message : String(error);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === latest.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: NODE_STATUS_ERROR,
                                      errorDetails: detail,
                                      // 失败也留着 task，还能再点一次取回
                                      videoTask: item.metadata?.videoTask || taskMeta,
                                  },
                              }
                            : item,
                    ),
                );
                message.error(t("canvas.videoTaskRecover.failed", { detail }));
            } finally {
                finishGenerationRequest(latest.id, controller);
            }
        },
        [abortGenerationControllersForNode, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, openConfigDialog, projectId, startGenerationRequest, t, updateProject],
    );

    /**
     * Chrome 后台标签页：上游可能已出片，但轮询/写盘 await 被挂住，或 loading 槽没收口 → 无限读秒。
     * 回到前台时：① 收口「请求已结束、画面已有」的 loading；② 对仍转圈且带 task id 的视频自动续查。
     */
    useEffect(() => {
        if (!projectLoaded) return;
        let refetchBusy = false;
        const reconcileOnForeground = () => {
            if (document.visibilityState !== "visible") return;
            const isActive = (nodeId: string) => {
                if (runningNodeId === nodeId) return true;
                for (const request of generationRequestsRef.current.values()) {
                    if (request.runningNodeId === nodeId || request.originNodeId === nodeId || request.targetNodeId === nodeId) return true;
                }
                return false;
            };
            const settled = settleStuckGenerationNodes(nodesRef.current, isActive);
            if (settled !== nodesRef.current) {
                setNodes(settled);
                updateProject(projectId, {
                    nodes: settled,
                    connections: connectionsRef.current,
                    chatSessions: chatSessionsRef.current,
                });
                void flushCanvasStorePersist({ urgent: true });
            }
            setGenerationEpoch((value) => value + 1);

            if (refetchBusy) return;
            const stuckVideos = listStuckVideoTaskNodes(settled);
            if (!stuckVideos.length) return;
            refetchBusy = true;
            void (async () => {
                try {
                    for (const videoNode of stuckVideos) {
                        await handleRefetchVideoTask(videoNode);
                    }
                } finally {
                    refetchBusy = false;
                }
            })();
        };
        document.addEventListener("visibilitychange", reconcileOnForeground);
        window.addEventListener("focus", reconcileOnForeground);
        return () => {
            document.removeEventListener("visibilitychange", reconcileOnForeground);
            window.removeEventListener("focus", reconcileOnForeground);
        };
    }, [handleRefetchVideoTask, projectId, projectLoaded, runningNodeId, updateProject]);

    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, nodeId: string) => {
        if (isCanvasTextInteractionTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        // 右键落在**已选中**的一员上时保留整个选区（多选后右键要能出「一键生成」）；
        // 落在选区外则按常规塌缩成这一个节点。用 ref 读，避免把选区状态塞进 CanvasNode 的 props。
        const current = selectedNodeIdsRef.current;
        if (current.size <= 1 || !current.has(nodeId)) {
            setSelectedNodeIds(new Set([nodeId]));
        }
        setSelectedConnectionId(null);
        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId });
    }, []);
    // Right-click "最大化显示" on a video node. The player owns the <video> element, so we ask it
    // through the media registry (keyed by node id). This also works before activation: the player
    // renders the element first, then goes fullscreen.
    const handleMaximizeVideo = useCallback((node: CanvasNodeData) => {
        getCanvasMediaToggle(node.id)?.maximize?.();
    }, []);

    const contextMenuNode = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return null;
        return nodes.find((node) => node.id === contextMenu.nodeId) || null;
    }, [contextMenu, nodes]);

    /**
     * ???????? = ??????????**???**???????????????
     * ?????????????????????????????????????????
     */
    const replacePrimaryCandidates = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node" || contextMenuNode?.type !== CanvasNodeType.Image) return [];
        return collectReplacePrimaryCandidates(contextMenuNode, nodes, connections);
    }, [contextMenu, contextMenuNode, connections, nodes]);

    /** ???????? = ??????????????? */
    const replaceVideoCandidates = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node" || contextMenuNode?.type !== CanvasNodeType.Video) return [];
        return collectReplaceVideoCandidates(contextMenuNode, nodes, connections);
    }, [contextMenu, contextMenuNode, connections, nodes]);

    /**
     * ?????????????????????????? / ?????
     * ?2 ?????????????????????????? / ?????
     */
    const replaceMediaBatchTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node" || selectedNodeIds.size < 2) return [] as ReplaceMediaBatchTarget[];
        return collectReplaceMediaBatchTargets(nodes, Array.from(selectedNodeIds), connections);
    }, [connections, contextMenu, nodes, selectedNodeIds]);

    const [replacePrimaryTargetId, setReplacePrimaryTargetId] = useState<string | null>(null);
    /** ?????????????? h3 ?????????? memo ????? */
    const [replacePrimarySnapshot, setReplacePrimarySnapshot] = useState<ReplacePrimaryCandidate[]>([]);
    /** ????????? or ????? / ???????? */
    const [replacePrimaryKind, setReplacePrimaryKind] = useState<"image" | "video">("image");

    /**
     * ?????????????????????? = ????? = ?????
     *
     * ????????? `metadata.images` ?????????????????????
     * ???????????? `primaryImageId` ?? ???? `primaryImageId` ???/????
     * ??????????????????????????? `MAX_IMAGE_NODE_HISTORY` ?????????
     */
    const applyReplacePrimaryMedia = useCallback(
        (nodeId: string, candidate: ReplacePrimaryCandidate, kind: "image" | "video", options?: { silent?: boolean }) => {
            setNodes((prev) => {
                const nextNodes = prev.map((node) => {
                    if (node.id !== nodeId) return node;
                    const history = collectSuccessfulImageHistory(node);
                    const deduped = history.filter((image) => {
                        if (candidate.storageKey && image.storageKey && image.storageKey === candidate.storageKey) return false;
                        if (candidate.content && image.content && image.content === candidate.content) return false;
                        return true;
                    });
                    const retained = deduped.length + 1 > MAX_IMAGE_NODE_HISTORY ? deduped.slice(Math.max(0, deduped.length - (MAX_IMAGE_NODE_HISTORY - 1))) : deduped;
                    const nextImage: CanvasNodeImage = {
                        id: nanoid(),
                        status: NODE_STATUS_SUCCESS,
                        content: candidate.content,
                        storageKey: candidate.storageKey,
                        thumbnailContent: candidate.thumbnailContent,
                        thumbnailStorageKey: candidate.thumbnailStorageKey,
                        naturalWidth: candidate.naturalWidth,
                        naturalHeight: candidate.naturalHeight,
                        bytes: candidate.bytes,
                        mimeType: candidate.mimeType || (kind === "video" ? "video/mp4" : ""),
                    };
                    // ????????????????????????????
                    const images = orderImagesPrimaryLast([...retained, nextImage], nextImage.id);
                    const size =
                        node.metadata?.freeResize || !candidate.naturalWidth || !candidate.naturalHeight
                            ? { width: node.width, height: node.height }
                            : kind === "video"
                              ? fitNodeSize(candidate.naturalWidth, candidate.naturalHeight, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
                              : fitNodeSize(candidate.naturalWidth, candidate.naturalHeight, Math.max(node.width, node.height), Math.max(node.width, node.height));
                    return {
                        ...node,
                        position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                        ...size,
                        metadata: {
                            ...node.metadata,
                            content: nextImage.content || undefined,
                            storageKey: nextImage.storageKey || undefined,
                            thumbnailContent: nextImage.thumbnailContent || undefined,
                            thumbnailStorageKey: nextImage.thumbnailStorageKey || undefined,
                            naturalWidth: nextImage.naturalWidth || undefined,
                            naturalHeight: nextImage.naturalHeight || undefined,
                            bytes: nextImage.bytes || undefined,
                            mimeType: nextImage.mimeType || undefined,
                            images,
                            count: images.length,
                            primaryImageId: nextImage.id,
                            status: NODE_STATUS_SUCCESS,
                            errorDetails: undefined,
                        },
                    };
                });
                // ???? ref + ????????? deferred hydrate / ????????????????
                nodesRef.current = nextNodes;
                updateProject(projectId, {
                    nodes: nextNodes,
                    connections: connectionsRef.current,
                    chatSessions: chatSessionsRef.current,
                });
                void flushCanvasStorePersist({ urgent: true });
                return nextNodes;
            });
            collapseBatchNode(nodeId, setExpandedImageNodeIds);
            if (!options?.silent) {
                message.success(t(kind === "video" ? "canvas.contextMenu.replaceVideoDone" : "canvas.contextMenu.replacePrimaryDone"));
            }
        },
        [message, projectId, t, updateProject],
    );

    const applyReplacePrimaryImage = useCallback(
        (nodeId: string, candidate: ReplacePrimaryCandidate, options?: { silent?: boolean }) => applyReplacePrimaryMedia(nodeId, candidate, "image", options),
        [applyReplacePrimaryMedia],
    );

    const applyReplacePrimaryVideo = useCallback(
        (nodeId: string, candidate: ReplacePrimaryCandidate, options?: { silent?: boolean }) => applyReplacePrimaryMedia(nodeId, candidate, "video", options),
        [applyReplacePrimaryMedia],
    );

    const openReplacePrimary = useCallback(() => {
        const nodeId = contextMenu?.type === "node" ? contextMenu.nodeId : null;
        if (!nodeId || contextMenuNode?.type !== CanvasNodeType.Image) return;
        const candidates = collectReplacePrimaryCandidates(contextMenuNode, nodes, connections);
        if (!candidates.length) return;
        // ??????????????????????????
        if (candidates.length === 1) {
            applyReplacePrimaryImage(nodeId, candidates[0]);
            return;
        }
        setReplacePrimaryKind("image");
        setReplacePrimarySnapshot(candidates);
        setReplacePrimaryTargetId(nodeId);
    }, [applyReplacePrimaryImage, contextMenu, contextMenuNode, connections, nodes]);

    const openReplaceVideo = useCallback(() => {
        const nodeId = contextMenu?.type === "node" ? contextMenu.nodeId : null;
        if (!nodeId || contextMenuNode?.type !== CanvasNodeType.Video) return;
        const candidates = collectReplaceVideoCandidates(contextMenuNode, nodes, connections);
        if (!candidates.length) return;
        if (candidates.length === 1) {
            applyReplacePrimaryVideo(nodeId, candidates[0]);
            return;
        }
        setReplacePrimaryKind("video");
        setReplacePrimarySnapshot(candidates);
        setReplacePrimaryTargetId(nodeId);
    }, [applyReplacePrimaryVideo, contextMenu, contextMenuNode, connections, nodes]);

    /**
     * ???????????????????????????????????
     * ??????????????????????????
     */
    const runReplaceMediaBatch = useCallback(() => {
        const targets = replaceMediaBatchTargets.filter((item) => item.candidates[0]);
        if (targets.length < 2) return;
        const byTarget = new Map(targets.map((item) => [item.nodeId, item]));
        setNodes((prev) => {
            const nextNodes = prev.map((node) => {
                const target = byTarget.get(node.id);
                const candidate = target?.candidates[0];
                if (!target || !candidate) return node;
                const kind = target.kind;
                const history = collectSuccessfulImageHistory(node);
                const deduped = history.filter((image) => {
                    if (candidate.storageKey && image.storageKey && image.storageKey === candidate.storageKey) return false;
                    if (candidate.content && image.content && image.content === candidate.content) return false;
                    return true;
                });
                const retained = deduped.length + 1 > MAX_IMAGE_NODE_HISTORY ? deduped.slice(Math.max(0, deduped.length - (MAX_IMAGE_NODE_HISTORY - 1))) : deduped;
                const nextImage: CanvasNodeImage = {
                    id: nanoid(),
                    status: NODE_STATUS_SUCCESS,
                    content: candidate.content,
                    storageKey: candidate.storageKey,
                    thumbnailContent: candidate.thumbnailContent,
                    thumbnailStorageKey: candidate.thumbnailStorageKey,
                    naturalWidth: candidate.naturalWidth,
                    naturalHeight: candidate.naturalHeight,
                    bytes: candidate.bytes,
                    mimeType: candidate.mimeType || (kind === "video" ? "video/mp4" : ""),
                };
                const images = orderImagesPrimaryLast([...retained, nextImage], nextImage.id);
                const size =
                    node.metadata?.freeResize || !candidate.naturalWidth || !candidate.naturalHeight
                        ? { width: node.width, height: node.height }
                        : kind === "video"
                          ? fitNodeSize(candidate.naturalWidth, candidate.naturalHeight, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
                          : fitNodeSize(candidate.naturalWidth, candidate.naturalHeight, Math.max(node.width, node.height), Math.max(node.width, node.height));
                return {
                    ...node,
                    position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                    ...size,
                    metadata: {
                        ...node.metadata,
                        content: nextImage.content || undefined,
                        storageKey: nextImage.storageKey || undefined,
                        thumbnailContent: nextImage.thumbnailContent || undefined,
                        thumbnailStorageKey: nextImage.thumbnailStorageKey || undefined,
                        naturalWidth: nextImage.naturalWidth || undefined,
                        naturalHeight: nextImage.naturalHeight || undefined,
                        bytes: nextImage.bytes || undefined,
                        mimeType: nextImage.mimeType || undefined,
                        images,
                        count: images.length,
                        primaryImageId: nextImage.id,
                        status: NODE_STATUS_SUCCESS,
                        errorDetails: undefined,
                    },
                };
            });
            nodesRef.current = nextNodes;
            updateProject(projectId, {
                nodes: nextNodes,
                connections: connectionsRef.current,
                chatSessions: chatSessionsRef.current,
            });
            void flushCanvasStorePersist({ urgent: true });
            return nextNodes;
        });
        for (const target of targets) collapseBatchNode(target.nodeId, setExpandedImageNodeIds);
        const done = targets.length;
        const imageCount = targets.filter((item) => item.kind === "image").length;
        const videoCount = targets.filter((item) => item.kind === "video").length;
        if (imageCount && videoCount) message.success(t("canvas.contextMenu.batchReplaceMediaDone", { count: done, images: imageCount, videos: videoCount }));
        else if (videoCount) message.success(t("canvas.contextMenu.batchReplaceVideoDone", { count: done }));
        else message.success(t("canvas.contextMenu.batchReplacePrimaryDone", { count: done }));
    }, [message, projectId, replaceMediaBatchTargets, t, updateProject]);

    /** 右键菜单顶部「h3 提示词优化」作用的节点：选区里的图片 / 视频节点，且提示词非空。 */
    const [h3OptimizeOpen, setH3OptimizeOpen] = useState(false);
    /**
     * 打开弹窗时**冻结**一份目标列表。
     *
     * 不能直接用 `h3OptimizeTargets`：点菜单项会先开弹窗、再 `setContextMenu(null)`，
     * 而 targets 的 memo 以 contextMenu 为前提，菜单一关就变空数组 → 弹窗里「0 个节点」。
     * 冻结之后也顺带免疫「优化过程中节点被改写、列表跟着抖」。
     */
    const [h3OptimizeSnapshot, setH3OptimizeSnapshot] = useState<H3OptimizeTarget[]>([]);
    const h3OptimizeTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return [];
        return collectH3OptimizeTargets(nodes, Array.from(selectedNodeIds));
    }, [contextMenu, nodes, selectedNodeIds]);
    const openH3Optimize = useCallback(() => {
        // 同一时间只允许一个后台队列：两批并行会互相覆盖同一批节点的提示词。
        if (isH3OptimizeQueueRunning()) {
            message.warning(t("canvas.h3Optimize.busy"));
            return;
        }
        setH3OptimizeSnapshot(h3OptimizeTargets);
        setH3OptimizeOpen(true);
    }, [h3OptimizeTargets, message, t]);
    /** 批量优化的文本模型配置（模型本身在弹窗里单独选，默认跟默认文本模型走）。 */
    const h3OptimizeConfig = useMemo(() => buildGenerationConfig(effectiveConfig, undefined, "text"), [effectiveConfig]);
    /**
     * 逐个把优化结果写回节点。
     *
     * 字段与提示词面板同口径（`prompt` / `composerContent`），并且**必须** bump `promptSyncAt` ——
     * 面板里那份提示词是局部 state，只认这个时间戳才会重新同步；不 bump 就会出现
     * 「节点里已经转成 h3 了、面板还显示旧文本」。
     */
    const handleH3OptimizeApply = useCallback(
        (target: H3OptimizeTarget, text: string) => {
            const node = nodesRef.current.find((item) => item.id === target.id);
            if (node?.type === CanvasNodeType.Text) {
                syncTextNodeBody(target.id, text);
                return;
            }
            // 图/视频：双写 prompt + composerContent，避免 bump promptSyncAt 后被旧 composer 盖回。
            handleConfigNodeChange(target.id, { prompt: text, composerContent: text, promptSyncAt: Date.now() });
        },
        [handleConfigNodeChange, syncTextNodeBody],
    );

    /**
     * 弹窗点「开始」→ 关窗 + 丢进**后台队列**（`lib/canvas/h3-optimize-runner.ts`）。
     *
     * 用户 2026-11-07 报障：「选择模型执行后…不要一直挂着，我无法操作别的内容了」。
     * 所以这里**不 await 阻止关窗**：先把弹窗关掉，队列自己串行跑、边跑边写回节点，
     * 进度和「停止」在右下角 `CanvasH3OptimizeProgress`。
     */
    const runH3OptimizeBatch = useCallback(
        (options: { model: string; systemPrompt: string }) => {
            const targets = h3OptimizeSnapshot;
            setH3OptimizeOpen(false);
            if (!targets.length) return;
            const config: AiConfig = { ...h3OptimizeConfig, model: options.model.trim() || h3OptimizeConfig.textModel || h3OptimizeConfig.model };
            void startH3OptimizeQueue({ jobs: targets, config, systemPrompt: options.systemPrompt, onApply: handleH3OptimizeApply }).then((result) => {
                if (!result.started) {
                    if (result.reason === "busy") message.warning(t("canvas.h3Optimize.busy"));
                    return;
                }
                if (result.cancelled) message.info(t("canvas.h3Optimize.cancelled", { count: result.done }));
                else if (result.failed > 0) message.warning(t("canvas.h3Optimize.doneWithFailed", { count: result.done, failed: result.failed }));
                else message.success(t("canvas.h3Optimize.done", { count: result.done }));
            });
        },
        [handleH3OptimizeApply, h3OptimizeConfig, h3OptimizeSnapshot, message, t],
    );

    /** 右键菜单顶部「《长安异闻录》格式」作用的节点（用户 2026-11-23 晚间第 03 条）：
     * 与 h3 优化同一批目标（选区里的图片 / 视频节点、提示词非空），>=1 就出现。
     * 🔴 再筛掉「只有资产锁定内容、没有正文」的节点 —— 它们没有可转换的东西；不筛的话
     * `buildUserMessage` 会返回空串、队列回落到整段原文，反而把锁定行发去转换。 */
    const [changanFormatOpen, setChanganFormatOpen] = useState(false);
    /** 打开弹窗时**冻结**目标列表（同 h3 那个坑：菜单一关 memo 就清空）。 */
    const [changanFormatSnapshot, setChanganFormatSnapshot] = useState<H3OptimizeTarget[]>([]);
    const changanFormatTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return [];
        return collectH3OptimizeTargets(nodes, Array.from(selectedNodeIds)).filter((target) => Boolean(splitChanganAssetLockBlock(target.text).rest.trim()));
    }, [contextMenu, nodes, selectedNodeIds]);
    const openChanganFormat = useCallback(() => {
        if (isH3OptimizeQueueRunning()) {
            message.warning(t("canvas.h3Optimize.busy"));
            return;
        }
        if (!changanFormatTargets.length) {
            message.warning(t("canvas.changanFormat.empty"));
            return;
        }
        setChanganFormatSnapshot(changanFormatTargets);
        setChanganFormatOpen(true);
    }, [changanFormatTargets, message, t]);
    /**
     * 批量转《长安异闻录》格式：指令**内置**（`CHANGAN_FORMAT_SYSTEM`）、模型恒跟偏好里的文本模型。
     *
     * 「【资产锁定】」块不参与转换（用户 2026-11-23 晚间第 02 条）：发送前用
     * `splitChanganAssetLockBlock` 把块摘出来，转完由 `finalizeChanganPrompt`
     * 从原文（transform 的第二个参数 = job.text 完整原文）原样接回最前面。
     */
    const runChanganFormatBatch = useCallback(
        (options: { model: string; systemPrompt: string }) => {
            const targets = changanFormatSnapshot;
            setChanganFormatOpen(false);
            if (!targets.length) return;
            const config: AiConfig = { ...h3OptimizeConfig, model: options.model.trim() || h3OptimizeConfig.textModel || h3OptimizeConfig.model };
            void startH3OptimizeQueue({
                jobs: targets,
                config,
                systemPrompt: options.systemPrompt || CHANGAN_FORMAT_SYSTEM,
                kind: "changan",
                buildUserMessage: (job) => splitChanganAssetLockBlock(job.text).rest,
                transform: finalizeChanganPrompt,
                onApply: handleH3OptimizeApply,
            }).then((result) => {
                if (!result.started) {
                    if (result.reason === "busy") message.warning(t("canvas.h3Optimize.busy"));
                    return;
                }
                if (result.cancelled) message.info(t("canvas.changanFormat.cancelled", { count: result.done }));
                else if (result.failed > 0) message.warning(t("canvas.changanFormat.doneWithFailed", { count: result.done, failed: result.failed }));
                else message.success(t("canvas.changanFormat.done", { count: result.done }));
            });
        },
        [changanFormatSnapshot, handleH3OptimizeApply, h3OptimizeConfig, message, t],
    );

    /** 右键「转为方案04格式」：选区里的图片 / 视频 / 文本（提示词有正文），>=1 就出菜单。 */
    const [scheme04FormatOpen, setScheme04FormatOpen] = useState(false);
    const [scheme04FormatSnapshot, setScheme04FormatSnapshot] = useState<H3OptimizeTarget[]>([]);
    const scheme04FormatTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return [];
        return collectScheme04FormatTargets(nodes, Array.from(selectedNodeIds)).filter((target) => Boolean(splitChanganAssetLockBlock(target.text).rest.trim()));
    }, [contextMenu, nodes, selectedNodeIds]);
    const openScheme04Format = useCallback(() => {
        if (isH3OptimizeQueueRunning()) {
            message.warning(t("canvas.h3Optimize.busy"));
            return;
        }
        if (!scheme04FormatTargets.length) {
            message.warning(t("canvas.scheme04Format.empty"));
            return;
        }
        setScheme04FormatSnapshot(scheme04FormatTargets);
        setScheme04FormatOpen(true);
    }, [message, scheme04FormatTargets, t]);
    const runScheme04FormatBatch = useCallback(
        (options: { model: string; systemPrompt: string }) => {
            const targets = scheme04FormatSnapshot;
            setScheme04FormatOpen(false);
            if (!targets.length) return;
            const config: AiConfig = { ...h3OptimizeConfig, model: options.model.trim() || h3OptimizeConfig.textModel || h3OptimizeConfig.model };
            void startH3OptimizeQueue({
                jobs: targets,
                config,
                systemPrompt: options.systemPrompt || SCHEME04_FORMAT_SYSTEM,
                kind: "scheme04",
                buildUserMessage: (job) => {
                    const { lock, rest } = splitChanganAssetLockBlock(job.text);
                    return buildScheme04FormatUserMessage(rest, lock);
                },
                transform: finalizeScheme04Prompt,
                onApply: handleH3OptimizeApply,
            }).then((result) => {
                if (!result.started) {
                    if (result.reason === "busy") message.warning(t("canvas.h3Optimize.busy"));
                    return;
                }
                if (result.cancelled) message.info(t("canvas.scheme04Format.cancelled", { count: result.done }));
                else if (result.failed > 0) message.warning(t("canvas.scheme04Format.doneWithFailed", { count: result.done, failed: result.failed }));
                else message.success(t("canvas.scheme04Format.done", { count: result.done }));
            });
        },
        [handleH3OptimizeApply, h3OptimizeConfig, message, scheme04FormatSnapshot, t],
    );

    /**
     * 右键「AB镜格式转换」（用户 2026-12-07）：对**视频节点**（含 Mochiani）把现有提示词
     * 确定性改写成脚本生成器那套 AB 镜六段式，不调模型。
     *
     * 与「转为方案04格式」的区别：04 要过 LLM，这里纯函数直出，所以不开弹窗、点完立刻生效。
     * 已经是 AB 镜的节点不进列表（再转一遍会把 subject_definitions 当正文塞进正文里）。
     */
    const abShotFormatTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return [];
        // 右键通常已经选中了光标节点；万一没选中也要把它算进去（与其它批量动作同口径）。
        const wanted = new Set(selectedNodeIds);
        wanted.add(contextMenu.nodeId);
        const targets: Array<{ id: string; text: string; seconds: number }> = [];
        for (const node of nodes) {
            if (!wanted.has(node.id)) continue;
            if (node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Mochiani) continue;
            if (isNodeGenerating(node.id)) continue;
            const text = readNodePromptText(node);
            if (!text.trim() || isAbShotFormattedPrompt(text)) continue;
            const seconds = Math.round(Number(node.metadata?.seconds) || 0) || 10;
            targets.push({ id: node.id, text, seconds });
        }
        return targets;
    }, [contextMenu, isNodeGenerating, nodes, selectedNodeIds]);

    /**
     * 资产名 / 资产角色：视频节点自己不带 `scriptAssetRoles`（那是脚本节点的），
     * 所以在整张画布上找**任意脚本节点**里登记过这个资产 id 的记录；实在找不到就回落图片节点标题。
     */
    const abShotAssetLookup = useCallback(() => {
        const all = nodesRef.current;
        const scripts = all.filter((item) => item.type === CanvasNodeType.Script);
        return {
            nameOf: (assetId: string) => {
                for (const script of scripts) {
                    const name = scriptNodeLockName(script.metadata?.scriptNameLocks, assetId, (id) => all.find((item) => item.id === id)?.title);
                    if (name) return name;
                }
                return all.find((item) => item.id === assetId)?.title;
            },
            roleOf: (assetId: string) => {
                for (const script of scripts) {
                    const role = resolveScriptAssetRole(script.metadata?.scriptAssetRoles?.[assetId]);
                    if (role) return role;
                }
                return null;
            },
        };
    }, []);

    const applyAbShotFormat = useCallback(() => {
        const targets = abShotFormatTargets;
        if (!targets.length) {
            message.warning(t("canvas.abShotFormat.empty"));
            return;
        }
        const { nameOf, roleOf } = abShotAssetLookup();
        let done = 0;
        for (const target of targets) {
            const node = nodesRef.current.find((item) => item.id === target.id);
            if (!node) continue;
            // 参考图 / 音频的编号必须与输入框 chip 同源：直接用连线到达顺序的那份引用列表。
            const orderedIds = buildNodeMentionReferences(node, nodesRef.current, connectionsRef.current)
                .filter((reference) => reference.active)
                .map((reference) => reference.nodeId);
            const text = buildAbShotPromptFromVideoNode({
                text: target.text,
                durationSeconds: target.seconds,
                orderedAssetNodeIds: orderedIds,
                allNodes: nodesRef.current,
                assetNameOf: (assetId) => nameOf(assetId),
                assetRoleOf: (assetId) => roleOf(assetId),
            });
            if (!text) continue;
            // 双写 prompt + composerContent：只写 prompt 会被旧 composer 盖回去。
            handleConfigNodeChange(target.id, { prompt: text, composerContent: text, promptSyncAt: Date.now() });
            done += 1;
        }
        if (!done) {
            message.warning(t("canvas.abShotFormat.empty"));
            return;
        }
        message.success(t("canvas.abShotFormat.done", { count: done }));
    }, [abShotAssetLookup, abShotFormatTargets, handleConfigNodeChange, message, t]);

    /** 右键菜单顶部「一键生成」作用的节点：选区里至少 2 个图片 / 视频节点才算数。 */
    const batchGenerateNodeIds = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node" || selectedNodeIds.size < 2) return [];
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const ids = Array.from(selectedNodeIds).filter((id) => isBatchGeneratableNode(byId.get(id)));
        return ids.length >= 2 ? ids : [];
    }, [contextMenu, nodes, selectedNodeIds]);

    /**
     * 右键「转换为 …」作用在**整个选区**上（用户 2026-12-06：多选视频节点批量转 MochiAni，
     * 以前只转光标下那一个）。这里给每个目标类型各自数一份：混合选区里只有「能转成这个目标的」
     * 才算数（例如同时选了图片和视频，「转为 MochiAni 节点」只数视频节点）。
     *
     * **正在生成的节点不计入** —— 它们会被批量转换跳过，菜单上的「N 个」必须等于实际会转的数量，
     * 否则用户点下去发现少转了一个。
     */
    const convertTargetCounts = useMemo(() => {
        const counts: Partial<Record<CanvasNodeType, number>> = {};
        if (!contextMenu || contextMenu.type !== "node" || selectedNodeIds.size < 2) return counts;
        const byId = new Map(nodes.map((node) => [node.id, node]));
        for (const id of selectedNodeIds) {
            const node = byId.get(id);
            if (!node || isNodeGenerating(id)) continue;
            for (const target of nodeConversionTargets(node.type)) {
                counts[target] = (counts[target] || 0) + 1;
            }
        }
        return counts;
    }, [contextMenu, isNodeGenerating, nodes, selectedNodeIds]);

    /** 批量一键生成的「错峰」定时器：离开画布时清掉，别让已经离开的页面继续偷偷提交任务。 */
    const batchGenerateTimersRef = useRef<Set<number>>(new Set());
    /**
     * 已排进错峰队列、但还没到点触发的节点。
     *
     * 🔴 15 秒间隔把「重复点击」的窗口拉长了 7 倍（2026-11-14）：点第二次「一键生成」时，前一批里
     * 还没到点的节点会被**再排一套定时器**，两个 timer 几乎同时到点、`isNodeGeneratingRef` 复核来不及
     * 拦住 → 同一个节点提交两次，又变成「一次发太多」。
     * 所以「排队中」也算忙，第二次点击直接跳过它们；但**不清上一批**（用户可能只给新增的节点补点，
     * 把上一批一起取消就更糟）。
     */
    const batchGenerateQueuedRef = useRef<Set<string>>(new Set());
    useEffect(
        () => () => {
            for (const timer of batchGenerateTimersRef.current) window.clearTimeout(timer);
            batchGenerateTimersRef.current.clear();
            batchGenerateQueuedRef.current.clear();
        },
        [],
    );

    /**
     * 批量生成：把选区里的图片 / 视频节点丢进生成队列。
     *
     * 刻意复用 `handleGenerateNode`（而不是另写一条请求链路），这样提示词上游合并、风格 / 摄像机修饰、
     * 排队与中止、状态回写全都与单点生成一模一样；每个节点各自持一个 abort controller，互不影响。
     *
     * 🔴 视频节点**逐个错开 15 秒**触发（2026-11-14 14:00 从原来的 2 秒提上来）：一次把多个
     * minimax-h3 全发出去，聚算这类渠道会同时排几条大任务 —— 画布卡、上游 504 / 取片被 reset。
     * 15 秒 = 上一条真的开始跑了才发下一条；图片不占槽位，照旧立刻发。
     */
    const handleBatchGenerate = useCallback(
        (nodeIds: string[]) => {
            const plan = buildBatchGeneratePlan({
                nodes: nodesRef.current,
                nodeIds,
                connections: connectionsRef.current,
                // 排队中 = 忙：防的是「同一节点被排两套定时器」（见 batchGenerateQueuedRef 的注释）。
                isGenerating: (nodeId: string) => isNodeGenerating(nodeId) || batchGenerateQueuedRef.current.has(nodeId),
            });
            if (!plan.items.length) {
                message.warning(t("canvas.contextMenu.batchGenerateEmpty"));
                return;
            }
            const schedule = planBatchGenerateSchedule(plan.items);
            for (const entry of schedule) {
                if (entry.delayMs <= 0) {
                    void handleGenerateNode(entry.nodeId, entry.mode, entry.prompt);
                    continue;
                }
                batchGenerateQueuedRef.current.add(entry.nodeId);
                const timer = window.setTimeout(() => {
                    batchGenerateTimersRef.current.delete(timer);
                    batchGenerateQueuedRef.current.delete(entry.nodeId);
                    // 排队期间用户可能停掉了这个节点、或又点了一次生成：到点先复核，别重复提交。
                    if (isNodeGeneratingRef.current(entry.nodeId)) return;
                    void handleGenerateNode(entry.nodeId, entry.mode, entry.prompt);
                }, entry.delayMs);
                batchGenerateTimersRef.current.add(timer);
            }
            const videoCount = plan.items.filter((item) => item.mode === "video").length;
            if (videoCount > 1) {
                message.success(
                    t("canvas.contextMenu.batchGenerateQueued", { count: plan.items.length, seconds: Math.round(BATCH_VIDEO_GENERATE_GAP_MS / 1000) }),
                );
            } else {
                message.success(t("canvas.contextMenu.batchGenerateStarted", { count: plan.items.length }));
            }
            const skipped = plan.skippedRunning + plan.skippedNoPrompt + plan.skippedType;
            if (skipped > 0) message.info(t("canvas.contextMenu.batchGenerateSkipped", { count: skipped }));
        },
        [handleGenerateNode, isNodeGenerating, message, t],
    );

    /** 右键菜单顶部「成组」作用的节点：选区里至少 2 个**非分组**节点（图片 + 文本混选也算）。 */
    const groupableNodeIds = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node" || selectedNodeIds.size < 2) return [];
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const ids = Array.from(selectedNodeIds).filter((id) => {
            const node = byId.get(id);
            return Boolean(node && isGroupableNode(node));
        });
        return ids.length >= 2 ? ids : [];
    }, [contextMenu, nodes, selectedNodeIds]);

    /**
     * 右键菜单「资产关联」作用的节点：选区里的**可承载资产池的节点**，>= 2 才出现。
     *
     * 用户 2026-11-20：「在文本节点的时候关联，以及反推视频节点关联，都能达到资产关联的效果；
     * 在脚本生成器去执行周期有点偏后了，我可能会批量跑」——
     * 所以脚本生成器、文本节点、反推视频节点都算：前者是真资产池，后两者只是**组 id 载体**，
     * 让「先做第一集、后面继续做第二集」在拆集之前就能绑进同一个池子。
     * 混选（夹着图片 / 视频 / 分组框）按类型筛掉 —— 它们没有下游可传，进组也没人读。
     */
    const scriptAssetShareTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node" || selectedNodeIds.size < 2) return [];
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const ids = Array.from(selectedNodeIds).filter((id) => isScriptAssetGroupCarrier(byId.get(id)));
        return ids.length >= 2 ? ids : [];
    }, [contextMenu, nodes, selectedNodeIds]);

    // ═════════════════════════════════════════════════════════════════════════════════════
    // 批量设置图片参数（模型 / 画幅比例 / 分辨率 / 风格）
    // ═════════════════════════════════════════════════════════════════════════════════════
    const [imageBatchOpen, setImageBatchOpen] = useState(false);
    /**
     * 作用对象：选区里的**图片节点**（正在生成的除外）—— 与视频批量同一条口径。
     *
     * 混选是常态（画布上框选一片常混着文本 / 视频），拿选区大小当目标数就会把 `quality` /
     * `size` 写到别的类型上；`size` 在视频节点上是画面比例、在图片节点上是像素尺寸，含义都不一样。
     */
    const imageBatchTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return { ids: [] as string[], skippedGenerating: 0 };
        return collectImageBatchTargets(nodes, Array.from(selectedNodeIds), { isGenerating: isNodeGenerating });
    }, [contextMenu, isNodeGenerating, nodes, selectedNodeIds]);
    /**
     * 打开弹窗时**冻结**一份目标列表（与 h3 优化 / 视频批量同一条坑）。
     * 点菜单项会先开弹窗、再 `setContextMenu(null)`，而 `imageBatchTargets` 以 contextMenu 为前提，
     * 菜单一关就变空数组 → 弹窗显示「0 个」、点应用一个都不改。
     */
    const [imageBatchSnapshot, setImageBatchSnapshot] = useState<{ ids: string[]; skippedGenerating: number }>({ ids: [], skippedGenerating: 0 });
    const openImageBatch = useCallback(() => {
        setImageBatchSnapshot(imageBatchTargets);
        setImageBatchOpen(true);
    }, [imageBatchTargets]);

    /** 图片模型下拉：与节点工具栏同一个模型目录（渠道名带在 label 里，才知道要改哪条渠道）。 */
    const imageBatchModelOptions = useMemo(
        () => selectableModelsByCapability(effectiveConfig, "image").map((value) => ({ value, label: modelOptionLabel(effectiveConfig, value) })),
        [effectiveConfig],
    );

    /**
     * 落盘：只写用户真改过的字段（空串一律不写，见 `buildImageBatchPatch`）。
     *
     * 🔴 与视频批量不同，这里**没有**「按模型族筛档位」那一步：图片节点的设置面板本身不随模型换档
     * （`ImageSettingsPanel` 的画幅 / 分辨率是固定表，muse 也只是多一行提示语）。批量里再按模型筛一遍，
     * 就会出现「面板里能选、批量里选不到」的分裂。
     *
     * 风格走 `imageBatchMetadataPatch`：它的「清空」翻译成 `styleTemplateId: undefined`，
     * 与节点面板里点「清除」写出来的是同一个状态。
     */
    const handleImageBatchApply = useCallback(
        (input: ImageBatchPatchInput) => {
            const patch = buildImageBatchPatch(input);
            if (!hasImageBatchChange(patch)) {
                message.warning(t("canvas.imageBatch.needOne"));
                return;
            }
            const metadata = imageBatchMetadataPatch(patch);
            // 用快照里的 id 而不是闭包 nodes：弹窗开着的时候后台可能刚跑完一两个节点。
            let applied = 0;
            for (const id of imageBatchSnapshot.ids) {
                handleConfigNodeChange(id, metadata);
                applied += 1;
            }
            setImageBatchOpen(false);
            if (applied) message.success(t("canvas.imageBatch.applied", { count: applied }));
            if (imageBatchSnapshot.skippedGenerating > 0) message.info(t("canvas.imageBatch.skipped", { count: imageBatchSnapshot.skippedGenerating }));
        },
        [handleConfigNodeChange, imageBatchSnapshot.ids, imageBatchSnapshot.skippedGenerating, message, t],
    );

    // ═════════════════════════════════════════════════════════════════════════════════════
    // 批量设置视频参数（模型 / 分辨率 / 比例）
    // ═════════════════════════════════════════════════════════════════════════════════════
    const [videoBatchOpen, setVideoBatchOpen] = useState(false);
    /**
     * 作用对象：选区里的**视频节点**（正在生成的除外）。
     *
     * 不能直接用选区里的所有节点 —— 画布上框选经常混着图片 / 文本，
     * 而 `vquality` / `size` 写到图片节点上就是坏数据。
     */
    const videoBatchTargets = useMemo(() => {
        if (!contextMenu || contextMenu.type !== "node") return { ids: [] as string[], skippedGenerating: 0 };
        return collectVideoBatchTargets(nodes, Array.from(selectedNodeIds), { isGenerating: isNodeGenerating });
    }, [contextMenu, isNodeGenerating, nodes, selectedNodeIds]);
    /**
     * 打开弹窗时**冻结**一份目标列表（与 h3 批量优化同一条坑）。
     *
     * 点菜单项会先开弹窗、再 `setContextMenu(null)`，而 `videoBatchTargets` 以 contextMenu 为前提，
     * 菜单一关就变空数组 → 弹窗显示「0 个」、点应用一个都不改。冻结之后也免疫
     * 「弹窗开着时选区被改」导致的列表抖动。
     */
    const [videoBatchSnapshot, setVideoBatchSnapshot] = useState<{ ids: string[]; skippedGenerating: number }>({ ids: [], skippedGenerating: 0 });
    const openVideoBatch = useCallback(() => {
        setVideoBatchSnapshot(videoBatchTargets);
        setVideoBatchOpen(true);
    }, [videoBatchTargets]);

    /** 视频模型下拉：与节点工具栏同一个模型目录（渠道名带在 label 里，才知道要改哪条渠道）。 */
    const videoBatchModelOptions = useMemo(
        () => selectableModelsByCapability(effectiveConfig, "video").map((value) => ({ value, label: modelOptionLabel(effectiveConfig, value) })),
        [effectiveConfig],
    );

    /** 「某个模型下有哪些档位」的单一来源：弹窗选模型后重算、落盘前校验，全走这一个函数。 */
    const videoBatchChoicesForModel = useCallback(
        (model: string) => {
            const config: AiConfig = { ...effectiveConfig, model };
            return {
                resolutions: videoResolutionChoicesFor(config),
                sizes: videoSizeChoicesFor(config).map((item) => ({ value: item.value, label: t(`settingsPanels.video.sizes.${item.labelKey}`) })),
                // 时长档位也走节点面板那一个函数（`videoSecondsChoicesFor`）：Muse 系返回空数组
                // （固定 10s）→ 批量落盘时按「该模型不支持」整节点跳过，而不是硬写一个后端会收掉的值。
                seconds: videoSecondsChoicesFor(config).map((value) => ({ value: String(value), label: `${value}s` })),
                // 自定义秒数上限（用户 2026-11-14）：「自行填写」那一格按这个夹取，0 = 该模型时长固定。
                // 与节点面板 `NumberInput` 的 max 同源（`videoSecondsMaxFor`），别在这里另写一套上限。
                secondsMax: videoSecondsMaxFor(config),
            };
        },
        [effectiveConfig, t],
    );

    /**
     * 模型 → 档位 的缓存表。
     *
     * 弹窗里每换一次模型都要重算档位，而 `videoResolutionChoicesFor` 要解一遍渠道 / baseUrl / 脚本
     * （`resolveModelRequestConfig` + workflow 解析）。视频模型一般十几个，一次性算好比每次选择重算划算，
     * 而且数组 identity 稳定 —— 弹窗里「换模型后旧档位自动退回保持不变」的 effect 才能只在该变的时候跑。
     */
    const videoBatchModelChoices = useMemo(() => {
        const map = new Map<string, ReturnType<typeof videoBatchChoicesForModel>>();
        for (const option of selectableModelsByCapability(effectiveConfig, "video")) map.set(option, videoBatchChoicesForModel(option));
        return map;
    }, [effectiveConfig, videoBatchChoicesForModel]);

    /** 弹窗每换一次模型就来查一次表（identity 稳定，弹窗里那个 effect 才不会每帧空跑）。 */
    const videoBatchChoicesForModelOption = useCallback((model: string) => videoBatchModelChoices.get(model) ?? null, [videoBatchModelChoices]);

    /**
     * 切模型后旧分辨率不属于新模型族时的兜底档位。
     *
     * 优先用原生 H3 workflow 自己声明的默认（U17/U30 是 720、U32 是 1080…），否则取新族里的 720p，
     * 再不行才拿第一档 —— 720p 是这套渠道里最普遍的默认值，比随手取第一档（fisher 的第一档是 480p）安全。
     */
    const videoBatchFallbackVquality = useCallback(
        (model: string) => {
            const autodl = resolveAutodlH3VideoSettingDefaults(model).vquality;
            if (autodl) return autodl;
            const native = resolveNativeH3VideoSettingDefaults(model, resolveModelScript(effectiveConfig, model)).vquality;
            if (native) return native;
            const { resolutions } = videoBatchChoicesForModel(model);
            return (resolutions.find((item) => item.value === "720") || resolutions[0])?.value || "";
        },
        [effectiveConfig, videoBatchChoicesForModel],
    );

    /**
     * 档位并集：每个节点按**它自己的模型**算可选档位，再合并。
     *
     * 🔴 这里必须逐节点算而不是拿全局配置算一次 —— 同一个选区里的视频节点可以挂完全不同的模型
     * （relay H3 有 2K、聚算只有 544/768），用全局默认算出来的表跟节点实际能提交的值对不上。
     *
     * 注意这**只是「没选模型」时的表**：用户一旦在弹窗里选了模型，档位就改用那个模型的规则
     * （`videoBatchModelChoices`），否则「选了别的模型」在弹窗里看起来毫无反应。
     */
    const videoBatchChoices = useMemo(() => {
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const resolutions: Array<Array<{ value: string; label: string }>> = [];
        const sizes: Array<Array<{ value: string; label: string }>> = [];
        const seconds: Array<Array<{ value: string; label: string }>> = [];
        /**
         * 自定义秒数上限取选区里的**最大值**：混选时只要有一个节点允许填 30s，那一格就允许填 30s；
         * 真正落盘前 `planVideoBatchPatches` 会按每个节点自己的上限再筛（超了的那几个节点跳过）。
         */
        let secondsMax = 0;
        for (const id of videoBatchSnapshot.ids) {
            const node = byId.get(id);
            if (!node) continue;
            const choices = videoBatchChoicesForModel(resolveModelForCapability(effectiveConfig, node.metadata?.model, "video"));
            resolutions.push(choices.resolutions);
            sizes.push(choices.sizes);
            seconds.push(choices.seconds);
            secondsMax = Math.max(secondsMax, choices.secondsMax);
        }
        return { resolutions: unionChoices(resolutions), sizes: unionChoices(sizes), seconds: unionChoices(seconds), secondsMax };
    }, [effectiveConfig, nodes, videoBatchChoicesForModel, videoBatchSnapshot.ids]);

    /**
     * 落盘：只写用户真改过的字段，并按**每个节点自己的（切换后的）模型**筛一遍。
     *
     * 支持性判断要对「切换后的模型」算：用户可能同时把模型改成 X、分辨率改成 X 支持但旧模型不支持的档位，
     * 拿旧模型判断会把这些节点全跳过。
     *
     * 逐节点出 patch（`planVideoBatchPatches`）而不是所有节点共用一份：只换模型时，每个节点原来的
     * `vquality` 不一样，要不要按新族兜底、兜到哪一档都不一样 —— 留着旧族的档位，面板上会是一个
     * 一个都点不亮的假值，提交时又会被后端静默收掉。
     */
    const handleVideoBatchApply = useCallback(
        (input: VideoBatchPatchInput) => {
            const patch = buildVideoBatchPatch(input);
            if (!hasVideoBatchChange(patch)) {
                message.warning(t("canvas.videoBatch.needOne"));
                return;
            }
            // 用 ref 而不是闭包里的 nodes：弹窗开着的时候后台批量任务可能刚跑完一两个节点（状态/内容变了）。
            const byId = new Map(nodesRef.current.map((node) => [node.id, node]));
            const targets = videoBatchSnapshot.ids.map((id) => ({ id, vquality: String(byId.get(id)?.metadata?.vquality ?? "") }));
            const plan = planVideoBatchPatches(targets, patch, {
                modelOf: (id) => resolveModelForCapability(effectiveConfig, byId.get(id)?.metadata?.model, "video"),
                choicesForModel: videoBatchChoicesForModel,
                fallbackVqualityForModel: videoBatchFallbackVquality,
            });
            for (const id of plan.applyIds) {
                const nodePatch = plan.patches.get(id);
                if (nodePatch) handleConfigNodeChange(id, nodePatch);
            }
            setVideoBatchOpen(false);
            if (plan.applyIds.length) message.success(t("canvas.videoBatch.applied", { count: plan.applyIds.length }));
            const skipped = plan.skippedIds.length + videoBatchSnapshot.skippedGenerating;
            if (skipped > 0) message.info(t("canvas.videoBatch.skipped", { count: skipped }));
        },
        [effectiveConfig, handleConfigNodeChange, message, t, videoBatchChoicesForModel, videoBatchFallbackVquality, videoBatchSnapshot.ids, videoBatchSnapshot.skippedGenerating],
    );

    /**
     * 把选区打成一个分组框。
     *
     * 只做两件事：按包围盒摆一个框 + 给成员挂 `metadata.groupId`，**成员位置一个都不动**
     * （成组不该打乱用户排好的版）。组本身和普通节点一样能连线：连它 = 连它里面的每一个成员
     * （`resolveConnectionPairs` 会把组端点展开成全体成员），所以下游一次就能取到组里的
     * 全部图片和文本；成员自己的连线照旧，单独取某一个不受影响。
     */
    const handleGroupSelected = useCallback(
        (nodeIds: string[]) => {
            const members = collectGroupMembers(nodesRef.current, nodeIds);
            const frame = resolveGroupFrame(members);
            if (!frame || members.length < 2) {
                message.warning(t("canvas.contextMenu.groupEmpty"));
                return;
            }
            // 工厂收的是**中心点**、且用默认尺寸；这里必须整份覆盖成包围盒算出来的左上角 + 真实尺寸。
            const groupNode: CanvasNodeData = {
                ...createCanvasNode(CanvasNodeType.Group, { x: 0, y: 0 }),
                position: frame.position,
                width: frame.width,
                height: frame.height,
            };
            const memberIds = new Set(members.map((member) => member.id));
            // 组框要**垫在成员下面**（数组靠前 = 渲染靠后）：追加到末尾会让半透明的组框盖在成员上方，
            // 成员看着发灰。插到第一个成员的位置，成员就整个露在框上，框的空白区照样能拖。
            setNodes((prev) => {
                const next = attachNodesToGroup(prev, memberIds, groupNode.id);
                const firstMemberIndex = next.findIndex((node) => memberIds.has(node.id));
                next.splice(firstMemberIndex < 0 ? next.length : firstMemberIndex, 0, groupNode);
                return next;
            });
            // 成组后选中这个组：紧接着按 X 就能把它连到下游，一步取到整组内容。
            setSelectedNodeIds(new Set([groupNode.id]));
            setSelectedConnectionId(null);
            message.success(t("canvas.contextMenu.groupCreated", { count: members.length }));
        },
        [message, t],
    );

    const imageContextHandlers = useMemo<ImageToolHandlers>(
        () => ({
            onUpload: (node) => handleUploadRequest(node.id),
            onToggleFreeResize: (node) => toggleNodeFreeResize(node.id),
            onScale: (node) => setScaleNodeId(node.id),
            onResetSize: (node) => resetSelectedNodesToOriginalSize([node.id]),
            onMaskEdit: (node) => setMaskEditNodeId(node.id),
            onAnnotate: (node) => {
                if (!node.metadata?.content) {
                    handleUploadRequest(node.id);
                    return;
                }
                setAnnotateNodeId(node.id);
            },
            onCrop: (node) => setCropNodeId(node.id),
            onSplit: (node) => setSplitNodeId(node.id),
            onUpscale: openImageUpscale,
            onSuperResolve: (node) => setSuperResolveNodeId(node.id),
            onAngle: (node) => setAngleNodeId(node.id),
            onPanorama: (node) => setPanoramaNodeId(node.id),
            onAdjust: (node) => setAdjustNodeId(node.id),
            onViewImage: handleNodeViewImage,
            onCopyPrompt: (node) => {
                const prompt = node.metadata?.prompt?.trim();
                if (!prompt) {
                    message.warning(t("canvas.nodeToolbar.noPrompt"));
                    return;
                }
                copyText(prompt, t("common.promptCopied"));
            },
            onReversePrompt: createImageReversePromptNodes,
        }),
        [copyText, createImageReversePromptNodes, handleNodeViewImage, handleUploadRequest, message, openImageUpscale, resetSelectedNodesToOriginalSize, t, toggleNodeFreeResize],
    );

    // Stable callback references for CanvasNode props. Inline arrow functions here would be
    // recreated on every parent render and defeat CanvasNode's React.memo, re-rendering every
    // node on every interaction (a major source of lag on dense canvases).
    const handleChatModelChange = useCallback((nodeId: string, model: string) => handleConfigNodeChange(nodeId, { model }), [handleConfigNodeChange]);
    const handleChatImageModelChange = useCallback((nodeId: string, model: string) => handleConfigNodeChange(nodeId, { imageModel: model }), [handleConfigNodeChange]);
    const handleChatModesChange = useCallback((nodeId: string, options: { text: boolean; image: boolean }) => handleConfigNodeChange(nodeId, { chatTextEnabled: options.text, chatImageEnabled: options.image }), [handleConfigNodeChange]);
    // 「Agent 写词 + 出图」：写 false 也要落盘（关掉是一种明确状态），所以不能用 undefined 省略。
    const handleChatImageUseAgentPromptChange = useCallback((nodeId: string, enabled: boolean) => handleConfigNodeChange(nodeId, { chatImageUseAgentPrompt: enabled }), [handleConfigNodeChange]);
    const handleChatSkillsChange = useCallback((nodeId: string, skillIds: string[]) => handleConfigNodeChange(nodeId, { chatSkillIds: skillIds }), [handleConfigNodeChange]);
    /**
     * 画布配置弹窗：写回对话节点，并把改动同步到与本对话连线关联的生图 / 生视频节点
     * （双向连线都算；正在生成的节点跳过，避免中途改参）。
     */
    const handleChatCanvasGenSettingsChange = useCallback(
        (chatNodeId: string, patch: ChatCanvasGenSettingsPatch) => {
            const keys = Object.keys(patch) as Array<keyof ChatCanvasGenSettingsPatch>;
            if (!keys.length) return;

            const imagePatch: Partial<CanvasNodeData["metadata"]> = {};
            const videoPatch: Partial<CanvasNodeData["metadata"]> = {};
            if ("chatCanvasImageModel" in patch) imagePatch.model = String(patch.chatCanvasImageModel || "");
            if ("chatCanvasImageSize" in patch) imagePatch.size = String(patch.chatCanvasImageSize || "");
            if ("chatCanvasImageQuality" in patch) imagePatch.quality = String(patch.chatCanvasImageQuality || "");
            if ("chatCanvasVideoModel" in patch) videoPatch.model = String(patch.chatCanvasVideoModel || "");
            if ("chatCanvasVideoSize" in patch) videoPatch.size = String(patch.chatCanvasVideoSize || "");
            if ("chatCanvasVideoVquality" in patch) videoPatch.vquality = String(patch.chatCanvasVideoVquality || "");
            // 风格对生图 / 生视频都生效，与图片节点同款字段。
            if ("chatCanvasStyleTemplateId" in patch) {
                const styleTemplateId = String(patch.chatCanvasStyleTemplateId || "");
                imagePatch.styleTemplateId = styleTemplateId;
                videoPatch.styleTemplateId = styleTemplateId;
            }

            const syncImage = Object.keys(imagePatch).length > 0;
            const syncVideo = Object.keys(videoPatch).length > 0;
            const linked = collectChatLinkedMediaNodeIds(chatNodeId, nodesRef.current, connectionsRef.current);

            const apply = (item: CanvasNodeData): CanvasNodeData => {
                if (item.id === chatNodeId) return applyNodeConfigPatch(item, patch);
                if (isNodeGeneratingRef.current(item.id)) return item;
                if (syncImage && linked.imageIds.has(item.id)) return applyNodeConfigPatch(item, imagePatch);
                if (syncVideo && linked.videoIds.has(item.id)) return applyNodeConfigPatch(item, videoPatch);
                return item;
            };
            nodesRef.current = nodesRef.current.map(apply);
            setNodes((prev) => prev.map(apply));
        },
        [],
    );
    // 解绑时写 undefined 会被 patch 忽略，所以显式落成空串再在读取侧当「无 agent」处理。
    const handleChatAgentChange = useCallback((nodeId: string, agentId: string | undefined) => handleConfigNodeChange(nodeId, { agentId: agentId || "" }), [handleConfigNodeChange]);
    const handleDeleteChatMessage = useCallback(
        (nodeId: string, messageId: string) => {
            const target = nodesRef.current.find((node) => node.id === nodeId);
            const deleted = target?.metadata?.messages?.find((message) => message.id === messageId);
            if (target?.metadata?.status === NODE_STATUS_LOADING && deleted?.role === "assistant") {
                stopGenerationForNode(nodeId);
            }
            setNodes((prev) =>
                prev.map((node) => {
                    if (node.id !== nodeId) return node;
                    const messages = (node.metadata?.messages || []).filter((message) => message.id !== messageId);
                    const clearLoading = node.metadata?.status === NODE_STATUS_LOADING && deleted?.role === "assistant";
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            messages,
                            ...(clearLoading ? { status: NODE_STATUS_IDLE, errorDetails: undefined } : {}),
                        },
                    };
                }),
            );
        },
        [stopGenerationForNode],
    );
    const handleInsertChatImage = useCallback((image: CanvasAssistantImage) => void insertAssistantImage(image), [insertAssistantImage]);

    const handleToggleChatDock = useCallback((nodeId: string) => {
        setDockedChatNodeId((current) => (current === nodeId ? null : nodeId));
        setSelectedNodeIds(new Set([nodeId]));
        setSelectedConnectionId(null);
    }, []);

    const dockedChatNode = useMemo(
        () => (dockedChatNodeId ? nodes.find((node) => node.id === dockedChatNodeId && node.type === CanvasNodeType.Chat) || null : null),
        [dockedChatNodeId, nodes],
    );

    useEffect(() => {
        if (dockedChatNodeId && !nodes.some((node) => node.id === dockedChatNodeId && node.type === CanvasNodeType.Chat)) {
            setDockedChatNodeId(null);
        }
    }, [dockedChatNodeId, nodes]);

    /**
     * 对话气泡「引用」：把图片变成可 @ 的画布资源（必要时建节点 + 连回对话），并返回 mention 条目。
     * 已连线的图直接从当前 refs 算出标签，避免只插正文却解析不到参考图。
     */
    const handleResolveChatImageReference = useCallback(
        async (chatNodeId: string, image: CanvasAssistantImage): Promise<CanvasResourceReference | null> => {
            let sourceId = String(image.sourceNodeId || "").trim();
            if (sourceId && !nodesRef.current.some((node) => node.id === sourceId)) sourceId = "";

            if (!sourceId) {
                const chatNode = nodesRef.current.find((node) => node.id === chatNodeId);
                const anchor = chatNode
                    ? { x: chatNode.position.x + (chatNode.width || 320) + 40, y: chatNode.position.y }
                    : screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);

                if (image.kind === "video") {
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                    const nextSize = fitNodeSize(spec.width, spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    sourceId = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                    const node: CanvasNodeData = {
                        id: sourceId,
                        type: CanvasNodeType.Video,
                        title: image.prompt.slice(0, 32) || t("canvas.chat.generatedVideo"),
                        position: anchor,
                        width: nextSize.width,
                        height: nextSize.height,
                        metadata: {
                            content: image.dataUrl,
                            storageKey: image.storageKey,
                            thumbnailContent: image.thumbnailUrl,
                            prompt: image.prompt,
                            status: NODE_STATUS_SUCCESS,
                        },
                    };
                    nodesRef.current = [...nodesRef.current, node];
                    setNodes(nodesRef.current);
                } else {
                    const storedImage = image.storageKey
                        ? { url: image.dataUrl, storageKey: image.storageKey, width: 1, height: 1, bytes: 0, mimeType: "image/png" }
                        : await uploadGeneratedImage(image);
                    const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
                    const config = fitNodeSize(meta.width, meta.height);
                    sourceId = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                    const node: CanvasNodeData = {
                        id: sourceId,
                        type: CanvasNodeType.Image,
                        title: image.prompt.slice(0, 32) || t("canvas.chat.generatedImage"),
                        position: anchor,
                        width: config.width,
                        height: config.height,
                        metadata: { ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }), prompt: image.prompt, status: NODE_STATUS_SUCCESS },
                    };
                    nodesRef.current = [...nodesRef.current, node];
                    setNodes(nodesRef.current);
                }

                // 回写气泡 sourceNodeId，下次引用不用再物化。
                setNodes((prev) => {
                    const next = prev.map((node) => {
                        if (node.id !== chatNodeId) return node;
                        const messages = (node.metadata?.messages || []).map((message) => ({
                            ...message,
                            images: (message.images || []).map((item) => (item.id === image.id ? { ...item, sourceNodeId: sourceId } : item)),
                        }));
                        return { ...node, metadata: { ...node.metadata, messages } };
                    });
                    nodesRef.current = next;
                    return next;
                });
            }

            const linked = connectionsRef.current.some((connection) => connection.fromNodeId === sourceId && connection.toNodeId === chatNodeId);
            if (!linked) {
                const pairs = resolveConnectionPairs(sourceId, chatNodeId, nodesRef.current, "source");
                const existing = new Set(connectionsRef.current.map((connection) => `${connection.fromNodeId}->${connection.toNodeId}`));
                const additions = (pairs.length ? pairs : [{ fromNodeId: sourceId, toNodeId: chatNodeId }])
                    .filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`))
                    .map((pair) => ({ id: nanoid(), ...pair }));
                if (additions.length) {
                    connectionsRef.current = [...connectionsRef.current, ...additions];
                    setConnections(connectionsRef.current);
                }
            }

            const chatNode = nodesRef.current.find((node) => node.id === chatNodeId);
            if (!chatNode) return null;
            return (
                buildNodeMentionReferences(chatNode, nodesRef.current, connectionsRef.current)
                    .filter((reference) => reference.nodeId !== chatNodeId)
                    .find((reference) => reference.nodeId === sourceId) || null
            );
        },
        [screenToCanvas, size.height, size.width, t],
    );

    const handleEditText = useCallback((node: CanvasNodeData) => setTextEditNodeId(node.id), []);
    const handleAnnotate = useCallback(
        (node: CanvasNodeData) => {
            if (!node.metadata?.content) {
                handleUploadRequest(node.id);
                return;
            }
            setAnnotateNodeId(node.id);
        },
        [handleUploadRequest],
    );

    const handleNodeSchedule = useCallback((nodeId: string, at: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scheduledAt: at } } : node)));
    }, []);

    const handleCancelNodeSchedule = useCallback((nodeId: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scheduledAt: undefined } } : node)));
    }, []);

    /**
     * 分镜表一次生成的结局。`ok=false` 时 `error` 是给用户看的原因；
     * `cancelled` = 用户点了停止 / 被超时 abort / 前置条件不满足（不算「报错」，不该触发换模型重试）。
     */
    type ScriptGenerationOutcome = { ok: boolean; cancelled?: boolean; error?: string; rows?: number };

    // 脚本生成：走文本模型通道（与 Chat 节点同一条 requestImageQuestion），把分镜表 system prompt +
    // 结构化任务发给模型，边流边把原始文本写进 scriptRaw，结束后解析成 scriptRows。
    /**
     * 脚本节点三段的**实际取值**：一律按**此刻**的词库 / 技能库重新解析（用户 2026-11-08 报障）。
     *
     * 改造前这里直接读 `sourceNode.metadata?.scriptSystemPrompt / scriptAssetPrompt / scriptShotPrompt`，
     * 那三个字段是「节点建好时从词库预填进去的快照」—— 用户在设置里改了词条，节点上还是老正文，
     * 生成出来的角色 / 场景描述全是老口径，即用户说的「固定化」。
     *
     * 现在只有用户在「自定义提示词」弹窗里存过**与词库不同**的内容（`scriptPromptPins`）才用节点那份，
     * 其余一律跟随实时词库（判定细节见 `resolveScriptPromptValues`）。
     * ⚠️ 所有脚本生成入口（整表生成 / 单镜重生成 / 补资产描述）都必须经过这一个函数，别再各读各的 metadata。
     */
    const resolveScriptPromptsOf = useCallback(
        (sourceNode: CanvasNodeData) =>
            resolveScriptPromptValues({
                scheme: sourceNode.metadata?.scriptScheme,
                textPrompts: effectiveConfig.textPrompts,
                skills: chatSkillPacks,
                pins: sourceNode.metadata?.scriptPromptPins,
                stored: {
                    system: sourceNode.metadata?.scriptSystemPrompt,
                    asset: sourceNode.metadata?.scriptAssetPrompt,
                    shot: sourceNode.metadata?.scriptShotPrompt,
                },
            }),
        [chatSkillPacks, effectiveConfig.textPrompts],
    );

    const runScriptGeneration = useCallback(
        async (nodeId: string, overrides?: { scriptSource?: string; scriptPrompt?: string; model?: string }): Promise<ScriptGenerationOutcome> => {
            const sourceNode = nodesRef.current.find((item) => item.id === nodeId);
            if (!sourceNode || sourceNode.type !== CanvasNodeType.Script) return { ok: false, cancelled: true };
            if (isNodeGenerating(nodeId)) return { ok: false, cancelled: true };
            // 三段提示词按**此刻**的词库解析（不再读节点上的旧快照，见 `resolveScriptPromptsOf`）。
            const scriptPrompts = resolveScriptPromptsOf(sourceNode);
            const manualSource = (overrides?.scriptSource ?? sourceNode.metadata?.scriptSource ?? "").trim();
            // 输出格式预设：决定系统提示词、任务书措辞与解析用的列定义（见 constant/story-script.ts）。
            const presetId = resolveStoryScriptPresetId(sourceNode.metadata?.scriptPreset);
            // 每镜时长（5 秒上限 / 10 / 15 秒锁定 / 不限制）：写进任务书，要求模型按这个长度规划镜头。
            // 口径由「视频分段」决定：单镜 = 每镜自己就是 N 秒成片；合并 = 连续几镜合计 N 秒。
            const segmentSeconds = sourceNode.metadata?.scriptSegmentSeconds;
            const mergeMode = resolveStoryScriptMergeMode(sourceNode.metadata?.scriptMergeMode);
            const context = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, "");
            const sourceText = manualSource || context.prompt.trim();
            // 连线上游的「角色」图片（「角色生成分镜脚本」建出来的角色图）作为角色参考，名字取节点标题，
            // 与分镜表里的角色字段对齐；只有图片、没有剧本正文时也允许生成。
            // 场景 / 道具 / 站位图同样作为多模态输入喂给模型，但**不写进角色参考名单**，免得模型把
            // 「办公室」当成一个人物。
            const assetRoleOf = (assetNodeId: string) => resolveScriptAssetRole(sourceNode.metadata?.scriptAssetRoles?.[assetNodeId]);
            const linkedImageInputs = buildNodeGenerationInputs(nodeId, nodesRef.current, connectionsRef.current).filter((input) => input.type === "image");
            const characterRefs = linkedImageInputs
                .filter((input) => assetRoleOf(input.nodeId) === "character")
                .map((input) => input.title.trim())
                .filter(Boolean)
                .join("、");
            /**
             * 道具图 = 剧本「主要产品展示主题」（用户 2026-12-04）：
             * 连进来并标成道具的图，名字写进任务书，要求模型围着这些产品写展示向剧本。
             * 未分类的图不塞进来 —— 避免角色定妆图被误当成产品。
             */
            const productThemeRefs = linkedImageInputs
                .filter((input) => assetRoleOf(input.nodeId) === "prop")
                .map((input) => input.title.trim())
                .filter(Boolean);
            const userPrompt = (overrides?.scriptPrompt ?? sourceNode.metadata?.scriptPrompt ?? "").trim();
            const productThemeBlock = productThemeRefs.length
                ? `主要产品展示主题（请以这些道具作为剧本核心产品 / 展示主体，道具列优先使用完全一致的名字）：${productThemeRefs.join("、")}`
                : "";
            const mergedPrompt = [userPrompt, productThemeBlock].filter(Boolean).join("\n\n");
            if (!sourceText && !context.referenceImages.length) {
                message.warning(t("canvas.scriptNode.sourceRequired"));
                return { ok: false, cancelled: true };
            }
            const task = buildStoryScriptTask({
                sourceText,
                prompt: mergedPrompt || undefined,
                characterRefs,
                preset: presetId,
                segmentSeconds,
                mergeMode,
                // 两路专项自定义要求：资产一套、分镜提示词一套（用户要求分开控制，互不影响）。
                assetPrompt: scriptPrompts.asset,
                shotPrompt: scriptPrompts.shot,
                // 同名资产只在首现镜写全描述 → 输出变短，整表生成更快。
                assetDedupe: true,
                // 资产精简（节点级 `scriptAssetMountMode`，缺省 strict）：别把群演 / 背景小物 / 备选场景
                // 写进资产列 —— 每写一个名字就多一张资产图，也会被铺链路挂到那一镜上。
                assetLean: resolveScriptAssetMountMode(sourceNode.metadata?.scriptAssetMountMode) === "strict",
            });
            /**
             * 方案 = 第四套（影视分镜导演）时，任务书**末尾**再压一段「`video_motion_prompt` 只能是八段标签块」；
             * 第五套（muse 长视频）压「只能是一整段 10 秒视频脚本」；第六套（鬼怪光影全流程）压
             * 「只能是 `———— 镜头N｜起—止秒` 整段光影脚本」。这三套的 system 来自用户词库 / 技能库，
             * 只说清楚了图像段怎么写、没说这一列放什么；而任务书里还带着第一套的 6 段 / `[时长：Xs]`
             * —— 两头一夹，模型就把八行标签块塞进视频列。任务书末尾 + system 末尾双挂，只挂一处压不住。
             */
            const wholeSchemeId = resolveScriptSchemeId(sourceNode.metadata?.scriptScheme);
            const directorScheme = wholeSchemeId === "director";
            const museScheme = wholeSchemeId === "muse";
            const ghostScheme = wholeSchemeId === "ghost";
            /** 第七套（魔漫 15 秒分镜）：视频列是按时间码分段的 `0.00—1.50：【景别，运镜】…`。 */
            const momanScheme = wholeSchemeId === "moman";
            /** 第八套（麻薯 · 分镜组）：视频列是 `### 【分镜组N】（0—15秒）` + 组级四块 + 组内逐镜块。 */
            const mashuScheme = wholeSchemeId === "mashu";
            /** 第九套（不执行视频方案）：不挂 4~8 套格式；生成后把用户视频提示词原文灌进 shot / video 列。 */
            const novideoScheme = wholeSchemeId === "novideo";
            const directorFormatHint = buildStoryScriptSchemeFormatHint(sourceNode.metadata?.scriptScheme);
            /**
             * 「成片总时长」（用户 2026-11-09 / 2026-11-11 第 01 条）：反推节点上选的秒数会落到
             * `scriptTotalSeconds`；脚本节点「输入」视图也能直接改同一个键。这里把它压成任务书末尾的
             * 一段硬要求 —— 镜数与台词量都按这个数字来，不再按模型的「一条短片」惯性铺 1 分钟。
             *
             * **没设也照样有默认 30 秒**（`buildScriptTotalSecondsBlockFromMetadata` 内部走
             * `resolveScriptTotalSeconds`）：界面上明明写着 30 秒，就不能让后端当「没限制」处理，
             * 否则又是「设置没生效」。只有用户显式点了「不限制」才返回空串。
             */
            const totalSecondsBlock = buildScriptTotalSecondsBlockFromMetadata(sourceNode.metadata);
            const scriptTask = [directorFormatHint ? `${task}\n\n${directorFormatHint}` : task, totalSecondsBlock].filter(Boolean).join("\n\n");
            /**
             * 用户贴进来的「模版」有两种位置，两种都要「照抄结构」而不是拆成括号链：
             *  ① 源内容本身就是逐镜标签块（`- **首帧图片提示词**：…`）；
             *  ② 「分镜提示词自定义要求」里直接写了一整套字段清单 / 长段范文。
             * 这两种情形都必须把预设 system prompt 里的「8 段 / 6 段 / `[a] + [b]` 链式」**显式作废**——
             * 只在任务书里写「以上不适用」压不住（模型对 system prompt 的服从度更高）。
             */
            const scriptSystemPrompt = resolveScriptSystemPrompt(presetId, scriptPrompts.system, {
                verbatimTemplate: hasStoryScriptShotTemplate(sourceText),
                customShotFormat: hasScriptGenerationPrompt(scriptPrompts.shot),
                // 三套方案通用：第二 / 第三套的 system 是用户词库文本，只能靠这段追加去重规则。
                assetDedupe: true,
                // 第四套：压上「video_motion_prompt 只能是八段标签块」（见 STORY_SCRIPT_DIRECTOR_VIDEO_FORMAT）。
                directorScheme,
                // 第五套：压上「video_motion_prompt 只能是一整段长视频脚本」（见 STORY_SCRIPT_MUSE_VIDEO_FORMAT）。
                museScheme,
                // 第六套：压上「只能是 `———— 镜头N｜起—止秒` 整段光影脚本」（见 STORY_SCRIPT_GHOST_VIDEO_FORMAT）。
                ghostScheme,
                // 第七套：压上「只能是 `0.00—1.50：【景别，运镜】…` 时间码分段」（见 STORY_SCRIPT_MOMAN_VIDEO_FORMAT）。
                momanScheme,
                // 第八套：压上「只能是 `### 【分镜组N】（起—止秒）` + 组级四块 + 组内逐镜块」（见 STORY_SCRIPT_MASHU_VIDEO_FORMAT）。
                mashuScheme,
            });
            const textNode = { ...sourceNode, metadata: { ...sourceNode.metadata, generationMode: "text" as const } };
            const baseTextConfig = buildGenerationConfig(effectiveConfig, textNode, "text");
            /**
             * `overrides.model` = 「一键视频」在分镜表报错后用指定模型（`deepseek-flash(deepseek)`）重跑一次。
             * 只覆盖 `model`：渠道 / baseUrl / apiKey 仍走 `resolveModelRequestConfig` 的统一咽喉，
             * 绝不在这里按「渠道名」手拼。
             */
            const textConfig = overrides?.model ? { ...baseTextConfig, model: overrides.model } : baseTextConfig;
            if (!isAiConfigReady(textConfig, textConfig.model)) {
                openConfigDialog(true);
                return { ok: false, cancelled: true };
            }
            const controller = new AbortController();
            startGenerationRequest(nodeId, nodeId, nodeId, controller);
            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "loading", scriptRaw: "", errorDetails: undefined } } : node)));
            try {
                // 连线参考图作为多模态输入喂给视觉模型；hydrate 会把画布资源转成可发送的 dataUrl。
                const hydrated = context.referenceImages.length ? await hydrateNodeGenerationContext(context) : context;
                const userContent: AiTextMessage["content"] = hydrated.referenceImages.length
                    ? [{ type: "text" as const, text: scriptTask }, ...hydrated.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))]
                    : scriptTask;
                const answer = await requestImageQuestion(
                    textConfig,
                    [
                        { role: "system", content: scriptSystemPrompt },
                        { role: "user", content: userContent },
                    ],
                    (streamed) => setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptRaw: streamed } } : node))),
                    { signal: controller.signal },
                );
                if (controller.signal.aborted) return { ok: false, cancelled: true };
                let parsed = parseStoryScriptOutput(answer, presetId);
                let lastAnswer = answer;
                /**
                 * 上游 200 但**正文为空**时先重发一次（同一份提示词，什么都不改）。
                 *
                 * 2026-11-12 报障：第七套一点就弹「无法解析为分镜表结构…模型返回开头：没有返回内容」。
                 * 那句「没有返回内容」其实是 `requestImageQuestion` 给空正文的兜底文案，被解析器当成模型
                 * 原文去解析了，所以看起来像「格式不对」，实际是「模型一个字都没回」。空正文多半是上游
                 * 瞬时抖动（中转把请求吞了 / 思考预算吃光），原样重发的命中率不低；两遍都空才按空返回报错。
                 */
                let emptyRetried = false;
                if (!parsed.ok && isEmptyChatAnswer(answer)) {
                    emptyRetried = true;
                    const retried = await requestImageQuestion(
                        textConfig,
                        [
                            { role: "system", content: scriptSystemPrompt },
                            { role: "user", content: userContent },
                        ],
                        (streamed) => setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptRaw: streamed } } : node))),
                        { signal: controller.signal },
                    );
                    if (controller.signal.aborted) return { ok: false, cancelled: true };
                    lastAnswer = retried;
                    parsed = parseStoryScriptOutput(retried, presetId);
                }
                /**
                 * 模型反问而不是出表（`{ rows: [], clarification: "…" }`）时**自动重试一次**。
                 * 2026-11-05 实样：源稿 31 镜、任务书却硬写「必须 19 行」，模型判定冲突 →
                 * 每点一次都弹同一句「生成失败」。根因（模版误判 / 镜号重复）已在任务书侧修掉，
                 * 这里再加一层「压死反问」的保险：第二遍直接在末尾命令它按源稿出表。
                 */
                if (!parsed.ok && parsed.needsClarification) {
                    const retryTask = `${scriptTask}\n\n⚠️ 不要再反问、不要再要求确认：直接按源内容的实际镜头输出完整表格（JSON 的 \`rows\` 数组，\`shot_no\` 从 1 起连续递增），把这一句疑问写进 \`title\` 尾部。`;
                    const retryContent: AiTextMessage["content"] = hydrated.referenceImages.length
                        ? [{ type: "text" as const, text: retryTask }, ...hydrated.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))]
                        : retryTask;
                    const retried = await requestImageQuestion(
                        textConfig,
                        [
                            { role: "system", content: scriptSystemPrompt },
                            { role: "user", content: retryContent },
                        ],
                        (streamed) => setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptRaw: streamed } } : node))),
                        { signal: controller.signal },
                    );
                    if (controller.signal.aborted) return { ok: false, cancelled: true };
                    lastAnswer = retried;
                    parsed = parseStoryScriptOutput(retried, presetId);
                }
                if (!parsed.ok) {
                    /**
                     * 空正文单独报一句：`parsed.error` 的写法（「无法解析为分镜表结构…模型返回开头：没有返回内容」）
                     * 会让人以为又是格式问题，去改方案 / 改提示词，白折腾。空返回要的是「换模型 / 精简提示词」。
                     */
                    const errorText = isEmptyChatAnswer(lastAnswer)
                        ? [
                              `模型这轮没有返回任何正文（上游 200 但 content 为空${emptyRetried ? "，已自动重发 1 次仍为空" : ""}）—— 不是 JSON / 表格解析的问题，改输出格式没用。`,
                              `诊断：模型 ${textConfig.model}｜方案 ${wholeSchemeId}｜system ${scriptSystemPrompt.length} 字｜任务书 ${scriptTask.length} 字｜参考图 ${hydrated.referenceImages.length} 张`,
                              `建议：① 换一个通用文本模型重试（deepseek / gemini-2.5-pro 这类）；② 上面 system 字数明显偏大（>2 万字）时，精简「自定义系统提示词」或「分镜提示词」再试；③ 带了多张参考图时先删到 1~2 张。`,
                          ].join("\n")
                        : parsed.error;
                    setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "error", errorDetails: errorText, scriptRaw: lastAnswer } } : node)));
                    message.error(t("canvas.scriptNode.parseFailed"));
                    return { ok: false, error: errorText };
                }
                /**
                 * 源内容是「逐镜标签模版」时，三列提示词以**模版原文**为准（模型照搬的执行率不是 100%，
                 * 而用户要的是贴什么填什么）。资产描述类列不在覆盖范围内 —— 仍由模型按「资产部分自定义要求」
                 * 生成，这样「三列照搬」就不会把资产提示词一起打空。没识别到模版时原样返回。
                 */
                const parsedRows = applyStoryScriptTemplateOverlay(parsed.rows, sourceText, presetId);
                /**
                 * 资产描述去重兜底：system 里已经要求「同名资产只在首现镜写全」，但模型不一定 100% 服从
                 * （第二 / 第三套方案尤其如此）。这里再按名字归一化清一遍重复描述 —— 名字列不动，
                 * 所以图位 / 资产锁 / 铺链路不受影响；描述为空的行，表格会给「（同第 N 镜）」占位，
                 * 逐格「AI 生成」也会回填首现镜的描述（`findStoryScriptAssetDescription`）。幂等。
                 */
                /**
                 * 出场角色兜底（用户 2026-11-08 第 15 条）：「5 人一起合拍，分镜表只认说话的那 2 个人」。
                 *
                 * 提示词侧已经写了硬规则（`STORY_SCRIPT_CAST_COMPLETENESS_HINT` + system 里的
                 * `## Character consistency`），但模型仍会漏 —— 这里用一条**不会瞎编**的确定性规则补：
                 * 只要这个人的名字在**本镜自己的画面描述 / 分镜提示词 / 动作 / 站位**里字面出现过
                 * （`dialogue` 不算：「苏晚呢？」提到的人不一定在画里），而角色列里没有他，就补进去。
                 * 顺带把「场景列为空」的镜头沿用上一个镜头的场景名（同场次连续镜头不该丢场景）。
                 *
                 * 第 17 条起把**源剧本自己的段头**也喂进去（`sourceText`）：
                 * `【场景】…/【人物】…/【道具】…` 是作者写死的这一段 15 秒的资产清单 —— 这一段拆成 3 镜，
                 * 每镜都得有这些人 / 这个场景 / 这些道具，不再靠模型「记不记得」。
                 */
                const castRows = backfillStoryScriptCastNames(parsedRows, presetId, { sourceText });
                const dedupedRows = dedupeStoryScriptAssetDescriptions(castRows.rows, presetId);
                /**
                 * 第四套方案：把 `video_motion_prompt` 确定性收敛成八段标签块。
                 * 模版在场时上面那层覆盖已经给了逐字原文（本函数幂等，合规就一个字都不动）；
                 * 模版不在场（用户只贴剧本）时，模型经常把图像段塞进视频列 → 这里按行内各列重新组装，
                 * 保证表格里看到的永远是 `- **时长：**…` 那种八行块，而不是「像拼出来的」一段话。
                 *
                 * 第五套（muse）：反过来 —— 这一列的**唯一合法形态是整段长视频脚本**
                 * （`### 视频一（10秒）` + 参考生视频 / 共享环境与光线 / 时间轴 / Negative prompt；
                 * 这一套是参考生视频、已给设定图，所以没有 `角色设定：` 段）。
                 * 模型不听话时吐了八段标签块，就在这里按语义槽重组成整段脚本。
                 * 第六套（ghost）：这一列要 `———— 镜头N｜起—止秒` 的整段光影脚本 —— 源内容里
                 * 贴了用户那份全片分镜时按镜号整段填入；没有就保留模型按格式段生成的内容。
                 * 三套互斥：第四套要标签块、第五 / 六套要整段，绝不能同时跑。
                 */
                const finalRows = directorScheme
                    ? normalizeStoryScriptDirectorRows(dedupedRows, presetId)
                    : museScheme
                      ? normalizeStoryScriptMuseRows(applyMuseVideoScriptOverlay(dedupedRows, sourceText, presetId), presetId)
                      : ghostScheme
                        ? normalizeStoryScriptGhostRows(applyGhostVideoScriptOverlay(dedupedRows, sourceText, presetId), presetId)
                        : momanScheme
                          ? normalizeStoryScriptMomanRows(applyMomanVideoScriptOverlay(dedupedRows, sourceText, presetId), presetId)
                          : mashuScheme
                            ? normalizeStoryScriptMashuRows(applyMashuVideoScriptOverlay(dedupedRows, sourceText, presetId), presetId)
                            : novideoScheme
                              ? applyNovideoVideoPromptOverlay(dedupedRows, scriptPrompts.shot || scriptPrompts.system, presetId)
                              : dedupedRows;
                /**
                 * **自动沿用**（`metadata.scriptAssetInheritAuto`，默认关）：生成 / 重生成分镜表后，
                 * 把来源集里「这一集真的会用到的」资产名锁搬过来 —— 只搬名字锁，**不搬逐镜挂图**。
                 *
                 * 过滤口径是 `scriptRowAssetNames(finalRows…)`：上一集 12 个角色锁全灌进来，
                 * 表里一个都没出现的名字就是纯噪音，还会让「已锁定 N 个资产名」那颗开关失真。
                 * 来源节点被删了 / 关了开关就整段跳过 —— 这是兜底能力，不该打断写剧本的主流程。
                 */
                const autoInheritSources: CanvasNodeData[] = [];
                const autoInheritDirect = sourceNode.metadata?.scriptAssetInheritAuto
                    ? nodesRef.current.find((item) => item.id === sourceNode.metadata?.scriptAssetInheritSource && item.type === CanvasNodeType.Script)
                    : undefined;
                if (autoInheritDirect) autoInheritSources.push(autoInheritDirect);
                /**
                 * **资产关联组兜底**（2026-11-23 报障：「关联了 2 个文本节点，B 文本出分镜时没延用
                 * A 侧脚本生成器的资产图」）：组 id 常常只挂在**文本载体**上（右键「资产关联」关联的是
                 * 文本节点），脚本生成器靠 `resolveScriptAssetGroupId` 顺上游认组 —— 但这条兜底原来
                 * 只在「一键生图」（`inheritSharedScriptAssets`）生效，出表这条路只认
                 * `scriptAssetInheritSource` 那份记录，组内其它机器的资产从没搬过来过。
                 * 组的语义就是「共用同一个资产池」：谁先生成过这个角色，别人直接挂那一张，
                 * 所以出表时同样并入组内其它脚本生成器当沿用来源（排除自己、排除重复）。
                 */
                for (const peer of collectScriptAssetGroupPeers(sourceNode, nodesRef.current, connectionsRef.current)) {
                    if (!autoInheritSources.some((item) => item.id === peer.id)) autoInheritSources.push(peer);
                }
                const autoInheritNames = autoInheritSources.length ? scriptRowAssetNames(finalRows, presetId, normalizeStoryScriptExtraColumns(sourceNode.metadata?.scriptExtraColumns)) : [];
                /**
                 * 逐来源累加：每个 plan 都以「已并入前一个来源」的 target 快照为准 ——
                 * `buildScriptAssetInheritPlan` 是合并语义（同名锁不覆盖、已有连线不重复），多来源天然并集。
                 * `assets: true`：组内共享要把整池图都连过来（没锁过名的图靠标题自动对齐补锁），
                 * 与 04 拆集沿用（`handleInheritScriptAssets` 的 assets: true）同一口径；幂等 —— 已连的不会重复补。
                 */
                const autoInheritPlan = (() => {
                    const mergedConnections: Array<{ fromNodeId: string; toNodeId: string }> = [];
                    const mergedLockNames: string[] = [];
                    let mergedMetadata: Partial<CanvasNodeMetadata> = {};
                    let workingTarget = sourceNode;
                    for (const source of autoInheritSources) {
                        if (!autoInheritNames.length) break;
                        const plan = buildScriptAssetInheritPlan({
                            source,
                            target: workingTarget,
                            nodes: nodesRef.current,
                            connections: connectionsRef.current,
                            options: { assets: true, locks: true, columns: false, output: false },
                            onlyNames: autoInheritNames,
                        });
                        if (!plan.connections.length && !Object.keys(plan.metadata).length) continue;
                        workingTarget = { ...workingTarget, metadata: { ...workingTarget.metadata, ...plan.metadata } };
                        mergedMetadata = { ...mergedMetadata, ...plan.metadata };
                        for (const connection of plan.connections) {
                            if (!mergedConnections.some((item) => item.fromNodeId === connection.fromNodeId && item.toNodeId === connection.toNodeId)) mergedConnections.push(connection);
                        }
                        for (const name of plan.lockNames) if (!mergedLockNames.includes(name)) mergedLockNames.push(name);
                    }
                    return mergedConnections.length || Object.keys(mergedMetadata).length
                        ? { connections: mergedConnections, metadata: mergedMetadata, lockNames: mergedLockNames }
                        : null;
                })();
                /**
                 * 把「认没认出模版」这件事**明说出来**：以前三列为空时用户只能猜
                 * （「是没识别到，还是模型没生成？」），日志和 UI 都没有证据。
                 */
                const templateShots = countStoryScriptTemplateShots(sourceText);
                /**
                 * 落库这段抽成具名函数，是为了**顺手同步 `nodesRef`**：
                 * `nodesRef` 只在 `useLayoutEffect` 里跟 `nodes` 对齐，而「一键视频」拿到
                 * `runScriptGeneration()` 的返回值后**立刻**就要读分镜表行数去开生图 ——
                 * 那一刻 React 很可能还没提交最后一次 `setNodes`，读到的是上一版（甚至是空的 0 行），
                 * 于是整条自动化会在「分镜表是空的」上误暂停。与其它建节点的地方同一口径：先写 ref 再 setState。
                 */
                const applyGeneratedRows = (node: CanvasNodeData): CanvasNodeData => {
                    if (node.id !== nodeId) return node;
                    // 整表重生成会把行整体换掉，但**自建资产列是用户手填的**（模型不知道这几列）：
                    // 按镜号把旧值回填回来，别让一次「重新生成整表」把「宠物 / 车辆」全抹掉。
                    const extraKeys = normalizeStoryScriptExtraColumns(node.metadata?.scriptExtraColumns).map((item) => item.key);
                    const previousRows = node.metadata?.scriptRows || [];
                    const rowsWithExtras = extraKeys.length
                        ? finalRows.map((row, index) => {
                              const previous = previousRows.find((item, position) => (Number(item.shot_no) || position + 1) === (Number(row.shot_no) || index + 1));
                              if (!previous) return row;
                              const next = { ...row };
                              for (const key of extraKeys) {
                                  const kept = previous[key];
                                  if (kept !== undefined) next[key] = kept;
                              }
                              return next;
                          })
                        : finalRows;
                    return {
                        ...node,
                        title: parsed.title || node.title,
                        metadata: {
                            ...node.metadata,
                            ...(autoInheritPlan?.metadata || {}),
                            scriptStatus: "success",
                            scriptRows: rowsWithExtras,
                            scriptTitle: parsed.title,
                            scriptRaw: answer,
                            errorDetails: undefined,
                        },
                    };
                };
                nodesRef.current = nodesRef.current.map(applyGeneratedRows);
                setNodes((prev) => prev.map(applyGeneratedRows));
                // 自动沿用补的连线要在落库之后单独写一次：`applyGeneratedRows` 只碰节点，连线是另一份 state。
                // 🔴 ref 也要同步写（与 `handleInheritScriptAssets` 同一口径）：「出表 → 紧接着一键生图 /
                //    铺链路」读的全是 ref，只 setState 的话刚补的连线还没提交，铺出来的视频会漏共享图。
                if (autoInheritPlan?.connections.length) {
                    const autoConnectionKeys = new Set(connectionsRef.current.map((connection) => `${connection.fromNodeId}\0${connection.toNodeId}`));
                    const addedAutoConnections = autoInheritPlan.connections
                        .filter((connection) => !autoConnectionKeys.has(`${connection.fromNodeId}\0${connection.toNodeId}`))
                        .map((connection) => ({ id: nanoid(), ...connection }));
                    if (addedAutoConnections.length) {
                        connectionsRef.current = [...connectionsRef.current, ...addedAutoConnections];
                        setConnections(connectionsRef.current);
                    }
                    if (autoInheritPlan.lockNames.length) message.info(t("canvas.scriptNode.inheritAutoApplied", { count: autoInheritPlan.lockNames.length }));
                }
                message.success(t("canvas.scriptNode.generated", { count: parsedRows.length }));
                /**
                 * 「补了几镜的出场角色 / 场景 / 道具」也要明说（2026-11-08 第 15/17 条）：补人是有可能补错的
                 * 判断（模型没写全、我们按剧本段头与画面文字补的），用户得知道有这回事才能顺手复核。
                 * ⚠️ 触发条件带上 `propFilled`：段头【道具】被补进表格同样是「模型漏了资产」，只判 `filled`
                 * 时「人齐了但道具全空」这种最常见的漏法一声不响。场景沿用属常规兜底（几乎每次都发生），
                 * 不单独弹窗，只在文案里报个数。
                 */
                if (castRows.filled > 0 || castRows.propFilled > 0) {
                    message.info(
                        t("canvas.scriptNode.castBackfilled", {
                            count: castRows.filled,
                            scene: castRows.sceneFilled,
                            prop: castRows.propFilled,
                        }),
                    );
                }
                /**
                 * 第七套：「源稿覆盖」这件事要**明说**。前六次报障里有一半是「其实没识别到源稿」
                 * ——覆盖层静默返回原表，视频列留着模型自编的一段（形态一样、时间码不一样），
                 * 用户只能看到结果不对，不知道是没识别到还是识别错了。
                 */
                if (momanScheme) {
                    const momanInfo = describeMomanSourceOverlay(sourceText);
                    /**
                     * 🔴 只在「源稿里确实贴过 storyboard 痕迹却一条没识别到」时才警告（2026-11-23 晚间报障）：
                     * 从普通剧本生成是第七套的正常路径，视频列本来就是模型按格式写的 ——
                     * 那时弹「请把 storyboard 贴进源内容」会被当成报错（黄底 ⚠️ 顶着一行长文案）。
                     * 意图判据见 `hasMomanStoryboardIntent`：`"prompt":` 键 / `storyboard` 字样 /
                     * ≥2 个时间码段头，三占其一才提醒。
                     */
                    if (momanInfo.kind === "none" && momanInfo.intent) {
                        message.warning(t("canvas.scriptNode.momanSourceMissing"));
                    } else if (momanInfo.kind !== "none" && momanInfo.records < finalRows.length) {
                        message.info(
                            t("canvas.scriptNode.momanSourcePartial", {
                                count: momanInfo.records,
                                total: finalRows.length,
                                rest: finalRows.length - momanInfo.records,
                            }),
                        );
                    } else {
                        message.info(t("canvas.scriptNode.momanSourceApplied", { count: momanInfo.records }));
                    }
                }
                if (templateShots) {
                    message.info(t("canvas.scriptNode.templateApplied", { count: templateShots }));
                    /**
                     * 镜数对不上要**当场说**（用户 03：「镜头数量请识别这个内容下的，即为 9 个镜头」）。
                     * 任务书里已经把镜数写死了，但模型仍可能少吐 / 多吐；这时覆盖层只能按顺序盖前 N 块，
                     * 用户看到的却是「明明有 9 镜，表里只有 7 行」却不知道为什么。给个可操作的提示。
                     */
                    if (parsedRows.length !== templateShots) {
                        message.warning(t("canvas.scriptNode.templateShotCountMismatch", { expected: templateShots, actual: parsedRows.length }));
                    }
                }
                // 成功：把行数一起交出去，编排层据此判断「分镜表真的出来了」再往下走生图。
                return { ok: true, rows: finalRows.length };
            } catch (error) {
                if (controller.signal.aborted) return { ok: false, cancelled: true };
                const detail = error instanceof Error ? error.message : String(error);
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "error", errorDetails: detail } } : node)));
                message.error(detail);
                return { ok: false, error: detail };
            } finally {
                finishGenerationRequest(nodeId, controller);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, isNodeGenerating, message, openConfigDialog, resolveScriptPromptsOf, startGenerationRequest, t],
    );

    const handleStopScriptGeneration = useCallback(
        (nodeId: string) => {
            stopGenerationForNode(nodeId);
            setNodes((prev) => prev.map((node) => (node.id === nodeId && node.metadata?.scriptStatus === "loading" ? { ...node, metadata: { ...node.metadata, scriptStatus: "idle" } } : node)));
        },
        [stopGenerationForNode],
    );

    // 按镜重生成（「重生成本镜」）：只重写这一行的全部列（保留镜号与行位置），并把「上一镜 / 下一镜」
    // 作为上下文喂进去——尽量保持场景、道具与人物站位的连续性。文本渠道与整表生成完全一致，
    // 只是任务书换成「只输出这一镜」（buildStoryScriptRowTask）。
    //
    // 支持三件事（用户诉求）：
    //  1) **批量**：一次传多个行号，逐镜串行重写（串行才能让后一镜看到前一镜刚改完的站位）；
    //  2) **单独加剧情**：`options.extraPlot` 只作用在这一批镜上，任务书里是独立一段；
    //  3) **站位一致性开关**：`options.keepBlocking === false` 时明确允许人物站位重排。
    const runScriptShotGeneration = useCallback(
        async (nodeId: string, rowIndexes: number | number[], options?: { extraPlot?: string; keepBlocking?: boolean }) => {
            const sourceNode = nodesRef.current.find((item) => item.id === nodeId);
            if (!sourceNode || sourceNode.type !== CanvasNodeType.Script) return;
            if (isNodeGenerating(nodeId)) return;
            // 三段提示词按**此刻**的词库解析（与整表生成同一口径，见 `resolveScriptPromptsOf`）。
            const scriptPrompts = resolveScriptPromptsOf(sourceNode);
            const sourceRows = sourceNode.metadata?.scriptRows || [];
            const indexes = (Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes])
                .filter((index) => Number.isInteger(index) && index >= 0 && index < sourceRows.length)
                .filter((index, position, list) => list.indexOf(index) === position)
                .sort((left, right) => left - right);
            if (!indexes.length) return;
            const presetId = resolveStoryScriptPresetId(sourceNode.metadata?.scriptPreset);
            /**
             * 手动追加的资产列（「宠物」「车辆」…）：模型不知道这几列，重写这一镜时**按原值回填**，
             * 否则一次重生成就会把用户手填的资产名抹掉（自建列的图位还在，但格子空了）。
             */
            const scriptExtraKeys = normalizeStoryScriptExtraColumns(sourceNode.metadata?.scriptExtraColumns).map((item) => item.key);
            const segmentSeconds = sourceNode.metadata?.scriptSegmentSeconds;
            // 与整表生成同一口径：单镜 = 这一镜就是 N 秒成片，重写时 duration 必须锁成 N。
            const mergeMode = resolveStoryScriptMergeMode(sourceNode.metadata?.scriptMergeMode);
            const context = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, "");
            const sourceText = (sourceNode.metadata?.scriptSource || "").trim() || context.prompt.trim();
            const assetRoleOf = (assetNodeId: string) => resolveScriptAssetRole(sourceNode.metadata?.scriptAssetRoles?.[assetNodeId]);
            const characterRefs = buildNodeGenerationInputs(nodeId, nodesRef.current, connectionsRef.current)
                .filter((input) => input.type === "image" && assetRoleOf(input.nodeId) === "character")
                .map((input) => input.title.trim())
                .filter(Boolean)
                .join("、");
            /**
             * 与整表生成同一口径：第四套（影视分镜导演）的 `video_motion_prompt` 只能是八段标签块，
             * 第五套（muse 长视频）只能是一整段 10 秒视频脚本，第六套（鬼怪光影全流程）只能是
             * `———— 镜头N｜起—止秒` 整段光影脚本。
             * 单镜重跑也必须挂 —— 只挂整表的话，用户点一次「重新生成这一镜」格式就退回图像段。
             */
            const schemeId = resolveScriptSchemeId(sourceNode.metadata?.scriptScheme);
            const directorScheme = schemeId === "director";
            const museScheme = schemeId === "muse";
            const ghostScheme = schemeId === "ghost";
            /** 第七套（魔漫）：单镜的 `video_motion_prompt` 也是 `0.00—1.50：【景别，运镜】…` 时间码分段。 */
            const momanScheme = schemeId === "moman";
            /** 第八套（麻薯）：单镜的 `video_motion_prompt` 是 `### 【分镜组N】（0—15秒）` + 组内逐镜块。 */
            const mashuScheme = schemeId === "mashu";
            const novideoScheme = schemeId === "novideo";
            const directorFormatHint = buildStoryScriptSchemeFormatHint(sourceNode.metadata?.scriptScheme);
            const extraPlot = (options?.extraPlot || "").trim();
            // 默认保持站位一致（= 改造前的行为）；只有显式传 false 才放开。
            const keepBlocking = options?.keepBlocking !== false;
            const textNode = { ...sourceNode, metadata: { ...sourceNode.metadata, generationMode: "text" as const } };
            const textConfig = buildGenerationConfig(effectiveConfig, textNode, "text");
            if (!isAiConfigReady(textConfig, textConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const controller = new AbortController();
            startGenerationRequest(nodeId, nodeId, nodeId, controller);
            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "loading", errorDetails: undefined } } : node)));
            const batch = indexes.length > 1;
            try {
                const hydrated = context.referenceImages.length ? await hydrateNodeGenerationContext(context) : context;
                // 与整表生成同一口径：模版 / 自定义分镜提示词在场 → system prompt 侧作废链式写法。
                const systemPrompt = resolveScriptSystemPrompt(presetId, scriptPrompts.system, {
                    verbatimTemplate: hasStoryScriptShotTemplate(sourceText),
                    customShotFormat: hasScriptGenerationPrompt(scriptPrompts.shot),
                    // 单镜重生成：覆盖段要说「只要这一镜」，否则会和「一模版一块」自相矛盾。
                    singleShot: true,
                    // 与整表生成同一口径：同名资产只在首现镜写全描述。
                    assetDedupe: true,
                    // 与整表生成同一口径：第四套的视频列只能是八段标签块。
                    directorScheme,
                    // 与整表生成同一口径：第五套的视频列只能是一整段长视频脚本。
                    museScheme,
                    // 与整表生成同一口径：第六套的视频列只能是 `———— 镜头N｜起—止秒` 整段光影脚本。
                    ghostScheme,
                    // 与整表生成同一口径：第七套的视频列只能是 `0.00—1.50：【景别，运镜】…` 时间码分段。
                    momanScheme,
                    // 与整表生成同一口径：第八套的视频列只能是 `### 【分镜组N】（0—15秒）` 分镜组脚本。
                    mashuScheme,
                });
                // 逐镜串行：每改完一镜就写回，下一镜的 prev / next 读到的就是刚改完的版本。
                let workingRows = [...sourceRows];
                let done = 0;
                let lastError = "";
                for (const rowIndex of indexes) {
                    if (controller.signal.aborted) return;
                    const row = workingRows[rowIndex];
                    if (!row) continue;
                    const task = buildStoryScriptRowTask({
                        preset: presetId,
                        sourceText,
                        prompt: sourceNode.metadata?.scriptPrompt,
                        row,
                        prev: rowIndex > 0 ? workingRows[rowIndex - 1] : undefined,
                        next: rowIndex < workingRows.length - 1 ? workingRows[rowIndex + 1] : undefined,
                        characterRefs,
                        segmentSeconds,
                        mergeMode,
                        extraPlot: extraPlot || undefined,
                        keepBlocking,
                        assetPrompt: scriptPrompts.asset,
                        shotPrompt: scriptPrompts.shot,
                        // 与整表生成同口径：资产精简（缺省 strict）。
                        assetLean: resolveScriptAssetMountMode(sourceNode.metadata?.scriptAssetMountMode) === "strict",
                    });
                    // 第四套：单镜任务书末尾同样压「video_motion_prompt 只能是八段标签块」。
                    const rowTask = directorFormatHint ? `${task}\n\n${directorFormatHint}` : task;
                    const userContent: AiTextMessage["content"] = hydrated.referenceImages.length
                        ? [{ type: "text" as const, text: rowTask }, ...hydrated.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))]
                        : rowTask;
                    let answer = await requestImageQuestion(
                        textConfig,
                        [
                            { role: "system", content: systemPrompt },
                            { role: "user", content: userContent },
                        ],
                        () => {},
                        { signal: controller.signal },
                    );
                    if (controller.signal.aborted) return;
                    let parsed = parseStoryScriptOutput(answer, presetId);
                    // 模型反问而不是出表 → 压死一次「直接按内容写这一镜」，与整表路径同口径。
                    if (!parsed.ok && parsed.needsClarification) {
                        const retryTask = `${rowTask}\n\n⚠️ 不要再反问、不要再要求确认：直接按下面的内容写这一镜（JSON \`rows\` 里只放 1 个元素）。`;
                        const retryContent: AiTextMessage["content"] = hydrated.referenceImages.length
                            ? [{ type: "text" as const, text: retryTask }, ...hydrated.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))]
                            : retryTask;
                        answer = await requestImageQuestion(
                            textConfig,
                            [
                                { role: "system", content: systemPrompt },
                                { role: "user", content: retryContent },
                            ],
                            () => {},
                            { signal: controller.signal },
                        );
                        if (controller.signal.aborted) return;
                        parsed = parseStoryScriptOutput(answer, presetId);
                    }
                    if (!parsed.ok || !parsed.rows.length) {
                        lastError = parsed.ok ? "模型未返回这一镜" : parsed.error;
                        // 批量里某一镜失败不该把整批带崩 —— 记下错误，继续下一镜。
                        if (!batch) {
                            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "error", errorDetails: lastError } } : node)));
                            message.error(t("canvas.scriptNode.parseFailed"));
                            return;
                        }
                        continue;
                    }
                    // 行位置与镜号以原表为准；重写结果只覆盖这一行的各列内容。
                    const shotNo = row.shot_no || rowIndex + 1;
                    /**
                     * 模版覆盖（与整表生成同一口径）：源内容是逐镜模版时，这一镜的三列提示词 / 资产名 /
                     * 时长仍以模版原文为准 —— 只按镜号精确匹配，模版里没有这一镜就不动。
                     * 少了这一步，用户点一次「重生成这一镜」，视频运动提示词就退回模型自己写的图像段
                     * （2026-10-24 用户反馈：「第 4 套的视频运动提示词还是这样」）。
                     */
                    const rewritten: typeof row = applyStoryScriptTemplateOverlayToShot({ ...parsed.rows[0], shot_no: shotNo }, sourceText, presetId);
                    // 自建资产列按原值回填（见上面 scriptExtraKeys 的说明）。
                    for (const extraKey of scriptExtraKeys) {
                        const kept = row[extraKey];
                        if (kept !== undefined) rewritten[extraKey] = kept;
                    }
                    workingRows = workingRows.map((item, index) => (index === rowIndex ? rewritten : item));
                    /**
                     * 第四套：把这一镜的 `video_motion_prompt` 收敛成八段标签块（时间码按整表累加算，
                     * 所以要看整张表）。**只替换刚重写的那一行** —— 其它行是用户已经在用的内容，不碰。
                     */
                    if (directorScheme) {
                        const normalizedRows = normalizeStoryScriptDirectorRows(workingRows, presetId);
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? normalizedRows[index] : item));
                    }
                    /**
                     * 第五套：反过来 —— 这一列要的是**整段长视频脚本**；模型吐了八段标签块就重组成整段。
                     * 与第四套互斥，同样只替换刚重写的那一行。
                     */
                    if (museScheme) {
                        const overlaid = applyMuseVideoScriptOverlay(workingRows, sourceText, presetId);
                        const normalizedRows = normalizeStoryScriptMuseRows(overlaid, presetId);
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? normalizedRows[index] : item));
                    }
                    /**
                     * 第六套：这一列的合法形态是 `———— 镜头N｜起—止秒` 整段光影脚本 ——
                     * 源内容里有就按镜号整段填进来，同样只替换刚重写的那一行。
                     */
                    if (ghostScheme) {
                        const overlaid = applyGhostVideoScriptOverlay(workingRows, sourceText, presetId);
                        const normalizedRows = normalizeStoryScriptGhostRows(overlaid, presetId);
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? normalizedRows[index] : item));
                    }
                    /**
                     * 第七套（魔漫）：源内容里贴了 storyboard JSON 时，这一列按 `prompt` **逐字照搬**
                     * （模型自己另编的那段形态对、内容错）；随后再收敛成时间码分段 ——
                     * 压成一行 / 塞了整格 JSON / 写错到分镜列，都在 normalize 里处理。
                     * 同样只替换刚重写的那一行。
                     */
                    if (momanScheme) {
                        const overlaid = applyMomanVideoScriptOverlay(workingRows, sourceText, presetId);
                        const normalizedRows = normalizeStoryScriptMomanRows(overlaid, presetId);
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? normalizedRows[index] : item));
                    }
                    /**
                     * 第八套（麻薯 · 分镜组）：这一列的合法形态是 `### 【分镜组N】（0—15秒）` + 组级四块 +
                     * 组内逐镜块。压成一行 / 塞了整格 JSON / 写错到分镜列都在这里收敛。
                     */
                    if (mashuScheme) {
                        /**
                         * 与整表路径**同一个组合**（`applyMashuVideoScriptOverlay` → `normalizeStoryScriptMashuRows`）：
                         * 源内容里贴了整套分镜组时，按镜号整段回填这一行 —— 单镜重写时模型最容易只写一句概括
                         * （用户 2026-11-11 第 02 条：「有几个镜头的视频运动提示词是空的，或者内容很少」），
                         * 而源稿里明明有现成的完整分镜组。以前这里只跑 normalize（没有 overlay），
                         * 于是整表重生成能补上、单镜重生成补不上。
                         */
                        const overlaid = applyMashuVideoScriptOverlay(workingRows, sourceText, presetId);
                        const normalizedRows = normalizeStoryScriptMashuRows(overlaid, presetId);
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? normalizedRows[index] : item));
                    }
                    if (novideoScheme) {
                        const overlaid = applyNovideoVideoPromptOverlay(workingRows, scriptPrompts.shot || scriptPrompts.system, presetId);
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? overlaid[index] : item));
                    }
                    // 单镜重写常把「后面几镜」的描述又写全了（模型看不到整表已经去重过）——
                    // 这里再跑一遍幂等去重，保证「首现镜写全、其余留空」在单镜改动后依然成立。
                    // 出场角色同口径兜底（单镜重写最容易只留说话的人；段头名单一并喂进去）。
                    workingRows = dedupeStoryScriptAssetDescriptions(backfillStoryScriptCastNames(workingRows, presetId, { sourceText }).rows, presetId);
                    done += 1;
                    setNodes((prev) =>
                        prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "loading", scriptRows: workingRows, scriptRaw: storyScriptToMarkdown(workingRows, node.metadata?.scriptTitle, presetId) } } : node)),
                    );
                }
                if (!done) {
                    setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "error", errorDetails: lastError || t("canvas.scriptNode.regenFailed") } } : node)));
                    message.error(lastError || t("canvas.scriptNode.regenFailed"));
                    return;
                }
                // 「加剧情重生成」的剧情顺手记到这一镜上（`metadata.scriptRowNotes`）：表里能看到这一镜
                // 是按什么要求改的，下次再点重生成还能沿用 / 微调，不用重新打一遍。
                let nextNotes = sourceNode.metadata?.scriptRowNotes;
                if (extraPlot) {
                    for (const rowIndex of indexes) nextNotes = setStoryScriptRowNote(nextNotes, sourceRows[rowIndex]?.shot_no ?? rowIndex + 1, extraPlot);
                }
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === nodeId
                            ? {
                                  ...node,
                                  metadata: {
                                      ...node.metadata,
                                      scriptStatus: "success",
                                      scriptRows: workingRows,
                                      scriptRaw: storyScriptToMarkdown(workingRows, node.metadata?.scriptTitle, presetId),
                                      ...(nextNotes ? { scriptRowNotes: nextNotes } : {}),
                                      errorDetails: lastError || undefined,
                                  },
                              }
                            : node,
                    ),
                );
                if (batch) message.success(t("canvas.scriptNode.regenRowsDone", { count: done }));
                else message.success(t("canvas.scriptNode.regenShotDone", { no: sourceRows[indexes[0]]?.shot_no || indexes[0] + 1 }));
                if (batch && lastError) message.warning(t("canvas.scriptNode.regenRowsPartial", { count: done }));
            } catch (error) {
                if (controller.signal.aborted) return;
                const detail = error instanceof Error ? error.message : String(error);
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptStatus: "error", errorDetails: detail } } : node)));
                message.error(detail);
            } finally {
                finishGenerationRequest(nodeId, controller);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, isNodeGenerating, message, openConfigDialog, resolveScriptPromptsOf, startGenerationRequest, t],
    );

    // 二次识别「补缺失资产」：只让模型补**空着的资产列**，已有内容一个字都不改
    //（见 buildStoryScriptAssetFillTask / mergeStoryScriptAssetFill）。用户已满意的画面 / 提示词不会被顺手重写。
    //
    // 单镜（行内 Sparkles）和整表（底部「补齐资产」）走**同一个入口**：传数组就逐镜串行补，
    // 每补完一镜立刻写回（中途失败已完成的不会丢），单镜失败不中断整批，最后只弹一条汇总提示。
    const runScriptAssetFill = useCallback(
        async (nodeId: string, rowIndexes: number | number[]) => {
            const sourceNode = nodesRef.current.find((item) => item.id === nodeId);
            if (!sourceNode || sourceNode.type !== CanvasNodeType.Script) return;
            if (isNodeGenerating(nodeId)) return;
            // 补资产描述用的两段也按**此刻**的词库解析（同 `resolveScriptPromptsOf`），
            // 否则词库改了「资产提取 / 最佳拍档」这两条，补出来的角色 / 场景还是老口径。
            const scriptPrompts = resolveScriptPromptsOf(sourceNode);
            const rows = sourceNode.metadata?.scriptRows || [];
            const indexes = (Array.isArray(rowIndexes) ? rowIndexes : [rowIndexes])
                .filter((index) => Number.isInteger(index) && index >= 0 && index < rows.length)
                .filter((index, position, list) => list.indexOf(index) === position)
                .sort((left, right) => left - right);
            if (!indexes.length) return;
            const presetId = resolveStoryScriptPresetId(sourceNode.metadata?.scriptPreset);
            // 自建资产列也参与「补资产」（任务书里按列名让模型补这一格）。
            const extras = normalizeStoryScriptExtraColumns(sourceNode.metadata?.scriptExtraColumns);
            const columns = getStoryScriptColumnsWithExtras(presetId, extras);
            const batch = indexes.length > 1;
            // 整表补齐时大部分镜可能是完整的 —— 只对真缺列的镜发请求（省时间也省额度）。
            const pending = indexes.filter((index) => collectStoryScriptAssetFillTargets(presetId, rows[index], extras).length);
            if (!pending.length) {
                message.info(t("canvas.scriptNode.assetFillNothing"));
                return;
            }
            const context = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, "");
            const sourceText = (sourceNode.metadata?.scriptSource || "").trim() || context.prompt.trim();
            const textNode = { ...sourceNode, metadata: { ...sourceNode.metadata, generationMode: "text" as const } };
            const textConfig = buildGenerationConfig(effectiveConfig, textNode, "text");
            if (!isAiConfigReady(textConfig, textConfig.model)) {
                openConfigDialog(true);
                return;
            }
            const controller = new AbortController();
            startGenerationRequest(nodeId, nodeId, nodeId, controller);
            let workingRows = [...rows];
            let filledRowCount = 0;
            let filledColumnCount = 0;
            let lastError = "";
            try {
                const hydrated = context.referenceImages.length ? await hydrateNodeGenerationContext(context) : context;
                const writeRows = (nextRows: typeof workingRows) => {
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId
                                ? {
                                      ...node,
                                      metadata: {
                                          ...node.metadata,
                                          scriptRows: nextRows,
                                          scriptRaw: storyScriptToMarkdown(nextRows, node.metadata?.scriptTitle, presetId),
                                          errorDetails: undefined,
                                      },
                                  }
                                : node,
                        ),
                    );
                };
                for (const rowIndex of pending) {
                    if (controller.signal.aborted) return;
                    const row = workingRows[rowIndex];
                    if (!row) continue;
                    // 每镜都重新算一次 targets：上一镜的补写不会影响这一镜，但这样可以跳过被并发改空的情况。
                    const targets = collectStoryScriptAssetFillTargets(presetId, row, extras);
                    if (!targets.length) continue;
                    try {
                        const task = buildStoryScriptAssetFillTask({ preset: presetId, sourceText, row, targets, extras, assetPrompt: scriptPrompts.asset });
                        const userContent: AiTextMessage["content"] = hydrated.referenceImages.length
                            ? [{ type: "text" as const, text: task }, ...hydrated.referenceImages.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))]
                            : task;
                        const answer = await requestImageQuestion(
                            textConfig,
                            [
                                { role: "system", content: resolveScriptSystemPrompt(presetId, scriptPrompts.system) },
                                { role: "user", content: userContent },
                            ],
                            () => {},
                            { signal: controller.signal },
                        );
                        if (controller.signal.aborted) return;
                        const parsed = parseStoryScriptOutput(answer, presetId);
                        // 补资产的回答是「单个对象 / 单行 JSON」——解析器照样能认（裸对象也算一行）。
                        const patch = parsed.ok ? parsed.rows[0] : undefined;
                        const merged = mergeStoryScriptAssetFill(row, patch, columns);
                        const filledKeys = Object.keys(merged).filter((key) => columns.some((column) => column.key === key) && String(merged[key] ?? "") !== String(row[key] ?? ""));
                        if (!filledKeys.length) continue;
                        workingRows = workingRows.map((item, index) => (index === rowIndex ? merged : item));
                        filledRowCount += 1;
                        filledColumnCount += filledKeys.length;
                        writeRows(workingRows);
                    } catch (error) {
                        if (controller.signal.aborted) return;
                        lastError = error instanceof Error ? error.message : String(error);
                    }
                }
                if (!filledRowCount) {
                    message.warning(lastError || t("canvas.scriptNode.assetFillNothing"));
                    return;
                }
                if (batch) message.success(t("canvas.scriptNode.assetFillAllDone", { rows: filledRowCount, count: filledColumnCount }));
                else message.success(t("canvas.scriptNode.assetFillDone", { count: filledColumnCount }));
                if (lastError) message.warning(t("canvas.scriptNode.assetFillPartialNote"));
            } catch (error) {
                if (controller.signal.aborted) return;
                const detail = error instanceof Error ? error.message : String(error);
                message.error(detail);
            } finally {
                finishGenerationRequest(nodeId, controller);
            }
        },
        [effectiveConfig, finishGenerationRequest, isAiConfigReady, isNodeGenerating, message, openConfigDialog, resolveScriptPromptsOf, startGenerationRequest, t],
    );

    /** 整表补齐资产：把还有缺列的镜头一次补完（逐镜串行，跳过不缺的）。 */
    const runScriptAssetFillAll = useCallback(
        (nodeId: string) => {
            const sourceNode = nodesRef.current.find((item) => item.id === nodeId);
            if (!sourceNode || sourceNode.type !== CanvasNodeType.Script) return;
            const rows = sourceNode.metadata?.scriptRows || [];
            const presetId = resolveStoryScriptPresetId(sourceNode.metadata?.scriptPreset);
            const extras = normalizeStoryScriptExtraColumns(sourceNode.metadata?.scriptExtraColumns);
            const indexes = rows.map((row, index) => (collectStoryScriptAssetFillTargets(presetId, row, extras).length ? index : -1)).filter((index) => index >= 0);
            if (!indexes.length) {
                message.info(t("canvas.scriptNode.assetFillNothing"));
                return;
            }
            void runScriptAssetFill(nodeId, indexes);
        },
        [message, runScriptAssetFill, t],
    );

    // 整表重生成（「重新生成整表」）：等价于再点一次生成，用于追回缺失的资产 / 列。UI 已先做过确认。
    const handleRegenerateScriptAll = useCallback((nodeId: string) => void runScriptGeneration(nodeId), [runScriptGeneration]);

    // 把某一镜的分镜提示词落成画布上的文本节点，方便直接接进生图链路。
    const handleInsertShotPrompt = useCallback((nodeId: string, text: string, title: string) => {
        if (!text.trim()) return;
        const source = nodesRef.current.find((item) => item.id === nodeId);
        if (!source) return;
        const node = createCanvasNode(CanvasNodeType.Text, { x: source.position.x + source.width + 48, y: source.position.y });
        setNodes((prev) => [...prev, { ...node, title, metadata: { ...node.metadata, content: text, prompt: text } }]);
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
    }, []);

    // 「试一试」快捷动作：在脚本节点左侧建好对应上游节点并连边（对标剧集画布 ScriptNode.handlePickAction）。
    // - 剧本生成分镜脚本     → 1 个文本节点（剧本）
    // - 视频参考生成分镜脚本 → 1 个视频节点
    // - 角色生成分镜脚本     → 2 个图片节点（角色 1 / 角色 2，垂直堆叠）
    const handleScriptAction = useCallback(
        (nodeId: string, action: ScriptGenAction) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source) return;
            const gapX = 48;
            const gapY = 24;
            const build = (type: CanvasNodeType, title: string) => ({ ...createCanvasNode(type, { x: 0, y: 0 }), title });
            const seeds: CanvasNodeData[] =
                action === "fromVideoRef"
                    ? [build(CanvasNodeType.Video, t("canvas.scriptNode.spawnVideoRef"))]
                    : action === "fromCharacter"
                      ? [build(CanvasNodeType.Image, t("canvas.scriptNode.spawnCharacter", { index: 1 })), build(CanvasNodeType.Image, t("canvas.scriptNode.spawnCharacter", { index: 2 }))]
                      : [build(CanvasNodeType.Text, t("canvas.scriptNode.spawnScreenplay"))];
            if (!seeds.length) return;
            const { width, height } = seeds[0];
            const totalHeight = height * seeds.length + gapY * (seeds.length - 1);
            const baseX = source.position.x - width - gapX;
            const startY = source.position.y + (source.height - totalHeight) / 2;
            const placed = seeds.map((node, index) => ({ ...node, position: { x: baseX, y: startY + index * (height + gapY) } }));
            setNodes((prev) => [...prev, ...placed]);
            setConnections((prev) => [...prev, ...placed.map((node) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: nodeId }))]);
            setSelectedNodeIds(new Set(placed.map((node) => node.id)));
            setSelectedConnectionId(null);
        },
        [t],
    );

    // 脚本节点「添加资产」的候选：画布上能当参考用的节点（图片 / 视频 / 音频 / 文本），排除自己与已经连上去的上游。
    // 与 getConfigInputs / getMentionReferences 同理做按节点懒缓存，避免每次节点变动都全量重算一遍。
    const scriptAssetCacheRef = useRef<{ nodes: CanvasNodeData[]; connections: CanvasConnection[]; map: Map<string, ScriptAssetCandidate[]> } | null>(null);
    const getScriptAssetCandidates = useCallback(
        (nodeId: string) => {
            const cache = scriptAssetCacheRef.current;
            if (!cache || cache.nodes !== nodes || cache.connections !== connections) {
                scriptAssetCacheRef.current = { nodes, connections, map: new Map() };
            }
            const current = scriptAssetCacheRef.current!;
            const hit = current.map.get(nodeId);
            if (hit) return hit;
            const linked = new Set(connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId));
            const candidates = nodes
                .filter((node) => node.id !== nodeId && !linked.has(node.id))
                .flatMap((node): ScriptAssetCandidate[] => {
                    if (node.type === CanvasNodeType.Image && node.metadata?.content) {
                        return [{ id: node.id, title: node.title, kind: "image", previewUrl: node.metadata.thumbnailContent || node.metadata.content }];
                    }
                    if (node.type === CanvasNodeType.Video && node.metadata?.content) return [{ id: node.id, title: node.title, kind: "video" }];
                    if (node.type === CanvasNodeType.Audio && (node.metadata?.content || node.metadata?.storageKey)) return [{ id: node.id, title: node.title, kind: "audio" }];
                    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return [{ id: node.id, title: node.title, kind: "text" }];
                    return [];
                });
            current.map.set(nodeId, candidates);
            return candidates;
        },
        [connections, nodes],
    );

    // 画布上**全部**图片节点（含已经连成脚本节点上游的那些）：逐镜「镜头图」用它做勾选列表与
    // 缩略图查表——镜头图与整表资产不同，它不需要「排除已连线」，所以不能复用上面那个按节点过滤的缓存。
    // 同样按 nodes 懒缓存，保证同一批 nodes 下数组引用稳定（逐镜弹窗靠引用判重，否则会渲染循环）。
    const scriptImageCacheRef = useRef<{ nodes: CanvasNodeData[]; list: ScriptAssetCandidate[] } | null>(null);
    const getScriptImageCandidates = useCallback(() => {
        const cache = scriptImageCacheRef.current;
        if (cache && cache.nodes === nodes) return cache.list;
        const list = nodes
            .filter((node) => node.type === CanvasNodeType.Image && Boolean(node.metadata?.content))
            .map((node): ScriptAssetCandidate => ({ id: node.id, title: node.title, kind: "image", previewUrl: node.metadata?.thumbnailContent || node.metadata?.content }));
        scriptImageCacheRef.current = { nodes, list };
        return list;
    }, [nodes]);

    // 画布上**全部**音频节点：分镜表「声音」列用它显示文件名，弹窗里也用它做勾选列表。
    // `previewUrl` 塞的是音频本身的可播放地址（表里的试听按钮直接用它，见内容组件的 `toggleAudioPreview`）。
    // 不按「有没有 content」过滤：节点刚建好还没上传完时也要能在表里看到名字。
    const scriptAudioCacheRef = useRef<{ nodes: CanvasNodeData[]; list: ScriptAssetCandidate[] } | null>(null);
    const getScriptAudioCandidates = useCallback(() => {
        const cache = scriptAudioCacheRef.current;
        if (cache && cache.nodes === nodes) return cache.list;
        const list = nodes.filter((node) => node.type === CanvasNodeType.Audio).map((node): ScriptAssetCandidate => ({ id: node.id, title: node.title, kind: "audio", previewUrl: node.metadata?.content || undefined }));
        scriptAudioCacheRef.current = { nodes, list };
        return list;
    }, [nodes]);

    // 把新素材摆在脚本节点左侧竖排，并连成它的上游素材（图片会因此成为后续生图的参考图）。
    // `connect = false` 给「逐镜镜头图」用：那些图只按镜关联、不做脚本节点的上游连线——否则会被
    // 当成整表共享的资产，铺链路时被每一镜都连一遍。
    const attachScriptAssets = useCallback(
        (source: CanvasNodeData, items: Array<{ node: CanvasNodeData; width: number; height: number }>, connect = true) => {
            if (!items.length) return [] as CanvasNodeData[];
            const gap = 24;
            const totalHeight = items.reduce((sum, item) => sum + item.height, 0) + gap * (items.length - 1);
            let cursorY = source.position.y + (source.height - totalHeight) / 2;
            const placed = items.map((item) => {
                const next: CanvasNodeData = { ...item.node, width: item.width, height: item.height, position: { x: source.position.x - item.width - 48, y: cursorY } };
                cursorY += item.height + gap;
                return next;
            });
            const nextNodes = [...nodesRef.current, ...placed];
            nodesRef.current = nextNodes;
            setNodes(nextNodes);
            // 🔴 先补连线再落盘：以前先 flush 再 setConnections，刷新后常见「资产节点在、线没了」。
            const nextConnections = connect
                ? [
                      ...connectionsRef.current,
                      ...placed.map((node) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: source.id })),
                  ]
                : connectionsRef.current;
            if (connect) {
                connectionsRef.current = nextConnections;
                setConnections(nextConnections);
            }
            updateProject(projectId, {
                nodes: nextNodes,
                connections: nextConnections,
                chatSessions: chatSessionsRef.current,
            });
            void flushCanvasStorePersist({ urgent: true });
            setSelectedNodeIds(new Set(placed.map((node) => node.id)));
            setSelectedConnectionId(null);
            return placed;
        },
        [projectId, updateProject],
    );

    // 本地文件 → 画布节点（图片 / 视频 / 音频）。抽出来给「脚本节点资产」与「逐镜镜头图」两条路复用，
    // 两者的差别只在「摆哪儿、连不连、记到哪」。返回项已带好宽高。
    const buildAssetItems = useCallback(
        async (files: File[]): Promise<Array<{ node: CanvasNodeData; width: number; height: number }>> => {
            const media = files.filter((file) => {
                const kind = resolveClipboardMediaKind(file);
                return kind === "image" || kind === "video" || kind === "audio";
            });
            if (!media.length) {
                message.warning(t("canvas.scriptNode.assetUnsupported"));
                return [];
            }
            const items: Array<{ node: CanvasNodeData; width: number; height: number }> = [];
            for (const file of media) {
                try {
                    const kind = resolveClipboardMediaKind(file);
                    if (kind === "audio") {
                        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                        const audio = await uploadMediaFile(file, "audio");
                        const node = createCanvasNode(CanvasNodeType.Audio, { x: 0, y: 0 }, { ...audioMetadata(audio), prompt: file.name });
                        items.push({ node: { ...node, title: file.name || t("canvas.scriptNode.assetAudioTitle") }, width: spec.width, height: spec.height });
                    } else if (kind === "video") {
                        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                        const video = await uploadMediaFile(file, "video");
                        const node = createCanvasNode(CanvasNodeType.Video, { x: 0, y: 0 }, { ...videoMetadata(video), prompt: file.name });
                        items.push({ node: { ...node, title: file.name || t("canvas.scriptNode.assetVideoTitle") }, width: video.width || spec.width, height: video.height || spec.height });
                    } else {
                        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                        const image = await uploadImage(file);
                        const size = fitNodeSize(image.width, image.height, spec.width, spec.height);
                        const node = createCanvasNode(CanvasNodeType.Image, { x: 0, y: 0 }, { ...imageMetadata(image), prompt: file.name });
                        items.push({ node: { ...node, title: file.name || t("canvas.scriptNode.assetImageTitle") }, width: size.width, height: size.height });
                    }
                } catch (error) {
                    message.error(error instanceof Error ? error.message : t("canvas.scriptNode.assetImportFailed"));
                }
            }
            return items;
        },
        [message, t],
    );

    // 导入本地图片 / 视频 / 音频到脚本节点：上传后建节点并自动连成上游素材，并按弹窗里选的分类落库。
    const handleImportScriptAssets = useCallback(
        async (nodeId: string, files: File[], role: ScriptAssetRole = "character") => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || !files.length) return;
            const items = await buildAssetItems(files);
            const placed = attachScriptAssets(source, items);
            if (placed.length) {
                // 音频节点一律归「音频」（它只连视频节点），其余按弹窗里选的分类（默认「角色」）。
                // 这里直接内联（而不是调 mergeScriptAssetRoles）——那个 helper 声明在本回调之后，
                // 放进依赖数组会在渲染期触发 TDZ。
                const roles: Record<string, ScriptAssetRole> = Object.fromEntries(placed.map((node) => [node.id, node.type === CanvasNodeType.Audio ? "audio" : role]));
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptAssetRoles: { ...(node.metadata?.scriptAssetRoles || {}), ...roles } } } : node)));
                message.success(t("canvas.scriptNode.assetImported", { count: placed.length }));
            }
        },
        [attachScriptAssets, buildAssetItems, message, t],
    );

    // 把「节点 id → 分类」写进 metadata.scriptAssetRoles：铺链路时据此决定素材连到哪些镜
    // （角色逐镜按名字匹配，场景 / 道具 / 站位图逐镜全连）。
    const mergeScriptAssetRoles = useCallback((nodeId: string, roles: Record<string, ScriptAssetRole>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, scriptAssetRoles: { ...(node.metadata?.scriptAssetRoles || {}), ...roles } } } : node)));
    }, []);

    // 切换某张已链接素材的分类（脚本节点引用条上点分类胶囊时触发）。
    const handleAssetRoleChange = useCallback(
        (nodeId: string, assetNodeId: string, role: ScriptAssetRole) => {
            mergeScriptAssetRoles(nodeId, { [assetNodeId]: role });
        },
        [mergeScriptAssetRoles],
    );

    // 链接画布上已有节点为脚本节点的上游素材（等价于在画布上拖线，但不用离开脚本节点）。
    const handleLinkScriptAssets = useCallback(
        (nodeId: string, links: ScriptAssetLinkSelection[]) => {
            if (!links.length) return;
            setConnections((prev) => {
                const existing = new Set(prev.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId));
                const added = links.filter((link) => link.nodeId !== nodeId && !existing.has(link.nodeId)).map((link) => ({ id: nanoid(), fromNodeId: link.nodeId, toNodeId: nodeId }));
                return added.length ? [...prev, ...added] : prev;
            });
            mergeScriptAssetRoles(nodeId, Object.fromEntries(links.map((link) => [link.nodeId, link.role])));
            message.success(t("canvas.scriptNode.assetLinked", { count: links.length }));
        },
        [mergeScriptAssetRoles, message, t],
    );

    /**
     * 沿用资产：把「上一集」的资产搬到本集（用户 2026-11-15 第 01 条）。
     *
     * 三件事一次做完，缺一件都会「看起来搬了、其实没生效」：
     *  ① **补连线** —— 图不在资产池里，铺链路按分类兜底时根本看不到它；
     *  ② 合并 `scriptNameLocks` —— 跨集命中的关键：第二集表里出现同名角色 / 场景就直接连到这张图；
     *  ③ 合并 `scriptAssetRoles` —— 分类不跟着走，音频会被当成角色、场景会被逐镜全连。
     * 逐镜挂图（`scriptCellAssets` / `scriptRowAssets`）**不搬**：镜号从 1 重排，搬过去就是错位。
     */
    const handleInheritScriptAssets = useCallback(
        /**
         * @param payload.assetNodeIds 用户在弹窗里勾中的资产；**不传 = 全部**（04 剧集批量用这一档：
         *        同一批拆出来的集之间没有「挑几张」这回事，整批共享同一个资产池）。
         * @param payload.onlyNames 只搬这些资产名的锁（「一键生图前自动补共用」用：本集表里没出现的名字
         *        搬过来就是噪音，还会让「已锁定 N 个资产名」失真）。
         * @param payload.recordSource 是否把「来源集 / 自动沿用」写回本节点。组内批量合并时传 `false`：
         *        那一趟只是把别人的资产并进来，不该顺手把用户记着的来源集改掉。
         * @param payload.silent 不弹提示。04 是批量调用的，逐集弹两条 toast 会糊满屏幕 ——
         *        它自己用 `report()` 把进度写在反推节点上。
         */
        (nodeId: string, payload: { sourceId: string; assetNodeIds?: string[]; onlyNames?: string[]; options: ScriptAssetInheritOptions; auto: boolean; silent?: boolean; recordSource?: boolean }) => {
            const source = nodesRef.current.find((item) => item.id === payload.sourceId);
            const target = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || !target) return;
            const plan = buildScriptAssetInheritPlan({
                source,
                target,
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                assetNodeIds: payload.assetNodeIds,
                onlyNames: payload.onlyNames,
                options: payload.options,
            });
            // 组内合并（`recordSource: false`）什么都没搬到就整段跳过：不然每点一次生图都要白写一遍 state。
            if (payload.recordSource === false && !plan.connections.length && !Object.keys(plan.metadata).length) return;
            /**
             * 🔴 连线与 metadata 都要**同步写 `connectionsRef` / `nodesRef`**：
             * 04 是「这一集沿用完 → 紧接着下一集出表 / 生图 → 最后统一铺视频」一口气跑完的，
             * 铺链路读的全是 ref。只 `setState` 的话最后那一集刚补的连线与分类还没提交，
             * 铺出来的视频就会漏掉共享图（与 `handleDirectGenerateScriptAssets` 同一口径）。
             */
            if (plan.connections.length) {
                const keys = new Set(connectionsRef.current.map((connection) => `${connection.fromNodeId}\0${connection.toNodeId}`));
                const added = plan.connections.filter((connection) => !keys.has(`${connection.fromNodeId}\0${connection.toNodeId}`)).map((connection) => ({ id: nanoid(), ...connection }));
                if (added.length) {
                    connectionsRef.current = [...connectionsRef.current, ...added];
                    setConnections(connectionsRef.current);
                }
            }
            // 来源 / 自动开关无论这次搬了什么都要记住：用户选了「下一集沿用这一集」，就是长期意图。
            // 组内批量合并（`recordSource: false`）不改这两个键 —— 那趟只是在并资产。
            const recordSource = payload.recordSource !== false;
            const patchNode = (item: CanvasNodeData): CanvasNodeData =>
                item.id === nodeId
                    ? {
                          ...item,
                          metadata: {
                              ...item.metadata,
                              ...plan.metadata,
                              ...(recordSource ? { scriptAssetInheritSource: payload.sourceId, scriptAssetInheritAuto: payload.auto ? true : undefined } : {}),
                          },
                      }
                    : item;
            nodesRef.current = nodesRef.current.map(patchNode);
            setNodes((prev) => prev.map(patchNode));
            if (payload.silent) return;
            if (!plan.assetNodeIds.length && !Object.keys(plan.metadata).length) {
                message.warning(t("canvas.scriptNode.inheritNothing"));
                return;
            }
            message.success(t("canvas.scriptNode.inheritDone", { assets: plan.assetNodeIds.length, locks: plan.lockNames.length }));
        },
        [message, t],
    );

    /**
     * **点「一键生图」前先把该共用的资产补上**（用户 2026-11-18 第 01 条报障：
     * 「点了第一集一键生图，再点第二集一键生图，第二集没有共用第一集的资产图」）。
     *
     * 为什么不能只靠 `runScriptGeneration` 里那段自动沿用：它只在**出表那一刻**跑。
     * 04 的 ④-A 是「所有集同时出表」，那一刻上一集一张图都还没有 → 一条锁都搬不到；
     * 等用户手点生图时表早就存在了，不会再走那条路 → 两集各生一套、同名资产被生成两遍。
     *
     * 这里补的两路来源：
     *  ① `scriptAssetInheritAuto` 记着的来源集（04 拆集 / 弹窗勾过「下一集沿用」）；
     *  ② **资产关联组**里的其它机器（右键「资产关联」建组，04 拆出来的集也自动同组）。
     * 只搬「本集分镜表里真的出现过」的**名字锁**（连带这几张图的连线与分类），
     * 不搬逐镜挂图 —— 镜号会重排。整段幂等：没有新锁就一个字节都不写。
     *
     * @returns 本次新锁上的资产名数量（调用方可用它提示「共用了几张图」）。
     */
    const inheritSharedScriptAssets = useCallback(
        (nodeId: string): number => {
            const self = nodesRef.current.find((item) => item.id === nodeId);
            if (!self || self.type !== CanvasNodeType.Script) return 0;
            const rows = self.metadata?.scriptRows;
            if (!rows?.length) return 0;
            const names = scriptRowAssetNames(rows, resolveStoryScriptPresetId(self.metadata?.scriptPreset), normalizeStoryScriptExtraColumns(self.metadata?.scriptExtraColumns));
            if (!names.length) return 0;
            const sourceIds: string[] = [];
            const autoSource = self.metadata?.scriptAssetInheritAuto ? String(self.metadata?.scriptAssetInheritSource || "") : "";
            if (autoSource && autoSource !== nodeId) sourceIds.push(autoSource);
            for (const peer of collectScriptAssetGroupPeers(self, nodesRef.current, connectionsRef.current)) if (!sourceIds.includes(peer.id)) sourceIds.push(peer.id);
            if (!sourceIds.length) return 0;
            const countLocks = (id: string) => Object.keys(nodesRef.current.find((item) => item.id === id)?.metadata?.scriptNameLocks || {}).length;
            const before = countLocks(nodeId);
            for (const sourceId of sourceIds) {
                handleInheritScriptAssets(nodeId, {
                    sourceId,
                    onlyNames: names,
                    // 只要锁 + 由锁带出来的那几张图（`assets: false` 不会把对方整个资产池拖进来）
                    options: { assets: false, locks: true, columns: false, output: false },
                    auto: false,
                    silent: true,
                    recordSource: false,
                });
            }
            return Math.max(0, countLocks(nodeId) - before);
        },
        [handleInheritScriptAssets],
    );

    /**
     * 右键「资产关联」（原「用户 2026-11-18 第 02 条」那条，2026-11-20 扩到文本 / 反推节点）：
     * 把选中的节点串成一个**共用资产池**。
     *
     * 与「沿用资产」的区别：沿用的是 A → B 单向搬一次（还会记下「来源集」）；关联组是**互为一体** ——
     * 全组并集一次写进每一台机器，之后谁点生图都会先并组内其它机器已有的同名锁
     * （见 `inheritSharedScriptAssets`）。所以「谁先生成过这个角色，别人就直接挂那一张」。
     *
     * 🔴 2026-11-20 扩到**文本节点 / 反推视频节点**（用户：「在脚本生成器去执行周期有点偏后了，
     * 我可能会批量跑」）。这两类是纯载体：只领一个 `scriptAssetGroup`，
     * 之后从它们拆 / 建出来的脚本生成器靠 `resolveScriptAssetGroupId()` 认到同一个组。
     * 于是「第一集已经跑完，继续做第二集」可以在**拆集之前**就把两批绑在一起。
     *
     * 组 id 复用规则：选区里任何节点已经在某个组里（自己挂的，或从上游继承的），就沿用那个 id
     * （再点一次 = 把这批并进同一个组）；都没有才新建。这样「先关联 2 个、后来再多选 1 个再关联」
     * 不会把原来那组拆成两组。
     */
    const handleShareScriptAssets = useCallback(
        (ids: readonly string[]) => {
            const picked = new Set(ids);
            const seeds = nodesRef.current.filter((item) => isScriptAssetGroupCarrier(item) && picked.has(item.id));
            if (seeds.length < 2) {
                message.warning(t("canvas.scriptNode.shareNeedTwo"));
                return;
            }
            /**
             * 🔴 载体关联必须**顺着连线往下把脚本生成器一起标进组**（用户 2026-11-20）。
             *
             * 场景：第一集已经跑完（那批脚本生成器在画布上、锁也在它们身上），用户新开一台反推节点
             * 做第二集，然后右键把两台反推节点「资产关联」。
             * 如果只给两台反推节点写组 id，组里**一个脚本生成器都没有** →
             * `collectScriptAssetGroupPeers` 找不到上一集的锁 → 第二集照样全部重新生图，
             * 用户看到的就是「我明明关联了，怎么还在花钱」。
             *
             * 所以：从选中的载体出发只沿「载体 / 文本 / 脚本」往下走（不跟图片 / 视频，否则一路走到镜头图和成片），
             * 把遇到的脚本生成器一并标进这个组。**只写组 id**：真正的搬锁发生在点「一键生图」时
             * （`inheritSharedScriptAssets`），这里不批量改别人的锁 / 连线，避免一次点击改花半张画布。
             */
            const seedIds = new Set(seeds.map((item) => item.id));
            const targets = [...seeds];
            const queue = [...seeds];
            while (queue.length) {
                const current = queue.shift() as CanvasNodeData;
                for (const connection of connectionsRef.current) {
                    if (connection.fromNodeId !== current.id) continue;
                    const next = nodesRef.current.find((item) => item.id === connection.toNodeId);
                    if (!next || seedIds.has(next.id) || !isScriptAssetGroupCarrier(next)) continue;
                    seedIds.add(next.id);
                    targets.push(next);
                    if (next.type !== CanvasNodeType.Script) queue.push(next);
                }
            }
            const expanded = targets.filter((item) => !picked.has(item.id));
            const reuse =
                targets.map((item) => resolveScriptAssetGroupId(item, nodesRef.current, connectionsRef.current)).find(Boolean) || "";
            const plan = buildScriptAssetSharePlan({
                targets: seeds,
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                groupId: reuse || nanoid(),
            });
            for (const item of expanded) plan.metadata[item.id] = { scriptAssetGroup: plan.groupId };
            if (plan.connections.length) {
                const keys = new Set(connectionsRef.current.map((connection) => `${connection.fromNodeId}\0${connection.toNodeId}`));
                const added = plan.connections.filter((connection) => !keys.has(`${connection.fromNodeId}\0${connection.toNodeId}`)).map((connection) => ({ id: nanoid(), ...connection }));
                if (added.length) {
                    connectionsRef.current = [...connectionsRef.current, ...added];
                    setConnections(connectionsRef.current);
                }
            }
            const patchNode = (item: CanvasNodeData): CanvasNodeData => {
                const patch = plan.metadata[item.id];
                return patch ? { ...item, metadata: { ...item.metadata, ...patch } } : item;
            };
            // 与 `handleInheritScriptAssets` 同一口径：ref 先写，紧接着的生图 / 铺链路读的全是 ref。
            nodesRef.current = nodesRef.current.map(patchNode);
            setNodes((prev) => prev.map(patchNode));
            const scriptCount = seeds.filter((item) => item.type === CanvasNodeType.Script).length;
            if (scriptCount >= 2) {
                message.success(t("canvas.scriptNode.shareDone", { nodes: seeds.length, assets: plan.assetNodeIds.length, locks: plan.lockNames.length }));
            } else {
                /**
                 * 只选了载体（文本 / 反推视频，或只有 1 个脚本生成器）：没有锁可搬，
                 * 说清「这一下改的是**以后**」—— 否则用户会以为现在就共用了几张图。
                 */
                message.success(t("canvas.scriptNode.shareCarrierDone", { nodes: seeds.length }));
                if (expanded.length) message.info(t("canvas.scriptNode.shareCarrierLinked", { count: expanded.length }));
            }
            if (plan.conflicts.length) {
                message.warning(t("canvas.scriptNode.shareConflict", { names: plan.conflicts.map((item) => item.name).join(" / ") }));
            }
            if (plan.missingNames.length) {
                message.info(t("canvas.scriptNode.shareMissing", { names: plan.missingNames.join(" / ") }));
            }
        },
        [message, t],
    );

    /**
     * **确定性对齐**：按名字把「连到脚本节点的图」锁进表里，并把结果**同步**写进 `nodesRef`。
     *
     * 为什么不能只靠组件里那个自动对齐 effect：「一键视频」是「生成分镜表 → 立刻生图」一口气跑完的
     * —— `runScriptGeneration()` 把新表写进 `nodesRef` 之后，**同一轮微任务**就进到生图那一步；
     * 而 effect 要等渲染提交后才跑（宏任务）。等它跑到，这一批资产图**已经建出来并占住了格子**
     * （名字锁被新图抢先写上，`planScriptAssetAlignment` 反过来只会报 conflict），
     * 用户连上来、按剧本改好名的那几张就永远挂不上、也永远跳不过生成。
     * 用户看到的正是「一键视频不认我连的图，全都没挂进表、全都重新生成了」（2026-11-15 报障）。
     *
     * 所以凡是「读名字锁决定生不生图 / 连哪张图」的地方，都先同步调它一次：纯计算 + 只写 metadata，
     * 幂等（没有新锁就一个字节都不写，不会自激）。
     *
     * @param rowsOverride 刚生成、可能还没进 `metadata.scriptRows` 的那份表（一键视频用）。
     * @returns 本次挂上的资产名（去重；调用方据此提示 / 兜底跳过生成）。
     */
    const alignScriptAssetsByConnections = useCallback(
        (nodeId: string, rowsOverride?: readonly StoryScriptRow[] | null): string[] => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || source.type !== CanvasNodeType.Script) return [];
            const rows = rowsOverride?.length ? rowsOverride : source.metadata?.scriptRows;
            if (!rows?.length) return [];
            /**
             * 候选口径与脚本节点组件里那个自动对齐 effect **完全同源**：都走
             * `buildNodeMentionReferences`（直连进来的图 + 经 Config 枢纽挂进来的图 + 标注节点里的图），
             * 而不是「只看 `connection.toNodeId === nodeId` 的 Image 节点」。否则会出现两套名单 ——
             * 用户手动连一回能被对齐上，一走「一键视频」就漏掉（2026-11-15 报障的第二种成因）。
             */
            const candidates = buildNodeMentionReferences(source, nodesRef.current, connectionsRef.current)
                .filter((reference) => reference.kind === "image")
                .map((reference) => ({ nodeId: reference.nodeId, title: reference.title }));
            if (!candidates.length) return [];
            const plan = planScriptAssetAlignment({
                scriptNode: source,
                candidates,
                rows,
                preset: resolveStoryScriptPresetId(source.metadata?.scriptPreset),
                extras: normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns),
                // 用户亲手解绑过的图（按**图片标题**记）不碰，否则「点 × 又自己锁回来」。
                skipNames: source.metadata?.scriptAssetAlignSkip,
            });
            const names = Array.from(new Set(plan.matches.map((match) => match.name)));
            const extras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
            const preset = resolveStoryScriptPresetId(source.metadata?.scriptPreset);
            // 顺手清掉「无」格脏图，并把单名字格与名字锁对齐（连接图片留下的历史错挂）。
            const beforeCells = normalizeStoryScriptCellAssetMap(source.metadata?.scriptCellAssets, extras);
            const nextLocks = plan.metadata.scriptNameLocks || source.metadata?.scriptNameLocks;
            const syncedCells = syncSingletonNameCellAssetsToLocks(beforeCells, nextLocks, rows, extras, preset);
            const cellsChanged =
                Object.keys(beforeCells).length !== Object.keys(syncedCells).length ||
                Object.keys(beforeCells).some((key) => beforeCells[key]?.join() !== syncedCells[key]?.join()) ||
                Object.keys(syncedCells).some((key) => beforeCells[key]?.join() !== syncedCells[key]?.join());
            const applied = shouldApplyScriptAssetAlignment(plan);
            if (!applied && !cellsChanged) return names;
            const patch = (item: CanvasNodeData): CanvasNodeData =>
                item.id === nodeId
                    ? {
                          ...item,
                          metadata: {
                              ...item.metadata,
                              ...(plan.metadata.scriptNameLocks ? { scriptNameLocks: plan.metadata.scriptNameLocks } : {}),
                              ...(plan.metadata.scriptAssetRoles ? { scriptAssetRoles: plan.metadata.scriptAssetRoles } : {}),
                              ...(cellsChanged ? { scriptCellAssets: syncedCells } : {}),
                          },
                      }
                    : item;
            nodesRef.current = nodesRef.current.map(patch);
            setNodes((prev) => prev.map(patch));
            if (applied && names.length) message.success(t("canvas.scriptNode.alignLinkedMounted", { count: names.length, names: names.join("、") }));
            const unmatched = plan.unmatched.map((item) => item.title).filter(Boolean);
            if (applied && unmatched.length) message.warning(t("canvas.scriptNode.alignLinkedUnmatched", { names: unmatched.join("、") }));
            return names;
        },
        [message, setNodes, t],
    );

    /**
     * **确定性音色对齐**：把「连到脚本节点、标题改成角色名 / XX 的音色」的音频，按**这一镜有没有
     * 这个人说话**挂进「声音」列（`metadata.scriptRowAudios`），同样**同步**写进 `nodesRef`。
     *
     * 与 `alignScriptAssetsByConnections` 是同一套体例、同一处调用点（两个入口各调一次），
     * 只是判据不同（台词说话人 ← 图片是资产格名字）、写入字段不同（逐镜 vs 名字锁）。
     * 用户 2026-11-15 的口径：「链接了声音文件并改名，某镜张曼有台词就挂到那一镜的声音格」。
     *
     * 幂等：没有新增挂载就一个字节都不写、也不提示（`shouldApplyScriptVoiceAlignment`）。
     * @param rowsOverride 刚生成、可能还没进 `metadata.scriptRows` 的那份表（一键视频用）。
     * @returns 本次新挂上的音频标题（去重）。
     */
    const alignScriptVoicesByConnections = useCallback(
        (nodeId: string, rowsOverride?: readonly StoryScriptRow[] | null): string[] => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || source.type !== CanvasNodeType.Script) return [];
            const rows = rowsOverride?.length ? rowsOverride : source.metadata?.scriptRows;
            if (!rows?.length) return [];
            // 候选口径与图片对齐一致：`buildNodeMentionReferences` 里的音频（直连 + 经 Config 枢纽），
            // 这样「手动连一次」和「一键视频前」不会出现两套名单。
            const candidates = buildNodeMentionReferences(source, nodesRef.current, connectionsRef.current)
                .filter((reference) => reference.kind === "audio")
                .map((reference) => ({ nodeId: reference.nodeId, title: reference.title }));
            if (!candidates.length) return [];
            const plan = planScriptVoiceAlignment({
                scriptNode: source,
                candidates,
                rows,
                // 与图片共用一份解绑名单（按标题记）：用户在声音格点过 × 的音频不许被挂回来。
                skipNames: source.metadata?.scriptAssetAlignSkip,
                // 有对白没标说话人时，要靠本镜角色列兜底；自建角色列必须带上 preset / extras。
                preset: resolveStoryScriptPresetId(source.metadata?.scriptPreset),
                extras: normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns),
            });
            const titles = Array.from(new Set(plan.matches.map((match) => match.title)));
            if (!shouldApplyScriptVoiceAlignment(plan)) return titles;
            const patch = (item: CanvasNodeData): CanvasNodeData =>
                item.id === nodeId
                    ? { ...item, metadata: { ...item.metadata, ...(plan.metadata.scriptRowAudios ? { scriptRowAudios: plan.metadata.scriptRowAudios } : {}) } }
                    : item;
            nodesRef.current = nodesRef.current.map(patch);
            setNodes((prev) => prev.map(patch));
            if (titles.length) message.success(t("canvas.scriptNode.alignVoiceMounted", { count: titles.length, names: titles.join("、") }));
            const unmatched = plan.unmatched.map((item) => item.title).filter(Boolean);
            if (unmatched.length) message.info(t("canvas.scriptNode.alignVoiceUnmatched", { names: unmatched.join("、") }));
            return titles;
        },
        [message, setNodes, t],
    );

    /**
     * **预挂资产自动对齐**：脚本节点把「连上来的图按名字对上表里资产」算成补丁（`scriptNameLocks` /
     * `scriptAssetRoles`）后交给这里落库（用户 2026-11-13 口径：「改个大概相关的名字就自动挂到表里、
     * 不再二次生成」）。
     *
     * 判定全在 `lib/canvas/script-asset-align.ts`（组件里那个 effect 只负责「什么时候算」），
     * 这里只做一件事：把补丁**合并**进节点 metadata。合并而不是整份替换 —— 传进来的是
     * 「组件读到的锁 + 这次新加的」，而这两者之间可能已经有别的写入（比如用户刚在格子里锁了张图）。
     */
    const handleAlignScriptAssets = useCallback((nodeId: string, metadata: Partial<CanvasNodeMetadata>) => {
        if (!metadata || (!metadata.scriptNameLocks && !metadata.scriptAssetRoles && !metadata.scriptRowAudios)) return;
        const apply = (item: CanvasNodeData): CanvasNodeData => {
                if (item.id !== nodeId) return item;
                const nextLocks: Record<string, string[]> = { ...(item.metadata?.scriptNameLocks || {}) };
                for (const [name, ids] of Object.entries(metadata.scriptNameLocks || {})) {
                    nextLocks[name] = Array.from(new Set([...(nextLocks[name] || []), ...ids]));
                }
                // 逐镜声音只做并集：自动对齐算出「这一镜该有的音色」，不抹用户刚手动挂的配音。
                // 声音列：对齐计划给出的是「按对白校正后的整表」，必须整表替换。
                // 以前并集写入会把「角色列误挂的凯哥/小黄」永远留在每一镜上，摘不掉。
                return {
                    ...item,
                    metadata: {
                        ...item.metadata,
                        ...(metadata.scriptNameLocks ? { scriptNameLocks: nextLocks } : {}),
                        ...(metadata.scriptAssetRoles ? { scriptAssetRoles: { ...(item.metadata?.scriptAssetRoles || {}), ...metadata.scriptAssetRoles } } : {}),
                        ...(metadata.scriptRowAudios ? { scriptRowAudios: metadata.scriptRowAudios } : {}),
                    },
                };
        };
        // 同步 nodesRef：UI effect 挂完声音后立刻点铺链路，不能等下一帧 React 同步。
        nodesRef.current = nodesRef.current.map(apply);
        setNodes((prev) => prev.map(apply));
        // 音色挂载也立刻紧急落盘，避免刷新滚回未挂状态。
        if (metadata.scriptRowAudios) {
            updateProject(projectId, {
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                chatSessions: chatSessionsRef.current,
            });
            void flushCanvasStorePersist({ urgent: true });
        }
    }, [projectId, updateProject]);

    // 一键铺链路：每一镜铺出「文本（分镜提示词）→ 图片」两个节点，「视频」则按分段方式（单镜 / 每 N 镜 /
    // 按每段时长）合并——同一段里的多个关键帧会一起喂给那一个视频节点，多镜的提示词合成一条视频提示词。
    // 上游素材按分类连线：角色按分镜里的角色名逐镜匹配（名字一个都没对上时按「全连」兜底），场景 / 道具 /
    // 站位图对每一镜都成立。视频节点默认带上该段的运镜提示词（含分镜提示词）与总时长。
    /**
     * 铺完节点后把视角挪过去：否则节点落在脚本节点右侧屏幕外，用户会以为「点了没反应」。
     * - fit：把整组缩放进视口（单节点 / 少量节点）
     * - center：保持当前缩放，只把左上角那一片挪进视口（铺几十镜时整组太大，fit 会缩成蚂蚁）
     */
    const revealNodes = useCallback(
        (targets: CanvasNodeData[], mode: "fit" | "center" = "fit") => {
            if (!targets.length) return;
            const left = Math.min(...targets.map((item) => item.position.x));
            const top = Math.min(...targets.map((item) => item.position.y));
            const right = Math.max(...targets.map((item) => item.position.x + item.width));
            const bottom = Math.max(...targets.map((item) => item.position.y + item.height));
            const groupWidth = Math.max(1, right - left);
            const groupHeight = Math.max(1, bottom - top);
            const padding = 96;
            const k = mode === "fit" ? Math.min(Math.max(Math.min((size.width - padding * 2) / groupWidth, (size.height - padding * 2) / groupHeight), 0.05), 1.2) : Math.min(Math.max(viewportRef.current.k, 0.4), 1.2);
            const centerX = mode === "fit" ? left + groupWidth / 2 : left + Math.min(groupWidth, size.width / k) / 2;
            const centerY = mode === "fit" ? top + groupHeight / 2 : top + Math.min(groupHeight, size.height / k) / 2;
            cancelFocusAnimation();
            setViewport({ x: size.width / 2 - centerX * k, y: size.height / 2 - centerY * k, k });
        },
        [cancelFocusAnimation, size.height, size.width],
    );

    // AI 生成资产：手上没有图（或干脆想让 AI 出）时，用分镜表里的资产描述当提示词直接生成一张图。
    // 与「上传素材」走同一条路径——建图片节点 → 连成脚本节点上游 → 写上分类 → 立刻触发生成；
    // 图片节点会把结果写回自身，所以用户看到的就是「这张资产正在生成」。
    const handleGenerateScriptAsset = useCallback(
        (nodeId: string, role: ScriptAssetRole, prompt: string, title: string, styleTemplateId?: string, size?: string) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            const rawScene = prompt.trim();
            if (!source || !rawScene) return;
            /**
             * 角色外貌差异化（2026-11-24）：**单格生成也要和批量生成是同一张脸**。
             *
             * 档位读脚本节点、盐固定用脚本节点 id —— 与 `handleBatchGenerateScriptAssets` /
             * `handleDirectGenerateScriptAssets` 同源。不同源的话，用户在「按镜按资产」里逐格生成的角色
             * 会长成另一张脸（同一部片里同一个人换了两次脸）。非角色分类原样返回。
             */
            const scene = applyScriptCharacterLook([{ role, title: title.trim() || rawScene.slice(0, 24), prompt: rawScene }], {
                lookLevel: source.metadata?.scriptAssetLookLevel,
                lookSalt: nodeId,
            })[0].prompt.trim();
            const assetTitle = title.trim() || scene.slice(0, 24);
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            // 生图比例（弹窗里选的 9:16 / 16:9…）：写进 `metadata.size`（生图链路读它），
            // 同时把节点画成对应画幅 —— 否则画布上还是正方形，用户看不出自己选的比例生效了。
            const imageSize = resolveStoryScriptImageSize(size) || resolveStoryScriptImageSize(source.metadata?.scriptImageSize);
            const dims = nodeSizeFromRatio(imageSize, spec.width, spec.height) || { width: spec.width, height: spec.height };
            // 弹窗里挑的风格直接落到新图片节点上；**没挑就跟随脚本节点上那档**（用户 2026-11-08 第 04 条）。
            // 生图链路读的是节点自己的 metadata.styleTemplateId，之后在节点上的风格选择器里还能改。
            const nodeStyleTemplateId = styleTemplateId || source.metadata?.styleTemplateId;
            // 画质：全局没选具体档位（空 / auto）时**按 2K 出**，避免掉回 1K（见 `resolveScriptImageQuality`）。
            const qualityFallback = resolveScriptImageQuality(effectiveConfig.quality);
            const node = createCanvasNode(
                CanvasNodeType.Image,
                { x: 0, y: 0 },
                { prompt: scene, status: NODE_STATUS_IDLE, ...(imageSize ? { size: imageSize } : {}), ...(qualityFallback ? { quality: qualityFallback } : {}), ...(nodeStyleTemplateId ? { styleTemplateId: nodeStyleTemplateId } : {}) },
            );
            const placed = attachScriptAssets(source, [{ node: { ...node, title: assetTitle }, width: dims.width, height: dims.height }]);
            const created = placed[0];
            if (!created) return;
            // 分类写进脚本节点（内联：mergeScriptAssetRoles 声明在本回调之后，进依赖数组会 TDZ）。
            const withRole = (item: CanvasNodeData) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, scriptAssetRoles: { ...(item.metadata?.scriptAssetRoles || {}), [created.id]: role } } } : item);
            // 必须立刻同步 nodesRef：attachScriptAssets 只改 state，而紧接着的触发生成会读 nodesRef
            // 判断「这是不是一个图片节点（结果写回自身）」——不同步就会在旁边多长出一个空节点。
            nodesRef.current = [...nodesRef.current, created].map(withRole);
            setNodes((prev) => prev.map(withRole));
            revealNodes([created], "center");
            message.success(t("canvas.scriptNode.assetGenerating", { title: assetTitle }));
            // 生图会把图片节点标题改写成「提示词前 32 字」，资产节点要留住用户给的名字，生成结束后改回来。
            void Promise.resolve(generateNodeRef.current?.(created.id, "image", scene)).finally(() => {
                setNodes((prev) => prev.map((item) => (item.id === created.id && item.title !== assetTitle ? { ...item, title: assetTitle } : item)));
            });
        },
        [attachScriptAssets, message, revealNodes, t],
    );

    /**
     * 「一键生图 / 一键生视频」的运行态（用户 2026-11-18）：
     *
     * 这两颗按钮以前是「点一下开始、跑起来就 disabled」，用户想停只能去画布上逐张点停止。
     * 现在改成 toggle：**运行中再点一次 = 请求暂停**，后续的图 / 视频 / 重试一律不再发起。
     *
     * 键是 `scriptTaskKey(nodeId, kind)`（`nodeId::image` / `nodeId::video`），**刻意按 kind 分槽**：
     * 「一键视频」内部自己也会调这两个函数，共用一个槽会让两条流程互相掐死。
     * 暂停令牌本身在 `script-task-run.ts` 的模块级 Set 里（同步可见，见那个文件头注释），
     * 这份 state 只负责「按钮上显示什么」。
     */
    const [scriptTaskRuns, setScriptTaskRuns] = useState<Record<string, ScriptTaskRun>>({});
    const scriptTaskRunsRef = useRef<Record<string, ScriptTaskRun>>({});
    /** 正在跑的那几颗按钮的键（同步）：用来判定「这一下点击是开始还是暂停」。 */
    const scriptTaskRunningRef = useRef<Set<string>>(new Set());

    /** 写运行态；`run = null` 表示这一趟结束（按钮回到默认文案）。 */
    const patchScriptTaskRun = useCallback((nodeId: string, kind: ScriptTaskKind, run: ScriptTaskRun | null) => {
        const key = scriptTaskKey(nodeId, kind);
        if (run) {
            scriptTaskRunsRef.current = { ...scriptTaskRunsRef.current, [key]: run };
            setScriptTaskRuns((prev) => ({ ...prev, [key]: run }));
            return;
        }
        const next = { ...scriptTaskRunsRef.current };
        delete next[key];
        scriptTaskRunsRef.current = next;
        setScriptTaskRuns((prev) => {
            if (!(key in prev)) return prev;
            const copy = { ...prev };
            delete copy[key];
            return copy;
        });
    }, []);

    /** 这一趟开跑：清掉上一次的暂停令牌 + 记 running。返回「要不要真的开跑」（已在跑就返回 false）。 */
    const beginScriptTask = useCallback(
        (nodeId: string, kind: ScriptTaskKind): boolean => {
            const key = scriptTaskKey(nodeId, kind);
            if (scriptTaskRunningRef.current.has(key)) return false;
            clearScriptTaskPause(nodeId, kind);
            scriptTaskRunningRef.current.add(key);
            patchScriptTaskRun(nodeId, kind, { status: "running" });
            return true;
        },
        [patchScriptTaskRun],
    );

    /**
     * 这一趟收尾。`paused` = 是「用户点暂停 / 中途被判暂停」结束的 → 保留「已暂停」让用户看得见；
     * 正常跑完 → 把运行态删掉，按钮回到默认文案（下一步可以直接再点一次）。
     */
    const finishScriptTask = useCallback(
        (nodeId: string, kind: ScriptTaskKind, paused: boolean, message?: string) => {
            const key = scriptTaskKey(nodeId, kind);
            scriptTaskRunningRef.current.delete(key);
            clearScriptTaskPause(nodeId, kind);
            patchScriptTaskRun(nodeId, kind, paused ? { status: "paused", message } : null);
        },
        [patchScriptTaskRun],
    );

    /**
     * 节点 UI 上「再点一次」的入口：把暂停令牌打进这一趟正在跑的循环里。
     *
     * 这里**不直接 stop 请求**：生图 / 视频都是「点出去就不再管」的 fire-and-forget，
     * 强行 abort 会让节点留下「已取消」的空壳，用户还得自己删。让在跑的那几张自己落定、
     * 只把**后续**掐掉，更符合用户那句「即暂停后续的操作」。
     * 唯一的例外是分镜表（文本请求，一次几十秒）：它在 `handleOneClickVideo` 里有现成的 abort，
     * 那一层自己会停。
     */
    const handlePauseScriptTask = useCallback(
        (nodeId: string, kind: ScriptTaskKind) => {
            const key = scriptTaskKey(nodeId, kind);
            if (!scriptTaskRunningRef.current.has(key)) return;
            if (isScriptTaskPauseRequested(nodeId, kind)) return;
            requestScriptTaskPause(nodeId, kind);
            patchScriptTaskRun(nodeId, kind, { status: "paused", message: t("canvas.scriptNode.taskPausing") });
        },
        [patchScriptTaskRun, t],
    );

    /**
     * 一键批量生成资产图：把弹窗里勾好的角色 / 场景 / 道具一次铺成图片节点，再逐张触发生图。
     *
     * 只有四点和单张不同，且都用 `lib/canvas/script-asset-batch.ts` 的口径，别在组件里另算：
     *  ① **摆位**：贴脚本节点**左侧**排成一片（右边缘距脚本左边缘 48px，竖向排在脚本窗口高度里、
     *     塞不下往左开新列，最多 3 列，整块以脚本窗口垂直中线为中心）—— 用户 2026-11-08 口径：
     *     「紧挨着左侧边框，最多间隔一个图片窗口节点的间距」，不再是一列往脚本下方拖长尾；
     *  ② **模型**：默认取「配置偏好 → 默认模型 → 默认生图模型」；只有用户在弹窗里改过模型栏才写进
     *     每张图的 `metadata.model`（没改就不写 = 继续跟随偏好，以后改偏好这批也跟得上）；
     *  ③ **挂载**：每张图直接写回它那条资产出现过的**每一格**（`scriptCellAssets`）并按资产名上锁
     *     （`scriptNameLocks`）—— 用户原话「批量生成的图也需要直接挂载到具体的资产上」；
     *  ④ **提交**：一批可能十几张，按 `SCRIPT_ASSET_LAUNCH_BATCH` 分批，不一次打满上游。
     *
     * 🔴 2026-11-08 第 16 条：**版式与画幅跟「一键直接生图」完全同一条公式**
     * （`applyScriptAssetDirectDecorations` + `resolveScriptAssetSizeForRole`）。以前这一条路既不加
     * 词库视图版式、又把同一个 `scriptImageSize` 套给整批（角色因此可能是 16:9 甚至方图），
     * 用户看到的「有的有头有的无头、比例不对」就是这两条路的差异造成的。
     */
    const handleBatchGenerateScriptAssets = useCallback(
        (nodeId: string, items: ScriptAssetBatchItem[], options?: { styleTemplateId?: string; size?: string; model?: string }) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            const raw = items.filter((item) => item.title.trim() && item.prompt.trim());
            if (!source || !raw.length) return;
            // 画幅：角色 9:16 硬规则；场景 / 道具用弹窗里选的比例（没选 = 16:9）。见 `resolveScriptAssetSizeForRole`。
            const preferredSize = options?.size || source.metadata?.scriptImageSize;
            const resolveSize = (role: ScriptAssetRole) => resolveScriptAssetSizeForRole(role, preferredSize);
            const wanted = applyScriptAssetDirectDecorations(raw, effectiveConfig.textPrompts, resolveSize, {
                // 角色外貌差异化（2026-11-24）：档位读脚本节点，盐固定用**脚本节点 id** ——
                // 「一键直接生图」与「一键批量生成」必须共用同一个盐，否则同一角色会抽到两组锚点。
                lookLevel: source.metadata?.scriptAssetLookLevel,
                lookSalt: source.id,
            });
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            // 画质保底：全局没选具体档位（空 / auto）时这一批按 2K 出（见 `resolveScriptImageQuality`）。
            const batchQualityFallback = resolveScriptImageQuality(effectiveConfig.quality);
            // 逐张按**自己的**画幅算格子：角色竖版、场景横版混在同一片资产阵里，不再硬塞成一个统一方格。
            const planned = wanted.map((item) => {
                const imageSize = resolveSize(item.role);
                const dims = nodeSizeFromRatio(imageSize, spec.width, spec.height) || { width: spec.width, height: spec.height };
                return { item, imageSize, width: Math.round(dims.width), height: Math.round(dims.height) };
            });
            // 资产阵：贴脚本左边框（48px）、竖向排在脚本窗口高度里、塞不下往左开新列（最多 3 列），
            // 整块以脚本窗口垂直中线为中心 —— 所以不会再出现「一排图甩到脚本下方」或「图飘在一条街外」。
            const layout = planScriptAssetGrid({
                source: { id: source.id, position: source.position, width: source.width, height: source.height },
                sizes: planned.map((cell) => ({ width: cell.width, height: cell.height })),
                occupied: collectScriptAssetOccupied(nodesRef.current, source.id),
            });
            const slots = layout.slots;
            if (!slots.length) {
                message.warning(t("canvas.scriptNode.batchAssetNoRoom"));
                return;
            }
            const created = planned.slice(0, slots.length).map((cell, index) => {
                // 风格：弹窗里挑的优先，没挑就跟随脚本节点上那档（2026-11-08 第 04 条）。
                const batchStyleTemplateId = options?.styleTemplateId || source.metadata?.styleTemplateId;
                const node = createCanvasNode(
                    CanvasNodeType.Image,
                    { x: 0, y: 0 },
                    {
                        prompt: cell.item.prompt,
                        status: NODE_STATUS_IDLE,
                        ...(cell.imageSize ? { size: cell.imageSize } : {}),
                        // 画质：全局没选具体档位（空 / auto）时按 2K 出（见 `resolveScriptImageQuality`）。
                        ...(batchQualityFallback ? { quality: batchQualityFallback } : {}),
                        // 弹窗里挑的模型：`buildGenerationConfig` 读的就是 `metadata.model`，
                        // 所以这一批（以及之后在这个节点上点重生成）都走同一个模型。
                        ...(options?.model ? { model: options.model } : {}),
                        ...(batchStyleTemplateId ? { styleTemplateId: batchStyleTemplateId } : {}),
                        // 资产阵标记：铺链路据此给老画布右侧资产图让位（本批新增的图不再据它在左侧续排，
                        // 新一批会整块让到左边另起一片，见 lib 的 planScriptAssetGrid）。
                        scriptAssetLane: source.id,
                    },
                );
                return { ...node, title: cell.item.title, width: cell.width, height: cell.height, position: slots[index] };
            });
            // 分类写进脚本节点（内联：mergeScriptAssetRoles 声明在本回调之后，进依赖数组会 TDZ）。
            const roles: Record<string, ScriptAssetRole> = Object.fromEntries(created.map((node, index) => [node.id, planned[index].item.role]));
            /**
             * **挂到具体资产上**（用户 2026-11-07 第 4 条）。
             *
             * 只连一根线到脚本节点是不够的：表里的资产格还是空的、铺链路时也认不出
             * 「这张图就是张三」。所以每张图都要写回它那条资产出现过的**每一格**：
             *  - `scriptCellAssets`（`镜号:资产列` → 追加）：表里立刻显示出这张图，铺链按「精准指定」连；
             *  - `scriptNameLocks`（资产名 → 并集）：同名在别的镜再次出现时认同一张图。
             * 口径与单格生成（`appendCellAssets`）完全一致，都走 lib 的 `mountScriptAssetToCells`。
             */
            const mountExtras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
            const mountTargets = buildScriptAssetBatchMounts(source.metadata?.scriptRows);
            let mountedCells = source.metadata?.scriptCellAssets;
            let mountedLocks = source.metadata?.scriptNameLocks;
            created.forEach((node, index) => {
                const item = wanted[index];
                if (!item) return;
                const mounted = mountScriptAssetToCells({ cells: mountedCells, locks: mountedLocks, mounts: mountTargets[item.key] || [], nodeId: node.id, extras: mountExtras });
                mountedCells = mounted.cells;
                mountedLocks = mounted.locks;
            });
            const withRoles = (item: CanvasNodeData) =>
                item.id === nodeId
                    ? {
                          ...item,
                          metadata: {
                              ...item.metadata,
                              scriptAssetRoles: { ...(item.metadata?.scriptAssetRoles || {}), ...roles },
                              scriptCellAssets: mountedCells,
                              scriptNameLocks: mountedLocks,
                          },
                      }
                    : item;
            setNodes((prev) => [...prev.map(withRoles), ...created]);
            setConnections((prev) => [...prev, ...created.map((node) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: nodeId }))]);
            // 必须立刻同步 nodesRef：紧接着的触发生成会读它判断「这是不是一个图片节点」（结果写回自身）。
            nodesRef.current = [...nodesRef.current.map(withRoles), ...created];
            setSelectedNodeIds(new Set(created.map((node) => node.id)));
            setSelectedConnectionId(null);
            revealNodes(created, "center");
            message.success(t("canvas.scriptNode.batchAssetStarted", { count: created.length }));
            if (created.length < wanted.length) message.info(t("canvas.scriptNode.batchAssetSkipped", { count: wanted.length - created.length }));

            void (async () => {
                for (let index = 0; index < created.length; index += SCRIPT_ASSET_LAUNCH_BATCH) {
                    const chunk = created.slice(index, index + SCRIPT_ASSET_LAUNCH_BATCH);
                    await Promise.all(
                        chunk.map((node, offset) => {
                            const prompt = wanted[index + offset].prompt;
                            // 生图会把标题改写成「提示词前 32 字」，资产节点要留住资产名，生成结束后改回来。
                            return Promise.resolve(generateNodeRef.current?.(node.id, "image", prompt)).finally(() => {
                                setNodes((prev) => prev.map((item) => (item.id === node.id && item.title !== node.title ? { ...item, title: node.title } : item)));
                            });
                        }),
                    );
                }
            })();
        },
        [message, revealNodes, t],
    );

    /**
     * 「一键直接生图」：**不弹勾选窗**，把分镜表里还缺图的角色 / 场景 / 道具铺成图片节点并立刻开生。
     *
     * 用户 2026-11-07 口径：「在一键铺视频链路并生成按钮的左边，添加一键直接生图按钮，直接将分镜表中的
     * 相关图进行生成……跟一键批量生成的区分是一键直接生图是直接全生图，不进行筛选哪些生哪些不生。」
     * 这里的「不筛选」= **不弹勾选窗**；2026-12-08 起**已有同名图 / 名字锁**仍跳过，避免跨机草稿二次点击狂生。
     *
     * 所以与 `handleBatchGenerateScriptAssets` 的差别主要是**不弹勾选窗**，其余（资产阵摆位 / 挂格 / 分批提交）**完全共用**：
     *  ① **选谁**：表里全部角色 / 场景 / 道具（剔除站位图）；**已有同名图 / 名字锁**的跳过，避免跨机草稿
     *     或二次点击把整表再狂生一遍（2026-12-08：用户报障一键生出 76 张）；
     *  ② **画幅**：逐条按分类**写死**（角色 9:16、场景 / 道具 16:9），见 `resolveScriptAssetDirectSize`；
     *     🔴 **不接受节点「生图比例」覆盖** —— 曾经收过 `metadata.scriptImageSize`，那份选择器一旦是 16:9，
     *     角色也被整批改成 16:9，用户报障「角色没有按照 9x16 去生」就是它。那颗选择器只管
     *     「添加资产 / 一键批量生成 / 铺链路」，与这颗按钮无关。
     * 模型**不写** `metadata.model` ⇒ 走运行时回落 = 「配置偏好里的默认生图模型」，以后改偏好这批也跟得上。
     */
    const handleDirectGenerateScriptAssets = useCallback(
        /**
         * @param options.model 「一键视频」用：本批资产图**固定用这个模型**（写进节点 `metadata.model`）。
         *                    不传 = 留空，走运行时回落「配置偏好 → 默认生图模型」（手动点这颗按钮的老口径）。
         * @param options.skipAssetKeys 这一批**不要生成**的资产键（`分类:标题`）。给「一键视频」用：
         *                    反推节点上连进来的产品参考图已经直接挂到道具格了（见 `matchScriptAssetReferences`），
         *                    再生成一张同名道具图就是白花钱、而且会和真产品图抢资产锁。
         * @param options.shouldStop 用户点了「暂停」（2026-11-18）→ 返回 true 就**不再发下一批**。
         *                    不传 = 读本节点 `image` 槽的暂停令牌（手动点「一键生图」走这条）。
         *                    「一键视频」传自己的 `oneClick` 槽，两条流程互不干扰。
         * @param options.trackRun 要不要在脚本节点按钮上显示运行态。手动点「一键生图」= true；
         *                    「一键视频」/ 04 内部调用 = false（那颗按钮的状态由 `oneClickVideoRuns` 承载）。
         * @returns 本批新建的图片节点。**同步返回**（生成在后台跑），「一键视频」据此等结果 / 挑失败的重试。
         */
        (nodeId: string, options?: { model?: string; skipAssetKeys?: readonly string[]; shouldStop?: () => boolean; trackRun?: boolean }): { created: CanvasNodeData[] } => {
            const tracked = options?.trackRun !== false;
            const shouldStop = options?.shouldStop || (() => isScriptTaskPauseRequested(nodeId, "image"));
            if (tracked && !beginScriptTask(nodeId, "image")) {
                // 上一次那一趟还在收尾（最多几秒）：别并发再起一批，也别假装开始了。
                message.info(t("canvas.scriptNode.taskStopping"));
                return { created: [] };
            }

            /**
             * ⚠️ **先把该共用的资产补上**（用户 2026-11-18 第 01 条）：04 拆出来的两集各自手点
             * 「一键生图」时，第二集必须先拿到第一集已有的**同名资产锁**，否则它会自己再生成一套 ——
             * `runScriptGeneration` 里那段自动沿用只在出表那一刻跑，而 04 是「同时出表、图后到」，
             * 那一刻锁还是空的。详见 `inheritSharedScriptAssets` 的注释。
             */
            inheritSharedScriptAssets(nodeId);
            /**
             * ⚠️ **先对齐、再决定生什么**：连进来、名字对上的图必须先落成名字锁，
             * 否则「一键视频」会在同一轮里把它们全当「这个资产还没图」重新生成一遍
             * （= 用户报障「连了图、改了名，一键视频不认，全都重新生成」，2026-11-15）。
             */
            alignScriptAssetsByConnections(nodeId);
            // 音色同理：台词对上「张曼」的那几镜要先把音轨挂进声音列，铺链路才连得到这一段配音。
            alignScriptVoicesByConnections(nodeId);
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source) {
                if (tracked) finishScriptTask(nodeId, "image", false);
                return { created: [] };
            }            /**
             * 跳过表 = 本次调用方点名的键 ∪ **节点上落库的「参考图已挂载」键**。
             *
             * 后者是 2026-11-09 报障的修法：用户把产品图连到反推节点、一键视频挂上了、道具也不再单独生图，
             * 但他**再点一次「批量生成资产图」**（或第二次跑一键视频时 03 没把参考图传下来）时，
             * 这个函数只认调用方传进来的 `skipAssetKeys`，于是给那件道具重新生了一张图、
             * 还把挂好的产品图从格子里顶掉。清单落库之后，任何一轮批量生图都绕不开它。
             */
            const skipKeys = new Set([
                ...(options?.skipAssetKeys || []).map((key) => String(key || "")),
                ...(source.metadata?.scriptReferenceAssetKeys || []).map((key) => String(key || "")),
            ].filter(Boolean));
            // 站位图在 buildScriptAssetDirectItems 里就剔掉了。
            // 再按分类补上**词库里的视图版式**（用户 2026-11-08：角色 →「无头 9x16 竖版排版」、
            // 场景 →「2x2 场景宫格图」），以及**场景 / 道具的空景尾缀**与**画幅的首尾声明**（画幅开头
            // 一句、最后一行再钉一次，见 `applyScriptAssetDirectDecorations` 的顺序说明）。这里就地改 prompt，
            // 所以「节点上显示的提示词」与「真正发给生图模型的提示词」是同一份（下面 `cell.item.prompt` 两处读的都是它）。
            // ⚠️ `skipAssetKeys` 必须在**整形之前**过滤：键是 `分类:标题`，与整形无关，早过滤少算一批提示词。
            /**
             * 跳过两类「已经有图」的资产，避免一键狂生：
             *  ① 名字锁（自己锁的 / 共用沿用 / 对齐挂上的）；
             *  ② 已连到本脚本、标题对得上的图（跨机草稿打开后锁可能指到死 id，但图还在画布上）。
             */
            const aliveImageIds = nodesRef.current.filter((node) => node.type === CanvasNodeType.Image).map((node) => node.id);
            const aliveImageIdSet = new Set(aliveImageIds);
            const existingAssets = buildNodeMentionReferences(source, nodesRef.current, connectionsRef.current)
                .filter((reference) => reference.kind === "image")
                .filter((reference) => aliveImageIdSet.has(reference.nodeId))
                .map((reference) => ({
                    nodeId: reference.nodeId,
                    title: reference.title,
                    role: source.metadata?.scriptAssetRoles?.[reference.nodeId] ?? null,
                }));
            // 也把画布上「带着 scriptAssetLane=本脚本」的资产图算进去（未必还连着线）。
            for (const node of nodesRef.current) {
                if (node.type !== CanvasNodeType.Image || node.metadata?.scriptAssetLane !== source.id) continue;
                if (!aliveImageIdSet.has(node.id)) continue;
                if (existingAssets.some((item) => item.nodeId === node.id)) continue;
                existingAssets.push({
                    nodeId: node.id,
                    title: node.title || "",
                    role: source.metadata?.scriptAssetRoles?.[node.id] ?? null,
                });
            }
            const prepared = mergeScriptAssetBatchLockedIds(
                buildScriptAssetDirectItems(source.metadata?.scriptRows, existingAssets)
                    .filter((item) => !skipKeys.has(item.key))
                    .filter((item) => item.title.trim() && item.prompt.trim()),
                source.metadata?.scriptNameLocks,
                aliveImageIds,
            );
            const skippedExisting = prepared.filter((item) => item.existingNodeIds.length > 0);
            const missing = prepared.filter((item) => !item.existingNodeIds.length);
            const wanted = applyScriptAssetDirectDecorations(missing, effectiveConfig.textPrompts, undefined, {
                // 与「一键批量生成」同一个盐（脚本节点 id）—— 两条路出来的角色必须是同一张脸。
                lookLevel: source.metadata?.scriptAssetLookLevel,
                lookSalt: source.id,
            });
            /**
             * 全部都已有图 ≠ 「表里没有资产」：共用/沿用上来之后第二集很常见就是这个状态。
             * 以前两句都弹 `directAssetEmpty`（「分镜表里还没有可生成的资产」），用户会以为剧本没解析出来。
             */
            const lockedCount = skippedExisting.length;
            if (!wanted.length) {
                if (lockedCount) message.success(t("canvas.scriptNode.directAssetAllShared", { count: lockedCount }));
                else message.warning(t("canvas.scriptNode.directAssetEmpty"));
                if (tracked) finishScriptTask(nodeId, "image", false);
                return { created: [] };
            }
            if (lockedCount) message.info(t("canvas.scriptNode.directAssetLockedSkip", { count: lockedCount }));
            /**
             * 「有没有调用词库里那条版式」以前只能靠猜：匹配不上是**静默跳过**的。
             * 现在没命中就明说一句（只提示、不阻塞），用户一眼能分辨「没挂上」和「挂上了但模型没听」。
             */
            const missingViews = resolveMissingScriptAssetViewTemplates(wanted, effectiveConfig.textPrompts);
            if (missingViews.length) message.info(t("canvas.scriptNode.viewTemplateMissing", { names: missingViews.join(" / ") }));
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            // 画质保底：全局没选具体档位（空 / auto）时「一键直接生图」这一批按 2K 出
            // —— 只写比例的节点会一路回落到 `DEFAULT_IMAGE_SHORT_SIDE` 的 1K（见 `resolveScriptImageQuality`）。
            const directQualityFallback = resolveScriptImageQuality(effectiveConfig.quality);
            const planned = wanted.map((item) => {
                // ⚠️ 只传分类，没有第二个参数：比例是硬规则，任何节点字段都不许改它。
                const imageSize = resolveScriptAssetDirectSize(item.role);
                const dims = nodeSizeFromRatio(imageSize, spec.width, spec.height) || { width: spec.width, height: spec.height };
                return { item, imageSize, width: Math.round(dims.width), height: Math.round(dims.height) };
            });
            // 混合画幅（角色 9:16 / 场景道具 16:9）走同一个资产阵：每张按自己的真实宽高落在格子中央，
            // 不再塞进统一方格，也不再「从脚本顶边一路往下摞」。
            const layout = planScriptAssetGrid({
                source: { id: source.id, position: source.position, width: source.width, height: source.height },
                sizes: planned.map((cell) => ({ width: cell.width, height: cell.height })),
                occupied: collectScriptAssetOccupied(nodesRef.current, source.id),
            });
            const slots = layout.slots;
            if (!slots.length) {
                message.warning(t("canvas.scriptNode.batchAssetNoRoom"));
                if (tracked) finishScriptTask(nodeId, "image", false);
                return { created: [] };
            }
            const created = planned.slice(0, slots.length).map((cell, index) => {
                const node = createCanvasNode(
                    CanvasNodeType.Image,
                    { x: 0, y: 0 },
                    {
                        prompt: cell.item.prompt,
                        status: NODE_STATUS_IDLE,
                        ...(cell.imageSize ? { size: cell.imageSize } : {}),
                        // 画质：全局没选具体档位（空 / auto）时按 2K 出（见 `resolveScriptImageQuality`）。
                        ...(directQualityFallback ? { quality: directQualityFallback } : {}),
                        // 风格模板：直接生图没有弹窗，统一跟随脚本节点上那档（2026-11-08 第 04 条）。
                        ...(source.metadata?.styleTemplateId ? { styleTemplateId: source.metadata.styleTemplateId } : {}),
                        // ⚠️ 默认**不写** `model`：留空 = 生成时回落「配置偏好 → 默认生图模型」。
                        // 只有「一键视频」显式指定模型时才写（它要按模型分轮次重试 / 托底）。
                        ...(options?.model ? { model: options.model } : {}),
                        scriptAssetLane: source.id,
                    },
                );
                return { ...node, title: cell.item.title, width: cell.width, height: cell.height, position: slots[index] };
            });
            const roles: Record<string, ScriptAssetRole> = Object.fromEntries(created.map((node, index) => [node.id, planned[index].item.role]));
            const mountExtras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
            const mountTargets = buildScriptAssetBatchMounts(source.metadata?.scriptRows);
            let mountedCells = source.metadata?.scriptCellAssets;
            let mountedLocks = source.metadata?.scriptNameLocks;
            created.forEach((node, index) => {
                const cell = planned[index];
                if (!cell) return;
                const mounted = mountScriptAssetToCells({ cells: mountedCells, locks: mountedLocks, mounts: mountTargets[cell.item.key] || [], nodeId: node.id, extras: mountExtras });
                mountedCells = mounted.cells;
                mountedLocks = mounted.locks;
            });
            const withRoles = (item: CanvasNodeData) =>
                item.id === nodeId
                    ? {
                          ...item,
                          metadata: {
                              ...item.metadata,
                              scriptAssetRoles: { ...(item.metadata?.scriptAssetRoles || {}), ...roles },
                              scriptCellAssets: mountedCells,
                              scriptNameLocks: mountedLocks,
                          },
                      }
                    : item;
            setNodes((prev) => [...prev.map(withRoles), ...created]);
            setConnections((prev) => [...prev, ...created.map((node) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: nodeId }))]);
            // 紧接着的触发生成要读 nodesRef 判断「这是不是一个图片节点」（结果写回自身），必须先同步。
            nodesRef.current = [...nodesRef.current.map(withRoles), ...created];
            setSelectedNodeIds(new Set(created.map((node) => node.id)));
            setSelectedConnectionId(null);
            revealNodes(created, "center");
            message.success(t("canvas.scriptNode.directAssetStarted", { count: created.length }));
            if (created.length < wanted.length) message.info(t("canvas.scriptNode.batchAssetSkipped", { count: wanted.length - created.length }));

            void (async () => {
                /**
                 * 用户点了「暂停」（2026-11-18）→ **不再发下一批**。已经点出去的这几张不 abort
                 * （钱已经付了，强行取消只会在画布上留一堆「已取消」的空图），让它们自己落定。
                 */
                let paused = false;
                try {
                    for (let index = 0; index < created.length; index += SCRIPT_ASSET_LAUNCH_BATCH) {
                        if (shouldStop()) {
                            paused = true;
                            break;
                        }
                        const chunk = created.slice(index, index + SCRIPT_ASSET_LAUNCH_BATCH);
                        await Promise.all(
                            chunk.map((node, offset) => {
                                const prompt = planned[index + offset].item.prompt;
                                // 生图会把标题改写成「提示词前 32 字」，资产节点要留住资产名，生成结束后改回来。
                                return Promise.resolve(generateNodeRef.current?.(node.id, "image", prompt)).finally(() => {
                                    setNodes((prev) => prev.map((item) => (item.id === node.id && item.title !== node.title ? { ...item, title: node.title } : item)));
                                });
                            }),
                        );
                    }
                    // 最后一批跑完时用户才点的暂停：也算暂停（剩下的没发了）。
                    if (!paused && shouldStop()) paused = true;
                } finally {
                    /**
                     * ⚠️ 必须放 `finally`：运行态一旦卡在 running，那颗按钮就永远显示「暂停」，
                     * 用户再也点不回「一键生图」（这是「点了没反应」最难查的一种）。
                     */
                    if (tracked) finishScriptTask(nodeId, "image", paused, paused ? t("canvas.scriptNode.taskPaused") : undefined);
                }
            })();
            return { created };
        },
        [alignScriptAssetsByConnections, alignScriptVoicesByConnections, beginScriptTask, effectiveConfig.quality, effectiveConfig.textPrompts, finishScriptTask, inheritSharedScriptAssets, message, revealNodes, t],
    );

    // ---- 逐镜「镜头图」（metadata.scriptRowAssets）----
    // 与上面那套「整表资产」并列、但语义不同：资产是整表共享的参考图（按分类逐镜分派），镜头图是
    // **按镜指定**的成片关键帧，铺链路时只连到这一镜的图片节点、并随该分组合并进视频节点。
    // 三条路（导入 / 链接 / 生成）都写回同一张 map；这些图**不连**脚本节点，否则会被当成整表资产。

    /** 逐镜关联整体替换（弹窗确认、或缩略图上的 × 解绑）。 */
    const handleRowAssetsChange = useCallback((nodeId: string, shotNo: number, ids: string[]) => {
        setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, scriptRowAssets: setStoryScriptRowAssetIds(item.metadata?.scriptRowAssets, shotNo, ids) } } : item)));
    }, []);

    /** 把新节点追加关联到某一镜（保留这一镜已有的图）。 */
    const appendRowAssets = useCallback((nodeId: string, shotNo: number, ids: string[]) => {
        if (!ids.length) return;
        setNodes((prev) =>
            prev.map((item) =>
                item.id === nodeId ? { ...item, metadata: { ...item.metadata, scriptRowAssets: setStoryScriptRowAssetIds(item.metadata?.scriptRowAssets, shotNo, [...scriptRowAssetIds(item.metadata?.scriptRowAssets, shotNo), ...ids]) } } : item,
            ),
        );
    }, []);

    /**
     * 把逐镜图片（「镜头图」与「按镜按资产」图位，两者落点一致）摆在脚本节点**下方**横向排开（不连线）。
     * 刻意不复用 `attachScriptAssets`：它的落点是节点左侧，正好是「整表资产」的地盘，两类图会叠在一起。
     * 起始 x 按「这张表已经关联过多少张逐镜图」右移，连着导入几批也不会原地重叠。
     */
    const placeRowAssetNodes = useCallback((source: CanvasNodeData, items: Array<{ node: CanvasNodeData; width: number; height: number }>) => {
        if (!items.length) return [] as CanvasNodeData[];
        const gap = 24;
        const countMap = (map?: Record<string, string[]>) => Object.values(map || {}).reduce((sum, ids) => sum + (Array.isArray(ids) ? ids.length : 0), 0);
        const laid = countMap(source.metadata?.scriptRowAssets) + countMap(source.metadata?.scriptCellAssets) + countMap(source.metadata?.scriptRowAudios);
        let cursorX = source.position.x + laid * (NODE_DEFAULT_SIZE[CanvasNodeType.Image].width + gap);
        const baseY = source.position.y + source.height + 48;
        const placed = items.map((item) => {
            const next: CanvasNodeData = { ...item.node, width: item.width, height: item.height, position: { x: cursorX, y: baseY } };
            cursorX += item.width + gap;
            return next;
        });
        setNodes((prev) => [...prev, ...placed]);
        setSelectedNodeIds(new Set(placed.map((node) => node.id)));
        setSelectedConnectionId(null);
        return placed;
    }, []);

    /** 逐镜导入本地图片：建节点并立刻关联到这一镜（只收图片，视频 / 音频会被挡下并提示）。 */
    const handleRowAssetImport = useCallback(
        async (nodeId: string, shotNo: number, files: File[]) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || !files.length) return;
            const items = await buildAssetItems(files);
            const images = items.filter((item) => item.node.type === CanvasNodeType.Image);
            if (!images.length) {
                if (items.length) message.warning(t("canvas.scriptNode.rowImageOnlyImages"));
                return;
            }
            const placed = placeRowAssetNodes(source, images);
            if (!placed.length) return;
            appendRowAssets(
                nodeId,
                shotNo,
                placed.map((node) => node.id),
            );
            revealNodes(placed, "center");
            message.success(t("canvas.scriptNode.rowImageImported", { count: placed.length, no: shotNo }));
        },
        [appendRowAssets, buildAssetItems, message, placeRowAssetNodes, revealNodes, t],
    );

    /** 逐镜 AI 生成图片：建图片节点、关联到这一镜并立刻触发生图（`size` 是弹窗里选的生图比例）。 */
    const handleRowAssetGenerate = useCallback(
        (nodeId: string, shotNo: number, prompt: string, title: string, styleTemplateId?: string, size?: string) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            const scene = prompt.trim();
            if (!source || !scene) return;
            const assetTitle = title.trim() || scene.slice(0, 24);
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const imageSize = resolveStoryScriptImageSize(size) || resolveStoryScriptImageSize(source.metadata?.scriptImageSize);
            const dims = nodeSizeFromRatio(imageSize, spec.width, spec.height) || { width: spec.width, height: spec.height };
            // 风格：弹窗里挑的优先，没挑就跟随脚本节点上那档。
            const rowStyleTemplateId = styleTemplateId || source.metadata?.styleTemplateId;
            // 画质：全局没选具体档位（空 / auto）时按 2K 出（见 `resolveScriptImageQuality`）。
            const rowQualityFallback = resolveScriptImageQuality(effectiveConfig.quality);
            const node = createCanvasNode(
                CanvasNodeType.Image,
                { x: 0, y: 0 },
                { prompt: scene, status: NODE_STATUS_IDLE, ...(imageSize ? { size: imageSize } : {}), ...(rowQualityFallback ? { quality: rowQualityFallback } : {}), ...(rowStyleTemplateId ? { styleTemplateId: rowStyleTemplateId } : {}) },
            );
            const placed = placeRowAssetNodes(source, [{ node: { ...node, title: assetTitle }, width: dims.width, height: dims.height }]);
            const created = placed[0];
            if (!created) return;
            // 立刻同步 nodesRef：紧接着的触发生成会读 nodesRef 判断「这是不是一个图片节点（结果写回自身）」。
            nodesRef.current = [...nodesRef.current, created];
            appendRowAssets(nodeId, shotNo, [created.id]);
            revealNodes([created], "center");
            message.success(t("canvas.scriptNode.rowImageGenerating", { no: shotNo }));
            void Promise.resolve(generateNodeRef.current?.(created.id, "image", scene)).finally(() => {
                setNodes((prev) => prev.map((item) => (item.id === created.id && item.title !== assetTitle ? { ...item, title: assetTitle } : item)));
            });
        },
        [appendRowAssets, effectiveConfig.quality, message, placeRowAssetNodes, revealNodes, t],
    );

    // ---- 逐镜声音（metadata.scriptRowAudios）----
    // 与「逐镜图片」并列的一张关联表（同样以镜号为键），但语义完全不同：声音**只连视频节点**，
    // 不参与生图，所以它既不进资产池、也不进图片绑定提示词。铺链路时只连「这一镜（或该分段）的视频节点」。
    // 与「整表音频资产」的分工：整表音频 = 每段都连（BGM / 全局旁白）；逐镜声音 = 只连这一镜（台词配音 / 音效）。

    /** 逐镜声音整体替换（弹窗确认、或胶囊上的 × 解绑）。 */
    const handleRowAudiosChange = useCallback((nodeId: string, shotNo: number, ids: string[]) => {
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const before = scriptRowAudioIds(item.metadata?.scriptRowAudios, shotNo);
                const titleOf = (audioId: string) => nodesRef.current.find((node) => node.id === audioId)?.title || "";
                /**
                 * 解绑 / 重新挂上要同步「自动对齐跳过名单」（与图片共用 `scriptAssetAlignSkip`，
                 * 按**标题**记）：
                 *  - 被移除的音频 → 记进去，否则台词还在，自动对齐下一拍就把它挂回来（用户说的「解绑不掉」）；
                 *  - 新挂上的音频 → 摘出来，人手动挑的就是显式意图，不该被旧名单挡着。
                 * 没有变化时 `planScriptAssetAlignSkipChange` 返回 `{}`，不会白改 metadata。
                 */
                const removed = before.filter((audioId) => !ids.includes(audioId)).map(titleOf).filter(Boolean);
                const added = ids.filter((audioId) => !before.includes(audioId)).map(titleOf).filter(Boolean);
                const skipPatch = planScriptAssetAlignSkipChange(item.metadata, { add: removed, remove: added });
                return {
                    ...item,
                    metadata: { ...item.metadata, ...skipPatch, scriptRowAudios: setStoryScriptRowAudioIds(item.metadata?.scriptRowAudios, shotNo, ids) },
                };
            }),
        );
    }, []);

    /** 把新导入的音频追加关联到某一镜（保留这一镜已有的声音）。 */
    const appendRowAudios = useCallback((nodeId: string, shotNo: number, ids: string[]) => {
        if (!ids.length) return;
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const merged = Array.from(new Set([...scriptRowAudioIds(item.metadata?.scriptRowAudios, shotNo), ...ids]));
                // 用户手动挂进来的音频要解禁（摘出跳过名单），否则自动对齐的旧名单会让它「挂上了也不生效」。
                const titles = ids.map((audioId) => nodesRef.current.find((node) => node.id === audioId)?.title || "").filter(Boolean);
                const skipPatch = titles.length ? planScriptAssetAlignSkipChange(item.metadata, { remove: titles }) : {};
                return { ...item, metadata: { ...item.metadata, ...skipPatch, scriptRowAudios: setStoryScriptRowAudioIds(item.metadata?.scriptRowAudios, shotNo, merged) } };
            }),
        );
    }, []);

    /**
     * 逐镜导入本地音频：建音频节点、落位并立刻关联到这一镜（只收音频，其余挡下并提示）。
     * 返回新建节点的 id：弹窗拿它把新音频并入当前勾选、并保持在打开状态 —— 一格挂多条不用反复开窗。
     */
    const handleRowAudioImport = useCallback(
        async (nodeId: string, shotNo: number, files: File[]): Promise<string[]> => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || !files.length) return [];
            const items = await buildAssetItems(files);
            const audios = items.filter((item) => item.node.type === CanvasNodeType.Audio);
            if (!audios.length) {
                if (items.length) message.warning(t("canvas.scriptNode.rowAudioOnlyAudio"));
                return [];
            }
            const placed = placeRowAssetNodes(source, audios);
            if (!placed.length) return [];
            const ids = placed.map((node) => node.id);
            appendRowAudios(nodeId, shotNo, ids);
            revealNodes(placed, "center");
            // 提示里带上「这一镜现在共几条」：一次选多个文件、或反复追加时，用户才看得出是累积而不是替换。
            const total = scriptRowAudioIds(source.metadata?.scriptRowAudios, shotNo).length + placed.length;
            message.success(t("canvas.scriptNode.rowAudioImported", { count: placed.length, no: shotNo, total }));
            return ids;
        },
        [appendRowAudios, buildAssetItems, message, placeRowAssetNodes, revealNodes, t],
    );

    // ---- 按镜按资产图位（metadata.scriptCellAssets）----
    // 与「镜头图」共用落位与生成链路，差别只在键多带一个资产列：「第 3 镜 · 场景」格里加的图只属于
    // 第 3 镜的场景，铺链路时也只连到第 3 镜的图片 / 视频节点，并顶掉资产条对同一镜同一分类的分派。

    /** 资产列的显示名（「场景」「角色1」/ 自建列的列名），只给提示文案用；取不到就回落列 key。 */
    const cellAssetColumnLabel = useCallback((source: CanvasNodeData, columnKey: string) => {
        const presetId = resolveStoryScriptPresetId(source.metadata?.scriptPreset);
        // 自建资产列不在预设列里，所以要把两张列表拼起来查（否则提示里会显示 `extra_1`）。
        const extras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
        return getStoryScriptColumnsWithExtras(presetId, extras).find((column) => column.key === columnKey)?.label || columnKey;
    }, []);

    /** 资产格子里换的生图模型：落库成节点的默认值（下次打开这一格还是它）。 */
    const handleCellModelChange = useCallback((nodeId: string, model: string) => {
        setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, scriptCellImageModel: model || undefined } } : item)));
    }, []);

    /**
     * 按镜按资产整体替换（弹窗确认、或缩略图上的 × 解绑）。
     *
     * 🔴 2026-11-15 改口径：**被换掉 / 被删掉的那张图，从「这一列的所有镜头 + 名字锁」里一起摘掉**
     * （用户原话：「点图片的叉子，现在只能删除一个镜头的关联，其他的镜头相关资产也不跟着改，很费劲」）。
     *
     * 为什么必须跨镜头：格子里显示的图 = `这一格挂的图 ∪ 同名名字锁落下来的图`，
     * 而批量生成 / 逐镜挂图会给**每一镜**各写一条 `scriptCellAssets`，名字锁又是一条名字级的引用。
     * 只删当前这格 → 别的镜头各自存着的引用 + 锁 依然把图送回来，表现就是「点了 × 图还在」。
     * 所以「换图」与「解绑」统一成：先把被移除的图全表摘干净（限定在这一列），再把这一格写成新图。
     * 顺带把「换一张图」修对了：老实现会把新图 union 进锁、旧图还留在锁里，于是所有镜头同时显示两张。
     */
    const handleCellAssetsChange = useCallback((nodeId: string, shotNo: number, columnKey: string, ids: string[]) => {
        // 跳过名单按**图片标题**记（见 `planScriptAssetAlignSkipChange`）。格子里的 × 只是把图从这一格摘掉、
        // 连线还在，不记名单的话自动对齐下一拍就把图锁回来 —— 就是用户说的「保有历史状态」。
        const titleOf = (id: string) => nodesRef.current.find((node) => node.id === id)?.title || "";
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const row = (item.metadata?.scriptRows || []).find((candidate, index) => (Number(candidate.shot_no) || index + 1) === shotNo);
                // 自建资产列的图位也要能写进去（`extra_*` 只有在 extras 里声明过才算合法列）。
                const extras = normalizeStoryScriptExtraColumns(item.metadata?.scriptExtraColumns);
                const beforeIds = scriptCellAssetIds(item.metadata?.scriptCellAssets, shotNo, columnKey, extras);
                const removed = beforeIds.filter((id) => !ids.includes(id));
                const detach = removed.length ? stripScriptAssetReferences(item.metadata, removed, { columnKey, extras }) : {};
                const baseMetadata = Object.keys(detach).length ? { ...item.metadata, ...detach } : item.metadata;
                // 摘掉的名字进跳过名单；新挂进来的图从名单里放出来（用户重新挑了它 = 显式意图）。
                const addedIds = ids.filter((id) => !beforeIds.includes(id));
                const skipPatch = planScriptAssetAlignSkipChange(baseMetadata, {
                    add: removed.map(titleOf),
                    remove: addedIds.map(titleOf),
                });
                // 同名资产跨镜联动（用户 2026-11-23：往一格挂一张资产图，其它镜引用同一资产的格子
                // 也要一起加上）。只把**这次新增的**图追加到同名格子里；被替换掉的旧图已经由上面的
                // `stripScriptAssetReferences` 从这一列所有格子摘干净，两边正好对称。本格不碰（下面替换写）。
                const propagatedCells = addedIds.length
                    ? appendScriptCellAssetToSameNameRows(baseMetadata?.scriptCellAssets, item.metadata?.scriptRows, shotNo, columnKey, addedIds, extras)
                    : baseMetadata?.scriptCellAssets;
                return {
                    ...item,
                    metadata: {
                        ...baseMetadata,
                        ...skipPatch,
                        scriptCellAssets: setStoryScriptCellAssetIds(propagatedCells, shotNo, columnKey, ids, extras),
                        // 走统一入口而不是 `setStoryScriptNameLock(row[columnKey], ids)`：
                        // 一格多名时那一串名字当一个 key 写进去，就是一条永远命中不了的**假资产锁**，
                        // 并且会把整格图锁到「川晓遥、宁宁、明明」这个并不存在的资产上（用户 2026-11-09 第 01 条）。
                        scriptNameLocks: ids.length ? addScriptNameLockForCell(baseMetadata?.scriptNameLocks, row, columnKey, ids, extras) : baseMetadata?.scriptNameLocks,
                    },
                };
            }),
        );
    }, []);

    /**
     * 把新节点追加关联到某一格（保留这一格已有的图），并把新图**并进**同名资产锁。
     *
     * @param name 这张新图**属于格内哪一个名字**（单格生成时就是那一格的资产标题）。
     *             一格多名（`川晓遥、宁宁、明明`）生成出来的必须给 —— 生成的是「某一个人的定妆图」，
     *             只该锁给那个人；不传就退化成「整格广播」（那是**手动挂图**的语义：
     *             `handleCellAssetsChange` 不传，因为用户往这一格里挂图＝这张图是这一格的资产）。
     *             旧实现连自动生成也一律广播，于是 3 个角色互相锁着别人的图
     *             （用户 2026-11-09 第 01 条报障）。
     */
    const appendCellAssets = useCallback((nodeId: string, shotNo: number, columnKey: string, ids: string[], name?: string) => {
        if (!ids.length) return;
        const titleOf = (id: string) => nodesRef.current.find((node) => node.id === id)?.title || "";
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const row = (item.metadata?.scriptRows || []).find((candidate, index) => (Number(candidate.shot_no) || index + 1) === shotNo);
                const extras = normalizeStoryScriptExtraColumns(item.metadata?.scriptExtraColumns);
                // 新写进这一格的图＝用户（或生成链路）显式要它，从跳过名单里放出来 ——
                // 否则「解绑过同名图」的旧记录会让这张新图在批量生图里永远算「没有」。
                const skipPatch = planScriptAssetAlignSkipChange(item.metadata, { remove: ids.map(titleOf) });
                return {
                    ...item,
                    metadata: {
                        ...item.metadata,
                        ...skipPatch,
                        scriptCellAssets: setStoryScriptCellAssetIds(item.metadata?.scriptCellAssets, shotNo, columnKey, [...scriptCellAssetIds(item.metadata?.scriptCellAssets, shotNo, columnKey, extras), ...ids], extras),
                        scriptNameLocks: addScriptNameLockForCell(item.metadata?.scriptNameLocks, row, columnKey, ids, extras, name),
                    },
                };
            }),
        );
    }, []);

    /**
     * 表里给某个资产名「上锁 / 解锁」：锁上就记下这一格当前的图，解开（`ids` 为空）就删掉这条锁。
     *
     * 🔴 2026-11-15：**解锁 = 这张图不再属于这个资产**，所以顺带把散落在各镜的显式挂图一起摘掉
     * （`scriptCellAssets` / `scriptRowAssets` / 其他名字锁里也指向它的那些）。
     * 用户原话：「点图片的叉子，现在只能删除一个镜头的关联，其他的镜头相关资产也不跟着改，很费劲」——
     * 格子里显示的图多数是名字锁落下来的，只删锁不删按格引用，别的镜头照样把图显示回来。
     */
    const handleNameLockChange = useCallback((nodeId: string, name: string, ids: string[]) => {
        const titleOf = (id: string) => nodesRef.current.find((node) => node.id === id)?.title || "";
        setNodes((prev) =>
            prev.map((item) => {
                if (item.id !== nodeId) return item;
                const previous = ids.length ? [] : scriptNameLockIds(item.metadata?.scriptNameLocks, name);
                const detach = previous.length ? stripScriptAssetReferences(item.metadata, previous) : {};
                const base = Object.keys(detach).length ? { ...item.metadata, ...detach } : item.metadata;
                // 解锁 = 这几张图不再属于这个资产：标题记进跳过名单，自动对齐别再把它们锁回来；
                // 上锁 = 用户亲手挑的图，从名单里放出来。
                const removedTitles = previous.map(titleOf).filter(Boolean);
                const skipPatch = ids.length
                    ? planScriptAssetAlignSkipChange(base, { remove: ids.map(titleOf) })
                    : planScriptAssetAlignSkipChange(base, { add: removedTitles.length ? removedTitles : previous.length && name ? [name] : [] });
                return { ...item, metadata: { ...base, ...skipPatch, scriptNameLocks: setStoryScriptNameLock(base?.scriptNameLocks, name, ids) } };
            }),
        );
    }, []);

    /** 解除这个分镜表的全部资产锁定（格子里的图片链接本身保留）。 */
    const handleClearNameLocks = useCallback((nodeId: string) => {
        setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, scriptNameLocks: undefined } } : item)));
    }, []);

    // ---- 资产池缩略图：拖拽换位 + 解除链接 ----

    /**
     * 资产池缩略图拖拽换位：把连到本节点的上游素材**连线顺序**按新顺序重排。
     *
     * 与 chat 节点那条 `handleReorderLinkedMedia` 的区别：这里**不做「条数必须相等」的校验** ——
     * 分镜表的引用条里可能有被停用的素材 / 走 Config 汇流进来的素材，严格校验会导致一拖就静默失效。
     * 认得的按新顺序落位，认不得的原封不动。
     */
    const handleReorderScriptAssets = useCallback((nodeId: string, orderedNodeIds: string[]) => {
        const order = new Map(orderedNodeIds.map((id, index) => [id, index]));
        if (order.size < 2) return;
        setConnections((prev) => {
            const incoming = prev.filter((conn) => conn.toNodeId === nodeId && order.has(conn.fromNodeId));
            if (incoming.length < 2) return prev;
            incoming.sort((a, b) => order.get(a.fromNodeId)! - order.get(b.fromNodeId)!);
            const incomingIds = new Set(incoming.map((conn) => conn.id));
            let pointer = 0;
            return prev.map((conn) => (conn.toNodeId === nodeId && incomingIds.has(conn.id) ? incoming[pointer++] : conn));
        });
    }, []);

    /**
     * 资产池缩略图上的「解除链接」：断掉上游连线，并把这张素材从**本表的所有引用**里摘干净
     * （按格 `scriptCellAssets` / 逐镜 `scriptRowAssets` / 按名 `scriptNameLocks` / 分类 `scriptAssetRoles`）。
     *
     * 只断线不清引用的话，表里还会继续显示一张「已经不属于这张表」的图，跟用户点「删除链接」的预期对不上。
     */
    const handleScriptAssetRemove = useCallback(
        (nodeId: string, assetNodeId: string) => {
            handleRemoveLinkedMedia(nodeId, assetNodeId);
            setNodes((prev) =>
                prev.map((item) => {
                    if (item.id !== nodeId) return item;
                    // 四份引用（按格 / 按名 / 逐镜 / 分类）由 `stripScriptAssetReferences` 一次摘干净，
                    // 别在这里各写一遍 —— 漏一份，表里就还挂着那张图。
                    const detach = stripScriptAssetReferences(item.metadata, assetNodeId);
                    return Object.keys(detach).length ? { ...item, metadata: { ...item.metadata, ...detach } } : item;
                }),
            );
        },
        [handleRemoveLinkedMedia],
    );

    /** 按镜按资产导入本地图片：建节点并立刻关联到这一格（只收图片，视频 / 音频会被挡下并提示）。 */
    const handleCellAssetImport = useCallback(
        async (nodeId: string, shotNo: number, columnKey: string, files: File[]) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || !files.length) return;
            const items = await buildAssetItems(files);
            const images = items.filter((item) => item.node.type === CanvasNodeType.Image);
            if (!images.length) {
                if (items.length) message.warning(t("canvas.scriptNode.cellAssetOnlyImages"));
                return;
            }
            const placed = placeRowAssetNodes(source, images);
            if (!placed.length) return;
            appendCellAssets(
                nodeId,
                shotNo,
                columnKey,
                placed.map((node) => node.id),
            );
            revealNodes(placed, "center");
            message.success(t("canvas.scriptNode.cellAssetImported", { count: placed.length, no: shotNo, label: cellAssetColumnLabel(source, columnKey) }));
        },
        [appendCellAssets, buildAssetItems, cellAssetColumnLabel, message, placeRowAssetNodes, revealNodes, t],
    );

    /**
     * 按镜按资产 AI 生成图片：建图片节点、关联到这一格并立刻触发生图。
     *
     * 生成的图**同时进整表资产池**：① 连成脚本节点的上游资产、② 按这一列的角色写进 `scriptAssetRoles` ——
     * 于是它出现在引用条与「@ 资产池」里，铺链路时也按该分类参与分派；同时仍记进 `scriptCellAssets`，
     * 保证这一镜这一格是「精准指定」的那一份（精准优先、资产条兜底）。
     *
     * `model` 是这一格单独挑的生图模型：写到新建图片节点的 `metadata.model` 上（生图链路优先用它），
     * 同时落库成脚本节点的 `scriptCellImageModel`，下次打开这一格还是这个模型。
     */
    const handleCellAssetGenerate = useCallback(
        (nodeId: string, shotNo: number, columnKey: string, prompt: string, title: string, model?: string, styleTemplateId?: string, size?: string) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            const rawScene = prompt.trim();
            if (!source || !rawScene) return;
            /**
             * 角色外貌差异化（2026-11-24）：这里也必须是**同一个盐**（脚本节点 id），
             * 否则「按镜按资产」逐格生成出来的角色和批量生成的不是同一张脸。
             * 只在分类明确是 `character` 时注入 —— 自建列 / 认不出的列不猜。
             */
            const lookRole = scriptAssetColumnRole(columnKey, normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns));
            const scene =
                lookRole === "character"
                    ? applyScriptCharacterLook([{ role: lookRole, title: title.trim() || rawScene.slice(0, 24), prompt: rawScene }], {
                          lookLevel: source.metadata?.scriptAssetLookLevel,
                          lookSalt: nodeId,
                      })[0].prompt.trim()
                    : rawScene;
            const assetTitle = title.trim() || scene.slice(0, 24);
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const imageSize = resolveStoryScriptImageSize(size) || resolveStoryScriptImageSize(source.metadata?.scriptImageSize);
            const dims = nodeSizeFromRatio(imageSize, spec.width, spec.height) || { width: spec.width, height: spec.height };
            // 风格：这一格单独挑的优先，没挑就跟随脚本节点上那档。
            const cellStyleTemplateId = styleTemplateId || source.metadata?.styleTemplateId;
            // 画质：全局没选具体档位（空 / auto）时按 2K 出（见 `resolveScriptImageQuality`）。
            const cellQualityFallback = resolveScriptImageQuality(effectiveConfig.quality);
            const node = createCanvasNode(
                CanvasNodeType.Image,
                { x: 0, y: 0 },
                {
                    prompt: scene,
                    status: NODE_STATUS_IDLE,
                    ...(imageSize ? { size: imageSize } : {}),
                    ...(cellQualityFallback ? { quality: cellQualityFallback } : {}),
                    ...(model ? { model } : {}),
                    ...(cellStyleTemplateId ? { styleTemplateId: cellStyleTemplateId } : {}),
                },
            );
            const placed = placeRowAssetNodes(source, [{ node: { ...node, title: assetTitle }, width: dims.width, height: dims.height }]);
            const created = placed[0];
            if (!created) return;
            // 立刻同步 nodesRef / connectionsRef：紧接着的触发生成会读 nodesRef 判断「这是不是一个图片节点（结果写回自身）」，
            // 铺链路则从 connectionsRef 里认「哪些是整表资产」。
            nodesRef.current = [...nodesRef.current, created];
            const connection: CanvasConnection = { id: nanoid(), fromNodeId: created.id, toNodeId: nodeId };
            connectionsRef.current = [...connectionsRef.current, connection];
            setConnections((prev) => [...prev, connection]);
            const role = scriptAssetColumnRole(columnKey, normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns)) || "character";
            setNodes((prev) =>
                prev.map((item) =>
                    item.id === nodeId
                        ? {
                              ...item,
                              metadata: {
                                  ...item.metadata,
                                  scriptAssetRoles: { ...(item.metadata?.scriptAssetRoles || {}), [created.id]: role },
                                  ...(model ? { scriptCellImageModel: model } : {}),
                              },
                          }
                        : item,
                ),
            );
            appendCellAssets(nodeId, shotNo, columnKey, [created.id], assetTitle);
            revealNodes([created], "center");
            message.success(t("canvas.scriptNode.cellAssetGenerating", { no: shotNo, label: cellAssetColumnLabel(source, columnKey) }));
            void Promise.resolve(generateNodeRef.current?.(created.id, "image", scene)).finally(() => {
                setNodes((prev) => prev.map((item) => (item.id === created.id && item.title !== assetTitle ? { ...item, title: assetTitle } : item)));
            });
        },
        [appendCellAssets, cellAssetColumnLabel, message, placeRowAssetNodes, revealNodes, t],
    );

    const handleBuildScriptPipeline = useCallback(
        /**
         * @param rowIndexes 「选择铺链路」传勾选的行下标：只铺这一段，且这一段合成**一个**视频节点。
         *                   不传 = 整表一键铺链路（与以前逐字节一致）。
         * @param options.videoOnly 简洁版「只铺视频」：**跳过文本 / 图片节点**，只按分段把视频节点窗口铺出来，
         *                   视频节点照旧带该段的提示词、时长，以及资产图 / 音频的直接连线。
         *                   用户原话：「一键铺链路，需要有一个简洁版的按钮，即只铺视频节点窗口」。
         * @param options.group 铺完把视频节点**打成一个组**（用户 2026-11-07 第 3 条）。
         * @param options.autoGenerate 铺完对这组视频节点**逐个执行生成**，每两个之间间隔
         *                   `SCRIPT_PIPELINE_GENERATE_INTERVAL_MS`；跑一遍即结束（不等生成完成）。
         * @param options.skipConfirm 不弹确认窗、直接铺（只给「一键视频」用：那条流程已经有总确认）。
         * @param options.mergeEvery 强制「每 N 镜合并成 1 段」，**无视**「视频分段」档位与手动合并组。
         *                   只给「一键铺视频链路」用（用户 2026-11-09 第 02 条：固定每 4 镜合并为 1 镜）。
         * @param options.onVideoPause 某段视频「换模型再生成一次」仍失败 → 判定暂停时回调（带原因文案）。
         *                   只给「一键视频」用：那条流程要把暂停原因写到脚本节点的运行态上。
         * @param options.shouldStop 用户点了「暂停」（2026-11-18）→ 返回 true 就**不再点下一段**。
         *                   不传 = 读本节点 `video` 槽的暂停令牌（手动点「一键铺视频链路并生成」走这条）。
         *                   「一键视频」传自己的 `oneClick` 槽，两条流程互不干扰。
         * @param options.trackRun 要不要在脚本节点按钮上显示运行态。手动点按钮 / 04 = true（默认）；
         *                   「一键视频」= false（那颗按钮的状态由 `oneClickVideoRuns` 承载）。
         */
        (nodeId: string, rowIndexes?: number[], options?: { videoOnly?: boolean; group?: boolean; autoGenerate?: boolean; skipConfirm?: boolean; mergeEvery?: number; onVideoPause?: (message: string) => void; shouldStop?: () => boolean; trackRun?: boolean }) => {
            const videoOnly = Boolean(options?.videoOnly);
            const groupVideos = Boolean(options?.group);
            const autoGenerate = Boolean(options?.autoGenerate);
            /**
             * 「每几镜合一个视频节点」：
             *  - 脚本节点点了 2 / 3 / 4 → 一律按那颗切片，优先于分段档位、手动合并组、以及「一键铺视频链路」写死的 4；
             *  - 没写过 → **单独新建默认 3 镜**（反推创建的脚本会写死反推侧档位，默认 4）；
             *  - 显式关闭（哨兵 1）→ 交回 `options.mergeEvery`（= 视频链那 4）或「视频分段」档位。
             * （读的是下面那个 `source`，所以这段必须放在它之后。）
             */
            // 铺链路前先把「连进来、名字对上」的图锁进表里（同 `handleDirectGenerateScriptAssets`
            // 开头那次对齐）—— 否则刚一键视频出来的表还没被 effect 对齐过，这里就会漏掉这些图。
            alignScriptAssetsByConnections(nodeId);
            alignScriptVoicesByConnections(nodeId);
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || source.type !== CanvasNodeType.Script) return;
            /**
             * 「再点一次 = 暂停」（用户 2026-11-18）。
             *  - `shouldStop`：循环 / 重试前的唯一判据。手动点按钮读本节点 `video` 槽；
             *    「一键视频」传自己的 `oneClick` 槽（两条流程互不干扰，见 `script-task-run.ts`）。
             *  - `trackPipelineRun`：只有**真的会自动点生成**才在按钮上显示运行态；
             *    「只铺链路 / 只铺视频」不生成任何东西，一闪而过的 running 只会让用户以为能暂停。
             */
            const shouldStop = options?.shouldStop || (() => isScriptTaskPauseRequested(nodeId, "video"));
            const trackPipelineRun = Boolean(options?.autoGenerate) && options?.trackRun !== false;
            const mergeEvery = resolveScriptPipelineMergeEvery(source.metadata, options?.mergeEvery);
            /**
             * 调用方**显式**要求「每 N 镜一段」= 点的是「一键铺视频链路」那颗按钮。
             * 与上面的 `mergeEvery` 分开：2 / 3 镜开关虽然是同一种固定切片，但它只改**怎么切**，
             * 不该把「一键铺链路 / 只铺视频」的确认窗标题和按钮文案也改成「一键铺视频链路」。
             */
            const chainMergeEvery = Math.max(0, Math.round(Number(options?.mergeEvery) || 0));
            const rows = source.metadata?.scriptRows || [];
            if (!rows.length) return;
            const presetId = resolveStoryScriptPresetId(source.metadata?.scriptPreset);
            const preset = getStoryScriptPreset(presetId);
            /**
             * 资产挂载口径（用户 2026-11-19：「每个镜头挂载的资产有点多，很多用不上的也挂上了」）。
             * `strict`（缺省）= 只挂这一镜文字里真的写到的 + 每类限量；`auto` = 老口径（信息不足时全连）。
             */
            const assetMountStrict = resolveScriptAssetMountMode(source.metadata?.scriptAssetMountMode) === "strict";
            /** 勾选「转格式04提示词」：直接按方案04排版写入（**缺省关**，2026-12-07 用户要求默认关闭；显式 `true` 才开）。 */
            const scheme04FormatPrompt = source.metadata?.scriptScheme04FormatPrompt === true;
            /** 勾选「AB镜格式」：按六段式写入（**缺省开**，用户 2026-12-06 要求默认 AB 镜；显式 `false` 才关，优先于方案04）。 */
            const abShotFormatPrompt = source.metadata?.scriptAbShotFormatPrompt !== false;
            /** 勾选「人物站位」：提示词写入人物站位描述（缺省开；显式 `false` 才关）。 */
            const includeBlockingPrompt = source.metadata?.scriptIncludeBlockingPrompt !== false;
            /** 勾选「移除人物站位与构图」：去掉 `- **人物站位与构图：**` 行（缺省开 = 移除）。 */
            const omitBlockingComposition = source.metadata?.scriptOmitBlockingCompositionPrompt !== false;
            // 手动追加的资产列（「宠物」「车辆」…）：它们的图位也要参与铺链路，所以一路带到 refs 里。
            const scriptExtras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
            const segmentSeconds = source.metadata?.scriptSegmentSeconds;
            const mergeMode = resolveStoryScriptMergeMode(source.metadata?.scriptMergeMode);
            // **资产锁定**：一键铺链先把「分镜表里已经链接好的图片」按资产名锁成 名字 → 图片
            // （「张三」→ @图片1、「客厅」→ @图片2），再按这张锁表逐镜分派：表里凡是出现同名的地方
            // 都用同一张图。已有锁保留（并集），不会因为没有格子链接就被抹掉。
            const nameLocks = syncStoryScriptNameLocks(source.metadata?.scriptNameLocks, source.metadata?.scriptCellAssets, rows, scriptExtras);
            // 「资产名」查表：表里的资产名优先（名字锁就是按资产名记的），查不到就交给绑定拼装回落图片节点标题。
            // 🔴 广播锁消歧（用户 2026-11-24 第 01 条）：一格多名字手动挂图时每个名字的锁里都有全部几张图，
            // 直接取第一个命中会让两张图拿到同一个名字、锁定文案只锁一个资产 —— 用图片节点标题挑最像的名字。
            const assetNameOf = (assetNodeId: string) =>
                scriptNodeLockName(source.metadata?.scriptNameLocks, assetNodeId, (id) => nodesRef.current.find((node) => node.id === id)?.title);
            // 现存节点 id：过滤掉已被删、但还留在 metadata.scriptRowAssets 里的镜头图，免得连出悬空线。
            const existingNodeIds = new Set(nodesRef.current.map((node) => node.id));
            // 上游图片节点 = 角色 / 场景 / 道具 / 站位图素材。分类决定它连到哪些镜：
            //   角色 → 按分镜里的角色名逐镜匹配；场景 / 道具 / 站位图 → 每一镜都连。
            // 音频素材单独拎出来：它不能参与生图，只连到视频节点（按对白 / BGM 分流，见下）。
            const assetRoleOf = (assetNodeId: string) => resolveScriptAssetRole(source.metadata?.scriptAssetRoles?.[assetNodeId]);
            // 资产文案的两种写法（用户 2026-10-27 第 02 条）：
            //   第四套（影视分镜导演）→ 多行「资产锁定」块：`@图片1：李曼人物参考，锁定面容、发型、服装、体型。`
            //   其余三套 → 老的单行 `资产绑定：李曼@图片1、林舟@图片2`，一个字节不动。
            const sourceSchemeId = resolveScriptSchemeId(source.metadata?.scriptScheme);
            const directorScheme = sourceSchemeId === "director";
            const assetBindingOf = directorScheme ? buildScriptAssetLockPrompt : buildScriptAssetBindingPrompt;
            // 视频节点的资产文案（用户 2026-11-22 深夜定稿）：**第四套（导演）恢复「资产锁定」块**
            // （buildScriptAssetLockPrompt，= 最近统一调整之前的锁法）；其余套用
            // `@图片N锁定为XX人物/场景参考，锁定<内容>。`—— 图片 chip 在前、每个资产单独一行、
            // 按分类写死锁定内容。生图窗口（上面的 assetBindingOf）保持各套原格式不变。
            const videoAssetBindingOf = directorScheme ? buildScriptAssetLockPrompt : buildScriptAssetNameLockPrompt;
            const upstreamNodes = Array.from(new Set(connectionsRef.current.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId)))
                .map((id) => nodesRef.current.find((node) => node.id === id))
                .filter((node): node is CanvasNodeData => Boolean(node));
            const upstreamAssets = upstreamNodes.filter((node) => node.type === CanvasNodeType.Image && Boolean(node.metadata?.content)).map((node) => ({ id: node.id, title: node.title, role: assetRoleOf(node.id) }));
            // ⚠️ 这里**不再**分「角色 / 全局」两拨：所有素材都交给 `matchScriptRowAssetsByRole` 按分类逐镜匹配。
            // 老实现把场景 / 道具 / 站位无条件连到每一镜，一张表十几个资产 → 每个视频节点挂十几张图（用户报障）。
            // 音频候选与「音色对齐」同口径：直连 + 经 Config 枢纽（只认直连会漏掉枢纽上的音色）。
            const upstreamAudioRefs = buildNodeMentionReferences(source, nodesRef.current, connectionsRef.current)
                .filter((reference) => reference.kind === "audio")
                .map((reference) => {
                    const audioNode = nodesRef.current.find((node) => node.id === reference.nodeId);
                    if (!audioNode || !Boolean(audioNode.metadata?.content || audioNode.metadata?.storageKey)) return null;
                    return { id: reference.nodeId, title: reference.title || audioNode.title || "" };
                })
                .filter((item): item is { id: string; title: string } => Boolean(item?.id));
            /**
             * 音频分两拨（用户 2026-11-15 / 2026-12-08）：
             *  - **音色参考**：按对白说话人挂到对应镜（声音列 + 铺链时实时匹配），绝不全镜糊上；
             *  - **整表音频**：标题像 BGM / 配乐、且没被手动挂进某一镜声音列 → 每段视频都连。
             * 角色音色（`张曼的音色`）即使还没写进声音列，也不再进整表桶。
             */
            const audioRefs = upstreamAudioRefs.filter(
                (asset) => !isRowMountedAudio(source.metadata, asset.id) && isScriptGlobalAudioTitle(asset.title),
            );

            const textWidth = NODE_DEFAULT_SIZE[CanvasNodeType.Text].width;
            // 文本节点默认 480 高，铺链路时压到 240：否则每一镜的横向三件套会占掉整屏。
            const textHeight = 240;
            // **生图比例**：脚本节点上存着一档（`metadata.scriptImageSize`，9:16 / 16:9 …）。
            // 铺出来的图片节点按这个画幅建、并把比例写进 `metadata.size` —— 于是「逐节点点生成」
            // 也是同一个画幅，不用再一个个改。空 = 跟随全局配置，沿用默认方形。
            const scriptImageSize = resolveStoryScriptImageSize(source.metadata?.scriptImageSize);
            // **风格模板**：脚本节点上选的那档（用户 2026-11-08 第 04 条「脚本生成器里也要图片节点那套风格模板」）。
            // 铺出来的图片节点**和视频节点**都直接带上它 —— 生图 / 生视频链路读的都是节点自己的
            // `metadata.styleTemplateId`，所以「铺完再点生成」和「铺完自动生成」都会吃到同一份风格；
            // 铺完想换风格，改节点自己那颗风格按钮即可（不会回写脚本节点）。
            // ⚠️ 视频节点以前不继承（2026-11-08 第 05 条用户要求补上：脚本里选的风格要同时落到生图与生视频窗口）。
            const scriptStyleTemplateId = source.metadata?.styleTemplateId;
            const scriptStyle = scriptStyleTemplateId ? { styleTemplateId: scriptStyleTemplateId } : {};
            // **生图画质**：全局没选具体档位（空 / auto）时铺出来的镜头图也按 2K 出
            // —— 只写比例的节点会回落到 1K（见 `resolveScriptImageQuality`）。
            const scriptImageQuality = resolveScriptImageQuality(effectiveConfig.quality);
            const scriptImageMeta = scriptImageQuality ? { quality: scriptImageQuality } : {};
            /**
             * **视频节点的模型 / 比例 / 分辨率**（用户 2026-11-09：反推节点窗口里选好，一键视频就按这套出片）。
             *
             * 三个值都从脚本节点上读（`scriptVideoModel` / `scriptVideoSize` / `scriptVideoQuality`），
             * 由 `runVideoReverse` 在 03 建脚本节点时从反推节点的 `reverseVideoTarget` 搬过来。
             * 空 = 与改造前完全一致（视频节点不写这三个键，取全局偏好）。
             *
             * ⚠️ 只写进节点的 metadata，**不在这里改节点窗口尺寸**：视频节点是 420×236，按 9:16 折算会变成
             * 133 宽 —— 提示词面板直接没法用。窗口保持默认，画幅由 `metadata.size` 决定。
             */
            const scriptVideoModel = String(source.metadata?.scriptVideoModel || "").trim();
            const scriptVideoSize = resolveStoryScriptVideoRatio(source.metadata?.scriptVideoSize);
            const scriptVideoQuality = String(source.metadata?.scriptVideoQuality || "").trim();
            /**
             * **生视频引擎**（用户 2026-11-10 第 01 条）：脚本节点上选了「MochiAni 生视频节点」时，
             * 这一段铺出来的是 MochiAni 窗口（`CanvasNodeType.Mochiani`），而不是普通视频节点。
             * 提示词 / 参考图 / 风格 / 音频 / 合并连线全部走同一套逻辑（下游只认「有内容的视频源」），
             * 差别只有三点：① 节点类型；② 模型 / 渠道 / 参数从**偏好里的 MochiAni 配置**预填，
             * 不再写 `scriptVideoModel`；③ 窗口尺寸换成 560×820（MochiAni 的面板一屏放得下）。
             */
            const useMochianiVideo = isMochianiVideoEngine(source.metadata?.scriptVideoEngine);
            const mochianiPreference = useMochianiVideo ? resolveMochianiPreference(effectiveConfig) : null;
            /**
             * AutoDL H3（反推默认三模型）：不能把通用档 `720` / 成片秒数原样写进节点 ——
             * 上游只要 `768p横` 这类枚举、时长 ≤ 15。数字档 + 16:9 要先归一，否则第一段视频常直接「参数错误」。
             * 探测不依赖渠道 baseUrl（铺链路时还没 resolve），用假的 autodl.art 只为过名字检测。
             */
            const scriptVideoIsAutodl = Boolean(scriptVideoModel) && isAutodlH3ComfyVideoModel(scriptVideoModel, "https://autodl.art");
            const scriptVideoMeta = scriptVideoIsAutodl && !useMochianiVideo
                ? {
                      model: scriptVideoModel,
                      ...(scriptVideoSize ? { size: scriptVideoSize } : {}),
                      vquality: normalizeAutodlH3Resolution(
                          scriptVideoQuality || resolveAutodlH3VideoSettingDefaults(scriptVideoModel).vquality || "",
                          scriptVideoModel,
                          scriptVideoSize,
                      ),
                  }
                : {
                ...(scriptVideoModel && !useMochianiVideo ? { model: scriptVideoModel } : {}),
                ...(scriptVideoSize ? { size: scriptVideoSize } : {}),
                ...(scriptVideoQuality ? { vquality: scriptVideoQuality } : {}),
            };
            const imageSpec = nodeSizeFromRatio(scriptImageSize, NODE_DEFAULT_SIZE[CanvasNodeType.Image].width, NODE_DEFAULT_SIZE[CanvasNodeType.Image].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const imageWidth = imageSpec.width;
            const imageHeight = imageSpec.height;
            const videoNodeType = useMochianiVideo ? CanvasNodeType.Mochiani : CanvasNodeType.Video;
            const videoSpec = NODE_DEFAULT_SIZE[videoNodeType];
            const videoWidth = videoSpec.width;
            const videoHeight = videoSpec.height;
            const gapX = 48;
            const gapY = 72;
            const rowHeight = Math.max(textHeight, imageHeight, videoHeight);
            // 脚本节点右侧可能已经排了一整条「资产图车道」（一键批量生成出来的角色 / 场景 / 道具）。
            // 让开它，否则分镜链路会正好盖在资产图上；没有资产图时与改造前逐像素一致。
            const assetLaneRight = scriptAssetLaneRight(nodesRef.current, source.id);
            const desiredBaseX = Math.max(source.position.x + source.width + 64, (assetLaneRight ?? 0) + gapX);
            /**
             * 再往外让一层（用户 2026-11-09）：「创建出来的窗口都堆在一起」。
             *
             * 锚点永远是这个脚本节点，所以同一个脚本节点铺第二次、或右侧已经躺着上一轮铺出来的
             * 视频 / 合并窗口时，新的一整列会精确压在旧的上面。整条车道（文本 / 图片 / 视频三列）
             * 当成一个矩形，走 `findFreeColumnX` 往右找第一块空地 —— 没占位时 x 完全不变。
             */
            const laneWidth = videoOnly ? videoWidth : textWidth + gapX + imageWidth + gapX + videoWidth;
            const laneHeight = Math.max(rowHeight, rows.length * (rowHeight + gapY) - gapY);
            const baseY = source.position.y;
            /**
             * 🔴 04 拆出来的集：**直接吃 band 给的列线**，不再走 `findFreeColumnX`。
             *
             * 这就是「多集乱放」的正解：老逻辑每铺一集都拿本集脚本节点当锚点找空地，而上一集的链路
             * 高 7416px、集间只隔 516px，于是「这一列全是占位」→ 整条往右推 1244px → 5 集变 5 条
             * 斜排长条。band 已经把全批共用的 baseX 算好了，这里只做一道保护：脚本节点执行后可能
             * 自适应变宽（到 2000+），所以还要和 `desiredBaseX` 取大值，避免链路压在本集脚本节点上。
             *
             * `baseY` 恒取脚本节点自己的 y —— band 登记的就是这个值，用户手动拖过节点后也跟着走。
             */
            const band = episodeBandsRef.current.get(source.id);
            /**
             * 🔴 band 只在「预留高度真的装得下这条链路」时才吃它的列线。
             *
             * 04 只拆段 / 只出分镜时，集间距已经被压到 1 行（`EPISODE_BAND_COMPACT_ROWS`）——
             * 那是为了消掉两集之间几千像素的纯空白。但同一个会话里如果接着手动点「一键生图」，
             * 链路高度（`laneHeight`）会远大于 1 行，硬吃 band 的 `baseX` 就会从脚本节点一路往下排，
             * 压穿下一集的文本 / 脚本节点。装不下时退回 `findFreeColumnX` 往右找空地：
             * 宁可横向多一列，也不要把下集内容盖掉。
             */
            const bandFits = Boolean(band && band.height >= laneHeight);
            const baseX = band && bandFits ? Math.max(band.baseX, desiredBaseX) : findFreeColumnX({
                desiredX: desiredBaseX,
                width: laneWidth,
                top: baseY,
                height: laneHeight,
                occupied: collectCanvasOccupied(nodesRef.current, [source.id]),
                gap: gapX,
            });
            const imageX = baseX + textWidth + gapX;
            // 简洁版（只铺视频）没有文本 / 图片两列，视频节点直接贴着脚本节点排 —— 否则空出来的两列
            // 会让整片视频窗口离节点很远，看上去像「没铺出来」。
            const videoX = videoOnly ? baseX : imageX + imageWidth + gapX;

            // 先摘掉「一行连图片提示词都凑不出来」的空行，再按分段方式切组——否则空行会把合并的镜数算歪。
            // `scriptExtras` 必须传进去：风格提示词也可能活在自建列（列名带「风格」）里。
            // 第四套：末尾追加的风格行写成 `- **视觉风格：**…`。
            // `dropVideoStyle`：脚本节点**选了风格模板**时，视频段的提示词不带风格行
            //（用户 2026-11-08 第 06 条：视频窗口里不填「视觉风格：…」，风格改由模板在生成时拼）。
            // 没选模板时照旧带上，否则视频就一点风格信息都没有了。图片提示词两边都不动。
            const dropScriptVideoStyle = Boolean(scriptStyleTemplateId);
            const allRenderable = rows.map((row, index) => ({ row, index, prompts: preset.buildShotPrompts(row, scriptExtras, { directorScheme, dropVideoStyle: dropScriptVideoStyle }) })).filter((item) => Boolean(item.prompts.imagePrompt));
            /**
             * 「选择铺链路」：只铺勾选的那一段，**且这一段合成一个视频节点**（用户 2026-11-06 要求）。
             *
             * 勾的行可能不连续（第 2、4 镜），而「合成一段视频」本身要求连续 —— 按首尾补齐
             * （与「合并为一镜」同口径），否则中间那一镜会被跳过、视频内容也接不上。
             * ⚠️ 这里的下标是**原始行下标**（和 `metadata.scriptMergeGroups` 同一套坐标系），
             * 不是 `allRenderable` 里的位置 —— 下面一律用 `item.index` 比较。
             */
            const picked = (rowIndexes || []).filter((index) => Number.isInteger(index) && index >= 0 && index < rows.length);
            const selection = picked.length ? (normalizeStoryScriptMergeGroups([picked], rows.length)[0] ?? [Math.min(...picked)]) : undefined;
            const renderable = selection ? allRenderable.filter((item) => item.index >= selection[0] && item.index <= selection[selection.length - 1]) : allRenderable;
            if (!renderable.length) {
                message.warning(t("canvas.scriptNode.pipelineEmpty"));
                return;
            }
            // 分段方式（单镜 / 每 N 镜 / 按每段时长）决定「几个镜共用一个视频节点」。
            // **手动合并组**（用户在表里勾几行点「合并为一镜」）优先于档位：
            // 它存的是**原始行下标**，而 `renderable` 已经剔掉空行、下标不再对应 —— 先按
            // 「原始下标 → renderable 位置」换算一次，否则删过空行之后会合并到错位的镜上。
            const renderableSlot = new Map<number, number>();
            renderable.forEach((item, slot) => renderableSlot.set(item.index, slot));
            const manualMergeGroups = selection
                ? // 选择铺链路：选中的这一段**整体**成一段，不理表里原有的手动合并组 ——
                  // 点这个按钮要的就是「一段视频」，勾了 3 镜却铺出 2 段是错的。
                  renderable.length > 1
                    ? [[...Array.from({ length: renderable.length }, (_, slot) => slot)]]
                    : []
                : (source.metadata?.scriptMergeGroups || []).map((span) => (Array.isArray(span) ? span.map((index) => renderableSlot.get(index)).filter((slot): slot is number => slot !== undefined) : [])).filter((span) => span.length >= 2);
            const groups: ReturnType<typeof groupStoryScriptRows> =
                mergeEvery > 0
                    ? // 「一键铺视频链路」：**固定每 mergeEvery 镜一段**，不看分段档位、也不看手动合并组
                      // （用户 2026-11-09 第 02 条：「仍然使用每 4 镜合并为 1 镜输出的原则」）。
                      Array.from({ length: Math.ceil(renderable.length / mergeEvery) }, (_, index) => ({
                          rows: renderable.slice(index * mergeEvery, index * mergeEvery + mergeEvery).map((item) => item.row),
                      }))
                    : groupStoryScriptRows(
                          renderable.map((item) => item.row),
                          mergeMode,
                          segmentSeconds,
                          manualMergeGroups,
                      );

            const created: CanvasNodeData[] = [];
            /** 这一批铺出来的视频节点（顺序 = 时间线顺序），末尾要一起接进一个视频合并节点。 */
            const createdVideoNodes: CanvasNodeData[] = [];
            const createdConnections: CanvasConnection[] = [];
            let assetLinkCount = 0;
            let cursor = 0;
            // 简洁版：没有文本 / 图片节点要对齐表格行，视频节点按 0,1,2… 紧凑竖排，
            // 不再沿用「第 N 镜 × 行高」的展开方式（否则 10 镜会拉开一整屏空白）。
            let packIndex = 0;
            for (const group of groups) {
                const members = renderable.slice(cursor, cursor + group.rows.length);
                cursor += group.rows.length;
                const first = members[0];
                const last = members[members.length - 1];
                const topRow = baseY + first.index * (rowHeight + gapY);
                const bottomRow = baseY + last.index * (rowHeight + gapY) + rowHeight;
                const centeredY = (rowY: number, height: number) => rowY + (rowHeight - height) / 2;

                // 每一镜仍然各自保留「文本 → 图片」（关键帧按镜给），只有视频节点才合并（运镜按段给）。
                const imageNodes: CanvasNodeData[] = [];
                // 每一镜连上的资产标题（含造型变体）：铺视频提示词时把裸角色名改写成 `妈妈（外出）`
                //（用户 2026-11-22 第 02 条，按这一镜真的连上的资产改写）；与 members 按下标配对。
                const memberVariantTitles: string[][] = [];
                // 这一段视频用到的全部资产：角色按各镜角色名匹配，场景 / 道具 / 站位**也按各镜自己的列**匹配
                // （2026-11-08 第 13 条：不再整类全连）。汇总后直接连到视频节点 —— 生成的「视频生成窗口」
                // 里就能看到并引用这些资产图。
                const groupAssetIds = new Set<string>();
                // 每张参考图属于哪一档（角色 / 场景 / 道具 / 站位 / 镜头图）：写连线前按它排序，
                // 于是视频节点的参考图顺序恒为「角色 → 场景 → 道具 → 特效/站位 → 镜头图」
                //（顺序 = 输入框里 chip 的顺序，见 `orderScriptRefIds`）。
                const groupAssetKinds = new Map<string, ScriptRefLinkKind>();
                // 这一段里各镜自己的声音（表里「声音」列）：与 `groupAssetIds` 分开存 —— 音频只连视频节点，
                // 既要跳过图片节点，也不能混进「资产绑定」提示词（那是给图片编号用的）。
                const groupAudioIds = new Set<string>();
                for (const member of members) {
                    const rowY = baseY + member.index * (rowHeight + gapY);
                    const shotNo = member.row.shot_no || member.index + 1;
                    /**
                     * 简洁版（只铺视频）：这一镜**不建**「文本 → 图片」两个节点，所以 `imageNode` 保持 `null`；
                     * 下面所有「连进图片节点」的动作统一走 `linkToImage()`（没有图片节点时只跳过连线）。
                     * 资产仍然完整收集进 `groupAssetIds` —— 铺出来的视频窗口里照样能看到全部参考图。
                     */
                    let imageNode: CanvasNodeData | null = null;
                    if (!videoOnly) {
                        const textNode: CanvasNodeData = {
                            ...createCanvasNode(CanvasNodeType.Text, { x: 0, y: 0 }, { content: member.prompts.imagePrompt, prompt: member.prompts.imagePrompt, status: NODE_STATUS_IDLE }),
                            title: t("canvas.scriptNode.pipelineText", { no: shotNo }),
                            width: textWidth,
                            height: textHeight,
                            position: { x: baseX, y: centeredY(rowY, textHeight) },
                        };
                        imageNode = {
                            ...createCanvasNode(CanvasNodeType.Image, { x: 0, y: 0 }, { prompt: member.prompts.imagePrompt, status: NODE_STATUS_IDLE, ...(scriptImageSize ? { size: scriptImageSize } : {}), ...scriptImageMeta, ...scriptStyle }),
                            title: t("canvas.scriptNode.pipelineImage", { no: shotNo }),
                            width: imageWidth,
                            height: imageHeight,
                            position: { x: imageX, y: centeredY(rowY, imageHeight) },
                        };
                        created.push(textNode, imageNode);
                        createdConnections.push({ id: nanoid(), fromNodeId: textNode.id, toNodeId: imageNode.id });
                        imageNodes.push(imageNode);
                    }
                    // `const` 收口：闭包里用 `imageNode` 会让 TS 丢掉 `null` 收窄，而这里只需要一个「有就用的 id」。
                    const imageTargetId = imageNode?.id;
                    const linkToImage = (fromNodeId: string) => {
                        if (!imageTargetId) return;
                        createdConnections.push({ id: nanoid(), fromNodeId, toNodeId: imageTargetId });
                        assetLinkCount += 1;
                    };
                    // 「按镜按资产」图位 + **资产锁定**：这一镜每一格该用哪张图 —— 格子图优先、资产锁兜底。
                    // 锁是按**资产名**记的，所以别的镜里出现同名（还是「张三」）时也认同一张 @图片。
                    const preciseRefs = scriptShotPreciseAssetRefs(source.metadata?.scriptCellAssets, nameLocks, shotNo, member.row, presetId, scriptExtras);
                    // 同一张图可能同时被「图位」「资产锁」「资产条」「镜头图」命中，连线去重，
                    // 免得画布上出现两条并行同源线。
                    const linkedIntoImage = new Set<string>();
                    for (const ref of preciseRefs) {
                        for (const preciseId of ref.ids) {
                            if (!existingNodeIds.has(preciseId) || linkedIntoImage.has(preciseId)) continue;
                            linkedIntoImage.add(preciseId);
                            linkToImage(preciseId);
                            groupAssetIds.add(preciseId);
                            groupAssetKinds.set(preciseId, ref.role);
                        }
                    }
                    // 角色 / 场景 / 道具 / 站位**各自按这一镜自己的名字**匹配（2026-11-08 第 13 条）：
                    // 以前「场景 / 道具 / 站位无条件每镜全连」→ 16 张图挂到一个镜头用不上的视频节点上。
                    // 现在只连这一镜真的写到的那几个；已被图位 / 资产锁精准指定过的列由
                    // `blankPreciseAssetColumns` + `coveredColumns` 让位 —— 精准优先、资产条兜底。
                    const barRow = blankPreciseAssetColumns(member.row, preciseRefs);
                    const barAssets = matchScriptRowAssetsByRole(barRow, upstreamAssets, {
                        preset: presetId,
                        extras: scriptExtras,
                        coveredColumns: new Set(preciseRefs.map((ref) => ref.columnKey)),
                        // 严格挂载（缺省）：没有专属列的类别不再「整类全挂」，也取消「唯一候选兜底」。
                        strict: assetMountStrict,
                    });
                    for (const asset of barAssets) {
                        if (linkedIntoImage.has(asset.id)) continue;
                        linkedIntoImage.add(asset.id);
                        linkToImage(asset.id);
                        groupAssetIds.add(asset.id);
                        groupAssetKinds.set(asset.id, resolveScriptAssetRole(asset.role));
                    }
                    // 这一镜自己的「镜头图」：只连到**这一镜**的图片节点；同时进 groupAssetIds，
                    // 于是下面会把它们一并连到该段的视频节点——即「按镜头把图片连到图片节点和视频节点」。
                    for (const rowAssetId of scriptRowAssetIds(source.metadata?.scriptRowAssets, shotNo)) {
                        if (!existingNodeIds.has(rowAssetId) || linkedIntoImage.has(rowAssetId)) continue;
                        linkedIntoImage.add(rowAssetId);
                        linkToImage(rowAssetId);
                        groupAssetIds.add(rowAssetId);
                        // 镜头图不是「资产」，排在资产之后（档位 `shot`）。
                        groupAssetKinds.set(rowAssetId, "shot");
                    }
                    // 这一镜连上的资产标题：视频提示词改写用（裸角色名 → `妈妈（外出）`，见 shots 构建处）。
                    memberVariantTitles.push(
                        Array.from(linkedIntoImage)
                            .map((id) => nodesRef.current.find((node) => node.id === id)?.title || "")
                            .filter(Boolean),
                    );
                    // 资产文案：第四套写多行「资产锁定」块（`@图片1：李曼人物参考，锁定…`），
                    // 其余三套写单行「资产名@图片N」。两种都在输入框里能看到每张参考图是什么资产，
                    // 且 `@图片N` 会渲染成缩略图 chip。
                    // `linkedIntoImage` 是 Set、保序，正好就是刚才写连线的顺序（= 编号顺序），对得上输入框里的 chip。
                    // 简洁版没有图片节点：这段整段跳过，资产文案只落在视频节点上（见下面的 `videoBinding`）。
                    if (imageNode) {
                        const imageBinding = assetBindingOf(Array.from(linkedIntoImage), nodesRef.current, assetNameOf, assetRoleOf);
                        imageNode.metadata = { ...imageNode.metadata, prompt: withScriptAssetBinding(imageNode.metadata?.prompt, imageBinding) };
                    }
                }
                // 本段音色：声音列已挂的 + 上游音频标题对得上本段说话人的（对白 / 音色列 / 角色列兜底）。
                for (const audioId of resolveScriptGroupVoiceAudioIds({
                    members,
                    upstreamAudios: upstreamAudioRefs,
                    scriptRowAudios: source.metadata?.scriptRowAudios,
                    skipNames: source.metadata?.scriptAssetAlignSkip,
                    existingNodeIds,
                    preset: presetId,
                    extras: scriptExtras,
                })) {
                    groupAudioIds.add(audioId);
                }

                const merged = members.length > 1;
                const shotNoFrom = first.row.shot_no || first.index + 1;
                const shotNoTo = last.row.shot_no || last.index + 1;
                // 方案04 时间码按**本段内**从 00:00 起累加（每个视频节点自己是一段成片）。
                let scheme04TimelineCursor = 0;
                const shots = members.map((member, memberIndex) => {
                    const durationSeconds = Math.max(1, Math.round(Number(member.row.duration) || 0) || 1);
                    const startSeconds = scheme04TimelineCursor;
                    scheme04TimelineCursor += durationSeconds;
                    return {
                    shotNo: member.row.shot_no || member.index + 1,
                    // ⚠️ 只带视频段：视频节点不再拼分镜提示词（用户 2026-10-19 要求）。
                    // 分镜提示词已经在本镜的文本 / 图片节点上，视频节点拿的是它的关键帧首帧。
                    // 裸角色名 → `妈妈（外出）`（用户 2026-11-22 第 02 条）：按这一镜真的连上的
                    // 造型资产改写，让每一镜的提示词自己锁定哪套衣服，跨镜不再串衣。
                    videoPrompt: withScriptVariantNamesInVideoPrompt(member.prompts.videoPrompt, memberVariantTitles[memberIndex] || []),
                    // 人物站位随各镜走（用户 2026-11-24 第 02 条）：合并段不再抽成顶上一组，
                    // `buildMergedVideoNodePrompt` 把站位原文接在每镜块尾（`人物站位，`），原样不合并。
                    // 用户 2026-11-25：站位里不要再出现长相与穿着（资产图已锁定），合并段同样要过一遍清洗。
                    // 用户 2026-11-25 第 02 条：站位里的角色名必须跟镜头正文**同一个写法** —— 资产名是
                    // `男青年（便服）` 而站位只写 `男青年` 时补成 `男青年（便服）`（同一个改写器、同一份
                    // 本镜资产标题），否则正文锁的是全名、站位写的本名，模型会当成两个人 / 不知道该套哪件衣服。
                    // 顺序：先剥长相穿着（否则 `（便服）` 会被当成穿搭词判掉），再补造型名。
                        blocking: includeBlockingPrompt
                            ? withScriptVariantNamesInVideoPrompt(
                        stripScriptBlockingAppearance(member.row.blocking_detail),
                        memberVariantTitles[memberIndex] || [],
                              )
                            : "",
                        // 方案04 直出：按行字段组装八段正文（时长 / 景别／机位 / 运镜 …）。
                        row: member.row,
                        startSeconds,
                        durationSeconds,
                        variantTitles: memberVariantTitles[memberIndex] || [],
                    };
                });
                /**
                 * 参考图**连线顺序**（用户 2026-11-08 第 13 条）：角色 → 场景 → 道具 → 站位/特效 → 镜头图。
                 * 多个镜合成一个视频节点时，先把这几个镜涉及的角色都排上，再场景、再道具 —— 与「哪一镜写的」
                 * 无关，只按档位。⚠️ 这个顺序同时决定：① 写连线的先后；② 输入框里 chip 的先后（chip 顺序 =
                 * 上游连线数组顺序）；③ 「资产绑定 / 资产锁定」文案里 `@图片N` 的编号。三处必须同源。
                 */
                const orderedGroupAssetIds = orderScriptRefIds([...groupAssetIds], (assetId) => groupAssetKinds.get(assetId));
                // 视频节点的资产文案（所有套统一「@图片N锁定为XX…参考，锁定<内容>。」多行）：本段所有资产图都是直连视频节点的，
                // 顺序与写连线时一致 —— orderedGroupAssetIds → 音频（音频只连视频、但不进「图片资产」文案，拼装时按 kind 过滤掉）。
                // 音频也要进文案（用户 2026-11-15）：整表音频在前、本段按台词挂的音色在后 ——
                // **顺序必须与下面写连线的顺序一致**，否则 `@参考音频 N` 的编号与输入框 chip 对不上。
                const groupAudioList = [...audioRefs.map((asset) => asset.id), ...groupAudioIds];
                // 角色音色（用户 2026-11-23 第 04 条）：本段各镜「角色音色描述」格 → 角色名查表。
                // 用**全体成员**的格子（合并段里每一镜的音色都要能查到），拼资产锁定时追加到人物行。
                const voiceOf = createStoryScriptVoiceLookup(members.map((member) => member.row), presetId, scriptExtras);
                const videoBinding = videoAssetBindingOf([...orderedGroupAssetIds, ...groupAudioList], nodesRef.current, assetNameOf, assetRoleOf, voiceOf);
                // 正文内联锁定表（用户 2026-11-25 第 01 / 04 条）：角色与场景各一份，编号都来自顶部
                // 「资产锁定」单元同一个收集器。⚠️ 必须在拼 `baseVideoPrompt` **之前**算好 —— 站位正文
                // 要靠它把场景名统一成资产名并补 `（锁定@图片N）`，角色表同时提供「哪些名字是人名」
                // 用于保护站位首句（人物句绝不拿场景名去替换）。
                const characterLocks = buildScriptCharacterLockMap([...orderedGroupAssetIds, ...groupAudioList], nodesRef.current, assetNameOf, assetRoleOf);
                const sceneLocks = buildScriptSceneLockMap([...orderedGroupAssetIds, ...groupAudioList], nodesRef.current, assetNameOf, assetRoleOf);
                const characterNames = [...characterLocks.keys()];
                // 站位首句场景名统一（用户 2026-11-25 第 04 条）：资产锁定写「男主公寓客厅」、
                // 站位写「现代公寓客厅」→ 画面会和资产图打架。这里按资产名改写并紧跟锁定标记：
                // `男主公寓客厅（锁定@图片3），日，…`。只动第一分句，家具 / 光线 / 走位原样。
                const sceneLockedShots = shots.map((shot) => ({
                    ...shot,
                    blocking: withScriptSceneAssetLock(shot.blocking, sceneLocks, characterNames),
                }));
                // 人物站位（用户 2026-11-24 第 02 条改版式）：合并段**不再抽成顶上一组**（整段去重后依旧拥挤），
                // 站位原文随 `shots[].blocking` 进各镜自己的块（`buildMergedVideoNodePrompt`，块尾 `人物站位，`）；
                // 只有单镜节点保留「【人物站位】」块（垫在镜头内容上面，老口径）。
                // 勾选「转格式04提示词」时一律走方案04外层排版（含单镜），站位进各镜块，不再用顶栏【人物站位】。
                // 勾选「AB镜格式」时走六段式（subject_definitions 含 `<Picture N>`），同样不用顶栏【人物站位】。
                // 关掉「人物站位」时整段不写站位块（合并段 shots[].blocking 已空，单镜顶栏也跳过）。
                const blockingBlock =
                    !includeBlockingPrompt || merged || scheme04FormatPrompt || abShotFormatPrompt
                        ? ""
                        : withScriptSceneAssetLock(buildScriptBlockingPrompt([first.row.blocking_detail]), sceneLocks, characterNames);
                const baseVideoPrompt = abShotFormatPrompt
                    ? buildAbShotPipelineVideoPrompt(
                          sceneLockedShots,
                          [...orderedGroupAssetIds, ...groupAudioList],
                          nodesRef.current,
                          assetNameOf,
                          assetRoleOf,
                          { omitBlockingComposition, voiceOf },
                      )
                    : scheme04FormatPrompt
                      ? buildScheme04PipelineVideoPrompt(sceneLockedShots, { omitBlockingComposition })
                      : merged
                        ? buildMergedVideoNodePrompt(sceneLockedShots)
                        : buildVideoNodePrompt(sceneLockedShots[0].videoPrompt);
                // 正文内联角色锁定（用户 2026-11-25 第 01 条）：多镜头连续片段里每提到一个角色，
                // 就在名字后面再标一次 `（锁定@图片N）`，编号与顶部资产锁定单元同一份（同一个收集器）。
                // ⚠️ 必须排在这一步：`shots[].videoPrompt` 已经过 `withScriptVariantNamesInVideoPrompt`
                // （裸名 → `男青年（便服）`），站位块也已拼好 —— 注入要覆盖镜头正文 + 人物站位两处，
                // 而且要在资产锁定块垫到最上面之前做（否则会给锁定块里的角色名再套一层）。
                // AB 镜：主体已在 subject_definitions 用 `<Picture N>` 绑定，不再注入 `（锁定@图片N）` / 顶部【资产锁定】。
                const lockedVideoBody = abShotFormatPrompt
                    ? baseVideoPrompt
                    : withScriptCharacterAssetLocks(withScriptBlockingBlock(baseVideoPrompt, blockingBlock), characterLocks);
                // 合规后缀（用户 2026-11-11 第 02 条）必须**最后**拼：资产锁定块（带「【资产锁定】」标题，
                // 用户 2026-11-23 晚间第 01 条）在最上、人物站位块其次、镜头内容其后、禁止项 / 强制声明收尾。
                // AB 镜正文已含【禁止项】【强制声明】；`withVideoComplianceSuffix` 幂等不会叠第二遍。
                const boundVideoPrompt = abShotFormatPrompt
                    ? withVideoComplianceSuffix(lockedVideoBody)
                    : withVideoComplianceSuffix(withVideoAssetLockBinding(lockedVideoBody, videoBinding));
                // 「移除人物站位与构图」：末道过滤，自由正文 / 合并模板里残留的标签行也一并去掉。
                const videoPrompt = omitBlockingComposition ? stripDirectorBlockingCompositionLines(boundVideoPrompt) : boundVideoPrompt;
                // 单镜模式：10/15 秒 = 锁定成片秒数（不抄表里旧值，否则「选了 10 秒铺出来还是 3 秒」）；
                // 5 秒 = 上限（表里更短就按表里）。合并模式仍按本段各镜 duration 累加。
                // ⚠️ 判据是 `merged`（本段真的有多镜）而**不是**档位：手动合并组在「单镜」档位下也是多镜，
                // 只看档位会把 3 镜合一的视频切成「第一镜的 5 秒」，画面却是三段连续动作。
                const rawSeconds = !merged && mergeMode === "shot" ? resolveStoryScriptShotSeconds(first.row.duration, segmentSeconds) : Math.min(20, storyScriptGroupDuration({ rows: members.map((member) => member.row) }));
                // AutoDL 上限 15 秒：合并多镜累加常到 20，原样写入会在提交时被夹，但部分上游对超限秒数直接报参数错误。
                const seconds = scriptVideoIsAutodl && rawSeconds
                    ? autodlH3DurationSeconds(String(rawSeconds), scriptVideoModel)
                    : rawSeconds;
                const videoNode: CanvasNodeData = {
                    // 视频节点同样继承脚本节点选的风格模板（用户 2026-11-08 第 05 条）：铺完点生成时
                    // `composeStyledPrompt` 会把它拼到提示词尾部；窗口里的风格按钮显示同一档，可随时改。
                    // `scriptVideoMeta` = 反推节点上选的模型 / 比例 / 分辨率（用户 2026-11-09），
                    // 三个键为空时对象为空 → 与改造前逐字节一致。
                    //
                    // 选的是 MochiAni 引擎时改走下面那个分支：类型换成 `Mochiani`，提示词双写
                    // （`prompt` + `mochianiPrompt`，与节点窗口的手写逻辑同口径），模型 / 渠道 / 参数
                    // 从偏好预填 —— 用户在节点里改过一次就只影响那一个节点，不回写偏好。
                    ...(useMochianiVideo && mochianiPreference
                        ? createCanvasNode(CanvasNodeType.Mochiani, { x: 0, y: 0 }, {
                              prompt: videoPrompt,
                              mochianiPrompt: videoPrompt,
                              status: NODE_STATUS_IDLE,
                              ...scriptStyle,
                              mochianiConfig: buildMochianiNodeConfig(mochianiPreference, { aspectRatio: scriptVideoSize }),
                          })
                        : createCanvasNode(CanvasNodeType.Video, { x: 0, y: 0 }, { prompt: videoPrompt, status: NODE_STATUS_IDLE, ...(seconds ? { seconds: String(seconds) } : {}), ...scriptStyle, ...scriptVideoMeta })),
                    title: merged ? t("canvas.scriptNode.pipelineVideoRange", { from: shotNoFrom, to: shotNoTo, count: members.length }) : t("canvas.scriptNode.pipelineVideo", { no: shotNoFrom }),
                    width: videoWidth,
                    height: videoHeight,
                    // 简洁版：紧凑竖排（第 0、1、2… 段），不按表格行高铺开 —— 没有图片节点要对齐，
                    // 按行高展开只会得到一长串带大段空白的窗口。
                    position: videoOnly ? { x: videoX, y: baseY + packIndex * (videoHeight + gapY) } : { x: videoX, y: topRow + (bottomRow - topRow - videoHeight) / 2 },
                };
                if (videoOnly) packIndex += 1;
                created.push(videoNode);
                createdVideoNodes.push(videoNode);
                // 这一段里的每个关键帧都喂给同一个视频节点 → 多镜合成一段连续视频。
                for (const imageNode of imageNodes) createdConnections.push({ id: nanoid(), fromNodeId: imageNode.id, toNodeId: videoNode.id });
                // 资产图也直接连到视频节点：视频生成窗口本身就是「已链接资产图片」的状态。
                // 脚本节点没连任何资产时 groupAssetIds 为空，这里自然一条都不加。
                // ⚠️ 一定要用排好序的 `orderedGroupAssetIds`（不是原始 Set）：参考图顺序就是连线顺序。
                for (const assetId of orderedGroupAssetIds) {
                    createdConnections.push({ id: nanoid(), fromNodeId: assetId, toNodeId: videoNode.id });
                    assetLinkCount += 1;
                }
                // 整表 BGM：每段都连。角色音色不在这里（已按对白进 groupAudioIds）。
                for (const audio of audioRefs) {
                    createdConnections.push({ id: nanoid(), fromNodeId: audio.id, toNodeId: videoNode.id });
                    assetLinkCount += 1;
                }
                // 本段对白对应的音色参考：只连这一段（合并模式时同段各镜说话人的音色会并到一段上）。
                for (const audioId of groupAudioIds) {
                    if (audioRefs.some((asset) => asset.id === audioId)) continue;
                    createdConnections.push({ id: nanoid(), fromNodeId: audioId, toNodeId: videoNode.id });
                    assetLinkCount += 1;
                }
            }

            /**
             * 把这一批视频节点**一起接进一个「视频合并」节点**（用户 2026-11-07 第 02 条）。
             *
             * 铺完链路不用再手动一个个连线：合并节点里已经按铺出的顺序排好时间线，
             * 生成完直接就能「导出到剪映」。
             *  - ⚠️ **只有一段视频也建、也连**（用户 2026-11-08 第 10 条报障）：
             *    原实现判 `>= 2`，于是「只铺出一个视频节点」时下游什么都没有，用户还得手动接一条线。
             *    现在的口径是「铺出来的每个视频节点都要有下游」——1 段照样建合并节点（标题写「1 段」，
             *    之后手动拖进第二段也直接可用）。判据只看「至少有一段」，别再加回 `>= 2`；
             *  - 时间线 `outSec` 先按该段视频节点请求的秒数占位 —— 生成前还没有真实时长，
             *    合并节点会把这些段标成「缺失」；同时写 `autoDuration: true`，等视频真的出来后
             *    合并节点按**源片真实时长**自动回填（用户 2026-11-14：「拾取的视频几秒，段就几秒」）；
             *  - 位置放在这一列视频节点的右侧、竖直居中，与链路之间留 `gapX`。
             */
            let mergeNode: CanvasNodeData | null = null;
            if (createdVideoNodes.length >= 1) {
                const mergeSpec = NODE_DEFAULT_SIZE[CanvasNodeType.VideoMerge];
                const rightmost = Math.max(...createdVideoNodes.map((node) => node.position.x + node.width));
                const top = Math.min(...createdVideoNodes.map((node) => node.position.y));
                const bottom = Math.max(...createdVideoNodes.map((node) => node.position.y + node.height));
                const clips: CanvasVideoMergeClip[] = createdVideoNodes.map((node) => ({
                    nodeId: node.id,
                    kind: "video",
                    title: node.title || node.id,
                    durationSec: undefined,
                    inSec: 0,
                    // 占位秒数只为「生成前」先把时间线画出来；`autoDuration` 让合并节点在视频出来之后
                    // 一律按**源片真实时长**回填（用户 2026-11-14：「拾取的视频几秒，段就几秒」）。
                    outSec: Number(node.metadata?.seconds) || 5,
                    autoDuration: true,
                }));
                mergeNode = {
                    ...createCanvasNode(CanvasNodeType.VideoMerge, { x: 0, y: 0 }, { status: NODE_STATUS_IDLE, videoMergeClips: clips }),
                    title: t("canvas.scriptNode.pipelineMergeTitle", { count: createdVideoNodes.length }),
                    width: mergeSpec.width,
                    height: mergeSpec.height,
                    position: { x: rightmost + gapX, y: top + (bottom - top - mergeSpec.height) / 2 },
                };
                created.push(mergeNode);
                for (const node of createdVideoNodes) createdConnections.push({ id: nanoid(), fromNodeId: node.id, toNodeId: mergeNode.id });
            }
            /**
             * 把这一批视频节点**打成一个组**（用户 2026-11-07 第 3 条：「创建视频窗口并将这些窗口打组」）。
             *
             * 只框视频节点，不框合并节点 —— 合并节点是下游产物，圈进来会让「整组接进去」变成自环。
             * 组框和右键成组（`handleGroupSelected`）同一套口径：包围盒 + 留白，成员位置一个都不动。
             *
             * 🔴 04 拆出来的集（有 band）：组框要盖住**整条带** —— 剧本文字节点 + 脚本节点 + 视频节点，
             * 标题直接用集名（「第 2 集」）。一次出 3、5 集时，这个框就是分集边界，缩到最小也能数清几集。
             * 合并节点仍然排除在外（同一条自环理由）。
             */
            const bandTextNode = band?.textId ? nodesRef.current.find((node) => node.id === band.textId) : undefined;
            const groupMembers: CanvasNodeData[] = band ? [...(bandTextNode ? [bandTextNode] : []), source, ...createdVideoNodes] : createdVideoNodes;
            let groupNode: CanvasNodeData | null = null;
            if (groupVideos && (createdVideoNodes.length >= 2 || (band && createdVideoNodes.length >= 1))) {
                const frame = resolveGroupFrame(groupMembers);
                if (frame) {
                    groupNode = {
                        ...createCanvasNode(CanvasNodeType.Group, { x: 0, y: 0 }),
                        title: band?.label || t("canvas.scriptNode.pipelineVideoGroupTitle", { count: createdVideoNodes.length }),
                        position: frame.position,
                        width: frame.width,
                        height: frame.height,
                    };
                }
            }
            const groupMemberIds = new Set(groupMembers.map((node) => node.id));
            /**
             * 组框要**垫在成员下面**（数组靠前 = 渲染靠后），否则半透明的框会盖在视频窗口上方、把它们压灰。
             * 与右键成组同一个处理：插到第一个成员的位置。
             */
            const applyGroup = (base: CanvasNodeData[]) => {
                if (!groupNode) return base;
                const next = attachNodesToGroup(base, groupMemberIds, groupNode.id);
                const firstMemberIndex = next.findIndex((node) => groupMemberIds.has(node.id));
                next.splice(firstMemberIndex < 0 ? next.length : firstMemberIndex, 0, groupNode);
                return next;
            };

            const shotCount = renderable.length;
            const videoCount = groups.length;
            const mergeAllShots = isScriptShotsPerClipAll(source.metadata) || mergeEvery >= SCRIPT_PIPELINE_MERGE_ALL;
            // 确认文案四档：整表 / 选择 / 简洁版（含选择）/ 一键视频链路（固定每 N 镜一段；全镜另有文案）。
            const confirmTitleKey =
                chainMergeEvery > 0
                    ? mergeAllShots
                        ? "canvas.scriptNode.pipelineVideoChainConfirmTitleAll"
                        : "canvas.scriptNode.pipelineVideoChainConfirmTitle"
                    : videoOnly
                      ? selection
                          ? "canvas.scriptNode.pipelineVideoOnlySelectedConfirmTitle"
                          : "canvas.scriptNode.pipelineVideoOnlyConfirmTitle"
                      : selection
                        ? "canvas.scriptNode.pipelineSelectedConfirmTitle"
                        : "canvas.scriptNode.pipelineConfirmTitle";
            const confirmBodyKey =
                chainMergeEvery > 0
                    ? mergeAllShots
                        ? "canvas.scriptNode.pipelineVideoChainConfirmBodyAll"
                        : "canvas.scriptNode.pipelineVideoChainConfirmBody"
                    : videoOnly
                      ? selection
                          ? "canvas.scriptNode.pipelineVideoOnlySelectedConfirmBody"
                          : "canvas.scriptNode.pipelineVideoOnlyConfirmBody"
                      : selection
                        ? "canvas.scriptNode.pipelineSelectedConfirmBody"
                        : "canvas.scriptNode.pipelineConfirmBody";
            /**
             * 真正「铺链路（+ 逐个生成）」的那段。手动点按钮时它挂在 `modal.confirm` 的 `onOk` 上，
             * **行为一个字节不变**；「一键视频」走 `options.skipConfirm` 直接执行 ——
             * 那条流程前面已经有一次总确认，再弹一次会把自动化卡死在弹窗上。
             */
            const runPipeline = () => {
                // 铺链的同时把「资产名 → 图片」锁表落库，表上就能看到这些名字已经锁定。
                const nextLocks = Object.keys(nameLocks).length ? nameLocks : undefined;
                /**
                 * 「选择铺链路」顺手把这一段记成手动合并组：表上立刻出现 `⛓ 2/3` 徽标，
                 * 之后再点「一键铺链路」仍是同一段 —— 免得两条路径给出两种结果。
                 * 已有组与这一段重叠的整组丢掉（后来的覆盖前面的，与 `mergeSelectedRows` 同口径）。
                 */
                const nextMergeGroups =
                    selection && selection.length >= 2 && mergeEvery === 0
                        ? normalizeStoryScriptMergeGroups([...(source.metadata?.scriptMergeGroups || []).filter((span) => !span.some((index) => selection.includes(index))), selection], rows.length)
                        : undefined;
                const patchLocks = (item: CanvasNodeData) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, scriptNameLocks: nextLocks, ...(nextMergeGroups ? { scriptMergeGroups: nextMergeGroups } : {}) } } : item);
                nodesRef.current = applyGroup([...nodesRef.current.map(patchLocks), ...created]);
                setNodes((prev) => applyGroup([...prev.map(patchLocks), ...created]));
                setConnections((prev) => [...prev, ...createdConnections]);
                setSelectedNodeIds(new Set(created.map((node) => node.id)));
                setSelectedConnectionId(null);
                revealNodes(created, "center");
                message.success(
                    t(chainMergeEvery > 0 ? "canvas.scriptNode.pipelineVideoChainBuilt" : videoOnly ? "canvas.scriptNode.pipelineVideoOnlyBuilt" : "canvas.scriptNode.pipelineBuilt", {
                        shots: shotCount,
                        videos: videoCount,
                        count: mergeEvery,
                    }),
                );
                /**
                 * 逐个执行「生成」按钮（用户 2026-11-07 第 3 条）。
                 *
                 * ⚠️ **不等生成完成**：`generateNodeRef.current()` 返回的 Promise 要到整段视频出片
                 * （几分钟、含轮询）才 resolve；await 它就成了「等上一个出完再点下一个」，与
                 * 「生成间隔 10 秒 / 跑一遍就结束」完全不符。所以只 fire 不 await，间隔由 setTimeout 控。
                 * ⚠️ 顺序按画布摆放（上→下），见 `planScriptPipelineGenerateOrder`。
                 */
                if (autoGenerate) {
                    /**
                     * MochiAni 引擎**不代跑生成**（用户 2026-11-10 第 01 条只说「铺出 MochiAni 窗口」）。
                     *
                     * 原因不是偷懒：MochiAni 的执行是「预检 → 确认 → 落画布」三步，中间要认页面上下文、
                     * 账户余额与当前任务，一次只能驱动一个页面任务；而 `generateNodeRef` 是普通视频节点的
                     * 直连生成器（`mode: "video"`），对它无能为力。硬串成自动点击只会得到一串报错。
                     * 所以铺完只提示下一步在哪点，绝不假装已经跑起来了。
                     */
                    if (useMochianiVideo) {
                        message.info(t("canvas.scriptNode.pipelineMochianiBuilt", { count: createdVideoNodes.length }));
                    } else {
                            const targets = planScriptPipelineGenerateOrder(createdVideoNodes);
                            if (targets.length) {
                            message.info(
                                t("canvas.scriptNode.pipelineVideoGenerateStarted", {
                                    count: targets.length,
                                    seconds: SCRIPT_PIPELINE_GENERATE_INTERVAL_MS / 1000,
                                }),
                            );
                            /**
                             * **某段视频生成失败 → 换模型再生成一次；仍失败 → 暂停后续**（用户 2026-11-10 第 01 条）。
                             *
                             * 用户原话：「生成失败的视频再次使用偏好或者上一次设定选择的生视频模型生成一次，
                             * 若还是失败即暂停。」→ 候选模型只有两个：偏好里的视频模型、上一次「生成设置」里
                             * 选的（`scriptVideoModel`，铺链路时已写进每个视频节点的 `metadata.model`）。
                             *
                             * 🔴 两条老口径不能被「顺手改成串行」破坏：
                             *  ① `SCRIPT_PIPELINE_GENERATE_INTERVAL_MS`（现 10 秒，2026-11-18 由 2 秒上调）
                             *     是**两次点生成之间**，不是「等上一段出完再点下一段」（见 `script-pipeline-run.ts`）；
                             *  ② 视频分支自己吞掉异常（Promise 永远 resolve），成败只能读节点 `metadata.status`。
                             * 所以「发射」与「监督」拆开：for 循环保持 10 秒节奏只负责点生成，
                             * 每一发的等待 / 重试 / 暂停判定放在 `supervise()` 里并行跑。
                             */
                            const preferredVideoModel = resolveModelForCapability(effectiveConfig, undefined, "video");
                            const settingsVideoModel = scriptVideoModel;
                            // 一旦判定「暂停」，后面还没点的段就不再点了（已经在跑的等它自己落定）。
                            let pipelinePaused = false;
                            /** 换模型只能走 `metadata.model`（`buildGenerationConfig` 只认它），顺带把状态复位成 idle。 */
                            const patchVideoNodeModel = (targetNodeId: string, model: string) => {
                                const patch = (item: CanvasNodeData): CanvasNodeData =>
                                    item.id === targetNodeId
                                        ? { ...item, metadata: { ...item.metadata, ...(model ? { model } : {}), status: NODE_STATUS_IDLE, errorDetails: undefined } }
                                        : item;
                                nodesRef.current = nodesRef.current.map(patch);
                                setNodes((prev) => prev.map(patch));
                            };
                            const fireVideoGenerate = (target: { nodeId: string; prompt: string }) =>
                                Promise.resolve(generateNodeRef.current?.(target.nodeId, "video", target.prompt)).catch(() => undefined);
                            const videoNodeOf = (targetNodeId: string) => nodesRef.current.find((item) => item.id === targetNodeId);
                            const pauseVideoPipeline = (target: { nodeId: string; index: number }, triedLabels: string) => {
                                pipelinePaused = true;
                                const detail = t("canvas.scriptNode.pipelineVideoPaused", {
                                    shot: target.index + 1,
                                    models: triedLabels,
                                    error: videoNodeOf(target.nodeId)?.metadata?.errorDetails || t("canvas.projectPage.generationFailed"),
                                });
                                message.error(detail);
                                options?.onVideoPause?.(detail);
                            };
                            /** 用户主动暂停 + 失败判停，统一一个判据（循环里两处判定都读它）。 */
                            const stopNow = () => pipelinePaused || shouldStop();
                            const superviseVideo = async (target: { nodeId: string; prompt: string; index: number }) => {
                                await fireVideoGenerate(target);
                                if (readScriptPipelineVideoOutcome(videoNodeOf(target.nodeId)) !== "error") return;
                                // 用户已经点暂停 → 不再换模型重打一发（重试也是钱）。
                                if (stopNow()) return;
                                const failedModel = String(videoNodeOf(target.nodeId)?.metadata?.model || "");
                                const retryModel = resolveScriptPipelineRetryModel({ preferred: preferredVideoModel, settingsSelected: settingsVideoModel, failed: failedModel });
                                const triedLabels = [failedModel, retryModel].filter(Boolean).map((model) => modelOptionLabel(effectiveConfig, model));
                                message.warning(
                                    t("canvas.scriptNode.pipelineVideoRetry", {
                                        shot: target.index + 1,
                                        model: retryModel ? modelOptionLabel(effectiveConfig, retryModel) : t("canvas.scriptNode.oneClickScriptModelUnknown"),
                                    }),
                                );
                                patchVideoNodeModel(target.nodeId, retryModel || failedModel);
                                await fireVideoGenerate(target);
                                if (readScriptPipelineVideoOutcome(videoNodeOf(target.nodeId)) !== "error") return;
                                pauseVideoPipeline(target, triedLabels.join(" → "));
                            };
                            /**
                             * 开跑前先抢运行态（用户在生成过程中再点一次那颗按钮 = 暂停）。
                             * 抢不到 = 上一次那一趟还在收尾（最多一个 10 秒节拍）→ 这一趟不发。
                             */
                            if (trackPipelineRun && !beginScriptTask(nodeId, "video")) {
                                message.info(t("canvas.scriptNode.taskStopping"));
                            } else {
                                void (async () => {
                                    const jobs: Promise<void>[] = [];
                                    try {
                                        for (const target of targets) {
                                            // 判定放两次：进循环先看一眼（别白等 10 秒），等完再看一眼
                                            // —— 这 10 秒里前一段可能刚好被判成暂停 / 用户点了暂停。
                                            if (stopNow()) break;
                                            // 全局节拍（跨集共享）：每个视频之间隔 10 秒左右，不是每集各起一个节拍。
                                            await waitScriptPipelineGenerateSlot();
                                            if (stopNow()) break;
                                            jobs.push(superviseVideo(target));
                                        }
                                        await Promise.all(jobs);
                                    } finally {
                                        // 同上：运行态卡住的后果是按钮永远显示「暂停」，必须放 finally。
                                        if (trackPipelineRun) {
                                            const userPaused = shouldStop();
                                            finishScriptTask(nodeId, "video", pipelinePaused || userPaused, userPaused ? t("canvas.scriptNode.taskPaused") : undefined);
                                        }
                                    }
                                })();
                            }
                        }
                    }
                }
            };
            if (options?.skipConfirm) {
                runPipeline();
                return;
            }
            modal.confirm({
                title: t(confirmTitleKey, { count: mergeEvery }),
                content: (
                    <div>
                        <div>{t(confirmBodyKey, { shots: shotCount, nodes: created.length, videos: videoCount, links: assetLinkCount, count: mergeEvery })}</div>
                        {mergeNode ? <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.pipelineMergeHint", { count: createdVideoNodes.length })}</div> : null}
                        {groupNode ? <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.pipelineVideoGroupHint", { count: createdVideoNodes.length })}</div> : null}
                        {abShotFormatPrompt && createdVideoNodes.length ? (
                            <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.abShotFormatPromptConfirmHint")}</div>
                        ) : null}
                        {scheme04FormatPrompt && !abShotFormatPrompt && createdVideoNodes.length ? (
                            <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.scheme04FormatPromptConfirmHint")}</div>
                        ) : null}
                        {includeBlockingPrompt && createdVideoNodes.length ? (
                            <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.includeBlockingPromptConfirmHint")}</div>
                        ) : null}
                        {omitBlockingComposition && createdVideoNodes.length ? (
                            <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.omitBlockingCompositionConfirmHint")}</div>
                        ) : null}
                        {autoGenerate && createdVideoNodes.length ? (
                            <div className="mt-1.5 opacity-70">{t("canvas.scriptNode.pipelineVideoGenerateHint", { count: createdVideoNodes.length, seconds: SCRIPT_PIPELINE_GENERATE_INTERVAL_MS / 1000 })}</div>
                        ) : null}
                    </div>
                ),
                okText: t(autoGenerate ? "canvas.scriptNode.pipelineVideoGenerate" : mergeEvery > 0 ? "canvas.scriptNode.pipelineVideoChain" : videoOnly ? "canvas.scriptNode.pipelineVideoOnly" : "canvas.scriptNode.pipelineBuild"),
                cancelText: t("common.cancel"),
                onOk: runPipeline,
            });
        },
        [alignScriptAssetsByConnections, alignScriptVoicesByConnections, beginScriptTask, effectiveConfig, finishScriptTask, message, modal, t, revealNodes],
    );

    /**
     * 「一键视频」编排（用户 2026-11-08 第 02 条）：
     *
     *  ① 生成分镜表 → ② 一键直接生图 → ③ 一键铺视频链路并生成
     *
     * 三条规则（都是用户口述，逐条落成代码，不要「优化」掉）：
     *  - 分镜表**报错**时用 `deepseek-flash(deepseek)` 再生成一次；仍报错 → **暂停**后续流程。
     *  - 分镜表最长等 **15 分钟**；到点既没报错也没成功 → **暂停**（并 abort 在跑的那一条）。
     *  - 生图里**角色 / 场景**报错 → 先用「配置偏好生图模型」重跑一次 → 仍报错 → 换
     *    `seedream-5.0-pro（猛蹬）` 对**报错的那几张**托底一次 → 仍失败 → **暂停**。
     *  - 生图最长等 **35 分钟**（用户 2026-11-11 第 01 条：一批图并发 + 两轮重试，15 分钟不够）；超时 → **暂停**。
     *
     * 「暂停」= 不再往下走 + 在节点按钮上标出暂停原因（`oneClickVideoRuns`，内存态）。
     * 已经铺出来的图片 / 视频节点一律**保留**：用户看得到失败在哪几张，手动补比清空更有用。
     */
    const [oneClickVideoRuns, setOneClickVideoRuns] = useState<Record<string, OneClickVideoRun>>({});
    /**
     * 运行态的 **ref 镜像**：`handleOneClickVideo` 跑完一集之后，04 要读「这一集是不是被暂停了」
     * 才能决定后面的集还跑不跑。`oneClickVideoRuns` 是 state，在 await 之后读到的是闭包里的旧值
     * （永远拿不到刚写进去的 paused），所以必须有一份同步的 ref。
     */
    const oneClickVideoRunsRef = useRef<Record<string, OneClickVideoRun>>({});
    /** 防连点：`useState` 更新是异步的，双击会在同一帧里进两次。 */
    const oneClickVideoRunningRef = useRef<Set<string>>(new Set());

    const patchOneClickVideoRun = useCallback((nodeId: string, run: OneClickVideoRun) => {
        oneClickVideoRunsRef.current = { ...oneClickVideoRunsRef.current, [nodeId]: run };
        setOneClickVideoRuns((prev) => ({ ...prev, [nodeId]: run }));
    }, []);

    /**
     * 「参考图直接当资产」：把反推 / 脚本节点上连进来的图挂进相近资产表（用户 2026-12-04 口径）。
     *
     *  ① **优先相近名**：角色 / 场景 / 道具三类都认（`matchScriptAssetReferences`）；
     *  ② 名字对不上时按分类兜底 —— 角色→男主/女主，道具→出现最多的主要道具，场景→主场景；
     *  ③ 对齐上的 → `mountScriptAssetToCells`（格位 + 名字锁 + 分类），并连到脚本节点；
     *  ④ 返回 `skipAssetKeys`，已挂上的资产不再生图。
     * 道具命中名还会作为「主要产品展示主题」写进后续剧本任务书（见 `runScriptGeneration`）。
     */
    const mountReferenceAssetsToScript = useCallback((scriptNodeId: string, references: readonly ScriptAssetReference[]) => {
        const source = nodesRef.current.find((item) => item.id === scriptNodeId);
        type MountedRef = { nodeId: string; title: string; via: "name" | "hero" | "lead"; role: ScriptAssetRole };
        const unmatchedAll: ScriptAssetReference[] = [];
        if (!source) return { matched: [] as MountedRef[], skipAssetKeys: [] as string[], unmatched: unmatchedAll, productThemes: [] as string[] };
        const rows = source.metadata?.scriptRows;
        // 脚本节点上已经点过分类的图，把 role 带进匹配，避免角色图被当成道具挂走。
        const roleMap = source.metadata?.scriptAssetRoles || {};
        const enriched = references.map((item) => ({
            ...item,
            role: item.role || (roleMap[item.nodeId] ? resolveScriptAssetRole(roleMap[item.nodeId]) : item.role),
        }));
        const { matches, unmatched } = enriched.length ? matchScriptAssetReferences(rows, enriched) : { matches: [], unmatched: [] as ScriptAssetReference[] };
        unmatchedAll.push(...unmatched);
        const skipAssetKeys = matches.map((match) => match.key);
        const productThemes = collectScriptProductThemeTitles(matches);
        if (!matches.length) {
            if (source.metadata?.scriptReferenceAssetKeys?.length) {
                const clear = (item: CanvasNodeData): CanvasNodeData => (item.id === scriptNodeId ? { ...item, metadata: { ...item.metadata, scriptReferenceAssetKeys: [] } } : item);
                nodesRef.current = nodesRef.current.map(clear);
                setNodes((prev) => prev.map(clear));
            }
            return { matched: [] as MountedRef[], skipAssetKeys: [] as string[], unmatched: unmatchedAll, productThemes };
        }
        const extras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
        let cells = source.metadata?.scriptCellAssets;
        let locks = source.metadata?.scriptNameLocks;
        const roles: Record<string, ScriptAssetRole> = {};
        const mounted: MountedRef[] = [];
        for (const match of matches) {
            if (match.mounts.length) {
                const next = mountScriptAssetToCells({ cells, locks, mounts: match.mounts, nodeId: match.reference.nodeId, extras });
                cells = next.cells;
                locks = next.locks;
                mounted.push({ nodeId: match.reference.nodeId, title: match.title, via: match.via || "name", role: match.role });
            }
            roles[match.reference.nodeId] = match.role;
        }
        // 清掉「无」格脏图，并把单名字格的逐格图收成与名字锁一致（同名跨镜同一张脸）。
        cells = syncSingletonNameCellAssetsToLocks(cells, locks, rows, extras, resolveStoryScriptPresetId(source.metadata?.scriptPreset));
        const patch = (item: CanvasNodeData): CanvasNodeData =>
            item.id === scriptNodeId
                ? {
                      ...item,
                      metadata: {
                          ...item.metadata,
                          scriptCellAssets: cells,
                          scriptNameLocks: locks,
                          scriptAssetRoles: { ...(item.metadata?.scriptAssetRoles || {}), ...roles },
                          scriptReferenceAssetKeys: skipAssetKeys,
                      },
                  }
                : item;
        nodesRef.current = nodesRef.current.map(patch);
        setNodes((prev) => prev.map(patch));
        const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
        const additions = matches
            .map((match) => match.reference.nodeId)
            .filter((nodeId) => Boolean(nodeId) && !existing.has(`${nodeId}->${scriptNodeId}`))
            .map((nodeId) => ({ id: nanoid(), fromNodeId: nodeId, toNodeId: scriptNodeId }));
        if (additions.length) {
            connectionsRef.current = [...connectionsRef.current, ...additions];
            setConnections((prev) => [...prev, ...additions]);
        }
        return { matched: mounted, skipAssetKeys, unmatched: unmatchedAll, productThemes };
    }, []);

    const handleOneClickVideo = useCallback(
        /**
         * @param options.referenceAssets 反推节点上连进来的参考图（只有 03 会传）：分镜表出来后先按名字
         *        把它们挂到道具格，并把命中的道具从「一键直接生图」那一批里剔掉 —— 见
         *        `mountReferenceAssetsToScript`。不传 = 与以前完全一致。
         * @param options.stages 02 / 03 弹窗里的**三颗勾**（用户 2026-11-17：生成分镜 / 一键生图 / 一键生视频）：
         *        取消勾选的那一步**不执行**。级联由 `cascadeReverseVideoStages` 收口（关上游必关下游），
         *        所以这里只需要按位判断，不用再考虑「不出分镜表却要生视频」这种组合。
         *        不传 = 三颗全勾，与改造前完全一致（脚本节点上手动点「一键视频」走的就是这条）。
         * @param options.skipScript 分镜表**已经有了**，别再出一遍（04 并行模式用）：
         *        拆段阶段已把每一集的分镜表并行跑完，第二趟只补「生图 → 本集视频」。
         *        与本参数无关，缺表时仍然暂停（没内容就进不了下一环）。
         * @param options.quiet 不弹成功 toast（04 的并行预跑用：N 集各弹一条「已跳过一键生图」会糊屏）。
         *        错误 / 暂停提示照旧弹，别把该看的遮掉。
         * @param options.prelaunchedImageIds 本集资产图**已经启动过**（04 ④-B-1 一次性登记 + 启动所有集）：
         *        传了就**不再**调 `handleDirectGenerateScriptAssets`，直接等这批节点落定 + 两轮重试。
         *        之所以必须分开：那一遍重调时每张图都已被名字锁占住（含别的集刚建、还在 generated 中的），
         *        只会返回空 → 这一集会被误判成「没图可生」→ 紧接着铺视频拿到的是空帧。
         *        ⚠️ 判 `!== undefined` 而不是 `?.length`：空数组是有效结论（本集资产全是共用来的），
         *        不能掉进「重新生一遍」那条老分支。
         */
        async (nodeId: string, options?: { referenceAssets?: readonly ScriptAssetReference[]; stages?: Partial<ReverseVideoStages> | null; skipScript?: boolean; quiet?: boolean; prelaunchedImageIds?: readonly string[]; intent?: "storyboardImages" }) => {
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || source.type !== CanvasNodeType.Script) return;
            /**
             * 🔴 再点一次 = **请求暂停**（用户 2026-11-18：「点击后再次点击可以暂停，点击后，
             * 即暂停后续的操作」）。以前这里直接 `return`，运行中按钮还被 `disabled`，
             * 用户只能去画布上逐个节点点停止。
             *
             * 只打令牌、不硬拆这条 Promise：每个阶段开头都会读令牌（分镜 / 生图等待 / 重试 / 铺链路），
             * 读到就 `pauseWith` 收尾。分镜那一段额外 abort 一次 —— 文本请求一跑就是几十秒，
             * 光等它自然结束，用户会以为按钮没反应。
             */
            if (oneClickVideoRunningRef.current.has(nodeId)) {
                if (!isScriptTaskPauseRequested(nodeId, "oneClick")) {
                    requestScriptTaskPause(nodeId, "oneClick");
                    const current = oneClickVideoRunsRef.current[nodeId];
                    const stage = current?.stage || "script";
                    patchOneClickVideoRun(nodeId, { status: "running", stage, message: t("canvas.scriptNode.oneClickPausing") });
                    if (stage === "script") handleStopScriptGeneration(nodeId);
                }
                return;
            }
            if (isNodeGenerating(nodeId)) {
                message.warning(t("canvas.scriptNode.oneClickBusy"));
                return;
            }
            oneClickVideoRunningRef.current.add(nodeId);
            /** 上一次的暂停令牌必须清掉，否则这一趟第一步就会被自己掐死。 */
            clearScriptTaskPause(nodeId, "oneClick");
            /** 用户这一趟是不是被点了暂停（按钮上要保住「已暂停」的红色原因）。 */
            const userStopped = () => isScriptTaskPauseRequested(nodeId, "oneClick");
            /** 用户暂停 → 收尾（与失败暂停同一套渲染，文案分开）。 */
            const pauseByUser = (stage: OneClickVideoRun["stage"]) => pauseWith(stage, t("canvas.scriptNode.oneClickUserPaused"));
            /**
             * 三颗勾的**生效值**：老调用（不传）→ 全勾。判定只在开头做一次，
             * 后面按 `stages.script / image / video` 分支，中途不再重读（同一趟里不会变）。
             */
            const stages = cascadeReverseVideoStages(options?.stages);

            const notify = (stage: OneClickVideoRun["stage"], key: string, params?: Record<string, string | number>) => patchOneClickVideoRun(nodeId, { status: "running", stage, message: t(key, params) });
            /** 暂停：按钮上留一行原因 + 一条 error 提示，然后结束整个流程。 */
            const pauseWith = (stage: OneClickVideoRun["stage"], text: string) => {
                patchOneClickVideoRun(nodeId, { status: "paused", stage, message: text });
                message.error(text);
            };
            /** 模型名 → 画布内部编码（`channelId::model`）；找不到就返回空串（调用方据此暂停）。 */
            const seekModel = (seek: Parameters<typeof pickOneClickModel>[1]) => {
                const target = pickOneClickModel(effectiveConfig.channels, seek);
                return target ? encodeChannelModel(target.channelId, target.modelName) : "";
            };
            /** 节点当前是否「还在跑」：`isNodeGenerating` 看请求表（同步注册，最可靠），状态位兜底。 */
            const isNodePending = (id: string) => {
                const node = nodesRef.current.find((item) => item.id === id);
                return isNodeGenerating(id) || node?.metadata?.status === NODE_STATUS_LOADING;
            };
            /**
             * 等到这一批**全部落定**（成功或失败）或到点；到点先把还在跑的 abort 掉。
             *
             * 第三个返回值 `paused` 是用户这一趟点的暂停（2026-11-18）：命中就立刻返回，
             * **不等在跑的那几张** —— 它们会自己落定，但后面的重试 / 铺链路必须停。
             */
            const waitSettled = async (ids: string[], deadlineAt: number): Promise<"settled" | "timeout" | "paused"> => {
                while (true) {
                    if (userStopped()) return "paused";
                    const pending = ids.filter(isNodePending);
                    if (!pending.length) return "settled";
                    if (Date.now() >= deadlineAt) {
                        pending.forEach((id) => stopGenerationForNode(id));
                        return "timeout";
                    }
                    await new Promise((resolve) => setTimeout(resolve, ONE_CLICK_POLL_INTERVAL_MS));
                }
            };
            /** 这一批里**没出图**的（宽口径：不是 success 或没有内容，都算失败）。 */
            const failedOf = (ids: string[]) =>
                ids.filter((id) => {
                    const node = nodesRef.current.find((item) => item.id === id);
                    return node?.metadata?.status !== NODE_STATUS_SUCCESS || !node.metadata?.content;
                });
            /**
             * 换模型再跑一批：模型只能通过 `metadata.model` 传下去（`buildGenerationConfig` 只认它），
             * 所以先把模型写进节点、同步 `nodesRef`，再一个个 fire。
             *
             * 用户点了暂停 → **一张都不再发**（重试和托底都是钱），直接按暂停收尾。
             */
            const retryBatch = async (ids: string[], model: string, deadlineAt: number) => {
                if (userStopped()) return "paused" as const;
                const patch = (item: CanvasNodeData): CanvasNodeData => (ids.includes(item.id) ? { ...item, metadata: { ...item.metadata, ...(model ? { model } : {}), status: NODE_STATUS_IDLE, errorDetails: undefined } } : item);
                nodesRef.current = nodesRef.current.map(patch);
                setNodes((prev) => prev.map(patch));
                for (let index = 0; index < ids.length; index += SCRIPT_ASSET_LAUNCH_BATCH) {
                    if (userStopped()) return "paused" as const;
                    for (const id of ids.slice(index, index + SCRIPT_ASSET_LAUNCH_BATCH)) {
                        const prompt = nodesRef.current.find((item) => item.id === id)?.metadata?.prompt || "";
                        if (!prompt.trim()) continue;
                        void Promise.resolve(generateNodeRef.current?.(id, "image", prompt)).catch(() => undefined);
                    }
                }
                return waitSettled(ids, deadlineAt);
            };

            try {
                /**
                 * ⓿ 「生成分镜」没勾（用户 2026-11-17）→ 整条链连分镜表都不出，后面两步在级联下必然也为 false，
                 * 直接收工。节点 / 剧本都已经建好，用户之后想在脚本节点上手动跑随时可以点。
                 */
                if (!stages.script) {
                    patchOneClickVideoRun(nodeId, { status: "done", stage: "script", message: t("canvas.scriptNode.oneClickSkippedScript") });
                    message.success(t("canvas.scriptNode.oneClickSkippedScript"));
                    return;
                }
                /**
                 * 🔴 `skipScript`（用户 2026-11-18「并行」口径）：04 在拆段阶段就把**每一集**的分镜表
                 * 并行跑完了，第二趟逐集只补「生图 → 本集视频」，不许再把表重出一遍
                 * （重出会覆盖用户已经看过的表、也会白花一轮模型钱）。
                 * 表不在（那一集分镜失败了 / 被手动清过）→ 和以前一样暂停，没内容就不往下走。
                 */
                let rowCount = 0;
                if (options?.skipScript) {
                    rowCount = nodesRef.current.find((item) => item.id === nodeId)?.metadata?.scriptRows?.length ?? 0;
                    if (!rowCount) {
                        pauseWith("script", t("canvas.scriptNode.oneClickScriptEmpty"));
                        return;
                    }
                } else {
                    // ---- ① 生成分镜表（报错 → deepseek-flash 重试一次；15 分钟封顶，重试共用这段预算）----
                    const scriptDeadline = Date.now() + ONE_CLICK_STAGE_TIMEOUT_MS;
                    const stopScript = () => handleStopScriptGeneration(nodeId);
                    notify("script", "canvas.scriptNode.oneClickStageScript");
                    /**
                     * 失败提示要**点名试过哪几个模型**（用户 2026-11-09：报错只看到「HTTP 402 / 500」，
                     * 分不清是哪条渠道挂了 —— 他手上两条文本渠道一条 402（没钱）一条 500（对方服务端故障））。
                     * 标签走 `modelOptionLabel`，会带上渠道名，用户才知道该去改哪个。
                     */
                    const scriptTriedModels: string[] = [];
                    const noteScriptModel = (model?: string) => {
                        const label = model ? modelOptionLabel(effectiveConfig, model) : "";
                        const text = label || t("canvas.scriptNode.oneClickScriptModelUnknown");
                        if (!scriptTriedModels.includes(text)) scriptTriedModels.push(text);
                    };
                    noteScriptModel(
                        nodesRef.current.find((item) => item.id === nodeId)?.metadata?.model || effectiveConfig.textModel || "",
                    );
                    // 进分镜之前已经被点了暂停（点得快，按钮还没来得及变）：一步都不走。
                    if (userStopped()) {
                        pauseByUser("script");
                        return;
                    }
                    const firstPass = await withDeadline(runScriptGeneration(nodeId), scriptDeadline, stopScript);
                    if (firstPass.timedOut) {
                        pauseWith("script", t("canvas.scriptNode.oneClickScriptTimeout"));
                        return;
                    }
                    // 分镜这一发被用户 abort 掉 → 不换模型重试，直接按暂停收尾。
                    if (userStopped()) {
                        pauseByUser("script");
                        return;
                    }
                    let outcome = firstPass.value;
                    if (!outcome?.ok && !outcome?.cancelled) {
                        const retryModel = seekModel({
                            names: ONE_CLICK_SCRIPT_RETRY_MODEL_NAMES,
                            channelHints: ONE_CLICK_SCRIPT_RETRY_CHANNEL_HINTS,
                            capability: "text",
                        });
                        if (!retryModel) {
                            pauseWith("script", t("canvas.scriptNode.oneClickScriptRetryMissing"));
                            return;
                        }
                        noteScriptModel(retryModel);
                        notify("script", "canvas.scriptNode.oneClickScriptRetry", { model: modelOptionLabel(effectiveConfig, retryModel) });
                        // 换模型重试之前再看一眼：这几十秒里用户可能已经点了暂停。
                        if (userStopped()) {
                            pauseByUser("script");
                            return;
                        }
                        const retryPass = await withDeadline(runScriptGeneration(nodeId, { model: retryModel }), scriptDeadline, stopScript);
                        if (retryPass.timedOut) {
                            pauseWith("script", t("canvas.scriptNode.oneClickScriptTimeout"));
                            return;
                        }
                        if (userStopped()) {
                            pauseByUser("script");
                            return;
                        }
                        outcome = retryPass.value;
                    }
                    if (!outcome?.ok) {
                        if (outcome?.cancelled) {
                            // 用户自己点了停止 / 前置条件不满足：不算报错，别弹「失败」。
                            // 点的是本按钮的「暂停」和点节点上的「停止」是两件事，文案要分开。
                            patchOneClickVideoRun(nodeId, { status: "paused", stage: "script", message: t(userStopped() ? "canvas.scriptNode.oneClickUserPaused" : "canvas.scriptNode.oneClickStopped") });
                            return;
                        }
                        pauseWith(
                            "script",
                            t("canvas.scriptNode.oneClickScriptFailed", {
                                models: scriptTriedModels.join(" → ") || t("canvas.scriptNode.oneClickScriptModelUnknown"),
                                error: outcome?.error || t("canvas.scriptNode.parseFailed"),
                            }),
                        );
                        return;
                    }
                    // 行数以 `runScriptGeneration` 的返回值为准（它同时已把新表同步进 `nodesRef`）。
                    rowCount = outcome.rows ?? nodesRef.current.find((item) => item.id === nodeId)?.metadata?.scriptRows?.length ?? 0;
                    if (!rowCount) {
                        pauseWith("script", t("canvas.scriptNode.oneClickScriptEmpty"));
                        return;
                    }
                } // ← 结束「跳过 ①」分支（`skipScript` 为真时整段不出表）

                // ---- ①.5 参考图（产品）直接挂成道具资产，并把这些道具剔出下一步的生图清单 ----
                // 必须排在这里：分镜表刚出来（stage ①）才有「道具名」可对齐；而 stage ② 要读挂载结果 + 跳过表。
                /**
                 * 参考图挂载结果分两种说法：名字对上的照旧提示；**兜底认的主角道具**单独提示一句 ——
                 * 自动认的东西必须让用户看得见，否则他只会疑惑「这张图凭什么挂到这件道具上」。
                 */
                let skipAssetKeys: string[] = [];
                /**
                 * ⚠️ 判的是「传没传这个字段」，不是「有没有图」：
                 * 03 永远会传（可能是空数组），空数组意味着**用户把参考图删了** → 要把上一次落库的
                 * `scriptReferenceAssetKeys` 清掉，否则那件道具会永远不再生图。手动点脚本节点的
                 * 「一键视频」不传（undefined）→ 不动这份清单，只沿用。
                 */
                if (options?.referenceAssets) {
                    const result = mountReferenceAssetsToScript(nodeId, options.referenceAssets);
                    skipAssetKeys = result.skipAssetKeys;
                    const named = result.matched.filter((item) => item.via === "name" || !item.via).map((item) => item.title);
                    const heroes = result.matched.filter((item) => item.via === "hero" || item.via === "lead").map((item) => item.title);
                    if (named.length) message.success(t("canvas.scriptNode.oneClickReferenceMounted", { names: named.join("、") }));
                    if (heroes.length) message.info(t("canvas.scriptNode.oneClickReferenceHeroMounted", { names: heroes.join("、") }));
                    /**
                     * 没挂上的必须**说出来**：以前这里是静默的，用户只会看到「道具图又生了一张」，
                     * 完全不知道是名字没对上、还是表里压根没有道具格（2026-11-09 报障）。
                     */
                    const missed = result.unmatched.map((item) => item.title).filter(Boolean);
                    if (missed.length) message.warning(t("canvas.scriptNode.oneClickReferenceUnmounted", { names: missed.join("、") }));
                }

                // ---- ② 一键直接生图（偏好模型重试一次 → seedream-5.0-pro 托底一次；**35 分钟**封顶）----
                /**
                 * 「一键生图」没勾（用户 2026-11-17）→ 分镜表已出（上面），资产图不生。
                 * 级联已经把「一键生视频」压成 false（没有关键帧就铺不了视频），所以到这里就结束。
                 * ⚠️ ①.5 的参考图挂载**仍然执行**：它不生成任何东西，只是把用户连进来的实物图锁进道具格
                 * （并进「不再单独生图」的跳过表），以后手动点批量生图时才不会把那张图顶掉。
                 */
                if (!stages.image) {
                    patchOneClickVideoRun(nodeId, { status: "done", stage: "script", message: t("canvas.scriptNode.oneClickSkippedImage") });
                    if (!options?.quiet) message.success(t("canvas.scriptNode.oneClickSkippedImage"));
                    return;
                }
                const imageDeadline = Date.now() + ONE_CLICK_IMAGE_STAGE_TIMEOUT_MS;
                notify("image", "canvas.scriptNode.oneClickStageImage");
                /**
                 * 🔴 `prelaunchedImageIds`（用户 2026-11-18 第 7 轮「谁先生就用谁的」）：
                 * 04 已经把**所有集**的资产图一次性登记 + 启动完了（`runVideoReverseEpisodes` ④-B-1），
                 * 这一趟只负责「等本集图落定 → 失败重试」，绝不重新登记 —— 见参数注释。
                 */
                const prelaunchedImageIds = options?.prelaunchedImageIds;
                const imageIds =
                    prelaunchedImageIds !== undefined
                        ? prelaunchedImageIds.filter((id) => Boolean(id))
                        : // `trackRun: false`：这一趟的暂停由本函数的 `oneClick` 槽承载，
                          // 别把「一键生图」那颗按钮也点亮（用户点它会把这条流程掐掉）。
                          handleDirectGenerateScriptAssets(nodeId, { skipAssetKeys, trackRun: false, shouldStop: userStopped }).created.map((node) => node.id);
                if (!imageIds.length) {
                    // 表里没有可生成的资产 / 画布排不下：不算失败，直接进第三步（铺链路仍然有意义）。
                    if (!options?.quiet) message.info(t("canvas.scriptNode.oneClickImageSkipped"));
                } else {
                    const imageOutcome = await waitSettled(imageIds, imageDeadline);
                    if (imageOutcome === "paused") {
                        pauseByUser("image");
                        return;
                    }
                    if (imageOutcome === "timeout") {
                        pauseWith("image", t("canvas.scriptNode.oneClickImageTimeout", { count: imageIds.length }));
                        return;
                    }
                    let failed = failedOf(imageIds);
                    if (failed.length) {
                        const preferredModel = resolveModelForCapability(effectiveConfig, undefined, "image");
                        notify("image", "canvas.scriptNode.oneClickImageRetry", {
                            count: failed.length,
                            model: modelOptionLabel(effectiveConfig, preferredModel),
                        });
                        // 偏好模型可能是空串（用户没配 imageModel）：空 = 保持节点原样，仍算「再跑一次」。
                        const retried = await retryBatch(failed, preferredModel, imageDeadline);
                        if (retried === "paused") {
                            pauseByUser("image");
                            return;
                        }
                        if (retried === "timeout") {
                            pauseWith("image", t("canvas.scriptNode.oneClickImageTimeout", { count: failed.length }));
                            return;
                        }
                        failed = failedOf(failed);
                    }
                    if (failed.length) {
                        const fallbackModel = seekModel({
                            names: ONE_CLICK_IMAGE_FALLBACK_MODEL_NAMES,
                            channelHints: ONE_CLICK_IMAGE_FALLBACK_CHANNEL_HINTS,
                            capability: "image",
                        });
                        if (!fallbackModel) {
                            pauseWith("image", t("canvas.scriptNode.oneClickImageFallbackMissing", { count: failed.length }));
                            return;
                        }
                        notify("image", "canvas.scriptNode.oneClickImageFallback", {
                            count: failed.length,
                            model: modelOptionLabel(effectiveConfig, fallbackModel),
                        });
                        const fellBack = await retryBatch(failed, fallbackModel, imageDeadline);
                        if (fellBack === "paused") {
                            pauseByUser("image");
                            return;
                        }
                        if (fellBack === "timeout") {
                            pauseWith("image", t("canvas.scriptNode.oneClickImageTimeout", { count: failed.length }));
                            return;
                        }
                        failed = failedOf(failed);
                    }
                    if (failed.length) {
                        pauseWith("image", t("canvas.scriptNode.oneClickImageFailed", { count: failed.length }));
                        return;
                    }
                }
                // 图齐了但用户已经点了暂停 → 不铺视频（铺链路是 fire-and-forget，事后 abort 会留下半截链路）。
                if (userStopped()) {
                    pauseByUser("image");
                    return;
                }

                // ---- ③ 一键铺视频链路并生成（不再弹确认：本条流程前面已经确认过）----
                /**
                 * 「一键生视频」没勾（用户 2026-11-17）→ 分镜表 + 资产图已出，到此为止，不铺链路。
                 * 铺链路是 fire-and-forget，所以这里必须**在调用之前**返回，不能靠事后 abort。
                 */
                if (!stages.video) {
                    /**
                     * 两种来源都会走到这里，但话要分开说（用户 2026-11-20）：
                     *  - 02 / 03 弹窗里**取消勾选**「一键生视频」→「已跳过…」（用户知道是自己没勾）；
                     *  - 脚本节点上点的是「一键生表生图」→ 这一趟**本来就不要视频**，
                     *    再说「已跳过一键生视频」会让人以为自己漏勾了，所以换成「表和图好了，想继续点一键视频」。
                     */
                    const skippedMessage =
                        options?.intent === "storyboardImages"
                            ? t("canvas.scriptNode.oneClickStoryboardImagesDone")
                            : t("canvas.scriptNode.oneClickSkippedVideo");
                    patchOneClickVideoRun(nodeId, { status: "done", stage: "image", message: skippedMessage });
                    // `quiet`：04 逐集调用（N 集会各弹一条），进度由 04 自己 report + 节点按钮承载。
                    if (!options?.quiet) message.success(skippedMessage);
                    return;
                }
                notify("pipeline", "canvas.scriptNode.oneClickStagePipeline");
                /**
                 * 铺链路是 fire-and-forget（每 10 秒点一段，点完就返回），所以这里不能 await；
                 * 「某段换模型重试仍失败 → 暂停」的消息由 `onVideoPause` 回到这条运行态上
                 * （晚于下面的 done 覆盖，于是按钮最后显示的是红色暂停原因，而不是「已完成」）。
                 */
                handleBuildScriptPipeline(nodeId, undefined, {
                    videoOnly: true,
                    group: true,
                    autoGenerate: true,
                    skipConfirm: true,
                    // 暂停由本函数的 `oneClick` 槽承载（`trackRun: false`：别把「一键铺视频链路并生成」
                    // 那颗按钮也点亮 —— 用户点它会把这条流程掐掉，而且它已经在这条流程里了）。
                    trackRun: false,
                    shouldStop: userStopped,
                    onVideoPause: (detail) => patchOneClickVideoRun(nodeId, { status: "paused", stage: "pipeline", message: detail }),
                });
                patchOneClickVideoRun(nodeId, { status: "done", stage: "pipeline", message: t("canvas.scriptNode.oneClickDone") });
                message.success(t("canvas.scriptNode.oneClickDone"));
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                pauseWith("script", t("canvas.scriptNode.oneClickError", { error: detail }));
            } finally {
                oneClickVideoRunningRef.current.delete(nodeId);
                /**
                 * 令牌必须在这里清：留着的话，用户下一次点同一颗「一键视频」会在 `waitSettled` 的
                 * 第一圈就判成暂停（表现是「点了一点反应都没有」）。暂停原因已经写进运行态了，
                 * 令牌本身只是个瞬时信号。
                 */
                clearScriptTaskPause(nodeId, "oneClick");
            }
        },
        [effectiveConfig, handleBuildScriptPipeline, handleDirectGenerateScriptAssets, handleStopScriptGeneration, isNodeGenerating, message, mountReferenceAssetsToScript, patchOneClickVideoRun, resolveModelForCapability, runScriptGeneration, stopGenerationForNode, t],
    );

    /**
     * 反推的**默认**文本模型：`gemini-3.8-flash (toapis)`—— 用户 2026-12-05 口径
     * （选择器里显示为 `gemini-3.8-flash (toapis)`）；找不到再回落其它渠道上的同名模型。
     *
     * 走 `pickOneClickModel` 而不是直接拼 `encodeChannelModel`：渠道可能改名、模型可能挂在别的渠道上，
     * 按「模型名 + 渠道名提示」找比写死 id 稳（和「一键视频」挑模型同一套口径）。
     * 找不到（渠道被禁用 / 模型被删）就返回空串，调用方回落到偏好里的文本模型 ——
     * 硬塞一个画布上不存在的 model 只会换来一次 400。
     *
     * 这个值同时传给节点（`reverseModelDefault`）：窗口里没选过模型时，选择器显示的就是它 ——
     * 显示「实际会用的那个」而不是留一行「默认」，用户一眼能确认。
     */
    const reverseVideoModel = useMemo(() => {
        const target = pickOneClickModel(effectiveConfig.channels, {
            names: ["gemini-3.8-flash"],
            channelHints: ["toapis"],
            capability: "text",
        });
        return target ? encodeChannelModel(target.channelId, target.modelName) : "";
    }, [effectiveConfig.channels]);

    /**
     * 反推「生成设置」的**默认**视频模型（用户 2026-12-05）：
     * `minimax_h3_adl_int8` / `minimax_h3_zm_u30` / `minimax_h3_zm_nono`（auto 渠道），
     * 按名单顺序取第一颗能找到的；都找不到再回落偏好视频模型。
     */
    const reverseVideoGenModel = useMemo(() => {
        const target = pickOneClickModel(effectiveConfig.channels, {
            names: [...REVERSE_VIDEO_DEFAULT_GEN_MODEL_NAMES],
            channelHints: [...REVERSE_VIDEO_DEFAULT_GEN_MODEL_CHANNEL_HINTS],
            capability: "video",
        });
        return target ? encodeChannelModel(target.channelId, target.modelName) : "";
    }, [effectiveConfig.channels]);

    /**
     * 「反推视频」三条命令的编排（节点 `CanvasReverseVideoNodeContent` → 这里）。
     *
     * 统一骨架：
     *  ① 建一个 AI 对话节点，把**接入的视频从左侧连进去** —— 模型能看到的视频输入只认连线，
     *     光在提示词里写一句链接对本地视频毫无意义（`sendChatMessage` 会把连线视频转成 video_url 或抽帧）。
     *  ② 这个对话节点上只勾**一个**技能（节点上切换的「视频反推-分镜提示词」或「SS视频反推」）：
     *     反推是一次性任务，多勾会把输出带偏。
     *  ③ 技能挑不到就**直接报错返回**，绝不静默换成「不带技能硬跑」——那样模型自由发挥，用户还以为反推过了。
     *  ④ 回复正文落成文本节点（内容三件套一起写：`content` / `prompt` / `composerContent`）。
     *  ⑤ 只有 03 才继续：文本节点 → 脚本生成器 → `handleOneClickVideo`（一键视频）。
     */
    const runVideoReverse = useCallback(
        async (
            input: {
                videoNodeId: string;
                mode: VideoReverseMode;
                requirement?: string;
                reverseNodeId?: string;
                scriptScheme?: string;
                shotsPerClip?: number;
                styleTemplateId?: string;
                skillId?: string;
                chatModel?: string;
                /** 02 / 03 自动接着跑哪三步（用户 2026-11-17，默认全勾；级联见 `cascadeReverseVideoStages`） */
                stages?: Partial<ReverseVideoStages> | null;
                /**
                 * 反推出剧本后是否再跑「小说转剧本」（与文本节点按钮同技能）。
                 * 显式带过来：弹窗刚勾完 metadata 可能还没落库。
                 */
                novelToScript?: boolean;
            },
            report: (stage: string) => void = () => undefined,
        ): Promise<VideoReverseResult> => {
            const videoNode = nodesRef.current.find((item) => item.id === input.videoNodeId);
            if (!videoNode || videoNode.type !== CanvasNodeType.Video || !videoNode.metadata?.content) {
                return { ok: false, error: "接入的视频节点已经不在了，请重新接入一次" };
            }
            /**
             * 反推节点上**除视频以外**连进来的参考图（图节点）—— 用户 2026-11-09 口径：
             * 「链接了参考图和视频再去执行 02/03 时，若参考图是产品，需要把该产品道具在一键视频时
             * 直接挂到具体的产品道具中」。这里只负责**收集**，是不是产品 / 挂哪一格由
             * `mountReferenceAssetsToScript` 在分镜表出来之后按名字判断。
             */
            const referenceAssets: ScriptAssetReference[] = [];
            if (input.reverseNodeId) {
                for (const connection of connectionsRef.current) {
                    if (connection.toNodeId !== input.reverseNodeId) continue;
                    const node = nodesRef.current.find((item) => item.id === connection.fromNodeId);
                    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) continue;
                    if (referenceAssets.some((item) => item.nodeId === node.id)) continue;
                    referenceAssets.push({ nodeId: node.id, title: node.title || "", prompt: node.metadata?.prompt || "" });
                }
            }
            /**
             * 节点窗口里选好的**目标视频参数**（风格 / 模型 / 总时长 / 比例 / 分辨率，用户 2026-11-09）。
             *
             * 读的是「反推节点自己」的 metadata（`input.reverseNodeId`）——它跟视频节点没关系，别拿错。
             * 节点不在（老画布 / 探针直接调函数）就给一份归一化后的默认值（秒数 30、其余跟随全局）。
             */
            const reverseNode = input.reverseNodeId ? nodesRef.current.find((item) => item.id === input.reverseNodeId) : undefined;
            const target = readReverseVideoTarget(reverseNode?.metadata);
            /**
             * 拼「视频反推」提示词只认 01 / 02 / 03（`buildVideoReversePrompt` 的类型刻意收窄，
             * 让「给 04 拼反推提示词」在编译期就写不出来）。04 由 `handleReverseVideoRun` 分流到
             * `runVideoReverseEpisodes`，根本不会走到这里；显式映射一次只是为了拿到窄类型。
             */
            const promptMode: VideoReversePromptMode = input.mode === 2 ? 2 : input.mode === 3 ? 3 : 1;
            /**
             * 02 / 03 自动接着跑哪三步（用户 2026-11-17 的三颗勾）。
             *
             * 取值优先 `input.stages`（弹窗里刚改完就点开始，metadata 可能还没落库），其次读节点上存的；
             * 两处都没有 → 全勾（升级前行为）。级联在这里再收一次口：即使调用方传了
             * 「不出分镜表但要生视频」这种组合，也会被压成「只出剧本」，绝不会铺出一堆空视频节点。
             * 01 不碰它（01 只反推，不建脚本节点）。
             */
            const stages = cascadeReverseVideoStages(input.stages ?? target.autoStages);
            /** 反推写进文本节点后，是否再跑「15秒-小说转剧本分镜」（默认开）。 */
            const novelToScript = input.novelToScript != null ? input.novelToScript === true : readReverseVideoNovelToScript(reverseNode?.metadata);
            /**
             * 反推技能（用户 2026-11-12 第 02 条：节点可切换「视频反推-分镜提示词」/「SS视频反推」）。
             *
             * 取值优先 `input.skillId`（UI 点按钮时显式带过来，避免 patch 还没落库就执行），
             * 否则读节点 metadata；两处都没有 → 默认「视频反推-分镜提示词」（= 升级前行为）。
             */
            const skillChoice = readReverseVideoSkill(input.skillId ? { reverseVideoSkill: input.skillId } : reverseNode?.metadata);
            const skill = pickVideoReverseSkill(listChatSkills(), skillChoice.hints);
            if (!skill) {
                return { ok: false, error: `技能库里没找到「${skillChoice.label}」：先在 AI 对话节点的技能列表里确认它已经装好（反推技能可在节点上切换）` };
            }

            /**
             * 反推（看片）用哪个文本模型：
             * 节点窗口可选，默认 `gemini-3.8-flash (toapis)`（`reverseVideoModel` memo）。
             *
             * 取值优先级：
             *  ① `input.chatModel`（UI 点按钮时显式带过来，metadata 还没提交时也生效）；
             *  ② 节点 metadata 的 `reverseVideoChatModel`（老节点没有 → 空串）；
             *  ③ 内置默认 `gemini-3.8-flash (toapis)`；
             *  ④ 该模型在画布上找不到时，才回落到偏好里的文本模型 —— 硬塞一个不存在的 model
             *     只会换来一次 400（与改造前同一条兜底）。
             *
             * ⚠️ 这里只决定**反推对话节点**用哪个模型；生视频模型是 `reverseVideoTarget.model`，
             * 两个键分开存，别互相覆盖。
             */
            const chatModel = (input.chatModel || "").trim() || readReverseVideoChatModel(reverseNode?.metadata) || reverseVideoModel || resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text");

            const videoUrl = videoNode.metadata.content;
            const gap = 120;
            /**
             * 落位（用户 2026-11-09）：「创建出来的窗口都堆在同一个点上」。
             *
             * 以前三件套按 `视频节点.right + 间距` 依次排 —— 锚点永远是这个视频节点，
             * 同一个视频跑两次，两条链的坐标一模一样，第二次就精确盖在第一次上；
             * 视频节点右侧本来就有别的窗口时，第一条链也就直接压上去了。
             * 现在统一走 `planRightwardChainSlots`：从视频节点右侧开始**往右找空地**，
             * 不压任何已有窗口、也不在原点附近打转。三个尺寸要一起算，所以 spec 先取好。
             */
            const chainSlots = planRightwardChainSlots({
                source: { position: videoNode.position, width: videoNode.width, height: videoNode.height },
                sizes: [NODE_DEFAULT_SIZE[CanvasNodeType.Chat], NODE_DEFAULT_SIZE[CanvasNodeType.Text], NODE_DEFAULT_SIZE[CanvasNodeType.Script]],
                occupied: collectCanvasOccupied(nodesRef.current),
                gap,
            });
            const [chatSlot, textSlot, scriptSlot] = chainSlots;
            /**
             * 一次落盘（state + nodesRef 同时写）。
             * ⚠️ 必须同步 `nodesRef`：`handleOneClickVideo` / `runScriptGeneration` 全都读 ref，
             * 只 `setNodes` 的话同一次点击里后续步骤根本看不到刚建的节点。
             */
            const pushNodes = (created: CanvasNodeData[], pairs: Array<{ fromNodeId: string; toNodeId: string }> = []) => {
                const nodesNext = [...nodesRef.current, ...created];
                const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
                const connectionsNext = [...connectionsRef.current, ...additions];
                nodesRef.current = nodesNext;
                connectionsRef.current = connectionsNext;
                setNodes(nodesNext);
                setConnections(connectionsNext);
                setSelectedNodeIds(new Set(created.map((node) => node.id)));
                setSelectedConnectionId(null);
            };

            // ① 对话节点（视频从左侧连入）
            report("创建 AI 对话节点…");
            const chatNode = createCanvasNode(
                CanvasNodeType.Chat,
                chatSlot,
                {
                    status: NODE_STATUS_IDLE,
                    messages: [],
                    chatTextEnabled: true,
                    chatImageEnabled: false,
                    // 反推模型：节点窗口里可选（默认 gemini-3.8-flash (toapis)，见上面 `chatModel` 的取值链）。
                    model: chatModel,
                    imageModel: resolveModelForCapability(effectiveConfig, effectiveConfig.imageModel, "image"),
                    chatSkillIds: [skill.id],
                },
            );
            /**
             * 视频必连：模型只看得到**连线传入**的内容。
             *
             * 02 / 03 再把连进反推节点的参考图**一起连进这个对话节点**（用户 2026-11-09 口径：
             * 「要求框里写 @图片1 当文案中的道具」）。为什么非连不可：`sendChatMessage` 认的
             * mention 是 `buildNodeMentionReferences`（= 连在**对话节点**上的资源，按连线顺序编号），
             * 只在文字里写 `@图片1` 而图没连上，模型拿到的是一个指不到任何图片的标签 ——
             * 而这里逐张 `push` 的顺序与 `referenceAssets`（= 反推节点上的连线顺序）一致，
             * `@图片1` 才对得上用户看到的第一张。
             *
             * 01 不连：01 是纯反推，没有 `@图片N` 可引用，多塞几张参考图只会干扰它对原视频的判断。
             */
            const chatPairs = resolveConnectionPairs(videoNode.id, chatNode.id, [...nodesRef.current, chatNode], "source");
            if (input.mode !== 1) {
                for (const asset of referenceAssets) {
                    const imageNode = nodesRef.current.find((item) => item.id === asset.nodeId);
                    if (!imageNode) continue;
                    chatPairs.push(...resolveConnectionPairs(imageNode.id, chatNode.id, [...nodesRef.current, chatNode], "source"));
                }
            }
            pushNodes([chatNode], chatPairs);

            // ② 把视频链接 + 要求发进对话，等它把反推结果说完
            report("把视频链接发进对话，反推中…");
            let body = (await sendChatMessage(chatNode.id, buildVideoReversePrompt({ videoUrl, mode: promptMode, requirement: input.requirement, targetSeconds: target.seconds, skillLabel: skill.name || skillChoice.label }), { text: true, image: false })).trim();
            /**
             * 语言兜底（用户 2026-11-09：「强化执行反推节点任务时，输出的文案文本内容必须为中文」）。
             *
             * 提示词里那条硬要求已经首尾各钉了一次，但用户装的技能包正文若是整篇英文（模板 + 示例 + 字段名），
             * 模型仍会照抄。所以这里做**确定性**收口：只有整篇明显不是中文时（`needsChineseRewrite`：
             * 汉字数 < 英文词数的一半，且英文词 ≥ 20）才多打一轮「只换语言、不动内容」的重写。
             * 重写失败 / 返回空就**沿用第一份** —— 绝不因为这一轮把已经跑通的任务判失败。
             */
            if (body && needsChineseRewrite(body)) {
                report("输出不是中文，正在让模型原样改写成中文…");
                const rewritten = (await sendChatMessage(chatNode.id, VIDEO_REVERSE_REWRITE_PROMPT, { text: true, image: false })).trim();
                if (rewritten) body = rewritten;
            }
            /**
             * 02 / 03 的**确定性清洗**（用户 2026-11-11 第 02 条：「总给我出一堆没用的注释内容，
             * 导致我想要的同类型剧本都生成不完」）。
             *
             * 提示词里已经把「只输出剧本正文」写了两遍，但模型仍会在开头寒暄、结尾加「注：…」，
             * 甚至把整段包进 ``` 代码块 —— 文本节点会原样显示，03 还要拿它喂脚本生成器。这里统一收口：
             * 只剥「整体代码块包裹 / 开头客套 / 结尾后记」三类，**绝不删正文**（判据见
             * `cleanVideoReverseScriptOutput`）。
             * ⚠️ **01 不清洗**：01 的输出就是分镜提示词表，「说明 / 注意」是它的正常内容。
             */
            if (body && input.mode !== 1) body = cleanVideoReverseScriptOutput(body);
            if (!body) {
                return {
                    ok: false,
                    error: `对话没有返回文本：检查文本模型是否已配置、技能「${skill.name || skillChoice.label}」是否可用（也可能被手动停止了）`,
                    chatNodeId: chatNode.id,
                };
            }

            // ③ 结果落文本节点
            report("把反推结果写进文本节点…");
            /**
             * 反推节点自己挂过「资产关联组」→ 这条链（文本 + 脚本生成器）**建出来就进同一个池子**
             * （用户 2026-11-20：「反推视频节点关联也能达到资产关联的效果」）。
             *
             * 必须建节点时就写：文本节点是独立建的（不连反推节点），
             * 光靠 `resolveScriptAssetGroupId()` 往上游找是找不到这台反推节点的。
             */
            const reverseGroupId = resolveScriptAssetGroupId(reverseNode, nodesRef.current, connectionsRef.current);
            const textNode = {
                ...createCanvasNode(
                    CanvasNodeType.Text,
                    textSlot,
                    {
                        content: body,
                        prompt: body,
                        composerContent: body,
                        promptSyncAt: Date.now(),
                        status: NODE_STATUS_SUCCESS,
                        fontSize: DEFAULT_CANVAS_FONT_SIZE,
                        ...(reverseGroupId ? { scriptAssetGroup: reverseGroupId } : {}),
                    },
                ),
                // 01 = 反推出来的分镜提示词表；02 = 复刻同款剧本；03 = 由反推结果另写的同类型新剧本。
                // 02 / 03 的差别**只在剧本内容**，节点标题分开写，用户一眼能看出这条链是复刻还是新故事。
                title: input.mode === 1 ? "反推分镜提示词" : input.mode === 2 ? "复刻同款剧本" : "同类型新剧本",
            };
            pushNodes([textNode]);

            /**
             * 可选中间步（用户 2026-12-05；落位 2026-12-05 改）：勾选「小说转剧本」→
             * 对刚写出的文本跑与按钮同款命令，**在小说转剧本的 AI 对话窗口右侧新建剧本文本**
             * （不再写回原反推文本 —— 否则后面脚本生成器仍落在原规划位，会压到对话窗口上）。
             * 不勾 = 跳过，正文原样进脚本生成器。
             */
            let scriptSourceText = textNode;
            if (novelToScript) {
                report(`小说转剧本（技能「${EPISODE_SPLIT_SKILL_LABEL}」）…`);
                const converted = await runNovelToScriptSkill({
                    scriptText: body,
                    anchorNode: textNode,
                    chatModel,
                    resultTitle: `${textNode.title} · 剧本`,
                    quiet: true,
                });
                if (!converted.ok) {
                    return {
                        ok: false,
                        error: `小说转剧本失败：${converted.error}（技能「${EPISODE_SPLIT_SKILL_LABEL}」是否已安装、文本模型是否可用）`,
                        chatNodeId: chatNode.id,
                        textNodeId: textNode.id,
                    };
                }
                body = converted.body;
                const createdText = nodesRef.current.find((item) => item.id === converted.textNodeId);
                if (createdText) {
                    // 反推资产关联组跟到新剧本节点，后续脚本生成器才能进同一个池子。
                    if (reverseGroupId && !createdText.metadata?.scriptAssetGroup) {
                        const withGroup = {
                            ...createdText,
                            metadata: { ...createdText.metadata, scriptAssetGroup: reverseGroupId },
                        };
                        nodesRef.current = nodesRef.current.map((item) => (item.id === withGroup.id ? withGroup : item));
                        setNodes(nodesRef.current);
                        scriptSourceText = withGroup;
                    } else {
                        scriptSourceText = createdText;
                    }
                }
            }

            /**
             * 01 到此为止；**02 与 03 的执行流程完全相同**（用户 2026-11-12 第 04 条：
             * 「02 跟 03 除了输出的剧本内容不一样，其他执行和约束完全一样」）。
             *
             * 所以判据是 `mode === 1` 才提前返回 —— 千万别再写回 `mode !== 3`，那会让 02 又退回
             * 「只出文案不铺链路」，与用户口径直接冲突（而且两处判据一改一漏，就会出现
             * 「02 建了脚本节点但不跑一键视频」这种半截状态）。
             */
            if (input.mode === 1) return { ok: true, chatNodeId: chatNode.id, textNodeId: scriptSourceText.id };

            // ④ 02 / 03：文本节点 → 脚本生成器（新节点，右接），然后一键视频
            report("创建脚本生成器节点并接上文案…");
            /**
             * 跑过「小说转剧本」后链路上多了对话 + 新文本，原先相对反推文本预留的 `scriptSlot`
             * 会压在那颗对话窗口上。这里以**实际接脚本的文本**为锚，再往右找空位落脚本生成器。
             */
            const [scriptPlace] = novelToScript
                ? planRightwardChainSlots({
                      source: { position: scriptSourceText.position, width: scriptSourceText.width, height: scriptSourceText.height },
                      sizes: [NODE_DEFAULT_SIZE[CanvasNodeType.Script]],
                      occupied: collectCanvasOccupied(nodesRef.current),
                      // 与小说转剧本对话/文本窗同样加大间距，避免脚本生成器再压回去。
                      gap: Math.max(gap, 200),
                  })
                : [scriptSlot];
            /**
             * 脚本节点**一建出来就带上目标参数**（用户 2026-11-09）：
             *  - `scriptTotalSeconds`：写剧本时按这个秒数规划镜数与台词量；
             *  - `scriptVideoModel` / `scriptVideoSize` / `scriptVideoQuality`：铺链路时写进每个视频节点；
             *  - `styleTemplateId`：脚本节点本来就有的风格字段，铺链路时同时落到关键帧图片和视频节点上；
             *  - `scriptImageSize` 也写同一个比例：关键帧必须和成片同画幅，否则视频模型要裁切。
             *
             * 比例 / 分辨率**恒写**（用户 2026-11-11 第 02 条：「比例默认 16:9，分辨率优先 720p」）：
             * 窗口里没选过时 `resolveReverseVideoSize / resolveReverseVideoQuality` 给的就是默认值，
             * 与窗口里显示的、设置摘要里写的是同一份 —— 三处不同步的话用户会以为改成默认没生效。
             * 模型仍只在用户**明确选过**时才写（`target.model` 空 = 动态跟随偏好里的视频模型，
             * 写死反而会让之后改偏好不再生效）。
             */
            /**
             * 「每几镜合一个视频」+ 风格：按反推节点生效值**恒写**进脚本节点。
             * 取 `input.*` 优先：开关刚点完 metadata 还没提交时也能生效。
             * 反推默认 4 镜 / 冷暖对比；脚本单独新建默认 3 镜 —— 这里不写就会被 NODE_SPECS 的 3 镜盖住。
             */
            const targetShotsPerClip = resolveReverseVideoShotsPerClip({
                shotsPerClip: input.shotsPerClip ?? target.shotsPerClip,
            });
            const targetStyleTemplateId = resolveReverseVideoStyleTemplateId({
                styleTemplateId: input.styleTemplateId ?? target.styleTemplateId,
            });
            const scriptTargetMeta: Partial<CanvasNodeData["metadata"]> = {
                styleTemplateId: targetStyleTemplateId,
                // 反推节点挂过资产关联组 → 脚本生成器一建出来就进同一个池子（同上，2026-11-20）。
                ...(reverseGroupId ? { scriptAssetGroup: reverseGroupId } : {}),
                /**
                 * **恒写**（用户 2026-11-11 第 02 条：「反推窗口设了时长，执行 03 要能同步到脚本生成器的分镜时长」）：
                 * 窗口里没改过 → 按默认 30 秒写进去。以前是「target.seconds 有值才写」，于是同一次
                 * 「设了 30 秒 → 03」在脚本节点上看到的是**空**（界面靠 resolve 补成 30），
                 * 一旦以后默认值改动，两边就会分叉。写死成解析后的有效值，脚本节点打开就看得见。
                 */
                scriptTotalSeconds: resolveScriptTotalSeconds({ scriptTotalSeconds: target.seconds }),
                scriptImageSize: resolveReverseVideoSize(target),
                // 视频模型 / 画幅 / 分辨率：AutoDL 默认三模型要把通用 `720` 归一成 `768p横`（连同 16:9），
                // 否则一键生视频第一段常直接被上游打回「参数错误」。
                ...(() => {
                    const genModel = String(target.model || "").trim() || reverseVideoGenModel;
                    const size = resolveReverseVideoSize(target);
                    const quality = resolveReverseVideoQuality(target);
                    const autodl = genModel && isAutodlH3ComfyVideoModel(genModel, "https://autodl.art");
                    return {
                        scriptVideoSize: size,
                        scriptVideoQuality: autodl
                            ? normalizeAutodlH3Resolution(quality || resolveAutodlH3VideoSettingDefaults(genModel).vquality || "", genModel, size)
                            : quality,
                        ...(genModel ? { scriptVideoModel: genModel } : {}),
                    };
                })(),
                // 反推节点里选了「MochiAni 生视频节点」→ 02/03 建脚本节点时记住引擎，铺链路时才知道建哪种窗口
                // （用户 2026-11-10 第 02 条：「同上，后续在脚本生成器执行生视频时，也铺的是该节点」）。
                ...(isMochianiVideoEngine(target.videoEngine) ? { scriptVideoEngine: MOCHIANI_VIDEO_ENGINE } : {}),
                scriptShotsPerClip: targetShotsPerClip,
                // 「转格式04提示词 / 人物站位」：跟反推节点窗口里的勾选一起搬过来。
                ...reverseVideoPromptFlagsPatch(reverseNode?.metadata),
            };
            /**
             * 🔴 执行方案必须**建节点时就写进去**（用户 2026-11-09 报障：「03 出来的视频运动提示词
             * 不是第四套那套八段格式」）。
             *
             * 手点新建的脚本节点靠组件挂载后的自动预填拿到方案；但 02/03 是**同一次点击里**先建节点、
             * 紧接着 `handleOneClickVideo` → `runScriptGeneration` —— React 还没提交渲染，组件还没挂载，
             * 生成就已经读到 `scriptScheme: undefined`（= 第一套内置提示词），第四套的
             * `video_motion_prompt` 八段硬约束（`STORY_SCRIPT_DIRECTOR_VIDEO_FORMAT`）压根没进 system / 任务书；
             * 等 effect 把方案补上时表已经按内置的括号链格式生成完了，铺链路又按第四套拼风格行 —— 两头对不上。
             *
             * 这里用与组件**同一个纯函数**（`buildScriptSchemeSeed`）算好整份补丁，建节点时一次落库，
             * 生成立刻就能读到。词库 / 技能库里取不到内容时它是 `null`，行为与改造前一致（停在第一套）。
             *
             * 用户在 02/03 弹窗里**点了第几套**（2026-11-10）时走 `explicit` 分支：不再跑默认判定，
             * 直接照那一套写方案 + 预填三段（第一套 = 只写方案、三段留空 = 内置提示词）。
             * 取值优先用本次调用的入参（弹窗刚改、metadata 还没提交时也生效），其次用节点上存的选择。
             */
            const chosenScheme = asScriptSchemeId(input.scriptScheme) ?? asScriptSchemeId(target.scriptScheme);
            const scriptSchemeSeed = buildScriptSchemeSeed({ scheme: chosenScheme || undefined, explicit: Boolean(chosenScheme), textPrompts: effectiveConfig.textPrompts, skills: chatSkillPacks }) || {};
            const scriptNode = createCanvasNode(CanvasNodeType.Script, scriptPlace, { status: NODE_STATUS_IDLE, scriptSource: "", scriptPrompt: "", scriptRows: [], ...scriptSchemeSeed, ...scriptTargetMeta });
            pushNodes([scriptNode], resolveConnectionPairs(scriptSourceText.id, scriptNode.id, [...nodesRef.current, scriptNode], "source"));
            stampReverseVideoLinkedScripts(input.reverseNodeId, [scriptNode.id]);

            /**
             * 启动文案要写出**这次真的会跑到哪一步**（用户 2026-11-17 的三颗勾）：
             * 全勾时是「生成分镜 → 一键生图 → 一键生视频（最长约 45 分钟）」；
             * 取消勾选后就不再承诺 45 分钟，用户能看到「只到分镜表」这类真实计划。
             */
            const stagePlan = describeReverseVideoStages(stages);
            const stageBudget = stages.video ? "，最长约 45 分钟" : "";
            const stageRefs = referenceAssets.length && stages.image ? `参考图 ${referenceAssets.length} 张会先按相近名挂到角色/场景/道具格（对不上再兜底男主女主或主道具主场景），` : "";
            report(`开始执行：${stagePlan}（${stageRefs}进度见脚本节点${stageBudget}）…`);
            await handleOneClickVideo(scriptNode.id, { referenceAssets, stages });
            return { ok: true, chatNodeId: chatNode.id, textNodeId: scriptSourceText.id, scriptNodeId: scriptNode.id };
        },
        [chatSkillPacks, effectiveConfig.imageModel, effectiveConfig.textModel, effectiveConfig.textPrompts, handleOneClickVideo, resolveModelForCapability, reverseVideoGenModel, reverseVideoModel, runNovelToScriptSkill, sendChatMessage, stampReverseVideoLinkedScripts],
    );

    /**
     * **04「剧集批量生成」**（用户 2026-11-17）：
     * 「在执行 04 的时候需要输入剧本到反推视频节点才可执行，执行时先调用技能中的
     *  15秒-小说转剧本分镜 技能进行拆分……按照我约束的 120 秒一集进行分集剧本，每拆出来一份
     *  120 秒的文本内容就是一集，就输出到一个文本节点，输出的多个文本节点依次向下进行排列，
     *  然后再根据勾选的内容再开始生成分镜、一键生图、一键生视频。需要注意的是在执行一键生图时
     *  同一批拆分出来的文本节点内容，他们的资产图需要共享……上一集正在生成该角色或者道具场景，
     *  要是下一集也用到了这个资产，那么下一集不要重新生成，直接挂上上一集正在生成的图片节点，
     *  等图齐了，然后再执行后续的一键视频任务」。
     *
     * 与 01 / 02 / 03 的根本差别：**输入不是视频，是一段文字剧本**（`metadata.reverseVideoScript`，
     * 可以直接手打 / 粘贴，也可以从连线接进来的文本节点写入）。
     * 整条链是「剧本 → AI 出连续正文（一次模型调用）→ **本地按每集时长切段** → N 个文本节点 + N 个脚本节点
     * → 逐集（分镜 → 生图 → **本集图齐就铺本集视频**）」。
     *
     * 🔴 2026-11-18 改口径（用户）：「等 AI 对话给到结果后，再自行按照时长进行输出为 1 个文本节点还是多个
     * 文本节点，再分别执行脚本生成器的相关内容」—— 切几集不再由模型决定（让它自己切必然忽长忽短），
     * 而是 `splitScriptByDuration()` 按字数换算秒数确定性切段。
     *
     * 🔴 三个不能想当然的点：
     *  ① **跨集共享靠「名字锁」**，不是复制 `scriptCellAssets`：每集镜号从 1 重排，照搬必然错位。
     *     每集建脚本节点时就写 `scriptAssetInheritAuto` + `scriptAssetInheritSource`（= 上一集），
     *     于是 `runScriptGeneration` 出表时会把「本集真的用到的资产名」的锁搬过来
     *     （`buildScriptAssetInheritPlan` 的 onlyNames 那一路）—— 同一张图，不是新生成一张。
     *     搬完之后再调 `handleInheritScriptAssets` 补**连线 + 分类**：锁让「不再重复生图」成立，
     *     连线 / 分类让铺链路按分类兜底时也看得见这些图（少一样就会「图生成了但视频里没连上」）。
     *  ② **拆段 / 分镜 / 生图三件事都并行，只有「缺内容」才等**（2026-11-18 第 6、7 轮改口径）：
     *     N 个文本 / 脚本节点一次建完 → **所有集的分镜表并行生**（各集互不依赖，谁也不等谁）；
     *     分镜表齐了 → **一次性把每一集的资产图登记 + 启动**（④-B-1，逐集「先沿用 → 再登记」，
     *     但**不 await 任何图**）→ 于是所有集在同时生图。
     *     🔴 这里最容易写错：以前是「逐集 `await handleOneClickVideo`」，它内部 `waitSettled` 要等本集每张图
     *     真落定才返回，第二集就得等第一集全部出完 —— 表现成「只有第一集在跑资产图」。去重**不靠**这个顺序：
     *     登记是同步的（图片节点 + 名字锁立刻进 `nodesRef`），第二集登记时读到的锁已经指向第一集那张
     *     **还在生成**的图 → 不再生、直接挂同一张（用户：「哪怕是生成中也先挂上，谁先生就用谁的」）。
     *  ③ **本集图齐就铺本集视频**（2026-11-18 第 4 轮改口径，用户：「相同资产不额外生图，本集图齐就铺本集视频」）：
     *     ④-B-2 逐集 `await handleOneClickVideo(..., { skipScript, prelaunchedImageIds })` —— 每集内部仍走那套
     *     35 分钟超时与换模型重试（不重写），**这一集的资产图落定后立刻铺这一集的视频链路并开生成**，
     *     不等全批出图。`prelaunchedImageIds` 是关键：图已经启动过，这一趟只等 + 重试，
     *     再调一遍登记只会因为锁全在而返回空（会被误判成「没图可生」→ 铺出空帧）。
     *     铺链路必须排在沿用之后：它拿「连进来的图」当资产池，共享图连线补完这里才连得上。
     *     ⚠️ 这样第 1 集不用等最后一集，但会出现「后面几集还在生图、前面几集已经开始出视频」，
     *     渠道并发是共享的 —— 如果某条渠道扛不住，调大 `EPISODE_ASSET_LAUNCH_GAP_MS` 或把 ④-B-2 挪成全批等。
     */
    const runVideoReverseEpisodes = useCallback(
        async (
            input: {
                reverseNodeId?: string;
                /** 04 的输入剧本（不传 = 读反推节点 metadata 上那份） */
                script?: string;
                /** 每集时长（秒）；不传 = 读节点 / 默认 120 */
                episodeSeconds?: number | string;
                /**
                 * 04 输入类型（用户 2026-11-24）：`"novel"` = 小说（按字数密度展开，默认）、
                 * `"script"` = 剧本（压 / 扩到每集秒数）。不传 = 读节点 metadata / 默认小说。
                 */
                sourceType?: string;
                /** 小说模式的每集字数；不传 = 读节点 metadata / 按每集秒数等比换算（120 秒 → 2500）。 */
                novelChars?: number | string;
                requirement?: string;
                scriptScheme?: string;
                shotsPerClip?: number;
                styleTemplateId?: string;
                chatModel?: string;
                stages?: Partial<ReverseVideoStages> | null;
            },
            report: (stage: string) => void = () => undefined,
        ): Promise<VideoReverseResult> => {
            const reverseNode = input.reverseNodeId ? nodesRef.current.find((item) => item.id === input.reverseNodeId) : undefined;
            const target = readReverseVideoTarget(reverseNode?.metadata);
            const stages = cascadeReverseVideoStages(input.stages ?? target.autoStages);
            /** 剧本：弹窗里刚粘贴的那份优先（metadata 可能还没提交），其次节点上存的。 */
            const scriptText = String((input.script !== undefined ? input.script : readReverseVideoScript(reverseNode?.metadata)) || "").trim();
            if (!scriptText) {
                return { ok: false, error: "04 需要先把剧本填进反推视频节点（节点上的「04 · 剧集剧本」输入框），没有剧本就没有可拆的内容" };
            }
            const seconds = resolveEpisodeSeconds(input.episodeSeconds ?? readReverseVideoEpisodeSeconds(reverseNode?.metadata));
            /**
             * 输入类型与小说字数（用户 2026-11-24）：弹窗里刚选的优先，其次节点 metadata，
             * 最后默认（小说 / 按每集秒数等比换算的字数）。
             */
            const sourceType = resolveEpisodeSourceType(input.sourceType ?? target.episodeSourceType);
            const novelChars = resolveEpisodeNovelChars(input.novelChars ?? target.episodeNovelChars, seconds);
            /** 拆集技能：04 固定用「15秒-小说转剧本分镜」，与 01 / 02 / 03 那个可切换的反推技能是两回事。 */
            const splitSkill = pickVideoReverseSkill(listChatSkills(), EPISODE_SPLIT_SKILL_HINTS);
            if (!splitSkill) {
                return { ok: false, error: `技能库里没找到「${EPISODE_SPLIT_SKILL_LABEL}」：先在 AI 对话节点的技能列表里确认它已经装好（04 靠它把剧本拆成多集）` };
            }
            /** 拆集 / 出分镜用哪个文本模型：与 01 / 02 / 03 同一条取值链（入参 → 节点 → 内置默认 → 偏好）。 */
            const chatModel = (input.chatModel || "").trim() || readReverseVideoChatModel(reverseNode?.metadata) || reverseVideoModel || resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text");

            const gap = 120;
            const chatSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Chat];
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const scriptSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Script];
            const anchor = reverseNode ? { position: reverseNode.position, width: reverseNode.width, height: reverseNode.height } : { position: { x: 0, y: 0 }, width: chatSpec.width, height: chatSpec.height };
            const [chatSlot] = planRightwardChainSlots({ source: anchor, sizes: [chatSpec], occupied: collectCanvasOccupied(nodesRef.current), gap });

            /** 一次落盘（state + nodesRef 同时写）：紧接着的 `handleOneClickVideo` / `runScriptGeneration` 读的全是 ref。 */
            const pushNodes = (created: CanvasNodeData[], pairs: Array<{ fromNodeId: string; toNodeId: string }> = []) => {
                const nodesNext = [...nodesRef.current, ...created];
                const existing = new Set(connectionsRef.current.map((conn) => `${conn.fromNodeId}->${conn.toNodeId}`));
                const additions = pairs.filter((pair) => !existing.has(`${pair.fromNodeId}->${pair.toNodeId}`)).map((pair) => ({ id: nanoid(), ...pair }));
                const connectionsNext = [...connectionsRef.current, ...additions];
                nodesRef.current = nodesNext;
                connectionsRef.current = connectionsNext;
                setNodes(nodesNext);
                setConnections(connectionsNext);
                setSelectedNodeIds(new Set(created.map((node) => node.id)));
                setSelectedConnectionId(null);
            };

            // ① 拆集用的对话节点（不连视频：04 的输入是下面这段文字）
            report(`创建拆集对话节点（技能「${splitSkill.name || EPISODE_SPLIT_SKILL_LABEL}」，${sourceType === "novel" ? `小说：每 ${novelChars} 字 = ${seconds} 秒一集` : `剧本：整份压 / 扩成 ${seconds} 秒`}）…`);
            const chatNode = createCanvasNode(CanvasNodeType.Chat, chatSlot, {
                status: NODE_STATUS_IDLE,
                messages: [],
                chatTextEnabled: true,
                chatImageEnabled: false,
                model: chatModel,
                imageModel: resolveModelForCapability(effectiveConfig, effectiveConfig.imageModel, "image"),
                chatSkillIds: [splitSkill.id],
            });
            pushNodes([chatNode]);

            // ② 让 AI 先出**完整剧本正文**（按技能改写成分场剧本）；切几集由下一次调用本地算
            report(`AI 改写剧本中（技能「${splitSkill.name || EPISODE_SPLIT_SKILL_LABEL}」）…`);
            let body = (
                await sendChatMessage(
                    chatNode.id,
                    buildEpisodeSplitPrompt({
                        script: scriptText,
                        episodeSeconds: seconds,
                        requirement: input.requirement,
                        skillLabel: splitSkill.name || EPISODE_SPLIT_SKILL_LABEL,
                        languageRule: VIDEO_REVERSE_LANGUAGE_RULE,
                        sourceType,
                        novelChars,
                    }),
                    { text: true, image: false },
                )
            ).trim();
            // 语言兜底与 01 / 02 / 03 同一套判据（整篇明显不是中文才多打一轮「只换语言」）。
            if (body && needsChineseRewrite(body)) {
                report("剧本不是中文，正在让模型原样改写成中文…");
                const rewritten = (await sendChatMessage(chatNode.id, VIDEO_REVERSE_REWRITE_PROMPT, { text: true, image: false })).trim();
                if (rewritten) body = rewritten;
            }
            /**
             * 🔴 用户 2026-11-18：「等 AI 对话给到结果后，再**自行**按照时长输出为 1 个文本节点还是多个文本节点」。
             * 所以这里**不等模型自己分集**：`splitScriptByDuration` 按「字数 / 每秒 4.5 字」确定性切段 ——
             * 模型数不准字数，让它自己切必然忽长忽短（第一集 30 秒、第二集 3 分钟）。
             * 模型若还是吐了 JSON（老口径 / 擅自照旧格式），`extractScriptText` 会先把各集正文拼回一份再切。
             */
            report(`按每集 ${seconds} 秒（${segmentsPerEpisode(seconds)} 个片段）切分正文…`);
            const drafts = splitScriptByDuration(body, seconds);
            if (!drafts.length) {
                return {
                    ok: false,
                    error: `对话没有返回可用的剧本正文：检查技能「${splitSkill.name || EPISODE_SPLIT_SKILL_LABEL}」是否可用、文本模型是否已配置（也可能被手动停止了）`,
                    chatNodeId: chatNode.id,
                };
            }
            /**
             * 片段数 / 总时长走「段落口径」：有 `【片段编号】` 就数段（每段读 `【片段时长】`），
             * 没有标记（技能没按格式输出）才退回字数估算 —— 两种口径的进度提示别混着报。
             */
            const segments = splitScriptSegments(body);
            const estimatedSeconds = segments.length ? Math.round(segments.reduce((sum, segment) => sum + segment.seconds, 0)) : Math.round(estimateScriptSeconds(body));
            const segmentHint = segments.length ? `${segments.length} 个片段（每段 ${EPISODE_SEGMENT_SECONDS} 秒，合计约 ${estimatedSeconds} 秒）` : `约 ${estimatedSeconds} 秒（没按片段格式输出，按字数估）`;

            // ③ 一集一个文本节点（**纵向**排开），右边跟一个脚本生成器
            report(`正文 ${segmentHint} → 按每集 ${seconds} 秒（${segmentsPerEpisode(seconds)} 段）切出 ${drafts.length} 集，创建文本 / 脚本节点…`);
            const chatLeft = chatSlot.x - chatSpec.width / 2;
            const chatTop = chatSlot.y - chatSpec.height / 2;
            /**
             * 🔴 落位按「一集一条横带」排（用户 2026-11-18 第 9 轮：「一次出 3、5 集全挤到一起，
             * 生出的图也全是乱放的」）。
             *
             * 关键差别只有三处，其他系数与 `handleBuildScriptPipeline` 逐字同源：
             *  ① `gapY` 从 36 变成 `EPISODE_BAND_GAP_Y`（60，2026-11-21 起：240 → 120 → 60，两次减半）—— 集间距不再是「文本节点高 + 36」；
             *  ② `band` 分支按**链路真实高度**给每集预留纵向空间；
             *  ③ 整条带只做一次 `findColumnX` → 全批 `baseX` 相同，铺链路时不再逐节点找空地。
             *
             * 🔴 这是**第一趟（预估）**：此刻分镜表还没出，只能按「每集秒数 → 镜数」估。
             * 表出来之后还有第二趟（④-A 之后）按**真实行数**重排 —— 用户 2026-11-18 第 10 轮
             * 「拆出来的分集内容相隔太远」就是估高了：90 秒按 24 镜 + 2 行冗余共 8040px 一条带，
             * 而实际表只有 8 行（2496px），中间那 5000 多像素全是白的。
             */
            const originX = chatLeft + chatSpec.width + gap;
            const originY = chatTop;
            /**
             * 链路「一行」的真实高度 = `max(文本 240, 镜头图高, 视频节点高)`，与
             * `handleBuildScriptPipeline` 的 `rowHeight` 同源。9:16 之类竖画幅的镜头图比 240 高得多，
             * 这里按 240 算会把 band 压低、后一集直接压进前一集的链路里 —— 所以必须一起算进来。
             */
            const episodeImageSpec =
                nodeSizeFromRatio(
                    resolveStoryScriptImageSize(resolveReverseVideoSize(target)),
                    NODE_DEFAULT_SIZE[CanvasNodeType.Image].width,
                    NODE_DEFAULT_SIZE[CanvasNodeType.Image].height,
                ) || NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const episodeVideoSpec = NODE_DEFAULT_SIZE[isMochianiVideoEngine(target.videoEngine) ? CanvasNodeType.Mochiani : CanvasNodeType.Video];
            const laneRow = {
                height: Math.max(EPISODE_LANE_ROW_HEIGHT, episodeImageSpec.height, episodeVideoSpec.height),
                gapY: EPISODE_LANE_ROW_GAP_Y,
            };
            /** 每集的**实际**秒数（尾集不够满 → 就按实际段落数算，见 `EpisodeDraft.seconds`）。 */
            const draftSeconds = drafts.map((draft) => resolveEpisodeDraftSeconds(draft, seconds));
            /**
             * 🔴 首趟只按预估链路高度的 **1/12** 预留（用户 2026-11-19 20:37：
             * 「拆不同集数文本的时候，这两个间隔也太大了，缩小 3 分之 2」；2026-11-20 20:05 再要一刀
             * 1/3 → 1/6；2026-11-21 23:19：「拆出来的不同集数的脚本生成器，间隔太远了，缩小至少一半」
             * → 1/6 → 1/12，带间距也 120 → 60）。
             *
             * 这一刻分镜表还没出、一张图也没铺，按 90 秒 = 24 镜 + 2 行冗余整条预留 8040px，
             * 用户看到的就是两个文本节点之间一大片纯空白。表出来后第二趟会按真实镜数重排，
             * 而且「没勾生图 / 生视频」时第二趟还会进一步压到 1 行 —— 所以这里留 1/12 足够。
             */
            const estimatedRows = draftSeconds.map((value) =>
                Math.max(1, Math.round((resolveStoryScriptShotCount(value) + EPISODE_BAND_ROW_SLACK) * EPISODE_BAND_ESTIMATE_RATIO)),
            );
            const slots = planEpisodeStackSlots({
                origin: { x: originX, y: originY },
                count: drafts.length,
                text: textSpec,
                script: scriptSpec,
                occupied: collectCanvasOccupied(nodesRef.current),
                gapX: gap,
                gapY: EPISODE_BAND_GAP_Y,
                band: { rowsPerEpisode: estimatedRows, row: laneRow },
            });
            const chosenScheme = asScriptSchemeId(input.scriptScheme) ?? asScriptSchemeId(target.scriptScheme);
            const scriptSchemeSeed = buildScriptSchemeSeed({ scheme: chosenScheme || undefined, explicit: Boolean(chosenScheme), textPrompts: effectiveConfig.textPrompts, skills: chatSkillPacks }) || {};
            /**
             * 04 跟反推节点的生效档走：显式点了 2 / 3 / 4 就用那颗，没写过 → 默认 4。
             * 风格同理：没选过 → 默认冷暖对比。两者都必须写进每集脚本节点，不能靠脚本自己的 3 镜 / NODE_SPECS 兜底。
             */
            const episodeShotsPerClip = resolveReverseVideoShotsPerClip({
                shotsPerClip: input.shotsPerClip ?? target.shotsPerClip,
            });
            const episodeStyleTemplateId = resolveReverseVideoStyleTemplateId({
                styleTemplateId: input.styleTemplateId ?? target.styleTemplateId,
            });
            /**
             * 同一批拆出来的集写**同一个资产关联组 id**（用户 2026-11-18 第 01 / 02 条）：
             * 于是「谁先生成了这个角色，别人手点一键生图时就直接挂那一张」，
             * 不用先跑一遍 04 的生图阶段、也不用再手动点「资产关联」。
             *
             * 🔴 2026-11-20 改：id 不再每次都现生成 —— **反推节点自己挂过组就沿用它**。
             * 用户口径：「如果我已经做了一集的内容，我想要继续做下一集制作……在脚本生成器去执行周期有点偏后了，
             * 我可能会批量跑」。于是同一台反推节点上第二次跑 04，新拆的集自动落进**上一批那个池子**，
             * 上一集已经生成过的角色 / 场景 / 道具直接挂图，不再重复扣费。
             *
             * 反推节点自己还没挂组时：把这次新生成的 id **写回反推节点**再做后续 ——
             * 载体就靠这一份字段跨批次传递，不写回去下一轮又会是全新的组。
             */
            const inheritedGroupId = resolveScriptAssetGroupId(reverseNode, nodesRef.current, connectionsRef.current);
            const episodeGroupId = inheritedGroupId || nanoid();
            if (reverseNode && !scriptAssetGroupIdOf(reverseNode.metadata)) {
                const stampGroup = (item: CanvasNodeData): CanvasNodeData =>
                    item.id === reverseNode.id ? { ...item, metadata: { ...item.metadata, scriptAssetGroup: episodeGroupId } } : item;
                // 与其它 metadata 写入同一口径：ref 先写（后面读的全是 ref），再函数式 setState。
                nodesRef.current = nodesRef.current.map(stampGroup);
                setNodes((prev) => prev.map(stampGroup));
            }
            /**
             * 这个池子里**上一批**的最后一个脚本生成器：本批第一集的「自动沿用来源」。
             *
             * 04 原本只给「本批第 2 集起」记来源（= 本批上一集）；跨批次续做时第一集没有来源，
             * 出表那一刻就不会去搬上一批的名字锁 → 用户看到「第二集又在重新生图」。
             * 这里补上「上一批的最后一集」，与 `scriptAssetGroup` 双保险：一个在**出表**时搬，一个在**点生图**时搬。
             */
            const previousGroupScriptId = ((): string => {
                const grouped = nodesRef.current.filter(
                    (item) => item.type === CanvasNodeType.Script && resolveScriptAssetGroupId(item, nodesRef.current, connectionsRef.current) === episodeGroupId,
                );
                return sortScriptAssetGroupNodes(grouped).slice(-1)[0]?.id || "";
            })();
            if (inheritedGroupId) {
                report(
                    previousGroupScriptId
                        ? "沿用同一个资产池：上一批已生成的角色 / 场景 / 道具会直接挂图，不再重复生图…"
                        : "沿用同一个资产池：组内已有同名资产会直接挂图，不再重复生图…",
                );
            }
            /**
             * 每集脚本节点的出片参数 = 02 / 03 那套，只有「成片总时长」换成**这一集自己的时长**：
             * 标准集就是 90 / 120 秒，尾集只有 3 段时是 45 秒 —— 于是分镜表也按 45 秒规划 ~12 镜，
             * 不会拿 24 镜去套 45 秒的内容（用户 2026-11-18 第 10 轮 01 条）。
             */
            const episodePromptFlags = reverseVideoPromptFlagsPatch(reverseNode?.metadata);
            const episodeMetaOf = (ownSeconds: number): Partial<CanvasNodeData["metadata"]> => ({
                styleTemplateId: episodeStyleTemplateId,
                scriptTotalSeconds: ownSeconds,
                scriptImageSize: resolveReverseVideoSize(target),
                scriptAssetGroup: episodeGroupId,
                ...(() => {
                    const genModel = String(target.model || "").trim() || reverseVideoGenModel;
                    const size = resolveReverseVideoSize(target);
                    const quality = resolveReverseVideoQuality(target);
                    const autodl = genModel && isAutodlH3ComfyVideoModel(genModel, "https://autodl.art");
                    return {
                        scriptVideoSize: size,
                        scriptVideoQuality: autodl
                            ? normalizeAutodlH3Resolution(quality || resolveAutodlH3VideoSettingDefaults(genModel).vquality || "", genModel, size)
                            : quality,
                        ...(genModel ? { scriptVideoModel: genModel } : {}),
                    };
                })(),
                ...(isMochianiVideoEngine(target.videoEngine) ? { scriptVideoEngine: MOCHIANI_VIDEO_ENGINE } : {}),
                scriptShotsPerClip: episodeShotsPerClip,
                // 「转格式04提示词 / 人物站位」：跟反推节点窗口里的勾选一起搬过来。
                ...episodePromptFlags,
                /**
                 * 默认 / 选了 4 镜时，把「视频分段」档位也钉成每 4 镜：
                 * 铺链路读的两条路（镜数开关、分段档位）于是都指向 4 —— 这样**手动**点这一集的
                 * 「一键视频」也不会掉回单镜（那条路不传 `mergeEvery`，`resolveScriptPipelineMergeEvery`
                 * 在「显式关闭」时会把决定权交回档位）。
                 */
                ...(episodeShotsPerClip === SCRIPT_VIDEO_CHAIN_SHOTS_PER_CLIP ? { scriptMergeMode: "4" as const } : {}),
            });
            const textNodes: CanvasNodeData[] = [];
            const scriptNodes: CanvasNodeData[] = [];
            const pairs: Array<{ fromNodeId: string; toNodeId: string }> = [];
            drafts.forEach((draft, index) => {
                const slot = slots[index];
                if (!slot) return;
                const textNode = {
                    ...createCanvasNode(CanvasNodeType.Text, slot.text, {
                        content: draft.script,
                        prompt: draft.script,
                        composerContent: draft.script,
                        promptSyncAt: Date.now(),
                        status: NODE_STATUS_SUCCESS,
                        fontSize: DEFAULT_CANVAS_FONT_SIZE,
                        /**
                         * 文本节点也带上组 id（用户 2026-11-20）：它才是「这一集的载体」——
                         * 用户之后在这条文本上手动点一键视频 / 一键生图，新建的脚本生成器
                         * 靠上游找到这个组，仍然与上一集共用同一批资产图。
                         */
                        scriptAssetGroup: episodeGroupId,
                    }),
                    title: draft.title,
                };
                const scriptNode = {
                    ...createCanvasNode(CanvasNodeType.Script, slot.script, {
                        status: NODE_STATUS_IDLE,
                        scriptSource: draft.script,
                        scriptPrompt: "",
                        scriptRows: [],
                        ...scriptSchemeSeed,
                        ...episodeMetaOf(draftSeconds[index] ?? seconds),
                        /**
                         * 跨集沿用（🔴 见函数头 ①）：第 2 集起把「上一集」记成本集来源，
                         * `runScriptGeneration` 出表时会自动把**本集用到的**资产名锁搬过来 →
                         * `handleDirectGenerateScriptAssets` 因此跳过这些名字，不再重复生图。
                         *
                         * 本批第一集没有「本批上一集」，但有**上一批的最后一集**时也记上
                         * （用户 2026-11-20：「我已经做了一集，继续做下一集」）。
                         */
                        ...(index > 0 && scriptNodes[index - 1]
                            ? { scriptAssetInheritAuto: true, scriptAssetInheritSource: scriptNodes[index - 1].id }
                            : previousGroupScriptId
                              ? { scriptAssetInheritAuto: true, scriptAssetInheritSource: previousGroupScriptId }
                              : {}),
                    }),
                    title: `${draft.title} · 分镜脚本`,
                };
                textNodes.push(textNode);
                scriptNodes.push(scriptNode);
                pairs.push({ fromNodeId: textNode.id, toNodeId: scriptNode.id });
            });
            pushNodes([...textNodes, ...scriptNodes], pairs);
            stampReverseVideoLinkedScripts(
                input.reverseNodeId,
                scriptNodes.map((item) => item.id),
            );
            if (!textNodes.length) {
                return { ok: false, error: "拆集结果为空：没有可建的文本节点", chatNodeId: chatNode.id };
            }
            /**
             * 把每集的 band 登记下来（`handleBuildScriptPipeline` 与「每集成组」都靠它）。
             * `baseX` 全批相同 → 后续每集铺出来的文本 / 图片 / 视频 / 合并四列都落在同一组列线上，
             * 不会再出现「第二集被推到右边 1244px」的阶梯。
             */
            slots.forEach((slot, index) => {
                const scriptNode = scriptNodes[index];
                if (!scriptNode || !slot.band) return;
                episodeBandsRef.current.set(scriptNode.id, {
                    ...slot.band,
                    textId: textNodes[index]?.id,
                    label: drafts[index]?.title,
                });
            });

            const firstText = textNodes[0];
            /** 三颗勾「生成分镜」没勾：拆集 + 建节点已做完，后面三步一步都不跑。 */
            if (!stages.script) {
                report(`已拆成 ${describeEpisodeSplit(drafts, seconds)}；三步都没勾生成，节点已建好，可随时在各集脚本节点上手动跑`);
                return { ok: true, chatNodeId: chatNode.id, textNodeId: firstText.id, scriptNodeId: scriptNodes[0]?.id };
            }

            /**
             * ④-A **每一集的分镜表并行生**（用户 2026-11-18：拆段 / 分镜不许互相等）。
             *
             * 这里是整条 04 里唯一能真正并行的一步：每集的输入只是它自己那个文本节点，
             * 出表既不依赖上一集、也不依赖任何图 —— 所以 `Promise.all` 一起打，
             * 谁先回来谁先落库（`runScriptGeneration` 的写回是「同步改 ref + 函数式 setState」，
             * 不同节点互不覆盖）。
             *
             * 勾了「生成分镜」才跑；没勾的话 `stages` 已在级联里把后面两步压成 false。
             */
            if (stages.script && scriptNodes.length > 1) {
                report(`${scriptNodes.length} 集同时生成分镜表（并行，谁也不等谁）…`);
                await Promise.all(
                    scriptNodes.map((node) => handleOneClickVideo(node.id, { stages: { script: true, image: false, video: false }, quiet: true })),
                );
                /** 并行阶段有集挂了：照样把**其它集**的表跑完（已经在同一批里），但不再往下生图 / 铺视频。 */
                const stuck = scriptNodes
                    .map((node, index) => ({ label: drafts[index]?.title || `第 ${index + 1} 集`, state: oneClickVideoRunsRef.current[node.id] }))
                    .filter((item) => item.state?.status === "paused");
                if (stuck.length) {
                    return {
                        ok: false,
                        chatNodeId: chatNode.id,
                        textNodeId: firstText.id,
                        scriptNodeId: scriptNodes[0]?.id,
                        error: `${stuck.map((item) => `${item.label}：${item.state?.message || "见该集脚本节点上的提示"}`).join("；")}（缺分镜表的集不会继续生图 / 铺视频，修好后可单独跑那一集）`,
                    };
                }
            } else if (stages.script) {
                // 只有一集：并行没有意义，直接走原来那条（顺带把「单集也走一遍」的路径留作回归基准）。
                await handleOneClickVideo(scriptNodes[0].id, { stages: { script: true, image: false, video: false } });
                const state = oneClickVideoRunsRef.current[scriptNodes[0].id];
                if (state?.status === "paused") {
                    return {
                        ok: false,
                        chatNodeId: chatNode.id,
                        textNodeId: firstText.id,
                        scriptNodeId: scriptNodes[0]?.id,
                        error: `${drafts[0]?.title || "第 1 集"} 已暂停：${state.message || "见该集脚本节点上的提示"}（修好后可单独跑那一集）`,
                    };
                }
            }

            /**
             * ④-A.5 **按真实镜数把这一批集重新落一次位**（用户 2026-11-18 第 10 轮 02 条：
             * 「拆出来的分集内容，相隔太远了」）。
             *
             * 第一趟（建节点时）只能按 `resolveStoryScriptShotCount(每集秒数)` 估：90 秒按 24 镜 + 2 行冗余，
             * 一条带 8040px；而模型实际给的表往往只有 6～10 行（2496px 以内），
             * 中间空出来的 5000 多像素就是用户截图里那片白。
             *
             * 表已经出完了，镜数就是**确定值**（`metadata.scriptRows.length`），所以这里重算一遍 band：
             *  · 只改 `position.y`（x / 列线 / baseX 一个字节都不动）—— 横向不会有任何抖动；
             *  · 🔴 只有「一键生视频」勾了才按 `真实行数 + 1 行`（多留一行防「重出一遍表多一两镜」
             *    把下一集顶到）预留整条链路 —— 链路（文本 → 图 → 视频那几列）**只会在视频阶段铺**
             *    （`handleBuildScriptPipeline` 只在 `stages.video` 分支里调）；
             *  · 只拆段 / 只出分镜 / **只生图**都压到 1 行 —— 这些组合链路永远不会出现，
             *    按镜数留空就是两集之间几千像素的纯空白。用户 2026-11-21 23:39 报的就是这个：
             *    「执行生成分镜的时候间隔合适，执行一键生图时又被自动撑得非常大」——
             *    生图阶段只往脚本节点**左侧**铺资产图（横向，不占纵向链路高度），预留的那条
             *    链路高度从头到尾都是空的。压回 1 行后，一键生图时的集间距与分镜时完全一致。
             *  · 这条分支必须排在**铺链路之前**：那时画布上只有文本 + 脚本两种节点，
             *    移动它们不会踩到任何已铺出来的图 / 视频；铺完之后再挪就会把链路留在原地。
             */
            const actualRows = scriptNodes.map((node) => {
                const live = nodesRef.current.find((item) => item.id === node.id);
                const rows = live?.metadata?.scriptRows;
                return Array.isArray(rows) ? rows.length : 0;
            });
            if (actualRows.some((rows) => rows > 0)) {
                /**
                 * 🔴 只有「真要铺链路」（= 勾了一键生视频）才按真实镜数（+1 行冗余）预留整条链路；
                 * 只拆段、只出分镜、只生图时链路永远不会出现（链路在视频阶段才铺），再按镜数留空
                 * 就变成两集之间几千像素的纯空白 —— 一键生图那批压到 1 行，与分镜时间距一致。
                 */
                const reserveRows = stages.video ? (rows: number) => Math.max(1, rows) + 1 : () => EPISODE_BAND_COMPACT_ROWS;
                const selfIds = [...textNodes.map((node) => node.id), ...scriptNodes.map((node) => node.id)];
                const relaid = planEpisodeStackSlots({
                    origin: { x: originX, y: originY },
                    count: scriptNodes.length,
                    text: textSpec,
                    script: scriptSpec,
                    // 本批节点从占位里剔掉：它们就是要被挪动的对象，留着会把自己当成障碍物往右推。
                    occupied: collectCanvasOccupied(nodesRef.current, selfIds),
                    gapX: gap,
                    gapY: EPISODE_BAND_GAP_Y,
                    band: { rowsPerEpisode: actualRows.map(reserveRows), row: laneRow },
                });
                if (relaid.length === scriptNodes.length) {
                    /** 节点 id → 新的 band 顶边（`position` 是左上角，直接就是 band 顶）。 */
                    const nextTop = new Map<string, number>();
                    relaid.forEach((slot, index) => {
                        const band = slot.band;
                        const scriptNode = scriptNodes[index];
                        if (!band || !scriptNode) return;
                        const textNode = textNodes[index];
                        if (textNode) nextTop.set(textNode.id, band.top);
                        nextTop.set(scriptNode.id, band.top);
                        /**
                         * band 就地更新：`baseX` 沿用第一趟那个（列线锁死），只换纵向区间。
                         * `textId` / `label` 是组框要用的，必须一起保住 —— 覆盖成新对象会丢集名。
                         */
                        const prev = episodeBandsRef.current.get(scriptNode.id);
                        episodeBandsRef.current.set(scriptNode.id, {
                            baseX: prev?.baseX ?? band.baseX,
                            top: band.top,
                            height: band.height,
                            textId: prev?.textId ?? textNode?.id,
                            label: prev?.label ?? drafts[index]?.title,
                        });
                    });
                    const moved = nodesRef.current.map((node) => {
                        const top = nextTop.get(node.id);
                        if (top === undefined || Math.abs(node.position.y - top) < 0.5) return node;
                        return { ...node, position: { ...node.position, y: top } };
                    });
                    nodesRef.current = moved;
                    setNodes(moved);
                    report(`${scriptNodes.length} 集按真实镜数压缩排布（不再按满 ${seconds} 秒预留）…`);
                }
            }

            /**
             * ④-B-1 **一次性登记 + 启动所有集的资产图**（用户 2026-11-18 第 7 轮口径：
             * 「他们共用资产图池，有相同的名字就不生成，使用已经生成的资产图挂载分镜表里，
             *  哪怕是这个资产图还是生成中也先挂上，就是说谁先生就用谁的挂载上」）。
             *
             * 为什么不能像以前那样「逐集 await 生图」：`handleOneClickVideo` 内部要
             * `waitSettled(imageIds)` 等**本集每张图真的落定**才返回，于是第二集必须等第一集的图全部出完才开始
             * 登记 → 用户看到的现象就是「只有第一集在跑资产图，别的集一张都不生」。
             *
             * 拆成两趟之后，去重照样成立：
             *  · 逐集「先沿用 → 再登记」，而登记（`handleDirectGenerateScriptAssets`）是**同步**的：
             *    建图片节点 + 写名字锁立刻落进 `nodesRef`，节点 `status` 还是 idle 也算「活着」
             *    （`filterScriptAssetItemsLockedByName` 的 alive 判据只看节点在不在，不看出没出图）。
             *    所以第二集读到的锁直接指向第一集那张**还在生成**的图 → 不再生，`mountScriptAssetToCells`
             *    把同一张挂进本集格子 = 「生成中也先挂上」。
             *  · 这一趟**不 await 任何图**，N 集的生成几乎同时在跑（只按 `EPISODE_ASSET_LAUNCH_GAP_MS`
             *    错开半秒，免得八集同一瞬间把渠道打满）。
             */
            const launchedByScript = new Map<string, string[]>();
            if (stages.image) {
                report(`${scriptNodes.length} 集一起生成本集资产图（同名资产只生一张，其余集直接挂同一张，含还在生成中的）…`);
                for (let index = 0; index < scriptNodes.length; index += 1) {
                    const scriptNode = scriptNodes[index];
                    /**
                     * 🔴 沿用必须排在**本集登记之前**：名字锁来自上一集「已经建出来的图片节点」，
                     * 先搬锁 → 本集登记时同名资产直接跳过；顺序反了就等于没沿用（会多生一张同名图）。
                     */
                    if (index > 0) {
                        const previous = scriptNodes[index - 1];
                        if (previous) handleInheritScriptAssets(scriptNode.id, { sourceId: previous.id, options: { assets: true, locks: true, columns: true, output: false }, auto: true, silent: true });
                        await new Promise((resolve) => setTimeout(resolve, EPISODE_ASSET_LAUNCH_GAP_MS));
                    }
                    /**
                     * 只登记 + fire，不等结果：所有集跑完这一圈时，图**已经全在画布上生成中**了。
                     * 同名资产由名字锁挡住（`inheritSharedScriptAssets` / `handleInheritScriptAssets` 两路并锁）。
                     */
                    const launched = handleDirectGenerateScriptAssets(scriptNode.id);
                    const ids = launched.created.map((node) => node.id);
                    launchedByScript.set(scriptNode.id, ids);
                    if (ids.length) {
                        patchOneClickVideoRun(scriptNode.id, {
                            status: "running",
                            stage: "image",
                            message: `已启动 ${ids.length} 张资产图生成（同名资产与其它集共用同一张）…`,
                        });
                    }
                }
            }

            // ④-B-2 逐集：**等本集图落定 →（图齐就）本集视频**（分镜表 ④-A 已出、图 ④-B-1 已启动）
            for (let index = 0; index < scriptNodes.length; index += 1) {
                const scriptNode = scriptNodes[index];
                const label = drafts[index]?.title || `第 ${index + 1} 集`;
                if (!stages.image) continue;
                report(`第 ${index + 1}/${scriptNodes.length} 集（${label}）：等本集资产图落定…`);
                /**
                 * `skipScript`：表已经有了，不许重出；
                 * `prelaunchedImageIds`：图在 ④-B-1 已经启动过，这一趟只**等 + 两轮重试**，
                 * 不许再调一遍 `handleDirectGenerateScriptAssets`（那一遍只会因为锁全在而返回空，
                 * 这一集会被误判成「没图可生」，紧接着铺视频拿到空帧）；
                 * `quiet`：N 集各弹一条「已完成」会糊屏，进度看节点按钮与反推节点上的 report。
                 */
                await handleOneClickVideo(scriptNode.id, {
                    stages: { script: true, image: true, video: false },
                    skipScript: true,
                    quiet: true,
                    prelaunchedImageIds: launchedByScript.get(scriptNode.id) || [],
                });
                /**
                 * 这一集被暂停了（生图超时 / 换模型仍失败）就**整批停下**：
                 * 继续往下跑只会让后面的集去连一批不存在的共享图，铺出来的视频全是空帧。
                 * 原因已经写在该集脚本节点上（`oneClickVideoRuns` 是内存态，节点按钮上能看到）。
                 */
                const state = oneClickVideoRunsRef.current[scriptNode.id];
                if (state?.status === "paused") {
                    return {
                        ok: false,
                        chatNodeId: chatNode.id,
                        textNodeId: firstText.id,
                        scriptNodeId: scriptNodes[0]?.id,
                        error: `${label} 已暂停：${state.message || "见该集脚本节点上的提示"}（本批后面的集不再继续，修好后可单独跑那一集）`,
                    };
                }
                /**
                 * 覆盖掉「一键视频」留下的「已跳过一键生视频」文案 —— 04 不是跳过，是**本集图齐就铺**，
                 * 照抄那句话会让用户以为这集永远不会生成视频。
                 */
                patchOneClickVideoRun(scriptNode.id, {
                    status: "done",
                    stage: "image",
                    message: stages.video ? "本集分镜表 + 资产图已完成，接着铺本集视频…" : "本集分镜表 + 资产图已完成（没勾一键生视频，这一集不铺视频）",
                });
                /**
                 * 🔴 「本集图齐就铺本集视频」（用户 2026-11-18 第 4 轮）—— 三个位置都不能挪：
                 *  ① 在 `handleOneClickVideo` 之后：它内部 `waitSettled(imageIds)` 已经 await 到**本集**每个资产
                 *     节点落定（含两轮重试），所以「这句返回 = 本集图真的齐了」；
                 *  ② 在 `handleInheritScriptAssets` 之后：铺链路拿「连进来的图」当资产池，上一集的共享图连线
                 *     刚补完这里才连得上（同名资产走名字锁复用，不会再排一次生图）；
                 *  ③ 在 paused 判断之后：这一集挂了直接退出整批，不能带着空图去铺视频。
                 *
                 * `handleBuildScriptPipeline` 本体是同步的（对齐 → 建节点 → 连边 → 排生成），
                 * 返回时 `nodesRef` 已写完，不会和下一集的分镜 / 生图抢写。
                 */
                if (stages.video) {
                    report(`第 ${index + 1}/${scriptNodes.length} 集（${label}）：图已齐，铺本集视频链路并生成…`);
                    handleBuildScriptPipeline(scriptNode.id, undefined, {
                        videoOnly: true,
                        group: true,
                        autoGenerate: true,
                        skipConfirm: true,
                        onVideoPause: (detail) => patchOneClickVideoRun(scriptNode.id, { status: "paused", stage: "pipeline", message: detail }),
                    });
                    patchOneClickVideoRun(scriptNode.id, { status: "done", stage: "pipeline", message: t("canvas.scriptNode.oneClickDone") });
                }
            }
            if (!stages.image) {
                report(`${describeEpisodeSplit(drafts, seconds)} 的分镜表已全部生成；没勾一键生图 / 一键生视频，到此为止`);
                return { ok: true, chatNodeId: chatNode.id, textNodeId: firstText.id, scriptNodeId: scriptNodes[0]?.id };
            }
            /**
             * 🔴 「一键生视频」单独没勾（分镜 ✓ 生图 ✓ 视频 ✗）：图照出，视频一步都不许铺。
             * 循环里那道 `if (stages.video)` 已经拦住，这里只补一句人话 ——
             * 否则用户会以为视频还在排队，一直在等。
             */
            if (!stages.video) {
                report(`${describeEpisodeSplit(drafts, seconds)} 的分镜表 + 资产图已完成；没勾「一键生视频」，这一批不铺视频（想铺可在各集脚本节点上手动点）`);
                return { ok: true, chatNodeId: chatNode.id, textNodeId: firstText.id, scriptNodeId: scriptNodes[0]?.id };
            }
            message.success(`04 完成：${describeEpisodeSplit(drafts, seconds)}，已逐集铺视频（每集图齐就铺，进度见各集脚本节点）`);
            return { ok: true, chatNodeId: chatNode.id, textNodeId: firstText.id, scriptNodeId: scriptNodes[0]?.id };
        },
        [
            chatSkillPacks,
            effectiveConfig,
            handleBuildScriptPipeline,
            handleDirectGenerateScriptAssets,
            handleInheritScriptAssets,
            handleOneClickVideo,
            message,
            patchOneClickVideoRun,
            resolveModelForCapability,
            reverseVideoGenModel,
            reverseVideoModel,
            sendChatMessage,
            stampReverseVideoLinkedScripts,
            t,
        ],
    );

    /**
     * 反推节点的**统一入口**：01 / 02 / 03 走 `runVideoReverse`（看片反推），04 走
     * `runVideoReverseEpisodes`（文字剧本拆集）。
     *
     * ⚠️ 这层包一下而不是在 `runVideoReverse` 里 `if (mode === 4)`：后者要把
     * `runVideoReverseEpisodes` 塞进它的 deps，而那个函数声明在后面 —— 渲染到
     * `useCallback(..., [runVideoReverseEpisodes])` 那一行时它还在 TDZ 里，直接白屏。
     */
    const handleReverseVideoRun = useCallback(
        (input: Parameters<typeof runVideoReverse>[0] & { script?: string; episodeSeconds?: number; sourceType?: string; novelChars?: number }, report: (stage: string) => void) =>
            input.mode === 4 ? runVideoReverseEpisodes(input, report) : runVideoReverse(input, report),
        [runVideoReverse, runVideoReverseEpisodes],
    );

    /** 「反推视频」节点里可选的目标：画布上所有有内容的视频节点。 */
    const videoReverseOptions = useMemo(() => nodes.filter((node) => node.type === CanvasNodeType.Video && Boolean(node.metadata?.content)).map((node) => ({ id: node.id, title: node.title || "视频", url: node.metadata?.content || "" })), [nodes]);
    /** 当前选中的视频节点：节点里「接入视频」优先接它，少一步选择。 */
    const videoReverseSelectedId = useMemo(() => {
        for (const nodeId of selectedNodeIds) {
            const node = nodes.find((item) => item.id === nodeId);
            if (node?.type === CanvasNodeType.Video && node.metadata?.content) return node.id;
        }
        return null;
    }, [nodes, selectedNodeIds]);

    /** 只给某一行分镜建一个视频节点（预填该镜视频提示词 / 时长，并把命中的角色素材 + 全局素材连上）。 */
    const handleBuildShotVideo = useCallback(
        (nodeId: string, rowIndex: number, options?: { stackIndex?: number; silent?: boolean }) => {
            // 与整条铺链路同口径：先按对白把音色写进声音列，再读最新 source。
            alignScriptVoicesByConnections(nodeId);
            const source = nodesRef.current.find((item) => item.id === nodeId);
            if (!source || source.type !== CanvasNodeType.Script) return;
            const rows = source.metadata?.scriptRows || [];
            const row = rows[rowIndex];
            if (!row) return;
            const presetId = resolveStoryScriptPresetId(source.metadata?.scriptPreset);
            const preset = getStoryScriptPreset(presetId);
            const directorScheme = resolveScriptSchemeId(source.metadata?.scriptScheme) === "director";
            // 与「一键铺链」同口径：风格提示词可能来自自建列（列名带「风格」），所以 extras 必须一起传。
            // `dropVideoStyle` 同理：脚本节点选了风格模板 → 这个视频节点的提示词不带「视觉风格：…」那一行。
            const shotExtras = normalizeStoryScriptExtraColumns(source.metadata?.scriptExtraColumns);
            const prompts = preset.buildShotPrompts(row, shotExtras, { directorScheme, dropVideoStyle: Boolean(source.metadata?.styleTemplateId) });
            const shotNo = row.shot_no || rowIndex + 1;
            // 与「一键铺链」同口径：单镜时长档位（10/15 锁定、5 是上限、none 按表里）。
            const seconds = resolveStoryScriptShotSeconds(row.duration, source.metadata?.scriptSegmentSeconds);
            // 与「一键铺链路」同口径：脚本节点选了 MochiAni 引擎，逐镜建出来的也是 MochiAni 窗口
            // （用户 2026-11-10 第 01 条 —— 「后续的铺视频链路」包含单镜 / 多选铺视频这两条入口）。
            const shotUseMochiani = isMochianiVideoEngine(source.metadata?.scriptVideoEngine);
            const shotMochianiPreference = shotUseMochiani ? resolveMochianiPreference(effectiveConfig) : null;
            const shotVideoType = shotUseMochiani ? CanvasNodeType.Mochiani : CanvasNodeType.Video;
            // 视频画幅（2026-11-16）：与「一键铺链路」同口径 —— 未设置 / 认不出一律默认 16:9，
            // 普通视频节点写 `metadata.size`、MochiAni 写 `aspectRatio`；生图比例（scriptImageSize）不受影响。
            const shotVideoRatio = resolveStoryScriptVideoRatio(source.metadata?.scriptVideoSize);
            const videoWidth = NODE_DEFAULT_SIZE[shotVideoType].width;
            const videoHeight = NODE_DEFAULT_SIZE[shotVideoType].height;
            // 与「一键铺链路」同口径：视频节点只放视频段，不再拼分镜提示词（用户 2026-10-19 要求）；
            // 也不再拿 imagePrompt 兜底 —— 那一兜就是把分镜提示词整段灌进视频节点。
            const videoPrompt = buildVideoNodePrompt(prompts.videoPrompt);
            const videoNode: CanvasNodeData = {
                ...(shotUseMochiani && shotMochianiPreference
                    ? createCanvasNode(CanvasNodeType.Mochiani, { x: 0, y: 0 }, {
                          prompt: videoPrompt,
                          mochianiPrompt: videoPrompt,
                          status: NODE_STATUS_IDLE,
                          // 与「一键铺链路」同口径：单行建出来的窗口也默认继承脚本节点的风格模板
                          ...(source.metadata?.styleTemplateId ? { styleTemplateId: source.metadata.styleTemplateId } : {}),
                          mochianiConfig: buildMochianiNodeConfig(shotMochianiPreference, { aspectRatio: shotVideoRatio }),
                      })
                    : createCanvasNode(CanvasNodeType.Video, { x: 0, y: 0 }, {
                          prompt: videoPrompt,
                          status: NODE_STATUS_IDLE,
                          ...(seconds ? { seconds: String(seconds) } : {}),
                          // 与「一键铺链路」同口径：单行建出来的视频节点也带「视频画幅」约束
                          // （脚本节点上的选择器，默认 16:9；`buildGenerationConfig` 读的就是节点 `metadata.size`）。
                          size: shotVideoRatio,
                          // 与「一键铺链路」同口径：单行建出来的视频节点也默认继承脚本节点的风格模板
                          // （2026-11-08 第 05 条：脚本里选了风格，生图与生视频窗口都默认跟着走）。
                          ...(source.metadata?.styleTemplateId ? { styleTemplateId: source.metadata.styleTemplateId } : {}),
                      })),
                title: t("canvas.scriptNode.pipelineVideo", { no: shotNo }),
                width: videoWidth,
                height: videoHeight,
                // 批量铺视频时按序往下错开，否则 N 个节点会精确叠在同一处。
                position: { x: source.position.x + source.width + 64, y: source.position.y + (source.height - videoHeight) / 2 + (options?.stackIndex || 0) * (videoHeight + 40) },
            };
            const assetRoleOf = (assetNodeId: string) => resolveScriptAssetRole(source.metadata?.scriptAssetRoles?.[assetNodeId]);
            const upstreamNodes = Array.from(new Set(connectionsRef.current.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId)))
                .map((id) => nodesRef.current.find((node) => node.id === id))
                .filter((node): node is CanvasNodeData => Boolean(node));
            const upstreamAssets = upstreamNodes.filter((node) => node.type === CanvasNodeType.Image && Boolean(node.metadata?.content)).map((node) => ({ id: node.id, title: node.title, role: assetRoleOf(node.id) }));
            // 「按镜按资产」图位 + **资产锁定**：这一镜每一格该用哪张图（格子图优先、按资产名的锁兜底）；
            // 它们精准指定过的那几个分类，让资产条不再对同一镜重复分派。
            const nameLocks = syncStoryScriptNameLocks(source.metadata?.scriptNameLocks, source.metadata?.scriptCellAssets, rows, shotExtras);
            // 「资产名」查表：与整条铺链路同口径 —— 表里的资产名优先，查不到回落到图片节点标题。
            // 🔴 广播锁消歧（用户 2026-11-24 第 01 条）：一格多名字手动挂图时每个名字的锁里都有全部几张图，
            // 直接取第一个命中会让两张图拿到同一个名字、锁定文案只锁一个资产 —— 用图片节点标题挑最像的名字。
            const assetNameOf = (assetNodeId: string) =>
                scriptNodeLockName(source.metadata?.scriptNameLocks, assetNodeId, (id) => nodesRef.current.find((node) => node.id === id)?.title);
            // 视频节点资产文案（用户 2026-11-22 深夜定稿）：第四套（导演）恢复「资产锁定」块（最近调整之前的锁法），
            // 其余套统一「@图片N锁定为XX…参考，锁定<内容>。」多行。
            const videoAssetBindingOf = directorScheme ? buildScriptAssetLockPrompt : buildScriptAssetNameLockPrompt;
            const preciseRefs = scriptShotPreciseAssetRefs(source.metadata?.scriptCellAssets, nameLocks, shotNo, row, presetId, shotExtras);
            const cellAssetRefs = preciseRefs.flatMap((ref) => ref.ids).filter((id) => nodesRef.current.some((node) => node.id === id));
            // 与整条铺链路同口径（2026-11-08 第 13 条）：角色 / 场景 / 道具 / 站位都**按这一镜自己的列**匹配，
            // 不再「场景 / 道具 / 站位无条件全连」——否则一镜搭上整张表的十几张资产图。
            const barRow = blankPreciseAssetColumns(row, preciseRefs);
            const assets = matchScriptRowAssetsByRole(barRow, upstreamAssets, {
                preset: presetId,
                extras: shotExtras,
                coveredColumns: new Set(preciseRefs.map((ref) => ref.columnKey)),
                // 与整条铺链路同口径：严格挂载（缺省）只挂这一镜真的写到的资产。
                strict: resolveScriptAssetMountMode(source.metadata?.scriptAssetMountMode) === "strict",
            });
            // 音频素材只连视频节点（不参与生图），与整条铺链路一致：
            // 角色音色按本镜说话人挂；只有 BGM 类标题才当整表音频。候选含 Config 枢纽。
            const upstreamAudioRefs = buildNodeMentionReferences(source, nodesRef.current, connectionsRef.current)
                .filter((reference) => reference.kind === "audio")
                .map((reference) => {
                    const audioNode = nodesRef.current.find((node) => node.id === reference.nodeId);
                    if (!audioNode || !Boolean(audioNode.metadata?.content || audioNode.metadata?.storageKey)) return null;
                    return { id: reference.nodeId, title: reference.title || audioNode.title || "" };
                })
                .filter((item): item is { id: string; title: string } => Boolean(item?.id));
            const audioRefs = upstreamAudioRefs.filter(
                (asset) => !isRowMountedAudio(source.metadata, asset.id) && isScriptGlobalAudioTitle(asset.title),
            );
            // 这一镜自己的「镜头图」也直连视频节点；已删掉的图片节点直接跳过。
            const rowAssetRefs = scriptRowAssetIds(source.metadata?.scriptRowAssets, shotNo).filter((id) => nodesRef.current.some((node) => node.id === id));
            const existingShotNodeIds = new Set(nodesRef.current.map((node) => node.id));
            const rowAudioRefs = resolveScriptGroupVoiceAudioIds({
                members: [{ row, index: Math.max(0, shotNo - 1) }],
                upstreamAudios: upstreamAudioRefs,
                scriptRowAudios: source.metadata?.scriptRowAudios,
                skipNames: source.metadata?.scriptAssetAlignSkip,
                existingNodeIds: existingShotNodeIds,
                preset: presetId,
                extras: shotExtras,
            });
            // 去重：同一张图可能同时是「图位 / 锁的图」和「镜头图」，别连出两条并行线。
            const linkIds = Array.from(new Set([...assets.map((asset) => asset.id), ...audioRefs.map((asset) => asset.id), ...rowAudioRefs, ...rowAssetRefs, ...cellAssetRefs]));
            // 连线顺序（2026-11-08 第 13 条）：角色 → 场景 → 道具 → 站位/特效 → 镜头图 → 音频。
            // 顺序 = 视频节点输入框里 chip 的顺序 = `@图片N` 的编号，所以必须在建 line / 拼文案之前排好。
            const linkKinds = new Map<string, ScriptRefLinkKind>();
            for (const ref of preciseRefs) for (const id of ref.ids) linkKinds.set(id, ref.role);
            for (const asset of assets) linkKinds.set(asset.id, resolveScriptAssetRole(asset.role));
            for (const id of rowAssetRefs) linkKinds.set(id, "shot");
            for (const asset of audioRefs) linkKinds.set(asset.id, "other");
            for (const id of rowAudioRefs) linkKinds.set(id, "other");
            const orderedLinkIds = orderScriptRefIds(linkIds, (id) => linkKinds.get(id));
            const links = orderedLinkIds.map((id) => ({ id: nanoid(), fromNodeId: id, toNodeId: videoNode.id }));
            // 资产文案：本镜连进视频节点的图片资产 → 所有套统一「@图片N锁定为XX…参考，锁定<内容>。」多行
            //（编号顺序 = orderedLinkIds 顺序 = 实际写连线的顺序，与视频节点输入框里的 chip 对得上）。
            // 角色音色（用户 2026-11-23 第 04 条）：这一镜「角色音色描述」格 → 角色名查表，
            // 拼资产锁定时追加到人物行（与整条铺链路同口径）。
            const voiceOf = createStoryScriptVoiceLookup([row], presetId, shotExtras);
            const videoBinding = videoAssetBindingOf(orderedLinkIds, nodesRef.current, assetNameOf, assetRoleOf, voiceOf);
            // 裸角色名 → `妈妈（外出）`（用户 2026-11-22 第 02 条，与整条铺链路同口径）：按本镜
            // 真的连上的造型资产改写视频提示词，让这一镜自己锁定哪套衣服，跨镜不再串衣。
            // 本镜连上的资产标题（正文与人物站位共用同一份，见下面站位块的改写）。
            const shotVariantTitles = orderedLinkIds.map((id) => nodesRef.current.find((node) => node.id === id)?.title || "").filter(Boolean);
            const variantShotPrompt = withScriptVariantNamesInVideoPrompt(videoNode.metadata?.prompt || "", shotVariantTitles);
            // 人物站位描述（用户 2026-11-23 第 06 条）：这一镜的站位块写在镜头内容上面，
            // 资产锁定块再叠到它上面（顺序与整条铺链路一致）。
            // 站位里的角色名与镜头正文同一写法（用户 2026-11-25 第 02 条）：`男青年` → `男青年（便服）`。
            // 改写放在 `buildScriptBlockingPrompt` **之后** —— 它内部会先剥长相/穿着，别把造型名喂给那一步。
            // 内联锁定表（用户 2026-11-25 第 01 / 04 条，与整条铺链路同口径）：角色 + 场景，
            // 编号来自同一份资产锁定收集器 → 与顶部锁定块逐字一致。
            const characterLocks = buildScriptCharacterLockMap(orderedLinkIds, nodesRef.current, assetNameOf, assetRoleOf);
            const sceneLocks = buildScriptSceneLockMap(orderedLinkIds, nodesRef.current, assetNameOf, assetRoleOf);
            const characterNames = [...characterLocks.keys()];
            // 站位首句场景名统一成资产名并补 `（锁定@图片N）`（用户 2026-11-25 第 04 条）：
            // 放在 `buildScriptBlockingPrompt` **之后**（它内部会先剥长相/穿着，场景名不受影响，
            // 但顺序固定下来后面加清洗规则时不容易踩错）。
            const includeBlockingPrompt = source.metadata?.scriptIncludeBlockingPrompt !== false;
            const omitBlockingComposition = source.metadata?.scriptOmitBlockingCompositionPrompt !== false;
            const blockingBlock = includeBlockingPrompt
                ? withScriptSceneAssetLock(
                withScriptVariantNamesInVideoPrompt(buildScriptBlockingPrompt([row.blocking_detail]), shotVariantTitles),
                sceneLocks,
                characterNames,
                  )
                : "";
            const lockedShotBody = withScriptCharacterAssetLocks(withScriptBlockingBlock(variantShotPrompt, blockingBlock), characterLocks);
            // 合规后缀（用户 2026-11-11 第 02 条）：与一键铺链路同口径，拼在资产锁定块之后（= 最后）。
            // 资产锁定块最前面带「【资产锁定】」标题（用户 2026-11-23 晚间第 01 条，与整条铺链路同口径）。
            // MochiAni 节点的 `mochianiPrompt` 是双写过来的初值，这里一起换掉，否则窗口里显示的还是旧版。
            const rawBoundShotPrompt = withVideoComplianceSuffix(withVideoAssetLockBinding(lockedShotBody, videoBinding));
            const boundShotPrompt = omitBlockingComposition ? stripDirectorBlockingCompositionLines(rawBoundShotPrompt) : rawBoundShotPrompt;
            videoNode.metadata = {
                ...videoNode.metadata,
                prompt: boundShotPrompt,
                ...(videoNode.metadata?.mochianiPrompt ? { mochianiPrompt: boundShotPrompt } : {}),
            };
            nodesRef.current = [...nodesRef.current, videoNode];
            setNodes((prev) => [...prev, videoNode]);
            if (links.length) setConnections((prev) => [...prev, ...links]);
            setSelectedNodeIds(new Set([videoNode.id]));
            setSelectedConnectionId(null);
            revealNodes([videoNode], "fit");
            if (!options?.silent) message.success(t("canvas.scriptNode.buildShotVideoDone", { no: shotNo }));
        },
        [alignScriptVoicesByConnections, effectiveConfig, message, t, revealNodes],
    );

    /**
     * 勾选多镜后「铺视频」：逐镜建视频节点（每个节点自带该镜的提示词、时长与素材连线）。
     * 单镜的版本会自己 reveal，批量铺时不能每建一个就把视野拽一次，所以只 reveal 最后一个。
     */
    const handleBuildShotVideos = useCallback(
        (nodeId: string, rowIndexes: number[]) => {
            const unique = Array.from(new Set(rowIndexes)).filter((index) => Number.isInteger(index) && index >= 0);
            if (!unique.length) return;
            unique.forEach((rowIndex, order) => handleBuildShotVideo(nodeId, rowIndex, { stackIndex: order, silent: true }));
            message.success(t("canvas.scriptNode.buildShotVideosDone", { count: unique.length }));
        },
        [handleBuildShotVideo, message, t],
    );

    const renderNodePanel = useCallback(
        (panelNode: CanvasNodeData) =>
            panelNode.type === CanvasNodeType.Director ? null : panelNode.type === CanvasNodeType.Config ? (
                <CanvasConfigComposer
                    value={panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? ""}
                    inputs={getConfigInputs(panelNode.id)}
                    onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                    onClose={() => setDialogNodeId(null)}
                />
            ) : (
                <CanvasNodePromptPanel
                    node={panelNode}
                    isRunning={isNodeGenerating(panelNode.id)}
                    mentionReferences={getMentionReferences(panelNode.id)}
                    onReorderReferences={(orderedNodeIds) => handleReorderLinkedMedia(panelNode.id, orderedNodeIds)}
                    onRemoveReference={(referenceNodeId) => handleRemoveLinkedMedia(panelNode.id, referenceNodeId)}
                    onPreviewReference={(referenceNodeId) => {
                        // 双击参考图 chip → 走画布统一的全屏预览弹窗（带分辨率 / 模型 / 提示词 / 下载）。
                        const reference = nodesRef.current.find((item) => item.id === referenceNodeId);
                        if (reference) handleNodeViewImage(reference);
                    }}
                    onPromptChange={handleNodePromptChange}
                    onConfigChange={handleConfigNodeChange}
                    onContentChange={handleNodeContentChange}
                    onGenerate={handleGenerateNode}
                    onStop={stopGenerationForNode}
                    scheduledAt={panelNode.metadata?.scheduledAt}
                    onSchedule={(at) => handleNodeSchedule(panelNode.id, at)}
                    onCancelSchedule={() => handleCancelNodeSchedule(panelNode.id)}
                    modeOverride={getNodeDefinition(panelNode.type)?.useBuiltinPanel?.mode}
                    onImageSettingsOpenChange={(open) => {
                        setNodeImageSettingsOpen(open);
                        if (open) setToolbarNodeId(null);
                    }}
                />
            ),
        [
            getConfigInputs,
            getMentionReferences,
            handleCancelNodeSchedule,
            handleConfigNodeChange,
            handleGenerateNode,
            handleNodePromptChange,
            handleNodeSchedule,
            handleNodeViewImage,
            handleRemoveLinkedMedia,
            handleReorderLinkedMedia,
            isNodeGenerating,
            stopGenerationForNode,
        ],
    );

    const handleDirectorExport = useCallback(
        (directorNodeId: string) => async (kind: "image" | "video", blob: Blob) => {
            const director = nodesRef.current.find((node) => node.id === directorNodeId);
            const base = director?.position || getCanvasCenter();
            const offset = { x: base.x + (director?.width || 340) + 32, y: base.y };
            const node = createCanvasNode(kind === "image" ? CanvasNodeType.Image : CanvasNodeType.Video, offset);
            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            try {
                if (kind === "image") {
                    const image = await uploadImage(blob);
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, width: image.width, height: image.height, metadata: { ...item.metadata, ...imageMetadata(image) } } : item)));
                } else {
                    const video = await uploadMediaFile(blob, "director");
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, width: video.width || 420, height: video.height || 236, metadata: { ...item.metadata, ...videoMetadata(video) } } : item)));
                }
            } catch {
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: "error" } } : item)));
            }
        },
        [getCanvasCenter],
    );

    const renderNodeContentPanel = useCallback(
        (contentNode: CanvasNodeData) => {
            if (contentNode.type === CanvasNodeType.Script) {
                const scriptSource = getScriptSource(contentNode.id);
                const scriptReferences = getMentionReferences(contentNode.id);
                // 「@ 资产池」的数据源：**已经连到本节点**的图片素材（带分类）。分镜表的资产格子里可以
                // 直接把池里的图挂进某一格，不必再去画布上找那张图、也不用重新上传一次。
                const scriptPoolAssets = scriptReferences
                    .filter((reference) => reference.kind === "image" && reference.active)
                    .map((reference) => ({
                        id: reference.nodeId,
                        title: reference.title,
                        kind: "image" as const,
                        previewUrl: reference.previewUrl,
                        role: resolveScriptAssetRole(contentNode.metadata?.scriptAssetRoles?.[reference.nodeId]),
                    }));
                return (
                    <CanvasScriptNodeContent
                        node={contentNode}
                        theme={theme}
                        isRunning={isNodeGenerating(contentNode.id)}
                        connectedText={scriptSource.text}
                        connectedTextCount={scriptSource.count}
                        onConfigChange={handleConfigNodeChange}
                        onGenerate={(nodeId, overrides) => void runScriptGeneration(nodeId, overrides)}
                        onStop={handleStopScriptGeneration}
                        oneClickVideo={oneClickVideoRuns[contentNode.id]}
                        onOneClickVideo={(nodeId) => void handleOneClickVideo(nodeId)}
                        /**
                         * 「一键生表生图」（用户 2026-11-20）：只走到「分镜表 + 资产图」，视频那一段传 false。
                         * 复用同一条 `handleOneClickVideo` 编排（分镜重试 / 生图重试 / 托底 / 暂停 / 35 分钟封顶全都在里面），
                         * 只是把第三步 `!stages.video` 的出口用上 —— 它会 patch `status: "done"` 并提示「已跳过一键生视频」，
                         * 用户能明确知道「表和图有了，视频还没铺」。
                         */
                        onOneClickStoryboardImages={(nodeId) =>
                            void handleOneClickVideo(nodeId, {
                                stages: { script: true, image: true, video: false },
                                intent: "storyboardImages",
                            })
                        }
                        imageTaskRun={scriptTaskRuns[scriptTaskKey(contentNode.id, "image")]}
                        videoTaskRun={scriptTaskRuns[scriptTaskKey(contentNode.id, "video")]}
                        onPauseScriptTask={handlePauseScriptTask}
                        onInsertPrompt={handleInsertShotPrompt}
                        references={scriptReferences}
                        onScriptAction={handleScriptAction}
                        assetCandidates={getScriptAssetCandidates(contentNode.id)}
                        onImportAssets={(nodeId, files, role) => void handleImportScriptAssets(nodeId, files, role)}
                        onGenerateAsset={handleGenerateScriptAsset}
                        onBatchGenerateAssets={handleBatchGenerateScriptAssets}
                        onDirectGenerateAssets={handleDirectGenerateScriptAssets}
                        onLinkAssets={handleLinkScriptAssets}
                        assetRoles={contentNode.metadata?.scriptAssetRoles}
                        onAssetRoleChange={handleAssetRoleChange}
                        rowAssets={contentNode.metadata?.scriptRowAssets}
                        imageCandidates={getScriptImageCandidates()}
                        onRowAssetsChange={handleRowAssetsChange}
                        onRowAssetImport={(nodeId, shotNo, files) => void handleRowAssetImport(nodeId, shotNo, files)}
                        onRowAssetGenerate={handleRowAssetGenerate}
                        rowAudios={contentNode.metadata?.scriptRowAudios}
                        audioCandidates={getScriptAudioCandidates()}
                        onRowAudiosChange={handleRowAudiosChange}
                        onRowAudioImport={(nodeId, shotNo, files) => handleRowAudioImport(nodeId, shotNo, files)}
                        cellAssets={contentNode.metadata?.scriptCellAssets}
                        onCellAssetsChange={handleCellAssetsChange}
                        onCellAssetImport={(nodeId, shotNo, columnKey, files) => void handleCellAssetImport(nodeId, shotNo, columnKey, files)}
                        onCellAssetGenerate={handleCellAssetGenerate}
                        poolAssets={scriptPoolAssets}
                        cellModel={contentNode.metadata?.scriptCellImageModel}
                        onCellModelChange={handleCellModelChange}
                        nameLocks={contentNode.metadata?.scriptNameLocks}
                        onNameLockChange={handleNameLockChange}
                        onClearNameLocks={handleClearNameLocks}
                        onAlignAssets={handleAlignScriptAssets}
                        onReorderScriptAssets={handleReorderScriptAssets}
                        onRemoveScriptAsset={handleScriptAssetRemove}
                        inheritSources={getScriptInheritSources(contentNode.id)}
                        onInheritAssets={handleInheritScriptAssets}
                        inheritSourceId={contentNode.metadata?.scriptAssetInheritSource}
                        inheritAuto={contentNode.metadata?.scriptAssetInheritAuto}
                        onBuildPipeline={handleBuildScriptPipeline}
                        onBuildShotVideo={handleBuildShotVideo}
                        onBuildShotVideos={handleBuildShotVideos}
                        onRegenerateShot={(nodeId, rowIndex) => void runScriptShotGeneration(nodeId, rowIndex)}
                        onRegenerateRows={(nodeId, rowIndexes, options) => void runScriptShotGeneration(nodeId, rowIndexes, options)}
                        onFillShotAssets={(nodeId, rowIndex) => void runScriptAssetFill(nodeId, rowIndex)}
                        onFillAllShotAssets={runScriptAssetFillAll}
                        rowNotes={contentNode.metadata?.scriptRowNotes}
                        onRegenerateAll={handleRegenerateScriptAll}
                        onNodeSizeChange={(nodeId, width, height) => {
                            // 脚本节点按内容自动适配时从左上角扩张：内容变多就向右下长，
                            // 不会因为「居中缩放」把自己挪到左侧素材节点上面去。
                            setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, width, height } : item)));
                        }}
                    />
                );
            }
            if (contentNode.type === CanvasNodeType.ReverseVideo) {
                const reverseSource = getReverseVideoSource(contentNode.id);
                return (
                    <CanvasReverseVideoNodeContent
                        node={contentNode}
                        videos={videoReverseOptions}
                        selectedVideoId={videoReverseSelectedId}
                        attachedVideoId={reverseSource?.videoId || null}
                        attachSource={reverseSource?.source || null}
                        referenceImages={reverseSource?.references || []}
                        linkedTexts={getReverseVideoLinkedTexts(contentNode.id)}
                        reverseModelDefault={reverseVideoModel}
                        videoModelDefault={reverseVideoGenModel}
                        onConfigChange={handleConfigNodeChange}
                        onScriptPromptFlagsChange={handleReverseScriptPromptFlagsChange}
                        onCreateVideoFromUrl={createBridgeVideoNode}
                        onRun={handleReverseVideoRun}
                    />
                );
            }
            if (contentNode.type === CanvasNodeType.Mochiani) {
                return (
                    <CanvasMochianiNodeContent
                        node={contentNode}
                        references={getMentionReferences(contentNode.id)}
                        onDetachReference={(sourceNodeId) => handleRemoveLinkedMedia(contentNode.id, sourceNodeId)}
                        onReorderReferences={(orderedNodeIds) => handleReorderLinkedMedia(contentNode.id, orderedNodeIds)}
                        onPreviewReference={(referenceNodeId) => {
                            // 双击参考图 chip → 画布统一的全屏预览（与视频节点的提示词面板一致）。
                            const reference = nodesRef.current.find((item) => item.id === referenceNodeId);
                            if (reference) handleNodeViewImage(reference);
                        }}
                        onCreateVideo={(videoUrl, prompt, options) => createBridgeVideoNode(videoUrl, prompt, undefined, options?.hostNodeId)}
                        onCreateMediaNode={createBridgeMediaNode}
                        onConfigChange={handleConfigNodeChange}
                    />
                );
            }
            if (contentNode.type === CanvasNodeType.VideoMerge) {
                return (
                    <CanvasVideoMergeNodeContent
                        node={contentNode}
                        clips={videoMergeResolvedByNodeId.get(contentNode.id) || []}
                        isExporting={videoMergeExportingNodeId === contentNode.id}
                        isRendering={videoMergeRenderingNodeId === contentNode.id}
                        renderProgress={videoMergeRenderingNodeId === contentNode.id ? videoMergeRenderProgress : 0}
                        onConfigChange={handleConfigNodeChange}
                        onDetachClips={handleDetachVideoMergeClips}
                        onExport={(nodeId) => void handleVideoMergeExport(nodeId)}
                        onRender={(nodeId) => void handleVideoMergeRender(nodeId)}
                    />
                );
            }
            if (contentNode.type === CanvasNodeType.Merge) {
                return (
                    <CanvasMergeNodeContent
                        node={contentNode}
                        inputs={getConfigInputs(contentNode.id)}
                        isRunning={isNodeGenerating(contentNode.id)}
                        onConfigChange={handleConfigNodeChange}
                        onMerge={(nodeId) => void runMergeNode(nodeId)}
                        onNodeSizeChange={(nodeId, width, height) => {
                            setNodes((prev) =>
                                prev.map((item) =>
                                    item.id === nodeId
                                        ? {
                                              ...item,
                                              width,
                                              height,
                                              position: {
                                                  x: item.position.x + item.width / 2 - width / 2,
                                                  y: item.position.y + item.height / 2 - height / 2,
                                              },
                                          }
                                        : item,
                                ),
                            );
                        }}
                    />
                );
            }
            return (
                <CanvasConfigNodePanel
                    node={contentNode}
                    isRunning={isNodeGenerating(contentNode.id)}
                    inputSummary={getInputSummary(getConfigInputs(contentNode.id))}
                    onConfigChange={handleConfigNodeChange}
                    onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
                    onStop={stopGenerationForNode}
                    onGenerate={(nodeId) => {
                        const target = nodesRef.current.find((item) => item.id === nodeId);
                        void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                    }}
                />
            );
        },
        [
            createBridgeVideoNode,
            getConfigInputs,
            getMentionReferences,
            getReverseVideoSource,
            getScriptAssetCandidates,
            getScriptAudioCandidates,
            getScriptImageCandidates,
            getScriptSource,
            handleAssetRoleChange,
            handleBatchGenerateScriptAssets,
            handleDirectGenerateScriptAssets,
            handleBuildScriptPipeline,
            handleBuildShotVideo,
            handleCellAssetGenerate,
            handleCellAssetImport,
            handleCellAssetsChange,
            handleCellModelChange,
            handleClearNameLocks,
            handleAlignScriptAssets,
            handleConfigNodeChange,
            handleGenerateNode,
            handleGenerateScriptAsset,
            handleImportScriptAssets,
            handleInsertShotPrompt,
            handleLinkScriptAssets,
            handleNameLockChange,
            handleRegenerateScriptAll,
            handleRemoveLinkedMedia,
            handleReorderLinkedMedia,
            handleNodeViewImage,
            handleRowAssetGenerate,
            handleRowAudioImport,
            handleRowAudiosChange,
            handleRowAssetImport,
            handleRowAssetsChange,
            handleScriptAction,
            handleStopScriptGeneration,
            handleDetachVideoMergeClips,
            handleVideoMergeExport,
            handleVideoMergeRender,
            isNodeGenerating,
            reverseVideoGenModel,
            reverseVideoModel,
            handleConfigNodeChange,
            handleReverseScriptPromptFlagsChange,
            handleReverseVideoRun,
            runMergeNode,
            runScriptGeneration,
            runScriptShotGeneration,
            runVideoReverse,
            stopGenerationForNode,
            theme,
            videoMergeExportingNodeId,
            videoMergeRenderProgress,
            videoMergeRenderingNodeId,
            videoMergeResolvedByNodeId,
            videoReverseOptions,
            videoReverseSelectedId,
        ],
    );

    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <main className="flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <CanvasSidePanel nodes={nodes} selectedNodeIds={selectedNodeIds} onFocusNode={focusNode} onPreviewNode={setPreviewNodeId} onInsertAsset={handleAssetInsert} />
            <section className="relative min-w-0 flex-1 overflow-hidden">
                <CanvasTopBar
                    title={currentProject?.title || t("canvas.projectPage.untitledCanvas")}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={() => setTitleEditing(false)}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    onHome={() => navigate("/")}
                    onProjects={() => navigate("/canvas")}
                    onCreateProject={createAndOpenProject}
                    onDeleteProject={deleteCurrentProject}
                    onExportProject={exportCurrentProject}
                    onImportImage={() => handleUploadRequest()}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                />

                <CanvasMediaLibraryNotice />
                <CanvasLocalNetworkNotice />

                <div className="absolute inset-0 flex min-h-0 min-w-0">
                    {dockedChatNode ? (
                        <CanvasChatDock theme={theme} title={dockedChatNode.title || t("canvas.chat.title")} onUndock={() => setDockedChatNodeId(null)}>
                            {(() => {
                                const upstreamReferences = getMentionReferences(dockedChatNode.id).filter((reference) => reference.nodeId !== dockedChatNode.id);
                                const connectedTexts = upstreamReferences
                                    .filter((reference) => reference.active && reference.kind === "text" && reference.text?.trim())
                                    .map((reference) => reference.text!.trim());
                                return (
                                    <CanvasChatContent
                                        node={dockedChatNode}
                                        theme={theme}
                                        connectedTexts={connectedTexts}
                                        mentionReferences={upstreamReferences}
                                        onSend={sendChatMessage}
                                        onStop={stopGenerationForNode}
                                        onModelChange={handleChatModelChange}
                                        onImageModelChange={handleChatImageModelChange}
                                        onModesChange={handleChatModesChange}
                                        onImageUseAgentPromptChange={handleChatImageUseAgentPromptChange}
                                        onSkillsChange={handleChatSkillsChange}
                                        onCanvasGenSettingsChange={handleChatCanvasGenSettingsChange}
                                        onAgentChange={handleChatAgentChange}
                                        onDeleteMessage={handleDeleteChatMessage}
                                        onInsertImage={handleInsertChatImage}
                                        onResolveImageReference={(image) => handleResolveChatImageReference(dockedChatNode.id, image)}
                                        onFontSizeChange={handleFontSizeChange}
                                        onReorderLinkedMedia={handleReorderLinkedMedia}
                                        docked
                                        onToggleDock={() => handleToggleChatDock(dockedChatNode.id)}
                                    />
                                );
                            })()}
                        </CanvasChatDock>
                    ) : null}

                    <div className="relative min-h-0 min-w-0 flex-1">
                <AtelierCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    tool={canvasTool}
                    backgroundMode={backgroundMode}
                    onViewportChange={handleViewportChange}
                    onUserInteract={handleUserInteract}
                    onCanvasMouseDown={handleCanvasMouseDown}
                    onCanvasDeselect={deselectCanvas}
                    onCanvasDoubleClick={(event) => {
                        setContextMenu(null);
                        setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
                    }}
                    onContextMenu={handleCanvasContextMenu}
                    onDrop={handleDrop}
                >
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
                        {visibleConnections.map((connection) => {
                            const from = nodeById.get(connection.fromNodeId);
                            const to = nodeById.get(connection.toNodeId);
                            if (!from || !to) return null;

                            return (
                                <ConnectionPath
                                    key={connection.id}
                                    connection={connection}
                                    from={from}
                                    to={to}
                                    active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                    selected={selectedConnectionId === connection.id}
                                    onSelect={() => {
                                        setSelectedConnectionId(connection.id);
                                        setSelectedNodeIds(new Set());
                                        setContextMenu(null);
                                    }}
                                    onContextMenu={(event) => {
                                        setSelectedConnectionId(connection.id);
                                        setSelectedNodeIds(new Set());
                                        setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId: connection.id });
                                    }}
                                    onDelete={() => deleteConnection(connection.id)}
                                />
                            );
                        })}
                        {connectingParams ? (
                            <ActiveConnectionPath
                                node={nodeById.get(connectingParams.nodeId)}
                                handle={connectingParams}
                                mouseWorld={mouseWorld}
                                target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined}
                            />
                        ) : null}
                    </svg>

                    {visibleNodes.map((node) => (
                        <CanvasNode
                            key={node.id}
                            data={node}
                            getScale={getViewportScale}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isConnecting={Boolean(connectingParams)}
                            showPanel={!isNodeResizing && !selectionBox && !getNodeDefinition(node.type)?.hidePanel && (dialogNodeId === node.id || (isNodeGenerating(node.id) && !dismissedGeneratingNodeIds.has(node.id)))}
                            groupChildCount={groupChildCountById.get(node.id) || 0}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            getSuppressHover={getNodeHoverSuppressed}
                            batchExpanded={expandedImageNodeIds.has(node.id)}
                            showImageInfo={showImageInfo}
                            mentionReferences={getMentionReferences(node.id)}
                            renderPanel={renderNodePanel}
                            renderNodeContent={renderNodeContentPanel}
                            onMouseDown={handleNodeMouseDown}
                            onSelectCapture={handleNodeSelectCapture}
                            onHoverStart={handleNodeHoverStart}
                            onHoverEnd={handleNodeHoverEnd}
                            onConnectStart={handleConnectStart}
                            onResizeStart={handleNodeResizeStart}
                            onResize={handleNodeResize}
                            onResizeEnd={handleNodeResizeEnd}
                            onContentChange={handleNodeContentChange}
                            onTitleChange={handleNodeTitleChange}
                            onToggleBatch={toggleBatchExpanded}
                            onSetBatchPrimary={setBatchPrimary}
                            onDuplicateBatchImage={duplicateBatchImage}
                            onRetryBatchImage={retryBatchImage}
                            onDeleteBatchImage={deleteBatchImage}
                            onRetry={handleNodeRetry}
                            onRecoverMedia={handleRecoverNodeMedia}
                            onRefetchVideoTask={handleRefetchVideoTask}
                            onTranscodeVideoNode={handleTranscodeVideoNode}
                            onCancelGeneration={stopGenerationForNode}
                            generationActive={isNodeGenerating(node.id)}
                            onGenerateImage={generateImageFromTextNode}
                            onCreateChat={createChatFromTextNode}
                            onNovelToScript={convertNovelToScriptFromTextNode}
                            onExportDocument={downloadNodeImage}
                            onSendChat={sendChatMessage}
                            onChatModelChange={handleChatModelChange}
                            onChatImageModelChange={handleChatImageModelChange}
                            onChatModesChange={handleChatModesChange}
                            onChatImageUseAgentPromptChange={handleChatImageUseAgentPromptChange}
                            onChatSkillsChange={handleChatSkillsChange}
                            onChatCanvasGenSettingsChange={handleChatCanvasGenSettingsChange}
                            onChatAgentChange={handleChatAgentChange}
                            onDeleteChatMessage={handleDeleteChatMessage}
                            onInsertChatImage={handleInsertChatImage}
                            onResolveChatImageReference={handleResolveChatImageReference}
                            onToggleChatDock={handleToggleChatDock}
                            dockedChatNodeId={dockedChatNodeId}
                            onFontSizeChange={handleFontSizeChange}
                            onReorderLinkedMedia={handleReorderLinkedMedia}
                            onEditText={handleEditText}
                            onViewImage={handleNodeViewImage}
                            onAnnotate={handleAnnotate}
                            onContextMenu={handleNodeContextMenu}
                        />
                    ))}

                    {selectionBox ? (
                        <svg
                            className="pointer-events-none absolute z-[100] overflow-visible"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                            }}
                        >
                            <rect width="100%" height="100%" fill={theme.canvas.selectionFill} stroke={theme.canvas.selectionStroke} strokeOpacity={0.55} strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                        </svg>
                    ) : null}
                    {pendingConnectionCreate ? <ConnectionCreateMenu pending={pendingConnectionCreate} onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)} onClose={cancelPendingConnectionCreate} /> : null}
                    {nodeCreatePosition ? (
                        <NodeCreateMenu
                            position={nodeCreatePosition}
                            onCreate={(type) => {
                                if (type === CanvasNodeType.Merge) createMergeNode(nodeCreatePosition);
                                else createNode(type, nodeCreatePosition);
                                setNodeCreatePosition(null);
                            }}
                            onClose={() => setNodeCreatePosition(null)}
                        />
                    ) : null}
                </AtelierCanvas>
                    </div>
                </div>

                {directorPanelNode ? <DirectorPanel nodeId={directorPanelNode.id} open onClose={() => setDialogNodeId(null)} onExport={handleDirectorExport(directorPanelNode.id)} /> : null}

                <CanvasNodeHoverToolbar
                    node={isNodeDragging || isNodeResizing || nodeImageSettingsOpen || expandedImageNodeIds.has(toolbarNode?.id || "") ? null : toolbarNode}
                    viewport={viewport}
                    onKeep={keepNodeToolbar}
                    onLeave={hideNodeToolbar}
                    onInfo={(node) => setInfoNodeId(node.id)}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || DEFAULT_CANVAS_FONT_SIZE) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(48, (node.metadata?.fontSize || DEFAULT_CANVAS_FONT_SIZE) + 2))}
                    onToggleDialog={(node) => setDialogNodeId((current) => (current === node.id ? null : node.id))}
                    onGenerateImage={generateImageFromTextNode}
                    onCreateChat={createChatFromTextNode}
                    onNovelToScript={convertNovelToScriptFromTextNode}
                    onEditText={(node) => setTextEditNodeId(node.id)}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onDownload={downloadNodeImage}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onMaskEdit={(node) => setMaskEditNodeId(node.id)}
                    onAnnotate={(node) => {
                        if (!node.metadata?.content) {
                            handleUploadRequest(node.id);
                            return;
                        }
                        setAnnotateNodeId(node.id);
                    }}
                    onCrop={(node) => setCropNodeId(node.id)}
                    onSplit={(node) => setSplitNodeId(node.id)}
                    onUpscale={openImageUpscale}
                    onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
                    onAngle={(node) => setAngleNodeId(node.id)}
                    onPanorama={(node) => setPanoramaNodeId(node.id)}
                    onAdjust={(node) => setAdjustNodeId(node.id)}
                    onViewImage={handleNodeViewImage}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onScale={(node) => setScaleNodeId(node.id)}
                    onResetSize={(node) => resetSelectedNodesToOriginalSize([node.id])}
                    onDelete={(node) => deleteNodes(new Set([node.id]))}
                    onOpenVideoTools={openVideoTools}
                    onOpenAudioTools={openAudioTools}
                    onOpenAudioMerge={openAudioMerge}
                />

                <CanvasToolbar
                    selectedCount={selectedNodeIds.size}
                    canvasTool={canvasTool}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    backgroundMode={backgroundMode}
                    showImageInfo={showImageInfo}
                    onAddImage={() => createNode(CanvasNodeType.Image)}
                    onAddVideo={() => createNode(CanvasNodeType.Video)}
                    onAddAudio={() => createNode(CanvasNodeType.Audio)}
                    onAddText={() => createNode(CanvasNodeType.Text)}
                    onAddChat={() => createNode(CanvasNodeType.Chat)}
                    onAddAnnotate={() => createNode(CanvasNodeType.Annotate)}
                    onAddConfig={() => createNode(CanvasNodeType.Config)}
                    onAddMerge={() => createMergeNode()}
                    onAddGroup={() => createNode(CanvasNodeType.Group)}
                    onAddDirector={() => createNode(CanvasNodeType.Director)}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    onUpload={() => handleUploadRequest()}
                    onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                    onClear={() => setClearConfirmOpen(true)}
                    onCanvasToolChange={setCanvasTool}
                    onBackgroundModeChange={setBackgroundMode}
                    onShowImageInfoChange={setShowImageInfo}
                />

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} /> : null}

                <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={() => setIsMiniMapOpen((value) => !value)} />

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        node={contextMenuNode}
                        imageHandlers={imageContextHandlers}
                        elevated={Boolean(previewContent)}
                        onClose={() => setContextMenu(null)}
                        onBeforeAction={
                            previewContent
                                ? () => {
                                      setPreviewNodeId(null);
                                      setPreviewImageId(null);
                                  }
                                : undefined
                        }
                        onInfo={(node) => setInfoNodeId(node.id)}
                        onDownload={downloadNodeImage}
                        onMaximizeVideo={handleMaximizeVideo}
                        onSaveAsset={(node) => void saveNodeAsset(node)}
                        onOpenVideoTools={openVideoTools}
                        onOpenAudioTools={openAudioTools}
                        onOpenAudioMerge={openAudioMerge}
                        onConvertType={(node, targetType) => {
                            // 多选时作用于整个选区（菜单上会标「N 个」）；单选就是它自己。
                            const ids = selectedNodeIds.size > 1 ? Array.from(selectedNodeIds) : [node.id];
                            convertNodesToType(ids, targetType);
                            setContextMenu(null);
                        }}
                        convertCounts={convertTargetCounts}
                        batchGenerateCount={batchGenerateNodeIds.length}
                        onBatchGenerate={() => handleBatchGenerate(batchGenerateNodeIds)}
                        groupCount={groupableNodeIds.length}
                        onGroupSelected={() => handleGroupSelected(groupableNodeIds)}
                        h3OptimizeCount={h3OptimizeTargets.length}
                        onH3OptimizeSelected={openH3Optimize}
                        changanFormatCount={changanFormatTargets.length}
                        onChanganFormatSelected={openChanganFormat}
                        scheme04FormatCount={scheme04FormatTargets.length}
                        onScheme04FormatSelected={openScheme04Format}
                        abShotFormatCount={abShotFormatTargets.length}
                        onAbShotFormatSelected={applyAbShotFormat}
                        imageBatchCount={imageBatchTargets.ids.length}
                        onImageBatchSettings={openImageBatch}
                        videoBatchCount={videoBatchTargets.ids.length}
                        onVideoBatchSettings={openVideoBatch}
                        replacePrimaryCount={replacePrimaryCandidates.length}
                        onReplacePrimaryImage={openReplacePrimary}
                        replaceVideoCount={replaceVideoCandidates.length}
                        onReplaceVideo={openReplaceVideo}
                        batchReplaceMediaCount={replaceMediaBatchTargets.length}
                        batchReplaceMediaKind={
                            replaceMediaBatchTargets.length >= 2
                                ? replaceMediaBatchTargets.every((item) => item.kind === "video")
                                    ? "video"
                                    : replaceMediaBatchTargets.every((item) => item.kind === "image")
                                      ? "image"
                                      : "mixed"
                                : "image"
                        }
                        onBatchReplaceMedia={runReplaceMediaBatch}
                        scriptAssetShareCount={scriptAssetShareTargets.length}
                        onScriptAssetShare={() => handleShareScriptAssets(scriptAssetShareTargets)}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onCopyImage={() => {
                            if (contextMenu.type !== "node") return;
                            void copyNodeImageToClipboard(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                deleteNodes(new Set([contextMenu.nodeId]));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                {h3OptimizeOpen ? <CanvasH3OptimizeDialog open targets={h3OptimizeSnapshot} config={h3OptimizeConfig} onStart={runH3OptimizeBatch} onClose={() => setH3OptimizeOpen(false)} /> : null}

                {/* 右键「《长安异闻录》格式」（用户 2026-11-23 晚间第 03 条）：与 h3 批量同一个确认弹窗（mode=changan），
                    指令内置、模型恒跟偏好里的文本模型；「【资产锁定】」块不参与转换。 */}
                {changanFormatOpen ? <CanvasH3OptimizeDialog mode="changan" open targets={changanFormatSnapshot} config={h3OptimizeConfig} onStart={runChanganFormatBatch} onClose={() => setChanganFormatOpen(false)} /> : null}

                {scheme04FormatOpen ? <CanvasH3OptimizeDialog mode="scheme04" open targets={scheme04FormatSnapshot} config={h3OptimizeConfig} onStart={runScheme04FormatBatch} onClose={() => setScheme04FormatOpen(false)} /> : null}

                {/* 右键「批量设置图片参数」：只在打开时渲染。档位与节点自己的设置面板同一份来源，
                    弹窗里的「不变」= 空串 = 不写该字段。 */}
                {imageBatchOpen ? (
                    <CanvasImageBatchDialog open count={imageBatchSnapshot.ids.length} modelOptions={imageBatchModelOptions} onClose={() => setImageBatchOpen(false)} onApply={handleImageBatchApply} />
                ) : null}

                {/* 右键「批量设置视频参数」：只在打开时渲染。没选模型时档位按选区各节点自己的模型族取并集；
                    选了模型就换成那个模型的档位规则（用户 2026-11-13 第 2 条）。 */}
                {videoBatchOpen ? (
                    <CanvasVideoBatchDialog
                        open
                        count={videoBatchSnapshot.ids.length}
                        modelOptions={videoBatchModelOptions}
                        resolutionChoices={videoBatchChoices.resolutions}
                        sizeChoices={videoBatchChoices.sizes}
                        secondChoices={videoBatchChoices.seconds}
                        secondMax={videoBatchChoices.secondsMax}
                        choicesForModel={videoBatchChoicesForModelOption}
                        onClose={() => setVideoBatchOpen(false)}
                        onApply={handleVideoBatchApply}
                    />
                ) : null}

                {/* 后台队列的进度 / 停止入口：弹窗关掉以后仍然显示，不挡画布操作。 */}
                <CanvasH3OptimizeProgress />

                {/* MochiAni 生视频：点右下角 = 在画布上新建一个「MochiAni 生视频」节点（不再是遮罩弹窗）。
                    内容区在 renderNodeContentPanel 里渲染，走本机桥 tools/mochiani-bridge → MochiAni MCP → 视频回画布。 */}
                <CanvasMochianiPanel onCreateNode={() => createNode(CanvasNodeType.Mochiani, getCanvasCenter())} />

                {/* 反推视频不再是右下角浮层：它已经做成可右键创建的内置节点（CanvasNodeType.ReverseVideo），
                    内容区在 renderNodeContentPanel 里渲染。 */}

                <input
                    ref={imageInputRef}
                    type="file"
                    multiple
                    accept="image/*,video/*,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav,text/*,.txt,.md,.markdown,.csv,.json,.docx,.pdf,.rtf,.html,.xml,.yaml,.yml"
                    className="hidden"
                    onChange={handleImageInputChange}
                />

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />

                {/* ??????? / ??????????????????????????????antd Modal ????? pointerdown ???? */}
                {replacePrimaryTargetId ? (
                    <Modal
                        open
                        title={t(replacePrimaryKind === "video" ? "canvas.contextMenu.replaceVideoTitle" : "canvas.contextMenu.replacePrimaryTitle", { count: replacePrimarySnapshot.length })}
                        footer={null}
                        width={720}
                        onCancel={() => {
                            setReplacePrimaryTargetId(null);
                            setReplacePrimarySnapshot([]);
                        }}
                    >
                        <div className="thin-scrollbar grid max-h-[60vh] grid-cols-3 gap-3 overflow-y-auto py-2">
                            {replacePrimarySnapshot.map((candidate, index) => (
                                <button
                                    key={`${candidate.nodeId}:${candidate.imageId}:${index}`}
                                    type="button"
                                    className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-white/10 p-2 text-left transition hover:border-sky-400/60 hover:bg-sky-400/10"
                                    onClick={() => {
                                        const nodeId = replacePrimaryTargetId;
                                        const kind = replacePrimaryKind;
                                        setReplacePrimaryTargetId(null);
                                        setReplacePrimarySnapshot([]);
                                        if (!nodeId) return;
                                        if (kind === "video") applyReplacePrimaryVideo(nodeId, candidate);
                                        else applyReplacePrimaryImage(nodeId, candidate);
                                    }}
                                >
                                    {replacePrimaryKind === "video" && !candidate.thumbnailContent ? (
                                        <video src={candidate.content} className="h-36 w-full rounded-md bg-black/20 object-cover" muted playsInline preload="metadata" />
                                    ) : (
                                        <img src={candidate.thumbnailContent || candidate.content} alt={candidate.title} className="h-36 w-full rounded-md bg-black/20 object-cover" />
                                    )}
                                    <span className="truncate text-xs opacity-75">
                                        {candidate.title || t(replacePrimaryKind === "video" ? "canvas.contextMenu.replaceVideoUntitled" : "canvas.contextMenu.replacePrimaryUntitled", { index: index + 1 })}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </Modal>
                ) : null}

                {cropNode?.metadata?.content ? <CanvasNodeCropDialog dataUrl={cropNode.metadata.content} open={Boolean(cropNode)} onClose={() => setCropNodeId(null)} onConfirm={(crop) => void cropImageNode(cropNode!, crop)} /> : null}

                {maskEditNode?.metadata?.content ? (
                    <CanvasNodeMaskEditDialog dataUrl={maskEditNode.metadata.content} open={Boolean(maskEditNode)} onClose={() => setMaskEditNodeId(null)} onConfirm={(payload) => void maskEditImageNode(maskEditNode!, payload)} />
                ) : null}

                {annotateNode?.metadata?.content ? (
                    <CanvasNodeAnnotateDialog
                        dataUrl={annotateNode.metadata.content}
                        open={Boolean(annotateNode)}
                        initialAnnotations={annotateNode.metadata.annotations || EMPTY_ANNOTATIONS}
                        onClose={() => setAnnotateNodeId(null)}
                        onSave={(payload) => void saveAnnotateNode(annotateNode, payload)}
                        onInpaint={(payload) => void inpaintAnnotateNode(annotateNode, payload)}
                        onAddTextNode={(text) => addTextNodeFromAnnotate(annotateNode, text)}
                        onReplaceImage={() => handleUploadRequest(annotateNode.id)}
                    />
                ) : null}

                <CanvasTextEditDialog
                    open={Boolean(textEditNode)}
                    value={textEditNode?.metadata?.content || ""}
                    fontSize={textEditNode?.metadata?.fontSize || DEFAULT_CANVAS_FONT_SIZE}
                    onFontSizeChange={(fontSize) => {
                        if (!textEditNode) return;
                        handleFontSizeChange(textEditNode.id, fontSize);
                    }}
                    h3Optimize={textEditOptimizeOptions.h3Optimize}
                    violationOptimize={textEditOptimizeOptions.violationOptimize}
                    promptEdit={textEditOptimizeOptions.promptEdit}
                    changanFormat={textEditOptimizeOptions.changanFormat}
                    scheme04Format={textEditOptimizeOptions.scheme04Format}
                    onClose={() => setTextEditNodeId(null)}
                    onSave={(content) => {
                        if (!textEditNode) return;
                        syncTextNodeBody(textEditNode.id, content);
                    }}
                />

                <CanvasDraftSaveDialog
                    open={draftDialogOpen}
                    defaultName={draftMeta?.fileName?.replace(/\.zip$/i, "") || currentProject?.title || t("canvas.project.untitled")}
                    selectedFileName={
                        draftPickerDirectory
                            ? `${draftPickerDirectory.name}/${safeDraftFileName(draftMeta?.fileName?.replace(/\.zip$/i, "") || currentProject?.title || t("canvas.project.untitled"))}`
                            : draftPickerHandle?.name || (draftMeta?.folderName ? `${draftMeta.folderName}/${draftMeta.fileName}` : draftMeta?.fileName)
                    }
                    saving={draftSaving}
                    onClose={() => {
                        // 保存卡住时也允许关闭，并强制释放 saving 锁。
                        draftSavingRef.current = false;
                        setDraftSaving(false);
                        setDraftDialogOpen(false);
                    }}
                    onPickPath={handleDraftPickPath}
                    onConfirm={handleDraftConfirm}
                />

                <CanvasTextClipboardMenu />

                {splitNode?.metadata?.content ? <CanvasNodeSplitDialog dataUrl={splitNode.metadata.content} open={Boolean(splitNode)} onClose={() => setSplitNodeId(null)} onConfirm={(params) => void splitImageNode(splitNode!, params)} /> : null}

                {upscaleNode?.metadata?.content ? (
                    <CanvasNodeUpscaleDialog dataUrl={upscaleNode.metadata.content} open={Boolean(upscaleNode)} onClose={() => setUpscaleNodeId(null)} onConfirm={(params) => void upscaleImageNode(upscaleNode!, params)} />
                ) : null}

                {videoToolsNode && (videoToolsNode.metadata?.content || videoToolsNode.metadata?.storageKey) ? (
                    <CanvasNodeVideoToolsDialog
                        open={Boolean(videoToolsNode)}
                        videoUrl={videoToolsNode.metadata.content || ""}
                        videoStorageKey={videoToolsNode.metadata.storageKey}
                        config={effectiveConfig}
                        initialTab={videoToolsInitialTab}
                        onClose={() => setVideoToolsNodeId(null)}
                        onTrim={handleVideoTrim}
                        onFrame={handleVideoFrame}
                        onUpscale={handleVideoUpscale}
                        onScale={handleVideoScale}
                        onMissingConfig={() => openConfigDialog(true)}
                    />
                ) : null}

                {audioToolsNode?.metadata?.content ? (
                    <CanvasNodeAudioToolsDialog
                        open={Boolean(audioToolsNode)}
                        audioUrl={audioToolsNode.metadata.content}
                        canRestore={Boolean(audioToolsNode.metadata.audioHistory?.length)}
                        onClose={() => setAudioToolsNodeId(null)}
                        onTrim={handleAudioTrim}
                        onRestore={handleAudioRestore}
                    />
                ) : null}

                <CanvasNodeAudioMergeDialog
                    open={audioMergeOpen}
                    candidates={audioMergeCandidates}
                    selected={audioMergeSelected}
                    picking={audioMergePicking}
                    onSelectedChange={(next) => {
                        setAudioMergeSelected(next);
                        audioMergeSelectedRef.current = next;
                    }}
                    onPickingChange={(next) => {
                        setAudioMergePicking(next);
                        audioMergePickingRef.current = next;
                    }}
                    onClose={() => {
                        setAudioMergeOpen(false);
                        setAudioMergePicking(false);
                        audioMergePickingRef.current = false;
                    }}
                    onMerge={handleAudioMerge}
                />

                {mjUpscaleNode ? (
                    <CanvasNodeMjUpscaleDialog
                        open={Boolean(mjUpscaleNode)}
                        previewUrl={mjUpscaleNode.metadata?.content}
                        defaultIndex={mjUpscaleNode.metadata?.midjourneyIndex || mjUpscaleNode.metadata?.images?.find((image) => image.id === mjUpscaleNode.metadata?.primaryImageId)?.midjourneyIndex || 1}
                        onClose={() => setMjUpscaleNodeId(null)}
                        onConfirm={(index) => void midjourneyUpscaleImageNode(mjUpscaleNode, index)}
                    />
                ) : null}

                {scaleNode ? (
                    <CanvasNodeScaleDialog
                        open={Boolean(scaleNode)}
                        naturalWidth={resolveNodeMediaNaturalSize(scaleNode)?.width || scaleNode.metadata?.naturalWidth}
                        naturalHeight={resolveNodeMediaNaturalSize(scaleNode)?.height || scaleNode.metadata?.naturalHeight}
                        bytes={scaleNode.metadata?.bytes}
                        onClose={() => setScaleNodeId(null)}
                        onConfirm={(percent) => {
                            void scaleImageNodeDisplay(scaleNode, percent);
                        }}
                    />
                ) : null}

                {adjustNode?.metadata?.content ? <CanvasNodeAdjustDialog dataUrl={adjustNode.metadata.content} open={Boolean(adjustNode)} onClose={() => setAdjustNodeId(null)} onConfirm={(params) => void adjustImageNode(adjustNode!, params)} /> : null}

                <Modal title={t("canvas.projectPage.superResolve")} open={Boolean(superResolveNode?.metadata?.content)} centered footer={null} onCancel={() => setSuperResolveNodeId(null)}>
                    <div className="py-8 text-center text-base font-medium">{t("canvas.projectPage.notImplemented")}</div>
                </Modal>

                {angleNode?.metadata?.content ? <CanvasNodeAngleDialog dataUrl={angleNode.metadata.content} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void generateAngleNode(angleNode!, params)} /> : null}

                {panoramaNode?.metadata?.content ? (
                    <Suspense fallback={null}>
                        <CanvasNodePanoramaDialog dataUrl={panoramaNode.metadata.content} open={Boolean(panoramaNode)} onClose={() => setPanoramaNodeId(null)} onCapture={(payload) => void capturePanoramaShot(panoramaNode, payload)} />
                    </Suspense>
                ) : null}

                {/* 剪映直写：首次 / 授权失效时才打开（粘一次草稿路径 + 选一次草稿文件夹）。 */}
                <CanvasJianyingExportDialog
                    open={jianyingDialogOpen}
                    draftName={jianyingDialogMeta?.draftName || ""}
                    folderName={jianyingDialogMeta?.folderName || ""}
                    clipCount={jianyingDialogMeta?.clipCount || 0}
                    totalSeconds={jianyingDialogMeta?.totalSeconds || 0}
                    submitting={jianyingWriting}
                    onCancel={() => {
                        jianyingPendingRef.current = null;
                        jianyingTargetRef.current = null;
                        setJianyingDialogMeta(null);
                        setJianyingDialogOpen(false);
                    }}
                    onUsePackage={() => {
                        const pending = jianyingPendingRef.current;
                        jianyingPendingRef.current = null;
                        jianyingTargetRef.current = null;
                        setJianyingDialogMeta(null);
                        setJianyingDialogOpen(false);
                        if (pending) void packageJianyingPayload(pending);
                    }}
                    onSubmit={(target) => {
                        const pending = jianyingPendingRef.current;
                        if (!pending) return;
                        // 选完目录不等于能直接写：先过「重名闸门」，撞名会转去重名弹窗。
                        void startJianyingDirectWrite(pending, target);
                    }}
                />

                {/* 剪映直写：草稿目录里已经有同名文件夹（`节点名_MMDD`）→ 问覆盖还是换名。 */}
                <CanvasJianyingConflictDialog
                    open={Boolean(jianyingConflict)}
                    folderName={jianyingConflict?.folderName || ""}
                    draftName={jianyingConflict?.draftName || ""}
                    suggestedName={jianyingConflict?.suggestedName || ""}
                    submitting={jianyingWriting}
                    onCancel={() => {
                        jianyingPendingRef.current = null;
                        jianyingTargetRef.current = null;
                        setJianyingConflict(null);
                        setJianyingDialogMeta(null);
                    }}
                    onOverwrite={handleJianyingConflictOverwrite}
                    onRename={handleJianyingConflictRename}
                />

                <CanvasImagePreviewModal
                    open={Boolean(previewNodeId)}
                    src={previewContent || null}
                    title={previewNode?.title || t("canvas.projectPage.imageDetails")}
                    projectId={projectId}
                    fileName={previewContent ? `canvas-${previewNode?.type || "image"}-${previewNode?.id || "preview"}.${imageExtension(previewContent)}` : undefined}
                    info={
                        previewNode
                            ? (() => {
                                  const batchImage = previewImageId ? previewNode.metadata?.images?.find((image) => image.id === previewImageId) : null;
                                  return {
                                      title: previewNode.title,
                                      nodeId: previewNode.id,
                                      nodeType: previewNode.type,
                                      naturalWidth: batchImage?.naturalWidth || previewNode.metadata?.naturalWidth,
                                      naturalHeight: batchImage?.naturalHeight || previewNode.metadata?.naturalHeight,
                                      displayWidth: previewNode.width,
                                      displayHeight: previewNode.height,
                                      mimeType: batchImage?.mimeType || previewNode.metadata?.mimeType,
                                      bytes: batchImage?.bytes || previewNode.metadata?.bytes,
                                      model: modelOptionLabel(config, previewNode.metadata?.model || previewNode.metadata?.imageModel || "") || previewNode.metadata?.model || previewNode.metadata?.imageModel,
                                      prompt: previewNode.metadata?.prompt,
                                      status: batchImage?.status || previewNode.metadata?.status,
                                  };
                              })()
                            : null
                    }
                    onNodeContextMenu={(event) => {
                        if (!previewNode) return;
                        setSelectedNodeIds(new Set([previewNode.id]));
                        setSelectedConnectionId(null);
                        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId: previewNode.id });
                    }}
                    onClose={() => {
                        setPreviewNodeId(null);
                        setPreviewImageId(null);
                        setContextMenu(null);
                    }}
                />

                <Modal
                    title={t("canvas.projectPage.clearTitle")}
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>{t("common.cancel")}</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                {t("canvas.projectPage.clear")}
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">{t("canvas.projectPage.clearDescription")}</p>
                </Modal>

                <AssetPickerModal open={assetPickerOpen} onInsert={handleAssetInsert} onClose={() => setAssetPickerOpen(false)} />
            </section>
        </main>
    );
}
