"use strict";
// ==========================================
// 보고서 만들기
// · 일일 보고: 고른 소재를 보고 양식으로
// · 주간 보고: 이번 주 수집·보고·채택 현황, 키워드 증감, 채택·미채택 소재
// 보고서는 한 번 데이터로 만든 뒤 미리보기, Word, PDF(인쇄), 텍스트로 각각 그려서 내용이 항상 같음
// 파일은 사용자 브라우저에서 만들어지며 서버로 보내지 않음
// ==========================================

// 나중에 Pro 플랜 전용으로 묶을 때 true로 바꾸고 요금제 확인을 추가 (지금은 결제가 없어 모두 사용 가능)
const EXPORT_PRO_ONLY = false;

const DOCX_FONT = "Malgun Gothic";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function isoDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function inRange(iso, start, end) {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return t >= start.getTime() && t < end.getTime();
}

// 소재 하나를 보고서 항목으로 정리 (모든 형식이 이 정리 결과를 공유)
function clipEntry(c) {
  const meta = [c.source || "출처 없음", `${fmtDay(c.created_at)} 수집`, c.fit_level || "적합도 미정"];
  if (c.reported_at) meta.push(`${fmtDay(c.reported_at)} 보고`);
  if (c.adopted_at) meta.push(`${fmtDay(c.adopted_at)} 채택`);
  const fields = [];
  if (c.summary) fields.push({ label: "요약", text: c.summary });
  const points = Array.isArray(c.key_points) ? c.key_points.filter(Boolean) : [];
  if (c.action_point) fields.push({ label: "활용 포인트", text: c.action_point });
  if (c.user_note && c.user_note.trim()) fields.push({ label: "담당자 의견", text: c.user_note.trim() });
  if (c.adoption_note && c.adoption_note.trim()) fields.push({ label: "채택 메모", text: c.adoption_note.trim() });
  return { title: c.title || "(제목 없음)", meta, fields, points, url: safeHttpUrl(c.url) };
}

function buildDailyReport(clips, now = new Date()) {
  return {
    kind: "daily",
    title: "트렌드 소재 보고",
    subtitle: `${fmtDay(now.toISOString())} 작성, 소재 ${clips.length}건`,
    filename: `트렌드소재보고_${isoDate(now)}`,
    clips, // 보고 양식으로 채울 때 사용
    stats: null,
    keywordTable: null,
    sections: [{ heading: null, empty: "", entries: clips.map(clipEntry) }]
  };
}

function buildWeeklyReport(allClips, now = new Date()) {
  const start = startOfWeek(now);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  const lastDay = new Date(end.getTime() - 86400000);

  const collected = allClips.filter((c) => inRange(c.created_at, start, end));
  const reported = allClips.filter((c) => inRange(c.reported_at, start, end));
  const reportedAdopted = reported.filter((c) => c.adopted_at);
  const adopted = allClips
    .filter((c) => inRange(c.adopted_at, start, end))
    .sort((a, b) => new Date(b.adopted_at) - new Date(a.adopted_at));
  const pending = reported.filter((c) => !c.adopted_at);

  const m = keywordMatrix(allClips, "week", 2, now);
  const kwRows = m.rows
    .filter((r) => r.counts[1] > 0 || r.counts[0] > 0)
    .sort((a, b) => b.counts[1] - a.counts[1] || b.counts[0] - a.counts[0])
    .slice(0, 8)
    .map((r) => [r.label, `${r.counts[1]}건`, `${r.counts[0]}건`, changeOf(r.counts[1], r.counts[0]).text]);

  return {
    kind: "weekly",
    title: "주간 트렌드 보고",
    subtitle: `${fmtShort(start)} – ${fmtShort(lastDay)}, ${fmtDay(now.toISOString())} 작성`,
    filename: `주간트렌드보고_${isoDate(start)}`,
    stats: [
      ["모은 소재", `${collected.length}건`],
      ["보고한 소재", `${reported.length}건`],
      ["채택된 소재", `${adopted.length}건`],
      ["채택률", reported.length ? `${Math.round((reportedAdopted.length / reported.length) * 100)}%` : "보고 없음"]
    ],
    statsNote: "채택률은 이번 주에 보고한 소재 중 채택으로 표시한 비율입니다.",
    keywordTable: kwRows.length ? { head: ["키워드", "이번 주", "지난주", "변화"], rows: kwRows } : null,
    sections: [
      { heading: "채택된 소재", empty: "이번 주에 채택으로 표시한 소재가 없습니다.", entries: adopted.map(clipEntry) },
      { heading: "보고했지만 아직 채택 전인 소재", empty: "이번 주에 보고한 소재가 모두 채택됐거나, 보고한 소재가 없습니다.", entries: pending.map(clipEntry) }
    ]
  };
}

