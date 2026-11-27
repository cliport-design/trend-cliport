"use strict";
// ==========================================
// 보고 양식 채우기 (확장 프로그램과 웹 대시보드가 같은 파일을 씀)
// · 빈칸: {제목}, {요약} 처럼 중괄호로 감싼 이름
// · 소재마다 반복할 부분: {#소재} 와 {/소재} 사이
// · 값이 비어 있는 빈칸만 있는 줄은 자동으로 빠짐 (예: 의견을 안 남긴 소재의 의견 줄)
// · Word 양식도 같은 빈칸 이름을 씀
// ==========================================

const TEMPLATE_FIELDS = {
  report: [
    ["날짜", "보고서를 만든 날짜 (2026.11.20)"],
    ["월일", "월/일 (11/20)"],
    ["요일", "요일 한 글자 (금)"],
    ["건수", "보고서에 담긴 소재 수"]
  ],
  item: [
    ["번호", "1부터 시작하는 순서"],
    ["제목", "소재 제목"],
    ["출처", "출처 사이트"],
    ["수집일", "캡처한 날 (11.17)"],
    ["적합도", "적합도 상·중·하"],
    ["요약", "2~3문장 요약"],
    ["핵심포인트", "핵심 포인트를 한 줄로 (/ 로 구분)"],
    ["활용포인트", "AI의 판단 및 활용 가이드"],
    ["담당자의견", "내가 남긴 의견"],
    ["채택메모", "채택할 때 남긴 메모"],
    ["키워드", "키워드 (, 로 구분)"],
    ["원문링크", "원문 주소"]
  ]
};

const TEMPLATE_LOOP_START = "{#소재}";
const TEMPLATE_LOOP_END = "{/소재}";
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

function tplPad(n) {
  return String(n).padStart(2, "0");
}

function tplDot(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : `${tplPad(d.getMonth() + 1)}.${tplPad(d.getDate())}`;
}

function templateReportData(count, now = new Date()) {
  return {
    날짜: `${now.getFullYear()}.${tplPad(now.getMonth() + 1)}.${tplPad(now.getDate())}`,
    월일: `${now.getMonth() + 1}/${now.getDate()}`,
    요일: WEEKDAYS[now.getDay()],
    건수: String(count)
  };
}

// 소재 하나를 빈칸 값으로 (Word 양식용 목록 값도 함께)
function templateItemData(c, index) {
  const points = Array.isArray(c.key_points) ? c.key_points.filter(Boolean) : [];
  const keywords = Array.isArray(c.keywords) ? c.keywords.map((k) => String(k).replace(/^#/, "")) : [];
  return {
    번호: String(index + 1),
    제목: c.title || "",
    출처: c.source || "",
    수집일: tplDot(c.created_at),
    적합도: c.fit_level || "",
    요약: c.summary || "",
    핵심포인트: points.join(" / "),
    핵심포인트목록: points,
    활용포인트: c.action_point || "",
    담당자의견: (c.user_note || "").trim(),
    채택메모: (c.adoption_note || "").trim(),
    키워드: keywords.join(", "),
    원문링크: c.url || ""
  };
}

// 줄 단위로 빈칸을 채움. 알 수 없는 빈칸은 그대로 남겨 사용자가 알아챌 수 있게 함
function fillTemplateLines(text, data) {
  return text
    .split("\n")
    .map((line) => {
      const names = [...line.matchAll(/\{([^{}#/\s][^{}]*)\}/g)].map((m) => m[1]);
      if (names.length === 0) return line;
      const known = names.filter((n) => Object.prototype.hasOwnProperty.call(data, n));
      const filled = line.replace(/\{([^{}#/\s][^{}]*)\}/g, (all, n) =>
        Object.prototype.hasOwnProperty.call(data, n) ? String(data[n] ?? "") : all
      );
      const allEmpty = known.length === names.length && known.every((n) => !String(data[n] ?? "").trim());
      return allEmpty ? null : filled;
    })
    .filter((line) => line !== null)
    .join("\n");
}

function fillTextTemplate(body, clips, now = new Date()) {
  const report = templateReportData(clips.length, now);
  const start = body.indexOf(TEMPLATE_LOOP_START);
  const end = body.indexOf(TEMPLATE_LOOP_END);
  if (start < 0 || end < start) return fillTemplateLines(body, report);

  // 반복 표시가 혼자 있는 줄이면 그 줄바꿈까지 함께 걷어 냄
  let blockStart = start + TEMPLATE_LOOP_START.length;
  if (body[blockStart] === "\n") blockStart++;
  let blockEnd = end;
  if (body[blockEnd - 1] === "\n") blockEnd--;
  let afterStart = end + TEMPLATE_LOOP_END.length;
  if (body[afterStart] === "\n") afterStart++;
  let beforeEnd = start;
  if (body[beforeEnd - 1] === "\n") beforeEnd--;

  const before = body.slice(0, beforeEnd);
  const block = body.slice(blockStart, blockEnd);
  const after = body.slice(afterStart);
  const items = clips.map((c, i) => fillTemplateLines(block, { ...report, ...templateItemData(c, i) }));
  return [fillTemplateLines(before, report), items.join("\n"), fillTemplateLines(after, report)]
    .filter((part) => part !== "")
    .join("\n")
    .trim();
}

// 저장 전 점검: 반복 표시와 알 수 없는 빈칸
function checkTextTemplate(body) {
  const problems = [];
  const start = body.indexOf(TEMPLATE_LOOP_START);
  const end = body.indexOf(TEMPLATE_LOOP_END);
  if (start < 0 || end < 0) problems.push(`소재마다 반복할 부분을 ${TEMPLATE_LOOP_START} 와 ${TEMPLATE_LOOP_END} 로 감싸 주세요.`);
  else if (end < start) problems.push(`${TEMPLATE_LOOP_END} 가 ${TEMPLATE_LOOP_START} 보다 앞에 있습니다.`);
  const allowed = new Set([...TEMPLATE_FIELDS.report, ...TEMPLATE_FIELDS.item].map(([n]) => n));
  const unknown = [...new Set([...body.matchAll(/\{([^{}#/\s][^{}]*)\}/g)].map((m) => m[1]).filter((n) => !allowed.has(n)))];
  if (unknown.length) problems.push(`알 수 없는 빈칸이 있습니다: ${unknown.map((n) => `{${n}}`).join(", ")}`);
  return problems;
}
