/**
 * 公安专业知识图谱检索、2026新法变动预警与 AI 深度讲题服务
 * 数据源：项目根目录《公专考点提炼.md》（六大部分 + 附录 A/B/C）
 * AI 讲题缓存：${FENBI_DATA_DIR || data}/gongzhuan_explanations.json
 */
const fs = require('fs');
const path = require('path');
const aiScoreService = require('./aiScoreService');
const gongzhuanService = require('./gongzhuanService');

const KNOWLEDGE_MD_PATH = path.join(__dirname, '..', '..', '公专考点提炼.md');
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// 领域高区分度核心术语词典（命中给予额外权重，显著提升法条与警务实务检索准确度）
const DOMAIN_TERMS = [
    '治安管理处罚法', '行政处罚法', '行政强制法', '行政复议法', '行政诉讼法', '国家赔偿法',
    '人民警察法', '纪律条令', '警衔', '使用警械和武器条例', '训练条令', '监察法', '刑法', '刑事诉讼法',
    '继续盘问', '强制传唤', '口头传唤', '传唤', '询问查证', '拘传', '取保候审', '监视居住', '指定居所监视居住',
    '刑事拘留', '行政拘留', '逮捕', '先行拘留', '暂缓执行行政拘留', '不执行行政拘留', '中止执行',
    '当场处罚', '当场收缴', '听证', '法制审核', '治安调解', '治安和解', '涉案财物', '扣押', '收缴', '追缴',
    '正当防卫', '紧急避险', '犯罪中止', '犯罪未遂', '犯罪预备', '共同犯罪', '主犯', '从犯', '胁从犯', '教唆犯',
    '自首', '坦白', '立功', '累犯', '缓刑', '假释', '追诉时效', '袭警罪', '妨害公务罪', '抢劫', '盗窃', '诈骗', '侵占',
    '强制到案', '责令候查', '管护', '留置', '补充侦查', '附条件不起诉', '值班律师', '辨认', '技术侦查',
    '搜查', '检查', '鉴定', '回避', '管辖', '立案', '接处警', '110', '社区警务', '两队一室', '群防群治',
    '大型群众性活动', '娱乐场所', '突发事件', '舆情', '盘查', '车辆查控', '警械', '武器', '鸣枪警告',
    '停止执行职务', '禁闭', '辞退', '开除', '对党忠诚', '服务人民', '执法公正', '纪律严明', '党对公安工作的绝对领导'
];

const STOP_BIGRAMS = new Set([
    '下列', '选项', '关于', '正确', '错误', '属于', '不属', '符合', '不符', '可以', '应当', '不得',
    '公安', '机关', '人民', '警察', '民警', '某市', '某县', '派出', '出所', '做法', '说法', '表述',
    '材料', '根据', '规定', '法律', '有关', '以下', '哪项', '哪些', '行为', '人员', '情况', '问题',
    '工作', '处理', '进行', '采取', '决定', '其中', '自己', '他人', '一个', '一名', '二人', '两人'
]);

let parsedChunksCache = null;

function getExplanationsFile() {
    const dataDir = process.env.FENBI_DATA_DIR || path.join(__dirname, '../../data');
    return path.join(dataDir, 'gongzhuan_explanations.json');
}

function loadExplanationCache() {
    try {
        const fp = getExplanationsFile();
        if (fs.existsSync(fp)) {
            const raw = JSON.parse(fs.readFileSync(fp, 'utf-8'));
            return (raw && typeof raw === 'object') ? raw : {};
        }
    } catch (e) {
        console.error('[gongzhuanKnowledge] 读取讲题缓存失败:', e.message);
    }
    return {};
}

function saveExplanationCache(store) {
    try {
        const fp = getExplanationsFile();
        const dir = path.dirname(fp);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const keys = Object.keys(store);
        if (keys.length > 2000) {
            keys.sort((a, b) => String(store[a].updatedAt || '').localeCompare(String(store[b].updatedAt || '')));
            keys.slice(0, keys.length - 2000).forEach(k => delete store[k]);
        }
        fs.writeFileSync(fp, JSON.stringify(store, null, 2), 'utf-8');
    } catch (e) {
        console.error('[gongzhuanKnowledge] 写入讲题缓存失败:', e.message);
    }
}

