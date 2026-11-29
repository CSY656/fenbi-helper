/**
 * 公安专业刷题服务：读取本地题库 JSON，按套卷(module)取题。
 * 题库来源：桐哥讲公专《小题狂刷2027》下册真题 + 上册章节练习，视觉模型逐页转录整理。
 * 答案依据原书各套卷答案速查表核录；原书标注「无答案/争议/模糊」者 hasAnswer=false，前端不判对错并显示批注。
 */
const fs = require('fs');
const path = require('path');
const _ = require('lodash');

const BANK_PATH = path.join(__dirname, '..', '..', 'data', 'gongzhuan_questions.json');

let cache = null;

function loadBank() {
    if (cache) return cache;
    try {
        cache = JSON.parse(fs.readFileSync(BANK_PATH, 'utf-8'));
    } catch (e) {
        console.error('[gongzhuan] 读取题库失败:', e.message);
        cache = { modules: [], questions: [] };
    }
    return cache;
}

function reloadBank() {
    cache = null;
    return loadBank();
}

/**
 * 判定是否为公专「情境题（不定项选择题）」：
 * 1. 上册专项明确标记 qtype === 'scene'；
 * 2. 下册整套真题卷（moduleId 1~13）中带共享情境材料的第 71~100 题。
 */
function isSceneQuestion(q) {
    if (!q) return false;
    return q.qtype === 'scene' || Boolean(q.material && Number(q.moduleId) <= 13 && Number(q.num) >= 71);
}

/** 获取套卷分类列表，附每套题数 */
function getModules() {
    const bank = loadBank();
    return bank.modules.map(m => ({
        id: m.id,
        name: m.name,
        count: bank.questions.filter(q => String(q.moduleId) === String(m.id)).length
    }));
}

/**
 * 按套卷取题。
 * @param {object} params { moduleId, count, batch }
 */
function getQuestions(params = {}) {
    const bank = loadBank();
    let { moduleId, count = 0, batch = 0 } = params;
    let all = bank.questions.filter(q => String(q.moduleId) === String(moduleId));
    const batchNum = Math.max(0, Number.parseInt(batch, 10) || 0);
    all = _.cloneDeep(all);
    if (all.length > 1 && batchNum > 0) {
        const offset = batchNum % all.length;
        all = all.slice(offset).concat(all.slice(0, offset));
    }
    // count=0 表示全部
    const limit = Number.parseInt(count, 10) || 0;
    if (limit > 0) all = all.slice(0, limit);
    all = all.map((q, idx) => ({ ...q, idx: idx + 1 }));
    return {
        questions: all,
        total: bank.questions.filter(q => String(q.moduleId) === String(moduleId)).length
    };
}

/** 按题目 ID 获取单题详情 */
function getQuestionById(questionId) {
    if (!questionId) return null;
    const bank = loadBank();
    const found = bank.questions.find(q => String(q.id) === String(questionId));
    return found ? _.cloneDeep(found) : null;
}

/** 统计信息（含单选/多选/情境不定项精确拆分） */
function getStats() {
    const bank = loadBank();
    const sceneCount = bank.questions.filter(q => isSceneQuestion(q)).length;
    const multiCount = bank.questions.filter(q => !isSceneQuestion(q) && (q.qtype === 'multi' || (q.correctAnswer && Array.isArray(q.correctAnswer.choices) && q.correctAnswer.choices.length > 1))).length;
    const singleCount = bank.questions.length - sceneCount - multiCount;
    return {
        total: bank.questions.length,
        withAnswer: bank.questions.filter(q => q.hasAnswer).length,
        noAnswer: bank.questions.filter(q => !q.hasAnswer).length,
        single: singleCount,
        multi: multiCount,
        scene: sceneCount,
        modules: bank.modules.length
    };
}

module.exports = { getModules, getQuestions, getQuestionById, getStats, isSceneQuestion, reloadBank };
