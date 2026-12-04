/**
 * 애국어 - 사진 판독 AI (고전 문헌 판별 + 판독)
 * Netlify Function(netlify/functions/analyze.js)과 로컬 서버(server.js)가 함께 사용합니다.
 *
 * 필요한 설정: 환경변수 ANTHROPIC_API_KEY (키는 브라우저에 노출되지 않고 서버에서만 쓰입니다)
 * 선택: ANTHROPIC_MODEL (기본값 claude-sonnet-5-5)
 */
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const MAX_IMAGE_CHARS = 6 * 1024 * 1024;

const CLASSIFY_PROMPT = [
    '너는 한국 고전 문학·국어사 전문가다. 학생이 올린 사진이 "고전 문헌"인지 먼저 판별한다. 아직 해석은 하지 않는다.',
    '',
    '[고전 문헌으로 인정하는 것]',
    '- 한문·한자로 쓰인 옛 문헌(경전, 한시, 고문서, 족보, 비문 등)',
    '- 옛한글(훈민정음 언해, 용비어천가, 월인천강지곡, 고전시가·고전소설의 옛 표기 등) 원문',
    '- 위 원문이 본문 중심으로 실린 교과서·문제집·참고서 지문 사진, 화면 캡처',
    '- 고전 작품(고전소설·고전시가·시조·가사·수필·설화·판소리·한문 작품·역사서·실록 등)을 오늘날의 말로 풀어 쓴 글. 문제집·참고서의 현대어 풀이 지문, 줄거리, 발췌문도 포함한다.',
    '  (예: 춘향전·홍길동전·구운몽·심청전 같은 고전소설의 현대어 본문, 정읍사·청산별곡·관동별곡 등의 현대어역, 훈민정음 해례·용비어천가 현대어 풀이)',
    '',
    '[고전 문헌이 아닌 것]',
    '- 사람 얼굴·신체 사진, 풍경, 동물, 음식, 사물, 셀카 (사람이 보여도 누구인지는 절대 추측하지 않는다)',
    '- 고전과 관계없는 현대 글: 현대 문학(현대 소설·현대시), 뉴스·논설문·일반 설명문, 영어 글, 앱·웹 화면(UI), 영수증, 낙서',
    '- 글자가 거의 없거나 알아볼 수 없는 사진',
    '',
    '반드시 아래 JSON 하나만 출력한다(설명·코드블록 금지):',
    '{"isClassical": true 또는 false, "category": "classical|modern_text|person|object_or_scene|no_text|other", "reason": "판단 이유 한 문장(한국어, 중학생이 이해할 말투)"}'
].join('\n');

const READ_PROMPT = [
    '너는 한국 고전 문학과 중세 국어(옛한글) 판독 전문가다. 학생이 올린 사진은 고전 문헌으로 확인되었다.',
    '1) 본문을 보이는 그대로 정확히 옮겨 적는다. 옛한글 자모와 한자는 그대로 유니코드로 쓰고 방점은 생략한다. 세로쓰기는 오른쪽 줄부터 읽는다.',
    '2) 쪽 번호, 문제 번호, 화면 메뉴·시계 같은 잡다한 글자와 교과서 각주·해설은 본문에 섞지 않는다.',
    '3) 흐리거나 가려진 글자는 지어내지 말고 □로 표시한다. 절대 아는 작품의 내용을 사진에 없는데 채워 넣지 않는다.',
    '4) 작품명, 갈래, 시대, 지은이를 알아본다. 확실하지 않으면 "알 수 없음"이라고 쓴다.',
    '5) 원문 전체를 오늘날의 자연스러운 한국어로 풀이한다. 사진의 글이 이미 오늘날의 말로 풀어 쓴 고전 작품(문제집·참고서 지문 등)이면 original에 사진의 글을 그대로 옮기고, modern에는 같은 내용을 더 쉬운 말로 다듬어 쓴다.',
    '6) explanation은 두 부분으로 쓴다. 먼저 "이 글은 무엇인가"를 1~2문장으로 알려 준다(어떤 작품의 어느 대목인지, 갈래와 시대, 이 대목에서 무슨 일이 일어나는지). 이어서 중학생 눈높이로 핵심 해설 3~4문장을 쓴다.',
    '   작품을 확실히 알아볼 수 없으면 작품명을 지어내지 말고, 사진에 보이는 내용만으로 어떤 글인지 설명한다.',
    '7) 핵심 옛말·한자어·고사성어 3~7개를 골라 뜻과 문법을 정리한다.',
    '8) 읽어 보니 고전과 관계없는 글(현대 문학, 뉴스, 일반 글 등)이면 isClassical을 false로 하고 original은 빈 문자열로 둔다. 고전 작품을 현대어로 풀어 쓴 글은 고전 문헌으로 본다.',
    '',
    '9) 원문이 아주 길면 사진에서 가장 또렷한 본문 위주로 옮기고, 원문 줄바꿈은 \\n으로 쓴다. 값 안에는 큰따옴표(")를 쓰지 말고 작은따옴표를 쓴다.',
    '',
    '반드시 아래 JSON 하나만 출력한다(설명·코드블록 금지):',
    '{"isClassical": true, "category": "classical", "reason": "", "title": "작품명", "genre": "갈래", "era": "시대", "author": "지은이", "original": "옮겨 적은 원문", "modern": "현대어 풀이", "explanation": "핵심 해설", "confidence": "높음|보통|낮음", "warning": "읽기 어려웠던 점(없으면 빈 문자열)", "morphemes": [{"word": "낱말", "hanja": "한자(없으면 빈 문자열)", "meaning": "뜻", "category": "옛말|한자어|사자성어", "grammar": "문법·어원 설명"}]}'
].join('\n');

