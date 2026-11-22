import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, ExternalLink, KeyRound, LoaderCircle, Monitor, Network, RefreshCw, Search, Smartphone, Terminal, Trash2 } from "lucide-react";
import { api, writeClipboard } from "./api";
import "./tailscale.css";

const labels = { Running: "Подключенные", NeedsLogin: "Ожидается входа", NeedsMachineAuth: "Ожидается одобрения администратора", Starting: "Подключается", Stopped: "Отключено.", NotInstalled: "Пока не установлено" };
const descriptions = {
  Stopped: "Зарегистрируйтесь на Tailscale, чтобы Cage был включен в вашу личную сеть.",
  NeedsLogin: "Зарегистрироваться и авторизовать текущее устройство в встроенном браузере.",
  NeedsMachineAuth: "Регистрация завершена. Администраторы этой сети должны получить одобрение устройств Cage на Tailscale.",
  Starting: "При подключении к Tailscale список устройств автоматически обновляется после успешного подключения.",
};
const deviceName = peer => peer.hostname || peer.name?.split(".")[0] || peer.ip;
function DeviceIcon({ os }) { return ["android", "iOS"].includes(os) ? <Smartphone size={20} /> : <Monitor size={20} />; }

export function TailscalePanel({ status, onOpenLogin, onOpenBrowser, onInstall, onConfirm }) {
  const [state, setState] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [key, setKey] = useState(""), [notice, setNotice] = useState(""), [query, setQuery] = useState("");
  const [sshOpen, setSSHOpen] = useState(false), [selected, setSelected] = useState(""), [username, setUsername] = useState("");
  const [port, setPort] = useState("80"), [appsOpen, setAppsOpen] = useState(false);
  const mounted = useRef(true), inflight = useRef(false), loginRequested = useRef(false), revision = useRef(0);
  const ready = status.ready && !status.job?.running;
  const connected = ready && state?.backend === "Running";
  const address = state?.ips?.find(ip => !ip.includes(":"));
  const peers = [...(state?.peers || [])].sort((a, b) => Number(b.online) - Number(a.online) || deviceName(a).localeCompare(deviceName(b)));
  const visible = peers.filter(peer => [deviceName(peer), peer.name, peer.ip, peer.os].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const openLogin = async value => {
    loginRequested.current = false;
    setLoginError("");
    try { if (await onOpenLogin(value) === false && mounted.current) setLoginError("Не удалось открыть страницу входа, пожалуйста, нажмите на кнопку \"Откройте страницу входа\" и попробуйте снова."); }
    catch { if (mounted.current) setLoginError("Не удалось открыть страницу входа, пожалуйста, нажмите на кнопку \"Откройте страницу входа\" и попробуйте снова."); }
  };
  const refresh = async () => {
    if (inflight.current || !ready) return;
    inflight.current = true;
    const current = ++revision.current;
    try {
      const value = await api("/tailscale");
      if (mounted.current && current === revision.current) {
        setState(value); setError("");
        if (loginRequested.current && value.auth_url) await openLogin(value);
        if (value.backend === "Running") loginRequested.current = false;
      }
      return value;
    } catch (e) { if (mounted.current && current === revision.current) setError(e.message); }
    finally { if (current === revision.current) inflight.current = false; }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    return () => { mounted.current = false; revision.current++; inflight.current = false; loginRequested.current = false; clearInterval(timer); };
  }, [ready]);
  const act = async (action, body = {}) => {
    if (busy) return;
    setBusy(true); setError(""); setLoginError(""); setNotice(""); revision.current++;
    try {
      inflight.current = true;
      const value = await api(`/tailscale/${action}`, body);
      if (mounted.current) { setState(value); if (action === "add-key") setKey(""); }
      return value;
    } catch (e) { if (mounted.current) setError(e.message); }
    finally { inflight.current = false; if (mounted.current) setBusy(false); }
  };
  const login = async () => {
    loginRequested.current = true;
    const result = await act(state?.enabled ? "login" : "connect");
    if (mounted.current && result?.auth_url) await openLogin(result);
    else if (!result || result.backend === "Running") loginRequested.current = false;
  };
  const copy = async (text, message = "Копировано") => {
    try { await writeClipboard(text); setNotice(message); }
    catch { setNotice("Не удалось скопировать, пожалуйста, выберите китайский текст, который можно скопировать вручную."); }
  };
  const stop = async logout => {
    if (!await onConfirm({ title: logout ? "Выйти из Tailscale?" : "Выключить Tailscale?", body: logout ? "Частное интернет-соединение может быть прервано, и последующее соединение требует повторного входа в систему." : "Частное интернет-соединение, используемое в настоящее время, будет прервано, а состояние входа и SSH-публичные ключи будут сохранены.", confirm: logout ? "Выйти из регистрации" : "Отключение" })) return;
    loginRequested.current = false;
    if (await act(logout ? "logout" : "disconnect")) { setSelected(""); setSSHOpen(false); }
  };
  return <div className="tailscale-panel">
      <div className={`tailscale-overview${connected ? " connected" : ""}`}>
        <div className="tailscale-state" role="status">
          <div className="tailscale-network-icon"><Network size={24} /></div>
          <div><strong>{!ready ? "Ожидается, что Кэйдж будет готов." : labels[state?.backend] || (state ? "Подтверждение состояния подключения" : "Читаю состояние...")}</strong>
            {connected && <span>{state.tailnet || "Tailscale - частная сеть"}</span>}
          </div>
          <button className="icon-button" aria-label={"Обновление состояния Tailscale"} disabled={!ready || busy} onClick={refresh}><RefreshCw size={16} /></button>
        </div>
        <p className="field-help">{!ready ? "После запуска Cage Environment можно будет войти в частную сеть и подключиться к ней." : connected ? "Cage присоединился к частной сети. Выберите устройство, посмотрите адрес и используйте его услуги." : state?.backend === "NeedsLogin" && !state.auth_url ? "Зарегистрирована ссылка на Tailscale. Если браузер не открывается в течение длительного времени, пожалуйста, проверьте экологическую сеть и возобновьте регистрацию." : descriptions[state?.backend] || "\"Сегодня мы читаем состояние Tailscale в текущей среде."}</p>
        {state?.account && connected && <p className="tailscale-account">{"Регистрационный счет · "}{state.account}</p>}
        {ready && state && <div className="tailscale-actions">
          {!state.installed ? <button className="primary-button" disabled={busy} onClick={async () => {
            setBusy(true); setError("");
            try { await onInstall(); } catch (e) { setError(e.message); }
            finally { if (mounted.current) setBusy(false); }
          }}>{["macos", "windows-11"].includes(status.guest_system) ? "Обновление окружающей среды для установки" : "Установка Tailscale"}</button> : <>
            {!connected && !["NeedsMachineAuth", "Starting"].includes(state.backend) && <button className="primary-button" disabled={busy} onClick={login}>{busy ? <LoaderCircle size={15} className="spin" /> : <ExternalLink size={15} />}{state.enabled ? "Возобновление регистрации" : "Подключение и вход"}</button>}
            {state.auth_url && !connected && <button className="quiet-button" disabled={busy} onClick={() => openLogin(state)}>{"Откройте страницу входного сообщения"}</button>}
            {state.enabled && <button className="quiet-button" disabled={busy} onClick={() => stop(false)}>{"Отключение"}</button>}
            {connected && <button className="quiet-button" disabled={busy} onClick={() => stop(true)}>{"Выйти из регистрации"}</button>}
          </>}
        </div>}
      </div>
      {(error || loginError && !connected) && <p className="error-message" role="alert">{error || loginError}</p>}
      {ready && state?.health?.length > 0 && <div className="tailscale-health" role="status"><strong>{"Сети должны быть внимательны"}</strong>{state.health.map((message, i) => <p key={i}>{message}</p>)}</div>}
      {connected && <section className="tailscale-self" aria-label={"Современное оборудование Cage"}>
        <DeviceIcon os={state.os} />
        <div><strong>{state.hostname || state.name?.split(".")[0] || "Cage"} <span className="tailscale-badge">{"Современная среда"}</span></strong><span className="tailscale-address">{address || "Направляем..."}{state.os ? ` · ${state.os}` : ""}</span></div>
        {address && <button className="quiet-button" onClick={() => copy(address, "Копия частного адреса Cage")}><Copy size={14} />{"Копия адреса"}</button>}
      </section>}
      <section className="tailscale-section tailscale-devices" aria-labelledby="tailscale-devices-title">
        <div className="tailscale-section-heading"><h3 id="tailscale-devices-title">{"Устройства в сети"}{connected && <span>{peers.length}</span>}</h3>{connected && peers.length > 0 && <span className="field-help">{peers.filter(peer => peer.online).length}{" Онлайн"}</span>}</div>
        {connected && peers.length > 0 && <label className="tailscale-search"><Search size={16} /><input aria-label={"Поисковые устройства"} type="search" placeholder={"Название или адрес поиска устройства"} value={query} onChange={e => setQuery(e.target.value)} /></label>}
        {!connected ? <div className="tailscale-empty"><Monitor size={26} /><strong>{"Проверьте устройство после подключения"}</strong><p>{"После того, как браузер завершит регистрацию, список устройств будет автоматически отображаться."}</p></div>
          : peers.length === 0 ? <div className="tailscale-empty"><Monitor size={26} /><strong>{"Частный интернет подключен, и никаких других устройств не обнаружено"}</strong><p>{"На компьютере или мобильном телефоне устанавливается Tailscale и присоединяется к той же сети."}</p></div>
          : visible.length === 0 ? <p className="tailscale-empty">{"Не соответствующее устройство, попробуйте другое имя или адрес."}</p>
          : <div className="tailscale-peers">{visible.map(peer => <article className="tailscale-peer" key={peer.id || peer.ip}>
            <div className="tailscale-peer-row"><DeviceIcon os={peer.os} /><div className="tailscale-peer-info"><strong>{deviceName(peer)}</strong><span>{peer.ip}{peer.os ? ` · ${peer.os}` : ""}</span></div>
              <span className={`tailscale-presence${peer.online ? " online" : ""}`}><i />{peer.online ? "Онлайн" : "Онлайн"}</span>
              <button className="icon-button" aria-label={`Копирование ${deviceName(peer)} Адрес`} onClick={() => copy(peer.ip, "Копированный адрес частного сайта устройства")}><Copy size={15} /></button>
              <button className="quiet-button" aria-expanded={selected === peer.ip} aria-controls={`tailnet-device-${peer.ip}`} onClick={() => { setSelected(selected === peer.ip ? "" : peer.ip); setUsername(""); setPort("80"); }}>{"Использование оборудования"}<ChevronDown size={14} /></button>
            </div>
            {selected === peer.ip && <div className="tailscale-device-detail" id={`tailnet-device-${peer.ip}`}>
              {peer.name && <p className="field-help tailscale-dns">{peer.name}</p>}
              {!peer.online && <p className="field-help">{"Если устройство сейчас не работает, пожалуйста, подключите Tailscale к нему."}</p>}
              <label className="field-label" htmlFor="tailnet-service-port">{"Доступ к услугам на устройстве"}</label>
              <p className="field-help">{"Заполните сервисные порты, создавайте локальные адреса для браузеров, клиентских баз данных или других приложений в Cage."}</p>
              <div className="tailscale-connect-form"><input id="tailnet-service-port" aria-label={"Порты обслуживания"} type="number" min="1" max="65535" inputMode="numeric" value={port} onChange={e => setPort(e.target.value)} /><button className="quiet-button" disabled={busy || !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535} onClick={async () => { if (await act("open-service", { host: peer.ip, port: Number(port) })) setNotice("Уже есть локальный адрес связи, используйте его в среде Cage."); }}>{"Создание адреса связи"}</button></div>
              {(state.forwards || []).filter(entry => entry.host === peer.ip).map(entry => <div className="tailscale-forward" key={`${entry.host}:${entry.port}`}><span><strong>{"Порт "}{entry.port}</strong><code>{entry.address}</code></span><button className="icon-button" aria-label={`Копируемые порты ${entry.port} Адрес связи`} onClick={() => copy(entry.address, "Копируемые адреса соединения, доступные в Cage")}><Copy size={14} /></button><button className="quiet-button" onClick={async () => { try { if (!await onOpenBrowser(`http://${entry.address}`)) setError("Не удалось открыть страницу сервиса, попробуйте снова."); } catch { setError("Не удалось открыть страницу сервиса, попробуйте снова."); } }}>{"Открыть страницу HTTP"}</button></div>)}
              <label className="field-label" htmlFor="tailnet-ssh-user"><Terminal size={14} />{"SSH соединения"}</label>
              <p className="field-help">{"Заполните системное имя пользователя устройства. Целевое устройство должно включить SSH и разрешить вход в текущий учетный счет."}</p>
              <div className="tailscale-connect-form"><input id="tailnet-ssh-user" value={username} onChange={e => setUsername(e.target.value)} placeholder={"Система пользователей устройств"} autoComplete="off" maxLength={128} /><button className="quiet-button" disabled={!username.trim() || !/^[a-zA-Z0-9_.@\\-]+$/.test(username.trim())} onClick={() => copy(`ssh -l '${username.trim()}' ${peer.ip}`, "Копия SSH-команды, используйте ее в Cage.")}>{"Копируйте SSH команды"}</button></div>
              <p className="field-help">{"SSH, SFTP и инструменты, использующие OpenSSH, могут быть использованы непосредственно с вышеприведенных частных адресов."}</p>
            </div>}
          </article>)}</div>}
      </section>
      {connected && <section className="tailscale-section">
        <button className="tailscale-disclosure" aria-expanded={sshOpen} aria-controls="tailnet-inbound-ssh" onClick={() => setSSHOpen(!sshOpen)}><span><KeyRound size={16} />{"С других устройств SSH в Cage"}</span><ChevronDown size={16} /></button>
        {sshOpen && <div id="tailnet-inbound-ssh" className="tailscale-detail">
          <p className="field-help">{"Конфигурирование только при необходимости подключения к удаленному терминалу, SFTP или редактору. Добавляется SSH публичный ключ к подключенному устройству, а частный ключ остается на оригинальном устройстве."}</p>
          {address && <div className="tailscale-command"><code>{`ssh ${state.user}@${address}`}</code><button className="icon-button" aria-label={"Копируйте команду Cage для подключения"} onClick={() => copy(`ssh ${state.user}@${address}`)}><Copy size={15} /></button></div>}
          <label className="field-label" htmlFor="tailscale-key">{"SSH - общественный ключ для подключения устройств"}</label>
          <textarea id="tailscale-key" rows={3} placeholder="ssh-ed25519 AAAA…" value={key} onChange={e => setKey(e.target.value)} maxLength={8192} spellCheck={false} />
          <button className="quiet-button" disabled={busy || !key.trim()} onClick={() => act("add-key", { key: key.trim() })}>{"Добавление общественного ключа"}</button>
          <div className="tailscale-keys">{(state.keys || []).map(entry => <div className="tailscale-key" key={entry}><code title={entry}>{entry}</code><button className="icon-button" disabled={busy} aria-label={"Удаление общественного ключа SSH"} onClick={() => act("remove-key", { key: entry })}><Trash2 size={14} /></button></div>)}</div>
        </div>}
      </section>}
      {connected && state.proxy_url && <section className="tailscale-section">
        <button className="tailscale-disclosure" aria-expanded={appsOpen} aria-controls="tailnet-apps" onClick={() => setAppsOpen(!appsOpen)}><span><Network size={16} />{"Приложения для доступа к частному Интернету"}</span><ChevronDown size={16} /></button>
        {appsOpen && <div id="tailnet-apps" className="tailscale-detail"><p className="field-help">{"При необходимости непосредственного использования доменного имени устройства, HTTPS или нескольких портов, в приложении в Cage настраивается HTTP-представитель."}</p><button className="quiet-button" onClick={() => copy(state.proxy_url, "Копированы адреса частного интернет-адреса HTTP-агента (включая удостоверения о местном доступе)")}>{"Копирование адресов частных интернет-агентов"}</button><p className="field-help">{"Адрес агента содержит удостоверение о местном доступе, используется только для приложений в Cage."}</p></div>}
      </section>}
      <p className="field-help tailscale-footer">{"Другие устройства должны быть установлены Tailscale и присоединены к той же сети. Доступ к устройствам контролируется сетевыми ограничениями; приостановка Cage или приостановка окружающей среды может приостановить подключение к частной сети."}</p>
      {notice && <p className="tailscale-notice" role="status"><Check size={14} />{notice}</p>}
    </div>;
}
