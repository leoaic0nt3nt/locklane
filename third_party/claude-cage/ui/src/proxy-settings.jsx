import { InlineSelect } from "./inline-select";
import React, { useEffect, useRef, useState } from "react";
import {
  Download,
  Plus,
  Search,
  RefreshCw,
  Check,
  Activity,
  Server,
  Trash2,
  Pencil,
  LoaderCircle,
  Square,
  CircleHelp,
  ArrowRight,
  X,
  Route,
} from "lucide-react";
import { api } from "./api";
import { SafetyMessage } from "./safety-message";
import { ProxyYAMLInput } from "./proxy-yaml-input";
import "./proxy.css";

const bytes = (v) => {
  const n = Math.max(0, Number(v) || 0);
  if (n < 1024) return `${n.toFixed(0)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
};
function usageLabel(raw) {
  const values = Object.fromEntries(
    (raw || "").split(";").map((v) => v.trim().split("=")),
  );
  const used = Number(values.upload || 0) + Number(values.download || 0);
  return [
    values.total ? `${bytes(used)} / ${bytes(values.total)}` : "",
    Number(values.expire) > 0
      ? `Срок действия ${new Date(Number(values.expire) * 1000).toLocaleDateString()}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
const emptyForm = {
  name: "",
  url: "",
  content: "",
  interval_hours: 24,
  host_download: false,
};
const emptyManual = {
  name: "",
  type: "socks5",
  server: "",
  port: "1080",
  username: "",
  password: "",
  sshAuth: "password",
  privateKey: "",
  passphrase: "",
  hostKey: "",
};
export function ProxySettings({ status, onApplied, onConfirm, onDirty, initializing = false }) {
  const [proxy, setProxy] = useState(null),
    [tab, setTab] = useState("nodes"),
    [search, setSearch] = useState(""),
    [source, setSource] = useState(""),
    [form, setForm] = useState(null),
    [mode, setMode] = useState("url"),
    [error, setError] = useState(""),
    [pending, setPending] = useState(""),
    [notice, setNotice] = useState(""),
    [delays, setDelays] = useState({}),
    [connections, setConnections] = useState({ connections: [] }),
    [logs, setLogs] = useState([]),
    [port, setPort] = useState("17896"),
    [rates, setRates] = useState({ up: 0, down: 0 });
  const [manual, setManual] = useState(emptyManual);
  const [routeDraft, setRouteDraft] = useState(null);
  const [hostRefresh, setHostRefresh] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const alive = useRef(true),
    loading = useRef(false),
    latest = useRef(null),
    measuring = useRef(false),
    portDirty = useRef(false);
  const reload = async () => {
    const value = await api("/proxy");
    if (alive.current) {
      setProxy(value);
      if (!portDirty.current) setPort(String(value.port));
    }
    return value;
  };
  useEffect(() => {
    alive.current = true;
    const tick = async () => {
      if (loading.current) return;
      loading.current = true;
      try {
        await reload();
      } catch (e) {
        if (alive.current) setError(e.message);
      } finally {
        loading.current = false;
      }
    };
    tick();
    const timer = setInterval(tick, 4000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (tab !== "connections" && tab !== "diagnostics") return;
    let cancelled = false;
    const tick = async () => {
      try {
        if (tab === "diagnostics") {
          const result = await api("/proxy/logs");
          if (!cancelled) setLogs(result.lines);
        } else {
          const result = await api("/proxy/connections"),
            now = Date.now();
          if (cancelled) return;
          if (latest.current) {
            const seconds = (now - latest.current.time) / 1000;
            if (seconds > 0)
              setRates({
                up: Math.max(
                  0,
                  (result.uploadTotal - latest.current.uploadTotal) / seconds,
                ),
                down: Math.max(
                  0,
                  (result.downloadTotal - latest.current.downloadTotal) /
                    seconds,
                ),
              });
          }
          latest.current = { ...result, time: now };
          setConnections(result);
        }
      } catch (e) {
        if (!cancelled) setError(e.message);
      }
    };
    tick();
    const timer = setInterval(tick, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      latest.current = null;
    };
  }, [tab]);
  const busy = Boolean(pending) || Boolean(status.job?.running);
  const mutate = async (action, input = {}) => {
    setError("");
    setNotice("");
    setPending(action);
    try {
      const job = await api(`/proxy/${action}`, input);
      let current;
      do {
        await new Promise((resolve) => setTimeout(resolve, 500));
        current = (await api("/status")).job;
        if (current.id !== job.id)
          throw new Error("Операция была заменена другими задачами, пожалуйста, посмотрите текущее состояние");
      } while (current.running);
      portDirty.current = false;
      const updated = await reload();
      await onApplied();
      if (current.error) throw new Error(current.error);
      if (alive.current) {
        setForm(null);
        setManual(emptyManual);
        if (action === "route" || action === "select") setRouteDraft(null);
        const importedSource =
          action === "import"
            ? updated.sources.at(-1)
            : action === "refresh"
              ? updated.sources.find((source) => source.id === input.id)
              : null;
        setNotice(
          importedSource
            ? `Импортировано ${importedSource.nodes.length} В этом случае мы должны быть готовы к этому. ${importedSource.skipped?.length || 0} Я не знаю.${importedSource.skipped?.length ? "• Ссылка на источник:" : ""}`
            : current.message || "Готово",
        );
        setDelays({});
      }
    } catch (e) {
      if (alive.current) setError(e.message);
    } finally {
      if (alive.current) setPending("");
    }
  };
  const applyRoute = async (nodeIDs) => {
    if (
      !proxy.active &&
      status.vm_running &&
      !(await onConfirm({
        title: "Включить встроенный прокси и перезапустить среду?",
        body: "Первое включение или изменение провайдерского порта требует перезагрузки, и текущий терминал заканчивается. После этого только переключение узлов сохраняет процесс терминала, но сетевое соединение будет восстановлено.",
        confirm: "Включить и запустить",
      }))
    )
      return;
    mutate("route", { node_ids: nodeIDs, port: Number(port) });
  };
  const measure = async (ids) => {
    if (measuring.current) return;
    measuring.current = true;
    setPending("delay");
    setError("");
    try {
      // A small worker pool bounds probes without changing the selected group.
      let index = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, ids.length) }, async () => {
          while (index < ids.length && alive.current) {
            const id = ids[index++];
            try {
              const result = await api("/proxy/delay", { node_id: id });
              if (alive.current)
                setDelays((old) => ({ ...old, [id]: `${result.delay} ms` }));
            } catch {
              if (alive.current)
                setDelays((old) => ({ ...old, [id]: "Сервер недоступен" }));
            }
          }
        }),
      );
    } finally {
      measuring.current = false;
      if (alive.current) setPending("");
    }
  };
  const submit = () => {
    let value = {
      id: form.id || "",
      name: form.name,
      url: form.url,
      content: form.content,
      interval_hours: form.interval_hours,
      host_download: form.host_download,
    };
    if (mode === "manual" && !form.id) {
      if (!manualValid) return;
      const node = {
        name: manual.name.trim(),
        type: manual.type,
        server: manual.server.trim(),
        port: Number(manual.port),
        username: manual.username.trim(),
      };
      if (manual.type === "ssh" && manual.sshAuth === "private-key") {
        node["private-key"] = manual.privateKey;
        if (manual.passphrase) node["private-key-passphrase"] = manual.passphrase;
      } else {
        node.password = manual.password;
      }
      if (manual.type === "ssh" && manual.hostKey.trim())
        node["host-key"] = manual.hostKey.split(/\r?\n/).map((key) => key.trim()).filter(Boolean);
      value = {
        ...form,
        name: form.name || node.name,
        url: "",
        content: JSON.stringify({ proxies: [node] }),
        interval_hours: 0,
      };
    }
    mutate(form.id ? "edit" : "import", value);
  };
  const savedRoute = proxy?.route?.length
    ? proxy.route
    : proxy?.selected
      ? [proxy.selected]
      : [""];
  const route = routeDraft ?? savedRoute;
  const routeChanged = JSON.stringify(route) !== JSON.stringify(savedRoute);
  const manualSSH = manual.type === "ssh";
  const manualValid = Boolean(
    manual.name.trim() && manual.server.trim() &&
    Number.isInteger(Number(manual.port)) && Number(manual.port) > 0 && Number(manual.port) <= 65535 &&
    (!manualSSH || manual.username.trim() &&
      (manual.sshAuth === "password" ? manual.password : manual.privateKey.includes("PRIVATE KEY"))),
  );
  useEffect(() => {
    onDirty?.(routeChanged || initializing && Boolean(form));
    return () => onDirty?.(false);
  }, [onDirty, routeChanged, initializing, Boolean(form)]);
  if (!proxy)
    return <div className="proxy-loading" role={error ? "alert" : "status"}>{error || "Читаем настройки прокси…"}</div>;
  const allNodes = proxy.sources.flatMap((s) =>
    s.nodes.map((n) => ({ ...n, source: s.name, sourceID: s.id })),
  );
  const selected = allNodes.find((n) => n.id === proxy.selected);
  const routeValid =
    route.every((id) => allNodes.some((n) => n.id === id)) &&
    new Set(route).size === route.length;
  const routeName = (id) => allNodes.find((n) => n.id === id)?.name || "Выбор";
  const updateHop = (index, id) =>
    setRouteDraft(route.map((current, i) => (i === index ? id : current)));
  const nodes = allNodes.filter(
    (n) =>
      (!source || n.sourceID === source) &&
      `${n.name} ${n.source} ${n.type}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <div className="proxy-manager">
      <div className="section-title">
        <div className="proxy-heading">
          <h3>{"Встроенный прокси"}</h3>
          <button
            type="button"
            className="icon-button proxy-help-toggle"
            aria-label={"Как настроить прокси"}
            title={helpOpen ? "Свернуть инструкцию" : "Открыть инструкцию"}
            aria-expanded={helpOpen}
            aria-controls="proxy-help"
            onClick={() => setHelpOpen((open) => !open)}
          >
            <CircleHelp size={17} aria-hidden="true" />
          </button>
        </div>
        <p>{"Выбери общий выходной сервер для программ в Cage. При необходимости добавь промежуточный сервер."}</p>
      </div>
      {helpOpen && (
        <section
          id="proxy-help"
          className="proxy-help"
          aria-labelledby="proxy-help-title"
        >
          <h4 id="proxy-help-title">{"Как настроить прокси"}</h4>
          <p className="proxy-help-intro">{"Cage запускает собственный движок прокси. Для подключения понадобится твоя подписка или параметры сервера."}</p>
          <ol className="proxy-help-steps">
            <li>
              <strong>{"Добавь свой прокси"}</strong>
              <p>{"Откройте \"подписка\"→ \"добавление источника\", заполните имя источника, а затем выберите один из способов:"}</p>
              <ul>
                <li>
                  <strong>{"Ссылка на подписку"}</strong>{" При первой настройке можно загрузить подписку через сеть компьютера. Для этого адрес подписки должен быть доступен с компьютера."}</li>
                <li>
                  <strong>{"Файл YAML"}</strong>{" Выбери файл Clash/Mihomo или вставь его содержимое. Затем нажми «Импортировать и проверить»."}</li>
                <li>
                  <strong>{"Сервер вручную"}</strong>{" Введи имя, адрес, порт и данные для входа. Поддерживаются HTTP CONNECT, SOCKS5 и SSH. Для SSH можно использовать пароль или закрытый ключ."}</li>
              </ul>
            </li>
            <li>
              <strong>{"Выбери и включи сервер"}</strong>
              <p>{"Открой «Серверы», выбери выходной сервер и нажми «Применить прокси». Можно собрать цепочку из серверов разных подписок."}</p>
            </li>
            <li>
              <strong>{"Проверь подключение"}</strong>
              <p>
                {initializing ? "Начни установку виртуальной машины и дождись проверки сети. " : "Запусти рабочую среду и дождись проверки сети. "}{"Измерение задержки проверяет доступность сервера. Браузер, терминал и редактор используют общий выбранный маршрут."}</p>
            </li>
          </ol>
          <div className="proxy-help-notes">
            <strong>{"Подписка или сервер не подключается?"}</strong>
            <p>{"Вставь ссылку на подписку Clash/Mihomo с описанием серверов. Адрес панели, отдельные ссылки, списки Base64 и YAML только со ссылками на удалённые списки здесь не импортируются."}</p>
            <p>{"Если ссылка недоступна с компьютера, загрузи локальный YAML. Если сервер не отвечает, выбери другой и проверь его выходной IP в диагностике."}</p>
          </div>
        </section>
      )}
      <div className="proxy-summary">
        <Server size={22} />
        <div>
          <strong>
            {selected ? `Выходной сервер · ${selected.name}` : "Сервер прокси не настроен"}
          </strong>
          {savedRoute.length > 1 && (
            <span className="proxy-current-route">{"Текущий маршрут"}{savedRoute.map(routeName).join(" → ")}
            </span>
          )}
          <span>
            {proxy.active
              ? proxy.running
                ? "Движок Cage запущен"
                : "Движок прокси не готов"
              : "Пожалуйста, выберите приложение после узлов, которое не может подключаться к сети, если оно не настроено"}{" "}{"• Независимые порты "}{proxy.port}
          </span>
        </div>
        <span className={`proxy-badge ${proxy.network_open ? "online" : ""}`}>
          {proxy.state_label}
        </span>
      </div>
      {proxy.active && status.location && (
        <p className="field-help">{"Недавние экспорты:"}{status.location.ip} · {status.location.country}{" "}
          {status.location.city}{"В связи с этим, он также отметил, что в ходе работы в офисе \"Республика Башкортостан\" было проведено проверку состояния работы с рабочим столом."}</p>
      )}
      {!proxy.core_available && (
        <div role="alert" className="error-message">{"Инсталляционный пакет отсутствует, поэтому необходимо перестроить или установить полную Cage-приложение."}</div>
      )}
      <p className="field-help">{"IPv4 TCP и DNS, которые допускаются только через узлы; открытая сеть UDP, IPv6, ICMP продолжают блокироваться."}</p>
      <div role="tablist" aria-label={"Управление прокси"} className="proxy-tabs">
        {[
          ["nodes", "Серверы"],
          ["sources", "Подписки"],
          ["connections", "Подключение"],
          ["diagnostics", "Диагностика"],
        ].map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "nodes" && (
        <>
          {allNodes.length > 0 && (
            <section
              className="proxy-route"
              aria-labelledby="proxy-route-title"
            >
              <div className="proxy-route-heading">
                <div>
                  <h4 id="proxy-route-title">{"Настройка подключения"}</h4>
                  <p>{"Подключись к одному серверу или добавь промежуточный."}</p>
                </div>
                <div
                  className="proxy-route-mode"
                  role="group"
                  aria-label={"Способ подключения"}
                >
                  <button
                    type="button"
                    aria-pressed={route.length === 1}
                    disabled={busy}
                    onClick={() => setRouteDraft([route.at(-1)])}
                  >{"Один сервер"}</button>
                  <button
                    type="button"
                    aria-pressed={route.length > 1}
                    disabled={busy}
                    onClick={() => {
                      if (route.length === 1) setRouteDraft(["", route[0]]);
                    }}
                  >{"Цепочка прокси"}</button>
                </div>
              </div>
              <ol className="proxy-route-hops">
                {route.map((id, index) => {
                  const final = index === route.length - 1;
                  const label = final
                    ? "Выходной сервер"
                    : `Промежуточный сервер${route.length > 2 ? ` ${index + 1}` : ""}`;
                  return (
                    <li
                      key={index}
                      className={`proxy-route-hop ${final ? "is-exit" : ""}`}
                    >
                      <span className="proxy-hop-number" aria-hidden="true">
                        {index + 1}
                      </span>
                      <div className="proxy-hop-control">
                        <label htmlFor={`proxy-hop-${index}`}>{label}</label>
                        <InlineSelect
                          id={`proxy-hop-${index}`}
                          aria-label={label}
                          value={id}
                          disabled={busy}
                          onValueChange={(next) => updateHop(index, next)}
                        >
                          <option value="" disabled>{"Выбрать"}{label}
                          </option>
                          {Boolean(id) &&
                            !allNodes.some((n) => n.id === id) && (
                              <option value={id} disabled>{"Удаление узлов, пожалуйста, переоборудуйте"}</option>
                            )}
                          {proxy.sources.map((src) => (
                            <optgroup key={src.id} label={src.name}>
                              {src.nodes.map((n) => (
                                <option
                                  key={n.id}
                                  value={n.id}
                                  disabled={route.some(
                                    (hop, i) => i !== index && hop === n.id,
                                  )}
                                >
                                  {n.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </InlineSelect>
                        {final && <small>{"Сайты увидят выходной IP этого сервера"}</small>}
                      </div>
                      {!final && (
                        <button
                          className="icon-button proxy-hop-remove"
                          type="button"
                          disabled={busy}
                          aria-label={`Удаление${label}`}
                          title={`Удаление${label}`}
                          onClick={() =>
                            setRouteDraft(route.filter((_, i) => i !== index))
                          }
                        >
                          <X size={15} />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ol>
              {route.length > 1 && route.length < allNodes.length && (
                <button
                  type="button"
                  className="proxy-route-add"
                  disabled={busy || route.length >= allNodes.length}
                  onClick={() =>
                    setRouteDraft([...route.slice(0, -1), "", route.at(-1)])
                  }
                >
                  <Plus size={14} />{"Добавить свертывание"}</button>
              )}
              <div className="proxy-route-preview" aria-label={"Ссылка на приложение"}>
                <Route size={16} aria-hidden="true" />
                <span>Cage</span>
                {route.map((id, index) => (
                  <React.Fragment key={index}>
                    <ArrowRight size={13} aria-hidden="true" />
                    <strong>{routeName(id)}</strong>
                  </React.Fragment>
                ))}
                <ArrowRight size={13} aria-hidden="true" />
                <span>{"Целевой сайт"}</span>
              </div>
              <div className="proxy-route-actions">
                <span aria-live="polite">
                  {routeChanged
                    ? "Есть неприменённые изменения"
                    : proxy.active
                      ? "Настройки применены"
                      : "Выбери выходной сервер и примени настройки"}
                </span>
                <div>
                  {routeDraft !== null && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRouteDraft(null)}
                    >{"Отменить изменения"}</button>
                  )}
                  <button
                    type="button"
                    className={routeChanged || !proxy.active ? "primary" : ""}
                    disabled={busy || !proxy.core_available || !routeValid}
                    onClick={() => applyRoute(route)}
                  >
                    {pending === "route" ? (
                      <LoaderCircle size={14} className="spin" />
                    ) : !routeChanged && proxy.active ? (
                      <RefreshCw size={14} />
                    ) : (
                      <Check size={14} />
                    )}
                    {routeChanged || !proxy.active ? "Применить прокси" : "Применить заново"}
                  </button>
                </div>
              </div>
              {proxy.route_error && (
                <p role="alert" className="proxy-source-error">
                  <SafetyMessage message={proxy.route_error} />
                </p>
              )}
              {error && (
                <div role="alert" className="error-message">
                  <SafetyMessage message={error} />
                </div>
              )}
            </section>
          )}
          {allNodes.length > 0 && (
            <div className="proxy-node-heading">
              <h4>{"Доступные серверы"}</h4>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setTab("sources");
                  setForm({ ...emptyForm });
                  setMode("url");
                }}
              >
                <Plus size={14} />{"Добавить источник"}</button>
            </div>
          )}
          <div className="proxy-toolbar">
            <label className="proxy-search">
              <Search size={15} />
              <input
                aria-label={"Поиск серверов"}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={"Поиск узлов, источников или протоколов"}
              />
            </label>
            <InlineSelect
              aria-label={"Источник серверов"}
              value={source}
              onValueChange={(next) => setSource(next)}
            >
              <option value="">{"Все источники"}</option>
              {proxy.sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </InlineSelect>
            <button
              disabled={busy || !proxy.running || !nodes.length}
              title={"Детекция HTTP-воротного задержки, которая обычно не включает в себя расходы на застройку, не означает, что веб-страницы начинают тратить время."}
              onClick={() => measure(nodes.map((n) => n.id))}
            >
              <Activity size={14} />{"Проверить задержку"}</button>
          </div>
          {!allNodes.length ? (
            <div className="proxy-empty">
              <Download size={26} />
              <strong>{"Добавление первого источника узлов"}</strong>
              <p>{"Поддерживает Clash/Mihomo YAML подписки, локальные настройки или ручные узлы."}</p>
              <button
                onClick={() => {
                  setTab("sources");
                  setForm({ ...emptyForm });
                  setMode("url");
                }}
              >
                <Plus size={15} />{"Добавить источник"}</button>
            </div>
          ) : (
            <div className="proxy-node-list">
              {nodes.map((n) => (
                <div
                  className={`proxy-node ${n.id === route.at(-1) ? "selected" : ""}`}
                  key={n.id}
                >
                  <button
                    className="proxy-node-choice"
                    disabled={
                      busy ||
                      !proxy.core_available ||
                      route.slice(0, -1).includes(n.id)
                    }
                    title={
                      route.slice(0, -1).includes(n.id)
                        ? "Этот узел использовался в качестве переключения."
                        : "Сервер выбран. Нажми «Применить прокси», чтобы подключиться"
                    }
                    onClick={() => updateHop(route.length - 1, n.id)}
                    aria-pressed={n.id === route.at(-1)}
                    aria-label={`Выбрать сервер ${n.name}`}
                  >
                    <span className="proxy-radio">
                      {n.id === route.at(-1) && <Check size={12} />}
                    </span>
                    <span>
                      <strong>{n.name}</strong>
                      <small>
                        {n.source} · {n.type.toUpperCase()}
                      </small>
                    </span>
                  </button>
                  {savedRoute.includes(n.id) && (
                    <span className="proxy-node-role">
                      {n.id === proxy.selected ? "Текущий выходной сервер" : "Текущий промежуточный сервер"}
                    </span>
                  )}
                  <span className="proxy-delay">
                    {delays[n.id] || "Неизмеримая скорость"}
                  </span>
                  <button
                    aria-label={`Проверить задержку ${n.name}`}
                    title={"HTTP-обратная задержка, обнаруженная на этом узле, к www.gstatic.com, обычно не включает в себя расходов на подключение, и не означает времени, которое требуется для начала работы веб-страницы."}
                    disabled={busy || !proxy.running}
                    onClick={() => measure([n.id])}
                  >
                    <Activity size={14} />
                  </button>
                </div>
              ))}
              {!nodes.length && (
                <p className="field-help">{"Не существует ни одного узла, который соответствует поисковым условиям."}</p>
              )}
            </div>
          )}
        </>
      )}
      {tab === "sources" && (
        <>
          <label className="check-line">
            <input
              type="checkbox"
              checked={hostRefresh}
              onChange={(e) => setHostRefresh(e.target.checked)}
            />{"Скачать в сети хозяина при обновлении подписки вручную"}</label>
          <p className="field-help">{"Для автообновления подписок используется текущий прокси."}</p>
          <div className="proxy-toolbar">
            <span>
              {proxy.sources.length}{" Источник: "}{allNodes.length}{" Ноты"}</span>
            <button
              disabled={busy}
              onClick={() => {
                setForm({ ...emptyForm });
                setMode("url");
              }}
            >
              <Plus size={14} />{"Добавить источник"}</button>
          </div>
          {proxy.sources.map((s) => (
            <div className="proxy-source" key={s.id}>
              <div>
                <strong>{s.name}</strong>
                <small>
                  {s.remote ? s.host : "Импорт из файла"} · {s.nodes.length}{" Ноты ·"}{" "}
                  {s.interval_hours && s.remote
                    ? `Каждый ${s.interval_hours} Часовое обновление`
                    : "Обновить вручную"}
                </small>
                <small>{"Обновлено "}{new Date(s.updated_at).toLocaleString()}
                  {usageLabel(s.usage) && ` · ${usageLabel(s.usage)}`}
                </small>
                {s.error && (
                  <span className="proxy-source-error">{s.error}</span>
                )}
                {s.skipped?.length > 0 && (
                  <details className="proxy-source-skipped">
                    <summary>{"Импортировано "}{s.nodes.length}{" В этом случае мы должны быть готовы к этому. "}{s.skipped.length}{" Смотрите, почему."}</summary>
                    <ul>
                      {s.skipped.map((issue) => (
                        <li key={issue.index}>{"Второй "}{issue.index}{" Ноты"}{issue.name && `「${issue.name}」`}
                          {issue.type && `（${issue.type}）`}：{issue.reason}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
              <div className="proxy-source-actions">
                {s.remote && (
                  <button
                    disabled={busy}
                    aria-label={`Обновление ${s.name}`}
                    onClick={() =>
                      mutate("refresh", {
                        id: s.id,
                        host_download: hostRefresh,
                      })
                    }
                  >
                    <RefreshCw size={14} />
                  </button>
                )}
                <button
                  disabled={busy}
                  aria-label={`Редакция ${s.name}`}
                  onClick={() => {
                    setForm({
                      ...emptyForm,
                      id: s.id,
                      name: s.name,
                      interval_hours: s.interval_hours,
                      remote: s.remote,
                    });
                    setMode("url");
                  }}
                >
                  <Pencil size={14} />
                </button>
                <button
                  disabled={busy}
                  aria-label={`Удаление ${s.name}`}
                  onClick={async () => {
                    if (
                      await onConfirm({
                        title: `Удаление источника${s.name}”？`,
                        body: s.nodes.some((n) => n.id === proxy.selected)
                          ? "Текущие узлы поступают из этого источника. После их удаления Cage остается отключенным, пока вы не выберете другие узлы."
                          : "Удаление этого источника и его узлов, не затрагивающие документы местных проектов.",
                        confirm: "Удалить источник",
                      })
                    )
                      mutate("delete", { id: s.id });
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
          {form && (
            <div className="proxy-import">
              <h4>{form.id ? "Изменить источник" : "Добавить источник серверов"}</h4>
              {!form.id && (
                <div className="proxy-tabs">
                  {[
                    ["url", "Ссылка на подписку"],
                    ["file", "Файл YAML"],
                    ["manual", "Сервер вручную"],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      className={mode === id ? "selected" : ""}
                      onClick={() => {
                        setMode(id);
                        setForm((old) => ({ ...old, content: "", url: "" }));
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <label>{"Название источника"}<input
                  value={form.name}
                  maxLength={100}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={"Например, основной прокси"}
                />
              </label>
              {mode === "url" && (!form.id || form.remote) && (
                <>
                  <label>
                    {form.id ? "Ссылка на новое подписку (остановить)" : "Ссылка на подписку"}
                    <input
                      value={form.url}
                      type="url"
                      autoComplete="off"
                      onChange={(e) =>
                        setForm({ ...form, url: e.target.value })
                      }
                      placeholder="https://…"
                    />
                  </label>
                  <label>{"Интервал автообновления"}<InlineSelect
                      aria-label={"Интервал автообновления"}
                      value={form.interval_hours}
                      onValueChange={(next) =>
                        setForm({
                          ...form,
                          interval_hours: Number(next),
                        })
                      }
                    >
                      {[
                        [0, "Только вручную"],
                        [1, "Каждый час"],
                        [6, "Каждые 6 часов"],
                        [24, "Каждый день"],
                        [168, "Каждую неделю"],
                      ].map(([v, label]) => (
                        <option value={v} key={v}>
                          {label}
                        </option>
                      ))}
                    </InlineSelect>
                  </label>
                  {!form.id && (
                    <label className="check-line">
                      <input
                        type="checkbox"
                        checked={form.host_download}
                        onChange={(e) =>
                          setForm({ ...form, host_download: e.target.checked })
                        }
                      />{"Загрузить подписку через сеть компьютера"}</label>
                  )}
                  <p className="field-help">{"По умолчанию загрузка текущей конфигурации. В первый раз, когда нет доступных узлов, можно выбрать хозяин, чтобы загрузить или ввозить локальные файлы; неудача не будет автоматически меняться с другими путями."}</p>
                </>
              )}
              {mode === "file" && !form.id && (
                <ProxyYAMLInput
                  content={form.content}
                  disabled={busy}
                  onReadingChange={setReadingFile}
                  onContentChange={(content) =>
                    setForm((old) => ({ ...old, content }))
                  }
                  onFileRead={(value, content) =>
                    setForm((old) => ({
                      ...old,
                      content,
                      name:
                        old.name ||
                        value.name.replace(/\.[^.]+$/, "").slice(0, 100),
                      interval_hours: 0,
                    }))
                  }
                />
              )}
              {mode === "manual" && !form.id && (
                <>
                  <div className="field-row">
                    <label>{"Название сервера"}<input
                        value={manual.name}
                        onChange={(e) =>
                          setManual({ ...manual, name: e.target.value })
                        }
                      />
                    </label>
                    <label>{"Протокол"}<InlineSelect
                        inline
                        aria-label={"Протокол"}
                        value={manual.type}
                        onValueChange={(next) =>
                          setManual({
                            ...manual,
                            type: next,
                            port: manual.port === (manualSSH ? "22" : "1080")
                              ? next === "ssh" ? "22" : "1080"
                              : manual.port,
                          })
                        }
                      >
                        <option value="socks5">SOCKS5</option>
                        <option value="http">HTTP CONNECT</option>
                        <option value="ssh">SSH</option>
                      </InlineSelect>
                    </label>
                  </div>
                  <div className="field-row">
                    <label>{"Сервер"}<input
                        value={manual.server}
                        onChange={(e) =>
                          setManual({ ...manual, server: e.target.value })
                        }
                        placeholder={"Домен или IP"}
                      />
                    </label>
                    <label>{"Порт"}<input
                        type="number"
                        min="1"
                        max="65535"
                        value={manual.port}
                        onChange={(e) =>
                          setManual({ ...manual, port: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  {manualSSH && (
                    <label>{"Способ аутентификации"}<InlineSelect
                        inline
                        aria-label={"Способ аутентификации"}
                        value={manual.sshAuth}
                        onValueChange={(next) => setManual({
                          ...manual, sshAuth: next,
                          ...(next !== manual.sshAuth ? { password: "", privateKey: "", passphrase: "" } : {}),
                        })}
                      >
                        <option value="password">{"Коды"}</option>
                        <option value="private-key">{"Закрытый ключ"}</option>
                      </InlineSelect>
                    </label>
                  )}
                  <div className="field-row">
                    <label>
                      {manualSSH ? "Имя пользователя" : "Имя пользователя"}
                      <input
                        value={manual.username}
                        autoComplete="off"
                        onChange={(e) =>
                          setManual({ ...manual, username: e.target.value })
                        }
                      />
                    </label>
                    {(!manualSSH || manual.sshAuth === "password") && <label>
                      {manualSSH ? "Пароль" : "Коды"}
                      <input
                        type="password"
                        value={manual.password}
                        autoComplete="new-password"
                        onChange={(e) =>
                          setManual({ ...manual, password: e.target.value })
                        }
                      />
                    </label>}
                  </div>
                  {manualSSH && <>
                    {manual.sshAuth === "private-key" && <>
                      <label>{"Содержание частного ключа (необходимо)"}<textarea
                          aria-label={"Содержание частного ключа (необходимо)"}
                          value={manual.privateKey}
                          rows={7}
                          spellCheck={false}
                          autoComplete="off"
                          autoCapitalize="none"
                          onChange={(e) => setManual({ ...manual, privateKey: e.target.value })}
                          placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                        />
                      </label>
                      <p className="field-help">{"Записывается весь контент PEM / OpenSSH в частном ключе и не поддерживается заполнение путей для локальных файлов."}</p>
                      <label>{"Оригинальное название:"}<input
                          type="password"
                          value={manual.passphrase}
                          autoComplete="new-password"
                          onChange={(e) => setManual({ ...manual, passphrase: e.target.value })}
                        />
                      </label>
                    </>}
                    <label>{"Серверный ключ (выборный, рекомендуется заполнить)"}<textarea
                        aria-label={"Серверный ключ (выборный, рекомендуется заполнить)"}
                        value={manual.hostKey}
                        rows={2}
                        spellCheck={false}
                        autoCapitalize="none"
                        onChange={(e) => setManual({ ...manual, hostKey: e.target.value })}
                        placeholder="ssh-ed25519 AAAA…"
                      />
                    </label>
                    <p className="field-help">{"Заполните надежный серверный ключ для проверки личности сервера, по строке; не проверяйте имя сервера в пустую минуту."}</p>
                  </>}
                </>
              )}
              <div className="proxy-form-actions">
                <button disabled={busy} onClick={() => { setForm(null); setManual(emptyManual); }}>{"Отмена"}</button>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    readingFile ||
                    (!form.id &&
                      (mode === "url"
                        ? !form.url || !form.name
                        : mode === "file"
                          ? !form.content.trim() || !form.name
                          : !manualValid))
                  }
                  onClick={submit}
                >
                  {form.id ? "Сохранить источник" : "Импортировать и проверить"}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {tab === "connections" && (
        <>
          <div className="proxy-metrics">
            <span>{"Отправлено "}<strong>{bytes(rates.up)}/s</strong>
              <small>{"Всего "}{bytes(connections.uploadTotal)}</small>
            </span>
            <span>{"Загрузить "}<strong>{bytes(rates.down)}/s</strong>
              <small>{"Всего "}{bytes(connections.downloadTotal)}</small>
            </span>
          </div>
          <p className="field-help">{"Показывает текущие связи и потоки ядра, включая запросы Cage для собственного обнаружения; после возобновления работы ядра переставляет накопительное значение."}</p>
          <div className="proxy-node-list">
            {connections.connections.map((c) => (
              <div className="proxy-connection" key={c.id}>
                <span>
                  {c.host}:{c.port}
                  <small>{c.network}</small>
                </span>
                <small>
                  ↑ {bytes(c.upload)} · ↓ {bytes(c.download)}
                </small>
              </div>
            ))}
            {!connections.connections.length && (
              <p className="proxy-empty">{"Активных подключений нет"}</p>
            )}
          </div>
        </>
      )}
      {tab === "diagnostics" && (
        <>
          <p className="field-help">{"Включение в ядро "}{proxy.version || "Остановлен"}{"Сюда приведены краткие сведения о состоянии Cage; основные первоначальные журналы, содержащие риски с удостоверениями, не публикуются на странице."}</p>
          <div className="proxy-diagnostics" role="log">
            {logs.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
          <label>{"Порт прокси"}<input
              type="number"
              min="1024"
              max="65535"
              value={port}
              onChange={(e) => {
                portDirty.current = true;
                setPort(e.target.value);
              }}
            />
          </label>
          <div className="proxy-toolbar">
            <button
              disabled={busy || !selected}
              onClick={async () => {
                if (
                  Number(port) !== proxy.port &&
                  status.vm_running &&
                  !(await onConfirm({
                    title: "Изменить порт прокси и перезапустить среду?",
                    body: "В связи с изменением портов необходимо перезагрузить окружающую среду, и текущий терминал закончится.",
                    confirm: "Замена и возобновление",
                  }))
                )
                  return;
                mutate("restart", { port: Number(port) });
              }}
            >
              <RefreshCw size={14} />{"Порт-приложение и перезагрузка ядра"}</button>
            <button
              disabled={busy || !proxy.running}
              onClick={() => mutate("stop")}
            >
              <Square size={14} />{"Остановить прокси"}</button>
          </div>
          <p className="field-help">{"Cage не устанавливает системных агентов или хостинговых TUN. TUN, которые могут повлиять на сердечные выходы, все равно требуют сочетания с фактическим маршрутизатором проверки."}</p>
        </>
      )}
      {pending && (
        <p className="proxy-progress" role="status">
          <LoaderCircle size={14} className="spin" />
          {pending === "delay"
            ? "Проверяем задержку серверов…"
            : status.job?.message || "Я работаю над..."}
        </p>
      )}
      {error && !(tab === "nodes" && allNodes.length > 0) && (
        <div role="alert" className="error-message">
          <SafetyMessage message={error} />
        </div>
      )}
      {notice && (
        <p role="status" className="proxy-notice">
          <Check size={14} />
          {notice}
        </p>
      )}
    </div>
  );
}
