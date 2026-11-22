import React, { useEffect, useRef, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { useAccount } from "./account";
import { MacOSLogin } from "./macos-login";
import { DiagnosticSettings } from "./diagnostics.jsx";
import { ScreenSharingChecks } from "./macos-screen-sharing";
import { Modal } from "./modal";
import "./initialization.css";

const steps = [
  { id: "screen", label: "Запись окна", hint: "Откройте регистрационный переключатель в окне Cage Guest Window. Если нацелена на \"выйти и снова открыть\", то нацелитесь на это." },
  { id: "input", label: "Помощные функции", hint: "Откройте переключатель вспомогательных функций в Cage Guest Window, позволяющий Cage управлять окнами." },
  { id: "projects", label: "Расширение файловой системы", hint: "Откройте два переключателя macFUSE и macFUSE (local), чтобы получить доступ к выбранным проектам на пассажирском самолете." },
  { id: "sharing", label: "Обмен экранами", hint: "В \"Системные настройки → Общие → Общие\" открывается \"Скриншовое обмен\" и позволяет пользователям текущего обычного пассажирского аппарата получить доступ. После подтверждения, что переключение открыто, нажмите \"Открыто, перепроверено\". Cage попытается подключить к сервису обмена экранами пассажирского аппарата." },
];

export function MacOSFirstSetup() {
  const { account, refresh } = useAccount();
  const [permissionPage, setPermissionPage] = useState("screen");
  const [state, setState] = useState(null);
  const [permissions, setPermissions] = useState({});
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [desktopWaiting, setDesktopWaiting] = useState(false);
  const [completionFailed, setCompletionFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [diagnostics, setDiagnostics] = useState(false);
  const [details, setDetails] = useState(false);
  const current = useRef({ account, refresh });
  current.current = { account, refresh };
  const control = useRef({ active: false, inFlight: false, started: false, finished: false, measured: false, waitingSince: 0, requested: "", pending: "" });

  async function request(action) {
    const lifecycle = action === "start" || action === "stop";
    const signal = AbortSignal.timeout(action === "finish" ? 60000 : 30000);
    let result;
    try {
      result = await api(lifecycle ? `/${action}` : "/macos/first-setup", action === "start" ? { guest_system: "macos" } : action === "stop" ? {} : { action }, undefined, {}, { signal });
    } catch (e) {
      if (signal.aborted) throw new Error("Ожидание ответа пассажира зашло в прошлое. Пожалуйста, перепроверьте состояние, чтобы подтвердить, что только что завершенная операция продолжается.");
      // A finish response can be lost after the server has closed this entry.
      if (e.status === 410) await current.current.refresh();
      throw e;
    }
    if (result.error) throw new Error(result.error);
    return result;
  }

  // Automatic probes, page changes and explicit retries share one operation slot.
  // A failed probe retains the previous display but cannot advance the workflow.
  async function check() {
    const c = control.current;
    if (c.inFlight || !c.active) return;
    c.inFlight = true;
    setBusy(true);
    try {
      const next = await api("/status", undefined, undefined, {}, { signal: AbortSignal.timeout(15000) });
      if (!c.active) return;
      setState(next);
      const credentialsPending = current.current.account.macos_password_pending;
      if ((!next.vm_running || credentialsPending) && !next.job?.running && !next.job?.error && !next.job?.canceled && !c.started) {
        c.started = true;
        setBusy(true);
        try { await request("start"); }
        catch (e) { if (c.active) setError(e.message); }
        return;
      }
      if (!next.ready || next.job?.running || credentialsPending) { setReadError(""); setDesktopWaiting(false); return; }
      let measured;
      try { measured = await request("permissions"); }
      catch (e) {
        // Right after boot the guest is still signing in its ordinary user;
        // its window helper starts with the desktop. That is progress, not a failure.
        c.waitingSince ||= Date.now();
        if (!c.measured && Date.now() - c.waitingSince < 5 * 60 * 1000) { if (c.active) { setReadError(""); setDesktopWaiting(true); } return; }
        if (c.active) setDesktopWaiting(false);
        throw e;
      }
      if (!c.active) return;
      c.measured = true;
      setDesktopWaiting(false);
      setReadError("");
      setPermissions(measured);
      const pending = steps.find(({ id }) => !measured[id]);
      const requestKey = pending?.id === "projects" ? `projects:${Boolean(measured.project_install_required)}` : pending?.id;
      if (pending && c.pending !== pending.id) {
        c.pending = pending.id;
        setPermissionPage(pending.id);
      }
      if (measured.managed_credential && pending && c.requested !== requestKey) {
        c.requested = requestKey;
        setPermissionPage(pending.id);
        setBusy(true);
        try { await request(pending.id); setError(""); }
        catch (e) { if (c.active) setError(e.message); }
      }
      if (!pending && !c.finished) {
        c.finished = true;
        setBusy(true);
        try { await request("finish"); if (c.active) await current.current.refresh(); }
        catch (e) { if (c.active) { setCompletionFailed(true); setError(e.message); } }
      }
    } catch (e) { if (c.active) setReadError(e.name === "TimeoutError" ? "Прочитать состояние пассажирского самолета перешло время. Пожалуйста, перепроверьте состояние; прогресс в установке будет сохранен." : e.message); }
    finally { c.inFlight = false; if (c.active) setBusy(false); }
  }

  useEffect(() => {
    const c = control.current;
    c.active = true;
    let timer;
    async function poll() {
      await check();
      if (c.active) timer = setTimeout(poll, 2000);
    }
    poll();
    window.cageWorkbenchAction = async command => {
      if (command === "closeTab") document.dispatchEvent(new Event("cage-close-modal"));
      if (command === "quit") await native("quitNow");
    };
    window.cageEditAction = () => false;
    if (nativeAvailable()) native("workbenchReady").catch(() => {});
    return () => { c.active = false; clearTimeout(timer); delete window.cageWorkbenchAction; delete window.cageEditAction; };
  }, []);

  async function act(action) {
    const c = control.current;
    if (c.inFlight) return;
    c.inFlight = true;
    if (action === "stop") c.started = true;
    if (steps.some(({ id }) => id === action)) { setPermissionPage(action); c.requested = action === "projects" ? `projects:${Boolean(permissions.project_install_required)}` : action; }
    setBusy(true); setError("");
    try {
      await request(action);
      if (action === "finish") { await current.current.refresh(); setCompletionFailed(false); }
    } catch (e) {
      if (action === "finish") setCompletionFailed(true);
      setError(e.message);
    } finally { c.inFlight = false; if (c.active) { setBusy(false); void check(); } }
  }

  const pending = steps.find(({ id }) => !permissions[id]);
  const selected = steps.find(({ id }) => id === permissionPage);
  const projectInstallation = permissionPage === "projects" && permissions.project_install_required;
  const selectedHint = projectInstallation ? "После завершения установки и разрешения администратора на установку официального установщика macFUSE на пассажирском самолете. После завершения установки, Cage открывает настройки расширения файловой системы, затем запускает два переключателя." : selected.hint;
  const running = Boolean(state?.job?.running);
  const canOperate = Boolean(state?.vm_running && !running && !busy);
  const canFinish = Boolean(state?.ready && !account.macos_password_pending && !pending && !readError);
  const progress = !state ? "Я читаю прогресс установки..." : running ? state.job.message || "В процессе запуска и конфигурации виртуального Mac..." :
    account.macos_password_pending ? "Пароль пассажира еще не синхронизирована, пожалуйста, продолжайте авторизовать после повторной попытки синхронизации." : !state.vm_running ? "Виртуальный Mac еще не запущен, и можно продолжать с имеющихся дисков." :
    !state.ready ? "Виртуальный Mac запускается, ожидает подключения пассажира. Если вы остановились на экране входа, пожалуйста, включите экраны пассажира, чтобы завершить вход." :
    desktopWaiting ? "Виртуальный Mac заканчивает свой первый запуск и запускает рабочий стол, и обычно занимает 1 минуту и 3 минуты." :
    readError ? "Временно не удается подтвердить состояние разрешений, показаны результаты для справки." :
    pending ? `В настоящее время необходимо подтвердить:${pending.label}"После завершения Cage автоматически проверяет и продолжает.` :
    completionFailed ? "Четыре разрешения были проверены, а завершение последней установки не завершено." : "Четыре разрешения были подтверждены и сохраняются в настройке; затем продолжаются разрешения на рабочие зоны и проверка подключения к Интернету.";
  const sharingControls = <>
    <button type="button" disabled={!canOperate} onClick={() => act("sharing")}>{busy ? "Я работаю над..." : "Откройте настройки для обмена экранами"}</button>
    <button type="button" className="primary" disabled={!canOperate} onClick={() => act("confirm-sharing")}>{busy ? "Я проверяю..." : "Открыто, проверено"}</button>
  </>;
  const controls = pending?.id === "sharing" ? sharingControls : <button type="button" className="primary" disabled={!canOperate} onClick={() => act(pending?.id || permissionPage)}>
    {busy ? "Я работаю над..." : projectInstallation ? "Открыть MacFUSE" : `Откройте${pending?.label || selected.label}`}
  </button>;
  const failure = error || readError || (!running && state?.job?.error) || (!state?.ready && state?.environment_update_error);

  return <main className="initialization"><section className="initialization-content mac-setup-content">
    <div className="initialization-title"><p className="mac-setup-eyebrow">{"Установка и проверка - системные разрешения macOS"}</p><h1>{"Систематические лицензии для завершения виртуального Mac"}</h1>
      <p>{"Файлы установки и диски пассажира сохранились. Следующие четыре лицензии выполнены в виртуальном Mac, и каждое подтверждение будет автоматически продолжено. Обмен экраном будет проверять, включена ли служба и действительно подключена."}</p></div>
    <ol className="mac-setup-checklist" aria-label={"Удостоверение системного прогресса"}>
      {steps.map(({ id, label }, index) => <li key={id} data-complete={Boolean(permissions[id])} aria-current={pending?.id === id ? "step" : undefined}>
        <span className="mac-setup-marker">{permissions[id] ? <Check size={16} aria-hidden="true" /> : index + 1}</span>
        <span>{label}</span><small>{permissions[id] ? "Проверено" : pending?.id === id ? "Ожидается подтверждения" : "Позже подтверждено"}</small>
      </li>)}
    </ol>
    <section className="initialization-operation mac-setup-task" aria-label={"Действующие шаги"}>
      <h2>{!state?.ready ? "Подключение к виртуальному Mac" : pending ? `Подтверждение${pending.label}` : "Завершение системной настройки"}</h2>
      <p role="status">{busy && <LoaderCircle size={16} className="spin" aria-hidden="true" />} {progress}</p>
      {pending && state?.ready && <><p>{selectedHint}</p>
        {pending.id === "projects" && permissions.projects_error && <p>{permissions.projects_error}</p>}
        {pending.id === "sharing" && <ScreenSharingChecks checks={permissions.sharing_checks} summary={permissions.sharing_summary} />}
      </>}
      <div className="initialization-recovery">
        {state && !running && (!state.ready || account.macos_password_pending || state.job?.error) && <button className="primary" disabled={busy} onClick={() => act("start")}>{account.macos_password_pending ? "Перепробовать пароль синхронизатора" : "Продолжайте запускать и подключаться"}</button>}
        {pending && state?.ready && controls}
        {completionFailed && <button className="primary" disabled={busy || !canFinish} onClick={() => act("finish")}>{"Перепробовать заканчивать настройки"}</button>}
        <button disabled={busy || running} onClick={() => void check()}>{"Проверка состояния"}</button>
      </div>
      {running && <button disabled={busy} onClick={() => act("stop")}>{"Прекратить текущую работу и сохранить прогресс"}</button>}
      {state?.vm_running && <MacOSLogin initialSetup autoOpen={Boolean(permissions.managed_credential)} managedCredential={permissions.managed_credential} disabled={!canOperate}
        label={"Откройте картинку пассажирского самолета"} setupActions={controls} setupHint={`${selectedHint} В случае запроса администратора, пользовательское имя заполняется в cagesetup; после выбранной рамки паролей можно нажать "Заполнить авторизованный пароль".`}
        setupStatus={failure || progress} setupError={Boolean(failure)} />}
    </section>
    {failure && <section className="initialization-notice" role="alert"><h2>{"Этот шаг еще не завершен."}</h2><p>{failure}</p><p>{"Прогресс в установке будет сохранен. Вы можете снова открыть страницу текущих настроек или продолжить проверку состояния."}</p></section>}
    <details className="mac-setup-help"><summary>{"Администраторские пароли и помощь в установке страницы"}</summary>
      <p>{"Заполните имя пользователя, когда система требует администрирования "}<strong>cagesetup</strong>，{account.macos_password_pending ? "Возможно, вам понадобится пароль первоначального пассажира, прежде чем синхронизировать пароль." : account.macos_credentials_ready ? "Пароль идентична с аккаунтом Cage." : "Выберите пароль в окне в экране пассажира, а затем нажмите \"Заполните авторизованный пароль\"."}{"Вы подтверждаете, что разрешение продолжается; этот временный администратор прекращается использование в конце."}</p>
      <p>{"Ручной вход в расширенную файловую систему: клиент \"Системные настройки → Общие → Зарегистрированы с расширением → Расширенные по категории → Файловая система\" , открывая macFUSE и macFUSE (local)  ⁇ ."}</p>
      <p>{"Руковой вход в общий экран: пассажирский аппарат \"Системные настройки → Общие → Общие\", открывает \"Общий экран\" и позволяет пользователям обычных пассажирских аппаратов."}</p>
      <div className="initialization-recovery">{steps.map(({ id, label }) => <button key={id} disabled={!canOperate} onClick={() => act(id)}>{"Вновь открыть"}{label}</button>)}</div>
    </details>
    <p className="mac-setup-retention">{"После завершения системного разрешения также будет подтверждено, что совместные рабочие зоны и сетевое отделение."}</p>
    <div className="initialization-support"><button className="text-button" onClick={() => setDetails(true)}>{"Смотрите подробности операций"}</button><button className="text-button" onClick={() => setDiagnostics(!diagnostics)}>{"Дневник и диагноз"}</button></div>
    {diagnostics && <DiagnosticSettings />}
    {details && <Modal title={"Система настройки операций"} onClose={() => setDetails(false)}><div className="modal-body"><p>{progress}</p>{failure && <p role="alert">{failure}</p>}<pre className="job-log">{state?.job?.log || "В текущем этапе нет дополнительных операционных журналов."}</pre></div></Modal>}
  </section></main>;
}
