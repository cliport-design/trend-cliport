"use strict";
// ==========================================
// Trend Cliport 웹 대시보드
// · 확장 프로그램과 같은 Supabase 계정·데이터를 사용 (RLS로 본인 데이터만 조회)
// · 모든 화면 텍스트는 textContent로 넣어 스크립트 삽입(XSS)을 막음
// ==========================================

const SESSION_KEY = "tcDashboard.session";
const PAGE_SIZE = 1000; // Supabase 기본 최대 조회 행 수
const MAX_CLIPS = 5000;
const ARCHIVE_STEP = 30;
const ROUTES = ["overview", "trends", "archive", "adopted", "chats", "templates"];

const mainEl = document.getElementById("main");
const headerEl = document.getElementById("siteHeader");

// ---------- 작은 도우미 ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function safeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch (e) {
    return null;
  }
}

function fmtDay(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

function fmtShort(d) {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function normalizeKeyword(kw) {
  return String(kw).replace(/^#/, "").replace(/\s+/g, "").toLowerCase();
}

function isLowFit(clip) {
  return String(clip.fit_level || "").includes("하");
}

function fitClass(level) {
  const v = String(level || "");
  if (v.includes("상")) return "fit-high";
  if (v.includes("하")) return "fit-low";
  return "fit-mid";
}

function setMain(...nodes) {
  mainEl.textContent = "";
  nodes.forEach((n) => n && mainEl.appendChild(n));
}

// ---------- 설정 확인 ----------
function configProblem() {
  if (typeof SUPABASE_URL === "undefined" || typeof SUPABASE_ANON_KEY === "undefined") {
    return "config.js를 찾지 못했습니다. index.html과 같은 폴더에 config.js가 있는지 확인해 주세요.";
  }
  if (SUPABASE_URL.includes("YOUR_PROJECT_ID") || SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_KEY")) {
    return "config.js에 Supabase 주소와 키를 입력해 주세요. 확장 프로그램의 config.js와 같은 값입니다.";
  }
  return "";
}

function sbUrl(path) {
  return `${SUPABASE_URL.trim()}/rest/v1/${path}`;
}

// ==========================================
// 인증 (확장 프로그램과 같은 방식)
// ==========================================
let session = null;
class AuthRequiredError extends Error {}

function loadSession() {
  try {
    session = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch (e) {
    session = null;
  }
}

function saveSession(next) {
  session = next;
  try {
    if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    else localStorage.removeItem(SESSION_KEY);
  } catch (e) {
    /* 저장소를 쓸 수 없으면 이번 방문 동안만 유지 */
  }
}

function baseHeaders() {
  return { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY.trim() };
}

function translateAuthError(data, status) {
  const raw = String(data?.error_description || data?.msg || data?.message || data?.error || "");
  const t = `${raw} ${data?.error_code || data?.code || ""}`.toLowerCase();
  if (t.includes("invalid login") || t.includes("invalid_credentials")) return "이메일 또는 비밀번호가 올바르지 않습니다.";
  if (t.includes("not confirmed")) return "이메일 인증이 아직 끝나지 않았습니다. 메일함의 인증 링크를 눌러 주세요.";
  if (t.includes("same_password") || t.includes("different from the old")) return "새 비밀번호가 이전 비밀번호와 같습니다.";
  if (t.includes("password") && (t.includes("at least") || t.includes("weak"))) return "비밀번호가 너무 짧거나 약합니다. 6자 이상으로 입력해 주세요.";
  if (t.includes("rate limit") || status === 429) return "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.";
  return raw ? `인증 오류: ${raw}` : `인증 오류 (${status})`;
}

async function authPost(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  let data = {};
  try {
    res = await fetch(`${SUPABASE_URL.trim()}/auth/v1/${path}`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify(body),
      signal: controller.signal
    });
    data = await res.json().catch(() => ({}));
  } catch (e) {
    throw new Error(
      e.name === "AbortError" ? "인증 서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요." : "인증 서버에 연결하지 못했습니다."
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(translateAuthError(data, res.status));
  return data;
}

function toSession(d) {
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: Number(d.expires_at) || Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600),
    user: { id: d.user?.id || null, email: d.user?.email || null }
  };
}

let refreshPromise = null;
function refreshSession() {
  if (!session?.refresh_token) return Promise.reject(new AuthRequiredError("로그인이 필요합니다."));
  if (!refreshPromise) {
    refreshPromise = authPost("token?grant_type=refresh_token", { refresh_token: session.refresh_token })
      .then((d) => saveSession(toSession(d)))
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

async function getAccessToken() {
  if (!session?.access_token) throw new AuthRequiredError("로그인이 필요합니다.");
  if (session.expires_at - 60 <= Date.now() / 1000) {
    try {
      await refreshSession();
    } catch (e) {
      signedOut("로그인이 만료되었습니다. 다시 로그인해 주세요.");
      throw new AuthRequiredError("로그인이 만료되었습니다.");
    }
  }
  return session.access_token;
}

async function sbFetch(url, options = {}, retried = false) {
  const headers = { ...baseHeaders(), Authorization: `Bearer ${await getAccessToken()}`, ...(options.headers || {}) };
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && !retried) {
    try {
      await refreshSession();
    } catch (e) {
      signedOut("로그인이 만료되었습니다. 다시 로그인해 주세요.");
      throw new AuthRequiredError("로그인이 만료되었습니다.");
    }
    return sbFetch(url, options, true);
  }
  return res;
}

async function apiError(res, what) {
  const body = await res.json().catch(() => ({}));
  const detail = String(body.message || body.hint || "");
  if (res.status === 404 || detail.includes("does not exist")) {
    return new Error(`${what}: 테이블을 찾지 못했습니다. Supabase에 SQL 파일(02, 03)이 실행됐는지 확인해 주세요.`);
  }
  return new Error(`${what} (${res.status})${detail ? `: ${detail}` : ""}`);
}

// 비밀번호 재설정 메일의 링크로 돌아오면 주소 뒤에 토큰이 붙어 옴 (#access_token=...&type=recovery)
function consumeAuthRedirect() {
  const raw = location.hash.slice(1);
  if (!raw.includes("access_token") && !raw.includes("error_description")) return null;
  const p = new URLSearchParams(raw);
  history.replaceState(null, "", location.pathname + location.search);
  if (p.get("error_description")) return { error: p.get("error_description").replace(/\+/g, " ") };
  saveSession(
    toSession({
      access_token: p.get("access_token"),
      refresh_token: p.get("refresh_token"),
      expires_at: p.get("expires_at"),
      expires_in: p.get("expires_in")
    })
  );
  return { type: p.get("type") || "" };
}

// 링크로 로그인한 경우 이메일을 아직 모르므로 서버에서 받아옴
async function ensureUserEmail() {
  if (session?.user?.email) return;
  try {
    const res = await sbFetch(`${SUPABASE_URL.trim()}/auth/v1/user`);
    if (res.ok) {
      const u = await res.json();
      saveSession({ ...session, user: { id: u.id, email: u.email } });
    }
  } catch (e) {
    /* 이메일 표시만 못 할 뿐 사용에는 지장 없음 */
  }
}

function signedOut(message) {
  saveSession(null);
  state.clips = null;
  state.threads = null;
  state.templates = null;
  state.quota = null;
  renderLogin(message);
}

// ==========================================
// 상태와 데이터
// ==========================================
const state = {
  clips: null,
  threads: null,
  quota: null,
  trendMode: "week",
  trendPick: [],
  chatGroup: "week",
  archive: { q: "", period: "all", fit: "all", reported: "all", adopted: "all", sort: "new", shown: ARCHIVE_STEP },
  selected: new Set(), // 보고서로 만들 소재 (화면을 옮겨도 유지)
  adoptedGroup: "month",
  templates: null, // 보고 양식 (보고 양식 화면이나 보고서 창을 열 때 불러옴)
  activeThread: null
};

async function loadClips() {
  const all = [];
  const cols = "id,url,title,source,summary,key_points,action_point,fit_level,keywords,user_note,reported_at,adopted_at,adoption_note,created_at";
  for (let offset = 0; offset < MAX_CLIPS; offset += PAGE_SIZE) {
    const res = await sbFetch(sbUrl(`trend_clips?select=${cols}&order=created_at.desc&limit=${PAGE_SIZE}&offset=${offset}`));
    if (!res.ok) throw await apiError(res, "소재를 불러오지 못했습니다");
    const rows = await res.json();
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  state.clips = all;
  return all;
}

async function loadQuota() {
  try {
    const res = await sbFetch(sbUrl("rpc/get_ai_quota"), { method: "POST", body: "{}" });
    state.quota = res.ok ? await res.json() : null;
  } catch (e) {
    state.quota = null;
  }
  renderPlanBadge();
}

async function loadThreads() {
  const res = await sbFetch(sbUrl("chat_threads?select=id,title,updated_at&order=updated_at.desc&limit=100"));
  if (!res.ok) throw await apiError(res, "대화 목록을 불러오지 못했습니다");
  state.threads = await res.json();
  return state.threads;
}

// ---------- 키워드 집계 ----------
function startOfWeek(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (d.getDay() + 6) % 7; // 월요일 시작
  d.setDate(d.getDate() - offset);
  return d;
}

function bucketStarts(mode, count, now = new Date()) {
  const starts = [];
  let cur = mode === "week" ? startOfWeek(now) : new Date(now.getFullYear(), now.getMonth(), 1);
  for (let i = 0; i < count; i++) {
    starts.unshift(cur);
    cur = mode === "week"
      ? new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() - 7)
      : new Date(cur.getFullYear(), cur.getMonth() - 1, 1);
  }
  return starts;
}

function bucketIndex(date, starts) {
  for (let i = starts.length - 1; i >= 0; i--) if (date >= starts[i]) return i;
  return -1;
}

// 기간별 키워드 빈도 (적합도 하 제외, 한 소재 안의 같은 키워드는 1회)
function keywordMatrix(clips, mode, count, now = new Date()) {
  const starts = bucketStarts(mode, count, now);
  const map = new Map();
  const totals = new Array(count).fill(0);
  clips.forEach((clip) => {
    if (isLowFit(clip)) return;
    const d = new Date(clip.created_at);
    if (isNaN(d.getTime()) || d > now) return;
    const bi = bucketIndex(d, starts);
    if (bi < 0) return;
    totals[bi]++;
    const seen = new Set();
    (Array.isArray(clip.keywords) ? clip.keywords : []).forEach((kw) => {
      const key = normalizeKeyword(kw);
      if (!key || seen.has(key)) return;
      seen.add(key);
      if (!map.has(key)) {
        map.set(key, { label: "", spellings: new Map(), counts: new Array(count).fill(0), total: 0 });
      }
      const row = map.get(key);
      const spelling = String(kw).replace(/^#/, "").trim();
      row.spellings.set(spelling, (row.spellings.get(spelling) || 0) + 1);
      row.counts[bi]++;
      row.total++;
    });
  });
  // 같은 키워드의 여러 표기(Y2K, y2k) 중 가장 많이 쓴 표기로 보여 줌
  map.forEach((row) => {
    const hasUpper = (t) => (t !== t.toLowerCase() ? 1 : 0); // 같은 횟수면 대문자 표기(Y2K)를 우선
    row.label = [...row.spellings.entries()].sort((a, b) => b[1] - a[1] || hasUpper(b[0]) - hasUpper(a[0]))[0][0];
  });
  return { starts, rows: [...map.values()], totals };
}

function changeOf(cur, prev) {
  if (cur > 0 && prev === 0) return { text: "새로 등장", cls: "is-new" };
  const d = cur - prev;
  if (d > 0) return { text: `▲ ${d}`, cls: "is-up" };
  if (d < 0) return { text: `▼ ${Math.abs(d)}`, cls: "is-down" };
  return { text: "변화 없음", cls: "is-flat" };
}

// ==========================================
// 화면: 로그인 · 비밀번호 재설정
// ==========================================
function renderLogin(message = "", tone = "") {
  headerEl.hidden = true;
  const wrap = el("section", "auth-wrap");
  const brand = el("div", "auth-brand");
  brand.append(el("span", "brand-dot"), el("strong", null, "Trend Cliport"));
  const title = el("h1", "page-title", "대시보드 로그인");
  const desc = el("p", "page-desc", "확장 프로그램과 같은 계정으로 로그인하면 모아 둔 소재와 기획 대화를 넓은 화면에서 볼 수 있습니다.");

  const form = el("form", "panel");
  form.noValidate = true;
  const emailField = labeled("이메일", "email", "email", "name@company.com", "email");
  const pwField = labeled("비밀번호", "password", "password", "6자 이상", "current-password");
  const submit = el("button", "button button-primary", "로그인");
  submit.type = "submit";
  const msg = el("p", `form-message ${tone}`, message);
  msg.setAttribute("role", "status");
  const foot = el("div", "auth-foot");
  const forgot = el("button", "text-button", "비밀번호를 잊으셨나요?");
  forgot.type = "button";
  foot.appendChild(forgot);
  const actions = el("div", "auth-actions");
  actions.appendChild(submit);
  form.append(emailField.wrap, pwField.wrap, actions, msg, foot);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = emailField.input.value.trim();
    const password = pwField.input.value;
    if (!email.includes("@") || password.length < 6) {
      setMsg(msg, "이메일과 6자 이상의 비밀번호를 입력해 주세요.", "is-error");
      return;
    }
    submit.disabled = true;
    setMsg(msg, "로그인 중입니다.");
    try {
      saveSession(toSession(await authPost("token?grant_type=password", { email, password })));
      startApp();
    } catch (err) {
      setMsg(msg, err.message, "is-error");
    } finally {
      submit.disabled = false;
    }
  });

  forgot.addEventListener("click", async () => {
    const email = emailField.input.value.trim();
    if (!email.includes("@")) {
      setMsg(msg, "비밀번호를 재설정할 이메일을 위 칸에 먼저 입력해 주세요.", "is-error");
      emailField.input.focus();
      return;
    }
    forgot.disabled = true;
    try {
      const back = encodeURIComponent(location.origin + location.pathname);
      await authPost(`recover?redirect_to=${back}`, { email });
      setMsg(msg, "재설정 메일을 보냈습니다. 메일의 링크를 누르면 이 페이지에서 새 비밀번호를 정할 수 있습니다.", "is-ok");
    } catch (err) {
      setMsg(msg, err.message, "is-error");
    } finally {
      forgot.disabled = false;
    }
  });

  wrap.append(brand, title, desc, form);
  setMain(wrap);
  emailField.input.focus();
}

function renderPasswordReset() {
  headerEl.hidden = true;
  const wrap = el("section", "reset-wrap");
  const title = el("h1", "page-title", "새 비밀번호 정하기");
  const desc = el("p", "page-desc", "앞으로 확장 프로그램과 대시보드에서 쓸 새 비밀번호를 입력해 주세요.");
  const form = el("form", "panel");
  form.noValidate = true;
  const pw = labeled("새 비밀번호", "password", "password", "6자 이상", "new-password");
  const pw2 = labeled("한 번 더 입력", "password", "password", "", "new-password");
  const submit = el("button", "button button-primary", "비밀번호 바꾸기");
  submit.type = "submit";
  const msg = el("p", "form-message");
  msg.setAttribute("role", "status");
  const actions = el("div", "auth-actions");
  actions.appendChild(submit);
  form.append(pw.wrap, pw2.wrap, actions, msg);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (pw.input.value.length < 6) return setMsg(msg, "비밀번호는 6자 이상이어야 합니다.", "is-error");
    if (pw.input.value !== pw2.input.value) return setMsg(msg, "두 비밀번호가 다릅니다.", "is-error");
    submit.disabled = true;
    try {
      const res = await sbFetch(`${SUPABASE_URL.trim()}/auth/v1/user`, {
        method: "PUT",
        body: JSON.stringify({ password: pw.input.value })
      });
      if (!res.ok) throw new Error(translateAuthError(await res.json().catch(() => ({})), res.status));
      setMsg(msg, "비밀번호를 바꿨습니다. 대시보드로 이동합니다.", "is-ok");
      setTimeout(startApp, 900);
    } catch (err) {
      if (!(err instanceof AuthRequiredError)) setMsg(msg, err.message, "is-error");
      submit.disabled = false;
    }
  });

  wrap.append(title, desc, form);
  setMain(wrap);
  pw.input.focus();
}

function labeled(label, type, name, placeholder, autocomplete) {
  const wrap = el("label", "field");
  wrap.appendChild(el("span", "field-label", label));
  const input = el("input", "input");
  input.type = type;
  input.name = name;
  if (placeholder) input.placeholder = placeholder;
  if (autocomplete) input.autocomplete = autocomplete;
  wrap.appendChild(input);
  return { wrap, input };
}

function setMsg(node, text, cls = "") {
  node.className = `form-message ${cls}`;
  node.textContent = text;
}

// ==========================================
// 화면 공통
// ==========================================
function renderPlanBadge() {
  const badge = document.getElementById("planBadge");
  const q = state.quota;
  if (!q) {
    badge.hidden = true;
    return;
  }
  badge.hidden = false;
  if (q.chat_limit == null) badge.textContent = `${String(q.plan).toUpperCase()} 플랜`;
  else badge.textContent = `무료 플랜, 대화 ${Math.max(0, q.chat_limit - q.chat_used)}/${q.chat_limit}회 남음`;
}

function markActiveTab(route) {
  document.querySelectorAll(".tabs a").forEach((a) => {
    if (a.dataset.route === route) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

function renderError(err, retry) {
  const box = el("div", "notice");
  box.appendChild(el("p", null, err.message));
  const btn = el("button", "button button-quiet", "다시 불러오기");
  btn.type = "button";
  btn.addEventListener("click", retry);
  setMain(box, btn);
}

async function route() {
  if (!session) return;
  const name = ROUTES.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  markActiveTab(name);
  try {
    if (name === "chats") await renderChats();
    else if (name === "templates") await renderTemplates();
    else {
      if (!state.clips) {
        setMain(el("p", "loading-line", "소재를 불러오는 중입니다."));
        await loadClips();
      }
      if (name === "overview") renderOverview();
      else if (name === "trends") renderTrends();
      else if (name === "adopted") renderAdopted();
      else renderArchive();
    }
  } catch (err) {
    if (err instanceof AuthRequiredError) return;
    renderError(err, route);
  }
}

// ==========================================
// 화면: 요약
// ==========================================
function renderOverview() {
  const clips = state.clips;
  const now = new Date();
  const m = keywordMatrix(clips, "week", 2, now);
  const weekStart = m.starts[1];
  const top = m.rows
    .filter((r) => r.counts[1] > 0)
    .sort((a, b) => b.counts[1] - a.counts[1] || (b.counts[1] - b.counts[0]) - (a.counts[1] - a.counts[0]))
    .slice(0, 5);

  const hero = el("section", "hero");
  const head = el("div", "hero-head");
  head.append(el("h1", "page-title", "이번 주 떠오르는 키워드"), el("span", "hero-range", `${fmtShort(weekStart)}부터 오늘까지`));
  hero.appendChild(head);

  if (top.length === 0) {
    hero.appendChild(
      el("p", "empty", "이번 주에 모은 소재가 아직 없습니다. 확장 프로그램에서 기사를 캡처하면 여기에 키워드가 쌓입니다.")
    );
  } else {
    const list = el("ol", "rank-list");
    top.forEach((r) => {
      const ch = changeOf(r.counts[1], r.counts[0]);
      const li = el("li", "rank-item");
      li.append(el("span", "rank-word", r.label), el("span", "rank-count", `${r.counts[1]}건`), el("span", `rank-change ${ch.cls}`, ch.text));
      list.appendChild(li);
    });
    hero.appendChild(list);
  }

  // 이번 주 한 줄 요약
  const thisWeek = clips.filter((c) => new Date(c.created_at) >= weekStart);
  const lastWeek = clips.filter((c) => {
    const d = new Date(c.created_at);
    return d >= m.starts[0] && d < weekStart;
  });
  const reported = thisWeek.filter((c) => c.reported_at).length;
  const diff = thisWeek.length - lastWeek.length;
  const diffText = diff > 0 ? `지난주보다 ${diff}건 많습니다.` : diff < 0 ? `지난주보다 ${-diff}건 적습니다.` : "지난주와 같습니다.";
  hero.appendChild(
    el("p", "summary-line", `이번 주에 소재 ${thisWeek.length}건을 모았고 그중 ${reported}건을 보고했습니다. ${diffText}`)
  );

  // 최근 소재 + 전체 현황
  const grid = el("div", "overview-grid");
  const recent = el("section", "panel");
  recent.appendChild(el("h2", "section-title", "최근 모은 소재"));
  if (clips.length === 0) recent.appendChild(el("p", "empty", "아직 모은 소재가 없습니다."));
  else recent.appendChild(clipList(clips.slice(0, 5)));
  const more = el("a", null, "소재 아카이브에서 모두 보기");
  more.href = "#archive";
  recent.appendChild(more);

  const totals = el("section", "panel");
  totals.appendChild(el("h2", "section-title", "지금까지"));
  const allReported = clips.filter((c) => c.reported_at).length;
  const noted = clips.filter((c) => c.user_note && c.user_note.trim()).length;
  totals.appendChild(barList([
    { label: "모은 소재", value: clips.length, max: clips.length },
    { label: "보고한 소재", value: allReported, max: clips.length },
    { label: "의견을 남긴 소재", value: noted, max: clips.length },
    { label: "채택된 소재", value: clips.filter((c) => c.adopted_at).length, max: clips.length }
  ]));

  grid.append(recent, totals);
  setMain(hero, grid);
}

// ==========================================
// 화면: 키워드 흐름
// ==========================================
function renderTrends() {
  const mode = state.trendMode;
  const count = mode === "week" ? 8 : 6;
  const now = new Date();
  const m = keywordMatrix(state.clips, mode, count, now);
  const last = count - 1;
  const curLabel = mode === "week" ? "이번 주" : "이번 달";
  const prevLabel = mode === "week" ? "지난주" : "지난달";
  const periodLabels = m.starts.map((s, i) =>
    i === last ? curLabel : mode === "week" ? fmtShort(s) : `${s.getMonth() + 1}월`
  );

  const title = el("h1", "page-title", "키워드 흐름");
  const desc = el("p", "page-desc", "모은 소재의 키워드를 기간별로 셌습니다. 적합도 하로 판정된 소재는 빠집니다.");

  const toolbar = el("div", "toolbar");
  toolbar.appendChild(
    segmented("집계 단위", [["week", "주간"], ["month", "월간"]], mode, (value) => {
      state.trendMode = value;
      renderTrends();
    })
  );

  // ---------- 1. 이번 기간 vs 지난 기간 ----------
  const compare = el("section", "panel");
  const compareHead = el("div", "panel-head");
  compareHead.appendChild(el("h2", "section-title", `${curLabel} 많이 모은 키워드`));
  const legend = el("div", "compare-legend");
  legend.append(legendItem("is-cur", curLabel), legendItem("is-prev", prevLabel));
  compareHead.appendChild(legend);
  compare.appendChild(compareHead);

  const compareRows = m.rows
    .filter((r) => r.counts[last] > 0 || r.counts[last - 1] > 0)
    .sort((a, b) => b.counts[last] - a.counts[last] || b.counts[last - 1] - a.counts[last - 1])
    .slice(0, 8);
  if (compareRows.length === 0) {
    compare.appendChild(el("p", "empty", `${curLabel}와 ${prevLabel}에 모은 소재가 없습니다. 기사를 캡처하면 여기에 쌓입니다.`));
  } else {
    const maxC = Math.max(1, ...compareRows.flatMap((r) => [r.counts[last], r.counts[last - 1]]));
    const list = el("ul", "compare-list");
    compareRows.forEach((r) => {
      const cur = r.counts[last];
      const prev = r.counts[last - 1];
      const li = el("li", "compare-row");
      const name = el("span", "compare-kw", r.label);
      name.title = r.label;
      const bars = el("span", "compare-bars");
      const prevBar = el("span", "bar-prev");
      prevBar.style.setProperty("--w", `${(prev / maxC) * 100}%`);
      const curBar = el("span", "bar-cur");
      curBar.style.setProperty("--w", `${(cur / maxC) * 100}%`);
      prevBar.hidden = prev === 0; // 0건이면 빈 테두리만 남지 않도록 숨김
      curBar.hidden = cur === 0;
      bars.append(prevBar, curBar);
      bars.setAttribute("aria-hidden", "true");
      const ch = changeOf(cur, prev);
      li.append(
        name,
        bars,
        el("span", "compare-val", `${cur}건`),
        el("span", `compare-change ${ch.cls}`, ch.text)
      );
      li.setAttribute("aria-label", `${r.label}: ${curLabel} ${cur}건, ${prevLabel} ${prev}건, ${ch.text}`);
      list.appendChild(li);
    });
    compare.appendChild(list);
  }

  // ---------- 2. 기간별 추이 (꺾은선) ----------
  const trend = el("section", "panel");
  const trendHead = el("div", "panel-head");
  trendHead.appendChild(el("h2", "section-title", mode === "week" ? "최근 8주 추이" : "최근 6개월 추이"));
  trend.appendChild(trendHead);

  const candidates = m.rows
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || b.counts[last] - a.counts[last])
    .slice(0, 8);

  if (candidates.length === 0) {
    trend.appendChild(el("p", "empty", "이 기간에 모은 소재가 없습니다. 기사를 캡처하면 키워드 추이가 그려집니다."));
  } else {
    const keyOf = (r) => normalizeKeyword(r.label);
    const valid = new Set(candidates.map(keyOf));
    state.trendPick = (state.trendPick || []).filter((k) => valid.has(k));
    if (state.trendPick.length === 0) state.trendPick = candidates.slice(0, 3).map(keyOf);

    const chipRow = el("div", "chips");
    chipRow.setAttribute("role", "group");
    chipRow.setAttribute("aria-label", "비교할 키워드 (최대 5개)");
    const hint = el("p", "chip-hint");
    hint.setAttribute("aria-live", "polite");
    const chartBox = el("div", "chart-box");
    const tableBox = el("div");

    const draw = () => {
      chipRow.textContent = "";
      candidates.forEach((r) => {
        const key = keyOf(r);
        const slot = state.trendPick.indexOf(key);
        const chip = el("button", `chip${slot >= 0 ? ` is-on c${slot + 1}` : ""}`);
        chip.type = "button";
        chip.setAttribute("aria-pressed", String(slot >= 0));
        chip.append(el("span", "chip-dot"), el("span", null, r.label));
        chip.addEventListener("click", () => {
          const i = state.trendPick.indexOf(key);
          if (i >= 0) {
            if (state.trendPick.length === 1) {
              hint.textContent = "키워드를 하나 이상 골라 주세요.";
              return;
            }
            state.trendPick.splice(i, 1);
          } else {
            if (state.trendPick.length >= 5) {
              hint.textContent = "한 번에 5개까지 비교할 수 있습니다. 다른 키워드를 먼저 빼 주세요.";
              return;
            }
            state.trendPick.push(key);
          }
          hint.textContent = "";
          draw();
        });
        chipRow.appendChild(chip);
      });
      const series = state.trendPick.map((key, slot) => {
        const r = candidates.find((c) => keyOf(c) === key);
        return { label: r.label, values: r.counts, slot: slot + 1 };
      });
      lastChart = { box: chartBox, labels: periodLabels, series, current: last };
      drawLineChart(chartBox, periodLabels, series, last);
      tableBox.textContent = "";
      tableBox.appendChild(numbersTable(periodLabels, candidates));
    };

    trend.append(chipRow, hint, chartBox, tableBox);
    queueMicrotask(draw);
  }

  // ---------- 3. 출처와 적합도 분포 (같은 기간) ----------
  const inRange = state.clips.filter((c) => new Date(c.created_at) >= m.starts[0]);
  const sources = new Map();
  inRange.forEach((c) => sources.set(c.source || "출처 없음", (sources.get(c.source || "출처 없음") || 0) + 1));
  const topSources = [...sources.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const srcPanel = el("section", "panel");
  srcPanel.appendChild(el("h2", "section-title", "많이 모은 출처"));
  if (topSources.length === 0) srcPanel.appendChild(el("p", "empty", "이 기간에 모은 소재가 없습니다."));
  else srcPanel.appendChild(barList(topSources.map(([label, value]) => ({ label, value, max: topSources[0][1] }))));

  const fitPanel = el("section", "panel");
  fitPanel.appendChild(el("h2", "section-title", "적합도 분포"));
  const fitCount = (k) => inRange.filter((c) => String(c.fit_level || "").includes(k)).length;
  if (inRange.length === 0) fitPanel.appendChild(el("p", "empty", "이 기간에 모은 소재가 없습니다."));
  else
    fitPanel.appendChild(
      barList([
        { label: "적합도 상", value: fitCount("상"), max: inRange.length },
        { label: "적합도 중", value: fitCount("중"), max: inRange.length, cls: "is-mid" },
        { label: "적합도 하", value: fitCount("하"), max: inRange.length, cls: "is-low" }
      ])
    );

  const two = el("div", "two-col");
  two.append(srcPanel, fitPanel);
  setMain(title, desc, toolbar, compare, trend, two);
}

function segmented(label, options, current, onPick) {
  const seg = el("div", "segmented");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);
  options.forEach(([value, text]) => {
    const b = el("button", null, text);
    b.type = "button";
    b.setAttribute("aria-pressed", String(current === value));
    b.addEventListener("click", () => onPick(value));
    seg.appendChild(b);
  });
  return seg;
}

function legendItem(cls, text) {
  const item = el("span", "legend-item");
  item.append(el("span", `legend-swatch ${cls}`), el("span", null, text));
  return item;
}

// 정확한 숫자가 필요할 때 펼쳐 보는 표
function numbersTable(labels, rows) {
  const details = el("details", "numbers");
  details.appendChild(el("summary", null, "숫자로 보기"));
  const wrap = el("div", "table-wrap");
  const table = el("table", "num-table");
  const hr = el("tr");
  const th0 = el("th", null, "키워드");
  th0.scope = "col";
  hr.appendChild(th0);
  labels.forEach((l) => {
    const th = el("th", null, l);
    th.scope = "col";
    hr.appendChild(th);
  });
  const thead = el("thead");
  thead.appendChild(hr);
  const tbody = el("tbody");
  rows.forEach((r) => {
    const tr = el("tr");
    const th = el("th", null, r.label);
    th.scope = "row";
    tr.appendChild(th);
    r.counts.forEach((c) => tr.appendChild(el("td", c ? "" : "is-zero", String(c))));
    tbody.appendChild(tr);
  });
  table.append(thead, tbody);
  wrap.appendChild(table);
  details.appendChild(wrap);
  return details;
}

// ---------- 꺾은선 그래프 (외부 라이브러리 없이 SVG로 그림) ----------
const SVG_NS = "http://www.w3.org/2000/svg";
let lastChart = null;

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)));
  if (text !== undefined) node.textContent = text;
  return node;
}

