"use strict";

// 访问令牌来自终端打印的地址；接口以自定义请求头携带，跨站页面无法伪造。
const token = new URLSearchParams(location.search).get("token") || "";

const labels = {
  stage: { session: "会话申请", dial: "代理连接", activate: "会话激活", handshake: "代理握手", closed: "连接结束" },
  tunnel: { starting: "启动中", listening: "监听中", stopping: "停止中", stopped: "已停止", failed: "已失败" },
  tunnelClass: { starting: "warn", listening: "ok", stopping: "warn", stopped: "", failed: "bad" },
  connection: { connecting: "建立中", active: "转发中", closed: "已结束", failed: "失败" },
  // stopped 涵盖手动停止、因其他连接失败而停止隧道及控制页退出。
  reason: { client: "客户端关闭", upstream: "上游关闭", stopped: "隧道停止" },
  failureStage: { config: "本地配置", probe: "门户探测", initial: "初始会话", listen: "本地监听", session: "会话申请", dial: "代理连接", activate: "会话激活", handshake: "代理握手" },
  keepAlive: { waiting: "待命", active: "正常", failed: "重试中", off: "已停止" },
  keepAliveClass: { waiting: "", active: "ok", failed: "warn", off: "" },
};

// 这些阶段失败通常与 Token 有关，失败卡片提供跳转到 Token 更新的入口。
const tokenStages = new Set(["probe", "initial", "session", "activate"]);

const ui = {
  state: null,
  configSignature: "",
  entered: new Set(),
  reconfigure: false,
  passwords: new Map(),
  openLogs: new Set(),
  pointerDown: false,
  // themeLocal 是未完成配置时的页内主题选择，无处持久化；themePending 是保存中的主题，避免轮询把界面闪回旧值。
  themeLocal: null,
  themePending: null,
};

