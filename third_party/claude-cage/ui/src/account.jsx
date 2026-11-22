import React, {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  Camera,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  Fingerprint,
  LockKeyhole,
  LogOut,
  Settings,
} from "lucide-react";
import { api, native, nativeAvailable, writeClipboard } from "./api";
import { getClientContext, isRemoteClient } from "./client-context.mjs";
import logo from "./logo.png";
import "./account.css";

const AccountContext = createContext(null);
export const useAccount = () => useContext(AccountContext);
const localDesktop = () => getClientContext().desktop_gateway && !isRemoteClient();
const trustedLogin = (action, password) => api("/client/trusted-login", {
  action, password, connection_id: getClientContext().connection_id,
});
const credentialPresent = (status) => status === "available" || status === "authentication_required";

export function AccountProvider({ children }) {
  const [account, setAccount] = useState(null);
  const [error, setError] = useState("");
  const [deviceCheck, setDeviceCheck] = useState(null);
  const deviceKey = JSON.stringify([account?.device_binding, account?.devices?.automatic, account?.devices?.biometric]);
  const deviceSupport = deviceCheck?.key === deviceKey ? deviceCheck.value : null;
  const [deviceNotice, setDeviceNotice] = useState("");
  const [recovery, setRecovery] = useState(null);
  const sequence = useRef(0);
  const refresh = async () => {
    const current = ++sequence.current;
    try {
      const value = await api("/account");
      if (sequence.current === current) {
        setAccount(value);
        setError("");
      }
      return value;
    } catch (e) {
      if (sequence.current === current) setError(e.message);
      throw e;
    }
  };
  const act = async (action, input = {}) => {
    const current = ++sequence.current;
    const value = await api(`/account/${action}`, input);
    const { recovery_key: recoveryKey, ...view } = value;
    if (recoveryKey) {
      // A status read started during this write must not replace its result or
      // discard the only response containing the newly generated secret.
      ++sequence.current;
      setRecovery({ key: recoveryKey, binding: view.device_binding, username: view.username, reset: action === "recovery-reset" });
      setAccount(view);
    } else if (action !== "logout" && sequence.current === current) setAccount(view);
    return value;
  };
  useEffect(() => {
    if (recovery && account && (recovery.binding !== account.device_binding || (!recovery.reset && !account.unlocked))) setRecovery(null);
  }, [account?.device_binding, account?.unlocked, recovery]);
  useEffect(() => {
    if (!account || deviceSupport !== null) return;
    if (!nativeAvailable()) { setDeviceCheck({ key: deviceKey, value: { supported: false } }); return; }
    let live = true;
    native("accountDevice", { operation: "status" })
      .then((value) => { if (live) setDeviceCheck({ key: deviceKey, value: value || { supported: false } }); })
      .catch(() => { if (live) setDeviceCheck({ key: deviceKey, value: { supported: false } }); });
    return () => { live = false; };
  }, [Boolean(account), deviceKey, deviceSupport]);
  const deviceAction = async (operation, kind) => {
    if (!deviceSupport?.device_status) throw new Error("После обновления текущего запуска приложений, пожалуйста, перезагрузите полный Cage и нажмите квитанцию.");
    try {
      await native("accountDevice", { operation, kind });
    } finally {
      // Failed enrollment may have revoked its server record. Reconcile both
      // sides after failures too, including a credential removed while open.
      await refresh();
      setDeviceCheck(null);
    }
  };
  useEffect(() => {
    let live = true,
      timer;
    const poll = async () => {
      try {
        await refresh();
      } catch {
        /* Keep the last state while disconnected. */
      }
      if (live) timer = setTimeout(poll, document.hidden ? 10000 : 2500);
    };
    const start = async () => {
      try {
        if (location.hash) {
          await api("/session", { token: location.hash.slice(1) });
          history.replaceState(null, "", location.pathname);
        }
        window.dispatchEvent(new Event("cage-session-ready"));
        if (live) await poll();
      } catch (e) {
        if (live) setError(e.message);
      }
    };
    const locked = () => {
      // A 423 can follow a controller restart or directory change. Do not
      // auto-unlock using the previous account's cached Keychain status.
      setDeviceCheck(null);
      setAccount((previous) =>
        previous ? { ...previous, unlocked: false } : previous,
      );
      refresh().catch(() => {});
    };
    start();
    window.addEventListener("cage-account-locked", locked);
    return () => {
      live = false;
      sequence.current++;
      clearTimeout(timer);
      window.removeEventListener("cage-account-locked", locked);
    };
  }, []);
  return (
    <AccountContext.Provider value={{ account, error, refresh, act, deviceSupport, deviceAction, deviceNotice, setDeviceNotice, recovery: recovery?.binding === account?.device_binding ? recovery : null, dismissRecovery: () => setRecovery(null), recheckDevices: () => setDeviceCheck(null) }}>
      {children}
    </AccountContext.Provider>
  );
}

