import React, { useEffect, useRef, useState } from "react";
import { api, native } from "./api";
import { InlineSelect } from "./inline-select";
import "./guest-system-picker.css";

const names = { "debian-12": "Debian 12", "debian-13": "Debian 13", "ubuntu-22.04": "Ubuntu 22.04", "ubuntu-24.04": "Ubuntu 24.04", macos: "macOS", "windows-11": "Windows 11" };
const editions = { Professional: "Профессиональное издание", ProfessionalN: "Профессиональное издание N", Enterprise: "Предприятие", EnterpriseN: "Предприятие N", Education: "Образовательные издания", EducationN: "Образовательная версия N", Core: "Семейное издание", CoreSingleLanguage: "Одноязычная семейная версия" };
const languages = { "zh-CN": "Китайский (упрощённый)", "zh-TW": "Китайский (традиционный)", "en-US": "Английский (США)" };

export function HostCloneSummary({ pending, onChange }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    api("/environment/guest-systems/clone").then((next) => {
      if (!active) return;
      setResult(next);
      onChange((current) => current?.clone ? { ...current, clone_key: next.key, clone_ready: next.enough_space } : current);
    }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [attempt, onChange]);
  if (error) return <div className="guest-install-fields" role="alert"><small>{error}</small>
    <button type="button" onClick={() => { setError(""); retry((value) => value + 1); }}>{"Вновь обнаружение и совпадение"}</button></div>;
  if (!result) return <small className="guest-install-fields" role="status">{"Определяем версию системы и подбираем официальный образ…"}</small>;
  const plan = result.plan;
  const host = plan.host;
  const download = result.download_bytes > 0 ? `${(result.download_bytes / 1e9).toFixed(2)} GB` : "";
  const source = host.system === "macos" ? "Apple" : host.system === "windows-11" ? "Microsoft" : "Официальный источник распространения";
  const cached = Boolean(plan.path || result.download_bytes === 0 && plan.bytes > 0);
  return <div className="guest-install-fields host-clone-summary" aria-live="polite">
    <strong>{"Установка:"}{names[host.system]} {host.system === "windows-11" ? `${host.version} · ${editions[host.edition] || host.edition} · ${languages[host.language] || host.language}` : host.system === "macos" ? plan.version : ""}</strong>
    <small>{pending ? "Воспользуйся уже выбранным образом и продолжи установку виртуальной машины." : "Cage подберёт официальный образ по версии твоей ОС и установит его в виртуальную машину."}</small>
    {host.build && <small>{pending ? "Впервые обнаруженный объект" : "Строительство"} {host.build}{" • Строительство зеркала "}{plan.build}</small>}
    {host.system === "windows-11" && host.build !== plan.build && <small>{"Редакция, выпуск и язык Windows совпадают с основной системой. Номер обновления может отличаться."}</small>}
    {host.system === "macos" && host.version !== plan.version && <small>{"Оригинальное название macOS "}{host.version}{"В текущем каталоге Apple нет абсолютно одного и того же пакета установки, и официальные обновления к одной и той же основной версии macOS будут установлены."}</small>}
    <small>{"Виртуальная машина начинает с чистой системы. Её приложения, аккаунты и файлы сохраняются на отдельном диске."}</small>
    <small>{cached ? "Подходящий образ найден на компьютере. Cage проверит его перед установкой." : `Из-за ${source} Официальный системный зеркаль загрузить${download ? `Ожидается, что они будут загружены ${download}` : "Размеры загрузки покажутся после подключения"}。`}</small>
    <small>{result.installation_started ? "Продолжайте использовать оригинальные виртуальные диски, сохранив уже установленный прогресс." : `По крайней мере. ${result.minimum_free_gib} GiB использует пространство, а виртуальные диски растут по фактическому использованию.`}{"Рабочие панели, такие как браузер, редактор, могут быть загружены по запросу."}</small>
    {!result.enough_space && <small role="alert">{"В настоящее время доступно "}{result.free_gib}{" GiB, пожалуйста, выберите место, где есть достаточно места в настройках хранения, и проверите это снова."}</small>}
    {!pending && <button type="button" onClick={() => {
      setResult(null);
      onChange((current) => current?.clone ? { ...current, clone_key: "", clone_ready: false } : current);
      retry((value) => value + 1);
    }}>{"Вновь обнаружение и совпадение"}</button>}
  </div>;
}