function drawLineChart(box, labels, series, current) {
  box.textContent = "";
  const width = Math.max(300, Math.floor(box.clientWidth || 640));
  const narrow = width < 480;
  const height = narrow ? 220 : 280;
  const pad = { l: 34, r: 14, t: 14, b: 30 };
  const peak = Math.max(1, ...series.flatMap((s) => s.values));
  const step = peak <= 5 ? 1 : Math.ceil(peak / 4);
  const yMax = Math.max(step * Math.ceil(peak / step), 2);
  const span = labels.length > 1 ? (width - pad.l - pad.r) / (labels.length - 1) : 0;
  const x = (i) => pad.l + i * span;
  const y = (v) => pad.t + (1 - v / yMax) * (height - pad.t - pad.b);

  const summary = series
    .map((s) => `${s.label}: ${labels.map((l, i) => `${l} ${s.values[i]}건`).join(", ")}`)
    .join(". ");
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, width, height, class: "chart", role: "img", "aria-label": summary });

  // 이번 기간 강조 배경
  svg.appendChild(svgEl("rect", { x: x(current) - span / 2, y: pad.t, width: span / 2 + pad.r, height: height - pad.t - pad.b, class: "current-band" }));

  // 가로 눈금
  for (let v = 0; v <= yMax; v += step) {
    svg.appendChild(svgEl("line", { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: "grid" }));
    svg.appendChild(svgEl("text", { x: pad.l - 8, y: y(v) + 4, class: "axis", "text-anchor": "end" }, String(v)));
  }
  // 기간 이름
  labels.forEach((l, i) => {
    if (narrow && i % 2 === 1 && i !== current) return; // 좁은 화면에서는 하나 걸러 표시
    svg.appendChild(svgEl("text", { x: x(i), y: height - 8, class: `axis${i === current ? " is-current" : ""}`, "text-anchor": "middle" }, l));
  });

  // 선과 점
  series.forEach((s) => {
    const d = s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    svg.appendChild(svgEl("path", { d, class: `line c${s.slot}` }));
    s.values.forEach((v, i) => {
      svg.appendChild(svgEl("circle", { cx: x(i), cy: y(v), r: i === current ? 5 : 3.5, class: `dot c${s.slot}` }));
    });
  });

  // 마우스를 올리거나 누르면 그 기간의 건수 표시
  const guide = svgEl("line", { x1: 0, x2: 0, y1: pad.t, y2: height - pad.b, class: "guide", visibility: "hidden" });
  svg.appendChild(guide);
  const tip = el("div", "chart-tip");
  tip.hidden = true;

  const show = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * width;
    const idx = Math.max(0, Math.min(labels.length - 1, Math.round((px - pad.l) / (span || 1))));
    guide.setAttribute("x1", x(idx));
    guide.setAttribute("x2", x(idx));
    guide.setAttribute("visibility", "visible");
    tip.textContent = "";
    tip.appendChild(el("strong", null, labels[idx]));
    [...series]
      .sort((a, b) => b.values[idx] - a.values[idx])
      .forEach((s) => {
        const row = el("span", `tip-row c${s.slot}`);
        row.append(el("span", "chip-dot"), el("span", null, s.label), el("span", "tip-val", `${s.values[idx]}건`));
        tip.appendChild(row);
      });
    tip.hidden = false;
    const left = (x(idx) / width) * rect.width;
    const tipW = tip.offsetWidth || 140;
    tip.style.left = `${Math.min(Math.max(left - tipW / 2, 0), rect.width - tipW)}px`;
  };
  svg.addEventListener("pointermove", (e) => show(e.clientX));
  svg.addEventListener("pointerdown", (e) => show(e.clientX));
  svg.addEventListener("pointerleave", () => {
    guide.setAttribute("visibility", "hidden");
    tip.hidden = true;
  });

  box.append(svg, tip);
}

