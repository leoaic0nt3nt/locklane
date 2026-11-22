import { MobilePairSettings } from "./mobile-pair-settings";
import { ArchivedSessions } from "./cli-sessions";
import { Smartphone } from "lucide-react";
import { PasswordVaultSettings } from "./password-vault";
import { KeyRound } from "lucide-react";
import { InlineSelect } from "./inline-select";
import { clientKeyboard, isRemoteClient, saveClientKeyboard } from "./client-context.mjs";
import { shortcut, usesControl } from "./platform.mjs";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Globe2,
  Clock3,
  FolderOpen,
  Check,
  LoaderCircle,
  RotateCcw,
  ArrowLeft,
  Settings,
  Palette,
  UserRound,
  Archive,
  Info,
} from "lucide-react";
import { api } from "./api";
import "./settings.css";
import { SafetyMessage } from "./safety-message";
import { AppearanceSettings } from "./appearance-settings";
import { ProxySettings } from "./proxy-settings";
import { ExitPolicyFields } from "./exit-policy";
import { canonicalExitPolicy } from "./safety-state.mjs";
import { EnvironmentVersions } from "./environment-versions";
import { EnvironmentStorage } from "./environment-storage";
import { EnvironmentCache } from "./environment-cache";
import { ResourceSettings } from "./resources";
import { DiagnosticSettings } from "./diagnostics.jsx";
import { MacOSLogin } from "./macos-login";
import { ScreenSharingChecks } from "./macos-screen-sharing";
import { AccountSettings } from "./account";
import { AboutSettings } from "./about-settings";
const sections = [
  ["account", "Аккаунт", UserRound],
  ["vault", "Коробка с паролями", KeyRound],
  ["archived-sessions", "Зарегистрировано заседание", Archive],
  ["keyboard", "Общие", Settings],
  ["appearance", "Оформление", Palette],
  ["mobile", "Дистанционная связь", Smartphone],
  ["network", "Сеть и агенты", Globe2],
  ["region", "Временные зоны и языки", Clock3],
  ["project", "Экология и восстановление", RotateCcw],
  ["about", "Что это такое?", Info],
];
export function SettingsPanel({
  current,
  status,
  onClose,
  onSaved,
  onConfirm,
  initialSection = "keyboard",
}) {
  const [localKeyboard, setLocalKeyboard] = useState(() => clientKeyboard(current.keyboard));
  const [accountDirty, setAccountDirty] = useState(false);
  const [proxyDirty, setProxyDirty] = useState(false);
  const [resourceDirty, setResourceDirty] = useState(false);
  const [draft, setDraft] = useState({ ...current }),
    [section, setSection] = useState(initialSection),
    [probe, setProbe] = useState(null),
    [probing, setProbing] = useState(false),
    [probeFailed, setProbeFailed] = useState(false),
    [error, setError] = useState(""),
    [jobId, setJobId] = useState(""),
    [submitting, setSubmitting] = useState(false);
  const changed =
    JSON.stringify({
      ...draft,
      browser_home_url: undefined,
      exit_policy: canonicalExitPolicy(draft.exit_policy),
    }) !==
    JSON.stringify({
      ...current,
      browser_home_url: undefined,
      exit_policy: canonicalExitPolicy(current.exit_policy),
    });
  const environmentChanged = [
    "dns_url",
    "timezone",
    "locale",
    "browser_language",
    "auto_timezone",
    "auto_language",
    "exit_policy",
  ].some((k) =>
    k === "exit_policy"
      ? JSON.stringify(canonicalExitPolicy(draft[k])) !==
        JSON.stringify(canonicalExitPolicy(current[k]))
      : draft[k] !== current[k],
  );
  const busy =
    Boolean(status.job?.running) || Boolean(status.storage_recovery?.required) || probing || submitting || Boolean(jobId);
  // Project folders of the other guest systems are always read directly.
  const linuxGuest = !/^(windows|macos)/.test(status.guest_system || "");
  const update = (key, value) => {
    setDraft((p) => ({ ...p, [key]: value }));
    if (["dns_url"].includes(key)) setProbe(null);
    setError("");
  };
  const close = async () => {
    if (submitting) return;
    if (status.job?.running && jobId) {
      onClose();
      return;
    }
    if (
      (!changed && !accountDirty && !proxyDirty && !resourceDirty) ||
      (await onConfirm({
        title: "Оставьте изменение, которое не сохранилось?",
        body: "Современная среда не изменится. После закрытия изменения в этом формате будут удалены.",
        confirm: "Оставьте изменения",
      }))
    )
      onClose();
  };
  useEffect(() => {
    if (jobId && status.job?.id === jobId && !status.job.running) {
      setJobId("");
      if (status.job.error || status.job.canceled) {
        if (status.job.settings_saved) onSaved();
        setError(status.job.error || status.job.message);
      } else {
        onSaved();
        if (!proxyDirty) onClose();
      }
    }
  }, [status.job, jobId]);
  const check = async () => {
    setProbing(true);
    setProbeFailed(false);
    setError("");
    try {
      const result = await api("/settings/probe", draft);
      setProbe(result);
      if (draft.auto_timezone)
        setDraft((previous) => ({ ...previous, timezone: result.timezone }));
      if (draft.auto_language && result.suggested_locale)
        setDraft((previous) => ({
          ...previous,
          locale: result.suggested_locale,
          browser_language: result.suggested_browser_language,
        }));
    } catch (e) {
      setError(e.message);
      setProbeFailed(true);
    } finally {
      setProbing(false);
    }
  };
  const save = async () => {
    if (busy) return;
    if (
      environmentChanged &&
      status.vm_running &&
      !(await onConfirm({
        title: "Приложения для настройки и перезагрузки среды?",
        body: "Пожалуйста, сохраните файлы в редакторе. Текущая сеанс терминала закончится, а страницы и состояние входа в браузер будут сохранены.",
        confirm: "Сохранить и запустить",
      }))
    )
      return;
    setError("");
    setSubmitting(true);
    try {
      const payload = { ...draft };
      delete payload.browser_home_url;
      const result = await api("/settings", payload);
      setJobId(result.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  };
  const zones = useMemo(
    () => [
      ...new Set([
        "Etc/UTC",
        current.timezone,
        ...(Intl.supportedValuesOf?.("timeZone") || []),
      ]),
    ],
    [],
  );
  const contentRef = useRef();
  useEffect(() => {
    contentRef.current?.scrollTo(0, 0);
  }, [section]);
  const currentLoc = probe || status.location;
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const previous = document.activeElement;
    document.getElementById("settings-back")?.focus();
    const dismiss = (event) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (event.type === "cage-close-modal" || event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      }
    };
    document.addEventListener("keydown", dismiss);
    document.addEventListener("cage-close-modal", dismiss);
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("cage-close-modal", dismiss);
      previous?.focus?.();
    };
  }, []);
  return (
    <section className="settings-page" aria-label={"Настройки"}>
      <aside className="settings-sidebar">
        <button
          id="settings-back"
          className="back-to-workspace"
          onClick={close}
        >
          <ArrowLeft size={17} />{"Возвращение к работе"}</button>
        <h2>{"Настройки"}</h2>
        <nav aria-label={"Настройка группировки"}>
          {sections.map(([id, label, Icon]) => (
            <button
              key={id}
              className={section === id ? "selected" : ""}
              aria-current={section === id ? "page" : undefined}
              onClick={async () => {
                if (id !== section && accountDirty && !(await onConfirm({ title: "Оставьте изменение, которое не сохранилось?", body: "Сохранившиеся данные и пароли остаются неизменными.", confirm: "Оставьте изменения" }))) return;
                if (id !== section && proxyDirty && !(await onConfirm({ title: "Что делать, если вы отказываетесь от изменений, которые не были применены?", body: "Текущий агент по-прежнему работает по используемой ссылке.", confirm: "Оставьте изменения" }))) return;
                setSection(id);
              }}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
        </nav>
      </aside>
      <div className="settings-main">
        <div className={section === "archived-sessions" ? "settings-content settings-content--archives" : section === "mobile" ? "settings-content settings-content--remote" : "settings-content"} ref={contentRef}>
          {section === "appearance" && <AppearanceSettings />}
          {section === "about" && <AboutSettings />}
          {section === "archived-sessions" && <ArchivedSessions ready={status.ready && !busy} />}
          {section === "vault" && <PasswordVaultSettings onConfirm={onConfirm} onDirty={setAccountDirty} />}
          {section === "account" && <AccountSettings busy={busy} onDirty={setAccountDirty} />}
          <fieldset className="settings-fields" disabled={busy && !(section === "project" && status.storage_recovery?.required)}>
            {section === "mobile" && (isRemoteClient()
              ? <section className="section-title"><h3>{"Подключить этот компьютер"}</h3><p>{"Пожалуйста, перейдите в родную среду компьютера, воспроизведите или управляйте паролем телефона."}</p></section>
              : <MobilePairSettings relay={draft.mobile_relay ?? ""} savedRelay={current.mobile_relay ?? ""} onChange={value => update("mobile_relay",value)} onConfirm={onConfirm} />)}
            {section === "network" && (
              <>
                <ProxySettings
                  onDirty={setProxyDirty}
                  status={status}
                  onConfirm={onConfirm}
                  onApplied={async () => {
                    setProbe(null);
                    const applied = await api("/settings");
                    if (JSON.stringify(canonicalExitPolicy(applied.exit_policy)) !==
                        JSON.stringify(canonicalExitPolicy(current.exit_policy))) {
                      setDraft(previous => ({ ...previous, exit_policy: applied.exit_policy }));
                    }
                    await onSaved();
                  }}
                />
                <label>{"Зашифрованное DNS"}<input
                    value={draft.dns_url}
                    onChange={(e) => update("dns_url", e.target.value)}
                    spellCheck="false"
                  />
                </label>
                <div className="probe-line">
                  <button disabled={busy} onClick={check}>
                    {probing ? (
                      <LoaderCircle size={15} className="spin" />
                    ) : (
                      <Globe2 size={15} />
                    )}{"Проверка экспорта"}</button>
                  <span>{"Спросить IP и местоположение через текущий узел"}</span>
                </div>
                {currentLoc && (
                  <div className={`location-result ${probe ? "fresh" : ""}`}>
                    <span className="result-icon">
                      <Globe2 size={19} />
                    </span>
                    <div>
                      <strong>
                        {currentLoc.country} · {currentLoc.city}
                      </strong>
                      <code>{currentLoc.ip}</code>
                      <small>
                        {currentLoc.timezone} ·{" "}
                        {new Date(currentLoc.checked_at).toLocaleTimeString(
                          "zh-CN",
                          { hour: "2-digit", minute: "2-digit" },
                        )}{" "}
                        {probe ? "Проверка принятия" : "Текущая среда - Недавние исследования"}
                      </small>
                    </div>
                    {probe && <Check size={18} />}
                  </div>
                )}
                <p className="footnote">{"В случае отсутствия агента, Cage прекращает связь с внешней сетью."}</p>
                <section className="network-exit-policy" aria-label={"Правила выходного IP"}>
                  <ExitPolicyFields
                    value={draft.exit_policy}
                    onChange={(value) => update("exit_policy", value)}
                    observation={probe}
                    onProbe={check}
                    busy={busy}
                    probing={probing}
                  />
                </section>
              </>
            )}
            {section === "region" && (
              <>
                <div className="section-title">
                  <h3>{"Временные зоны и языки"}</h3>
                  <p>{"Эти настройки работают на системах, CLI и браузерах в Cage."}</p>
                </div>
                {!draft.auto_timezone && !draft.auto_language && (
                  <p className="field-help">{"Временные зоны и языки будут использовать следующие ручные выборы. Все экспорта должны быть запрошены в стране или регионе, подтверждая, что они не принадлежат к материковой части Китая; и статические IP и неограниченные регионы не могут пропустить этот контроль."}</p>
                )}
                <label className="toggle-row">
                  <span>
                    <strong>{"Следуйте за экспортируемым IP"}</strong>
                    <small>{"Возобновление запросов при запуске или настройке приложения, не означает, что задания, которые работают, будут перезагружаться в тупике."}</small>
                  </span>
                  <input
                    role="switch"
                    type="checkbox"
                    checked={draft.auto_timezone}
                    onChange={(e) => update("auto_timezone", e.target.checked)}
                  />
                </label>
                <label>
                  {draft.auto_timezone ? "Временные зоны" : "Система часовой зоны"}
                  <InlineSelect editable
                    aria-label={draft.auto_timezone ? "Временные зоны" : "Система часовой зоны"}
                    value={draft.timezone}
                    disabled={draft.auto_timezone}
                    onValueChange={(next) => update("timezone", next)}
                  >
                    {zones.map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </InlineSelect>
                </label>
                {draft.auto_timezone && (
                  <div className="inline-info">
                    <Clock3 size={16} />
                    <span>
                      {probe
                        ? `Рекомендуемая зона экспорта:${probe.timezone}Считается, что это не так.`
                        : "Сохранить местоположение запроса через агента при сохранении; провал запроса сохранит первоначальное назначение."}
                    </span>
                    <button
                      className="text-button"
                      onClick={check}
                      disabled={busy}
                    >{"И теперь проверяем"}</button>
                  </div>
                )}
                <label className="toggle-row">
                  <span>
                    <strong>{"Следуйте языковым рекомендациям стран-экспортеров"}</strong>
                    <small>{"Обновление при запуска или настройке приложения. В многоязычных регионах используются встроенные дефолты; при отсутствии рекомендаций сохранение выбранного языка."}</small>
                  </span>
                  <input
                    role="switch"
                    type="checkbox"
                    checked={Boolean(draft.auto_language)}
                    onChange={(e) => update("auto_language", e.target.checked)}
                  />
                </label>
                {draft.auto_language && (
                  <div className="inline-info">
                    <Globe2 size={16} />
                    <span>
                      {currentLoc?.suggested_locale
                        ? `Региональные рекомендации:${currentLoc.suggested_locale} / ${currentLoc.suggested_browser_language}`
                        : "После проверки экспорта можно получить региональные рекомендации, а также отключить автоматический и ручной выбор."}
                    </span>
                    <button
                      className="text-button"
                      onClick={check}
                      disabled={busy}
                    >{"И теперь проверяем"}</button>
                  </div>
                )}
                <label>{"Системный язык"}<InlineSelect
                    aria-label={"Системный язык"}
                    value={draft.locale}
                    disabled={draft.auto_language}
                    onValueChange={(next) => update("locale", next)}
                  >
                    {[
                      ["en_US.UTF-8", "English (United States)"],
                      ["zh_CN.UTF-8", "Китайский (упрощённый)"],
                      ["zh_TW.UTF-8", "Китайский язык"],
                      ["ja_JP.UTF-8", "Японский язык"],
                      ["de_DE.UTF-8", "Deutsch"],
                      ["fr_FR.UTF-8", "Français"],
                    ].map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                    {![
                      "en_US.UTF-8",
                      "zh_CN.UTF-8",
                      "zh_TW.UTF-8",
                      "ja_JP.UTF-8",
                      "de_DE.UTF-8",
                      "fr_FR.UTF-8",
                    ].includes(draft.locale) && (
                      <option value={draft.locale}>{draft.locale}</option>
                    )}
                  </InlineSelect>
                </label>
                <label>{"Выбранный язык сайта"}<InlineSelect
                    aria-label={"Выбранный язык сайта"}
                    value={draft.browser_language}
                    disabled={draft.auto_language}
                    onValueChange={(next) => update("browser_language", next)}
                  >
                    {[
                      ["en-US", "English (United States)"],
                      ["zh-CN", "Китайский (упрощённый)"],
                      ["zh-TW", "Китайский язык"],
                      ["ja-JP", "Японский язык"],
                      ["de-DE", "Deutsch"],
                      ["fr-FR", "Français"],
                    ].map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                    {![
                      "en-US",
                      "zh-CN",
                      "zh-TW",
                      "ja-JP",
                      "de-DE",
                      "fr-FR",
                    ].includes(draft.browser_language) && (
                      <option value={draft.browser_language}>
                        {draft.browser_language}
                      </option>
                    )}
                  </InlineSelect>
                </label>
                <p className="footnote">{"Сайты по-прежнему могут выбирать язык по своим правилам."}</p>
              </>
            )}
            {section === "keyboard" && (
              <>
                <div className="section-title">
                  <h3>{"Общие"}</h3>
                  <p>{"Ключевые привычки и повседневная работа рабочей столы."}</p>
                </div>
                <label>{"Время показывает формат"}<InlineSelect inline
                    aria-label={"Время показывает формат"}
                    value={draft.clock_12_hour ? "12" : "24"}
                    onValueChange={(next) => update("clock_12_hour", next === "12")}
                  >
                    <option value="24">{"24-часовая система"}</option>
                    <option value="12">{"12 часов AM/PM)"}</option>
                  </InlineSelect>
                </label>
                <p className="field-help">{"По умолчанию используется 24-часовая система. После сохранения обновляется рабочий стол нижний час, без необходимости перезагрузки окружающей среды; 12-часовая система использует AM/PM между утренним и днем."}</p>
                <label>{"Клод запускает команду терминала"}<input
                    value={draft.claude_terminal_command ?? "claude"}
                    onChange={(e) => update("claude_terminal_command", e.target.value)}
                    placeholder="claude"
                    maxLength={4096}
                    spellCheck="false"
                    autoComplete="off"
                  />
                </label>
                <p className="field-help">{"После того, как вы выбрали клауде-терминал, выполните этот приказ в выбранном проекте, например, клауде -continue. Оставьте клауде в пустоте; после сохранения, используйте только новообразованный Claude-терминал, который может использоваться только после выхода из клауда."}</p>
                {typeof current.balanced_display === "boolean" && <label className="toggle-row">
                  <span>
                    <strong>{"Приоритеты"}</strong>
                    <small>{"Уменьшение четкости браузера и Claude Desktop, а также уменьшение динамичности Claude Desktop."}</small>
                  </span>
                  <input type="checkbox" role="switch" checked={draft.balanced_display}
                    onChange={(event) => update("balanced_display", event.target.checked)} />
                </label>}
                {typeof current.project_file_cache === "boolean" && linuxGuest && <label className="toggle-row">
                  <span>
                    <strong>{"Кашевое хранение проектов"}</strong>
                    <small>{"Уменьшить переход и переход к настоящему устройству при чтении файлов проекта. Изменения, внесенные на настоящей системе, могут быть видны в окружении не позднее 20 секунд, а также могут быть синхронизированы сразу после обновления папки файлов проекта в пункте назначения проекта."}</small>
                  </span>
                  <input type="checkbox" role="switch" checked={draft.project_file_cache}
                    onChange={(event) => update("project_file_cache", event.target.checked)} />
                </label>}
                <h4>{"Клавиатура"}</h4>
                <div className="choice-list">
                  {[
                    [
                      "mac",
                      "Ключевые кнопки Mac",
                      "Используя Linux, Linux, Windows и MacOS, пользователи используют соответствующую кнопку Ctrl, а пользователи поддерживают Command.",
                    ],
                    [
                      "native",
                      "Сочетания клавиш гостевой системы",
                      "Использовать Control, Command и другие клавиши так, как принято в гостевой системе.",
                    ],
                  ].map(([value, title, help]) => (
                    <label
                      className={`choice ${(isRemoteClient() ? localKeyboard : draft.keyboard) === value ? "checked" : ""}`}
                      key={value}
                    >
                      <input
                        type="radio"
                        name="keyboard"
                        value={value}
                        checked={(isRemoteClient() ? localKeyboard : draft.keyboard) === value}
                        onChange={() => {
                          if (!isRemoteClient()) { update("keyboard", value); return; }
                          try { saveClientKeyboard(value); setLocalKeyboard(value); setError(""); }
                          catch { setError("Не удалось сохранить привычки к домашней клавиатуре, пожалуйста, проверьте местное хранилище."); }
                        }}
                      />
                      <span>
                        <strong>{title}</strong>
                        <small>{help}</small>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="field-help">{"Терминал использования "}{usesControl ? "Ctrl+Shift+C / Ctrl+Shift+V" : "⌘C / ⌘V"}{" Копируйте клей; Ctrl+C всегда используется для команд прерывания."}{isRemoteClient() && "Клавиатурная привычка действует немедленно, сохраняя только текущий клиент, не изменяя облачные настройки."}
                </p>
                <h4>{"Ключевые кнопки рабочего стола"}</h4>
                <div className="shortcut-list">
                  {[
                    ["Открыть проект", "⌘O"],
                    ["Создание новых страниц", "⌘T"],
                    ["Новый терминал", "⌘⇧↵"],
                    ["Адрес", "⌘L"],
                    ["Закрыть текущие этикетки", "⌘W"],
                    ["Изменение этикетки", "⌘1–9"],
                    ["Настройки", "⌘,"],
                  ].map(([label, key]) => (
                    <div key={label}>
                      <span>{label}</span>
                      <kbd>{shortcut(key)}</kbd>
                    </div>
                  ))}
                </div>
              </>
            )}
            {section === "project" && (
              <>
                <div className="section-title">
                  <h3>{"Экология и восстановление"}</h3>
                  <p>{isRemoteClient() ? "Проекты находятся в облаке, и изменения в Cage хранятся непосредственно в облачных файлах." : "Механизм будет синхронизироваться с изменениями в Cage в двух направлениях."}</p>
                </div>
                {status.local_vm_storage && !isRemoteClient() && <EnvironmentStorage status={status} onConfirm={onConfirm} />}
                <div className="setting-summary-row">
                  <span>{"Текущие проекты"}</span>
                  <strong title={current.workspace}>
                    {current.workspace || "Не выбранные проекты"}
                  </strong>
                </div>
                <p className="field-help">
                  {isRemoteClient() ? "Нажмите на дополнительное имя, которое находится рядом с заголовком \"Проекты\" для просмотра и выбора облачных папок." : "Нажмите на дополнительное число рядом с заголовком \"Проект\" и выберите другие локальные папки."}
                </p>
                <div className="project-explanation">
                  <FolderOpen size={22} />
                  <div>
                    <strong>{"Все проекты имеют общую среду в клетке."}</strong>
                    <p>{"Дополнительно открытые файлы проектов будут разделены в одной среде. Клод-запись хозяина, SSH-ключи и персональные конфигурации не будут автоматически импортированы. Загрузки браузера сохраняются в отдельном каталоге временного загрузки, которое можно просматривать или хранить в качестве альтернативы с панели загрузки."}</p>
                  </div>
                </div>
                <p className="footnote">{"Проекты смены изменяют только начальное местоположение нового терминала и файлового редактора; уже существующие терминалы, веб-страницы и входные режимы будут сохранены."}</p>
                {!status.storage_recovery?.required && <EnvironmentVersions status={status} onConfirm={onConfirm} />}
                {!status.storage_recovery?.required && <EnvironmentCache status={status} onConfirm={onConfirm} />}
                {status.guest_system === "macos" && <section aria-label={"Гостевая система"}>
                  <h4>{"Гостевая система"}</h4>
                  <p className="field-help">{"Окончание разрешения в окне на установки ограниченной системы пассажирских самолетов, Cage автоматически проверяет и пересоединяет проекты."}</p>
                  <div className="project-recovery-actions">
                    <MacOSLogin maintenance="projects" label={"Документальное обменное право"} disabled={!status.ready || busy} />
                    <MacOSLogin maintenance="screen" label={"Разрешения на запись экрана"} disabled={!status.ready || busy} />
                    <MacOSLogin maintenance="input" label={"Дополнительные функции"} disabled={!status.ready || busy} />
                  </div>
                </section>}
                {status.guest_system === "macos" && !isRemoteClient() && <MacOSScreenSharingSettings disabled={!status.ready || busy} onError={setError} />}
                {!status.storage_recovery?.required && <ResourceSettings status={status} onConfirm={onConfirm} onDirtyChange={setResourceDirty} />}
 <DiagnosticSettings />
                {status.can_restore && (
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await onConfirm({
                          title: "Возобновить новую конфигурацию?",
                          body: "Приостанавливается текущая среда и восстанавливается до последнего применения.",
                          confirm: "Восстановление и возобновление",
                        })
                      ) {
                        try {
                          const result = await api("/restore", {});
                          setJobId(result.id);
                        } catch (e) {
                          setError(e.message);
                        }
                      }
                    }}
                  >
                    <RotateCcw size={14} />{"Восстановление предыдущей конфигурации"}</button>
                )}
              </>
            )}
          </fieldset>
          {error && (
            <div role="alert" className="error-message">
              <SafetyMessage message={error} />
              {probeFailed && (draft.auto_timezone || draft.auto_language) && (
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => {
                    setDraft((previous) => ({
                      ...previous,
                      auto_timezone: false,
                      auto_language: false,
                    }));
                    setProbeFailed(false);
                    setError("");
                    setSection("region");
                  }}
                >{"Ручной настройки часовых зон и языков"}</button>
              )}
            </div>
          )}
        </div>
        {(!["appearance", "browser", "account", "vault", "mobile", "archived-sessions", "project", "about"].includes(section) || changed) && (
          <footer className="settings-footer">
            {" "}
            <>
              <span className="save-note">
                {status.job?.running
                  ? status.job.message
                  : proxyDirty
                    ? "Попробуйте изменить приложение, нажмите на \"Апликационный агент\"."
                    : changed
                    ? environmentChanged && status.vm_running
                      ? "Сети и системные настройки нуждаются в перезагрузке"
                      : "Не сохранившиеся изменения"
                    : "Не сохранившиеся изменения"}
              </span>
              <button onClick={close}>{"Возвращение к работе"}</button>
              <button
                className="primary"
                disabled={!changed || busy}
                onClick={save}
              >
                {busy ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <Check size={15} />
                )}{" "}
                {environmentChanged && status.vm_running
                  ? "Сохранить и запустить"
                  : "Сохранить настройки"}
              </button>
            </>
          </footer>
        )}
      </div>
    </section>
  );
}

function MacOSScreenSharingSettings({ disabled, onError }) {
  const [sharingBusy, setSharingBusy] = useState("");
  const [sharingStatus, setSharingStatus] = useState(null);
  async function run(action) {
    setSharingBusy(action);
    onError("");
    try {
      const result = await api("/environment/macos-screen-sharing", { action });
      if (action !== "open") setSharingStatus(result);
    } catch (error) {
      onError(error.message);
    } finally {
      setSharingBusy("");
    }
  }
  return (
    <section aria-label={"Общий доступ к экрану виртуальной машины"}>
      <h4>{"Общий доступ к экрану виртуальной машины"}</h4>
      <p className="field-help">{"Обычно \"открыть совместное использование экрана пассажирского аппарата\" происходит только в домашних устройствах, не добавляя дополнительного внешнего выхода, поэтому не требуется прерывать сеть. Первая установка включает службу в резервный период и проверяет, действительно ли она доступна в системном разрешительном загрузке; macOS 26 также должен быть открыт в \"Системные настройки → Общие → Обмен вручную\". После этого, чтобы возобновить службу или снова открыть страницу с настройками, вы должны сначала приостановить внешний сеть на рабочей столе\"."}</p>
      <ScreenSharingChecks status={sharingStatus} />
      <div className="project-recovery-actions">
        <button
          type="button"
          className="text-button"
          disabled={disabled || Boolean(sharingBusy)}
          onClick={() => run("check")}
        >
          {sharingBusy === "check" ? <LoaderCircle size={14} /> : null}{"Проверяйте состояние обмена экранами"}</button>
        <button
          type="button"
          className="text-button"
          disabled={disabled || Boolean(sharingBusy)}
          onClick={() => run("open")}
        >
          {sharingBusy === "open" ? <LoaderCircle size={14} /> : null}{"Откройте экран для совместного использования"}</button>
        <button
          type="button"
          className="text-button"
          disabled={disabled || Boolean(sharingBusy)}
          onClick={() => run("enable")}
        >
          {sharingBusy === "enable" ? <LoaderCircle size={14} /> : null}{"Возобновление использования сервиса по совместному использованию экранов"}</button>
        <MacOSLogin maintenance="sharing" label={"Откройте настройки для обмена экранами"} disabled={disabled || Boolean(sharingBusy)} />
      </div>
    </section>
  );
}