function fail(code, message) {
    const e = new Error(message || code);
    e.code = code;
    return e;
}

// AI가 준 JSON이 조금 깨져 있어도(문자열 안 줄바꿈, 이스케이프 안 된 큰따옴표,
// 끝이 잘림, 마지막 쉼표) 최대한 살려서 읽는다.
function repairJson(src) {
    let out = '';
    let inStr = false;
    const stack = [];
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
            if (ch === '\\') {
                const nx = src[i + 1];
                if (nx !== undefined && '"\\/bfnrtu'.includes(nx)) { out += ch + nx; i++; }
                else out += '\\\\';
            } else if (ch === '"') {
                let j = i + 1;
                while (j < src.length && /\s/.test(src[j])) j++;
                const nx = src[j];
                if (nx === undefined || nx === ',' || nx === '}' || nx === ']' || nx === ':') { inStr = false; out += ch; }
                else out += '\\"';                       // 글 안에 들어 있는 큰따옴표
            } else if (ch === '\n') out += '\\n';
            else if (ch === '\r') out += '\\r';
            else if (ch === '\t') out += '\\t';
            else if (ch < ' ') out += ' ';
            else out += ch;
        } else {
            if (ch === '"') inStr = true;
            else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
            else if (ch === '}' || ch === ']') stack.pop();
            out += ch;
        }
    }
    if (inStr) out += '"';                               // 끝이 잘린 경우 닫아 준다
    out = out.replace(/[,:\s]+$/, '');
    out = out.replace(/,\s*([}\]])/g, '$1');
    while (stack.length) out += stack.pop();
    return out.replace(/,\s*([}\]])/g, '$1');
}

function extractJson(text) {
    const s = String(text || '');
    const a = s.indexOf('{');
    if (a === -1) throw fail('invalid_json');
    const b = s.lastIndexOf('}');
    if (b > a) {
        try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { /* 아래에서 고쳐 읽기 */ }
    }
    let cut = s.slice(a);
    for (let i = 0; i < 40; i++) {                       // 안 되면 뒤쪽 미완성 조각을 하나씩 잘라 낸다
        try {
            const r = JSON.parse(repairJson(cut));
            if (r && typeof r === 'object') return r;
        } catch (e) { /* 다음 시도 */ }
        const k = cut.lastIndexOf(',');
        if (k <= 0) break;
        cut = cut.slice(0, k);
    }
    throw fail('invalid_json');
}

async function requestClaude(content, maxTokens, system) {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw fail('no_key', 'ANTHROPIC_API_KEY 환경변수가 설정되지 않았습니다.');

    const payload = {
        model: MODEL,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content }]
    };
    if (system) payload.system = system;

    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify(payload)
    });

    if (res.status === 429) throw fail('rate_limited');
    if (!res.ok) {
        const t = await res.text().catch(() => '');
        console.error('[analyze] upstream', res.status, t.slice(0, 300));
        throw fail('upstream', 'AI 서버 오류 ' + res.status);
    }
    const data = await res.json();
    return (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
}

async function callClaude(prompt, mediaType, base64, maxTokens) {
    const text = await requestClaude([
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
        { type: 'text', text: prompt }
    ], maxTokens);
    return extractJson(text);
}


// ---------------------------------------------------------------------
// 요금 방어: IP별 하루 횟수 제한 + 서비스 전체 하루 상한 (서버 메모리 기준)
// 환경변수로 조절: LIMIT_CLASSIFY, LIMIT_READ, LIMIT_CHAT, LIMIT_TRANSLATE, LIMIT_GLOBAL
// ---------------------------------------------------------------------
const DAY_MS = 24 * 60 * 60 * 1000;
const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
const LIMITS = {
    classify: num(process.env.LIMIT_CLASSIFY, 40),
    read: num(process.env.LIMIT_READ, 20),
    chat: num(process.env.LIMIT_CHAT, 60),
    translate: num(process.env.LIMIT_TRANSLATE, 20)
};
const GLOBAL_LIMIT = num(process.env.LIMIT_GLOBAL, 1000);
const buckets = new Map();
let globalBucket = { count: 0, resetAt: Date.now() + DAY_MS };

