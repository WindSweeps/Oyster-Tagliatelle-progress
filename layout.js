const STORAGE_KEY = "oyster-progress-layout-v1";
const MODES = ["left", "right", "top", "bottom", "tabs"];
const DEFAULT = { mode: "left", tab: "map", horizontal: null, vertical: null };
const OPPOSITE = { left: "right", right: "left", top: "bottom", bottom: "top" };
const DROP_LABELS = {
  left: "放置在左侧", right: "放置在右侧", top: "放置在上方", bottom: "放置在下方", tabs: "合并为选项卡",
};

function readLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && MODES.includes(saved.mode) && ["map", "inspector"].includes(saved.tab)
        && [saved.horizontal, saved.vertical].every(v =>
          v === null || (Number.isFinite(v) && v >= 25 && v <= 80))) {
      return { mode: saved.mode, tab: saved.tab, horizontal: saved.horizontal, vertical: saved.vertical };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
  }
  return { ...DEFAULT };
}

function storeLayout(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function dropPosition(event, pane) {
  const box = pane.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  const sides = [["left", x], ["right", 1 - x], ["top", y], ["bottom", 1 - y]];
  const [side, distance] = sides.reduce((near, current) => current[1] < near[1] ? current : near);
  return distance < 0.27 ? side : "tabs";
}

export function initLayout() {
  const dock = document.getElementById("dock");
  const separator = document.getElementById("divider");
  const menu = document.getElementById("layout-menu");
  const summary = menu.querySelector("summary");
  const choices = [...menu.querySelectorAll("[data-layout]")];
  const tabs = document.getElementById("dock-tabs");
  const tabButtons = [...tabs.querySelectorAll("[data-tab]")];
  const panes = [...dock.querySelectorAll("[data-panel]")];
  const medium = window.matchMedia("(max-width: 1000px)");
  let state = readLayout();
  let dragSource = null;
  let resize = null;

  const stacked = () => state.mode === "top" || state.mode === "bottom";
  const mapFirst = () => state.mode === "top" || state.mode === "left";
  const axis = () => stacked() ? "vertical" : "horizontal";
  const maxMapSize = () => stacked() ? 75 : 80;
  const mapSize = () => state[axis()] ?? (stacked() ? 56 : medium.matches ? 64 : 69);

  function showSize() {
    if (state.mode === "tabs") return;
    const percent = mapFirst() ? mapSize() : 100 - mapSize();
    const property = stacked() ? "--row-size" : "--split";
    // 分隔条占 8 px；两边的百分比都以可用面板空间计算。
    dock.style.setProperty(property, `calc(${percent}% - ${percent * 0.08}px)`);
    separator.setAttribute("aria-orientation", stacked() ? "horizontal" : "vertical");
    separator.setAttribute("aria-valuemin", String(mapFirst() ? 25 : 100 - maxMapSize()));
    separator.setAttribute("aria-valuemax", String(mapFirst() ? maxMapSize() : 75));
    separator.setAttribute("aria-valuenow", String(Math.round(percent)));
    separator.setAttribute("aria-valuetext", `依赖图占 ${Math.round(mapSize())}%，阶段详情占 ${Math.round(100 - mapSize())}%`);
  }

  function render() {
    const grouped = state.mode === "tabs";
    dock.dataset.mode = state.mode;
    tabs.hidden = !grouped;
    separator.hidden = grouped;
    for (const button of choices) {
      if (button.dataset.layout !== "reset") {
        button.setAttribute("aria-pressed", String(button.dataset.layout === state.mode));
      }
    }
    for (const button of tabButtons) {
      const selected = button.dataset.tab === state.tab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    for (const pane of panes) {
      const id = pane.dataset.panel;
      pane.setAttribute("role", grouped ? "tabpanel" : "region");
      pane.setAttribute("aria-labelledby", grouped ? `layout-tab-${id}` : `layout-heading-${id}`);
      pane.hidden = grouped && id !== state.tab;
      if (grouped) pane.tabIndex = 0;
      else pane.removeAttribute("tabindex");
    }
    showSize();
  }

  function selectTab(id, focus = false) {
    state.tab = id;
    render();
    storeLayout(state);
    if (focus) tabButtons.find(button => button.dataset.tab === id).focus();
  }

  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "验证流程面板");
  for (const button of tabButtons) {
    const id = button.dataset.tab;
    button.id = `layout-tab-${id}`;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", `${id}-panel`);
    button.addEventListener("click", () => selectTab(id));
    button.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? "map" : event.key === "End" ? "inspector"
        : id === "map" ? "inspector" : "map";
      selectTab(next, true);
    });
  }

  for (const button of choices) {
    button.addEventListener("click", () => {
      if (button.dataset.layout === "reset") state = { ...DEFAULT };
      else state.mode = button.dataset.layout;
      render();
      storeLayout(state);
      menu.open = false;
      summary.focus();
    });
  }
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape" && menu.open) {
      event.preventDefault();
      menu.open = false;
      summary.focus();
    }
  });
  document.addEventListener("pointerdown", event => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });

  function clearDrop() {
    for (const pane of panes) delete pane.dataset.drop;
  }

  for (const pane of panes) {
    const id = pane.dataset.panel;
    const handle = pane.querySelector(".pane-head");
    handle.querySelector("h3").id = `layout-heading-${id}`;
    handle.title = "拖动标题可移动面板，也可使用“面板布局”菜单";
    handle.addEventListener("dragstart", event => {
      dragSource = id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
    });
    handle.addEventListener("dragend", () => { dragSource = null; clearDrop(); });
    pane.addEventListener("dragover", event => {
      if (!dragSource || (dragSource === id && state.mode !== "tabs")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      clearDrop();
      pane.dataset.drop = DROP_LABELS[dropPosition(event, pane)];
    });
    pane.addEventListener("dragleave", event => {
      if (!pane.contains(event.relatedTarget)) delete pane.dataset.drop;
    });
    pane.addEventListener("drop", event => {
      if (!dragSource || (dragSource === id && state.mode !== "tabs")) return;
      event.preventDefault();
      const place = dropPosition(event, pane);
      state.mode = place === "tabs" || dragSource === "map" ? place : OPPOSITE[place];
      state.tab = dragSource;
      dragSource = null;
      clearDrop();
      render();
      storeLayout(state);
    });
  }

  function moveDivider(fraction) {
    const mapPercent = mapFirst() ? fraction : 100 - fraction;
    state[axis()] = Math.min(maxMapSize(), Math.max(25, mapPercent));
    showSize();
  }

  separator.addEventListener("pointerdown", event => {
    if (resize || event.button !== 0) return;
    event.preventDefault();
    const rect = separator.getBoundingClientRect();
    const offset = stacked() ? event.clientY - rect.top : event.clientX - rect.left;
    resize = { id: event.pointerId, offset, previous: state[axis()] };
    separator.setPointerCapture(event.pointerId);
    document.body.classList.add("resizing");
    separator.focus({ preventScroll: true });
  });
  separator.addEventListener("pointermove", event => {
    if (resize?.id !== event.pointerId) return;
    const box = dock.getBoundingClientRect();
    const divider = separator.getBoundingClientRect();
    const span = stacked() ? box.height - divider.height : box.width - divider.width;
    const distance = stacked() ? event.clientY - box.top : event.clientX - box.left;
    if (span > 0) moveDivider(100 * (distance - resize.offset) / span);
  });
  function stopResize(event) {
    if (resize?.id !== event.pointerId) return;
    if (event.type === "pointercancel") state[axis()] = resize.previous;
    resize = null;
    document.body.classList.remove("resizing");
    showSize();
    storeLayout(state);
  }
  separator.addEventListener("pointerup", stopResize);
  separator.addEventListener("pointercancel", stopResize);
  separator.addEventListener("lostpointercapture", stopResize);
  separator.addEventListener("keydown", event => {
    const value = mapFirst() ? mapSize() : 100 - mapSize();
    const step = event.shiftKey ? 10 : 2;
    if (event.key === (stacked() ? "ArrowUp" : "ArrowLeft")) moveDivider(value - step);
    else if (event.key === (stacked() ? "ArrowDown" : "ArrowRight")) moveDivider(value + step);
    else if (event.key === "Home") moveDivider(0);
    else if (event.key === "End") moveDivider(100);
    else return;
    event.preventDefault();
    storeLayout(state);
  });
  medium.addEventListener("change", showSize);
  render();
  return { revealInspector() { if (state.mode === "tabs") selectTab("inspector", true); } };
}