function cleanMarkdownSnippet(lines, maxLen = 460) {
    const cleaned = [];
    for (const rawLine of lines) {
        let line = rawLine.trim();
        if (!line || /^\|?\s*[-:]+\s*\|/.test(line) || line === '---') continue;
        // Markdown 表格行转紧凑可读条目
        if (line.startsWith('|') && line.endsWith('|')) {
            const cells = line.slice(1, -1).split('|').map(c => c.trim()).filter(Boolean);
            if (cells.length === 0) continue;
            line = '• ' + cells.join(' ｜ ');
        }
        line = line
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/^#+\s*/, '')
            .replace(/^>\s*/, '');
        cleaned.push(line);
    }
    const joined = cleaned.join('\n').trim();
    if (joined.length <= maxLen) return joined;
    return joined.slice(0, maxLen).replace(/\n[^\n]*$/, '') + '……';
}

function extractTokens(text) {
    const str = String(text || '');
    const domainHits = new Set();
    for (const term of DOMAIN_TERMS) {
        if (str.includes(term)) domainHits.add(term);
    }
    const bigrams = new Set();
    const cjkRuns = str.match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for (const run of cjkRuns) {
        for (let i = 0; i < run.length - 1; i++) {
            const bg = run.slice(i, i + 2);
            if (!STOP_BIGRAMS.has(bg)) bigrams.add(bg);
        }
    }
    return { domainHits, bigrams };
}

