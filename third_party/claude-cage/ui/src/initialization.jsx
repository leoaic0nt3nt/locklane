import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, LoaderCircle, ShieldCheck } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { isRemoteClient } from "./client-context.mjs";
import { MacOSAccountGate, useAccount } from "./account";
import { GuestSystemPicker, HostCloneSummary, validGuestChoice } from "./guest-system-picker";
import { InitializationStorage } from "./initialization-storage";
import { GuestProfileOptions, guestOptionsForSystem } from "./guest-profile";
import { ProxySettings } from "./proxy-settings";
import { SetupProgress } from "./setup-progress";
import { DiagnosticSettings } from "./diagnostics.jsx";
import { MacOSFirstSetup } from "./macos-first-setup";
import { InitializationProjectApproval } from "./macos-project-approval";
import { InitializationChecks, InitializationDetails } from "./initialization-checks";
import { MacOSLogin } from "./macos-login";
import { Modal } from "./modal";
import { SafetyMessage } from "./safety-message";
import { bindDetectedMacOSExit } from "./safety";
import { needsProxySetup } from "./onboarding-state.mjs";
import { networkState } from "./safety-state.mjs";
import { useSSHNavigation } from "./remote-hosts";
import logo from "./logo.png";
import "./initialization.css";

const steps = [["system", "Система и хранилище"], ["proxy", "Сетевой прокси"], ["install", "Установка и проверка"]];

function InitializationFrame({ children }) {
  return <main className="initialization"><header className="initialization-brand"><img src={logo} alt="" /><strong>Cage</strong><span>{"Первоначальная настройка"}</span></header>{children}</main>;
}

