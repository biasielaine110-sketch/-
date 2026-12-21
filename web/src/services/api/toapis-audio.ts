// 生成与健康检查共用同一官方入口，不把密钥发往文件域名。
export function toapisSeedAudioBase(base: string, model: string) {
    if (model.trim() !== "doubao-seed-audio-1-5") return "";
    const match = /^https:\/\/(?:(?:www|api)\.)?toapis\.(com|cn)(?:\/v1)?\/*$/i.exec(base.trim());
    return match ? `https://api.toapis.${match[1].toLowerCase()}` : "";
}
