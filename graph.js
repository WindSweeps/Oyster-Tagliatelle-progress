const SVG = "http://www.w3.org/2000/svg";
const STAGES = [
  ["traps", "实验初态", "个初态"],
  ["proposals", "候选时序", "条提案"],
  ["scouts", "CPU 初筛", "份报告"],
  ["requests_l2", "L2 请求", "条请求"],
  ["verifications_l2", "GPU 复核", "份结果"],
  ["models", "模型发布", "代权重"],
  ["escalations", "停滞求助", "张求助单"],
  ["teacher_responses", "教师回执", "份回执"],
];
const LINKS = [
  ["traps", "proposals"], ["proposals", "scouts"], ["scouts", "requests_l2"],
  ["requests_l2", "verifications_l2"], ["verifications_l2", "models"],
  ["scouts", "escalations"], ["verifications_l2", "escalations"], ["escalations", "teacher_responses"],
  ["teacher_responses", "proposals"], ["models", "proposals"],
];
const labels = {recorded: "已有记录", waiting: "等待处理", empty: "暂无记录"};
const numberFormat = new Intl.NumberFormat("zh-CN");
const compactNumber = new Intl.NumberFormat("zh-CN", {notation: "compact", maximumFractionDigits: 1});
let graphNumber = 0;

export function stageDetails(snapshot) {
  const counts = snapshot.counts;
  const result = {};
  for (const [id, label, unit] of STAGES) {
    const count = id === "models" ? snapshot.model.version : counts[id];
    const pending = {requests_l2: counts.pending_l2, escalations: counts.open_escalations}[id] || 0;
    const state = pending ? "waiting" : count ? "recorded" : "empty";
    const status = pending ? `${numberFormat.format(pending)} 条待处理` : labels[state];
    result[id] = {id, label, count, unit, state, status};
  }
  return result;
}

function activeLinks(snapshot, stages) {
  const stalledGroups = new Set(snapshot.escalations.flatMap(issue => issue.group_ids));
  const stalled = snapshot.proposals.filter(p => stalledGroups.has(p.group_id));
  return LINKS.map(([from, to]) => {
    if (from === "models") return snapshot.proposals.some(p => p.producer === "local_slm" && p.policy_version > 0);
    if (to === "escalations") return stalled.some(p => p.status === (from === "scouts" ? "screened_out" : "verified"));
    return stages[from].count > 0 && stages[to].count > 0;
  });
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgElement(tag, attributes, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

let library;
function loadMermaid() {
  if (!library) library = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("./vendor/mermaid.tiny.js", import.meta.url).href;
    script.onerror = () => reject(new Error("无法读取 Mermaid 程序文件。"));
    script.onload = () => {
      const mermaid = globalThis.mermaid;
      mermaid.initialize({
        startOnLoad: false, securityLevel: "strict", theme: "base", layout: "dagre", look: "classic", htmlLabels: false,
        fontFamily: 'Inter, "PingFang SC", "Microsoft YaHei", sans-serif',
        flowchart: {htmlLabels: false, curve: "basis", nodeSpacing: 24, rankSpacing: 29,
          minNodeWidth: 84, wrappingWidth: 86, padding: 8, diagramPadding: 13},
        block: {padding: 14},
        themeVariables: {fontSize: "18px", lineColor: "#82938b"},
      });
      resolve(mermaid);
    };
    document.head.append(script);
  });
  return library;
}

function definition(direction) {
  if (direction === "grid") {
    const cells = Object.fromEntries(STAGES.map(([id, label]) => [id, `${id}["${label}<br/>账本记录"]`]));
    return ["block-beta", "columns 4",
      [cells.traps, cells.proposals, cells.scouts, cells.requests_l2].join(" "),
      ["space", cells.teacher_responses, cells.escalations, "space"].join(" "),
      [cells.models, "space:2", cells.verifications_l2].join(" "),
      ...LINKS.map(([from, to]) => `${from} --> ${to}`)].join("\n");
  }
  const lines = STAGES.map(([id, name]) => `${id}["${name}<br/>账本记录"]`);
  const edges = LINKS.map(([from, to], i) => `${from} e${i}@--> ${to}`);
  return [`flowchart ${direction}`, ...lines, ...edges].join("\n");
}

