import { createProgressGraph, stageDetails } from "./graph.js";
import { initLayout } from "./layout.js";

const $ = id => document.getElementById(id);
const views = { overview: "探索进度", candidates: "候选时序", events: "账本事件" };
const stageNames = { broad_mot: "宽线 MOT", narrow_mot: "窄线 MOT", cmot: "压缩 MOT", odt: "偶极阱", evaporate: "蒸发冷却" };
const statusNames = { proposed: "等待初筛", screened_out: "初筛未通过", awaiting_l2: "等待 GPU 验证", verified: "已完成 L2 验证" };
const eventNames = {
  traps: "登记初态", proposals: "提交时序提案", scouts: "完成 CPU 初筛", requests_l2: "提交 L2 请求",
  verifications_l2: "完成 L2 验证", trajectories: "保存探索轨迹", escalations: "登记停滞求助",
  teacher_responses: "提交教师回执",
};
const stageExplanations = {
  traps: "每条探索轨迹从一份已登记的初始原子云条件开始。",
  proposals: "候选时序记录了从同一初态开始的一组物理操作。",
  scouts: "CPU 运行 L0 解析模型，对有信号的时序继续运行 L1 蒙特卡洛。",
  requests_l2: "通过初筛的候选组进入 GPU 队列，每条请求指定两个独立的随机种子。",
  verifications_l2: "同一时序在两个独立种子下完成 L2 仿真后，验证结果写入账本。",
  escalations: "同一初态的连续采样组停留在同一级物理目标时，系统向 Codex 提交求助。",
  teacher_responses: "Codex 提交经过 L0 试算的示范时序，并登记相关的新初态。",
  models: "使用已验证轨迹训练候选策略，通过冻结基准后发布新一代 LoRA。",
};
const countFormat = new Intl.NumberFormat("zh-CN");
const valueFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
const REFRESH_MS = 30_000;
let snapshot;
let tag;
let selectedStage = "requests_l2";
let route = "overview";
let eventLimit = 50;
let busy = false;
let activeRecord = null;
let lastFocus;
let historyCommit = null;
let playTimer = null;
const layout = initLayout();
const graph = createProgressGraph($("graph"), { onSelect(id) {
  selectedStage = id;
  graph.select(id);
  renderInspector();
  layout.revealInspector();
} });

function el(tagName, className, text) {
  const result = document.createElement(tagName);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}
