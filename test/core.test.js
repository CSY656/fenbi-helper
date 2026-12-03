const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const aiScoreService = require('../src/service/aiScoreService');
const loginService = require('../src/service/loginService');
const exercisesResult = require('../src/service/exercisesResult');
const practiceService = require('../src/service/practiceService');
const ejs = require('ejs');

test('parseRawCookie 正确解析分号分隔 Cookie', () => {
    const items = loginService.parseRawCookie('userid=12345; fenbi_jwt=abc=def==; sid=xyz');
    assert.deepEqual(items, [
        { name: 'userid', value: '12345' },
        { name: 'fenbi_jwt', value: 'abc=def==' },
        { name: 'sid', value: 'xyz' }
    ]);
    assert.deepEqual(loginService.parseRawCookie(''), []);
});

test('maskApiKey 与 buildChatCompletionsUrl 格式正确', () => {
    assert.equal(aiScoreService.maskApiKey(''), '');
    assert.equal(aiScoreService.maskApiKey('123456'), '****');
    assert.equal(aiScoreService.maskApiKey('sk-1234567890abcd'), 'sk-1****abcd');

    assert.equal(
        aiScoreService.buildChatCompletionsUrl('https://api.deepseek.com'),
        'https://api.deepseek.com/v1/chat/completions'
    );
    assert.equal(
        aiScoreService.buildChatCompletionsUrl('https://api.openai.com/v1/'),
        'https://api.openai.com/v1/chat/completions'
    );
    assert.equal(
        aiScoreService.buildChatCompletionsUrl('https://example.com/v1/chat/completions'),
        'https://example.com/v1/chat/completions'
    );
});

