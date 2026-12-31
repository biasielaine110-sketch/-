import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { CanvasTextEditDialog, type CanvasTextEditDialogChanganFormat, type CanvasTextEditDialogH3Optimize, type CanvasTextEditDialogPromptEdit, type CanvasTextEditDialogScheme04Format, type CanvasTextEditDialogViolationOptimize } from "./canvas-text-edit-dialog";

type UseCanvasTextEditDialogOptions = {
    value: string;
    onChange?: (content: string) => void;
    title?: string;
    placeholder?: string;
    fontSize?: number;
    readOnly?: boolean;
    onFontSizeChange?: (fontSize: number) => void;
    /** 「h3 提示词优化」配置（图片 / 视频节点提示词弹窗才传）。 */
    h3Optimize?: CanvasTextEditDialogH3Optimize | null;
    /** 「违规优化」配置（同样只在图片 / 视频节点提示词弹窗里传）。 */
    violationOptimize?: CanvasTextEditDialogViolationOptimize | null;
    /** 「编辑提示词」配置（按用户反馈增量改，同样只在图片 / 视频节点提示词弹窗里传）。 */
    promptEdit?: CanvasTextEditDialogPromptEdit | null;
    /** 「长安异闻录格式」配置（转 14 章节模板，同样只在图片 / 视频节点提示词弹窗里传）。 */
    changanFormat?: CanvasTextEditDialogChanganFormat | null;
    /** 「转为方案04格式」配置（仅视频节点提示词弹窗）。 */
    scheme04Format?: CanvasTextEditDialogScheme04Format | null;
    /** 图片 / 视频提示词放大窗允许 @ 运镜。 */
    cameraMoveMentions?: boolean;
};

/** Shared double-click → popup text editor for any text field. */
export function useCanvasTextEditDialog({
    value,
    onChange,
    title,
    placeholder,
    fontSize,
    readOnly = false,
    onFontSizeChange,
    h3Optimize = null,
    violationOptimize = null,
    promptEdit = null,
    changanFormat = null,
    scheme04Format = null,
    cameraMoveMentions = false,
}: UseCanvasTextEditDialogOptions): {
    open: boolean;
    openEditor: () => void;
    closeEditor: () => void;
    handleDoubleClick: (event: ReactMouseEvent) => void;
    dialog: ReactNode;
} {
    const [open, setOpen] = useState(false);
    const openEditor = () => setOpen(true);
    const closeEditor = () => setOpen(false);

    const handleDoubleClick = (event: ReactMouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        openEditor();
    };

    const dialog = (
        <CanvasTextEditDialog
            open={open}
            value={value}
            title={title}
            placeholder={placeholder}
            fontSize={fontSize}
            readOnly={readOnly}
            onFontSizeChange={onFontSizeChange}
            h3Optimize={h3Optimize}
            violationOptimize={violationOptimize}
            promptEdit={promptEdit}
            changanFormat={changanFormat}
            scheme04Format={scheme04Format}
            cameraMoveMentions={cameraMoveMentions}
            onClose={closeEditor}
            onSave={readOnly ? undefined : onChange}
        />
    );

    return { open, openEditor, closeEditor, handleDoubleClick, dialog };
}