export function AccountAvatar({ account, large = false }) {
  const initial = Array.from(
    account?.username?.trim() || "C",
  )[0].toLocaleUpperCase();
  return (
    <span
      className={`account-avatar ${large ? "large" : ""}`}
      aria-hidden="true"
    >
      {account?.avatar ? <img src={account.avatar} alt="" /> : initial}
    </span>
  );
}

export function MacOSAccountGate({ children }) {
  const { account, act } = useAccount();
  const [name, setName] = useState(account?.macos_guest_user || account?.username || "");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!account?.macos_account_host || account.macos_credentials_ready) return children;
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (password !== confirmation) { setError("Пароли не совпадают"); return; }
    setBusy(true); setError("");
    try { await act("prepare-macos", { username:name, password, confirm_password:confirmation }); setPassword(""); setConfirmation(""); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <main className="account-gate"><div className="account-brand"><img src={logo} alt="" />Cage</div><section className="account-entry">
    <h1>{"Настройка Cage для совместного использования с macOS"}</h1>
    <p className="account-entry-intro">{account.trusted_local ? "Прежде всего настройка пользовательского имени и пароля Cage, а затем продолжение установки." : "Введите текущий пароль Cage, чтобы подтвердить, что он используется в macOS-устройстве. Устройство сохранит имя пользователя и каталог пользователей."}</p>
    <form onSubmit={submit}><fieldset disabled={busy}>
      <label className="account-field">{"Имя пользователя"}<input required value={name} onChange={event => setName(event.target.value)} maxLength={31} pattern="[a-z][a-z0-9_]{0,30}" readOnly={Boolean(account.macos_guest_user)} autoComplete="username" /></label>
      <p className="field-help">{"Ключевые буквы начинаются с 1 х31 х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х х"}</p>
      <PasswordField label={account.trusted_local ? "Пароль" : "Современный пароль Cage"} value={password} onChange={setPassword} autoComplete={account.trusted_local ? "new-password" : "current-password"} />
      <PasswordField label={"Повтори пароль"} value={confirmation} onChange={setConfirmation} autoComplete={account.trusted_local ? "new-password" : "current-password"} />
      {error && <p role="alert" className="account-error">{error}</p>}
      <button className="primary account-submit" disabled={busy}>{busy ? "Сохранить..." : "Сохранить пароль и продолжить"}</button>
    </fieldset></form>
  </section></main>;
}

function PasswordField({
  label,
  value,
  onChange,
  autoComplete = "current-password",
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <span className="password-input">
        <input
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          required
          maxLength={1024}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={`${visible ? "Скрытые" : "Показать"}${label}`}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </span>
    </div>
  );
}