// ---------- 텍스트 (메신저·메일 붙여넣기용) ----------
function reportToText(report) {
  const out = [`[${report.title}] ${report.subtitle}`, ""];
  if (report.stats) {
    out.push(report.stats.map(([k, v]) => `${k} ${v}`).join(", "));
    out.push("");
  }
  if (report.keywordTable) {
    out.push("이번 주 키워드");
    report.keywordTable.rows.forEach((r) => out.push(`- ${r[0]}: ${r[1]} (지난주 ${r[2]}, ${r[3]})`));
    out.push("");
  }
  report.sections.forEach((s) => {
    if (s.heading) out.push(`■ ${s.heading} (${s.entries.length}건)`);
    if (s.entries.length === 0 && s.empty) out.push(s.empty);
    s.entries.forEach((e, i) => {
      out.push(`${i + 1}. ${e.title}`);
      out.push(`   ${e.meta.join(", ")}`);
      e.fields.slice(0, 1).forEach((f) => out.push(`   • ${f.label}: ${f.text}`));
      if (e.points.length) out.push(`   • 핵심 포인트: ${e.points.join(" / ")}`);
      e.fields.slice(1).forEach((f) => out.push(`   • ${f.label}: ${f.text}`));
      if (e.url) out.push(`   • 원문 링크: ${e.url}`);
      out.push("");
    });
  });
  return out.join("\n").trim();
}

// ---------- 화면 미리보기 (인쇄·PDF에도 그대로 사용) ----------
function renderReportDoc(report) {
  const doc = el("article", "report-doc");
  doc.appendChild(el("h1", "report-title", report.title));
  doc.appendChild(el("p", "report-subtitle", report.subtitle));

  if (report.stats) {
    const dl = el("dl", "report-stats");
    report.stats.forEach(([k, v]) => {
      const box = el("div");
      box.append(el("dt", null, k), el("dd", null, v));
      dl.appendChild(box);
    });
    doc.appendChild(dl);
    if (report.statsNote) doc.appendChild(el("p", "report-note", report.statsNote));
  }

  if (report.keywordTable) {
    doc.appendChild(el("h2", "report-h2", "이번 주 키워드"));
    const table = el("table", "report-table");
    const thead = el("thead");
    const hr = el("tr");
    report.keywordTable.head.forEach((h) => {
      const th = el("th", null, h);
      th.scope = "col";
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    const tbody = el("tbody");
    report.keywordTable.rows.forEach((r) => {
      const tr = el("tr");
      r.forEach((cell) => tr.appendChild(el("td", null, cell)));
      tbody.appendChild(tr);
    });
    table.append(thead, tbody);
    doc.appendChild(table);
  }

  report.sections.forEach((s) => {
    if (s.heading) doc.appendChild(el("h2", "report-h2", `${s.heading} ${s.entries.length}건`));
    if (s.entries.length === 0 && s.empty) doc.appendChild(el("p", "report-note", s.empty));
    s.entries.forEach((e, i) => {
      const item = el("section", "report-item");
      item.appendChild(el("h3", "report-h3", `${i + 1}. ${e.title}`));
      item.appendChild(el("p", "report-meta", e.meta.join(", ")));
      e.fields.slice(0, 1).forEach((f) => item.appendChild(fieldPara(f)));
      if (e.points.length) {
        const ul = el("ul", "report-points");
        e.points.forEach((p) => ul.appendChild(el("li", null, p)));
        item.appendChild(ul);
      }
      e.fields.slice(1).forEach((f) => item.appendChild(fieldPara(f)));
      if (e.url) {
        const p = el("p", "report-link");
        const a = el("a", null, e.url);
        a.href = e.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        p.append(el("strong", null, "원문 링크 "), a);
        item.appendChild(p);
      }
      doc.appendChild(item);
    });
  });
  return doc;
}

function fieldPara(f) {
  const p = el("p", "report-field");
  p.append(el("strong", null, `${f.label} `), document.createTextNode(f.text));
  return p;
}

// ---------- Word(.docx) ----------
let docxLoading = null;
function loadDocxLibrary() {
  if (window.docx) return Promise.resolve(window.docx);
  if (!docxLoading) {
    docxLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "vendor/docx.min.js";
      s.onload = () => resolve(window.docx);
      s.onerror = () => {
        docxLoading = null;
        reject(new Error("Word 변환 도구(vendor/docx.min.js)를 불러오지 못했습니다. 사이트에 vendor 폴더가 올라갔는지 확인해 주세요."));
      };
      document.head.appendChild(s);
    });
  }
  return docxLoading;
}

