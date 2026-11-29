/**
 * 公安专业刷题：做题进度与错题笔记本地持久化。
 * - 进度按「模块 + 模式」分桶，切换套卷/刷新页面后可恢复作答记录。
 * - answers / submitted / revealed 支持以题目 ID（如 "q:200192"）为键，同时向下兼容旧版整数题序下标。
 * - 笔记按题目 id 保存，交卷复盘时可记录错因，之后回到该题仍可见。
 * 数据文件：data/gongzhuan_progress.json（已被 .gitignore 保护）
 */
const fs = require('fs');
const path = require('path');

const MAX_ANSWERED = 500;      // 单桶最多记录题数
const MAX_NOTE_LEN = 5000;     // 单条笔记字数上限
const MAX_NOTES = 5000;        // 笔记总条数上限
const MAX_MODULES = 200;       // 模块桶上限
const MODES = ['practice', 'exam'];

function getDataFile() {
    const dataDir = process.env.FENBI_DATA_DIR || path.join(__dirname, '../../data');
    return path.join(dataDir, 'gongzhuan_progress.json');
}

function emptyStore() {
    return { progress: {}, notes: {}, lastMode: {} };
}

function loadStore() {
    try {
        const file = getDataFile();
        if (fs.existsSync(file)) {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (parsed && typeof parsed === 'object') {
                return {
                    progress: (parsed.progress && typeof parsed.progress === 'object') ? parsed.progress : {},
                    notes: (parsed.notes && typeof parsed.notes === 'object') ? parsed.notes : {},
                    lastMode: (parsed.lastMode && typeof parsed.lastMode === 'object') ? parsed.lastMode : {}
                };
            }
        }
    } catch (e) {
        console.error('[gongzhuanProgress] 读取进度失败:', e.message);
    }
    return emptyStore();
}

/**
 * 解析该套卷应使用的模式：URL 显式指定优先；否则用上次使用的模式；再否则 practice。
 * 这样在 exam 模式做完后直接刷新（URL 带或不带 mode）都能回到原模式看到进度。
 */
function resolveMode(moduleId, queryMode) {
    if (MODES.includes(String(queryMode))) return String(queryMode);
    const store = loadStore();
    const mid = String(moduleId);
    const remembered = store.lastMode[mid];
    if (MODES.includes(String(remembered))) return String(remembered);
    // 旧数据无 lastMode：哪个模式桶有作答记录就用哪个（兼容已做过的套卷）
    const answeredCount = mode => Object.keys((store.progress[bucketKey(mid, mode)] || {}).answers || {}).length;
    const examCount = answeredCount('exam');
    const practiceCount = answeredCount('practice');
    if (examCount > practiceCount) return 'exam';
    return 'practice';
}

function saveStore(store) {
    const file = getDataFile();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(store, null, 2), 'utf-8');
}

function normalizeMode(mode) {
    return MODES.includes(String(mode)) ? String(mode) : 'practice';
}

function normalizeId(id) {
    if (id === undefined || id === null || id === '') return null;
    const s = String(id).trim();
    return /^[0-9A-Za-z_-]{1,32}$/.test(s) ? s : null;
}

/** 校验并裁剪作答数组：仅保留 0-7 的整数选项下标，去重升序 */
function sanitizePicks(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    arr.forEach(v => {
        const n = Number(v);
        if (Number.isInteger(n) && n >= 0 && n <= 7 && !out.includes(n)) out.push(n);
    });
    return out.sort((a, b) => a - b);
}

/**
 * 归一化已提交/已查看答案标记列表：
 * - 新版按题目 ID 存储为 "q:<questionId>"（题序变动不串位）
 * - 向下兼容旧版 0..MAX_ANSWERED-1 的非负整数下标
 */
function sanitizeStateKeys(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
        if (out.length >= MAX_ANSWERED) break;
        if (typeof item === 'string' && item.startsWith('q:')) {
            const qid = normalizeId(item.slice(2));
            if (qid) {
                const token = `q:${qid}`;
                if (!out.includes(token)) out.push(token);
            }
            continue;
        }
        const n = Number(item);
        if (Number.isInteger(n) && n >= 0 && n < MAX_ANSWERED) {
            if (!out.includes(n)) out.push(n);
        }
    }
    return out;
}

function bucketKey(moduleId, mode) {
    return `${String(moduleId)}:${normalizeMode(mode)}`;
}