export function AccountGate({ children }) {
  const { account, error: connectionError, refresh, act, deviceSupport, deviceAction, setDeviceNotice, recovery } = useAccount();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [rememberLogin, setRememberLogin] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recovering, setRecovering] = useState(false);
  const automaticAttempt = useRef("");
  const gateAcknowledged = useRef(false);
  const trustedAttempt = useRef(false);
  const enterTrusted = async (action) => {
    setBusy(true); setError("");
    try { await trustedLogin(action); await refresh(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (account?.unlocked) { trustedAttempt.current = false; setRememberLogin(null); return; }
    if (!account || !localDesktop() || trustedAttempt.current || account.require_authentication) return;
    if (!(account.trusted_local || account.trusted_login)) return;
    trustedAttempt.current = true;
    void enterTrusted("resume");
  }, [account?.unlocked, account?.exists, account?.guest_system, account?.trusted_local, account?.trusted_login, account?.require_authentication]);
  useEffect(() => {
    if (!account || account.unlocked || connectionError || gateAcknowledged.current || !nativeAvailable()) return;
    // A working lock/setup screen is a valid upgraded UI. Waiting for the
    // user's password would incorrectly leave the native update unconfirmed.
    native("workbenchReady").then((accepted) => {
      if (accepted === true) gateAcknowledged.current = true;
    }).catch(() => {});
  }, [Boolean(account), account?.unlocked, connectionError]);
  useEffect(() => {
    const id = account?.devices?.automatic;
    if ((account?.trusted_login && localDesktop()) || !id || account.unlocked || account.require_authentication || !deviceSupport?.supported || deviceSupport.device_status?.automatic !== "available" || automaticAttempt.current === id) return;
    automaticAttempt.current = id;
    setBusy(true);
    deviceAction("unlock", "automatic").catch((e) => setError(e.message)).finally(() => setBusy(false));
  }, [account?.unlocked, account?.devices?.automatic, account?.require_authentication, deviceSupport]);
  if (recovery) return <RecoveryKeyScreen />;
  if (account?.unlocked) return children;
  if (recovering) return <AccountRecovery onBack={() => setRecovering(false)} onReset={() => { setRecovering(false); setPassword(""); setConfirmation(""); setRememberLogin(false); setError(""); }} />;
  const creating = account && !account.exists;
  const rememberThisDevice = rememberLogin ?? Boolean(creating || account?.trusted_login || account?.devices?.automatic);
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (creating && password !== confirmation) {
      setError("Пароли не совпадают");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await act(
        creating ? "create" : "unlock",
        creating
          ? { username, password, confirm_password: confirmation }
          : { password },
      );
      if (localDesktop()) {
        try {
          await trustedLogin(rememberThisDevice ? "enable" : "disable", password);
          await refresh();
        } catch (e) {
          setDeviceNotice(`Зарегистрировано,${rememberThisDevice ? "Помните, что я не могу запустить" : "Помните, что я не смог закрыть дверь."}：${e.message}Одновременно можно попробовать в "Настройки → Счет".`);
        }
      } else if (creating && rememberThisDevice && deviceSupport?.supported && deviceSupport.device_status) {
        try { await deviceAction("enable", "automatic"); }
        catch (e) { setDeviceNotice(`Уже создан учетный запись, помните, что вход не открылся:${e.message}Одновременно можно попробовать в "Настройки → Счет".`); }
      }
      setPassword("");
      setConfirmation("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="account-gate">
      <div className="account-brand">
        <img src={logo} alt="" />
        Cage
      </div>
      <section
        className="account-entry"
        aria-label={creating ? isRemoteClient() ? "Создание облачного аккаунта" : "Создание локального аккаунта" : "Разблокировать Cage"}
      >
        {creating ? (
          <img className="account-welcome-logo" src={logo} alt="" />
        ) : (
          account && <AccountAvatar account={account} large />
        )}
        <h1>
          {creating
            ? "Создай аккаунт Cage"
            : account
              ? `Привет, ${account.username}`
              : "Открываем Cage…"}
        </h1>
        <p className="account-entry-intro">
          {creating
            ? isRemoteClient() ? "Создай аккаунт, чтобы защитить рабочую среду и данные входа на удалённом хосте." : "Задай имя пользователя и пароль. Затем выбери систему для виртуальной машины."
            : account
              ? account.trusted_local ? "Рабочая среда" : "Введи пароль, чтобы вернуться в рабочую среду."
              : isRemoteClient() ? "Проверяем облачный аккаунт…" : "Проверяем локальный аккаунт…"}
        </p>
        {account?.background_running && (
          <div className="account-background">
            <i />{"Рабочая среда и задачи продолжают работать в фоне"}</div>
        )}
        {account?.trusted_local && <div className="account-trust-choice">
          <p>{localDesktop() ? "Доступ к рабочей зоне с помощью интеллектуального удостоверения доверия пользователей текущей системы." : "Пожалуйста, возвращайтесь к доверенному столу, чтобы установить пароль для учетной записи, и входите здесь."}</p>
          {localDesktop() && <button className="quiet-button" disabled={busy} onClick={() => enterTrusted("resume")}>{busy ? "Входим…" : "Вернуться в рабочую среду"}</button>}
        </div>}
        {account?.trusted_local && error && <p className="account-error" role="alert">{error}</p>}
        {account && !account.trusted_local && (
          <form onSubmit={submit}>
            <fieldset disabled={busy}>
              {creating && (
                <><label className="account-field">{"Имя пользователя"}<input
                    autoFocus
                    autoComplete="username"
                    maxLength={account.macos_account_host ? 31 : 40}
                    pattern={account.macos_account_host ? "[a-z][a-z0-9_]{0,30}" : undefined}
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={account.macos_account_host ? "Например, alex" : "Как к тебе обращаться?"}
                  />
                </label>
                {account.macos_account_host && <p className="field-help">{"Для macOS используй от 1 до 31 символа. Начни с латинской строчной буквы. Дальше можно использовать строчные буквы, цифры и подчёркивания."}</p>}</>
              )}
              <PasswordField
                label={creating ? "Пароль" : "Пароль"}
                value={password}
                onChange={setPassword}
                autoComplete={creating ? "new-password" : "current-password"}
              />
              {creating && (
                <PasswordField
                  label={"Повтори пароль"}
                  value={confirmation}
                  onChange={setConfirmation}
                  autoComplete="new-password"
                />
              )}
              {creating && account.macos_account_host && <p className="field-help">{"Пароль должен содержать от 8 до 256 символов английской раскладки."}</p>}
              {(error || connectionError) && (
                <p className="account-error" role="alert">
                  {error || connectionError}
                </p>
              )}
              {!creating && Object.values(deviceSupport?.device_status || {}).includes("missing") && (
                <p className="field-help" role="status">{"Ключевые удостоверения в текущем каталоге отсутствуют или недействительны. Пожалуйста, используйте пароль для разблокировки, а затем перейдите к \"Настройки → Аккаунты → Регистрация и разблокировка\"."}</p>
              )}
              {!creating && Object.values(deviceSupport?.device_status || {}).includes("unavailable") && (
                <p className="field-help" role="status">{"Временно не удается проверить систему ключевых цепей, пожалуйста, используйте пароль для разблокировки."}</p>
              )}
              {deviceSupport?.supported && !deviceSupport.device_status && (
                <p className="field-help" role="status">{"Текущий загрузчик приложения требует обновления и пока не может проверить состояние быстрого входа."}</p>
              )}
              {(localDesktop() || (creating && deviceSupport?.supported && deviceSupport.device_status)) && (
                <label className="account-device-option check-line">
                  <input type="checkbox" checked={rememberThisDevice} onChange={(e) => setRememberLogin(e.target.checked)} />
                  <span><strong>{localDesktop() ? "Запомнить вход" : "Зарегистрироваться"}</strong><small>{localDesktop() ? "Следующий запуск с этим системным пользователем откроет рабочую среду автоматически." : "В следующий раз Cage восстановит сессию автоматически."}</small></span>
                </label>
              )}
              {!creating && deviceSupport?.supported && credentialPresent(deviceSupport.device_status?.biometric) && account.devices?.biometric && (
                <button type="button" className="quiet-button account-submit" disabled={busy}
                  onClick={async () => {
                    setBusy(true); setError("");
                    try { await deviceAction("unlock", "biometric"); }
                    catch (e) { setError(e.message); }
                    finally { setBusy(false); }
                  }}>
                  <Fingerprint size={18} />{"Разблокировать через Touch ID"}</button>
              )}
              <button
                className="primary account-submit"
                disabled={busy || !password || (creating && (!username.trim() || (!localDesktop() && nativeAvailable() && deviceSupport === null)))}
              >
                {busy ? "Разблокируем…" : creating ? isRemoteClient() ? "Создание облачного аккаунта" : "Создание локального аккаунта" : "Разблокировать Cage"}
              </button>
              {!creating && <button type="button" className="text-button" onClick={() => { setPassword(""); setError(""); setRecovering(true); }}>{"Вы забыли пароль?"}</button>}
            </fieldset>
          </form>
        )}
        {!account && connectionError && (
          <>
            <p role="alert" className="account-error">
              {connectionError}
            </p>
            <button onClick={() => refresh().catch(() => {})}>{"Подключиться снова"}</button>
          </>
        )}
        <p className="account-local-note">
          <LockKeyhole size={14} />
          {isRemoteClient() ? "Сохранение учетных записей на текущем облачном хостинге" : "Счетные данные хранятся только на этом устройстве"}
        </p>
        {!account?.trusted_local && <p className="account-recovery-note">
          {creating
            ? "После регистрации генерируется ключ к восстановлению. Пожалуйста, сохраняйте его в пароль-менеджере, чтобы восстановить его, когда вы забыли пароль."
            : account?.recovery_ready ? "В случае забытия пароля можно использовать сохраненный ключ восстановления." : "В этом аккаунте не установлен ключ к восстановлению. Чтобы войти в систему, нажмите на настройку \"Настройка → Аккаунт\"."}
        </p>}
      </section>
      {nativeAvailable() && (
        <button
          className="text-button account-exit-app"
          onClick={() => native("quitNow").catch((e) => setError(e.message))}
        >
          {account?.background_running ? "Выйти из приложения, застройка продолжает работать" : "Выйти из Cage"}
        </button>
      )}
    </main>
  );
}

function RecoveryKeyScreen() {
  const { recovery, dismissRecovery } = useAccount();
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState("");
  return <main className="account-gate">
    <section className="account-entry account-recovery" aria-label={"Сохрани ключ восстановления"}>
      <h1>{recovery.reset ? "Ключ восстановления обновлён" : "Сохрани ключ восстановления"}</h1>
      <p className="account-entry-intro">{recovery.reset && "Пожалуйста, сохраняйте новый ключ восстановления."}{"Счет:"}{recovery.username}{"Ключ, который позволяет перезагрузить пароль и получить доступ к оригинальному материалу, пожалуйста, входите в безопасное местоположение в администраторе паролей или офлайн, и не делитесь этим другим."}</p>
      <label className="account-field">{"Восстановление ключей"}<textarea aria-label={"Восстановление ключей"} readOnly value={recovery.key} rows={4} spellCheck={false} autoComplete="off" onFocus={(event) => event.target.select()} /></label>
      <div className="account-recovery-actions">
        <button className="quiet-button" onClick={async () => {
          try { await writeClipboard(recovery.key); setNotice("Восстановленный ключ скопирован, пожалуйста, вставьте в менеджер паролей."); }
          catch { setNotice("Не удалось скопировать, пожалуйста, выберите полный ключ выше, чтобы скопировать и сохранить его вручную."); }
        }}>{"Копирование ключа восстановления"}</button>
        <button className="quiet-button" onClick={async () => {
          try {
            if (nativeAvailable()) {
              if (await native("saveRecoveryKey", { key: recovery.key })) setNotice("Восстановленные ключевые файлы сохранились, пожалуйста, храните их должным образом.");
              return;
            }
            const url = URL.createObjectURL(new Blob([recovery.key + "\n"], { type: "text/plain;charset=utf-8" }));
            const link = document.createElement("a"); link.href = url; link.download = "Восстановление ключа.txt"; link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setNotice("Пожалуйста, подтвердите, что файлы с восстановленным ключом были сохранены в безопасном месте.");
          } catch { setNotice("Не удалось сохранить файлы, пожалуйста, перепробуйте или скопируйте полный ключ в менеджер паролей."); }
        }}>{"Скачать файлы ключей"}</button>
      </div>
      {notice && <p className="field-help" role="status">{notice}</p>}
      <p className="field-help">{"Полный ключ отображается только здесь. После закрытия или обновления, проверяемый пароль аккаунта воспроизводится; после воспроизведения старый ключ недействителен."}{recovery.reset && "Оригинальные данные и состояние входа Клауда сохранились, Cage помнит, что я и QuickLock были закрыты, пожалуйста, перезагрузить их с новым паролем."}</p>
      <label className="account-device-option check-line"><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} /><span>{"Я сохранил ключ к восстановлению."}</span></label>
      <button className="primary account-submit" disabled={!saved} onClick={dismissRecovery}>{recovery.reset ? "Возвращение в систему" : "Продолжайте использовать Cage"}</button>
    </section>
  </main>;
}