function link(url, label) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") throw new Error("无效的证据地址");
  const a = el("a", "source", label);
  a.href = parsed.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = "在 GitHub 查看原始记录，需要仓库访问权限";
  return a;
}
function textButton(label, fn, className = "") {
  const button = el("button", "text-button " + className, label);
  button.type = "button";
  button.addEventListener("click", fn);
  return button;
}
function stamp(iso) {
  const time = el("time", "row-date", dateFormat.format(new Date(iso)));
  time.dateTime = iso;
  return time;
}
function badge(text, state) {
  return el("span", "pill " + state, text);
}
function stateClass(status) {
  return status === "verified" ? "recorded" : ["awaiting_l2", "proposed"].includes(status) ? "waiting" : "empty";
}
function trapName(id) {
  return snapshot.traps.find(t => t.id === id)?.name ?? id;
}
function sequence(p) {
  return p.stages.map(s => stageNames[s.kind] ?? s.kind).join(" → ");
}
function field(label, value) {
  const section = el("div", "inspect-section");
  section.append(el("span", "field-label", label), typeof value === "string" ? el("strong", "", value) : value);
  return section;
}
function empty(text) {
  return el("p", "empty", text);
}
function switchRoute() {
  const requested = location.hash.substring(1);
  route = Object.hasOwn(views, requested) ? requested : "overview";
  for (const name of Object.keys(views)) $(name).hidden = route !== name;
  for (const tab of document.querySelectorAll("nav [data-view]")) {
    if (tab.dataset.view === route) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  $("view-title").textContent = views[route];
  document.title = views[route] + " · Oyster Tagliatelle";
  if (route !== "events") stopReplay();
  renderView();
}
function scopedProgress() {
  const scope = $("trap-scope").value;
  if (!scope) return snapshot;
  const events = snapshot.events.filter(e => e.trap_id === scope);
  const proposals = snapshot.proposals.filter(p => p.trap_id === scope);
  const escalations = snapshot.escalations.filter(e => e.trap_id === scope);
  const counts = Object.fromEntries(Object.keys(snapshot.counts).map(k => [k, 0]));
  for (const e of events) counts[e.kind]++;
  counts.pending_cpu = proposals.filter(p => p.status === "proposed").length;
  counts.pending_l2 = proposals.filter(p => p.status === "awaiting_l2").length;
  counts.open_escalations = escalations.filter(e => !e.response).length;
  return { ...snapshot, events, proposals, counts, escalations };
}
function renderInspector() {
  if (!snapshot) return;
  const data = scopedProgress();
  const detail = stageDetails(data)[selectedStage];
  const title = el("div", "stage-title");
  title.append(el("h3", "", detail.label), badge(detail.status, detail.state));
  const items = [title, el("p", "progress-copy", stageExplanations[selectedStage])];
  if (selectedStage === "models") {
    const m = snapshot.model;
    items.push(field("现役策略", "第 " + m.version + " 代"), field("已记录评分的冻结题", Object.keys(m.scores).length + " / " + m.benchmark_count));
    items.push(link(m.source_url, "GitHub 模型清单"));
  } else {
    const related = data.events.filter(e => e.kind === selectedStage);
    const latest = related[0];
    if (selectedStage === "requests_l2") {
      items.push(field("当前队列", countFormat.format(data.counts.pending_l2) + " 条待验证"));
    }
    if (latest) {
      const name = trapName(latest.trap_id);
      const label = name ? name + " · " + latest.id.slice(0, 8) : latest.id.slice(0, 8);
      items.push(field("最近入账", textButton(label, () => showEvent(latest))));
      items.push(stamp(latest.at));
    } else {
      items.push(empty("该阶段尚无账本记录。"));
    }
    if (related.length) items.push(textButton("查看本阶段的 " + related.length + " 条事件", () => {
      $("event-filter").value = selectedStage;
      $("event-search").value = $("trap-scope").value;
      historyCommit = null;
      eventLimit = 50;
      go("events");
    }));
  }
  $("inspector").replaceChildren(...items);
}
function eventList(events) {
  if (!events.length) return empty("没有符合条件的账本事件。");
  const box = el("div", "timeline");
  for (const row of events) {
    const entry = el("div", "event-row");
    const id = el("span", "event-code mono", row.id.slice(0, 8) + " · " + row.commit.slice(0, 7));
    id.title = row.path;
    entry.append(stamp(row.at), el("span", "event-kind", eventNames[row.kind] ?? row.kind), id,
                 textButton("查看记录", () => showEvent(row), "source"));
    box.append(entry);
  }
  return box;
}
function renderOverview() {
  const c = snapshot.counts;
  $("count-proposals").textContent = countFormat.format(c.proposals);
  $("count-scouts").textContent = countFormat.format(c.scouts);
  $("count-pending").textContent = countFormat.format(c.pending_l2);
  $("count-verified").textContent = countFormat.format(c.verifications_l2);
  graph.update(scopedProgress(), selectedStage);
  renderInspector();
  $("recent-events").replaceChildren(eventList(snapshot.events.slice(0, 4)));
}
function renderCandidates() {
  const query = $("candidate-search").value.trim().toLowerCase();
  const filter = $("candidate-filter").value;
  const rows = snapshot.proposals.filter(p => (filter === "all" || p.status === filter) &&
    [p.id, p.trap_id, trapName(p.trap_id), sequence(p)].join(" ").toLowerCase().includes(query));
  $("candidate-total").textContent = rows.length + " 条候选时序";
  const box = el("div", "records");
  for (const p of rows) {
    const row = el("div", "candidate-row");
    const name = el("div");
    name.append(el("div", "candidate-name", trapName(p.trap_id)), el("span", "meta", sequence(p)));
    row.append(name, badge(statusNames[p.status], stateClass(p.status)),
               el("span", "event-code mono", p.id.slice(0, 8)), textButton("查看候选", () => showProposal(p.id)));
    box.append(row);
  }
  $("candidate-list").replaceChildren(rows.length ? box : empty("没有符合条件的候选时序。"));
}
function historyGroups() {
  // 相同提交内的事件在同一时刻可见。
  const unique = new Map();
  for (const event of snapshot.events) if (!unique.has(event.commit)) unique.set(event.commit, event);
  return [...unique.values()].reverse();
}
function stopReplay() {
  clearInterval(playTimer);
  playTimer = null;
  $("play").textContent = "播放历史";
}
function renderEvents() {
  const groups = historyGroups();
  const cursor = Math.max(0, historyCommit ? groups.findIndex(e => e.commit === historyCommit) : groups.length - 1);
  const selected = groups[cursor];
  const slider = $("history-position");
  slider.max = Math.max(0, groups.length - 1);
  slider.value = cursor;
  slider.disabled = groups.length < 2;
  $("play").disabled = slider.disabled;
  const label = selected ? dateFormat.format(new Date(selected.at)) + " · " + selected.commit.slice(0, 7) : "暂无入账提交";
  $("history-label").textContent = label;
  slider.setAttribute("aria-valuetext", label);
  const shown = new Set(groups.slice(0, cursor + 1).map(e => e.commit));
  const visible = snapshot.events.filter(e => shown.has(e.commit));
  const total = kind => visible.filter(e => e.kind === kind).length;
  $("history-counts").textContent = "截至该提交，累计 " + total("proposals") + " 条提案，" +
    total("scouts") + " 份 CPU 初筛报告，" + total("verifications_l2") + " 份 L2 验证结果。";
  const query = $("event-search").value.trim().toLowerCase();
  const filter = $("event-filter").value;
  const rows = visible.filter(e => (filter === "all" || e.kind === filter) &&
    [e.id, e.commit, e.trap_id, e.path, eventNames[e.kind]].join(" ").toLowerCase().includes(query));
  $("event-total").textContent = rows.length + " 条账本事件";
  $("event-list").replaceChildren(eventList(rows.slice(0, eventLimit)));
  $("event-more").hidden = eventLimit >= rows.length;
}
function measurements(p) {
  const observations = [["初态 L0", p.initial_obs], ["末态 L0", p.l0_obs], ["末态 L1", p.l1_obs],
    ["末态 L2 · 种子一", p.verification?.obs], ["末态 L2 · 种子二", p.verification?.fresh_seed_obs]];
  const wrap = el("div", "observations");
  const table = el("table");
  table.setAttribute("aria-label", "不同保真度的物理观测");
  const header = table.createTHead().insertRow();
  for (const label of ["观测层级", "原子数", "温度 / µK", "存活宏粒子"]) {
    const th = el("th", "", label);
    th.scope = "col";
    header.append(th);
  }
  const body = table.createTBody();
  for (const [label, obs] of observations) {
    if (!obs) continue;
    const row = body.insertRow();
    const th = el("th", "", label);
    th.scope = "row";
    row.append(th);
    for (const v of [valueFormat.format(obs.atom_number), obs.temp_uk == null ? "—" : valueFormat.format(obs.temp_uk),
      obs.n_macro_initial ? countFormat.format(obs.n_macro_survived) + " / " + countFormat.format(obs.n_macro_initial) : "—"]) {
      row.append(el("td", "", v));
    }
  }
  wrap.append(table);
  return wrap;
}
function openRecord(key, title, parts) {
  const dialog = $("record-dialog");
  activeRecord = key;
  $("record-title").textContent = title;
  $("record-body").replaceChildren(...parts);
  if (!dialog.open) {
    lastFocus = document.activeElement;
    dialog.showModal();
  }
}
function showProposal(id, event = null) {
  let p = snapshot.proposals.find(p => p.id === id);
  if (!p) return;
  if (route === "events" && historyCommit) {
    const timeline = historyGroups();
    const index = timeline.findIndex(e => e.commit === historyCommit);
    const commits = new Set(timeline.slice(0, index + 1).map(e => e.commit));
    const kinds = new Set(snapshot.events.filter(e => e.proposal_id === id && commits.has(e.commit)).map(e => e.kind));
    const request = kinds.has("requests_l2") ? p.request : null;
    const verification = kinds.has("verifications_l2") ? p.verification : null;
    const scouted = kinds.has("scouts");
    p = { ...p, request, verification, l0_obs: scouted ? p.l0_obs : null, l1_obs: scouted ? p.l1_obs : null,
      status: verification ? "verified" : request ? "awaiting_l2" : scouted ? "screened_out" : "proposed",
      sources: Object.fromEntries(Object.entries(p.sources).filter(([kind]) => kinds.has(kind))) };
  }
  const parts = [badge(statusNames[p.status], stateClass(p.status)), el("h3", "", trapName(p.trap_id)),
    el("span", "meta mono", p.id), el("p", "reading", sequence(p)), measurements(p)];
  if (p.request) parts.push(field("独立验证种子", el("span", "mono meta", p.request.seed + " / " + p.request.fresh_seed)));
  if (event) parts.push(field("所选事件入账时间", stamp(event.at)));
  const links = el("div", "source-links");
  for (const [kind, url] of Object.entries(p.sources)) links.append(link(url, eventNames[kind] ?? kind));
  if (event && !p.sources[event.kind]) links.append(link(event.source_url, eventNames[event.kind]));
  parts.push(field("GitHub 原始记录 · 需仓库权限", links));
  openRecord({ id, eventKey: event?.path }, event ? eventNames[event.kind] : "候选时序", parts);
}
function showEvent(row) {
  if (row.proposal_id && snapshot.proposals.some(p => p.id === row.proposal_id)) {
    showProposal(row.proposal_id, row);
    return;
  }
  const parts = [el("h3", "", trapName(row.trap_id) ?? row.id), el("span", "meta mono", row.id)];
  if (row.kind === "traps") {
    const trap = snapshot.traps.find(t => t.id === row.id);
    if (trap) parts.push(field("初始原子数", countFormat.format(trap.initial_atoms)),
      field("初始温度", valueFormat.format(trap.initial_temp_uk) + " µK"),
      field("初始单轴云宽", valueFormat.format(trap.initial_sigma_um) + " µm"));
  }
  if (["escalations", "teacher_responses"].includes(row.kind)) {
    const task = snapshot.escalations.find(e => e.id === row.id);
    if (task) {
      parts.push(field("停滞的采样组", String(task.group_ids.length)), field("物理里程碑", String(task.milestone)));
      if (task.response) parts.push(textButton("查看教师示范", () => showProposal(task.response.proposal_id)));
    }
  }
  parts.push(field("入账时间", stamp(row.at)), field("Git 提交", el("span", "mono meta", row.commit)),
    link(row.source_url, "GitHub 原始记录 · 需仓库权限"));
  openRecord({ eventKey: row.path }, eventNames[row.kind] ?? row.kind, parts);
}
function renderView() {
  if (!snapshot) return;
  if (route === "overview") renderOverview();
  if (route === "candidates") renderCandidates();
  if (route === "events") renderEvents();
}
function go(view) {
  if (location.hash !== "#" + view) history.pushState(null, "", "#" + view);
  switchRoute();
  window.scrollTo(0, 0);
}
async function refresh() {
  if (busy) return;
  busy = true;
  $("refresh").disabled = true;
  try {
    // 同一轮询周期共享缓存；下一周期请求新的 Pages 缓存键。
    const url = new URL("./api/progress.json", document.baseURI);
    url.searchParams.set("interval", Math.floor(Date.now() / REFRESH_MS));
    const response = await fetch(url, { cache: "no-cache", headers: tag ? { "If-None-Match": tag } : {},
      signal: AbortSignal.timeout(20000) });
    if (response.status !== 304) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (!data.revision || !data.counts || !Array.isArray(data.events)) throw new Error("无效的账本快照");
      if (data.revision !== snapshot?.revision) {
        snapshot = data;
        const previousScope = $("trap-scope").value;
        $("trap-scope").replaceChildren(new Option("全部初态", ""), ...data.traps.map(t => new Option(t.name, t.id)));
        if (data.traps.some(t => t.id === previousScope)) $("trap-scope").value = previousScope;
        const latestRecord = data.events[0];
        const lastEntry = latestRecord ? "最近入账 " + dateFormat.format(new Date(latestRecord.at)) + " · " : "";
        $("revision").textContent = lastEntry + "main / " + data.revision.slice(0, 7);
        $("revision").title = "版本提交时间 " + dateFormat.format(new Date(data.updated_at)) + " UTC+8";
        renderView();
        if (activeRecord) {
          const event = data.events.find(e => e.path === activeRecord.eventKey);
          if (event) showEvent(event);
          else if (activeRecord.id) showProposal(activeRecord.id);
        }
      }
      tag = response.headers.get("ETag");
    }
    $("sync-state").textContent = "自动更新 · 每 30 秒检查";
    $("sync-state").dataset.state = "live";
    $("error").hidden = true;
  } catch (error) {
    $("sync-state").textContent = "更新失败";
    $("sync-state").dataset.state = "error";
    $("error").textContent = (snapshot ? "正在显示上次读取的数据。" : "") + "暂时无法读取最新进度，请点击刷新重试。";
    $("error").hidden = false;
    console.error("Progress refresh failed", error);
  } finally {
    busy = false;
    $("refresh").disabled = false;
  }
}
for (const [kind, title] of Object.entries(eventNames)) $("event-filter").append(new Option(title, kind));
for (const node of document.querySelectorAll('a[href^="#"]')) {
  const name = node.hash.slice(1);
  if (Object.hasOwn(views, name)) node.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(name);
  });
}
for (const id of ["candidate-search", "candidate-filter", "event-search", "event-filter"]) {
  $(id).addEventListener("input", () => { eventLimit = 50; renderView(); });
}
$("event-more").addEventListener("click", () => { eventLimit += 50; renderEvents(); });
$("trap-scope").addEventListener("change", renderOverview);
$("history-position").addEventListener("input", () => {
  stopReplay();
  const groups = historyGroups();
  const position = Number($("history-position").value);
  historyCommit = position === groups.length - 1 ? null : groups[position].commit;
  eventLimit = 50;
  renderEvents();
});
$("play").addEventListener("click", () => {
  if (playTimer) { stopReplay(); return; }
  if (!snapshot) return;
  let position = 0;
  const groups = historyGroups();
  if (groups.length < 2) return;
  historyCommit = groups[0].commit;
  $("play").textContent = "暂停回放";
  renderEvents();
  playTimer = setInterval(() => {
    position++;
    if (position >= groups.length - 1) { historyCommit = null; stopReplay(); }
    else historyCommit = groups[position].commit;
    renderEvents();
  }, 950);
});
$("refresh").addEventListener("click", refresh);
$("close-dialog").addEventListener("click", () => $("record-dialog").close());
$("record-dialog").addEventListener("close", () => {
  activeRecord = null;
  if (lastFocus?.isConnected) lastFocus.focus();
});
window.addEventListener("popstate", switchRoute);
window.addEventListener("hashchange", switchRoute);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
switchRoute();
refresh();