// 창 크기가 바뀌면 그래프를 새 너비에 맞춰 다시 그림
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (lastChart && document.body.contains(lastChart.box)) {
      drawLineChart(lastChart.box, lastChart.labels, lastChart.series, lastChart.current);
    }
  }, 150);
});

function barList(items) {
  const ul = el("ul", "bar-list");
  items.forEach((it) => {
    const li = el("li", "bar-item");
    li.append(el("span", "bar-label", it.label), el("span", "bar-value", `${it.value}건`));
    const track = el("span", "bar-track");
    const fill = el("span", `bar-fill ${it.cls || ""}`);
    fill.style.setProperty("--w", `${it.max ? Math.round((it.value / it.max) * 100) : 0}%`);
    track.appendChild(fill);
    li.appendChild(track);
    ul.appendChild(li);
  });
  return ul;
}

// ==========================================
// 화면: 소재 아카이브
// ==========================================
function filteredClips() {
  const f = state.archive;
  const q = f.q.trim().toLowerCase();
  const since = f.period === "all" ? null : Date.now() - Number(f.period) * 86400000;
  let list = state.clips.filter((c) => {
    if (since && new Date(c.created_at).getTime() < since) return false;
    if (f.fit !== "all" && !String(c.fit_level || "").includes(f.fit)) return false;
    if (f.reported === "yes" && !c.reported_at) return false;
    if (f.reported === "no" && c.reported_at) return false;
    if (f.adopted === "yes" && !c.adopted_at) return false;
    if (f.adopted === "no" && c.adopted_at) return false;
    if (!q) return true;
    const hay = [c.title, c.summary, c.action_point, c.user_note, c.adoption_note, c.source,
      ...(Array.isArray(c.key_points) ? c.key_points : []), ...(Array.isArray(c.keywords) ? c.keywords : [])]
      .join(" ")
      .toLowerCase();
    return q.split(/\s+/).every((word) => hay.includes(word));
  });
  if (f.sort === "old") list = [...list].reverse();
  return list;
}