function loadKnowledgeChunks() {
    if (parsedChunksCache) return parsedChunksCache;
    if (!fs.existsSync(KNOWLEDGE_MD_PATH)) {
        parsedChunksCache = [];
        return parsedChunksCache;
    }

    const lines = fs.readFileSync(KNOWLEDGE_MD_PATH, 'utf-8').split(/\r?\n/);
    const rawSections = [];
    let currentPart = '公专核心考点';
    let currentH2 = '';
    let currentH3 = '';
    let buffer = [];

    function flush() {
        if (!currentH2 || buffer.length === 0) {
            buffer = [];
            return;
        }
        if (/^(使用说明|总目录|本部分导读)$/.test(currentH2.trim())) {
            buffer = [];
            return;
        }
        const snippet = cleanMarkdownSnippet(buffer, 480);
        if (snippet.length >= 20) {
            const fullTitle = currentH3 ? `${currentH2} · ${currentH3}` : currentH2;
            const rawText = `${currentPart} ${fullTitle}\n${buffer.join('\n')}`;
            const { domainHits, bigrams } = extractTokens(rawText);
            rawSections.push({
                id: `kp_${rawSections.length + 1}`,
                partTitle: currentPart,
                title: fullTitle.replace(/【[^】]*】/g, '').trim(),
                badge: (fullTitle.match(/【([^】]+)】/) || [])[1] || '',
                snippet,
                domainHits,
                bigrams
            });
        }
        buffer = [];
    }

    for (const line of lines) {
        if (/^#\s+/.test(line)) {
            flush();
            currentPart = line.replace(/^#\s+/, '').trim();
            currentH2 = '';
            currentH3 = '';
        } else if (/^##\s+/.test(line)) {
            flush();
            currentH2 = line.replace(/^##\s+/, '').trim();
            currentH3 = '';
        } else if (/^###\s+/.test(line)) {
            if (buffer.length >= 10) {
                flush();
            }
            currentH3 = line.replace(/^###\s+/, '').trim();
        } else {
            buffer.push(line);
        }
    }
    flush();

    parsedChunksCache = rawSections;
    return parsedChunksCache;
}

/**
 * 2026.1.1 新《治安管理处罚法》 & 2025.6.1 新版《监察法》修法变动精准检测
 */
function detectNewLawAlerts(question) {
    if (!question) return [];
    const optionsText = ((question.accessories && question.accessories[0] && question.accessories[0].options) || []).join('\n');
    const text = `${question.material || ''}\n${question.content || ''}\n${optionsText}`;
    const alerts = [];

    const rules = [
        {
            id: 'zacf_police_station_fine',
            match: () => /派出所/.test(text) && /(罚款|500\s*元|1000\s*元|五百元|一千元|处罚权限)/.test(text),
            title: '2026新《治安管理处罚法》变化①：派出所罚款权限上调',
            detail: '公安派出所可以决定的罚款数额由旧法「500元以下」提高为「警告、1000元以下的罚款」。'
        },
        {
            id: 'zacf_spot_penalty',
            match: () => /(当场处罚|当场作出治安管理处罚|简易程序)/.test(text) && /(治安|罚款|200\s*元|500\s*元|二百元|五百元|一人|1名)/.test(text),
            title: '2026新《治安管理处罚法》变化②：治安当场处罚上限提高至500元',
            detail: '第119/120条：违反治安管理当场处罚罚款上限由「200元以下」提高为「500元以下」；可由1名民警作出，但必须全程同步录音录像。'
        },
        {
            id: 'zacf_spot_collect',
            match: () => /当场收缴/.test(text) && /(罚款|50\s*元|200\s*元|五十元|二百元|治安)/.test(text),
            title: '2026新《治安管理处罚法》变化③：当场收缴罚款提高至200元',
            detail: '第123条：治安管理当场收缴罚款数额标准由「50元以下」提高为「200元以下」（不当场收缴事后难以执行的除外），并新增电子支付缴纳渠道。'
        },
        {
            id: 'zacf_hearing_amount',
            match: () => /听证/.test(text) && /(治安|吊销|2000\s*元|4000\s*元|二千元|四千元|两千元|数额较大)/.test(text),
            title: '2026新《治安管理处罚法》变化④：治安听证罚款标准上调至4000元',
            detail: '第117条：治安处罚听证适用范围中的较大数额罚款明确为「对个人处4000元以上罚款」（旧法为2000元），且未成年人案件听证不公开举行。'
        },
        {
            id: 'zacf_case_duration',
            match: () => /(办案期限|办理治安案件的期限)/.test(text) || (/治安案件/.test(text) && /(30日|三十日|60日|六十日|90日|九十日)/.test(text) && /(延长|期限|办结)/.test(text)),
            title: '2026新《治安管理处罚法》变化⑤：治安办案期限最长90日（30+30+30）',
            detail: '第118条：治安案件办案期限由旧法「30日+延长30日（共60日）」调整为「30日+案情重大复杂延长30日+特殊情况再延30日（最长90日）」，鉴定与听证期间不计入。'
        },
        {
            id: 'zacf_summon_hours',
            match: () => /(传唤|询问查证)/.test(text) && /(8小时|八小时|12小时|十二小时|24小时|二十四小时)/.test(text) && !/拘传/.test(text),
            title: '2026新《治安管理处罚法》变化⑥：询问查证时限改为 8h / 12h / 24h 三档',
            detail: '第97条：治安传唤询问查证时间在一般不超过8小时、可拘留复杂案24小时之间，新增「涉案人数众多或违反治安管理行为人身份不明」经办案部门负责人批准可延长至12小时；办案场所询问须全程同步录音录像。'
        },
        {
            id: 'zacf_heavier_period',
            match: () => /(6个月内|六个月内|1年内|一年内)/.test(text) && /(受过治安管理处罚|违反治安管理)/.test(text),
            title: '2026新《治安管理处罚法》变化⑦：从重处罚前科期限由6个月延至1年',
            detail: '第22条：「曾受过治安管理处罚」从重处罚的期限由旧法「6个月内」延长为「1年内」。'
        },
        {
            id: 'zacf_minor_notify',
            match: () => /询问/.test(text) && /(不满16周岁|不满十六周岁|不满18周岁|不满十八周岁|未成年)/.test(text) && /(父母|监护人)/.test(text),
            title: '2026新《治安管理处罚法》变化⑧：询问未成年人通知监护人提至不满18周岁',
            detail: '第98条：询问违反治安管理的未成年人应当通知其父母或者其他监护人到场的年龄标准，由旧法「不满16周岁」扩大到「不满18周岁」。'
        },
        {
            id: 'zacf_detention_exception',
            match: () => /(不执行行政拘留|行政拘留不予执行)/.test(text) || (/行政拘留/.test(text) && /(十四周岁|14周岁|十六周岁|16周岁|七十周岁|70周岁)/.test(text)),
            title: '2026新《治安管理处罚法》变化⑨：不执行行政拘留新增“破冰”例外',
            detail: '第23条：已满14不满16周岁、已满16不满18周岁初次违反、70周岁以上不执行行政拘留新增例外——若「情节严重、影响恶劣」或「1年内2次以上违反治安管理」，依法可以执行行政拘留！'
        },
        {
            id: 'zacf_single_officer_recording',
            match: () => /(一名人民警察|1名人民警察|一名民警|1名民警|少于二人|不得少于两人)/.test(text) && /(调查|询问|检查|当场处罚|治安)/.test(text),
            title: '2026新《治安管理处罚法》第108条：新增1名民警执法例外与录音录像铁律',
            detail: '原则上调查/检查/当场处罚人民警察不得少于2人；新法允许特定简便情形由1名民警进行，但必须全程同步录音录像，未按规定录音录像的证据不得作为处罚根据。'
        },
        {
            id: 'zacf_defer_reconcile_seal',
            match: () => /(暂缓执行行政拘留|治安和解|违反治安管理记录)/.test(text),
            title: '2026新《治安管理处罚法》新增：治安和解、暂缓拘留扩容与记录封存',
            detail: '第9条新增治安和解（公安认可后不予处罚）；第126条暂缓执行拘留新增参加升学考试、子女出生、近亲属病危/死亡情形及临时出所；第136条建立违反治安管理记录封存制度。'
        },
        {
            id: 'jiancha_2025_measures',
            match: () => /(监察机关|监察委员会|监委|留置|管护|责令候查|强制到案)/.test(text),
            title: '2025.6.1新版《监察法》重大修改：四项人身自由措施与监警配合',
            detail: '新版《监察法》设强制到案（12h/24h）、责令候查（≤12月）、管护（7日内，可延1-3日）、留置（最长14个月）；技术调查、通缉、限制出境及省级以下留置看护勤务由监委决定、公安机关执行。'
        }
    ];

    for (const rule of rules) {
        if (rule.match()) {
            alerts.push({ id: rule.id, title: rule.title, detail: rule.detail });
        }
    }

    if (alerts.length > 0) {
        const src = String(question.source || '');
        const yearMatch = src.match(/20(1\d|2[0-5])/);
        if (yearMatch || Number(question.moduleId) <= 12) {
            alerts[0].legacyWarning = '提示：若本题源自2026年前旧真题，原书速查答案可能按旧法给出；2026年及以后实战考试请务必以2026.1.1新法标准作答！';
        }
    }

    return alerts;
}

/**
 * 检索与当前题目最相关的《公专考点提炼.md》考点卡片（纯本地毫秒级）
 */
function lookupQuestionKnowledge(question, topK = 3) {
    if (!question) return { cards: [], newLawAlerts: [] };
    const chunks = loadKnowledgeChunks();
    const optionsText = ((question.accessories && question.accessories[0] && question.accessories[0].options) || []).join(' ');
    const queryText = `${question.material || ''} ${question.content || ''} ${optionsText}`;
    const qTokens = extractTokens(queryText);

    const scored = [];
    for (const chunk of chunks) {
        let score = 0;
        const matchedTerms = [];
        for (const dt of qTokens.domainHits) {
            if (chunk.domainHits.has(dt)) {
                score += 6 + Math.min(4, Math.floor(dt.length / 2));
                matchedTerms.push(dt);
            }
        }
        let bgHits = 0;
        for (const bg of qTokens.bigrams) {
            if (chunk.bigrams.has(bg)) bgHits++;
        }
        score += bgHits * 1.2;
        if (chunk.badge && /重点|高频/.test(chunk.badge)) {
            score += 0.5;
        }
        if (score >= 3.5) {
            scored.push({
                id: chunk.id,
                partTitle: chunk.partTitle,
                title: chunk.title,
                badge: chunk.badge,
                snippet: chunk.snippet,
                matchedTerms: matchedTerms.slice(0, 6),
                score: Number(score.toFixed(1))
            });
        }
    }

    scored.sort((a, b) => b.score - a.score);
    return {
        cards: scored.slice(0, topK),
        newLawAlerts: detectNewLawAlerts(question)
    };
}

function getAnswerLetters(question) {
    if (!question || !question.hasAnswer || !question.correctAnswer) return '';
    if (Array.isArray(question.correctAnswer.choices)) {
        return question.correctAnswer.choices.map(i => LETTERS[i] || String(i + 1)).join('');
    }
    if (typeof question.correctAnswer.choice === 'number' && question.correctAnswer.choice >= 0) {
        return LETTERS[question.correctAnswer.choice] || '';
    }
    return '';
}

function buildOfflineExplanation(question, knowledge) {
    const ans = getAnswerLetters(question);
    const isScene = gongzhuanService.isSceneQuestion(question);
    const isMulti = question.qtype === 'multi' || (question.correctAnswer && Array.isArray(question.correctAnswer.choices) && question.correctAnswer.choices.length > 1);
    const qTypeLabel = isScene ? '情境不定项选择题' : (isMulti ? '多项选择题' : '单项选择题');

    const lines = [];
    lines.push(`【题型与答案】本题为${qTypeLabel}，${ans ? `参考答案为 ${ans}` : `原书标注「${question.answerNote || '答案待补'}」`}。`);

    if (knowledge.newLawAlerts && knowledge.newLawAlerts.length > 0) {
        lines.push('\n【2026 新法变动重点核对】');
        knowledge.newLawAlerts.forEach(a => {
            lines.push(`• ${a.title}：${a.detail}`);
            if (a.legacyWarning) lines.push(`  ⚠️ ${a.legacyWarning}`);
        });
    }

    if (knowledge.cards && knowledge.cards.length > 0) {
        lines.push('\n【关联《公专考点提炼》核心依据】');
        knowledge.cards.slice(0, 2).forEach((c, idx) => {
            const terms = c.matchedTerms.length ? `（命中关键词：${c.matchedTerms.join('、')}）` : '';
            lines.push(`${idx + 1}. [${c.partTitle}] ${c.title}${terms}`);
            lines.push(c.snippet);
        });
    } else {
        lines.push('\n【审题与复盘建议】建议结合题干主体权限（派出所 vs 县级以上公安机关）、程序时限与执法规范逐项排除绝对化或越权表述。');
    }

    return lines.join('\n');
}

/**
 * 调用配置的 LLM 结合《公专考点提炼.md》检索片段生成逐选项深度解析（支持持久化缓存与离线回退）
 */
async function explainQuestionWithAI(question, options = {}) {
    if (!question) throw new Error('题目不存在');
    const qid = String(question.id);
    const knowledge = lookupQuestionKnowledge(question, 3);
    const cacheStore = loadExplanationCache();

    if (!options.force && cacheStore[qid] && cacheStore[qid].explanation) {
        return {
            engine: cacheStore[qid].engine || 'llm',
            modelUsed: cacheStore[qid].modelUsed || '',
            cached: true,
            fallback: false,
            explanation: cacheStore[qid].explanation,
            knowledge
        };
    }

    const cfg = aiScoreService.getAIConfig();
    const isLocal = typeof cfg.baseURL === 'string' && (cfg.baseURL.includes('localhost') || cfg.baseURL.includes('127.0.0.1'));
    const hasLLM = Boolean((cfg.apiKey && cfg.apiKey.trim()) || isLocal);

    let fallback = false;
    let fallbackReason = '';

    if (hasLLM) {
        try {
            const url = aiScoreService.buildChatCompletionsUrl(cfg.baseURL);
            const optsList = ((question.accessories && question.accessories[0] && question.accessories[0].options) || [])
                .map((opt, i) => `${LETTERS[i] || (i + 1)}. ${opt}`)
                .join('\n');
            const ans = getAnswerLetters(question);
            const isScene = gongzhuanService.isSceneQuestion(question);
            const refCards = knowledge.cards.map((c, i) => `参考考点${i + 1}（${c.partTitle} - ${c.title}）：\n${c.snippet}`).join('\n\n');
            const lawAlerts = knowledge.newLawAlerts.map(a => `- ${a.title}：${a.detail}`).join('\n');

            const systemPrompt = [
                '你是资深招警考试（公安专业科目）辅导专家，熟悉2026年1月1日施行的修订后《治安管理处罚法》、2025年6月1日施行的新《监察法》以及《刑事诉讼法》《人民警察法》《公安机关办理行政/刑事案件程序规定》。',
                '请针对给定的公安专业真题输出清晰、干练、实战导向的中文解析，包含四个小节：',
                '1. 【核心考点】：一句话点明考查的法律条文或警务实务制度；',
                '2. 【正确选项精析】：说明为何选该项；若涉及2026新法修改且旧真题答案按旧法命制，必须醒目对比旧法原答案与2026新法现行标准；',
                '3. 【干扰项排错】：逐一指出其余选项错在哪里（如审批层级、期限数字、主体权限、程序先后等陷阱）；',
                '4. 【考场秒杀记忆】：总结1~2句口诀或易混对比。',
                '禁止编造法条条号，不确定具体条号时只陈述准确制度规则。'
            ].join('\n');

            const userPrompt = [
                `题型：${isScene ? '情境题（不定项选择）' : (question.qtype === 'multi' ? '多选题' : '单选题')}`,
                question.material ? `情境材料：\n${question.material}` : '',
                `题干：\n${question.content}`,
                `选项：\n${optsList}`,
                `原书参考答案：${ans || ('未给标准答案，批注：' + (question.answerNote || '无'))}`,
                lawAlerts ? `\n系统检测到的新法变动提示：\n${lawAlerts}` : '',
                refCards ? `\n《公专考点提炼》关联讲义片段：\n${refCards}` : ''
            ].filter(Boolean).join('\n\n');

            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${cfg.apiKey || 'dummy'}`
                },
                body: JSON.stringify({
                    model: cfg.model || 'deepseek-chat',
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt }
                    ],
                    temperature: 0.2,
                    max_tokens: 4000
                }),
                signal: AbortSignal.timeout(60000)
            });

            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                throw new Error(`HTTP ${res.status}${errText ? ': ' + errText.slice(0, 100) : ''}`);
            }
            const json = await res.json();
            const content = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
            if (!content || !content.trim()) {
                throw new Error('模型返回内容为空');
            }

            const explanation = content.trim();
            cacheStore[qid] = {
                engine: 'llm',
                modelUsed: cfg.model || 'external-llm',
                explanation,
                updatedAt: new Date().toISOString()
            };
            saveExplanationCache(cacheStore);

            return {
                engine: 'llm',
                modelUsed: cfg.model || 'external-llm',
                cached: false,
                fallback: false,
                explanation,
                knowledge
            };
        } catch (err) {
            fallback = true;
            fallbackReason = err && err.message ? err.message : String(err);
        }
    }

    return {
        engine: 'knowledge_base',
        modelUsed: '本地《公专考点提炼》检索引擎',
        cached: false,
        fallback,
        fallbackReason,
        explanation: buildOfflineExplanation(question, knowledge),
        knowledge
    };
}

module.exports = {
    loadKnowledgeChunks,
    detectNewLawAlerts,
    lookupQuestionKnowledge,
    explainQuestionWithAI,
    getExplanationsFile
};