function AccountRecovery({ onBack, onReset }) {
  const { account, act } = useAccount();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <main className="account-gate">
    <section className="account-entry account-recovery" aria-label={"Восстановление счета"}>
      <h1>{"Сброс пароля по ключу восстановления"}</h1>
      <p className="account-entry-intro">{"Для "}{account.username}{" Составление нового пароля, сохранение оригинальных данных и состояния входа в Клод."}</p>
      {account.recovery_ready ? <form onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        if (password !== confirmation) { setError("Пароли не совпадают"); return; }
        setBusy(true); setError("");
        try { await act("recovery-reset", { recovery_key: code, password, confirm_password: confirmation }); onReset(); }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
      }}><fieldset disabled={busy}>
        <label className="account-field">{"Сохранившийся ключ к восстановлению"}<textarea aria-label={"Сохранившийся ключ к восстановлению"} autoFocus required value={code} onChange={(event) => setCode(event.target.value)} rows={4} maxLength={256} autoComplete="off" spellCheck={false} /></label>
        <PasswordField label={"Новый пароль"} value={password} onChange={setPassword} autoComplete="new-password" />
        <PasswordField label={"Подтверждение нового пароля"} value={confirmation} onChange={setConfirmation} autoComplete="new-password" />
        <p className="field-help">{"После перезагрузки ключи будут заменены и восстановлены, и старые ключи не работают."}</p>
        {error && <p className="account-error" role="alert">{error}</p>}
        <button className="primary account-submit" disabled={!code.trim() || !password || !confirmation}>{busy ? "- Ремонт..." : "Сбросить пароль"}</button>
      </fieldset></form> : <p className="field-help" role="status">{"Ключ к восстановлению не установлен в данном аккаунте. Пожалуйста, используйте оригинал пароль или открытый короткий логин, а затем перейдите к настройке \"Настройка → Аккаунт\". Если все способы разблокировки не доступны, криптовалюты не могут быть восстановлены в настоящее время; существующие данные будут сохранены."}</p>}
      <button className="text-button account-submit" disabled={busy} onClick={onBack}>{"Возвращение пароля"}</button>
    </section>
  </main>;
}