function decorateNode(group, id) {
  const base = group.querySelector("rect");
  const {x, y, width, height} = base.getBBox();
  base.classList.add("og-surface");
  base.setAttribute("rx", "7");
  base.setAttribute("ry", "7");
  group.querySelector("g.label").remove();
  group.classList.add("og-node");
  group.dataset.stage = id;
  group.setAttribute("role", "button");
  group.setAttribute("tabindex", "0");
  group.setAttribute("focusable", "true");
  const halo = svgElement("rect", {x: x - 3, y: y - 3, width: width + 6, height: height + 6,
    rx: 10, ry: 10, class: "og-halo", "aria-hidden": "true"});
  group.prepend(halo);
  const left = x + 10;
  const mid = y + height / 2;
  const heading = svgElement("text", {x: left, y: mid - 2, class: "og-heading"});
  const status = svgElement("text", {x: left + 15, y: mid + 19, class: "og-metric"});
  const symbol = svgElement("g", {transform: `translate(${left + 4} ${mid + 15})`, class: "og-mark"});
  symbol.append(svgElement("circle", {r: 4.2}), svgElement("path", {class: "og-tick", d: "m-2 0 1.4 1.5 2.8-3"}),
    svgElement("path", {class: "og-clock", d: "M0 -2.6V0l1.8 1"}));
  group.append(heading, symbol, status);
  return {group, heading, status};
}

function createLegend() {
  const legend = element("div", "og-legend");
  for (const [state, label] of Object.entries(labels)) {
    const item = element("span", "og-key");
    item.dataset.state = state;
    const symbol = element("i", "og-key-mark");
    symbol.setAttribute("aria-hidden", "true");
    item.append(symbol, document.createTextNode(label));
    legend.append(item);
  }
  return legend;
}

