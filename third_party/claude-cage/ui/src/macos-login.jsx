import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Maximize, ZoomIn } from "lucide-react";
import { api } from "./api";
import "./macos-login.css";

// DOM physical codes and the matching ANSI key codes expected by the Apple VM keyboard.
const keys = {
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyH: 4,
  KeyG: 5,
  KeyZ: 6,
  KeyX: 7,
  KeyC: 8,
  KeyV: 9,
  KeyB: 11,
  KeyQ: 12,
  KeyW: 13,
  KeyE: 14,
  KeyR: 15,
  KeyY: 16,
  KeyT: 17,
  Digit1: 18,
  Digit2: 19,
  Digit3: 20,
  Digit4: 21,
  Digit6: 22,
  Digit5: 23,
  Equal: 24,
  Digit9: 25,
  Digit7: 26,
  Minus: 27,
  Digit8: 28,
  Digit0: 29,
  BracketRight: 30,
  KeyO: 31,
  KeyU: 32,
  BracketLeft: 33,
  KeyI: 34,
  KeyP: 35,
  Enter: 36,
  KeyL: 37,
  KeyJ: 38,
  Quote: 39,
  KeyK: 40,
  Semicolon: 41,
  Backslash: 42,
  Comma: 43,
  Slash: 44,
  KeyN: 45,
  KeyM: 46,
  Period: 47,
  Tab: 48,
  Space: 49,
  Backquote: 50,
  Backspace: 51,
  Escape: 53,
};
const charKeys = {};
for (const [name, code] of Object.entries(keys)) {
  if (name.startsWith("Key")) {
    charKeys[name.slice(-1).toLowerCase()] = [code, false];
    charKeys[name.slice(-1)] = [code, true];
  }
  if (name.startsWith("Digit")) charKeys[name.slice(-1)] = [code, false];
}
for (const [code, pair] of Object.entries({ Digit1:"1!", Digit2:"2@", Digit3:"3#", Digit4:"4$", Digit5:"5%", Digit6:"6^", Digit7:"7&", Digit8:"8*", Digit9:"9(", Digit0:"0)", Minus:"-_", Equal:"=+", BracketLeft:"[{", BracketRight:"]}", Backslash:"\\|", Semicolon:";:", Quote:"'\"", Comma:",<", Period:".>", Slash:"/?", Backquote:"`~", Space:" " })) {
  [...pair].forEach((ch, i) => { charKeys[ch] = [keys[code], i === 1]; });
}
const setupKeys = {ArrowLeft:123, ArrowRight:124, ArrowDown:125, ArrowUp:126, PageUp:116, PageDown:121};
// Apple receives logical view coordinates; Retina PNGs may have more pixels.
const guestWidth = 1024;
const guestHeight = 640;

function closeSession(session, endpoint, maintenance) {
  if (session) api(endpoint, { action: "close", session, ...(maintenance ? { maintenance } : {}) }).catch(() => {});
}