function AccountRecoverySettings({ disabled, onDirty }) {
  const { account, act } = useAccount();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { onDirty(Boolean(password)); }, [password]);
  useEffect(() => () => onDirty(false), []);
  return <section className="account-device-settings" aria-label={"Восстановление счета"}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true); setError("");
      try { await act("recovery-generate", { password }); setPassword(""); }
      catch (e) { setError(e.message); }
      finally { setBusy(false); }
    }}><fieldset disabled={disabled || busy}>
      <h4>{"Восстановление ключей"}</h4>
      <p className="field-help">{account.recovery_ready ? "Установлено. При забвении пароля можно использовать сохраненный ключ восстановления в странице входа. После регенерации старый ключ недействителен." : "Пока не установлено. Пожалуйста, добавьте и сохраните его в безопасном режиме, чтобы он мог восстановить свои первоначальные данные и состояние входа, когда вы забыли пароль."}</p>
      <PasswordField label={"Проверьте пароль счета до получения ключа"} value={password} onChange={setPassword} autoComplete="current-password" />
      {error && <p className="account-error" role="alert">{error}</p>}
      <button className="quiet-button" disabled={!password}>{busy ? "- Я думаю, что это..." : account.recovery_ready ? "Регенерация ключей к восстановлению" : "Создание ключей к восстановлению"}</button>
    </fieldset></form>
  </section>;
}

