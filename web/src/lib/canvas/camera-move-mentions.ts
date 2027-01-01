import { CANVAS_CAMERA_MOVES } from "@/constant/camera-moves";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";

export function cameraMoveMentionReferences(): CanvasResourceReference[] {
    return CANVAS_CAMERA_MOVES.map((item) => ({
        id: `camera-move:${item.id}`,
        nodeId: `camera-move:${item.id}`,
        kind: "camera",
        label: item.label,
        title: item.label,
        text: item.prompt,
        active: true,
    }));
}

export function promptContainsCameraMoveInstruction(prompt: string) {
    return /运镜[：:]/.test(String(prompt || ""));
}

export function cameraMovePromptUnlessInlined(prompt: string, cameraMoveId: unknown, buildPrompt: (id: unknown) => string) {
    if (promptContainsCameraMoveInstruction(prompt)) return "";
    return buildPrompt(cameraMoveId);
}

export function isCameraMoveMention(reference: Pick<CanvasResourceReference, "kind" | "id">) {
    return reference.kind === "camera" || String(reference.id || "").startsWith("camera-move:");
}

export function cameraMoveIdFromMention(reference: Pick<CanvasResourceReference, "id" | "nodeId">) {
    const raw = String(reference.id || reference.nodeId || "");
    return raw.startsWith("camera-move:") ? raw.slice("camera-move:".length) : "";
}
