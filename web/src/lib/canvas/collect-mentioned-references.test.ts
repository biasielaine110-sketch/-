import { describe, expect, it } from "vitest";

import { collectMentionedReferences, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";

function ref(partial: Partial<CanvasResourceReference> & Pick<CanvasResourceReference, "label" | "nodeId" | "kind">): CanvasResourceReference {
    return {
        id: partial.nodeId,
        title: partial.title || partial.label,
        active: true,
        ...partial,
    };
}

describe("collectMentionedReferences", () => {
    const images = [
        ref({ label: "图片1", nodeId: "img-1", kind: "image" }),
        ref({ label: "图片2", nodeId: "img-2", kind: "image" }),
        ref({ label: "图片10", nodeId: "img-10", kind: "image" }),
    ];

    it("does not treat 图片10 as 图片1", () => {
        const matched = collectMentionedReferences("请修改 @图片10 的光影", images);
        expect(matched.map((item) => item.nodeId)).toEqual(["img-10"]);
    });

    it("matches only the cited image among many links", () => {
        const matched = collectMentionedReferences("把图片2改成夜晚", images);
        expect(matched.map((item) => item.nodeId)).toEqual(["img-2"]);
    });

    it("supports Picture N aliases", () => {
        const matched = collectMentionedReferences("edit <Picture 2> softer", images);
        expect(matched.map((item) => item.nodeId)).toEqual(["img-2"]);
    });

    it("returns empty when nothing is cited", () => {
        expect(collectMentionedReferences("随便聊聊", images)).toEqual([]);
    });
});
