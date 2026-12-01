"use strict";

const $ = (id) => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem("locklane-managed");
if (location.hash) {
  sessionStorage.setItem("locklane-managed", token);
  history.replaceState(null, "", location.pathname);
}

let state;
let pending = false;
let poll;
let lastContact = 0;
let changingProject = false;
let projectBeforeCopy;
let transportError = "";
let actionError = "";
let terminal;
let desktop;
const accessDate = new Intl.DateTimeFormat("ru", { dateStyle: "long" });
const fileLabels = { added: "Добавлен", changed: "Изменён", deleted: "Удалён" };

async function request(path, { method = "GET", data, signal, sessionID } = {}) {
  const response = await fetch(`/api/${path}`, {
    method, signal,
    headers: {
      "X-Locklane-Token": token || "",
      ...(sessionID ? { "X-Locklane-Session": sessionID } : {}),
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "Открой Locklane заново и повтори действие.");
  }
  return response;
}
async function post(path, data = {}) {
  return request(path, { method: "POST", data });
}
function notice(message = "", error = false) {
  $("feedback").textContent = message;
  $("feedback").dataset.error = String(error);
}
function liveAccess() {
  return state?.lease_active && Date.parse(state.lease_until) > Date.now();
}
function connected() {
  const age = Date.now() - (state?.tunnel.checked_at || 0) * 1000;
  return Boolean(!transportError && Date.now() - lastContact < 8000 && liveAccess() &&
    !state.preview && state.tunnel.ready && age >= 0 && age < 8000 &&
    state.expected_ip && state.tunnel.ip === state.expected_ip);
}
function showState() {
  const activated = Boolean(state?.activated);
  const online = Boolean(state && !transportError && Date.now() - lastContact < 8000);
  const project = state?.project || "";
  const access = online && liveAccess();
  const ready = connected();
  const busy = Boolean(state?.busy);
  const locked = !online || busy || pending || Boolean(terminal) || Boolean(desktop);
  const preview = Boolean(state?.preview);
  const stack = Boolean(state?.stack);
  if (projectBeforeCopy !== undefined && !busy && project && state.project_id !== projectBeforeCopy && !state.error) {
    changingProject = false;
    projectBeforeCopy = undefined;
    $("project-path").value = "";
  }
  document.body.dataset.view = activated ? "workspace" : "activation";
  $("activation").hidden = activated;
  $("workspace").hidden = !activated;
  $("activation-code").disabled = pending;
  $("activate").querySelector("button").disabled = pending;
  $("access-status").textContent = !online ? "Нет данных" : !activated ? "Требуется код" : !access ? "Доступ закрыт" : preview ? "Тестовый доступ" : "Доступ активен";
  const level = ready ? "ready" : !online ? "unknown" : "closed";
  $("network-dot").dataset.level = level;
  $("network-channel").textContent = ready ? "IP подтверждён" : !online ? (lastContact || transportError ? "Нет свежих данных" : "Проверяем…") : "Закрыта";
  $("refresh-state").disabled = !activated || pending;
  $("telemetry").hidden = !activated;
  $("instrument-label").textContent = activated ? "Подключение WireGuard" : "Песочница Claude Code";
  $("instrument-detail").textContent = activated ? (ready ? "Выходной IP совпадает с закреплённым." : "Для запуска нужен подтверждённый IP.") : "Работает с локальной копией проекта.";
  $("fixed-ip").textContent = state?.expected_ip || "—";
  const probeAge = Date.now() - (state?.tunnel.checked_at || 0) * 1000;
  $("actual-ip").textContent = online && access && probeAge >= 0 && probeAge < 8000 && state?.tunnel.ip ? state.tunnel.ip : "—";
  $("expiry").textContent = activated ? accessDate.format(new Date(state.expires)) : "—";
  $("buy-access").hidden = !state?.shop_url || !state.shop_url.startsWith("https://");
  if (!$("buy-access").hidden) $("buy-access").href = state.shop_url;
  $("replace-access").hidden = !activated || access || locked;
  $("installed").textContent = state?.version || "—";
  $("project-label").textContent = project ? `Рабочая копия «${project}»` : "Выбери проект для работы с Claude Code.";
  $("project-form").hidden = Boolean(project) && !changingProject;
  $("change-warning").hidden = !changingProject;
  $("change-project").hidden = !project;
  $("change-project").disabled = locked || !access;
  $("change-project").setAttribute("aria-expanded", String(changingProject));
  $("change-project").textContent = changingProject ? "Отмена" : "Сменить проект";
  for (const element of $("project-form").elements) element.disabled = locked || !access;
  $("connect").hidden = !project || ready || changingProject || Boolean(terminal);
  $("connect").disabled = locked || !access || preview;
  $("terminal-open").hidden = !ready || Boolean(terminal) || Boolean(state?.terminal);
  $("desktop-open").hidden = !ready || Boolean(terminal) || Boolean(desktop);
  $("desktop-open").disabled = locked || !window.LocklaneRFB;
  $("terminal-open").disabled = locked || !access;
  $("review").hidden = !project || changingProject;
  $("review").disabled = locked;
  $("stop").hidden = !stack && !state?.preparing;
  $("stop").textContent = state?.preparing ? "Отменить подключение" : "Выключить среду";
  $("stop").disabled = !online || pending || (locked && !state?.session && !state?.preparing);
  $("activity").hidden = !state?.logs.length;
  $("logs").textContent = (state?.logs || []).join("\n");
  const hint = !activated ? "" : !online ? "" : !access ? "Сетевой доступ закрыт. Проверь подписку в настройках." :
    preview ? "Тестовый профиль. Для запуска Claude Code нужен рабочий шлюз." : "";
  $("mode-note").textContent = hint;
  $("mode-note").hidden = !hint;
  const message = transportError || actionError || state?.error;
  notice(message || (busy && !terminal ? "Выполняется операция…" : ""), Boolean(message));
}
async function refresh() {
  if (poll) return poll;
  poll = (async () => {
    try {
      state = await (await request("state", { signal: AbortSignal.timeout(6500) })).json();
      lastContact = Date.now();
      transportError = "";
    } catch {
      transportError = "Нет связи с лаунчером. Открой Locklane на компьютере и повтори проверку.";
    } finally { showState(); }
  })();
  try { await poll; } finally { poll = undefined; }
}
async function perform(button, work) {
  if (pending) return;
  pending = true;
  actionError = "";
  button.disabled = true;
  showState();
  try {
    await work();
    if (poll) await poll;
    await refresh();
  } catch (error) {
    actionError = error.message;
  } finally {
    pending = false;
    button.disabled = false;
    showState();
  }
}
$("settings-open").addEventListener("click", () => $("settings").showModal());
$("refresh-state").addEventListener("click", (event) => perform(event.currentTarget, async () => {}));
$("change-project").addEventListener("click", () => {
  changingProject = !changingProject;
  showState();
  if (changingProject) $("project-path").focus();
});
$("replace-access").addEventListener("submit", (event) => {
  event.preventDefault();
  perform(event.submitter, async () => {
    await post("reactivate", {code: $("replacement-code").value});
    $("replacement-code").value = "";
    $("settings").close();
  });
});
$("activate").addEventListener("submit", (event) => {
  event.preventDefault();
  perform(event.submitter, async () => {
    await post("activate", { code: $("activation-code").value });
    $("activation-code").value = "";
  });
});
$("folder").addEventListener("click", (event) => perform(event.currentTarget, async () => {
  const folder = await (await post("folder")).json();
  $("project-path").value = folder.path;
}));
$("project-form").addEventListener("submit", (event) => {
  event.preventDefault();
  perform(event.submitter, async () => {
    await post("project", { path: $("project-path").value });
    projectBeforeCopy = state?.project_id || "";
    $("review-box").hidden = true;
  });
});
$("connect").addEventListener("click", (event) => perform(event.currentTarget, () => post("start")));
$("stop").addEventListener("click", (event) => perform(event.currentTarget, () => post("stop")));

$("review").addEventListener("click", (event) => perform(event.currentTarget, async () => {
  const changes = await (await request("project/changes")).json();
  $("file-changes").replaceChildren(...changes.map((item) => {
    const li = document.createElement("li");
    li.textContent = `${fileLabels[item.kind]} · ${item.path}`;
    return li;
  }));
  $("review-summary").textContent = changes.length ? `Изменено файлов · ${changes.length}` : "Изменений пока нет.";
  $("review-box").hidden = false;
  $("review-title").focus();
}));
$("export").addEventListener("click", (event) => perform(event.currentTarget, async () => {
  const url = URL.createObjectURL(await (await request("project/export")).blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = "locklane-workspace.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));

$("updates").addEventListener("click", (event) => perform(event.currentTarget, async () => {
  $("update-box").hidden = false;
  $("update-note").textContent = "Проверяем…";
  $("update-download").hidden = true;
  $("update-checksum").textContent = "";
  try {
    const release = await (await request("release")).json();
    $("update-note").textContent = `Сборка ${release.version} · Claude Code ${release.claude_version}`;
    if (release.download && release.version !== state?.version) {
      $("update-download").href = release.download;
      $("update-download").hidden = false;
      $("update-checksum").textContent = `SHA-256 ${release.sha256}`;
    }
  } catch (error) { $("update-note").textContent = error.message; }
}));

function terminalInput(sessionID, data) {
  return request("terminal/input", { method: "POST", sessionID, data });
}

$("terminal-open").addEventListener("click", async () => {
  if (terminal || !connected()) return;
  const controller = new AbortController();
  const term = new Terminal({
    cursorBlink: true, fontSize: 14, scrollback: 2500,
    theme: { background: "#141518", foreground: "#f3f1ec", cursor: "#f0a575", selectionBackground: "#634d40" },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  terminal = controller;
  $("terminal-box").hidden = false;
  term.open($("terminal-view"));
  fit.fit();
  showState();
  $("terminal-box").scrollIntoView({ block: "nearest" });
  let finished = false;
  function closeTerminal() {
    controller.abort();
    if (!finished) return;
    term.dispose();
    $("terminal-view").replaceChildren();
    $("terminal-box").hidden = true;
    $("terminal-close").removeEventListener("click", closeTerminal);
    terminal = null;
    showState();
    void refresh();
  }
  $("terminal-close").addEventListener("click", closeTerminal);
  let subscription;
  let observer;
  let inputQueue = Promise.resolve();
  const send = (operation) => {
    inputQueue = inputQueue.then(() => {
      if (!controller.signal.aborted) return operation();
    }).catch((error) => { if (!controller.signal.aborted) { actionError = error.message; showState(); } });
  };
  try {
    const response = await request("terminal", { method: "POST", signal: controller.signal });
    const sessionID = response.headers.get("X-Locklane-Session");
    if (!sessionID) throw new Error("Не удалось подтвердить сессию терминала.");
    const sendSize = () => terminalInput(sessionID, { cols: term.cols, rows: term.rows });
    await sendSize();
    subscription = term.onData((data) => {
      const bytes = new TextEncoder().encode(data);
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        const chunk = bytes.subarray(offset, offset + 8192);
        send(() => terminalInput(sessionID, { data: btoa(String.fromCharCode(...chunk)) }));
      }
    });
    observer = new ResizeObserver(() => {
      fit.fit();
      send(sendSize);
    });
    observer.observe($("terminal-view"));
    term.focus();
    const reader = response.body.getReader();
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      term.write(item.value);
    }
    term.writeln("\r\nСессия завершена.");
  } catch (error) {
    if (!controller.signal.aborted) { actionError = error.message; showState(); }
  } finally {
    observer?.disconnect();
    subscription?.dispose();
    finished = true;
    if (controller.signal.aborted) closeTerminal();
    else await refresh();
  }
});

showState();
void refresh();
void request("release").then((response) => response.json()).then((release) => {
  if (!release.promo_url || !release.promo_title) return;
  const promo = $("promotion");
  promo.href = release.promo_url;
  promo.textContent = release.promo_title;
  promo.hidden = false;
}).catch(() => {});
setInterval(refresh, 2000);
setInterval(() => {
  if ($("network-dot").dataset.level === "ready" && !connected()) showState();
}, 300);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { showState(); void refresh(); }
});

$("desktop-open").addEventListener("click", () => {
  if (!connected() || desktop || !window.LocklaneRFB) return;
  const box = $("desktop-box");
  box.hidden = false;
  $("desktop-note").textContent = "Открываем окно…";
  const viewer = new window.LocklaneRFB($("desktop-view"), `ws://${location.host}/api/desktop`, {
    wsProtocols: ["binary", "locklane." + token],
  });
  desktop = viewer;
  viewer.scaleViewport = true;
  viewer.addEventListener("connect", () => {
    $("desktop-note").textContent = "Открой вкладку Code. Копия проекта находится в /workspace.";
    viewer.focus();
  });
  viewer.addEventListener("disconnect", () => {
    desktop = null;
    box.hidden = true;
    $("desktop-view").replaceChildren();
    void refresh();
  }, { once: true });
  box.scrollIntoView({ block: "start" });
  showState();
});
$("desktop-close").addEventListener("click", () => desktop?.disconnect());

$("guard-check").addEventListener("click", (event) => perform(event.currentTarget, async () => {
  $("guard-note").textContent = "Проверяем системную политику…";
  try { await request("host-guard"); $("guard-note").textContent = "Система блокирует обычный Claude Desktop."; }
  catch (error) { $("guard-note").textContent = error.message; }
}));