function reportToDocx(report, D) {
  const { Document, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, ShadingType, BorderStyle, ExternalHyperlink, LevelFormat } = D;
  const children = [];
  const run = (text, opts = {}) => new TextRun({ text, font: DOCX_FONT, ...opts });

  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [run(report.title)] }));
  children.push(new Paragraph({ spacing: { after: 240 }, children: [run(report.subtitle, { color: "64748B", size: 20 })] }));

  if (report.stats) {
    children.push(
      new Paragraph({
        spacing: { after: 80 },
        children: report.stats.flatMap(([k, v], i) => [
          run(`${i ? "      " : ""}${k} `, { color: "64748B" }),
          run(v, { bold: true })
        ])
      })
    );
    if (report.statsNote) children.push(new Paragraph({ spacing: { after: 200 }, children: [run(report.statsNote, { size: 18, color: "64748B" })] }));
  }

  if (report.keywordTable) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run("이번 주 키워드")] }));
    const widths = [3626, 1800, 1800, 1800]; // A4 본문 폭 9026 = 합계
    const border = { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" };
    const borders = { top: border, bottom: border, left: border, right: border };
    const cell = (text, i, header) =>
      new TableCell({
        width: { size: widths[i], type: WidthType.DXA },
        borders,
        shading: header ? { type: ShadingType.CLEAR, fill: "EFF6FF", color: "auto" } : undefined,
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
        children: [new Paragraph({ children: [run(text, { bold: header, size: 20 })] })]
      });
    children.push(
      new Table({
        width: { size: 9026, type: WidthType.DXA },
        columnWidths: widths,
        rows: [
          new TableRow({ tableHeader: true, children: report.keywordTable.head.map((h, i) => cell(h, i, true)) }),
          ...report.keywordTable.rows.map((r) => new TableRow({ children: r.map((t, i) => cell(t, i, false)) }))
        ]
      })
    );
  }

  report.sections.forEach((s) => {
    if (s.heading) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run(`${s.heading} ${s.entries.length}건`)] }));
    if (s.entries.length === 0 && s.empty) children.push(new Paragraph({ children: [run(s.empty, { color: "64748B" })] }));
    s.entries.forEach((e, i) => {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [run(`${i + 1}. ${e.title}`)] }));
      children.push(new Paragraph({ spacing: { after: 100 }, children: [run(e.meta.join(", "), { size: 18, color: "64748B" })] }));
      const field = (f) => new Paragraph({ spacing: { after: 80 }, children: [run(`${f.label}  `, { bold: true, color: "1D4ED8" }), run(f.text)] });
      e.fields.slice(0, 1).forEach((f) => children.push(field(f)));
      e.points.forEach((p) => children.push(new Paragraph({ numbering: { reference: "points", level: 0 }, children: [run(p)] })));
      e.fields.slice(1).forEach((f) => children.push(field(f)));
      if (e.url) {
        children.push(
          new Paragraph({
            spacing: { after: 160 },
            border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0", space: 8 } },
            children: [
              run("원문 링크  ", { bold: true, color: "1D4ED8" }),
              new ExternalHyperlink({ link: e.url, children: [run(e.url, { color: "2563EB", underline: {} })] })
            ]
          })
        );
      }
    });
  });

  const heading = (size) => ({
    run: { font: DOCX_FONT, size, bold: true, color: "0F172A" },
    paragraph: { spacing: { before: size >= 32 ? 0 : 280, after: 120 }, keepNext: true }
  });
  return new Document({
    creator: "Trend Cliport",
    title: report.title,
    styles: {
      default: {
        document: { run: { font: DOCX_FONT, size: 21, color: "1E293B" }, paragraph: { spacing: { line: 300 } } },
        title: heading(40),
        heading1: heading(28),
        heading2: heading(24)
      }
    },
    numbering: {
      config: [
        {
          reference: "points",
          levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", style: { paragraph: { indent: { left: 480, hanging: 240 } } } }]
        }
      ]
    },
    sections: [{ properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } }, children }]
  });
}