test('saveAIConfig 脱敏返回并在未传入新 Key 时保留原密钥', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenbi-test-'));
    const prevEnv = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = tmpDir;

    try {
        const saved1 = aiScoreService.saveAIConfig({
            provider: 'deepseek',
            baseURL: 'https://api.deepseek.com',
            apiKey: 'sk-testsecret9988',
            model: 'deepseek-chat'
        });
        assert.equal(saved1.hasApiKey, true);
        assert.equal(saved1.maskedApiKey, 'sk-t****9988');
        assert.equal('apiKey' in saved1, false);

        // 只修改 model，不传 apiKey，应保留原密钥
        const saved2 = aiScoreService.saveAIConfig({ model: 'deepseek-reasoner' });
        assert.equal(saved2.model, 'deepseek-reasoner');
        assert.equal(saved2.hasApiKey, true);
        assert.equal(aiScoreService.getAIConfig().apiKey, 'sk-testsecret9988');

        // 显式清空
        const saved3 = aiScoreService.saveAIConfig({ clearApiKey: true });
        assert.equal(saved3.hasApiKey, false);
        assert.equal(aiScoreService.getAIConfig().apiKey, '');
    } finally {
        if (prevEnv === undefined) delete process.env.FENBI_DATA_DIR;
        else process.env.FENBI_DATA_DIR = prevEnv;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('extractAndParseJSON 与 validateEssayReport 校验与容错', () => {
    const parsed = aiScoreService.extractAndParseJSON('说明如下：\n```json\n{"totalScore": 16, "rating": "二类文上", "keypointsChecklist": []}\n```');
    assert.equal(parsed.totalScore, 16);

    const validated = aiScoreService.validateEssayReport(parsed, 20);
    assert.equal(validated.totalScore, 16);
    assert.equal(validated.maxScore, 20);
    assert.ok(validated.scoreBreakdown);

    assert.throws(() => aiScoreService.validateEssayReport({ rating: '缺少分数' }, 20));
});

test('buildGradingPrompt 注入 kaogong 批改协议与证据链字段', () => {
    const { buildGradingPrompt, GRADING_PROTOCOL } = require('../src/service/essayKnowledgeBase');
    assert.ok(GRADING_PROTOCOL.length >= 6);

    const { systemPrompt, userPrompt } = buildGradingPrompt({
        questionType: 'summary',
        questionTitle: '概括S市举措',
        questionRequirement: '不超过250字',
        materials: ['S市建立统一数据共享中枢。'],
        scoringPoints: ['数据共享（10分）'],
        userAnswer: '一、建立数据共享中枢。',
        maxScore: 20
    });
    // 协议核心条款进入 system prompt
    assert.ok(systemPrompt.includes('训练设计'));
    assert.ok(systemPrompt.includes('语义等价'));
    assert.ok(systemPrompt.includes('重复处罚'));
    assert.ok(systemPrompt.includes('材料使用边界'));
    // JSON 模板含证据链字段
    assert.ok(userPrompt.includes('materialEvidence'));
    assert.ok(userPrompt.includes('userExpression'));
    assert.ok(userPrompt.includes('"earned"'));
    // 旧版无出处扣分规则已移除
    assert.ok(!systemPrompt.includes('超出字数上限扣 1~2 分'));
});

test('buildGradingPrompt 缺材料时禁止猜测材料得分点', () => {
    const { buildGradingPrompt } = require('../src/service/essayKnowledgeBase');
    const { userPrompt } = buildGradingPrompt({
        questionType: 'summary',
        questionTitle: '无材料题',
        scoringPoints: ['不应出现的预设点（10分）'],
        userAnswer: '一、测试。',
        maxScore: 20
    });
    assert.ok(userPrompt.includes('不得猜测材料得分点'));
    assert.ok(!userPrompt.includes('不应出现的预设点'));
});

test('gradeEssay 在未配置外部密钥时使用内置知识库引擎，且外部失败时标记 fallback', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenbi-grade-'));
    const prevEnv = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = tmpDir;

    try {
        const kbResult = await aiScoreService.gradeEssay({
            questionId: 'sl-001',
            questionTitle: '测试题',
            questionType: 'summary',
            maxScore: 20,
            materials: ['S市推行流程重塑与集成化办理，推进数据共享和免证办。'],
            scoringPoints: ['流程重塑/集成化办理（4分）', '数据共享/免证办（4分）'],
            userAnswer: '一、推行流程重塑与集成化办理。二、推进数据共享和免证办。'
        });
        assert.equal(kbResult.engine, 'knowledge_base');
        assert.equal(kbResult.fallback, false);
        assert.ok(kbResult.report.totalScore >= 2);
        assert.equal(aiScoreService.getEssayHistory().length, 1);

        // 配置一个不可达的本地地址触发降级
        aiScoreService.saveAIConfig({
            baseURL: 'http://127.0.0.1:1',
            apiKey: 'sk-invalid-test',
            model: 'bad-model'
        });
        const fbResult = await aiScoreService.gradeEssay({
            questionId: 'sl-001',
            questionTitle: '测试降级',
            questionType: 'summary',
            maxScore: 20,
            materials: ['测试材料内容。'],
            userAnswer: '一、测试内容。'
        });
        assert.equal(fbResult.engine, 'knowledge_base');
        assert.equal(fbResult.fallback, true);
        assert.ok(fbResult.fallbackReason.length > 0);
    } finally {
        if (prevEnv === undefined) delete process.env.FENBI_DATA_DIR;
        else process.env.FENBI_DATA_DIR = prevEnv;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('本地申论评分识别明确采分短语，且不生成无关语言建议', () => {
    const materials = ['S市推行流程重塑与一件事集成化办理，建立统一数据共享中枢，推行电子证照，推进跨省通办，保留线下人工窗口。'];
    const fullAnswer = aiScoreService.gradeWithKnowledgeBase({
        maxScore: 20,
        materials,
        userAnswer: '一、流程重塑，推行一件事集成化办理。二、建立统一数据共享中枢。三、推行电子证照。四、推进“跨省通办”。五、保留线下人工窗口。',
        scoringPoints: [
            '流程重塑/一件事集成化办理，大幅压缩环节与审批时限（4分）',
            '打破数据壁垒/建立统一数据共享中枢，推进数据共享（4分）',
            '推行电子证照/电子印章应用，实现事项免证办（4分）',
            '推进跨区域/“跨省通办”，设立异地专窗（4分）',
            '保留线下人工窗口/提供上门帮办代办，弥合特殊群体数字鸿沟（4分）'
        ]
    });
    assert.equal(fullAnswer.totalScore, 20);
    assert.ok(fullAnswer.keypointsChecklist.every(point => point.hit));
    assert.deepEqual(fullAnswer.languageAndWording, []);
    // kaogong 证据链字段与优先修改任务
    assert.ok(fullAnswer.keypointsChecklist.every(point => point.materialEvidence && point.userExpression && point.earned > 0));
    assert.ok(fullAnswer.summaryComment.includes('训练估分'));
    assert.ok(fullAnswer.summaryComment.includes('优先修改任务'));

    const emptyAnswer = aiScoreService.gradeWithKnowledgeBase({
        maxScore: 20,
        materials,
        userAnswer: '一、这项工作很有意义。',
        scoringPoints: ['建立统一数据共享中枢（20分）']
    });
    assert.equal(emptyAnswer.keypointsChecklist[0].hit, false);
    assert.ok(emptyAnswer.totalScore < fullAnswer.totalScore);
    assert.ok(emptyAnswer.summaryComment.includes('建立统一数据共享中枢'));
});

test('本地申论评分缺材料时不猜测得分点、不给总分', () => {
    const report = aiScoreService.gradeWithKnowledgeBase({
        maxScore: 20,
        scoringPoints: ['建立统一数据共享中枢（20分）'],
        userAnswer: '一、建立统一数据共享中枢。'
    });
    assert.equal(report.totalScore, null);
    assert.deepEqual(report.keypointsChecklist, []);
    assert.equal(report.scoreBreakdown.keypointsMax, 0);
    assert.ok(report.rating.includes('缺材料'));
    assert.ok(report.summaryComment.includes('不猜测材料得分点'));
});

test('本地申论评分对大作文不给关键词估分，只给质性反馈', () => {
    const report = aiScoreService.gradeWithKnowledgeBase({
        questionType: 'essay',
        maxScore: 40,
        materials: ['求木之长者，必固其根本。'],
        scoringPoints: ['总论点立意准确深刻（10分）', '分论点层次分明且论据充分（12分）'],
        userAnswer: '固本培元，方能行稳致远。一、固思想之本。二、固科技之本。三、固治理之本。唯有夯实根基，方能行稳致远。'
    });
    assert.equal(report.totalScore, null);
    assert.deepEqual(report.keypointsChecklist, []);
    assert.ok(report.rating.includes('大作文'));
    assert.ok(report.summaryComment.includes('语义'));
    assert.ok(report.summaryComment.includes('接入大模型'));
    // 小题不受影响，仍正常估分
    const summary = aiScoreService.gradeWithKnowledgeBase({
        questionType: 'summary',
        maxScore: 20,
        materials: ['S市建立统一数据共享中枢。'],
        scoringPoints: ['建立统一数据共享中枢（20分）'],
        userAnswer: '一、建立统一数据共享中枢。'
    });
    assert.ok(summary.totalScore > 0);
});

test('validateEssayReport 补齐证据链字段并保留模型给出的 earned', () => {
    const validated = aiScoreService.validateEssayReport({
        totalScore: 12,
        keypointsChecklist: [
            { point: 'A', weight: 2, hit: true, materialEvidence: '材料1', userExpression: '原句A', earned: 1.5 },
            { point: 'B', weight: 2, hit: true },
            { point: 'C', weight: 2, hit: false }
        ]
    }, 20);
    assert.equal(validated.keypointsChecklist[0].earned, 1.5);
    assert.equal(validated.keypointsChecklist[0].materialEvidence, '材料1');
    // 旧格式：hit 无 earned 时按 weight 兜底，miss 为 0
    assert.equal(validated.keypointsChecklist[1].earned, 2);
    assert.equal(validated.keypointsChecklist[2].earned, 0);
    assert.equal(validated.keypointsChecklist[2].userExpression, '');
});

test('mapWithConcurrency 限制最大并发数且保持结果顺序', async () => {
    let active = 0;
    let maxSeen = 0;
    const inputs = [1, 2, 3, 4, 5, 6, 7, 8];
    const out = await exercisesResult.mapWithConcurrency(inputs, 3, async (n) => {
        active++;
        maxSeen = Math.max(maxSeen, active);
        await new Promise(r => setTimeout(r, 15));
        active--;
        return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70, 80]);
    assert.ok(maxSeen <= 3);
});

test('getXingceQuestions 离线支持 batch 轮换题目且 getXingceQuestionsWithMeta 返回来源状态', async () => {
    const batch0 = await practiceService.getXingceQuestions({ moduleId: 1, batch: 0 }, '');
    const batch1 = await practiceService.getXingceQuestions({ moduleId: 1, batch: 1 }, '');
    assert.equal(batch0.length, 2);
    assert.equal(batch1.length, 2);
    assert.notEqual(batch0[0].id, batch1[0].id);

    const meta = await practiceService.getXingceQuestionsWithMeta({ moduleId: 1, batch: 0 }, '');
    assert.equal(meta.sourceMode, 'local_no_cookie');
    assert.ok(meta.sourceMessage.length > 0);
    assert.equal(meta.questions.length, 2);

    // 即使 moduleId 是粉笔真实分类 ID（非 1..5），也能按 moduleName 精准切分模块
    const judge = await practiceService.getXingceQuestionsWithMeta({ moduleId: 656, moduleName: '判断推理', batch: 0 }, '');
    assert.equal(judge.questions.length, 2);
    assert.ok(judge.questions.every(q => q.moduleName.includes('判断')));

    const math = await practiceService.getXingceQuestionsWithMeta({ moduleId: 789, moduleName: '数量关系', batch: 0 }, '');
    assert.equal(math.questions.length, 1);
    assert.ok(math.questions.every(q => q.moduleName.includes('数量')));

    const politics = await practiceService.getXingceQuestionsWithMeta({ moduleId: 999, moduleName: '政治理论', batch: 0 }, '');
    assert.equal(politics.questions.length, 0);
    assert.equal(politics.sourceMode, 'local_empty');
    assert.ok(politics.sourceMessage.includes('不会使用其他科目题目代替'));
});

test('行测历史练习复用不会把常识判断误当成判断推理', async () => {
    const httpUtil = require('../src/util/httpUtil');
    const original = httpUtil.httpRequest;
    // 粉笔的 category-exercises 对不同分类返回同一批历史练习，只能靠练习名二次区分
    const exercises = [
        { id: 'a1', sheet: { name: '专项智能练习（常识判断）' } },
        { id: 'a2', sheet: { name: '专项智能练习（判断推理）' } }
    ];
    const questionById = {
        'q-cs': { id: 'q-cs', content: '下列关于我国新发展理念的表述，对应准确的是：' },
        'q-jd': { id: 'q-jd', content: '良法 : 善治' }
    };
    httpUtil.httpRequest = async function (opts) {
        if (/category-exercises/.test(opts.url)) {
            return { datas: exercises };
        }
        if (/exercises\/a1\/report/.test(opts.url)) {
            return { answers: [{ questionId: 'q-cs' }] };
        }
        if (/exercises\/a2\/report/.test(opts.url)) {
            return { answers: [{ questionId: 'q-jd' }] };
        }
        if (/solutions\?ids=/.test(opts.url)) {
            const ids = opts.url.split('ids=')[1].split(',');
            return ids.map(id => {
                const q = questionById[id];
                return {
                    id: q.id,
                    content: q.content,
                    accessories: [{ options: ['A', 'B', 'C', 'D'] }],
                    correctAnswer: { choice: 0 }
                };
            });
        }
        return null;
    };

    // practiceService 在加载时解构 httpRequest，替换后需重新加载模块才能捕获桩函数
    const psPath = require.resolve('../src/service/practiceService');
    const cachedPs = require.cache[psPath];
    delete require.cache[psPath];
    const practiceServiceUnderTest = require('../src/service/practiceService');

    try {
        const judge = await practiceServiceUnderTest.getXingceQuestionsWithMeta(
            { moduleId: 783924, moduleName: '判断推理', batch: 0 }, 'test-cookie');
        const common = await practiceServiceUnderTest.getXingceQuestionsWithMeta(
            { moduleId: 783921, moduleName: '常识判断', batch: 0 }, 'test-cookie');

        assert.equal(judge.sourceMode, 'online');
        assert.equal(common.sourceMode, 'online');
        assert.deepEqual(judge.questions.map(q => q.id), ['q-jd']);
        assert.deepEqual(common.questions.map(q => q.id), ['q-cs']);
    } finally {
        httpUtil.httpRequest = original;
        delete require.cache[psPath];
        require.cache[psPath] = cachedPs;
    }
});

test('行测知识点模式首屏无历史练习时用 type=3 专项组卷，不走已下线的搜索接口', async () => {
    const httpUtil = require('../src/util/httpUtil');
    const original = httpUtil.httpRequest;
    let postedType3 = false;
    let searchCalled = false;
    httpUtil.httpRequest = async function (opts) {
        // 历史练习为空 → 触发首屏兜底
        if (/category-exercises/.test(opts.url)) return { datas: [] };
        if (/ipad\/search/.test(opts.url)) { searchCalled = true; return null; }
        if (/xingce\/exercises/.test(opts.url) && opts.method === 'POST') {
            assert.ok(/type=3&keypointId=27139/.test(opts.body), '应按 type=3 专项组卷');
            postedType3 = true;
            return { key: 'kp-key', sheet: { name: '专项智能练习（判断推理）', questionIds: [8001, 8002] } };
        }
        if (/solutions\?ids=/.test(opts.url)) {
            return opts.url.split('ids=')[1].split(',').map(id => ({
                id: Number(id),
                content: '由此可以推出',
                accessories: [{ options: ['A', 'B', 'C', 'D'] }],
                correctAnswer: { choice: '1' },
                solution: '<p>解析</p>'
            }));
        }
        return null;
    };

    const psPath = require.resolve('../src/service/practiceService');
    const cachedPs = require.cache[psPath];
    delete require.cache[psPath];
    const svc = require('../src/service/practiceService');

    try {
        const r = await svc.getXingceQuestionsWithMeta({ moduleId: 27139, moduleName: '判断推理', batch: 0 }, 'test-cookie');
        assert.equal(r.sourceMode, 'online', '应在线拉题成功而非降级本地');
        assert.ok(r.sourceMessage.includes('专项组卷'), '提示应显示专项组卷');
        assert.ok(!r.sourceMessage.includes('拉取失败'), '不应出现拉取失败提示');
        assert.deepEqual(r.questions.map(q => q.id), [8001, 8002]);
        assert.equal(r.questions[0].correctAnswer.choice, 1);
        assert.equal(postedType3, true, '应调用 type=3 组卷接口');
        assert.equal(searchCalled, false, '不应再调用已下线的 ipad/search 接口');
    } finally {
        httpUtil.httpRequest = original;
        delete require.cache[psPath];
        require.cache[psPath] = cachedPs;
    }
});

test('行测首屏复用历史练习时跳过已做完的练习', async () => {
    const httpUtil = require('../src/util/httpUtil');
    const xingceDoneService = require('../src/service/xingceDoneService');
    const originalHttp = httpUtil.httpRequest;
    const originalDoneFile = process.env.FENBI_DATA_DIR;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenbi-done-'));
    process.env.FENBI_DATA_DIR = tmpDir;

    const exercises = [
        { id: 'old', sheet: { name: '专项智能练习（判断推理）' } },
        { id: 'fresh', sheet: { name: '专项智能练习（判断推理）' } }
    ];
    const reportByExercise = {
        old: [{ questionId: 'q-done' }],
        fresh: [{ questionId: 'q-new' }]
    };
    const questionById = {
        'q-done': { id: 'q-done', content: '良法 : 善治' },
        'q-new': { id: 'q-new', content: '由此可以推出' }
    };
    httpUtil.httpRequest = async function (opts) {
        if (/category-exercises/.test(opts.url)) return { datas: exercises };
        const reportMatch = /exercises\/(old|fresh)\/report/.exec(opts.url);
        if (reportMatch) return { answers: reportByExercise[reportMatch[1]] };
        if (/solutions\?ids=/.test(opts.url)) {
            return opts.url.split('ids=')[1].split(',').map(id => {
                const q = questionById[id];
                return { id: q.id, content: q.content, accessories: [{ options: ['A', 'B', 'C', 'D'] }], correctAnswer: { choice: 0 } };
            });
        }
        return null;
    };

    const psPath = require.resolve('../src/service/practiceService');
    const cachedPs = require.cache[psPath];
    delete require.cache[psPath];
    const ps = require('../src/service/practiceService');

    try {
        xingceDoneService.addDoneIds(['q-done']);
        const result = await ps.getXingceQuestionsWithMeta({ moduleId: 783924, moduleName: '判断推理', batch: 0 }, 'test-cookie');
        assert.equal(result.sourceMode, 'online');
        assert.deepEqual(result.questions.map(q => q.id), ['q-new']);
    } finally {
        httpUtil.httpRequest = originalHttp;
        delete require.cache[psPath];
        if (cachedPs) require.cache[psPath] = cachedPs;
        if (originalDoneFile === undefined) delete process.env.FENBI_DATA_DIR;
        else process.env.FENBI_DATA_DIR = originalDoneFile;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('loginService 会话持久化与清理', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenbi-sess-'));
    const prevEnv = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = tmpDir;

    try {
        assert.deepEqual(loginService.loadSession(), { cookie: '', user: null });
        loginService.saveSession('sess=abc; userid=1', { nick: '测试学员' });
        const loaded = loginService.loadSession();
        assert.equal(loaded.cookie, 'sess=abc; userid=1');
        assert.equal(loaded.user.nick, '测试学员');

        loginService.clearSession();
        assert.deepEqual(loginService.loadSession(), { cookie: '', user: null });
    } finally {
        if (prevEnv === undefined) delete process.env.FENBI_DATA_DIR;
        else process.env.FENBI_DATA_DIR = prevEnv;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('行测已做题记录持久化并过滤重复题目', () => {
    const xingceDoneService = require('../src/service/xingceDoneService');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fenbi-done-'));
    const prevEnv = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = tmpDir;

    try {
        assert.deepEqual([...xingceDoneService.loadDoneIds()], []);
        xingceDoneService.addDoneIds([1001, '1002', null]);

        const done = xingceDoneService.loadDoneIds();
        assert.ok(done.has('1001'));
        assert.ok(done.has('1002'));
        assert.ok(!done.has('null'));

        const questions = [{ id: 1001 }, { id: '1002' }, { id: 2001 }];
        assert.deepEqual(xingceDoneService.filterUndone(questions, done), [{ id: 2001 }]);
    } finally {
        if (prevEnv === undefined) delete process.env.FENBI_DATA_DIR;
        else process.env.FENBI_DATA_DIR = prevEnv;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('practice-xingce.ejs 缺少 currentBatch/sourceMode 时不抛 ReferenceError', async () => {
    const html = await ejs.renderFile(path.join(__dirname, '../src/views/practice-xingce.ejs'), {
        modules: [{ id: 1, name: '言语' }],
        currentModuleId: 1,
        questions: []
    });
    assert.ok(html.includes('const currentBatch = 0;'));
});

test('getEssayQuestionsWithMeta 无 Cookie 时返回本地题库与来源提示', async () => {
    const result = await practiceService.getEssayQuestionsWithMeta('all', '');
    assert.equal(result.sourceMode, 'local_no_cookie');
    assert.ok(result.sourceMessage.length > 0);
    assert.ok(result.questions.length >= 5);
    assert.ok(result.questions.every(q => !q.online));

    const filtered = await practiceService.getEssayQuestionsWithMeta('essay', '');
    assert.ok(filtered.questions.every(q => q.type === 'essay'));
});

test('getEssayQuestionsWithMeta 在线拉取失败时降级本地并标记原因', async () => {
    // 无效 Cookie 会触发在线接口失败或空结果，两种都不允许抛异常
    const result = await practiceService.getEssayQuestionsWithMeta('all', 'sid=invalid-test-cookie');
    assert.ok(['local_fallback', 'local_empty', 'online'].includes(result.sourceMode));
    assert.ok(result.questions.length >= 5); // 本地兜底始终保留
    assert.ok(result.sourceMessage.length > 0);
});

test('practice-essay.ejs 渲染在线题与来源提示不抛错且转义材料', async () => {
    const onlineQuestion = {
        id: 'fb-999',
        type: 'summary',
        typeName: '归纳概括',
        examName: '测试在线卷',
        title: '测试题干',
        requirement: '不超过250字',
        maxScore: 10,
        maxWords: 250,
        materials: ['材料内容<script>alert(1)</script>'],
        standardAnswer: '参考答案',
        scoringPoints: [],
        online: true
    };
    const html = await ejs.renderFile(path.join(__dirname, '../src/views/practice-essay.ejs'), {
        currentType: 'all',
        questionList: [onlineQuestion],
        currentQuestion: onlineQuestion,
        sourceMode: 'online',
        sourceMessage: '已连接粉笔在线题库'
    });
    assert.ok(html.includes('〔在线〕'));
    assert.ok(html.includes('已连接粉笔在线题库'));
    // 在线材料走转义输出（currentQ JSON 中的 <\/script> 转义形式不构成可执行标签）
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    // 选卷入口与弹层存在
    assert.ok(html.includes('openPaperPicker'));
    assert.ok(html.includes('paperPickerModal'));
    assert.ok(html.includes('/api/essay/paper-labels'));

    // 缺 sourceMode 时（旧调用方式）也不抛 ReferenceError
    const html2 = await ejs.renderFile(path.join(__dirname, '../src/views/practice-essay.ejs'), {
        currentType: 'all',
        questionList: [onlineQuestion],
        currentQuestion: onlineQuestion
    });
    assert.ok(html2.includes('本地精选真题库'));

    // 在线材料带真实给定资料序号，按 ordinal 显示而非重新编号
    const numberedQuestion = {
        ...onlineQuestion,
        id: 'fb-1002',
        materials: [{ ordinal: 3, content: '第三段资料' }],
        paperId: '7977315'
    };
    const html3 = await ejs.renderFile(path.join(__dirname, '../src/views/practice-essay.ejs'), {
        currentType: 'all',
        questionList: [numberedQuestion],
        currentQuestion: numberedQuestion,
        activePaperId: '7977315'
    });
    assert.ok(html3.includes('给定资料 3'));
    assert.ok(html3.includes('data-ordinal="3"'));
    // 题型切换保留当前卷
    assert.ok(html3.includes('type=all&amp;paperId=7977315'));
    // 切题入口存在
    assert.ok(html3.includes('questionNav'));
    assert.ok(html3.includes('下一题 →'));
});

test('getEssayQuestionById 对失效题号返回 null 而非静默跳转到第一题', () => {
    assert.equal(practiceService.getEssayQuestionById('fb-not-exist-99999'), null);
});

test('在线申论多卷累积：加载新卷后仍可切换到已加载旧卷的题目', async () => {
    const httpUtil = require('../src/util/httpUtil');
    const original = httpUtil.httpRequest;
    // 构造两套卷，材料各带序号；mock 粉笔整卷接口链路
    const PAPERS = {
        '111': { questions: [{ id: 9001, content: '<p>请根据给定资料1，谈谈A。</p>' }] },
        '222': { questions: [{ id: 9002, content: '<p>请根据给定资料1，谈谈B。</p>' }] }
    };
    const byStaticUrl = {};
    httpUtil.httpRequest = async function (opts) {
        if (/papers\/v2/.test(opts.url)) {
            const list = Object.keys(PAPERS).map(id => ({ id, name: '卷' + id }));
            return { list, pageInfo: { totalPage: 1 } };
        }
        if (/shenlun\/exercises\?/.test(opts.url)) {
            const m = opts.body.match(/paperId=(\d+)/);
            return { key: 'key-' + (m && m[1]) };
        }
        if (/getExercise\?/.test(opts.url)) {
            const m = opts.url.match(/key=key-(\d+)/);
            return { name: '卷' + (m && m[1]), staticUrl: { urls: ['https://static.test/' + (m && m[1])] } };
        }
        if (/static\.test\//.test(opts.url)) {
            const m = opts.url.match(/static\.test\/(\d+)/);
            const paper = PAPERS[m && m[1]];
            if (!paper) return null;
            return {
                questions: paper.questions,
                materials: [{ globalId: 'g1', content: '<p>资料一</p>' }],
                card: { children: [{ children: paper.questions.map(() => ({ nodeType: 2, materialKeys: ['g1'] })) }] }
            };
        }
        if (/shenlun\/solutions\?/.test(opts.url)) return [];
        return null;
    };

    const psPath = require.resolve('../src/service/practiceService');
    const cachedPs = require.cache[psPath];
    delete require.cache[psPath];
    const svc = require('../src/service/practiceService');

    try {
        const r1 = await svc.getEssayQuestionsWithMeta('all', 'cookie', { paperId: '111' });
        const r2 = await svc.getEssayQuestionsWithMeta('all', 'cookie', { paperId: '222' });
        const onlineIds = r2.questions.filter(q => q.online).map(q => q.id);
        assert.ok(onlineIds.includes('fb-9001'), '加载卷222后仍应保留卷111的题目');
        assert.ok(onlineIds.includes('fb-9002'), '应包含当前卷222的题目');
        assert.ok(r2.loadedPapers.some(p => p.id === '111'));
        assert.ok(r2.loadedPapers.some(p => p.id === '222'));
        assert.equal(svc.getEssayQuestionById('fb-9001').id, 'fb-9001');
    } finally {
        httpUtil.httpRequest = original;
        delete require.cache[psPath];
        require.cache[psPath] = cachedPs;
    }
});

test('fetchShenlunLabels/LabelPapers 无 Cookie 时抛错而不返回假数据', async () => {
    // 空 Cookie 调用在线接口应失败（401），由路由层转成明确错误信息
    await assert.rejects(() => practiceService.fetchShenlunLabels(''));
    await assert.rejects(() => practiceService.fetchShenlunLabelPapers(101, ''));
});

// ==================== 公安专业：做题进度与错题笔记 ====================
function withTempDataDir(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gz-progress-'));
    const prev = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = dir;
    const svcPath = require.resolve('../src/service/gongzhuanProgressService');
    delete require.cache[svcPath];
    const svc = require('../src/service/gongzhuanProgressService');
    try {
        return fn(svc, dir);
    } finally {
        if (prev === undefined) delete process.env.FENBI_DATA_DIR; else process.env.FENBI_DATA_DIR = prev;
        delete require.cache[svcPath];
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('公安专业进度按模块+模式分桶保存，切换后互不覆盖', () => {
    withTempDataDir((svc) => {
        svc.saveProgress(1, 'practice', { answers: { 200001: [0], 200002: [1, 2] }, secondsElapsed: 30, currentIndex: 1 });
        svc.saveProgress(2, 'practice', { answers: { 200097: [3] } });
        svc.saveProgress(1, 'exam', { answers: { 200001: [2] }, examFinished: true, secondsElapsed: 120 });

        const p1 = svc.getProgress(1, 'practice');
        assert.deepEqual(p1.answers, { 200001: [0], 200002: [1, 2] });
        assert.equal(p1.secondsElapsed, 30);
        assert.equal(p1.currentIndex, 1);
        assert.equal(p1.examFinished, false);

        // 切到别的模块再切回来，原记录仍在
        assert.deepEqual(svc.getProgress(2, 'practice').answers, { 200097: [3] });
        assert.deepEqual(svc.getProgress(1, 'practice').answers, { 200001: [0], 200002: [1, 2] });
        // 同模块不同模式互不干扰
        assert.deepEqual(svc.getProgress(1, 'exam').answers, { 200001: [2] });
        assert.equal(svc.getProgress(1, 'exam').examFinished, true);
    });
});

test('公安专业进度裁剪非法输入并支持清空', () => {
    withTempDataDir((svc) => {
        const r = svc.saveProgress(3, 'practice', {
            answers: { 200192: [0, 0, 9, -1, 'x', 2], 'bad id!': [1], 200193: [] },
            submitted: [1, 1, -5, 'a', 3],
            secondsElapsed: -10,
            currentIndex: 99999
        });
        assert.equal(r.success, true);
        const p = svc.getProgress(3, 'practice');
        assert.deepEqual(p.answers, { 200192: [0, 2] }, '应去重、剔除越界与非数字，空作答不记录');
        assert.deepEqual(p.submitted, [1, 3]);
        assert.equal(p.secondsElapsed, 0);
        assert.ok(p.currentIndex <= 500);
        assert.equal(svc.saveProgress('', 'practice', {}).success, false);
        assert.equal(svc.clearProgress(3, 'practice').success, true);
        assert.deepEqual(svc.getProgress(3, 'practice').answers, {});
    });
});

test('公安专业笔记可保存/更新/删除，且与做题进度独立', () => {
    withTempDataDir((svc) => {
        svc.saveProgress(1, 'exam', { answers: { 200001: [0] }, examFinished: true });
        assert.equal(svc.saveNote(200001, '错因：混淆了传唤与拘传').success, true);
        assert.equal(svc.getNotes()['200001'].text, '错因：混淆了传唤与拘传');
        svc.saveNote(200001, '补充：时限12小时');
        assert.equal(svc.getNotes()['200001'].text, '补充：时限12小时');
        // 清空进度不应删除笔记
        svc.clearProgress(1, 'exam');
        assert.ok(svc.getNotes()['200001'], '清空作答记录后笔记应保留');
        // 空文本即删除
        assert.equal(svc.saveNote(200001, '   ').deleted, true);
        assert.equal(svc.getNotes()['200001'], undefined);
        assert.equal(svc.saveNote('bad id!', 'x').success, false);
        // 超长文本被截断而非报错
        const long = 'a'.repeat(6000);
        assert.equal(svc.saveNote(200002, long).success, true);
        assert.equal(svc.getNotes()['200002'].text.length, 5000);
    });
});

test('公安专业题库表格均已转为图片且无残留分隔符或串题材料', () => {
    const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/gongzhuan_questions.json'), 'utf-8'));
    const byId = new Map(bank.questions.map(q => [q.id, q]));

    for (const q of bank.questions) {
        const txt = `${q.material || ''}\n${q.content || ''}`;
        assert.equal(/[|｜\t]/.test(txt), false, `题目 ${q.id} 仍含纯文本表格分隔符`);
        for (const fig of (q.figures || [])) {
            const fp = path.join(__dirname, '../src/views/js', fig.src);
            assert.equal(fs.existsSync(fp), true, `题目 ${q.id} 引用的图片不存在: ${fig.src}`);
        }
    }

    // 回归：201022（2026多省联考第70题）应已改为原书表格图片且无纯文本表格
    const q70 = byId.get(201022);
    assert.ok(q70 && q70.figures && q70.figures.length === 1);
    assert.equal(q70.figures[0].src, '/gz_figs/down13_p281_f1.jpg');
    assert.ok(!q70.content.includes('人员姓名'));

    // 回归：200943 应同时带表1和表2图片；串题材料 m06_M1/m09_M1/m10_M1 不应再泄漏
    const q86 = byId.get(200943);
    assert.equal(q86.figures.length, 2);
    assert.equal(byId.get(200679).material, null);
    assert.equal(byId.get(200772).material, null);
});

test('practice-gongzhuan.ejs 渲染含表格图片的题目不抛错', async () => {
    const gongzhuanService = require('../src/service/gongzhuanService');
    const mod13 = gongzhuanService.getQuestions({ moduleId: 13 });
    const html = await ejs.renderFile(path.join(__dirname, '../src/views/practice-gongzhuan.ejs'), {
        modules: gongzhuanService.getModules(),
        currentModuleId: 13,
        questions: mod13.questions,
        total: mod13.total,
        withAnswer: 100,
        initialMode: 'practice',
        savedProgress: {},
        savedNotes: {}
    });
    assert.ok(html.includes('/gz_figs/down13_p281_f1.jpg'));
    assert.ok(html.includes("contentEl.parentNode.insertBefore(figBox, document.getElementById('optionsList'))"));
    assert.ok(html.includes('情境题·不定项'));
    assert.ok(html.includes('/exam-assist.js'));
});

// ==================== P0 & P1(A/C/D) 新增能力回归测试 ====================

test('sanitizeRichHtml 剥离脚本/内联事件/危险协议并保留正常排版与图片', () => {
    const { sanitizeRichHtml } = require('../src/util/htmlSanitizer');
    const dirty = '<p>题干<img src="https://img.test/a.png" onerror="alert(1)"></p><script>evil()</script><a href="javascript:alert(2)">链接</a>';
    const clean = sanitizeRichHtml(dirty);
    assert.equal(clean.includes('<script'), false);
    assert.equal(clean.includes('onerror'), false);
    assert.equal(clean.includes('javascript:'), false);
    assert.equal(clean.includes('<img src="https://img.test/a.png">'), true);
});

test('sanitizeRichHtml 把协议相对图片URL补成 https，避免本地http页裂图', () => {
    const { sanitizeRichHtml } = require('../src/util/htmlSanitizer');
    const raw = '<p><img width="151px" src="//fb.fbstatic.cn/api/tarzan/images/a.png?width=700" /></p>'
        + '<img src="//fb.fenbike.cn/api/tarzan/images/b.png?width=700" />';
    const clean = sanitizeRichHtml(raw);
    assert.equal(clean.includes('src="https://fb.fbstatic.cn/api/tarzan/images/a.png?width=700"'), true);
    assert.equal(clean.includes('src="https://fb.fenbike.cn/api/tarzan/images/b.png?width=700"'), true);
    assert.equal(clean.includes('src="//'), false, '不应残留协议相对URL');
    // 已是绝对 https / http 的不被改写
    assert.equal(sanitizeRichHtml('<img src="https://x.test/a.png">'), '<img src="https://x.test/a.png">');
    assert.equal(sanitizeRichHtml('<img src="http://x.test/a.png">'), '<img src="http://x.test/a.png">');
});

test('validateBaseUrl 拦截非法协议与云元数据地址 SSRF', () => {
    const aiSvc = require('../src/service/aiScoreService');
    assert.equal(aiSvc.validateBaseUrl('https://api.deepseek.com/'), 'https://api.deepseek.com');
    assert.equal(aiSvc.validateBaseUrl('http://localhost:11434/v1/'), 'http://localhost:11434/v1');
    assert.throws(() => aiSvc.validateBaseUrl('file:///etc/passwd'), /仅支持 http 或 https/);
    assert.throws(() => aiSvc.validateBaseUrl('http://169.254.169.254/latest/meta-data'), /受限元数据/);
    assert.throws(() => aiSvc.validateBaseUrl('http://0.0.0.0:8080/v1'), /受限元数据|未指定/);
});

test('公安专业题库无重复前置题号与尾缀题型泄露，且情境题统计准确', () => {
    const gzSvc = require('../src/service/gongzhuanService');
    gzSvc.reloadBank();
    const stats = gzSvc.getStats();
    assert.equal(stats.total, stats.single + stats.multi + stats.scene);
    assert.ok(stats.scene >= 300, '应准确识别上册与下册第71题后的情境不定项题');

    const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/gongzhuan_questions.json'), 'utf-8'));
    for (const q of bank.questions) {
        const c = q.content || '';
        if (q.num !== undefined && q.num !== null) {
            const dupRe = new RegExp('^\\s*' + String(q.num) + '[\\.、．]\\s*');
            assert.equal(dupRe.test(c), false, `题目 ${q.id} 仍含重复题号前缀: ${c.slice(0, 20)}`);
        }
        assert.equal(/[（(]\s*(?:单选|多选|不定项|单选题|多选题|不定项选择题)\s*[）)]\s*$/.test(c), false, `题目 ${q.id} 仍含尾缀题型标签`);
    }
});

test('公安专业进度支持按题目 ID (q:xxx) 存储 submitted 与 revealed 并兼容旧下标', () => {
    withTempDataDir((svc) => {
        const res = svc.saveProgress(13, 'practice', {
            answers: { 201022: [0, 2] },
            submitted: ['q:201022', 'q:201022', 2, -1, 'bad!'],
            revealed: ['q:201023', 0]
        });
        assert.equal(res.success, true);
        const p = svc.getProgress(13, 'practice');
        assert.deepEqual(p.submitted, ['q:201022', 2]);
        assert.deepEqual(p.revealed, ['q:201023', 0]);
    });
});

test('公专考点检索引擎命中《公专考点提炼.md》、触发2026新法预警并支持AI讲题缓存与降级', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gz-kp-'));
    const prevDir = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = dir;
    const kpPath = require.resolve('../src/service/gongzhuanKnowledgeService');
    const aiPath = require.resolve('../src/service/aiScoreService');
    delete require.cache[kpPath];
    delete require.cache[aiPath];
    const aiSvc = require('../src/service/aiScoreService');
    const kpSvc = require('../src/service/gongzhuanKnowledgeService');

    const sampleQ = {
        id: 990001,
        moduleId: 5,
        num: 12,
        qtype: 'single',
        hasAnswer: true,
        source: '2024年联考真题',
        content: '某公安派出所对违反治安管理的张某当场处罚，关于派出所罚款权限与当场收缴数额，下列说法不正确的是：',
        accessories: [{ options: ['派出所可处500元以下罚款', '当场处罚罚款200元以下', '当场收缴50元以下', '不执行行政拘留'] }],
        correctAnswer: { choice: 0 }
    };

    try {
        const chunks = kpSvc.loadKnowledgeChunks();
        assert.ok(chunks.length > 80, '应解析出丰富的《公专考点提炼》章节块');

        const lookup = kpSvc.lookupQuestionKnowledge(sampleQ, 3);
        assert.ok(lookup.cards.length > 0, '应检索到关联考点卡片');
        const alertIds = lookup.newLawAlerts.map(a => a.id);
        assert.ok(alertIds.includes('zacf_police_station_fine'), '应触发派出所罚款500→1000元新法预警');
        assert.ok(alertIds.includes('zacf_spot_penalty'), '应触发当场处罚200→500元新法预警');
        assert.ok(alertIds.includes('zacf_spot_collect'), '应触发当场收缴50→200元新法预警');
        assert.ok(lookup.newLawAlerts[0].legacyWarning, '2026年前旧真题应附带新旧法作答提示');

        // 未配置 API Key 时走本地考点引擎精析
        const offlineRes = await kpSvc.explainQuestionWithAI(sampleQ);
        assert.equal(offlineRes.engine, 'knowledge_base');
        assert.ok(offlineRes.explanation.includes('2026 新法变动重点核对'));

        // 配置 API Key 并模拟外部 LLM 返回后，应写入缓存并在二次请求时直接命中缓存
        aiSvc.saveAIConfig({ baseURL: 'https://api.deepseek.com', apiKey: 'sk-test1234567890', model: 'deepseek-chat' });
        const origFetch = global.fetch;
        let fetchCalls = 0;
        global.fetch = async () => {
            fetchCalls++;
            return {
                ok: true,
                json: async () => ({ choices: [{ message: { content: '【核心考点】治安当场处罚新法解析' } }] })
            };
        };
        try {
            const llmRes1 = await kpSvc.explainQuestionWithAI(sampleQ);
            assert.equal(llmRes1.engine, 'llm');
            assert.equal(llmRes1.cached, false);
            assert.equal(fetchCalls, 1);

            const llmRes2 = await kpSvc.explainQuestionWithAI(sampleQ);
            assert.equal(llmRes2.engine, 'llm');
            assert.equal(llmRes2.cached, true);
            assert.equal(fetchCalls, 1, '二次调用应命中本地持久化缓存，不再发起网络请求');
        } finally {
            global.fetch = origFetch;
        }
    } finally {
        if (prevDir === undefined) delete process.env.FENBI_DATA_DIR; else process.env.FENBI_DATA_DIR = prevDir;
        delete require.cache[kpPath];
        delete require.cache[aiPath];
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('行测支持多选答案归一化、清空已做去重，且新改版视图离线渲染无 eval 与外部 CDN', async () => {
    // 1. 多选答案归一化
    const multiAns = practiceService.normalizeCorrectAnswer({ correctAnswer: { choices: [2, 0, 2, 9] } }, 4);
    assert.deepEqual(multiAns, { choice: 0, choices: [0, 2] });
    const singleAns = practiceService.normalizeCorrectAnswer({ correctAnswer: { choices: [3] } }, 4);
    assert.deepEqual(singleAns, { choice: 3 });

    // 2. 清空行测已做去重
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xc-done-clear-'));
    const prev = process.env.FENBI_DATA_DIR;
    process.env.FENBI_DATA_DIR = dir;
    const donePath = require.resolve('../src/service/xingceDoneService');
    delete require.cache[donePath];
    const doneSvc = require('../src/service/xingceDoneService');
    try {
        doneSvc.addDoneIds([1001, 1002]);
        assert.equal(doneSvc.loadDoneIds().size, 2);
        doneSvc.clearDoneIds();
        assert.equal(doneSvc.loadDoneIds().size, 0);
    } finally {
        if (prev === undefined) delete process.env.FENBI_DATA_DIR; else process.env.FENBI_DATA_DIR = prev;
        delete require.cache[donePath];
        fs.rmSync(dir, { recursive: true, force: true });
    }

    // 3. 视图渲染校验：行测二级考点 optgroup、分类看板无外部 CDN、速算特训无 eval、申论支持历史回显
    const xcHtml = await ejs.renderFile(path.join(__dirname, '../src/views/practice-xingce.ejs'), {
        modules: [{ id: 2, name: '判断推理', children: [{ id: 21, name: '图形推理' }] }],
        currentModuleId: 21,
        currentBatch: 0,
        currentCount: 30,
        questions: []
    });
    assert.ok(xcHtml.includes('<optgroup label="判断推理">'));
    assert.ok(xcHtml.includes('└ 图形推理'));
    assert.ok(xcHtml.includes('/exam-assist.js'));

    const moment = require('moment');
    const dashHtml = await ejs.renderFile(path.join(__dirname, '../src/views/history-category-complex.ejs'), {
        groupItems: [],
        exerciseHeatMapData: {},
        exerciseHistory: [],
        cleanTitle: s => s,
        moment
    });
    assert.equal(dashHtml.includes('cdn.jsdelivr.net'), false, '分类看板不应依赖外部 CDN');
    assert.ok(dashHtml.includes('renderOfflineHeatMap'));
    assert.ok(dashHtml.includes('/practice/gongzhuan'), '统一导航栏应包含公安专业入口');

    const calcHtml = await ejs.renderFile(path.join(__dirname, '../src/views/calc.ejs'), {});
    assert.equal(calcHtml.includes('eval('), false, '速算工具不应再包含 eval');
    assert.ok(calcHtml.includes('百化分互转'));
    assert.ok(calcHtml.includes('三位截位直除'));
});

// ==================== 行测地方卷（默认四川，按整卷刷） ====================

test('行测考区默认四川置顶，且无 Cookie 时返回空卷不假数据', async () => {
    const r = await practiceService.getXingcePaperQuestionsWithMeta({}, '');
    assert.equal(r.sourceMode, 'local_no_cookie');
    assert.deepEqual(r.questions, []);
    assert.deepEqual(r.labels, []);
    assert.deepEqual(r.papers, []);
    assert.equal(r.activeLabelId, '26');
});

test('行测地方卷：默认四川整卷全链路（标签→目录→组卷→整卷→答案）', async () => {
    const httpUtil = require('../src/util/httpUtil');
    const original = httpUtil.httpRequest;
    // 素材：两套四川卷，第 1 套含 2 题（其中 1 题带材料），答案从 solutions 取
    const SC_PAPERS = [
        { id: '8399760', name: '2026年四川省考《行测》试题', date: '2025-12-07' },
        { id: '7623632', name: '2025年四川省考《行测》试题', date: '2024-12-08' }
    ];
    httpUtil.httpRequest = async function (opts) {
        if (/xingce\/subLabels/.test(opts.url)) {
            return [
                { id: 1, name: '国考', labelMeta: { paperCount: 39 } },
                { id: 26, name: '四川', labelMeta: { paperCount: 32 } }
            ];
        }
        if (/xingce\/papers\/v2/.test(opts.url)) {
            return { list: SC_PAPERS, pageInfo: { totalPage: 1 } };
        }
        if (/xingce\/exercises\?/.test(opts.url) && opts.method === 'POST') {
            assert.ok(/type=1&paperId=8399760/.test(opts.body), '应按 type=1 真题卷创建练习');
            return { key: 'sc-key-1' };
        }
        if (/getExercise\?/.test(opts.url)) {
            return { name: SC_PAPERS[0].name, staticUrl: { urls: ['https://static.test/xingce'] } };
        }
        if (/static\.test\/xingce/.test(opts.url)) {
            return {
                questions: [
                    { id: 90001, content: '<p>下列不属于人民代表大会制度理论创新的是：</p>', accessories: [{ options: ['A1', 'B1', 'C1', 'D1'] }], materialKeys: ['m1'] },
                    { id: 90002, content: '<p>根据资料，下列说法正确的是：</p>', accessories: [{ options: ['A2', 'B2', 'C2', 'D2'] }], materialKeys: [] }
                ],
                materials: [{ globalId: 'm1', content: '<p>给定资料一</p>' }]
            };
        }
        if (/xingce\/solutions\?/.test(opts.url)) {
            return opts.url.split('ids=')[1].split(',').map(id => ({
                id: Number(id),
                correctAnswer: { choice: id === '90001' ? '1' : '2' },
                solution: '<p>官方解析</p>',
                difficulty: 4,
                source: '2026四川省考',
                keypoints: ['政治理论'],
                tags: ['选非题']
            }));
        }
        return null;
    };

    const psPath = require.resolve('../src/service/practiceService');
    const cachedPs = require.cache[psPath];
    delete require.cache[psPath];
    const svc = require('../src/service/practiceService');

    try {
        const r = await svc.getXingcePaperQuestionsWithMeta({}, 'test-cookie');
        assert.equal(r.sourceMode, 'online');
        assert.equal(r.activeLabelId, '26');
        assert.equal(r.activePaperId, '8399760');
        assert.deepEqual(r.labels.map(l => String(l.id)), ['26', '1'], '四川应置顶');
        assert.equal(r.papers.length, 2);
        assert.ok(r.sourceMessage.includes('四川'));
        assert.equal(r.questions.length, 2);
        assert.equal(r.questions[0].correctAnswer.choice, 1, '答案 choice 字符串应归一化为数字');
        assert.equal(r.questions[1].correctAnswer.choice, 2);
        assert.ok(r.questions[0].material && r.questions[0].material.includes('给定资料一'), '材料应随题带到前端');
        assert.equal(r.questions[1].material, null, '无材料题应为 null');
        assert.equal(r.questions[0].source, SC_PAPERS[0].name, '来源应标注套卷名');
        assert.ok(r.questions[0].solution.includes('官方解析'));
        assert.deepEqual(r.questions[0].keypoints, [{ name: '政治理论' }]);
    } finally {
        httpUtil.httpRequest = original;
        delete require.cache[psPath];
        require.cache[psPath] = cachedPs;
    }
});

test('practice-xingce.ejs 地方卷视图渲染考区/套卷下拉且默认高亮四川', async () => {
    const html = await ejs.renderFile(path.join(__dirname, '../src/views/practice-xingce.ejs'), {
        modules: [{ id: 1, name: '言语理解与表达' }],
        view: 'paper',
        questions: [],
        sourceMode: 'online',
        sourceMessage: '已连接粉笔在线题库（四川 · 2026年四川省考《行测》，共 2 题）。',
        labels: [
            { id: 26, name: '四川', paperCount: 32 },
            { id: 1, name: '国考', paperCount: 39 }
        ],
        papers: [
            { id: '8399760', name: '2026年四川省考《行测》试题' }
        ],
        activeLabelId: '26',
        activePaperId: '8399760'
    });
    assert.ok(html.includes('view=paper'), '应包含地方卷视图切换');
    assert.ok(html.includes('id="labelSelect"'), '应包含考区下拉');
    assert.ok(html.includes('id="paperSelect"'), '应包含套卷下拉');
    assert.ok(html.includes('四川（32卷）'), '应展示四川考区');
    assert.ok(html.includes('2026年四川省考《行测》试题'), '应展示套卷名称');
    assert.ok(html.includes('/api/xingce/label-papers') || html.includes('changePaper()'), '应支持套卷切换');
    assert.ok(html.includes("const currentView = \"paper\""), '前端应识别当前为整卷视图');
    // 整卷模式源提示条不展示“重置去重记录”按钮（仅模块视图展示）
    assert.equal(html.includes('onclick="clearDoneHistory()">重置已做题去重记录'), false);
});