export function InitializationGate({ children }) {
  const { account } = useAccount();
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const remote = isRemoteClient();
  useEffect(() => {
    if (remote) return;
    let live = true;
    setError("");
    (async () => {
      const next = await api("/environment/initialization");
      if (next.required && !next.tracked && !next.started && !account?.initial_mac_setup) await api("/environment/initialization", { action: "begin" });
      if (live) setState(next);
    })().catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, [remote, attempt, account?.initial_mac_setup]);
  if (remote) return children;
  if (account?.initial_mac_setup) return <MacOSAccountGate><MacOSFirstSetup /></MacOSAccountGate>;
  if (error) return <InitializationFrame><section className="initialization-content"><h1>{"Продолжить настройку Cage"}</h1><p role="alert"><SafetyMessage message={error} /></p><button className="primary" onClick={() => retry(value => value + 1)}>{"Подключиться снова"}</button><DiagnosticSettings /></section></InitializationFrame>;
  if (!state) return <InitializationFrame><section className="initialization-content"><h1>{"Проверяем состояние среды"}</h1><p role="status"><LoaderCircle size={18} className="spin" />{"Проверяем текущие настройки и ход установки…"}</p></section></InitializationFrame>;
  return state.required ? <MacOSAccountGate><Initialization initial={state} onComplete={() => setState({ required: false })} /></MacOSAccountGate> : children;
}

function Initialization({ initial, onComplete }) {
  const { account, refresh } = useAccount();
  const navigation = useSSHNavigation();
  const [step, setStep] = useState(initial.started || account?.guest_system ? "install" : "system");
  const [status, setStatus] = useState(null);
  const [proxy, setProxy] = useState(null);
  const [choice, setChoice] = useState(undefined);
  const [guestProfile, setGuestProfile] = useState(null);
  const [storage, setStorage] = useState(null);
  const [pending, setPending] = useState(null);
  const [macRecovery, setMacRecovery] = useState(null);
  const [recoveryError, setRecoveryError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [details, setDetails] = useState(false);
  const [help, setHelp] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [approvalWorkspace, setApprovalWorkspace] = useState("");
  const [proxyDirty, setProxyDirty] = useState(false);
  const alive = useRef(true);
  const pollNow = useRef(null);
  const activation = useRef(false);
  const actionPending = useRef(false);
  const restored = useRef(false);
  const job = status?.job || {};
  const busy = submitting || Boolean(job.running);
  const network = networkState(status);
  const exitCandidate = status?.guest_system === "macos" && status.safety?.macos_exit_candidate?.ip;
  const needsExitRestart = status?.guest_system === "macos" && status.safety?.error === "已保存固定出口。请重启 macOS 客机，登录后重新检测。";
  const ready = Boolean(status?.ready && status.vm_running && !busy && !job.error && !needsExitRestart && network.mode === "open");
  const confirm = options => new Promise(resolve => setDialog({ ...options, resolve }));
  const settleDialog = value => { dialog?.resolve(value); setDialog(null); };

  useEffect(() => {
    alive.current = true;
    let timer, polling = false;
    async function poll() {
      if (polling || !alive.current) return;
      clearTimeout(timer);
      polling = true;
      try {
        const next = await api("/status");
        if (!alive.current) return;
        setStatus(next);
        setConnectionError("");
        const results = await Promise.allSettled([
          api("/proxy"),
          account?.guest_system ? Promise.resolve(null) : api("/environment/guest-systems"),
        ]);
        if (!alive.current) return;
        if (results[0].status === "fulfilled") setProxy(results[0].value);
        else setConnectionError(results[0].reason.message);
        if (results[1].status === "fulfilled") {
          const install = results[1].value;
          if (install?.pending?.system === "macos" && !install?.activate) {
            try { setMacRecovery(await api("/macos/install-recovery")); setRecoveryError(""); }
            catch (error) { if (alive.current) { setMacRecovery(null); setRecoveryError(error.message); } }
          } else { setMacRecovery(null); setRecoveryError(""); }
          setPending(install?.pending || null);
          if (!restored.current) {
            restored.current = true;
            if (initial.started && !initial.prepared && !account?.guest_system && !install?.pending && !next.job?.running && !next.job?.setup_progress && !next.ready) setStep("system");
          }
          if (install?.activate && !activation.current) {
            activation.current = true;
            setStep("install");
            try {
              await api("/environment/guest-systems/activate", {});
              await native("reconnect");
            } catch (error) {
              activation.current = false;
              if (alive.current) setError(error.message);
            }
          }
        } else setConnectionError(results[1].reason.message);
        if (next.job?.running && ["start", "guest-install", "safety"].includes(next.job.kind)) setStep("install");
      } catch (error) { if (alive.current) setConnectionError(error.message); }
      finally {
        polling = false;
        if (alive.current) timer = setTimeout(poll, 1200);
      }
    }
    pollNow.current = poll;
    poll();
    if (nativeAvailable()) native("workbenchReady").catch(() => {});
    window.cageWorkbenchAction = async action => { if (action === "quit") await native("quitNow"); };
    return () => { alive.current = false; clearTimeout(timer); pollNow.current = null; delete window.cageWorkbenchAction; };
  }, [account?.guest_system]);

  async function run(operation) {
    if (actionPending.current) return;
    actionPending.current = true;
    setSubmitting(true); setError("");
    try { await operation(); }
    catch (error) { if (alive.current) setError(error.message); }
    finally { actionPending.current = false; if (alive.current) { setSubmitting(false); pollNow.current?.(); } }
  }
  function startOptions() {
    if (account?.guest_system) return {};
    if (pending) return { guest_system: pending.system };
    const preferences = guestProfile ? { guest_profile: guestOptionsForSystem(guestProfile, choice?.guest_system) } : {};
    if (!choice) return job.setup_progress?.system ? { guest_system: job.setup_progress.system } : preferences;
    return { guest_system: choice.guest_system, media: choice.media, sha256: choice.sha256, clone_key: choice.clone_key, editor_terms: choice.editor_terms, ...preferences };
  }
  async function install() {
    if (needsProxySetup(null, status, proxy)) { setError("Сначала выбери и примени сервер прокси."); setStep("proxy"); return; }
    await run(async () => {
      await api("/environment/initialization", { action: "install" });
      const accepted = await api("/start", startOptions());
      if (!alive.current) return;
      setStep("install");
      setStatus(current => ({ ...current, job: { ...accepted, running: true, kind: accepted.kind || "start", message: accepted.message || "Готовим виртуальную машину…" } }));
    });
  }
  async function stop() {
    if (!await confirm({ title: "Остановить установку?", body: "Прогресс установки, загруженные файлы и виртуальные диски будут сохранены.", confirm: "Остановить установку" })) return;
    await run(async () => { const accepted = await api("/stop", {}); setStatus(current => ({ ...current, job: { ...accepted, running: true } })); });
  }
  async function enter() {
    await run(async () => { await api("/environment/initialization", { action: "complete" }); await refresh(); if (alive.current) onComplete(); });
  }
  async function waitForJob(accepted, kind) {
    if (!accepted.id) throw new Error("Операция не вернула номер задания, пожалуйста, проверьте состояние и попробуйте снова.");
    while (alive.current) {
      const next = await api("/status");
      if (!alive.current) break;
      setStatus(next);
      const current = next.job;
      if (current?.id !== accepted.id || current.kind !== kind) throw new Error("Операционное состояние изменилось, пожалуйста, проверьте состояние.");
      if (current.error || current.canceled) throw new Error(current.error || "Операция была отменена, пожалуйста, проверьте состояние.");
      if (!current.running) return next;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    throw new Error("Начальная страница была закрыта, и операции не продолжались.");
  }
  async function bindExit() {
    await run(async () => {
      const accepted = await bindDetectedMacOSExit(exitCandidate, confirm);
      if (!accepted) return;
      await waitForJob(accepted, "settings");
    });
  }
  async function restart() {
    await run(async () => {
      const running = status.vm_running;
      if (!await confirm({ title: running ? "Перезапустить виртуальный Mac и проверить подключение?" : "Запустить виртуальную машину и повторить проверку?", body: "Сначала сохраняйте файлы. Текущая сессия терминала закончится, а браузерные записи и проектные файлы будут сохранены.", confirm: running ? "Перезапустить и проверить" : "Запустить и проверить" })) return;
      const current = await api("/status");
      if (!alive.current) return;
      if (current.job?.running) throw new Error("Остальные операции продолжаются, пожалуйста, подождите после завершения повторных испытаний.");
      if (current.vm_running) {
        const stopped = await waitForJob(await api("/stop", {}), "stop");
        if (stopped.vm_running) throw new Error("Пассажирский самолет еще не остановился, пожалуйста, проверьте его состояние.");
      }
      if (!alive.current) return;
      const accepted = await api("/start", {});
      if (!accepted.id) throw new Error("Запрос на запуск не возвращает номер задания, пожалуйста, проверьте его состояние и попробуйте повторно.");
      setStatus(current => ({ ...current, job: { ...accepted, running: true, kind: "start", message: accepted.message || "Запускаем и проверяем виртуальную машину…" } }));
    });
  }
  async function checkNetwork() {
    await run(async () => {
      const accepted = await api("/safety/check", {});
      setStatus(current => ({ ...current, job: { ...accepted, running: true, kind: "safety", message: "Проверяем выходной IP и изоляцию среды…" } }));
    });
  }
  async function back() {
    if (step === "proxy" && proxyDirty && !await confirm({ title: "Что делать, если вы отказываетесь от изменений, которые не были применены?", body: "Представители, которые были сохранены и применены, сохраняются, а не примененные в настоящее время изменения в формах отбрасываются.", confirm: "Оставьте изменения" })) return;
    setProxyDirty(false);
    setStep(step === "install" ? "proxy" : pending || account?.guest_system ? "install" : "system");
  }
  async function nextFromSystem() {
    await run(async () => {
      const directory = storage.directory.trim();
      if (directory !== storage.location.directory) {
        const accepted = await api("/environment/storage", { directory, previous: storage.location.directory, migrate: false });
        let job;
        do {
          await new Promise(resolve => setTimeout(resolve, 300));
          if (!alive.current) return;
          const next = await api("/status");
          setStatus(next); job = next.job;
          if (job.id !== accepted.id) throw new Error("Сохранение операционного состояния изменилось, пожалуйста, проверьте каталог и попробуйте снова.");
        } while (job.running);
        if (job.error) throw new Error(job.error);
        const location = await api("/environment/storage");
        if (location.directory !== directory) throw new Error("Запись хранилища не сохранена, пожалуйста, перепробуйте последующий выбор.");
        setStorage({ location, directory: location.directory });
      }
      setStep("proxy");
    });
  }
  const failed = Boolean(job.error || error);
  const networkPending = Boolean(status?.ready && status.vm_running && network.mode !== "open");
  const progress = !status?.ready && job.setup_progress ? { ...job, setup_progress: job.setup_progress } : null;
  const title = step === "system" ? "Создай отдельную среду для Cage" : step === "proxy" ? "Подключи свой прокси" : ready ? "Cage готов к работе" : !busy && networkPending ? "Среда запущена. Ждём проверки сети" : failed ? "Заверши установку среды" : busy ? "Готовим виртуальную машину" : "Установи и проверь виртуальную машину";
  const index = steps.findIndex(([key]) => key === step);
  return <InitializationFrame>
    <section className="initialization-content">
      <ol className="initialization-steps" aria-label={"Этапы настройки"}>{steps.map(([key, label], position) => <li key={key} aria-current={step === key ? "step" : undefined}><span>{position < index ? <Check size={14} /> : position + 1}</span>{label}</li>)}</ol>
      <div className="initialization-title"><h1>{title}</h1><p>{step === "system" ? "Выбери гостевую систему и папку для её данных. После настройки откроется рабочая среда." : step === "proxy" ? "Используются процессы и инструменты разработки, которые используются в процессе работы агентов-клиентов. Систематические зеркала загружаются через хостинговых агентов, следуя за установкой системных агентов или TUN программного обеспечения, таких как Clash." : ready ? "Системы, разработки компонентов и проверки сети завершены и доступны для работы на рабочем столе." : "Загрузка, установка, необходимые разрешения и проверки завершены здесь."}</p></div>
      {connectionError && <div className="initialization-notice" role="alert"><SafetyMessage message={connectionError} /><button onClick={() => pollNow.current?.()}>{"Подключиться снова"}</button></div>}
      {!status ? <p role="status"><LoaderCircle size={18} className="spin" />{"Я читаю состояние установки..."}</p> : <>
        <div className="initialization-stage" key={step}>
          {step === "system" && <>
            <GuestSystemPicker system={choice} onChange={setChoice} preserveOnUnmount deferMatch />
            <InitializationStorage value={storage} onChange={setStorage} disabled={busy} />
            <GuestProfileOptions value={guestProfile} onChange={setGuestProfile} disabled={busy} system={choice?.guest_system} />
          </>}
          {step === "proxy" && <><ProxySettings initializing status={status} onConfirm={confirm} onDirty={setProxyDirty} onApplied={async () => { setProxy(await api("/proxy")); pollNow.current?.(); }} />{choice?.clone && !needsProxySetup(null, status, proxy) && <HostCloneSummary pending={choice.pending} onChange={setChoice} />}</>}
          {step === "install" && (ready ? <div className="initialization-ready"><ShieldCheck size={36} /><h2>{"Среда готова"}</h2><p>{"Виртуальная машина установлена, инструменты, файлы и состояние входа будут сохранены. После открытия Cage можно получить прямой доступ к рабочей столе."}</p></div> : <>
            {exitCandidate && <section className="initialization-notice" aria-label={"Подтвердить постоянный IP"}><p>{"Космический терминал, браузер и агент определили совпадение экспорта. Пожалуйста, подтвердите, что он связан с фиксированным экспортом."}</p><button disabled={busy || Boolean(connectionError)} onClick={bindExit}>{"Закрепить проверенный выходной IP "}{exitCandidate}</button></section>}
            {needsExitRestart && <section className="initialization-notice" aria-label={"Постоянный IP сохранён"}><p>{"Постоянный IP сохранён. Перезапусти виртуальную машину и повтори проверку."}</p><button className="primary" disabled={busy || Boolean(connectionError)} onClick={restart}>{status.vm_running ? "Перезапустить ВМ и повторить проверку" : "Запустить ВМ и повторить проверку"}</button></section>}
            {progress ? <SetupProgress job={progress} onDetails={() => setDetails(true)} onStop={stop} onRetry={needsExitRestart ? restart : install} disconnected={Boolean(connectionError) || submitting} /> : (busy || status.guest_system !== "macos" || !networkPending) && <div className="initialization-operation" role="status">{busy && <LoaderCircle size={22} className="spin" />}<p>{job.message || (status.vm_running ? "Дождись подключения виртуальной машины и проверки сети." : "Готовы к продолжению первоначальной установки, уже сохранились файлы и диски.")}</p>{!busy && !job.error && !needsExitRestart && <button className="primary" disabled={Boolean(connectionError)} onClick={install}>{status.ready ? "Возобновить запуск и проверить" : "Продолжить установку"}</button>}{busy && <button onClick={stop} disabled={submitting}>{"Остановить установку"}</button>}</div>}
            {pending?.system === "macos" && macRecovery?.available && <section className="initialization-notice" aria-label={"Восстанавливать установку компонентов macOS"}>
              <h2>{"Продолжить установку macFUSE"}</h2>
              <p>{"macOS 27 требует, чтобы вы выполняли администраторское разрешение в пассажирском самолете, что является нормальным процессом. Диск и прогресс установки пассажирского самолета сохранены."}</p>
              <ol>
                <li>{"Возвращение пассажирских самолетов"}</li>
                <li>{"Открыть восстановленный снимок, войти в обычный кабинет, созданный при установке."}</li>
                <li>{"Нажмите \"Откройте Apple Installer\" и продолжайте установку."}</li>
                <li>{"Когда установщик требует от администратора удостоверения, заполните имя пользователя в cagesetup, пароль которого идентичен паролю учетной записи, к которой вы вошли в Cage."}</li>
                <li>{"При появлении системного указания, позволяющего получить доступ к системным файлам профиля, выберите разрешение."}</li>
              </ol>
              <p>{"Закрытие восстановления во время установки удаляет данную работу; удаление не упускает уже прогресса, попытка перезагрузить пассажирский аппарат. В случае повторного неудачи можно использовать \"Дневник и диагностика\" внизу страницы для просмотра записей."}</p>
              {!macRecovery.running && <button disabled={busy} onClick={() => run(() => api("/macos/install-recovery", { action: "start" }))}>{"Запуск восстановления пассажиров"}</button>}
              {macRecovery.running && <MacOSLogin initialSetup installRecovery label={"Открыть восстановление"} setupHint={"Прежде чем войти в обычный кабинет, который был создан при установке, нажмите на \"откройте Apple Installer\". Администратор заверяет, что имя пользователя заполнено в cagesetup, пароль идентичен с учетной записью Cage."} setupStatus={"После завершения установки возвращаются в Cage и продолжают подготавливать."} setupActions={<button disabled={busy} onClick={() => run(() => api("/macos/install-recovery", { action: "resume" }))}>{"Откройте Apple Installer"}</button>} onSettings={() => setHelp(true)} />}
            </section>}
            {pending?.system === "macos" && macRecovery && !macRecovery.available && macRecovery.can_prepare && <section className="initialization-notice" aria-label={"Встановить установку macOS"}>
              <p>{"Проверка незавершенной установки macOS; macOS 27 требует от вас разрешения администратора, чтобы сделать это в пассажирском самолете, что является нормальным процессом. Последующее восстановление будет происходить на диске первоначального пассажира."}</p>
              <button disabled={busy} onClick={() => run(async () => { await api("/macos/install-recovery", { action: "prepare" }); pollNow.current?.(); })}>{"Подготовка к возобновлению въезда"}</button>
            </section>}
            {pending?.system === "macos" && macRecovery && !macRecovery.available && !macRecovery.can_prepare && <section className="initialization-notice" aria-label={"Возобновление входа macOS не доступно"}>
              <p>{"Проверяется незавершенная установка macOS; macOS 27 требует, чтобы вы завершили администраторское разрешение на пассажирском самолете, что является нормальным процессом. Восстановительный вход не готов, возможно, еще в процессе подготовки."}</p>
              <button disabled={busy} onClick={() => setDetails(true)}>{"Смотрите подробности операций"}</button>
              <button className="primary" disabled={busy || Boolean(connectionError)} onClick={install}>{"Продолжить установку"}</button>
            </section>}
            {pending?.system === "macos" && recoveryError && <section className="initialization-notice" role="alert" aria-label={"Восстановление состояния провалы"}>
              <p>{"Временно невозможно прочесть состояние восстановления установки macOS, и прогресс установки не будет затронут."}</p>
              <p><SafetyMessage message={recoveryError} /></p>
              <button disabled={busy} onClick={() => pollNow.current?.()}>{"Перепроверка"}</button>
            </section>}
            {job.error && !progress && !(status.guest_system === "macos" && networkPending) && <div className="initialization-notice" role="alert"><SafetyMessage message={job.error} />{!networkPending && !needsExitRestart && <button className="primary" disabled={busy || Boolean(connectionError)} onClick={install}>{"Продолжить установку"}</button>}</div>}
            {status.guest_system === "macos" && status.vm_running && !status.ready && !busy && <section className="initialization-notice"><h2>{"Подключение к виртуальному Mac"}</h2><p>{status.environment_update_error || "Пассажирский самолет уже запущен и не установлено подключение к рабочему столу."}</p><MacOSLogin onSessionClosed={() => pollNow.current?.()} /><button disabled={Boolean(connectionError)} onClick={install}>{"Воссоединение и проверка"}</button></section>}
            {status.ready && network.mode !== "open" && !busy && !needsExitRestart && <>
              {status.guest_system === "macos" && <InitializationChecks status={status} busy={Boolean(connectionError)} onWorkspace={setApprovalWorkspace} onCheck={checkNetwork} onStart={install} onRestart={restart} onUpdate={() => run(() => api("/environment/update", {}))} onDiagnostics={() => setHelp(true)} />}
              <div className="initialization-network"><p>{status.safety?.error || job.error || status.network_error || "Пассажирские самолеты уже подключены, пожалуйста, пройдите проверку сети и изоляцию и зайдите в рабочий стол."}</p><button disabled={Boolean(connectionError)} onClick={checkNetwork}>{"Проверить сеть и изоляцию"}</button></div>
            </>}
            {(progress?.setup_progress.phase === "image" || (failed && !networkPending)) && <p>{"Системные зеркала и установки macOS, готовые на хостинге, следуют настройкам хостинговых агентов. При неудаче загрузки можно просматривать текущие файлы и репробные записи в деталях операций."}</p>}
            <div className="initialization-recovery"><button onClick={() => setStep("proxy")} disabled={busy}>{"Проверить настройки прокси Cage"}</button>{!progress && <button onClick={() => setDetails(true)}>{"Смотрите подробности операций"}</button>}</div>
          </>)}
        </div>
        {error && <p className="initialization-notice" role="alert"><SafetyMessage message={error} /></p>}
        <footer className="initialization-actions">
          {step === "system" ? <span /> : <button className="text-button" disabled={busy} onClick={back}><ChevronLeft size={16} />{"Назад"}</button>}
          {step === "system" && <button className="primary" disabled={busy || !storage?.directory.trim() || choice === undefined || (!choice?.clone && !validGuestChoice(choice)) || choice?.clone && choice.guest_system === "windows-11" && !choice.editor_terms || Boolean(connectionError)} onClick={nextFromSystem}>{submitting && <LoaderCircle size={16} className="spin" />}{"Далее к настройке прокси"}</button>}
          {step === "proxy" && <button className="primary" disabled={busy || proxyDirty || !account?.guest_system && !pending && !validGuestChoice(choice) || needsProxySetup(null, status, proxy) || Boolean(connectionError)} onClick={install}>{submitting ? <LoaderCircle size={16} className="spin" /> : null}{"Начать установку"}</button>}
          {step === "install" && ready && <button className="primary" disabled={submitting || Boolean(connectionError)} onClick={enter}>{"Открыть рабочую среду"}</button>}
        </footer>
      </>}
      <div className="initialization-support"><button className="text-button" aria-expanded={help} onClick={() => setHelp(!help)}>{"Дневник и диагноз"}</button>{navigation && !busy && <button className="text-button" onClick={() => navigation.open()}>{"Подключиться только по SSH"}</button>}</div>
      {help && <DiagnosticSettings />}
    </section>
    {approvalWorkspace && <InitializationProjectApproval workspace={approvalWorkspace} jobRunning={Boolean(job.running)} onClose={() => { setApprovalWorkspace(""); pollNow.current?.(); }} onApproved={() => { setApprovalWorkspace(""); void checkNetwork(); }} />}
    {details && <Modal title={"Детали начальной работы"} onClose={() => setDetails(false)}><InitializationDetails status={status} /></Modal>}
    {dialog && <Modal title={dialog.title} onClose={() => settleDialog(false)} footer={<><button onClick={() => settleDialog(false)}>{"Отмена"}</button><button className="primary" onClick={() => settleDialog(true)}>{dialog.confirm}</button></>}><div className="modal-body"><p>{dialog.body}</p></div></Modal>}
  </InitializationFrame>;
}