export function AccountMenu({ onSettings, onConfirm, onStatus, busy }) {
  const { account, act, deviceNotice, setDeviceNotice } = useAccount();
  useEffect(() => {
    if (deviceNotice) { onStatus(deviceNotice); setDeviceNotice(""); }
  }, [deviceNotice]);
  const [open, setOpen] = useState(false);
  const root = useRef();
  useEffect(() => {
    if (!open) return;
    root.current.querySelector('[role="menuitem"]').focus();
    const dismiss = (event) => {
      if (
        event.key === "Escape" ||
        (event.type === "click" && !root.current?.contains(event.target))
      ) {
        if (event.key === "Escape") root.current?.querySelector(".account-trigger")?.focus();
        setOpen(false);
      }
    };
    window.addEventListener("click", dismiss);
    window.addEventListener("keydown", dismiss);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("keydown", dismiss);
    };
  }, [open]);
  const perform = async (action) => {
    setOpen(false);
    if (
      action === "logout" &&
      !(await onConfirm({
        title: isRemoteClient() ? "Выйти из облачных аккаунтов?" : "Выйти из местных счетов?",
        body: "Это приостановит работу в окружающей среде и баке, а также блокирует регистрационные удостоверения.",
        confirm: "Прекратить экологию и выйти из счета",
      }))
    )
      return;
    try {
      await act(action);
    } catch (e) {
      onStatus(e.message);
    }
  };
  return (
    <div className="account-menu-root" ref={root}>
      <button
        className="account-trigger"
        aria-label={`Счетный список,${account.username}`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(!open)}
      >
        <AccountAvatar account={account} />
        <span className="account-trigger-name">
          <strong>{account.username}</strong>
          <small>{account.trusted_local ? "Доверенный источник" : isRemoteClient() ? "Облачные счета" : "Местные счета"}</small>
        </span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="account-menu" role="menu" aria-label={isRemoteClient() ? "Меню облачных аккаунтов" : "Меню местных счетов"}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll("button:enabled")];
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(items.indexOf(event.target) + step + items.length) % items.length].focus();
          }}
        >
          <div className="account-menu-label">{"Твой Кейдж."}</div>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSettings("account");
            }}
          >
            <Settings size={16} />{"Настройки"}</button>
          {account.trusted_local ? <button role="menuitem" onClick={() => { setOpen(false); onSettings("account"); }}>
            <LockKeyhole size={16} />{" Пароль"}</button> : <>
          <div className="account-menu-divider" />
          <button role="menuitem" onClick={() => perform("lock")}>
            <LockKeyhole size={16} />{"Закрыть Кейдж"}<small>{"Миссия продолжается"}</small>
          </button>
          <button
            role="menuitem"
            disabled={busy}
            onClick={() => perform("logout")}
          >
            <LogOut size={16} />{"Выход из счета"}</button></>}
        </div>
      )}
    </div>
  );
}