export function createProgressGraph(host, {onSelect} = {}) {
  const graphId = `oyster-flow-${++graphNumber}`;
  const viewport = element("div", "og-viewport");
  viewport.tabIndex = 0;
  viewport.setAttribute("role", "region");
  viewport.setAttribute("aria-label", "实验进度依赖图");
  const diagram = element("div", "og-diagram");
  const loading = element("div", "og-message", "正在绘制依赖图…");
  loading.setAttribute("role", "status");
  viewport.append(diagram, loading);
  const footer = element("div", "og-footer");
  const legend = createLegend();
  const locate = element("button", "og-locate", "定位选中节点");
  locate.type = "button";
  locate.hidden = true;
  footer.append(legend, locate);
  host.replaceChildren(viewport, footer);
  host.classList.add("oyster-graph");
  let stages, reached, selected = "requests_l2", direction = "", disposed = false, generation = 0;
  const nodes = new Map();
  let edges = [];

  function select(id) {
    selected = id;
    for (const [key, {group}] of nodes) group.setAttribute("aria-pressed", String(id === key));
  }

  function paint() {
    if (!stages) return;
    for (const [id, part] of nodes) {
      const s = stages[id];
      part.group.dataset.state = s.state;
      part.group.setAttribute("aria-label", `${s.label}，${numberFormat.format(s.count)} ${s.unit}，${s.status}`);
      part.heading.textContent = s.label;
      const amount = s.count > 9999 ? compactNumber.format(s.count) : numberFormat.format(s.count);
      part.status.textContent = `${amount} ${s.unit}`;
    }
    edges.forEach((path, i) => { path.dataset.reached = String(reached[i]); });
    select(selected);
  }

  function activate(event) {
    const target = event.target.closest("[data-stage]");
    if (!target) return;
    if (event.type === "keydown") {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
    }
    const id = target.dataset.stage;
    select(id);
    onSelect?.(id);
  }

  function locateSelection() {
    const node = nodes.get(selected);
    if (!node) return;
    const {left, top, width, height} = node.group.getBoundingClientRect();
    const area = viewport.getBoundingClientRect();
    viewport.scrollBy({left: left - area.left + (width - area.width) / 2,
      top: top - area.top + (height - area.height) / 2, behavior: "instant"});
    node.group.focus({preventScroll: true});
  }
  function controls() {
    locate.hidden = !nodes.size || (viewport.scrollWidth <= viewport.clientWidth + 1 &&
      viewport.scrollHeight <= viewport.clientHeight + 1);
  }

  locate.addEventListener("click", locateSelection);
  viewport.addEventListener("click", activate);
  viewport.addEventListener("keydown", activate);
  async function render() {
    if (!host.clientWidth) return;
    const widthRem = host.clientWidth / parseFloat(getComputedStyle(document.documentElement).fontSize);
    const nextDirection = widthRem < 40 ? "TB" : widthRem < 66 ? "grid" : "LR";
    if (direction === nextDirection) {
      controls();
      return;
    }
    direction = nextDirection;
    host.dataset.direction = direction;
    const revision = ++generation;
    const drawingId = `${graphId}-r${revision}`;
    const [mermaid] = await Promise.all([loadMermaid(), document.fonts.ready]);
    if (disposed || revision !== generation) return;
    const {svg} = await mermaid.render(drawingId, definition(direction));
    if (disposed || revision !== generation) return;
    if (!host.clientWidth) { direction = ""; return; }
    const focusId = viewport.contains(document.activeElement) ? document.activeElement.dataset.stage : null;
    diagram.innerHTML = svg;
    const drawing = diagram.querySelector("svg");
    drawing.setAttribute("role", "group");
    drawing.setAttribute("aria-label", "从初态、提案和筛选到 GPU 复核与模型发布的依赖关系");
    drawing.style.removeProperty("max-width");
    drawing.removeAttribute("width");
    for (const [id] of STAGES) {
      const selector = direction === "grid" ? `g.node[id="${drawingId}-${id}"]`
        : `g.node[id^="${drawingId}-flowchart-${id}-"]`;
      nodes.set(id, decorateNode(drawing.querySelector(selector), id));
    }
    edges = LINKS.map(([from, to], i) => drawing.querySelector(direction === "grid" ?
      `path.flowchart-link[id$="-${from}-${to}"]` : `path.flowchart-link[data-id="e${i}"]`));
    const visibleBox = drawing.viewBox.baseVal;
    drawing.style.setProperty("--og-width", `${visibleBox.width / 16}rem`);
    drawing.style.setProperty("--og-height", `${visibleBox.height / 16}rem`);
    loading.remove();
    paint();
    controls();
    if (focusId) nodes.get(focusId).group.focus({preventScroll: true});
  }
  function reportError(error) {
    if (disposed) return;
    diagram.replaceChildren();
    viewport.append(loading);
    loading.textContent = `依赖图加载失败。 ${error.message}`;
    loading.setAttribute("role", "alert");
    console.error(error);
  }
  const ready = render().catch(reportError);
  const resize = new ResizeObserver(() => render().catch(reportError));
  resize.observe(host);
  return {
    ready,
    update(snapshot, selectedId) {
      stages = stageDetails(snapshot);
      reached = activeLinks(snapshot, stages);
      if (selectedId !== undefined) selected = selectedId;
      paint();
    },
    select,
    destroy() {
      disposed = true;
      resize.disconnect();
      locate.removeEventListener("click", locateSelection);
      viewport.removeEventListener("click", activate);
      viewport.removeEventListener("keydown", activate);
      host.classList.remove("oyster-graph");
      host.replaceChildren();
    },
  };
}