// 텍스트 양식으로 채운 내용을 줄 그대로 Word 문서로
function textToDocx(text, title, D) {
  const { Document, Paragraph, TextRun } = D;
  return new Document({
    creator: "Trend Cliport",
    title,
    styles: { default: { document: { run: { font: DOCX_FONT, size: 21, color: "1E293B" }, paragraph: { spacing: { line: 300 } } } } },
    sections: [
      {
        properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
        children: text.split("\n").map((line) => new Paragraph({ children: [new TextRun({ text: line, font: DOCX_FONT })] }))
      }
    ]
  });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------- 인쇄(PDF로 저장) ----------
function printReport(report, dialog, textBody = null) {
  const root = el("div");
  root.id = "printRoot";
  root.appendChild(textBody === null ? renderReportDoc(report) : el("pre", "report-text", textBody));
  document.body.appendChild(root);
  document.body.classList.add("is-printing");
  if (dialog?.open) dialog.close();
  const done = () => {
    root.remove();
    document.body.classList.remove("is-printing");
    window.removeEventListener("afterprint", done);
    if (dialog && !dialog.open) dialog.showModal();
  };
  window.addEventListener("afterprint", done);
  window.print();
  setTimeout(() => {
    if (document.body.contains(root)) done();
  }, 500);
}

// ---------- 미리보기 창 ----------
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

async function openReportDialog(report) {
  document.querySelector(".report-dialog")?.remove();

  // 고른 소재 보고서는 저장해 둔 보고 양식을 고를 수 있음 (주간 보고는 기본 양식)
  let templates = [];
  if (report.kind === "daily") {
    try {
      templates = state.templates || (await loadTemplates());
    } catch (e) {
      templates = []; // 양식 테이블이 아직 없으면 기본 양식만
    }
  }
  const pick =
    templates.find((t) => t.kind === "docx" && t.is_default) || templates.find((t) => t.kind === "text" && t.is_default) || null;
  let current = pick;

  const dialog = el("dialog", "report-dialog");
  dialog.setAttribute("aria-label", `${report.title} 미리보기`);

  const head = el("div", "report-dialog-head");
  head.appendChild(el("h2", null, "보고서 미리보기"));
  if (templates.length) {
    const sel = el("select", "select report-template-select");
    sel.setAttribute("aria-label", "보고 양식");
    const opt = (value, text) => {
      const o = el("option", null, text);
      o.value = value;
      sel.appendChild(o);
    };
    opt("", "기본 양식");
    templates.forEach((t) => opt(t.id, `${t.name} (${t.kind === "docx" ? "Word" : "텍스트"})`));
    sel.value = current ? current.id : "";
    sel.addEventListener("change", () => {
      current = templates.find((t) => t.id === sel.value) || null;
      draw();
    });
    head.appendChild(sel);
  }
  const close = el("button", "text-button", "닫기");
  close.type = "button";
  close.addEventListener("click", () => dialog.close());
  head.appendChild(close);

  const body = el("div", "report-dialog-body");
  const foot = el("div", "report-dialog-foot");
  const msg = el("p", "form-message");
  msg.setAttribute("role", "status");
  const actions = el("div", "report-actions");
  const btn = (text, cls, fn) => {
    const b = el("button", `button ${cls}`, text);
    b.type = "button";
    b.addEventListener("click", fn);
    actions.appendChild(b);
    return b;
  };

  const filledText = () => fillTextTemplate(current.body, report.clips);

  function draw() {
    body.textContent = "";
    setMsg(msg, "");
    if (current?.kind === "text") {
      body.appendChild(el("pre", "report-text", filledText()));
    } else {
      if (current?.kind === "docx") {
        body.appendChild(el("p", "report-template-note", `‘${current.name}’ Word 양식은 저장할 때 적용됩니다. 아래는 담길 내용 미리보기입니다.`));
      }
      body.appendChild(renderReportDoc(report));
    }
    pdfBtn.disabled = current?.kind === "docx";
    pdfBtn.title = pdfBtn.disabled ? "Word 양식은 Word로 저장한 뒤 Word에서 PDF로 저장해 주세요." : "";
  }

  const wordBtn = btn("Word로 저장", "button-primary", async () => {
    if (typeof window.TC_DEMO_EXPORT === "function") return window.TC_DEMO_EXPORT("word");
    wordBtn.disabled = true;
    setMsg(msg, "Word 파일을 만드는 중입니다.");
    try {
      let blob;
      if (current?.kind === "docx") {
        blob = await fillWordTemplate(await loadDocxTemplateFile(current.id), report.clips);
      } else {
        const D = await loadDocxLibrary();
        const doc = current?.kind === "text" ? textToDocx(filledText(), report.title, D) : reportToDocx(report, D);
        blob = await D.Packer.toBlob(doc);
      }
      downloadBlob(blob, `${report.filename}.docx`);
      setMsg(msg, `${report.filename}.docx 파일을 저장했습니다.`, "is-ok");
    } catch (err) {
      if (!(err instanceof AuthRequiredError)) setMsg(msg, err.message, "is-error");
    } finally {
      wordBtn.disabled = false;
    }
  });
  const pdfBtn = btn("PDF로 저장", "button-quiet", () => {
    if (typeof window.TC_DEMO_EXPORT === "function") return window.TC_DEMO_EXPORT("pdf");
    printReport(report, dialog, current?.kind === "text" ? filledText() : null);
  });
  btn("텍스트 복사", "button-quiet", async () => {
    try {
      await navigator.clipboard.writeText(current?.kind === "text" ? filledText() : reportToText(report));
      setMsg(msg, "보고서 내용을 복사했습니다. 메신저나 메일에 붙여넣으세요.", "is-ok");
    } catch (e) {
      setMsg(msg, "복사하지 못했습니다. 미리보기의 글자를 직접 선택해 복사해 주세요.", "is-error");
    }
  });

  foot.append(actions, msg);
  dialog.append(head, body, foot);
  draw();
  dialog.addEventListener("close", () => {
    if (!document.body.classList.contains("is-printing")) dialog.remove();
  });
  document.body.appendChild(dialog);
  dialog.showModal();
  wordBtn.focus();
}