function renderArchive() {
  const f = state.archive;
  const title = el("h1", "page-title", "소재 아카이브");
  const desc = el("p", "page-desc", "제목, 요약, 키워드, 내 의견, 출처에서 찾습니다. 여러 단어를 넣으면 모두 포함된 소재만 보여 줍니다.");

  const filters = el("div", "filters");
  const search = el("input", "input");
  search.type = "search";
  search.placeholder = "예: 데님 숏폼";
  search.value = f.q;
  search.setAttribute("aria-label", "소재 검색");
  filters.appendChild(search);
  const selects = [
    ["period", "기간", [["all", "전체 기간"], ["7", "최근 7일"], ["30", "최근 30일"], ["90", "최근 90일"]]],
    ["fit", "적합도", [["all", "모든 적합도"], ["상", "적합도 상"], ["중", "적합도 중"], ["하", "적합도 하"]]],
    ["reported", "보고 여부", [["all", "보고 여부 전체"], ["yes", "보고한 소재"], ["no", "보고 안 한 소재"]]],
    ["adopted", "채택 여부", [["all", "채택 여부 전체"], ["yes", "채택된 소재"], ["no", "채택 전 소재"]]],
    ["sort", "정렬", [["new", "최신순"], ["old", "오래된순"]]]
  ].map(([key, label, options]) => {
    const s = el("select", "select");
    s.setAttribute("aria-label", label);
    options.forEach(([v, t]) => {
      const o = el("option", null, t);
      o.value = v;
      s.appendChild(o);
    });
    s.value = f[key];
    s.addEventListener("change", () => {
      f[key] = s.value;
      f.shown = ARCHIVE_STEP;
      drawResults();
    });
    filters.appendChild(s);
    return s;
  });
  void selects;

  const countEl = el("p", "result-count");
  countEl.setAttribute("aria-live", "polite");
  const results = el("div", "panel");

  let typing;
  search.addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      f.q = search.value;
      f.shown = ARCHIVE_STEP;
      drawResults();
    }, 200);
  });

  function drawResults() {
    refreshReportBar();
    const list = filteredClips();
    countEl.textContent = state.clips.length === 0 ? "" : `${list.length}건`;
    results.textContent = "";
    if (state.clips.length === 0) {
      results.appendChild(el("p", "empty", "아직 모은 소재가 없습니다. 확장 프로그램에서 기사를 캡처해 보세요."));
      return;
    }
    if (list.length === 0) {
      results.appendChild(el("p", "empty", "조건에 맞는 소재가 없습니다. 검색어를 줄이거나 필터를 전체로 바꿔 보세요."));
      return;
    }
    results.appendChild(clipList(list.slice(0, f.shown), { actions: true, onChange: drawResults }));
    if (list.length > f.shown) {
      const row = el("div", "more-row");
      const btn = el("button", "button button-quiet", `${Math.min(ARCHIVE_STEP, list.length - f.shown)}건 더 보기`);
      btn.type = "button";
      btn.addEventListener("click", () => {
        f.shown += ARCHIVE_STEP;
        drawResults();
      });
      row.appendChild(btn);
      results.appendChild(row);
    }
  }

  const bar = reportBar(() => filteredClips());
  setMain(title, desc, filters, bar.node, countEl, results);
  drawResults();
}