export function AccountSettings({ busy: environmentBusy, onDirty }) {
  const { account, act, refresh } = useAccount();
  const [name, setName] = useState(account.username),
    [avatar, setAvatar] = useState(account.avatar || "");
  const [oldPassword, setOldPassword] = useState(""),
    [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [feedbackTarget, setFeedbackTarget] = useState("profile");
  const [recoveryDirty, setRecoveryDirty] = useState(false);
  const file = useRef();
  const changed =
    name !== account.username || avatar !== (account.avatar || "");
  useEffect(() => {
    onDirty?.(changed || Boolean(oldPassword || password || confirmation) || recoveryDirty);
  }, [changed, oldPassword, password, confirmation, recoveryDirty]);
  useEffect(() => () => onDirty?.(false), []);
  const upload = async (event) => {
    setFeedbackTarget("profile");
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    if (
      selected.size > 2 * 1024 * 1024 ||
      !["image/png", "image/jpeg"].includes(selected.type)
    ) {
      setError("Выберите PNG или JPEG изображения размером не более 2 МБ.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAvatar(reader.result);
      setError("");
      setMessage("");
    };
    reader.readAsDataURL(selected);
  };
  const save = async (event, changingPassword = false) => {
    event.preventDefault();
    if (busy) return;
    setFeedbackTarget(changingPassword ? "password" : "profile");
    if (changingPassword && password !== confirmation) {
      setError("Пароли не совпадают");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (changingPassword && account.trusted_local) {
        await trustedLogin("protect", password);
        await refresh();
        setPassword(""); setConfirmation("");
        setMessage("Установленный пароль, следующий раз, когда вы открываете Cage, используйте пароль для входа в систему.");
        return;
      }
      const value = await act(
        changingPassword ? "password" : "profile",
        changingPassword
          ? {
              old_password: oldPassword,
              password,
              confirm_password: confirmation,
            }
          : { username: name, avatar },
      );
      if (changingPassword) {
        setOldPassword("");
        setPassword("");
        setConfirmation("");
        setMessage(value.macos_password_pending ? "Код Cage изменен. Код пассажира должен быть синхронизирован, а при следующем запуске он должен быть автоматически перепробован; для завершения синхронизации предыдущего пассажира может понадобиться оригинальный код." : "Коды изменены, а состояние входа в приложение остается неизменным");
      } else {
        setName(value.username);
        setAvatar(value.avatar || "");
        setMessage("Сохранение учетных записей");
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const feedback = (
    <>
      {error && (
        <p className="account-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="account-saved" role="status">
          <Check size={15} />
          {message}
        </p>
      )}
    </>
  );
  if (account.macos_account_host && account.guest_system === "macos" && !account.macos_credentials_ready) return <MacOSAccountGate />;
  return (
    <div className="account-settings">
      <div className="section-title">
        <h3>{"Аккаунт"}</h3>
        <p>{"И я хочу, чтобы ты выглядела как ты."}</p>
      </div>
      <form onSubmit={(event) => save(event)}>
        <fieldset disabled={busy || environmentBusy}>
          <div className="account-profile-heading">
            <AccountAvatar account={{ username: name, avatar }} large />
            <div>
              <button
                type="button"
                className="quiet-button"
                onClick={() => file.current.click()}
              >
                <Camera size={16} />{"Изменение головы"}</button>
              {avatar && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setAvatar("")}
                >{"Восстановление по умолчанию"}</button>
              )}
              <p className="field-help">{"PNG или JPEG, не более 2 МБ, автоматически разрезаются."}</p>
            </div>
          </div>
          <input
            ref={file}
            type="file"
            accept="image/png,image/jpeg"
            hidden
            onChange={upload}
            aria-label={"Выбор изображений"}
          />
          <label className="account-field">{"Имя пользователя"}<input
              value={name}
              maxLength={40}
              autoComplete="username"
              onChange={(e) => setName(e.target.value)}
              required
              readOnly={account.macos_username_bound}
            />
          </label>
          {account.macos_username_bound && <p className="field-help">{"Имя пользователя уже используется в macOS-хостингах, и оно сохраняется для продолжения использования оригинальных учетных записей и файлов."}</p>}
          <button
            className="primary"
            disabled={!changed || !name.trim() || busy}
          >
            <Check size={16} />{"Сохранение информации"}</button>
        </fieldset>
      </form>
      {feedbackTarget === "profile" && feedback}
      <div className="account-section-divider" />
      <form onSubmit={(event) => save(event, true)}>
        <fieldset disabled={busy || environmentBusy}>
          <h4>{"Пароль"}</h4>
          <p className="field-help">{"Изменение пароля не удалит состояние входа Клода."}{account.macos_credentials_ready ? "Cage использует пароль macOS, который будет синхронизироваться после последующего запуска." : "В случае забытия пароля можно перезагрузить сохраненный ключ восстановления на странице входа."}
          </p>
          {!account.trusted_local && <PasswordField
            label={"Современный пароль"}
            value={oldPassword}
            onChange={setOldPassword}
          />}
          <PasswordField
            label={"Новый пароль"}
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
          />
          <PasswordField
            label={"Подтверждение нового пароля"}
            value={confirmation}
            onChange={setConfirmation}
            autoComplete="new-password"
          />
          <button
            className="quiet-button"
            disabled={busy || (!account.trusted_local && !oldPassword) || !password || !confirmation}
          >
            {account.trusted_local ? "Пароль и закрытие отключения учетной записи" : "Изменение пароля"}
          </button>
        </fieldset>
      </form>

      {feedbackTarget === "password" && feedback}
      {!account.trusted_local && <AccountRecoverySettings disabled={busy || environmentBusy} onDirty={setRecoveryDirty} />}
      {localDesktop() && !account.trusted_local && <TrustedDeviceSettings />}
      {!account.trusted_local && <AccountDeviceSettings />}
      <p className="account-settings-note">
        <LockKeyhole size={15} />
        {isRemoteClient() ? "Аккаунты, данные о приложениях и регистрационные удостоверения хранятся на текущем облачном хостинге." : "Местный счет, постоянная рабочая среда. Информация и удостоверения не подходят на серверы Cage."}
      </p>
    </div>
  );
}

function TrustedDeviceSettings() {
  const { account, refresh } = useAccount();
  const enabled = Boolean(account.trusted_login || account.devices?.automatic);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const update = async (event) => {
    event.preventDefault();
    setBusy(true); setMessage("");
    try {
      await trustedLogin(enabled ? "disable" : "enable", password);
      setPassword("");
      await refresh();
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  };
  return <form onSubmit={update}>
    <fieldset disabled={busy}>
      <h4>{"Запомнить вход"}</h4>
      <p className="field-help">{enabled ? "Уверенный компьютер будет автоматически входить в следующий раз, когда пользователь использует текущую систему." : "Проверяйте пароль учетной записи, доверяя этому компьютеру, и в следующий раз, когда он будет открыт с текущим пользователем системы, он будет автоматически входить в него."}</p>
      {!enabled && <PasswordField label={"Проверяйте пароль счета"} value={password} onChange={setPassword} autoComplete="current-password" />}
      <button className="quiet-button" disabled={!enabled && !password}>{enabled ? "Закройте, помните меня." : "Поверьте этому компьютеру."}</button>
      {message && <p className="account-error" role="alert">{message}</p>}
    </fieldset>
  </form>;
}

function AccountDeviceSettings() {
  const { account, deviceSupport, deviceAction, recheckDevices } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  if (!deviceSupport?.supported) return null;
  if (!deviceSupport.device_status) return <section className="account-device-settings" aria-label={"Вход и разблокировка"}>
    <h4>{"Вход и разблокировка"}</h4>
    <p className="field-help" role="status">{"Текущий запускатель приложений нуждается в обновлении и не может проверить состояние быстрого входа. Пожалуйста, перезагрузить полный Cage после установки приложений; имеющиеся разрешения сохранены."}</p>
  </section>;
  const states = deviceSupport.device_status || {};
  const description = (kind, fallback) => states[kind] === "missing"
    ? "Документы в текущем каталоге отсутствуют или недействительны, пожалуйста, откройте."
    : states[kind] === "unavailable"
      ? "Временно не удалось проверить системные ключевые строки, авторизованные записи сохранены."
      : states[kind] === "authentication_required"
        ? "Документы требуют подтверждения через Touch ID, и при разблокировании они просят отпечатки пальцев."
        : fallback;
  const change = async (kind, enabled) => {
    setBusy(true); setError(""); setMessage("");
    try {
      await deviceAction(enabled ? "enable" : "disable", kind);
      setMessage(enabled ? "Открыто, разблокированные удостоверения хранятся в систематических ключевых рядах Mac." : "Завершены лицензии на быстрый доступ");
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  return <section className="account-device-settings" aria-label={"Вход и разблокировка"}>
    <h4>{"Вход и разблокировка"}</h4>
    {!localDesktop() && <label className="account-device-option check-line">
      <input type="checkbox" checked={Boolean(account.devices?.automatic) && states.automatic === "available"} disabled={busy || states.automatic === "unavailable"}
        onChange={(event) => change("automatic", event.target.checked)} />
      <span><strong>{"Зарегистрироваться"}</strong><small>{description("automatic", "Возобновить прямой доступ. После ручной блокировки все еще требуется отпечатки пальцев или пароль.")}</small></span>
    </label>}
    <label className="account-device-option check-line">
      <input type="checkbox" checked={Boolean(account.devices?.biometric) && credentialPresent(states.biometric)} disabled={busy || states.biometric === "unavailable" || (!deviceSupport.biometric_available && !credentialPresent(states.biometric))}
        onChange={(event) => change("biometric", event.target.checked)} />
      <span><strong>{"Разблокировать через Touch ID"}</strong><small>{description("biometric", deviceSupport.biometric_available ? "После ручной блокировки, вход через системный проверка отпечатков пальцев." : "Пожалуйста, нажмите Touch ID в настройках системы macOS.")}</small></span>
    </label>
    {Object.values(states).includes("unavailable") && <button type="button" className="quiet-button" disabled={busy} onClick={recheckDevices}>{"Возобновить проверку входа"}</button>}
    <p className="field-help">{"Выход с учетной записи отменяет разрешение на быстрый вход в устройство."}</p>
    {error && <p className="account-error" role="alert">{error}</p>}
    {message && <p className="account-saved" role="status">{message}</p>}
  </section>;
}
