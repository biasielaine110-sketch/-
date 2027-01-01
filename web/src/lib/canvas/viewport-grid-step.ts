/**
 * 无限画布网格的 LOD（层级细节）步长（2027-01-01 缩小后平移卡顿修复）。
 *
 * 背景：平移热路径不触发 React 重渲染，每帧直接改 gridLayer 的 backgroundPosition。
 * 但网格间距 = 48 * k 随缩放 k 线性变细，全屏平铺的格子数按 1/k² 暴涨：
 * k=1 时约 40×23=920 格，缩到 k=0.05 时 48*0.05=2.4px → 约 800×450=36 万格，
 * lines 模式每格还要画 2 条渐变线，平移每帧重绘几十万单元 → 浏览器卡死。
 *
 * 因此给屏幕网格间距设下限：低于下限时按 2 的幂放大「世界步长」，
 * 使屏幕间距回落 to ≥ 下限；世界步长始终是 48 的整数倍，网格线仍对齐世界坐标，
 * 平移时只是平滑滚动、密度恒定，与缩放无关。
 *
 * 纯函数、无 React 依赖，供 `atelier-canvas.tsx` 与探针共用。
 */

/** 世界坐标下的基础网格间距（px）。 */
export const GRID_BASE_WORLD_STEP = 48;
/** 屏幕上网格间距的最小像素值；低于此值就加稀世界步长。 */
export const GRID_MIN_SCREEN_PX = 24;

/** 按缩放给出「世界步长」：48 * 2^m，保证 世界步长 * k ≥ GRID_MIN_SCREEN_PX。 */
export function viewportGridWorldStep(k: number): number {
    const safeK = Number.isFinite(k) && k > 0 ? k : 1;
    let worldStep = GRID_BASE_WORLD_STEP;
    while (worldStep * safeK < GRID_MIN_SCREEN_PX) worldStep *= 2;
    return worldStep;
}

/** 按缩放给出「屏幕网格间距」（px = 世界步长 * k），恒 ≥ GRID_MIN_SCREEN_PX。 */
export function viewportGridScreenStep(k: number): number {
    return viewportGridWorldStep(k) * (Number.isFinite(k) && k > 0 ? k : 1);
}