const themes = [
  { value: "system", label: "跟随系统", icon: ["M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M8 20h8", "M12 16v4"] },
  { value: "light", label: "浅色", icon: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v2", "M12 20v2", "M4.93 4.93l1.41 1.41", "M17.66 17.66l1.41 1.41", "M2 12h2", "M20 12h2", "M4.93 19.07l1.41-1.41", "M17.66 6.34l1.41-1.41"] },
  { value: "dark", label: "深色", icon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"] },
];

async function api(path, body) {
  const options = { headers: { "X-Jumpdb-Token": token } };
  if (body !== undefined) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
  }
  return data;
}

// h 以 DOM 节点构建界面；文本一律作为文本节点插入，不解析 HTML。
function h(tag, attributes, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else if (key === "class") element.className = value;
    else if (value === true) element.setAttribute(key, "");
    else element.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

// icon 以 SVG 节点绘制线性图标，路径均为本文件内的常量。
function icon(paths) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) {
    svg.setAttribute(key, value);
  }
  for (const d of paths) {
    const path = document.createElementNS(namespace, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function notify(message, ok) {
  const notice = document.getElementById("notice");
  notice.textContent = message;
  notice.className = ok ? "toast ok" : "toast";
  notice.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { notice.hidden = true; }, ok ? 3000 : 8000);
}

// act 执行一次修改操作：失败时提示服务端给出的已脱敏原因，成功后立即刷新。
async function act(path, body, success) {
  try {
    const result = await api(path, body);
    if (success) notify(success, true);
    await refresh();
    return result;
  } catch (error) {
    notify(error.message, false);
    return null;
  }
}

function formatBytes(value) {
  const units = ["B", "KiB", "MiB", "GiB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return unit === 0 ? `${size} B` : `${size.toFixed(1)} ${units[unit]}`;
}

function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`;
}

function formatTime(value) {
  return new Date(value).toLocaleTimeString("zh-CN", { hour12: false });
}

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatRate(bytesPerSecond) {
  if (!(bytesPerSecond >= 1)) return "0 B/s";
  return `${formatBytes(Math.round(bytesPerSecond))}/s`;
}

function runningTunnels() {
  return (ui.state?.tunnels || []).filter((tunnel) => ["starting", "listening", "stopping"].includes(tunnel.status));
}

function anyTunnelRunning() {
  return (ui.state?.tunnels || []).some((tunnel) => ["starting", "listening", "stopping"].includes(tunnel.status));
}

function runningTunnelOnPort(port) {
  return (ui.state?.tunnels || []).some((tunnel) => tunnel.port === port && ["starting", "listening", "stopping"].includes(tunnel.status));
}

async function refresh() {
  const status = document.getElementById("link-status");
  try {
    ui.state = await api("/api/state");
    status.textContent = "控制页在线";
    status.className = "pill ok";
  } catch (error) {
    status.textContent = "控制页已断开";
    status.className = "pill bad";
    return;
  }
  render();
}

// busy 表示用户正在点击或选中隧道区的文本（如复制密码），此时跳过轮询重绘以免打断操作。
function busy() {
  const selection = document.getSelection();
  const selecting = selection && !selection.isCollapsed && document.getElementById("tunnels").contains(selection.anchorNode);
  return ui.pointerDown || selecting;
}

function render() {
  renderTheme();
  const signature = JSON.stringify(ui.state.config) + ui.reconfigure + anyTunnelRunning();
  // 配置表单只在配置变化时重建，避免轮询清空正在输入的内容。
  if (signature !== ui.configSignature) {
    ui.configSignature = signature;
    renderConfig();
  }
  renderResources();
  renderOverview();
  renderKeepAlive();
  renderTunnels();
}

// effectiveTheme 优先取保存中的选择；已配置时以配置文件为准，否则用页内选择或页面预置值。
function effectiveTheme() {
  if (ui.themePending) return ui.themePending;
  const config = ui.state?.config;
  if (config?.configured) return config.theme;
  return ui.themeLocal || "system";
}

function renderTheme() {
  const theme = ui.state ? effectiveTheme() : document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = theme;
  for (const button of document.querySelectorAll("#theme button")) {
    button.setAttribute("aria-checked", String(button.dataset.value === theme));
  }
}

// chooseTheme 立即切换外观；配置可用时写入配置文件，否则只在本页生效，首次保存配置时再一并写入。
async function chooseTheme(theme) {
  if (!ui.state?.config.configured) {
    ui.themeLocal = theme;
    renderTheme();
    notify("完成配置后才能保存主题，当前仅本页生效", true);
    return;
  }
  ui.themePending = theme;
  renderTheme();
  await act("/api/theme", { theme });
  ui.themePending = null;
  if (ui.state) render();
}

function initTheme() {
  document.getElementById("theme").replaceChildren(...themes.map((theme) => h("button", {
    type: "button",
    role: "radio",
    title: theme.label,
    "aria-label": theme.label,
    "data-value": theme.value,
    onclick: () => chooseTheme(theme.value),
  }, icon(theme.icon), h("span", { class: "label" }, theme.label))));
  renderTheme();
}

function secretInput(name, placeholder) {
  return h("input", { name, type: "password", placeholder, autocomplete: "off", spellcheck: "false", required: true });
}

function field(label, input, className) {
  return h("label", { class: className ? `field ${className}` : "field" }, h("span", {}, label), input);
}

// kv 渲染一组“标签—值”单元格；值区域内的按钮与文本同行垂直居中。
function kv(items) {
  return h("dl", { class: "kv" }, items.filter(Boolean).map(([label, value, className]) =>
    h("div", { class: className }, h("dt", {}, label), h("dd", {}, value))));
}

function setMark() {
  return h("span", { class: "set" }, "已设置");
}

function renderConfig() {
  const root = document.getElementById("config");
  const config = ui.state.config;
  root.replaceChildren();
  if (config.error) {
    root.append(
      h("div", { class: "failure" }, h("span", { class: "text" }, config.error)),
      h("p", { class: "hint config-actions" }, "控制页不会覆盖损坏或权限异常的配置；请先检查文件，或手动移走后重新配置。"),
    );
    return;
  }
  if (!config.configured || ui.reconfigure) {
    root.append(fullConfigForm(config));
    return;
  }
  root.append(
    kv([
      ["门户", h("span", { class: "mono" }, config.portal), "wide"],
      ["传输密钥", setMark()],
      ["数据库密钥", setMark()],
      ["Token", setMark()],
    ]),
    tokenForm(),
  );
}

// tokenForm 只更新 Token；运行中的隧道在下一个新连接起使用新 Token。
function tokenForm() {
  const input = secretInput("token", "新的 Token（仅值）");
  input.id = "token-input";
  // 运行中的隧道已锁定门户和密钥，重新配置须先停止全部隧道；Token 可随时更新。
  const locked = anyTunnelRunning();
  return h("div", { class: "config-actions" }, h("form", {
    class: "inline-form",
    autocomplete: "off",
    onsubmit: async (event) => {
      event.preventDefault();
      const result = await act("/api/config", { token: input.value }, "Token 已保存；未验证有效性，运行中的隧道将在新连接时使用");
      if (result) input.value = "";
    },
  },
  field("更新 Token", input),
  h("button", { type: "submit", class: "btn primary" }, "更新 Token"),
  h("button", { type: "button", class: "btn", disabled: locked, title: locked ? "请先停止所有隧道" : undefined, onclick: () => { ui.reconfigure = true; render(); } }, "重新配置")),
  locked && h("p", { class: "hint" }, "有隧道运行时不能修改门户地址或密钥，请先停止所有隧道；更新 Token 不受影响。"));
}

// fullConfigForm 用于首次配置或显式重新配置；密钥和 Token 从不回填，门户地址可回填核对。
function fullConfigForm(config) {
  const portal = h("input", { name: "portal", type: "url", placeholder: "https://…", autocomplete: "off", spellcheck: "false", required: true });
  portal.value = config.portal || "";
  const transKey = secretInput("transKey", "原始 16 字节");
  const dbKey = secretInput("dbKey", "原始 16 字节");
  const tokenInput = secretInput("token", "仅 Token 值");
  return h("form", {
    autocomplete: "off",
    onsubmit: async (event) => {
      event.preventDefault();
      const body = { portal: portal.value.trim(), transKey: transKey.value, dbKey: dbKey.value, token: tokenInput.value, configure: true };
      if (await act("/api/config", body, "配置已保存（0600）；未验证 Token 有效性")) {
        ui.reconfigure = false;
        // 配置前在页内选过的主题，此时才有文件可写。
        if (ui.themeLocal) {
          const theme = ui.themeLocal;
          ui.themeLocal = null;
          await chooseTheme(theme);
        }
        render();
      }
    },
  },
  h("div", { class: "config-form" },
    field("门户 HTTPS 地址", portal, "wide"),
    field("传输密钥", transKey),
    field("数据库密钥", dbKey),
    field("Token", tokenInput, "wide")),
  h("div", { class: "form-foot" },
    h("p", { class: "hint" }, config.configured
      ? "重新配置会覆盖门户地址、两把密钥及 Token，资源列表保留；修改门户或密钥前需先停止所有隧道。"
      : "首次使用请填写全部字段。配置保存在本机，文件权限 0600。"),
    config.configured && h("button", { type: "button", class: "btn", onclick: () => { ui.reconfigure = false; render(); } }, "取消"),
    h("button", { type: "submit", class: "btn primary" }, "保存配置")));
}

function saveResources(resources, success) {
  return act("/api/resources", { resources }, success);
}

function renderResources() {
  const root = document.getElementById("resources");
  const resources = ui.state.config.resources || [];
  if (resources.length === 0) {
    root.replaceChildren(h("p", { class: "empty" }, ui.state.config.configured ? "尚未保存资源。添加后可一键启动隧道，不会自动启动。" : "完成配置后可添加资源。"));
    return;
  }
  const rows = resources.map((resource, index) => h("tr", {},
    h("td", {}, resource.name || h("span", { class: "muted" }, "—")),
    h("td", { class: "mono" }, resource.id),
    h("td", {}, h("span", { class: "tag" }, resource.id_type)),
    h("td", { class: "num mono" }, resource.port),
    h("td", { class: "actions" },
      h("button", {
        class: "btn primary sm",
        disabled: runningTunnelOnPort(resource.port),
        onclick: () => act("/api/tunnels/start", resource, "已开始启动隧道"),
      }, "启动"),
      h("button", {
        class: "btn danger sm",
        onclick: () => saveResources(resources.filter((_, other) => other !== index), "资源已删除"),
      }, "删除"))));
  root.replaceChildren(h("div", { class: "table-wrap resource-table" }, h("table", {},
    h("thead", {}, h("tr", {}, ["别名", "资源 ID", "ID 类型", "本地端口", ""].map((title) => h("th", {}, title)))),
    h("tbody", {}, rows))));
}

// setStat 只在数值变化时重放一次闪烁，轮询本身不产生动效。
function setStat(id, value) {
  const element = document.getElementById(id);
  const text = String(value);
  if (element.textContent === text) return;
  element.textContent = text;
  element.classList.remove("tick");
  void element.offsetWidth;
  element.classList.add("tick");
}

const traffic = { last: null, points: Array(28).fill(0) };

function sparkPath(points, height, width) {
  if (points.length < 2) return "";
  const max = Math.max(1, ...points);
  return points.map((value, index) => `${index ? "L" : "M"}${(index * width / (points.length - 1)).toFixed(1)},${(height - value / max * (height - 4)).toFixed(1)}`).join(" ");
}

// renderOverview 汇总运行中的隧道与流量；速率按相邻两次采样的字节差计算。
function renderOverview() {
  const tunnels = ui.state?.tunnels || [];
  const running = runningTunnels();
  const active = tunnels.reduce((total, tunnel) => total + (tunnel.active || 0), 0);
  setStat("ov-tunnels", running.length);
  setStat("ov-conns", active);
  document.getElementById("ov-tunnels-sub").textContent = running.length === tunnels.length
    ? `共 ${tunnels.length} 个`
    : `共 ${tunnels.length} 个，已停止 ${tunnels.length - running.length} 个`;

  const samples = new Map();
  let up = 0;
  let down = 0;
  for (const tunnel of tunnels) {
    const connections = new Map();
    samples.set(tunnel.id, connections);
    for (const connection of tunnel.connections || []) {
      const previous = traffic.last?.samples.get(tunnel.id)?.get(connection.id);
      up += Math.max(0, connection.up - (previous?.up || 0));
      down += Math.max(0, connection.down - (previous?.down || 0));
      connections.set(connection.id, { up: connection.up, down: connection.down });
    }
  }
  const now = Date.now();
  let downRate = 0;
  let upRate = 0;
  if (traffic.last && now > traffic.last.at) {
    const seconds = (now - traffic.last.at) / 1000;
    downRate = down / seconds;
    upRate = up / seconds;
  }
  traffic.last = { at: now, samples };
  traffic.points.push(downRate);
  traffic.points.shift();
  document.getElementById("ov-down").textContent = `↓ ${formatRate(downRate)}`;
  document.getElementById("ov-up").textContent = `↑ ${formatRate(upRate)}`;
  const line = sparkPath(traffic.points, 34, 84);
  document.getElementById("spark-down").setAttribute("d", line);
  document.getElementById("spark-fill").setAttribute("d", line ? `${line} L84,34 L0,34 Z` : "");

  let successes = 0;
  let failed = 0;
  let last = null;
  for (const tunnel of running) {
    successes += tunnel.keepAlive?.successes || 0;
    if (tunnel.keepAlive?.state === "failed") failed++;
    const at = tunnel.keepAlive?.last;
    if (at && (!last || at > last)) last = at;
  }
  setStat("ov-ka", successes);
  const cell = document.getElementById("ov-ka-cell");
  cell.classList.toggle("warn", failed > 0);
  document.getElementById("ov-ka-sub").textContent = running.length === 0
    ? "无运行中的隧道"
    : failed > 0 ? `${failed} 个隧道正在重试` : last ? `上次 ${formatTime(last)}` : "等待首次请求";
}

// tracePath 把心跳结果画成方波：成功在上，失败在下；成功与失败分批绘制以分别着色。
function tracePath(beats, ok, width, height) {
  const step = width / 24;
  const mid = height / 2;
  const top = ok ? height * 0.22 : height * 0.62;
  return beats.map((value, index) => {
    if (value !== ok) return "";
    const x = index * step + step * 0.15;
    return `M${x.toFixed(1)},${mid} V${top} H${(x + step * 0.55).toFixed(1)} V${mid}`;
  }).filter(Boolean).join(" ");
}

const keepAliveRows = new Map();
const keepAliveBeats = new Map();

function svgElement(name, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function buildKeepAliveRow(tunnel) {
  const arc = svgElement("circle", { class: "ka-arc", cx: 38, cy: 38, r: 30, transform: "rotate(-90 38 38)" });
  const head = svgElement("circle", { class: "ka-head", r: 2.6 });
  const ring = svgElement("svg", { viewBox: "0 0 76 76", "aria-hidden": "true" });
  ring.append(
    svgElement("circle", { class: "ka-orbit", cx: 38, cy: 38, r: 33 }),
    svgElement("circle", { class: "ka-track", cx: 38, cy: 38, r: 30 }),
    arc, head,
  );
  const time = h("span", { class: "ka-time", title: "距下次保活" }, "--:--");
  const percent = h("span", { class: "ka-cap" }, "已过 0%");
  const progressBar = h("div", { class: "ka-ring", role: "progressbar", "aria-label": "本轮保活等待进度", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": 0 }, ring,
    h("div", { class: "ka-count" }, time, percent),
    h("span", { class: "ka-ripple" }));
  const state = h("span", { class: "pill" }, labels.keepAlive.waiting);
  const successes = h("dd", {}, "0");
  const failures = h("dd", {}, "0");
  const last = h("dd", {}, "—");
  const beatOk = svgElement("path", { class: "ka-beat ok", d: "" });
  const beatFail = svgElement("path", { class: "ka-beat fail", d: "" });
  const base = svgElement("path", { class: "ka-base", d: "M0,28 H100" });
  const trace = svgElement("svg", { viewBox: "0 0 100 56", preserveAspectRatio: "none", "aria-hidden": "true" });
  trace.append(base, beatOk, beatFail);
  const warning = h("div", {});
  const root = h("div", { class: "ka", "data-state": tunnel.keepAlive?.state || "waiting" },
    h("div", { class: "ka-top" },
      h("h4", {}, tunnel.resource.name || `资源 ${tunnel.resource.id}`),
      h("span", { class: "mono hint" }, `${tunnel.host}:${tunnel.port}`),
      h("span", { class: "spacer" }),
      state),
    h("div", { class: "ka-main" },
      progressBar,
      h("div", { class: "ka-trace" }, trace,
        h("span", { class: "ka-sweep" })),
      h("dl", { class: "ka-stats" },
        h("div", {}, h("dt", {}, "成功"), successes),
        h("div", {}, h("dt", {}, "失败"), failures),
        h("div", {}, h("dt", {}, "上次"), last))),
    warning);
  return { root, arc, head, time, percent, progressBar, state, successes, failures, last, beatOk, beatFail, trace, warning, warningMessage: null, warningFailed: false };
}

function updateKeepAliveRow(row, tunnel) {
  const keep = tunnel.keepAlive || { state: "waiting", intervalMs: 600000, nextInMs: 0, successes: 0, failures: 0 };
  const state = keep.state || "waiting";
  row.root.dataset.state = state;
  row.state.textContent = labels.keepAlive[state] || state;
  row.state.className = `pill ${labels.keepAliveClass[state] || ""}`;
  const message = state === "failed" ? (keep.message || "") : "";
  const warningFailed = state === "failed";
  if (row.warningMessage !== message || row.warningFailed !== warningFailed) {
    row.warning.replaceChildren();
    if (message) {
      row.warning.append(h("div", { class: "failure ka-warning" },
        h("span", { class: "text" }, message), warningFailed && tokenButton()));
    }
    row.warningMessage = message;
    row.warningFailed = warningFailed;
  }
  const total = Math.max(0, keep.intervalMs || 0);
  const remaining = Math.min(total, Math.max(0, keep.nextInMs || 0));
  // 已经过的比例递增：圆弧从顶部顺时针填满，小点与进度保持一致。
  const progress = state === "off" || total === 0 ? 0 : 1 - remaining / total;
  const percentage = Math.floor(progress * 100);
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  row.arc.setAttribute("stroke-dasharray", circumference.toFixed(1));
  row.arc.setAttribute("stroke-dashoffset", (circumference * (1 - progress)).toFixed(1));
  const angle = (progress * 360 - 90) * Math.PI / 180;
  row.head.setAttribute("cx", (38 + radius * Math.cos(angle)).toFixed(1));
  row.head.setAttribute("cy", (38 + radius * Math.sin(angle)).toFixed(1));
  row.time.textContent = formatClock(remaining);
  row.percent.textContent = `已过 ${percentage}%`;
  row.progressBar.setAttribute("aria-valuenow", String(percentage));
  row.progressBar.setAttribute("aria-valuetext", `本轮已过 ${percentage}%，距下次保活 ${formatClock(remaining)}`);
  // 剩余不足 6 秒时让倒计时闪烁，提示即将发出下一次请求。
  row.root.classList.toggle("due", state === "active" && remaining < 6000);
  row.successes.textContent = String(keep.successes || 0);
  row.failures.textContent = String(keep.failures || 0);
  row.failures.className = keep.failures ? "bad-text" : "";
  row.last.textContent = keep.last ? formatTime(keep.last) : "—";
  // 心跳记录只保存在页面内：首次渲染只对齐计数，之后每新增一次成功或失败画一个方波。
  const seen = keepAliveBeats.get(tunnel.id) || { successes: keep.successes || 0, failures: keep.failures || 0, beats: [] };
  const added = (keep.successes || 0) - seen.successes;
  const failed = (keep.failures || 0) - seen.failures;
  if (added > 0 || failed > 0) {
    seen.beats.push(!(failed > 0));
    if (seen.beats.length > 24) seen.beats.shift();
    seen.successes = keep.successes || 0;
    seen.failures = keep.failures || 0;
    paintTrace(row, seen);
    const fresh = failed > 0 ? row.beatFail : row.beatOk;
    fresh.setAttribute("class", `ka-beat ${failed > 0 ? "fail" : "ok"} fresh`);
    row.root.classList.remove("beat-ok", "beat-fail");
    void row.root.offsetWidth;
    row.root.classList.add(failed > 0 ? "beat-fail" : "beat-ok");
    clearTimeout(seen.timer);
    seen.timer = setTimeout(() => {
      fresh.setAttribute("class", `ka-beat ${failed > 0 ? "fail" : "ok"}`);
      row.root.classList.remove("beat-ok", "beat-fail");
    }, 900);
  } else if (seen.beats.length === 0 && (keep.successes || 0) + (keep.failures || 0) > 0) {
    // 页面打开时已有历史：按计数近似补画（成功在前、失败在后），避免区域空白。
    seen.beats = [
      ...Array(Math.min(keep.successes || 0, 24)).fill(true),
      ...Array(Math.min(keep.failures || 0, Math.max(0, 24 - (keep.successes || 0)))).fill(false),
    ];
    paintTrace(row, seen);
  }
  seen.successes = Math.max(seen.successes, keep.successes || 0);
  seen.failures = Math.max(seen.failures, keep.failures || 0);
  keepAliveBeats.set(tunnel.id, seen);
}

// paintTrace 分别刷新成功与失败两条波形。
function paintTrace(row, seen) {
  row.beatOk.setAttribute("d", tracePath(seen.beats, true, 100, 56));
  row.beatFail.setAttribute("d", tracePath(seen.beats, false, 100, 56));
}

function renderKeepAlive() {
  const section = document.getElementById("keepalive");
  const root = document.getElementById("ka-rows");
  const running = runningTunnels();
  const ids = new Set(running.map((tunnel) => tunnel.id));
  for (const [id, row] of keepAliveRows) {
    if (!ids.has(id)) {
      row.root.remove();
      keepAliveRows.delete(id);
      keepAliveBeats.delete(id);
    }
  }
  section.hidden = running.length === 0;
  if (running.length === 0) return;
  for (const tunnel of running) {
    let row = keepAliveRows.get(tunnel.id);
    if (!row) {
      row = buildKeepAliveRow(tunnel);
      keepAliveRows.set(tunnel.id, row);
      root.append(row.root);
      // 新出现的行用一次入场动效提示，后续轮询不再重放。
      row.root.classList.add("enter");
      setTimeout(() => row.root.classList.remove("enter"), 700);
    }
    updateKeepAliveRow(row, tunnel);
  }
}

function renderTunnels() {
  const root = document.getElementById("tunnels");
  const tunnels = ui.state.tunnels || [];
  // 隧道不在监听时立即丢弃已显示的密码，不在页面中保留。
  for (const id of ui.passwords.keys()) {
    if (!tunnels.some((tunnel) => tunnel.id === id && tunnel.status === "listening")) ui.passwords.delete(id);
  }
  if (tunnels.length === 0) {
    root.replaceChildren(h("p", { class: "empty" }, "暂无隧道。在上方资源列表中点击“启动”。"));
    return;
  }
  // 重绘后恢复各表格的滚动位置。
  const scrolls = new Map([...root.querySelectorAll(".scroll[data-key]")].map((element) => [element.dataset.key, element.scrollTop]));
  root.replaceChildren(h("div", { class: "tunnel-list" }, tunnels.map(tunnelCard)));
  for (const element of root.querySelectorAll(".scroll[data-key]")) {
    element.scrollTop = scrolls.get(element.dataset.key) || 0;
  }
}

function tunnelCard(tunnel) {
  const running = ["starting", "listening"].includes(tunnel.status);
  const enter = !ui.entered.has(tunnel.id);
  ui.entered.add(tunnel.id);
  const card = h("div", { class: `tunnel${enter ? " enter" : ""}`, "data-status": tunnel.status },
    h("div", { class: "tunnel-head" },
      h("h3", {}, tunnel.resource.name || `资源 ${tunnel.resource.id}`),
      h("span", { class: `pill ${labels.tunnelClass[tunnel.status] || ""}` }, labels.tunnel[tunnel.status] || tunnel.status),
      h("span", { class: "mono address" }, `${tunnel.host}:${tunnel.port}`),
      h("span", { class: "spacer" }),
      running && h("button", { class: "btn danger sm", onclick: () => act("/api/tunnels/stop", { id: tunnel.id }, "正在停止隧道") }, "停止"),
      !running && tunnel.status !== "stopping" && h("button", { class: "btn sm", onclick: () => act("/api/tunnels/dismiss", { id: tunnel.id }) }, "清除")),
    h("div", { class: "tunnel-body" },
      tunnel.type && credentials(tunnel),
      tunnel.failure && failure(tunnel),
      connections(tunnel),
      events(tunnel)));
  // 轮询会重建卡片；负延迟接续页面时钟，避免循环动画每秒从起点重播。
  card.style.setProperty("--ph", `${-(performance.now() % 14400)}ms`);
  return card;
}

function credentials(tunnel) {
  const password = ui.passwords.get(tunnel.id);
  let passwordPart = h("span", { class: "muted" }, "—");
  if (password !== undefined) {
    passwordPart = [h("span", { class: "mono" }, password),
      h("button", { class: "btn sm", onclick: () => { ui.passwords.delete(tunnel.id); render(); } }, "隐藏")];
  } else if (tunnel.status === "listening") {
    passwordPart = [h("span", { class: "secret-mask" }, "••••••"),
      h("button", {
        class: "btn sm",
        onclick: async () => {
          try {
            const result = await api("/api/tunnels/password", { id: tunnel.id });
            ui.passwords.set(tunnel.id, result.password);
            render();
          } catch (error) {
            notify(error.message, false);
          }
        },
      }, "显示密码")];
  }
  return h("div", {},
    kv([
      ["主机", h("span", { class: "mono" }, tunnel.host)],
      ["端口", h("span", { class: "mono" }, tunnel.port)],
      ["类型", tunnel.type],
      ["账号", h("span", { class: "mono" }, tunnel.username)],
      ["初始会话密码", passwordPart, "wide"],
    ]),
    password !== undefined && h("p", { class: "hint config-actions" }, "这是初始会话的凭据；后续连接会重新申请会话，不保证一直有效。"));
}

function failure(tunnel) {
  const stage = labels.failureStage[tunnel.failureStage] || tunnel.failureStage;
  return h("div", { class: "failure" },
    h("span", { class: "text" }, `失败阶段：${stage}。${tunnel.failure}`),
    tokenStages.has(tunnel.failureStage) && tokenButton());
}

function tokenButton() {
  return h("button", {
    class: "btn sm",
    onclick: () => {
      const input = document.getElementById("token-input");
      if (input) {
        input.scrollIntoView({ block: "center" });
        input.focus();
      } else {
        notify("请先在配置区完成配置或取消重新配置", false);
      }
    },
  }, "更新 Token");
}

const connectionClass = { connecting: "warn", active: "ok", closed: "", failed: "bad" };

function connections(tunnel) {
  const list = [...tunnel.connections].reverse();
  const head = h("div", { class: "section-label" },
    h("h4", {}, "连接"),
    h("span", { class: "hint" }, `活跃 ${tunnel.active} 个 · 最近 ${list.length} 个 · 数据只保存在内存中`));
  if (list.length === 0) return h("div", {}, head, h("div", { class: "table-box" }, h("p", { class: "empty" }, "暂无客户端连接")));
  return h("div", {}, head, h("div", { class: "table-box" }, h("div", { class: "scroll", "data-key": `connections-${tunnel.id}` }, h("table", {},
    h("thead", {}, h("tr", {}, ["#", "接入时间", "状态", "已通过阶段", "时长", "上行", "下行", "结束说明"].map((title) => h("th", {}, title)))),
    h("tbody", {}, list.map((connection) => h("tr", {},
      h("td", { class: "num muted" }, connection.id),
      h("td", { class: "num" }, formatTime(connection.accepted)),
      h("td", {}, h("span", { class: `pill ${connectionClass[connection.status] || ""}` }, labels.connection[connection.status] || connection.status,
        connection.status === "active" && h("span", { class: "eq", "aria-hidden": "true" },
          h("i"), h("i"), h("i")))),
      h("td", {}, connection.stages.map((stage) => labels.stage[stage] || stage).join(" → ") || "—"),
      h("td", { class: "num" }, formatDuration(connection.durationMs)),
      h("td", { class: "num" }, formatBytes(connection.up)),
      h("td", { class: "num" }, formatBytes(connection.down)),
      h("td", { class: connection.failedStage ? "bad-text" : "" }, connection.failedStage ? `${labels.stage[connection.failedStage] || connection.failedStage}失败` : labels.reason[connection.reason] || "—"))))))));
}

function events(tunnel) {
  const list = [...tunnel.events].reverse();
  const details = h("details", { open: ui.openLogs.has(tunnel.id) },
    h("summary", {}, `事件流水（最近 ${list.length} 条）`),
    h("div", { class: "table-box" }, h("div", { class: "scroll", "data-key": `events-${tunnel.id}` }, h("table", {},
      h("thead", {}, h("tr", {}, ["时间", "连接", "阶段", "结果"].map((title) => h("th", {}, title)))),
      h("tbody", {}, list.map((event) => h("tr", {},
        h("td", { class: "num" }, formatTime(event.time)),
        h("td", { class: "num muted" }, `#${event.conn}`),
        h("td", {}, labels.stage[event.stage] || event.stage),
        h("td", { class: event.success ? "" : "bad-text" }, event.stage === "closed" ? labels.reason[event.reason] || "—" : event.success ? "成功" : "失败"))))))));
  details.addEventListener("toggle", () => {
    if (details.open) ui.openLogs.add(tunnel.id);
    else ui.openLogs.delete(tunnel.id);
  });
  return details;
}

document.getElementById("resource-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const resource = {
    id: form.elements.id.value.trim(),
    id_type: form.elements.id_type.value,
    port: Number(form.elements.port.value),
  };
  const name = form.elements.name.value.trim();
  if (name) resource.name = name;
  const resources = [...(ui.state?.config.resources || []), resource];
  if (await saveResources(resources, "资源已保存")) {
    form.elements.id.value = "";
    form.elements.name.value = "";
  }
});

document.addEventListener("pointerdown", () => { ui.pointerDown = true; });
document.addEventListener("pointerup", () => { ui.pointerDown = false; });
document.addEventListener("pointercancel", () => { ui.pointerDown = false; });

initTheme();
refresh();
setInterval(() => {
  if (!busy()) refresh();
}, 1000);