export function GuestSystemPicker({ system, onChange, preserveOnUnmount = false, deferMatch = false }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const activated = useRef(false);
  useEffect(() => {
    if (!system?.activate || activated.current) return;
    activated.current = true;
    api("/environment/guest-systems/activate",{}).then(() => native("reconnect")).catch(e => setError(e.message));
  }, [system?.activate]);
  useEffect(() => {
    let active = true;
    setError("");
    api("/environment/guest-systems").then((next) => {
      if (!active) return;
      setView(next);
      if (next.fresh || next.pending) {
        onChange(current => !next.pending && current && !current.pending && (current.guest_system !== next.system || !next.host_match_only || current.clone) ? current : ({ guest_system: next.pending?.system || (next.host_match_only ? next.system : "debian-13"), media: next.pending?.media || "",
          sha256: next.pending?.sha256 || "", editor_terms: Boolean(next.pending?.editor_terms),
          clone: Boolean(next.host_match_only && (!next.pending || next.pending.system === next.system) || next.pending?.source && !next.pending?.source_kind), clone_key: "", clone_ready: false,
          activate: next.activate, pending: Boolean(next.pending) }));
      } else onChange(null);
    }).catch((e) => {
      if (!active) return;
      if (e.status === 403 || e.status === 404) onChange(null);
      else setError(e.message);
    });
    return () => { active = false; if (!preserveOnUnmount) onChange(undefined); };
  }, [onChange, attempt, preserveOnUnmount]);
  if (!view || !system) return error ? <div className="guest-system-picker"><span role="alert">{error}</span>
    <button type="button" onClick={() => retry((n) => n + 1)}>{"Перепроверка параметров установки"}</button></div> : null;
  const os = system.guest_system;
  const change = (changes) => onChange((current) => current?.guest_system === os ? { ...current, ...changes } : current);
  async function choose() {
    try {
      const path = await native("chooseGuestMedia");
      if (path) change({ media: path });
    } catch (e) { setError(e.message); }
  }
  async function reference(kind) {
    try { await native("guestInstallReference", { kind }); }
    catch (e) { setError(e.message); }
  }
  return (
    <div className="guest-system-picker">
      <span>{"Системы клиентов"}</span>
      <InlineSelect aria-label={"Системы клиентов"} value={system.clone ? "host" : os} disabled={system.pending}
        onValueChange={(value) => onChange({ guest_system: value === "host" ? view.system : value, clone: value === "host", clone_key: "", clone_ready: false, media: "", sha256: "", editor_terms: false })}>
        {Boolean(view.system) && <option value="host" disabled={!view.available}>{"Автоматическое совпадение версии системы"}{view.available ? "" : "(В настоящее время не доступно)"}</option>}
        <option value="debian-13">Debian 13</option>
        <option value="ubuntu-22.04" disabled={!view.linux_systems?.includes("ubuntu-22.04")}>Ubuntu 22.04{view.linux_systems?.includes("ubuntu-22.04") ? "" : "(Этот проект временно недоступен)"}</option>
        {!view.host_match_only && <option value="macos" disabled={view.system !== "macos" || !view.available}>macOS{view.system === "macos" ? view.available ? "" : "(В настоящее время не доступно)" : "(Mac-совместимость требуется)"}</option>}
        <option value="windows-11" disabled={view.system !== "windows-11" || !view.available}>Windows 11{view.system === "windows-11" ? view.available ? "" : "(В настоящее время не доступно)" : "(Включая Windows 11 и Hyper-V)"}</option>
      </InlineSelect>
      {system.clone && !system.activate && (deferMatch ? <small className="guest-install-fields">{"В следующем шаге Cage будет проверять версию сетевой системы, показывая соответствующие официальные зеркала, количество загрузок и пространственные требования."}</small> : <HostCloneSummary pending={system.pending} onChange={onChange} />)}
      {!system.activate && <small className="guest-install-fields">{"Образ скачивается через сеть компьютера с учётом системного прокси или TUN. Если используешь Clash, сначала включи системный прокси или TUN. Выходной адрес загрузки определяется его правилами."}</small>}
      {!system.clone && os !== "debian-13" && !system.activate && <div className="guest-install-fields">
        {os === "ubuntu-22.04" ? <>
          <small>{"Cage скачает официальный образ Ubuntu 22.04 LTS для ARM64 или x86_64 и проверит его по SHA-256."}</small>
          <small>{"Автоматическая установка инструментов разработки, браузеров и редакторов. Аккаунты, файлы и состояние входа в пользовательскую систему хранятся на независимых постоянных виртуальных дисках."}</small>
          <small>{"Необходимо использовать минимум 17 GiB пространства. После неудачи можно продолжить установку, не перестраиваясь на другие системы или не охватывая уже существующую среду."}</small>
        </> : os === "macos" ? <>
          <small>{system.media || "Он будет загружаться из Apple в macOS 26.5.2 и будет создавать 64 GiB дефицитного виртуального диска."}</small>
          {!system.pending && <div>
            <button type="button" onClick={choose}>{"Выберите свой IPSW"}</button>
            {system.media && <button type="button" onClick={() => change({ media: "" })}>{"Загрузить"}</button>}
          </div>}
          <small>{"Cage создаёт отдельную учётную запись виртуальной машины и шифрует её пароль. При запуске вход выполняется автоматически."}</small>
        </> : <>
          <small>{"Windows 11 x64 требует Hyper-V и не менее 64 GiB дискового пространства. Перед установкой в разрешительных окнах устанавливается локальный администратор клиентской системы, и Cage генерирует отзывы о офлайн-счетах."}</small>
          {!system.pending && <div>
            <button type="button" onClick={() => reference("windows-media")}>{"Загрузить ISO из Microsoft"}</button>
            <button type="button" onClick={choose}>{"Выберите собственный ISO"}</button>
          </div>}
          {system.media && <small>{system.media}</small>}
          <label>{"ISO SHA-256"}<input value={system.sha256} readOnly={system.pending} spellCheck={false}
            onChange={(e) => change({ sha256: e.target.value.trim() })} placeholder={"SHA-256 образа с сайта Microsoft"} /></label>
          <button type="button" onClick={() => reference("editor-license")}>{"Читайте лицензионные условия Microsoft VS Code Server"}</button>
          <label><input type="checkbox" checked={system.editor_terms} disabled={system.pending}
            onChange={(e) => change({ editor_terms: e.target.checked })} />{"Я согласен с вышеуказанными условиями лицензии редактора."}</label>
        </>}
      </div>}
      {system.clone && os === "windows-11" && <div className="guest-install-fields">
        <small>{"При установке требуется подтверждение разрешения администратора Windows, а Cage автоматически устанавливает систему и создает независимый клиентский аккаунт."}</small>
        <button type="button" onClick={() => reference("editor-license")}>{"Читайте лицензионные условия Microsoft VS Code Server"}</button>
        <label><input type="checkbox" checked={system.editor_terms} disabled={system.pending}
          onChange={(e) => change({ editor_terms: e.target.checked })} />{"Я согласен с вышеуказанными условиями лицензии редактора."}</label>
      </div>}
      {view.reason && !view.available && <small className="guest-install-fields">{view.reason}</small>}
      {view.reselect && <button type="button" className="guest-install-fields" onClick={async () => {
        try {
          await api("/environment/guest-systems", { id: view.pending.id }, "DELETE");
          setView(await api("/environment/guest-systems"));
          onChange({ guest_system: view.host_match_only ? view.system : "debian-13", clone: Boolean(view.host_match_only), clone_key: "", clone_ready: false, media: "", sha256: "", editor_terms: false });
        } catch (e) { setError(e.message); }
      }}>{"Возобновить выбор системы или зеркала"}</button>}
      {system.activate && <small className="guest-install-fields">{"Виртуальная машина установлена. Можно открыть рабочую среду."}</small>}
      {error && <p role="alert" className="guest-install-fields">{error}</p>}
    </div>
  );
}

export function validGuestChoice(value) {
  if (value?.clone && !value.activate) return Boolean(value.clone_key && value.clone_ready && (value.guest_system !== "windows-11" || value.editor_terms));
  if (!value || value.activate || value.guest_system === "debian-13" || value.guest_system === "ubuntu-22.04") return true;
  if (value.guest_system === "macos") return true;
  return value.media && /^[a-f\d]{64}$/i.test(value.sha256) && value.editor_terms;
}