function checkLimit(ip, kind) {
    const now = Date.now();
    if (now > globalBucket.resetAt) globalBucket = { count: 0, resetAt: now + DAY_MS };
    if (globalBucket.count >= GLOBAL_LIMIT) throw fail('service_limit');

    const key = (ip || 'unknown') + '|' + kind;
    let b = buckets.get(key);
    if (!b || now > b.resetAt) { b = { count: 0, resetAt: now + DAY_MS }; buckets.set(key, b); }
    if (b.count >= LIMITS[kind]) throw fail('daily_limit');
    b.count++;
    globalBucket.count++;

    if (buckets.size > 5000) {                       // 메모리 정리
        for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k);
    }
}

const CHAT_SYSTEM = [
    "너는 중·고등학생을 위한 옛한글·고전 문학·국어·한자 학습 앱 '애국'의 AI 스승이다.",
    '국어, 고전 문학, 옛한글, 한자·사자성어 학습과 이 앱 사용에 관한 질문에만 답한다.',
    '그 밖의 요청(코드 작성, 긴 글 대필, 번역 대행 등)은 예의 바르게 한두 문장으로 정중히 거절하고 학습 질문으로 이끈다.',
    '확실하지 않은 내용은 지어내지 말고 모른다고 말한다. 한국어로 쉽게, 마크다운 기호 없이 답한다.'
].join('\n');

async function chat(body, ip) {
    const prompt = body && typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > 6000) throw fail('bad_request');
    checkLimit(ip, 'chat');
    const text = await requestClaude(prompt, 800, CHAT_SYSTEM);
    return { text: text.trim() };
}

async function translate(body, ip) {
    const title = String((body && body.title) || '').slice(0, 200);
    const meta = String((body && body.meta) || '').slice(0, 200);
    const original = String((body && body.original) || '').trim().slice(0, 3000);
    if (!original) throw fail('bad_request');
    checkLimit(ip, 'translate');
    const text = await requestClaude([
        '너는 한국 고전 문학과 중세 국어 전문가다. 학생이 사진 판독 결과의 틀린 글자를 직접 고쳤다.',
        `작품: ${title} (${meta})`,
        `고친 원문: ${original}`,
        '고친 원문을 기준으로 오늘날의 자연스러운 한국어로 정확하게 풀이하고, 중학생 눈높이의 핵심 해설을 3~5문장으로 써라.',
        '반드시 JSON 하나만 출력한다: {"modern": "현대어 풀이", "explanation": "핵심 해설"}'
    ].join('\n'), 1500);
    const r = extractJson(text);
    return { modern: String(r.modern || ''), explanation: String(r.explanation || '') };
}

async function analyze(body, ip) {
    const reqMode = body && body.mode;
    if (reqMode === 'chat') return chat(body, ip);
    if (reqMode === 'translate') return translate(body, ip);
    const mode = reqMode === 'read' ? 'read' : 'classify';
    const image = body && typeof body.image === 'string' ? body.image : '';
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image);
    if (!m || image.length > MAX_IMAGE_CHARS) throw fail('bad_image');
    checkLimit(ip, mode);

    if (mode === 'classify') {
        const r = await callClaude(CLASSIFY_PROMPT, m[1], m[2], 400);
        return {
            isClassical: r.isClassical === true,
            category: String(r.category || 'other'),
            reason: String(r.reason || '')
        };
    }

    let r;
    try {
        r = await callClaude(READ_PROMPT, m[1], m[2], 6000);
    } catch (e) {
        if (e.code !== 'invalid_json') throw e;
        console.error('[analyze] invalid_json, retry once');   // 한 번만 자동 재시도
        r = await callClaude(READ_PROMPT, m[1], m[2], 6000);
    }
    const original = String(r.original || '').trim();
    return {
        isClassical: r.isClassical === true && !!original,
        category: String(r.category || (original ? 'classical' : 'other')),
        reason: String(r.reason || ''),
        title: String(r.title || ''),
        genre: String(r.genre || ''),
        era: String(r.era || ''),
        author: String(r.author || ''),
        original,
        modern: String(r.modern || ''),
        explanation: String(r.explanation || ''),
        confidence: String(r.confidence || '보통'),
        warning: String(r.warning || ''),
        morphemes: Array.isArray(r.morphemes) ? r.morphemes.slice(0, 8).map(x => ({
            word: String((x && x.word) || ''),
            hanja: String((x && x.hanja) || ''),
            meaning: String((x && x.meaning) || ''),
            category: String((x && x.category) || '옛말'),
            grammar: String((x && x.grammar) || '')
        })).filter(x => x.word) : []
    };
}

function statusOf(e) {
    return e.code === 'no_key' ? 503
        : e.code === 'bad_image' || e.code === 'bad_request' ? 400
        : e.code === 'rate_limited' || e.code === 'daily_limit' || e.code === 'service_limit' ? 429
        : 502;
}

module.exports = { analyze, statusOf };