// actions가 켜지면 보고서 선택, 채택 표시, 삭제를 함께 보여 줌
function clipList(clips, { actions = false, onChange = null } = {}) {
  const ul = el("ul", "clip-list");
  clips.forEach((c) => {
    const li = el("li", "clip-row");
    const head = el("div", "clip-head");
    if (actions) {
      const box = el("input", "clip-select");
      box.type = "checkbox";
      box.checked = state.selected.has(String(c.id));
      box.setAttribute("aria-label", `${c.title || "이 소재"} 보고서에 넣기`);
      box.addEventListener("change", () => {
        if (box.checked) state.selected.add(String(c.id));
        else state.selected.delete(String(c.id));
        refreshReportBar();
      });
      head.appendChild(box);
    }
    const href = safeHttpUrl(c.url);
    const titleEl = el(href ? "a" : "span", "clip-title", c.title || "(제목 없음)");
    if (href) {
      titleEl.href = href;
      titleEl.target = "_blank";
      titleEl.rel = "noopener noreferrer";
    }
    head.appendChild(titleEl);
    li.appendChild(head);

    const meta = el("div", "clip-meta");
    meta.append(el("span", null, c.source || "출처 없음"), el("span", null, fmtDay(c.created_at)));
    meta.appendChild(el("span", `fit ${fitClass(c.fit_level)}`, c.fit_level || "적합도 미정"));
    if (c.reported_at) meta.appendChild(el("span", "reported", `${fmtDay(c.reported_at)} 보고함`));
    if (c.adopted_at) meta.appendChild(el("span", "adopted", `${fmtDay(c.adopted_at)} 채택`));
    li.appendChild(meta);

    if (c.summary) li.appendChild(el("p", "clip-summary", c.summary));
    const points = Array.isArray(c.key_points) ? c.key_points.filter(Boolean) : [];
    if (points.length) {
      const pts = el("ul", "clip-points");
      points.forEach((pt) => pts.appendChild(el("li", null, pt)));
      li.appendChild(pts);
    }
    if (c.user_note && c.user_note.trim()) li.appendChild(el("p", "clip-note", `내 의견: ${c.user_note.trim()}`));
    if (c.adoption_note && c.adoption_note.trim()) li.appendChild(el("p", "clip-note is-adopted", `채택 메모: ${c.adoption_note.trim()}`));

    const foot = el("div", "clip-foot");
    (Array.isArray(c.keywords) ? c.keywords : []).forEach((k) => foot.appendChild(el("span", "tag", `#${String(k).replace(/^#/, "")}`)));
    if (actions) {
      const tools = el("span", "clip-tools");
      if (c.adopted_at) {
        const undo = el("button", "text-button", "채택 취소");
        undo.type = "button";
        undo.addEventListener("click", () => {
          if (confirm(`‘${c.title || "이 소재"}’의 채택 표시를 취소할까요? 채택 메모도 함께 지워집니다.`)) setAdoption(c, false, "", onChange);
        });
        tools.appendChild(undo);
      } else {
        const mark = el("button", "text-button is-strong", "채택 표시");
        mark.type = "button";
        mark.addEventListener("click", () => {
          if (li.querySelector(".adopt-form")) return;
          li.insertBefore(adoptForm(c, onChange), foot);
          li.querySelector(".adopt-form input").focus();
        });
        tools.appendChild(mark);
      }
      const del = el("button", "text-button is-danger", "삭제");
      del.type = "button";
      del.setAttribute("aria-label", `${c.title || "이 소재"} 삭제`);
      del.addEventListener("click", () => deleteClip(c, onChange));
      tools.appendChild(del);
      foot.appendChild(tools);
    }
    li.appendChild(foot);
    ul.appendChild(li);
  });
  return ul;
}

