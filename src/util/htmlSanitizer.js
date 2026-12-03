/**
 * 服务端富文本白名单清洗：移除可执行标签、内联事件属性与危险协议，保留题干排版与图片标签。
 */
function sanitizeRichHtml(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .replace(/<(script|iframe|object|embed|style|form|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<(script|iframe|object|embed|style|form|meta|link)\b[^>]*\/?>/gi, '')
        .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s+(href|src|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi, '')
        // 粉笔图片多为协议相对 URL（//fb.fbstatic.cn/...）。本地 http 页面会解析成 http，
        // CDN 在该协议下偶发加载失败（部分图裂、部分正常），统一补 https 保证稳定加载。
        .replace(/(\b(?:src|href|data-src)\s*=\s*["'])\/\/([^"']+)(["'])/gi, '$1https://$2$3');
}

module.exports = { sanitizeRichHtml };
