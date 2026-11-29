/**
 * 公考刷题通用辅助增强组件（公安专业 + 行测通用）
 * 1. 审题选非词高亮警示（防止看漏“不正确/不属于/错误的是”）
 * 2. 选项排除法标记（按钮点击或右键选项划掉干扰项）
 * 3. 单题独立计时器（实时显示本题耗时，超时橙色预警）
 */
(function (global) {
    'use strict';

    const STYLE_ID = 'agy-exam-assist-style';
    const NEGATION_RE = /(不正确的是|不正确的一项|不属于的一项|不符合的一项|不恰当的一项|错误的一项|不属于|不符合|不恰当|不合理|不合法|不妥当|不准确|不能支持|不能削弱|不能推出|无法推出|不包括|错误的是|有误的是|无关的是|未体现|没有体现|说法错误|表述错误|理解错误|做法错误|不正确)/g;

    function ensureStyles() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = [
            '.ea-neg-mark {',
            '  background: #fff1f0;',
            '  color: #cf1322;',
            '  border-bottom: 2px solid #ff4d4f;',
            '  padding: 0 3px;',
            '  margin: 0 1px;',
            '  border-radius: 3px;',
            '  font-weight: 700;',
            '}',
            '.ea-opt-body { flex: 1; min-width: 0; }',
            '.ea-elim-btn {',
            '  margin-left: 12px;',
            '  padding: 2px 8px;',
            '  font-size: 12px;',
            '  line-height: 1.4;',
            '  border-radius: 4px;',
            '  border: 1px dashed #d9d9d9;',
            '  color: #8c8c8c;',
            '  background: transparent;',
            '  cursor: pointer;',
            '  flex-shrink: 0;',
            '  transition: all 0.15s;',
            '}',
            '.option-item:hover .ea-elim-btn { border-color: #bfbfbf; color: #595959; }',
            '.ea-elim-btn:hover { border-color: #fa8c16 !important; color: #d46b08 !important; background: #fff7e6; }',
            '.option-item.ea-eliminated { opacity: 0.52; background: #fafafa; border-style: dashed; }',
            '.option-item.ea-eliminated .ea-opt-body { text-decoration: line-through; color: #8c8c8c; }',
            '.option-item.ea-eliminated .ea-elim-btn {',
            '  border-color: #fa8c16;',
            '  border-style: solid;',
            '  color: #d46b08;',
            '  background: #fff7e6;',
            '}',
            '.ea-qtimer-badge {',
            '  font-family: monospace;',
            '  font-size: 12px;',
            '  padding: 2px 8px;',
            '  border-radius: 4px;',
            '  background: #f5f5f5;',
            '  color: #595959;',
            '  border: 1px solid #e8e8e8;',
            '  white-space: nowrap;',
            '}',
            '.ea-qtimer-badge.overtime {',
            '  background: #fff7e6;',
            '  color: #d46b08;',
            '  border-color: #ffd591;',
            '  font-weight: 600;',
            '}'
        ].join('\n');
        document.head.appendChild(style);
    }

    function buildMarkedFragment(text) {
        const frag = document.createDocumentFragment();
        const raw = String(text || '');
        let lastIndex = 0;
        NEGATION_RE.lastIndex = 0;
        let match;
        while ((match = NEGATION_RE.exec(raw)) !== null) {
            if (match.index > lastIndex) {
                frag.appendChild(document.createTextNode(raw.slice(lastIndex, match.index)));
            }
            const mark = document.createElement('mark');
            mark.className = 'ea-neg-mark';
            mark.title = '审题警示：注意本题为选非提问';
            mark.textContent = match[0];
            frag.appendChild(mark);
            lastIndex = match.index + match[0].length;
        }
        if (lastIndex < raw.length) {
            frag.appendChild(document.createTextNode(raw.slice(lastIndex)));
        }
        return frag;
    }

    /**
     * 纯文本题干安全渲染并高亮选非词（无 innerHTML，彻底免疫 XSS）
     */
    function renderPlainStem(containerEl, text, enabled = true) {
        ensureStyles();
        if (!containerEl) return;
        containerEl.textContent = '';
        if (!enabled) {
            containerEl.textContent = String(text || '');
            return;
        }
        containerEl.appendChild(buildMarkedFragment(text));
    }

    /**
     * 对已渲染（经服务端清洗）的富文本题干节点遍历文本节点并高亮选非词
     */
    function highlightInRichElement(rootEl, enabled = true) {
        ensureStyles();
        if (!rootEl || !enabled) return;
        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null);
        const targets = [];
        let node;
        while ((node = walker.nextNode())) {
            const parentTag = node.parentNode && node.parentNode.nodeName;
            if (parentTag === 'SCRIPT' || parentTag === 'STYLE' || parentTag === 'MARK') continue;
            NEGATION_RE.lastIndex = 0;
            if (NEGATION_RE.test(node.nodeValue || '')) {
                targets.push(node);
            }
        }
        targets.forEach(textNode => {
            const frag = buildMarkedFragment(textNode.nodeValue);
            if (textNode.parentNode) {
                textNode.parentNode.replaceChild(frag, textNode);
            }
        });
    }

    /**
     * 排除选项状态存储
     */
    function createEliminationStore() {
        const map = {};
        return {
            isEliminated(qKey, optIdx) {
                const s = map[String(qKey)];
                return Boolean(s && s.has(optIdx));
            },
            toggle(qKey, optIdx) {
                const k = String(qKey);
                if (!map[k]) map[k] = new Set();
                if (map[k].has(optIdx)) {
                    map[k].delete(optIdx);
                    return false;
                }
                map[k].add(optIdx);
                return true;
            },
            clearOption(qKey, optIdx) {
                const s = map[String(qKey)];
                if (s) s.delete(optIdx);
            },
            resetAll() {
                Object.keys(map).forEach(k => delete map[k]);
            }
        };
    }

    /**
     * 为单个选项 DOM 挂载排除按钮与右键排除快捷键
     */
    function enhanceOptionItem(optionEl, bodyEl, opts = {}) {
        ensureStyles();
        if (!optionEl || !bodyEl) return;
        const { eliminated = false, locked = false, onToggleEliminate } = opts;
        bodyEl.classList.add('ea-opt-body');
        if (eliminated && !locked) {
            optionEl.classList.add('ea-eliminated');
        }
        if (locked || typeof onToggleEliminate !== 'function') return;

        const btn = document.createElement('span');
        btn.className = 'ea-elim-btn';
        btn.setAttribute('role', 'button');
        btn.setAttribute('tabindex', '0');
        btn.title = eliminated ? '取消排除该选项（也可右键选项）' : '排除该干扰项（也可右键选项）';
        btn.textContent = eliminated ? '已排除' : '排除';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleEliminate();
        });
        btn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                onToggleEliminate();
            }
        });
        optionEl.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            onToggleEliminate();
        });
        optionEl.appendChild(btn);
    }

    function formatSec(sec) {
        const n = Math.max(0, Math.floor(Number(sec) || 0));
        const m = String(Math.floor(n / 60)).padStart(2, '0');
        const s = String(n % 60).padStart(2, '0');
        return `${m}:${s}`;
    }

    /**
     * 单题独立计时器
     */
    function createQuestionTimer(options = {}) {
        ensureStyles();
        const { badgeEl, overtimeSeconds = 55, isPausedFn = () => false } = options;
        const costMap = {};
        let activeKey = null;
        let timerId = null;

        function updateBadge() {
            if (!badgeEl) return;
            const sec = activeKey == null ? 0 : (costMap[activeKey] || 0);
            badgeEl.textContent = `本题 ${formatSec(sec)}`;
            badgeEl.classList.toggle('overtime', sec >= overtimeSeconds);
        }

        function ensureRunning() {
            if (timerId) return;
            timerId = setInterval(() => {
                if (isPausedFn() || activeKey == null) return;
                costMap[activeKey] = (costMap[activeKey] || 0) + 1;
                updateBadge();
            }, 1000);
        }

        return {
            switchTo(qKey) {
                activeKey = qKey == null ? null : String(qKey);
                if (activeKey != null && costMap[activeKey] === undefined) {
                    costMap[activeKey] = 0;
                }
                ensureRunning();
                updateBadge();
            },
            getSeconds(qKey) {
                return costMap[String(qKey)] || 0;
            },
            getAll() {
                return Object.assign({}, costMap);
            },
            stop() {
                if (timerId) {
                    clearInterval(timerId);
                    timerId = null;
                }
            },
            reset() {
                Object.keys(costMap).forEach(k => delete costMap[k]);
                updateBadge();
            }
        };
    }

    global.ExamAssist = {
        NEGATION_RE,
        renderPlainStem,
        highlightInRichElement,
        createEliminationStore,
        enhanceOptionItem,
        createQuestionTimer
    };
})(typeof window !== 'undefined' ? window : globalThis);