// 팀장·상사 컨펌을 받은 소재를 채택으로 기록 (메모는 선택)
function adoptForm(clip, onChange) {
  const form = el("form", "adopt-form");
  form.noValidate = true;
  const input = el("input", "input");
  input.type = "text";
  input.maxLength = 200;
  input.placeholder = "채택 메모 (선택). 예: 다음 주 숏폼 1편으로 진행";
  input.setAttribute("aria-label", "채택 메모");
  const save = el("button", "button button-primary", "채택으로 저장");
  save.type = "submit";
  const cancel = el("button", "button button-quiet", "취소");
  cancel.type = "button";
  cancel.addEventListener("click", () => form.remove());
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    save.disabled = true;
    setAdoption(clip, true, input.value.trim(), onChange).finally(() => {
      save.disabled = false;
    });
  });
  form.append(input, save, cancel);
  return form;
}

async function setAdoption(clip, adopted, note, onChange) {
  const body = adopted
    ? { adopted_at: new Date().toISOString(), adoption_note: note || null }
    : { adopted_at: null, adoption_note: null };
  try {
    const res = await sbFetch(sbUrl(`trend_clips?id=eq.${encodeURIComponent(clip.id)}`), {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw await apiError(res, "채택 상태를 저장하지 못했습니다");
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) throw new Error("채택 상태를 저장하지 못했습니다. 권한을 확인해 주세요.");
    Object.assign(clip, body, rows[0]);
    if (onChange) onChange();
  } catch (err) {
    if (!(err instanceof AuthRequiredError)) alert(err.message);
  }
}

// ---------- 보고서 막대: 고른 소재로 일일 보고, 이번 주 주간 보고 ----------
let activeReportBar = null;

function reportBar() {
  const node = el("div", "report-bar");
  const count = el("span", "report-count");
  count.setAttribute("aria-live", "polite");
  const daily = el("button", "button button-primary", "고른 소재로 보고서 만들기");
  daily.type = "button";
  const weekly = el("button", "button button-quiet", "이번 주 주간 보고서");
  weekly.type = "button";
  const clear = el("button", "text-button", "선택 해제");
  clear.type = "button";

  daily.addEventListener("click", () => {
    const picked = state.clips.filter((c) => state.selected.has(String(c.id)));
    if (picked.length) openReportDialog(buildDailyReport(picked));
  });
  weekly.addEventListener("click", () => openReportDialog(buildWeeklyReport(state.clips)));
  clear.addEventListener("click", () => {
    state.selected.clear();
    document.querySelectorAll(".clip-select").forEach((b) => (b.checked = false));
    refresh();
  });

  function refresh() {
    // 지워진 소재는 선택에서도 뺌
    const ids = new Set(state.clips.map((c) => String(c.id)));
    [...state.selected].forEach((id) => ids.has(id) || state.selected.delete(id));
    const n = state.selected.size;
    count.textContent = n ? `${n}건 선택함` : "보고서에 넣을 소재를 체크하세요";
    daily.disabled = n === 0;
    clear.hidden = n === 0;
  }
  node.append(count, daily, weekly, clear);
  activeReportBar = { node, refresh };
  refresh();
  return activeReportBar;
}

function refreshReportBar() {
  if (activeReportBar && document.body.contains(activeReportBar.node)) activeReportBar.refresh();
}

// ==========================================
// 화면: 채택된 소재
// ==========================================
function renderAdopted() {
  const all = state.clips;
  const adopted = all.filter((c) => c.adopted_at).sort((a, b) => new Date(b.adopted_at) - new Date(a.adopted_at));
  const title = el("h1", "page-title", "채택된 소재");
  const desc = el(
    "p",
    "page-desc",
    "팀장이나 상사의 컨펌을 받은 소재입니다. 소재 아카이브에서 ‘채택 표시’를 누르면 여기에 모입니다."
  );

  // 채택률: 보고한 소재 중 채택으로 표시한 비율
  const rate = (from) => {
    const reported = all.filter((c) => c.reported_at && (!from || new Date(c.reported_at) >= from));
    const yes = reported.filter((c) => c.adopted_at).length;
    return { reported: reported.length, yes, pct: reported.length ? Math.round((yes / reported.length) * 100) : null };
  };
  const now = new Date();
  const month = rate(new Date(now.getFullYear(), now.getMonth(), 1));
  const total = rate(null);
  const stats = el("section", "panel adopt-stats");
  const statItem = (label, r) => {
    const box = el("div", "adopt-stat");
    box.append(
      el("span", "adopt-stat-label", label),
      el("strong", "adopt-stat-value", r.pct === null ? "보고 없음" : `${r.pct}%`),
      el("span", "adopt-stat-sub", `보고 ${r.reported}건 중 ${r.yes}건 채택`)
    );
    return box;
  };
  stats.append(statItem("이번 달 채택률", month), statItem("전체 채택률", total));

  // 채택된 소재에 자주 나온 키워드
  const kwCount = new Map();
  adopted.forEach((c) => {
    const seen = new Set();
    (Array.isArray(c.keywords) ? c.keywords : []).forEach((k) => {
      const key = normalizeKeyword(k);
      if (!key || seen.has(key)) return;
      seen.add(key);
      const prev = kwCount.get(key) || { label: String(k).replace(/^#/, "").trim(), n: 0 };
      prev.n++;
      kwCount.set(key, prev);
    });
  });
  const topKw = [...kwCount.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  const kwPanel = el("section", "panel");
  kwPanel.appendChild(el("h2", "section-title", "채택된 소재에 자주 나온 키워드"));
  if (topKw.length === 0) kwPanel.appendChild(el("p", "empty", "채택된 소재가 쌓이면 어떤 키워드가 컨펌을 잘 받는지 보여 줍니다."));
  else kwPanel.appendChild(barList(topKw.map((k) => ({ label: k.label, value: k.n, max: topKw[0].n }))));

  const top = el("div", "two-col adopt-top");
  top.append(stats, kwPanel);

  const toolbar = el("div", "toolbar");
  toolbar.appendChild(
    segmented("묶는 단위", [["week", "주별"], ["month", "월별"]], state.adoptedGroup, (value) => {
      state.adoptedGroup = value;
      renderAdopted();
    })
  );
  const bar = reportBar();
  const listPanel = el("section", "panel");
  if (adopted.length === 0) {
    listPanel.appendChild(
      el("p", "empty", "아직 채택으로 표시한 소재가 없습니다. 팀장 컨펌을 받은 소재를 소재 아카이브에서 ‘채택 표시’로 기록해 보세요.")
    );
  } else {
    const groups = [];
    adopted.forEach((c) => {
      const g = threadGroup(c.adopted_at, state.adoptedGroup);
      let bucket = groups.find((x) => x.key === g.key);
      if (!bucket) groups.push((bucket = { ...g, items: [] }));
      bucket.items.push(c);
    });
    groups.forEach((g) => {
      const head = el("h2", "thread-group-head");
      head.append(el("span", null, g.label), el("span", "thread-group-count", `${g.items.length}건`));
      listPanel.append(head, clipList(g.items, { actions: true, onChange: renderAdopted }));
    });
  }
  setMain(title, desc, top, toolbar, bar.node, listPanel);
}

async function deleteClip(clip, onChange) {
  if (!confirm(`‘${clip.title || "이 소재"}’를 삭제할까요? 확장 프로그램에서도 사라지며 되돌릴 수 없습니다.`)) return;
  try {
    const res = await sbFetch(sbUrl(`trend_clips?id=eq.${encodeURIComponent(clip.id)}`), {
      method: "DELETE",
      headers: { Prefer: "return=representation" }
    });
    if (!res.ok) throw await apiError(res, "삭제하지 못했습니다");
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) throw new Error("삭제하지 못했습니다. 이미 지워졌거나 권한이 없습니다.");
    state.clips = state.clips.filter((c) => String(c.id) !== String(clip.id));
    if (onChange) onChange();
  } catch (err) {
    if (!(err instanceof AuthRequiredError)) alert(err.message);
  }
}

// ==========================================
// 화면: 기획 대화
// ==========================================
// 대화를 마지막으로 나눈 시점 기준으로 주별·월별로 묶음
function threadGroup(iso, mode, now = new Date()) {
  const d = new Date(iso);
  if (mode === "month") {
    const key = d.getFullYear() * 12 + d.getMonth();
    const curKey = now.getFullYear() * 12 + now.getMonth();
    if (key === curKey) return { key, label: "이번 달" };
    if (key === curKey - 1) return { key, label: "지난달" };
    return { key, label: `${d.getFullYear()}년 ${d.getMonth() + 1}월` };
  }
  const ws = startOfWeek(d);
  const diff = Math.round((startOfWeek(now) - ws) / (7 * 86400000));
  if (diff === 0) return { key: ws.getTime(), label: "이번 주" };
  if (diff === 1) return { key: ws.getTime(), label: "지난주" };
  const we = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + 6);
  return { key: ws.getTime(), label: `${fmtShort(ws)} – ${fmtShort(we)}` };
}

async function renderChats() {
  setMain(el("p", "loading-line", "대화 목록을 불러오는 중입니다."));
  const threads = await loadThreads();
  const title = el("h1", "page-title", "기획 대화");
  const desc = el("p", "page-desc", "확장 프로그램에서 에이전트와 나눈 대화입니다. 답변의 번호를 누르면 근거 기사로 이동합니다.");

  if (threads.length === 0) {
    setMain(title, desc, el("p", "empty", "아직 저장된 대화가 없습니다. 확장 프로그램의 에이전트 코파일럿에게 질문하면 여기에 쌓입니다."));
    return;
  }
  if (!state.activeThread || !threads.some((t) => t.id === state.activeThread)) state.activeThread = threads[0].id;

  const layout = el("div", "chat-layout");
  const side = el("nav", "thread-side");
  side.setAttribute("aria-label", "대화 목록");
  const sideHead = el("div", "thread-side-head");
  sideHead.appendChild(
    segmented("묶는 단위", [["week", "주별"], ["month", "월별"]], state.chatGroup, (value) => {
      state.chatGroup = value;
      renderChats();
    })
  );
  sideHead.appendChild(el("span", "thread-total", `대화 ${threads.length}개`));
  side.appendChild(sideHead);

  const transcript = el("section", "panel");
  transcript.setAttribute("aria-live", "polite");

  const groups = [];
  threads.forEach((t) => {
    const g = threadGroup(t.updated_at, state.chatGroup);
    let bucket = groups.find((x) => x.key === g.key);
    if (!bucket) groups.push((bucket = { ...g, items: [] }));
    bucket.items.push(t);
  });

  groups.forEach((g) => {
    const section = el("div", "thread-group");
    const head = el("h2", "thread-group-head");
    head.append(el("span", null, g.label), el("span", "thread-group-count", `${g.items.length}개`));
    const list = el("ul", "thread-list");
    g.items.forEach((t) => {
      const li = el("li");
      const b = el("button");
      b.type = "button";
      b.append(el("span", "thread-title", t.title), el("span", "thread-date", fmtDay(t.updated_at)));
      b.setAttribute("aria-current", String(t.id === state.activeThread));
      b.addEventListener("click", () => {
        state.activeThread = t.id;
        side.querySelectorAll(".thread-list button").forEach((x) => x.setAttribute("aria-current", "false"));
        b.setAttribute("aria-current", "true");
        drawThread(t, transcript);
      });
      li.appendChild(b);
      list.appendChild(li);
    });
    section.append(head, list);
    side.appendChild(section);
  });

  layout.append(side, transcript);
  setMain(title, desc, layout);
  drawThread(threads.find((t) => t.id === state.activeThread), transcript);
}

async function drawThread(thread, box) {
  box.textContent = "";
  box.appendChild(el("p", "loading-line", "대화를 불러오는 중입니다."));
  try {
    const res = await sbFetch(
      sbUrl(`chat_messages?select=id,role,content,refs,created_at&thread_id=eq.${encodeURIComponent(thread.id)}&order=created_at.asc,id.asc&limit=200`)
    );
    if (!res.ok) throw await apiError(res, "대화를 불러오지 못했습니다");
    const msgs = await res.json();
    if (state.activeThread !== thread.id) return;
    box.textContent = "";

    const head = el("div", "transcript-head");
    head.appendChild(el("h2", "section-title", thread.title));
    const del = el("button", "text-button is-danger", "이 대화 삭제");
    del.type = "button";
    del.addEventListener("click", () => deleteThread(thread));
    head.appendChild(del);
    box.appendChild(head);

    if (msgs.length === 0) {
      box.appendChild(el("p", "empty", "이 대화에는 저장된 메시지가 없습니다."));
      return;
    }
    msgs.forEach((m) => {
      const turn = el("div", "turn");
      if (m.role === "user") turn.appendChild(el("div", "turn-q", m.content));
      else turn.appendChild(answerBlock(m.content, Array.isArray(m.refs) ? m.refs : []));
      box.appendChild(turn);
    });
  } catch (err) {
    if (err instanceof AuthRequiredError) return;
    box.textContent = "";
    box.appendChild(el("p", "notice", err.message));
  }
}

// 답변 속 [#번호]를 근거 기사 링크로 바꿈
function answerBlock(text, refs) {
  const byNo = new Map(refs.filter((r) => Number.isInteger(r.no)).map((r) => [r.no, r]));
  const box = el("div", "turn-a");
  const cited = new Set();
  const pattern = /\[(#\d+(?:\s*,\s*#?\d+)*)\]/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    box.appendChild(document.createTextNode(text.slice(last, match.index)));
    match[1].match(/\d+/g).forEach((n) => {
      const no = Number(n);
      const ref = byNo.get(no);
      const href = ref && safeHttpUrl(ref.url);
      const chip = el(href ? "a" : "span", "ref-chip", `#${no}`);
      if (href) {
        chip.href = href;
        chip.target = "_blank";
        chip.rel = "noopener noreferrer";
        chip.title = ref.title || "";
        cited.add(no);
      }
      box.appendChild(chip);
    });
    last = pattern.lastIndex;
  }
  box.appendChild(document.createTextNode(text.slice(last)));

  if (cited.size) {
    const src = el("div", "ref-sources");
    src.appendChild(el("p", null, `근거 기사 ${cited.size}건`));
    [...cited].sort((a, b) => a - b).forEach((no) => {
      const r = byNo.get(no);
      const label = `#${no} ${r.title || "(제목 없음)"}${r.source ? `, ${r.source}` : ""}`;
      const href = safeHttpUrl(r.url);
      const link = el(href ? "a" : "span", null, label);
      if (href) {
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      src.appendChild(link);
    });
    box.appendChild(src);
  }
  return box;
}

async function deleteThread(thread) {
  if (!confirm(`‘${thread.title}’ 대화를 삭제할까요? 확장 프로그램에서도 사라지며 되돌릴 수 없습니다.`)) return;
  try {
    const res = await sbFetch(sbUrl(`chat_threads?id=eq.${encodeURIComponent(thread.id)}`), {
      method: "DELETE",
      headers: { Prefer: "return=representation" }
    });
    if (!res.ok) throw await apiError(res, "삭제하지 못했습니다");
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) throw new Error("삭제하지 못했습니다. 이미 지워졌거나 권한이 없습니다.");
    state.activeThread = null;
    await renderChats();
  } catch (err) {
    if (!(err instanceof AuthRequiredError)) alert(err.message);
  }
}

// ==========================================
// 시작
// ==========================================
function startApp() {
  headerEl.hidden = false;
  document.getElementById("accountEmail").textContent = session?.user?.email || "";
  ensureUserEmail().then(() => {
    document.getElementById("accountEmail").textContent = session?.user?.email || "";
  });
  loadQuota();
  route();
}

document.getElementById("logoutButton").addEventListener("click", () => {
  const token = session?.access_token;
  if (token) {
    fetch(`${SUPABASE_URL.trim()}/auth/v1/logout`, {
      method: "POST",
      headers: { ...baseHeaders(), Authorization: `Bearer ${token}` }
    }).catch(() => {});
  }
  signedOut("로그아웃했습니다.");
});

window.addEventListener("hashchange", () => {
  if (session) route();
});

(function init() {
  const problem = configProblem();
  if (problem) {
    const box = el("div", "notice", problem);
    setMain(box);
    return;
  }
  const redirect = consumeAuthRedirect();
  if (redirect?.error) {
    renderLogin(`링크로 로그인하지 못했습니다: ${redirect.error}. 재설정 메일을 다시 요청해 주세요.`, "is-error");
    return;
  }
  loadSession();
  if (redirect?.type === "recovery") return renderPasswordReset();
  if (session?.access_token) startApp();
  else renderLogin();
})();