/** 读取某模块某模式的做题进度 */
function getProgress(moduleId, mode) {
    const store = loadStore();
    const b = store.progress[bucketKey(moduleId, mode)];
    if (!b) return { answers: {}, submitted: [], revealed: [], secondsElapsed: 0, examFinished: false, currentIndex: 0, updatedAt: null };
    return {
        answers: b.answers || {},
        submitted: Array.isArray(b.submitted) ? b.submitted : [],
        revealed: Array.isArray(b.revealed) ? b.revealed : [],
        secondsElapsed: Number(b.secondsElapsed) || 0,
        examFinished: Boolean(b.examFinished),
        currentIndex: Number(b.currentIndex) || 0,
        updatedAt: b.updatedAt || null
    };
}

/** 保存做题进度（answers 合并保留，避免页面卸载时的空状态 beacon 抹掉已做答案） */
function saveProgress(moduleId, mode, payload = {}) {
    const mid = normalizeId(moduleId);
    if (!mid) return { success: false, message: 'moduleId 非法' };
    const store = loadStore();
    const key = bucketKey(mid, mode);

    // 以旧答案为底，新提交里出现的题才覆盖；未出现的题保留旧值。
    // 这样 beforeunload 时空/部分状态不会清空整桶进度。
    const old = store.progress[key] || {};
    const answers = {};
    Object.keys(old.answers || {}).forEach(qid => {
        const picks = sanitizePicks(old.answers[qid]);
        if (picks.length > 0) answers[qid] = picks;
    });
    const raw = (payload.answers && typeof payload.answers === 'object') ? payload.answers : {};
    Object.keys(raw).slice(0, MAX_ANSWERED).forEach(qid => {
        const id = normalizeId(qid);
        if (!id) return;
        const picks = sanitizePicks(raw[qid]);
        if (picks.length > 0) answers[id] = picks;
    });

    // submitted/revealed 同样合并：空状态 beacon 不应抹掉已确认/已查看答案标记
    const mergeKeys = (oldList, newList) => {
        const seen = new Set();
        const out = [];
        [...sanitizeStateKeys(oldList), ...sanitizeStateKeys(newList)].forEach(k => {
            const sig = typeof k === 'string' ? k : `n:${k}`;
            if (seen.has(sig)) return;
            seen.add(sig);
            out.push(k);
        });
        return out;
    };

    store.progress[key] = {
        answers,
        submitted: mergeKeys(old.submitted, payload.submitted),
        revealed: mergeKeys(old.revealed, payload.revealed),
        secondsElapsed: Math.max(0, Math.min(864000, Number(payload.secondsElapsed) || 0)),
        examFinished: Boolean(payload.examFinished),
        currentIndex: Math.max(0, Math.min(MAX_ANSWERED, Number(payload.currentIndex) || 0)),
        updatedAt: new Date().toISOString()
    };
    store.lastMode[mid] = normalizeMode(mode);
    // 控制桶数量，淘汰最久未更新的
    const keys = Object.keys(store.progress);
    if (keys.length > MAX_MODULES) {
        keys.sort((a, b) => String(store.progress[a].updatedAt || '').localeCompare(String(store.progress[b].updatedAt || '')));
        keys.slice(0, keys.length - MAX_MODULES).forEach(k => delete store.progress[k]);
    }
    saveStore(store);
    return { success: true, answered: Object.keys(answers).length };
}

/** 清空某模块某模式的做题进度（重新作答） */
function clearProgress(moduleId, mode) {
    const mid = normalizeId(moduleId);
    if (!mid) return { success: false, message: 'moduleId 非法' };
    const store = loadStore();
    delete store.progress[bucketKey(mid, mode)];
    store.lastMode[mid] = normalizeMode(mode);
    saveStore(store);
    return { success: true };
}

/** 读取全部笔记 */
function getNotes() {
    return loadStore().notes;
}

/** 保存/删除单题笔记；text 为空表示删除 */
function saveNote(questionId, text) {
    const qid = normalizeId(questionId);
    if (!qid) return { success: false, message: 'questionId 非法' };
    const store = loadStore();
    const content = String(text == null ? '' : text).slice(0, MAX_NOTE_LEN).trim();
    if (!content) {
        delete store.notes[qid];
    } else {
        if (!store.notes[qid] && Object.keys(store.notes).length >= MAX_NOTES) {
            return { success: false, message: '笔记数量已达上限，请先清理部分笔记' };
        }
        store.notes[qid] = { text: content, updatedAt: new Date().toISOString() };
    }
    saveStore(store);
    return { success: true, deleted: !content };
}

module.exports = {
    getDataFile,
    getProgress,
    saveProgress,
    clearProgress,
    getNotes,
    saveNote,
    normalizeMode,
    resolveMode,
    sanitizePicks,
    sanitizeStateKeys
};