export function MacOSLogin({ disabled, initialSetup = false, installRecovery = false, maintenance = "", label, setupActions, setupHint, setupStatus, setupError, autoOpen = false, managedCredential = false, onSessionClosed, onSettings }) {
  const endpoint = installRecovery ? "/macos/install-recovery" : initialSetup ? "/macos/first-setup" : maintenance ? "/macos/maintenance" : "/macos/login";
  const scope = maintenance ? { maintenance } : {};
  const [opened, setOpened] = useState(false);
  const [opening, setOpening] = useState(false);
  const [session, setSession] = useState("");
  const [frame, setFrame] = useState("");
  const [message, setMessage] = useState("");
  const [frameError, setFrameError] = useState("");
  const [recovery, setRecovery] = useState("");
  const [administrator, setAdministrator] = useState("");
  const [frameTarget, setFrameTarget] = useState(null);
  const [authorizationPassword, setAuthorizationPassword] = useState("");
  const [zoomed, setZoomed] = useState(!initialSetup && !maintenance);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [aspect, setAspect] = useState(guestWidth / guestHeight);
  const lease = useRef(null);
  const chain = useRef(Promise.resolve());
  const stage = useRef(null);
  const keyboard = useRef(null);
  const imageRef = useRef(null);
  const back = useRef(null);
  const opener = useRef(null);
  const drag = useRef(null);
  const dragged = useRef(false);
  const autoOpened = useRef(false);
  const shown = useRef({ region: [0, 0, guestWidth, guestHeight], geometry: "" });

  const fitWidth = Math.min(size.width, size.height * aspect);
  // Keep a 320 × 200 logical region around the account controls visible.
  const imageWidth = !zoomed ? fitWidth : initialSetup || maintenance ? fitWidth * 2 :
    Math.min(size.width * guestWidth / 320, size.height * aspect * guestHeight / 200);
  const imageHeight = imageWidth / aspect;
  const hasFrame = Boolean(frame);
  const visibleMessage = message || frameError;

  function end(show = "") {
    if (!lease.current) return;
    const old = lease.current;
    lease.current = null;
    closeSession(old.session, endpoint, maintenance);
    setOpened(false);
    setSession("");
    setFrame("");
    setFrameTarget(null);
    shown.current = { region: [0, 0, guestWidth, guestHeight], geometry: "" };
    setAuthorizationPassword("");
    setMessage(show);
    setFrameError("");
  }

  async function open() {
    if (lease.current) return;
    const next = { session: "" };
    lease.current = next;
    chain.current = Promise.resolve();
    setMessage("");
    setFrameError("");
    setRecovery("");
    setZoomed(!initialSetup && !maintenance);
    setOpening(true);
    try {
      const r = await api(endpoint, { action: "open", ...scope });
      if (lease.current !== next) {
        closeSession(r.session, endpoint, maintenance);
        return;
      }
      if (!r.session) { setRecovery(r.recovery || ""); throw new Error(r.error || "Временное невозможность открыть интерфейс для входа в пассажирский самолет"); }
      setAdministrator(r.administrator || "");
      next.session = r.session;
      setSession(r.session);
      setOpened(true);
    } catch (e) {
      if (lease.current === next) end(e.message);
    } finally {
      setOpening(false);
    }
  }

  useEffect(() => {
    if (autoOpen && !disabled && !autoOpened.current) {
      autoOpened.current = true;
      open();
    }
  }, [autoOpen, disabled]);

  useEffect(() => {
    if (!authorizationPassword) return;
    const timer = setTimeout(() => setAuthorizationPassword(""),30000);
    return () => clearTimeout(timer);
  }, [authorizationPassword]);

  useEffect(() => () => {
    if (lease.current) {
      closeSession(lease.current.session, endpoint, maintenance);
      lease.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    if (!opened) return;
    const control = stage.current;
    const app = document.getElementById("root");
    const wasInert = app?.inert;
    const overflow = document.body.style.overflow;
    if (app) app.inert = true;
    document.body.style.overflow = "hidden";
    const trigger = opener.current;
    keyboard.current?.focus({ preventScroll: true });
    const dismiss = () => end();
    document.addEventListener("cage-close-modal", dismiss);
    function measure() {
      const { width, height } = control.getBoundingClientRect();
      setSize((old) => old.width === width && old.height === height ? old : { width, height });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(control);
    return () => {
      observer.disconnect();
      document.removeEventListener("cage-close-modal", dismiss);
      document.body.style.overflow = overflow;
      if (app) app.inert = wasInert;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [opened]);

  // The account choices and password field sit near the bottom of loginwindow.
  useLayoutEffect(() => {
    if (!opened || !stage.current) return;
    stage.current.scrollLeft = zoomed ? Math.max(0, (imageWidth - size.width) / 2) : 0;
    stage.current.scrollTop = zoomed ? Math.max(0, imageHeight * (maintenance ? 0.5 : 0.85) - size.height * 0.5) : 0;
  }, [opened, hasFrame, zoomed, imageWidth, imageHeight, size.width, size.height]);

  useEffect(() => {
    if (!session) return;
    let timer;
    let alive = true;
    const poll = async () => {
      try {
        const r = await api(endpoint, { action: "frame", session, ...scope });
        if (!alive || lease.current?.session !== session) return;
        if (r.closed) { setRecovery(r.recovery || ""); end(r.error || ""); onSessionClosed?.(); return; }
        if (r.image) {
          if (maintenance && (!r.geometry || !Array.isArray(r.region) || r.region.length !== 4 || !r.region.every(Number.isInteger)))
            throw new Error("Не удалось установить окно на картинке обслуживания пассажира, пожалуйста, проверьте компоненты после обновления.");
          setFrameTarget(maintenance ? { geometry: r.geometry, region: r.region } : null);
          setFrame(`data:${r.mime === "image/jpeg" ? "image/jpeg" : "image/png"};base64,${r.image}`);
          setFrameError("");
        }
        if (r.error) setFrameError(r.error);
        timer = setTimeout(poll, 550);
      } catch (e) {
        if (alive && lease.current?.session === session) end(e.message);
      }
    };
    poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [session]);

  function enqueue(action, data) {
    const owner = lease.current;
    if (!owner?.session) return;
    const geometry = shown.current.geometry;
    if (maintenance && !geometry) { setMessage("Пожалуйста, подождите, пока окно разрешения не будет отображено."); return; }
    chain.current = chain.current.then(async () => {
      if (lease.current !== owner) return;
      const r = await api(endpoint, { action, session: owner.session, ...scope, ...(maintenance ? { geometry } : {}), ...data });
      if (lease.current !== owner) return;
      if (r.closed) { end(r.error || ""); onSessionClosed?.(); }
      else setMessage(r.error || "");
    }).catch((e) => { if (lease.current === owner) end(e.message); });
  }

  function sendClick(e) {
    if (dragged.current || e.button !== 0) return;
    const rect = imageRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height || e.clientX < rect.left || e.clientX >= rect.right ||
        e.clientY < rect.top || e.clientY >= rect.bottom) return;
    keyboard.current?.focus({ preventScroll: true });
    const [x, y, width, height] = shown.current.region;
    enqueue("click", {
      x: x + Math.floor((e.clientX - rect.left) * width / rect.width),
      y: y + Math.floor((e.clientY - rect.top) * height / rect.height),
    });
  }

  function guestKey(e) {
    if (maintenance && (e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyA") {
      e.preventDefault(); enqueue("select-all", {}); return;
    }
    const code = keys[e.code] ?? (initialSetup || maintenance ? setupKeys[e.code] : undefined);
    if (e.metaKey || e.ctrlKey || e.altKey || code === undefined) return;
    e.preventDefault();
    enqueue("key", { code, shift: e.shiftKey });
  }

  useEffect(() => {
    const element = stage.current;
    if (!opened || (!initialSetup && !maintenance) || !element) return;
    const scroll = (event) => {
      const rect = imageRef.current?.getBoundingClientRect();
      if (!rect?.width || !rect.height || event.clientX < rect.left || event.clientX >= rect.right ||
          event.clientY < rect.top || event.clientY >= rect.bottom) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const bounded = (delta, scale) => Math.max(-512, Math.min(512, Math.round(delta * unit * scale)));
      const [x, y, width, height] = shown.current.region;
      enqueue("scroll", {
        x: x + Math.floor((event.clientX - rect.left) * width / rect.width),
        y: y + Math.floor((event.clientY - rect.top) * height / rect.height),
        delta_x: bounded(event.deltaX, width / rect.width),
        delta_y: bounded(event.deltaY, height / rect.height),
      });
    };
    element.addEventListener("wheel", scroll, { passive: false });
    return () => element.removeEventListener("wheel", scroll);
  }, [opened, initialSetup, maintenance, session]);

  function changeZoom(zoom) {
    setZoomed(zoom);
    keyboard.current?.focus({ preventScroll: true });
  }

  return <>
    <button type="button" ref={opener} disabled={disabled || opened || opening} onClick={open}
      title={!initialSetup && !maintenance ? "Используется только для входа или разблокировки в пассажирский самолет, после входа в систему используйте приложение рабочего стола напрямую." : undefined}>{opening ? "- Я подключаю к ней..." : label || (initialSetup ? installRecovery ? "Открыть восстановление" : "Открыть систему пассажирских самолетов" : maintenance ? "Открыть разрешение на установку пассажирского самолета" : "Смотрите интерфейс регистрации пассажиров")}</button>
    {!opened && message && <span role="status">{message}</span>}
    {!opened && ["environment-update", "environment-restart"].includes(recovery) && onSettings &&
      <button type="button" onClick={onSettings}>{installRecovery ? "Смотреть дневник и диагноз" : recovery === "environment-update" ? "Посмотрите на экологические компоненты" : "Открыть окружающую среду"}</button>}
    {opened && createPortal(
      <div className="mac-login-fullscreen" data-mode={initialSetup ? "setup" : maintenance ? "maintenance" : "login"} role="dialog" aria-modal="true" aria-label={initialSetup ? installRecovery ? "Возобновить установку виртуального Mac" : "Первый вход в виртуальный Mac" : maintenance ? "Восстановление системных прав пассажиров" : "Вход в виртуальный Mac"}
        onKeyDownCapture={(e) => {
          if (e.key === "F6") {
            e.preventDefault();
            (document.activeElement === keyboard.current ? back.current : keyboard.current)?.focus({ preventScroll: true });
          } else if (e.key === "Tab" && e.shiftKey && e.target === back.current) {
            e.preventDefault();
            keyboard.current?.focus({ preventScroll: true });
          } else if (e.key === "Escape" && (e.shiftKey || e.target !== keyboard.current)) {
            e.preventDefault();
            end();
          }
        }}>
        <div className="mac-login-panel">
        <header className="mac-login-heading">
          <h2>{initialSetup ? installRecovery ? "Восстановление установки" : "Система настройки для виртуального Mac" : maintenance ? "Восстановление системных прав пассажиров" : "Зарегистрироваться на macOS"}</h2>
          <p>{initialSetup ? installRecovery ? "Первоначально загрузка обычного аккаунта, созданного при установке, а затем завершение разрешения на установку с помощью указания ниже, будет автоматически проверяться Cage." : "Cage автоматически проверяет выполнение текущего разрешения с помощью следующего указания." : maintenance ? "После завершения авторизации в текущем окне настройки системы. После переключения на другие приложения или блокировки, картина закончится." : "Введите пароль счета пассажирского самолета, а затем нажмите на обратный вход."}</p>
        </header>
        <div className="mac-login-tools" role="toolbar" aria-label={"Скриншоты"}>
          <button ref={back} onClick={() => end()}><ArrowLeft size={16} aria-hidden="true" />{initialSetup ? installRecovery ? "Возобновление инструкций" : "Возвращение настройки" : "Возвращение к работе"}</button>
          <button aria-pressed={!zoomed} onClick={() => changeZoom(false)}><Maximize size={16} aria-hidden="true" />{initialSetup || maintenance ? "Приспособление" : "Полный снимок"}</button>
          <button aria-pressed={zoomed} onClick={() => changeZoom(true)}><ZoomIn size={16} aria-hidden="true" />{initialSetup || maintenance ? "Увеличение" : "Региональные записи"}</button>
          {initialSetup && setupActions}
          {initialSetup && managedCredential && <button disabled={!session} onClick={() => enqueue("fill-password",{})}>{"Заполните пароль."}</button>}
          {!maintenance && (!initialSetup || managedCredential) && <button onClick={async () => {
            const owner = lease.current;
            try {
              const result = await api(endpoint,{action:"show-password"});
              if (lease.current !== owner) return;
              setAuthorizationPassword(result.password); setMessage("");
            }
            catch (e) { if (lease.current === owner) setMessage(e.message); }
          }}>{initialSetup ? "Проверьте пароль разрешения" : "Проверьте пароль пассажира"}</button>}
          {authorizationPassword && <span className="mac-login-password">{authorizationPassword}<button onClick={() => setAuthorizationPassword("")}>{"Скрытые"}</button></span>}
        </div>
        {maintenance && <div className="mac-setup-hint">
          {maintenance === "projects" && <p>{"Cage напрямую открывает панель \"Файловая система расширения\". Открывая два переключателя macFUSE и macFUSE (local), Cage автоматически проверяет и пересоединяет проекты."}</p>}
          {maintenance === "sharing" && <p>{"Cage откроет \"Системные настройки → Общие → Обмен\". Пожалуйста, откройте \"Обмен экраном\" и позвольте пользователям текущего обычного хостинга получить доступ к этой настройке. Вы можете открыть эту настройку только при закрытии сети за пределами хостинга."}</p>}
          {administrator && <p>{"При необходимости системного администратора заполнить имя пользователя "}{administrator}{"Выберите окно с паролями в окне с разрешениями системы, нажмите \"Заполните пароль администратора\" и подтвердите разрешение."}</p>}
          {administrator && <button type="button" onClick={() => enqueue("fill-password", {})}>{"Заполните пароль администратора"}</button>}
        </div>}
        {initialSetup && setupHint && <div className="mac-setup-hint">
          <p>{setupHint}</p>
          <p role={setupError ? "alert" : "status"}>{setupStatus} {installRecovery ? "Нажмите на \"Возвращение к восстановлению\" и вернитесь к инструкции, чтобы продолжить установку." : "Для просмотра полных этапов или при входе в рабочий стол нажмите \"Возвращение к настройкам\"."}</p>
        </div>}
        <input ref={keyboard} className="mac-login-keyboard" type="text" autoComplete="off" autoCapitalize="none"
          autoCorrect="off" spellCheck={false}
          aria-label={"Загрузка клавиатуры. Нажмите F6, чтобы переключить инструмент, и нажмите Shift и Escape, чтобы вернуться к рабочей станции."}
          onKeyDown={guestKey}
          onBeforeInput={(e) => e.preventDefault()}
          onInput={(e) => { e.currentTarget.value = ""; }}
          onPaste={(e) => {
            e.preventDefault();
            const text = e.clipboardData.getData("text/plain");
            if (text.length > 256 || [...text].some((c) => !charKeys[c])) {
              setMessage("Пожалуйста, введите пароль на клавиатуре.");
              return;
            }
            for (const c of text) {
              const [code, shift] = charKeys[c];
              enqueue("key", { code, shift });
            }
          }} />
        <div ref={stage} className="mac-login-stage" data-zoom={zoomed ? "account" : "fit"}
          onPointerDown={(e) => {
            keyboard.current?.focus({ preventScroll: true });
            dragged.current = false;
            if (!zoomed || e.button !== 0 || !e.isPrimary) return;
            const el = e.currentTarget;
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
          }}
          onPointerMove={(e) => {
            const start = drag.current;
            if (!start || start.id !== e.pointerId || !(e.buttons & 1)) return;
            const dx = e.clientX - start.x, dy = e.clientY - start.y;
            if (!dragged.current && Math.hypot(dx, dy) < 5) return;
            dragged.current = true;
            const el = e.currentTarget;
            if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
            el.scrollLeft = start.left - dx;
            el.scrollTop = start.top - dy;
          }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; dragged.current = true; }}>
          {frame && <div className="mac-login-canvas" style={{
            width: Math.max(size.width, imageWidth), height: Math.max(size.height, imageHeight),
          }}>
            <img ref={imageRef} key={maintenance ? frameTarget?.geometry : undefined} alt={initialSetup ? installRecovery ? "Apple Airlines восстановила установку" : "Первая система установки Apple AirPods" : maintenance ? "Окончание установки или разрешения на пассажирские системы" : "Вход в экраны пассажирских самолетов Apple"} draggable={false} src={frame}
              style={{ width: imageWidth, height: imageHeight }}
              onLoad={(e) => {
                if (e.currentTarget.naturalHeight) setAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight);
                if (maintenance && frameTarget) shown.current = frameTarget;
              }} onClick={sendClick} />
          </div>}
        </div>
        {(visibleMessage || !frame) && <p className="mac-login-status" role={visibleMessage ? "alert" : "status"}>
          {visibleMessage || (initialSetup ? installRecovery ? "Я читаю изображение восстановления..." : "Впервые я читаю, как настраивается самолет..." : maintenance ? "Официально подтверждается, что окно системных разрешений..." : "Я подтверждаю, что вход в самолет...")}
        </p>}
        {!initialSetup && !maintenance && <p className="mac-login-help">{"Снимок с помощью снятия с помощью снятия с помощью снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия снятия"}</p>}
        </div>
      </div>, document.body)}
  </>;
}
