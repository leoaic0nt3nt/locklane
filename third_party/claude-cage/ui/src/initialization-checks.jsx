import React from "react";
import { MacOSLogin } from "./macos-login";

// Recovery codes come from the operation that failed. Project status also
// supports restoring the flow after the in-memory job has been replaced.
export function initializationRecovery(status) {
  if (status?.guest_system !== "macos") return null;
  const workspace = status.workspace;
  const failure = status.project_errors?.find(item => item.path === workspace);
  if (failure) return { ...failure, workspace };
  if (status.job?.error && status.job.recovery) return { recovery: status.job.recovery, message: status.job.error, workspace: status.job.workspace || workspace };
  return { workspace };
}

export function InitializationChecks({ status, busy, onWorkspace, onCheck, onStart, onRestart, onUpdate, onDiagnostics }) {
  const recovery = initializationRecovery(status);
  const code = recovery?.recovery;
  const workspaceChecked = !code && status.safety?.report?.checks?.some(check => check.id === "filesystem_boundary" && check.state === "passed");
  return <section className="initialization-notice" aria-label={"Проверки установки"}>
    <h2>{code === "project-approval" ? "Подключение проекта к виртуальному Mac" : code === "guest-login" ? "Первый вход в виртуальный Mac" : code === "filesystem-permission" ? "Разрешение на общий доступ к файлам" : "Проверка подключения и изоляции"}</h2>
    <p>{recovery?.message || status.job?.error || status.safety?.error || (recovery?.workspace ? "Система была установлена. Затем подтвердили доступность совместной рабочей зоны, а затем проверили экспорты агентов и изоляцию окружающей среды." : "Система уже установлена. Затем проверьте экспорт и экологическую изоляцию агента, и файлы проектов могут быть добавлены позже.")}</p>
    {recovery?.workspace && <p className="macos-approval-path">{recovery.workspace}</p>}
    {code === "project-approval" && <p>{"Нажмите на кнопку ниже, чтобы открыть разрешительные окна в Cage. Нажмите в окне Use Project (поиск проекта), чтобы проверить, что он прошел через сеть."}</p>}
    {code === "filesystem-permission" && <p>{"Включи оба расширения macFUSE и macFUSE (local) в виртуальном Mac. Затем вернись сюда."}</p>}
    {code === "guest-login" && <MacOSLogin disabled={busy} onSessionClosed={onCheck} />}
    {code === "filesystem-permission" && <MacOSLogin maintenance="projects" disabled={busy} onSessionClosed={onCheck} />}
    <div className="initialization-recovery">
      {["environment-update", "environment-restart"].includes(code) ? <>
        {code === "environment-update" && <button className="primary" disabled={busy} onClick={onUpdate}>{"Обновить компоненты среды"}</button>}
        <button disabled={busy} onClick={code === "environment-restart" ? onRestart : onStart}>{code === "environment-restart" ? "Загрузка и проверка после сохранения" : "Воссоединение и проверка"}</button>
      </> : <button className="primary" disabled={busy || !status.ready} onClick={() => workspaceChecked || !recovery?.workspace ? onCheck() : onWorkspace(recovery.workspace)}>{code === "project-approval" ? "Разрешение на открытие рабочих мест" : workspaceChecked || !recovery?.workspace ? "Перепробовать сети и проверять изоляцию" : "Подключение рабочей зоны и продолжение проверки"}</button>}
      {code === "project-directory" && <button disabled={busy} onClick={onDiagnostics}>{"Просмотреть диагностические записи"}</button>}
    </div>
    <p className="mac-setup-retention">{"Интернет в виртуальной машине откроется после успешной проверки. Повторная проверка сохраняет установленные компоненты и файлы."}</p>
  </section>;
}

export function InitializationDetails({ status }) {
  const job = status?.job || {};
  const reasons = [...new Set([job.error, status?.safety?.error, status?.network_error].filter(Boolean))];
  const checks = status?.safety?.report?.checks || [];
  const labels = { passed: "Принято", failed: "Не пройдено", unknown: "Ожидает проверки" };
  return <div className="modal-body">
    <p>{job.running ? "Текущие действия" : "Последние операции"}：{job.message || "Пока не началось"}</p>
    {reasons.map(reason => <p key={reason} role="alert">{reason}</p>)}
    {checks.length > 0 && <><h3>{"Результаты последней проверки"}</h3><ol className="initialization-checks">{checks.map(check => <li key={check.id}>
      <strong>{check.title} · {labels[check.state] || "Ожидает проверки"}</strong>
      <p>{check.evidence}</p>{check.state !== "passed" && check.remedy && <p>{check.remedy}</p>}
    </li>)}</ol></>}
    <h3>{"Операционные записи"}</h3><pre className="job-log">{job.log || "В настоящее время нет дополнительных дневников. Причины неудачи показываются выше, и полная запись может быть вывезена в \"Дневник и диагностика\"."}</pre>
  </div>;
}
