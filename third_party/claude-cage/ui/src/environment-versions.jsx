import React, { useEffect, useState } from "react";
import { api } from "./api";
import { SafetyMessage } from "./safety-message";

export function EnvironmentVersions({ status, onConfirm }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [loading, setLoading] = useState(false), [starting, setStarting] = useState(false);
  const refresh = async () => {
    setLoading(true);
    try { setData(await api("/environment/versions")); setError(""); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    let live = true;
    setLoading(true);
    api("/environment/versions")
      .then((next) => { if (live) { setData(next); setError(""); } })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [status.vm_running, status.job?.running]);
  const busy = Boolean(status.job?.running) || starting;
  const update = async (tools) => {
    if (!(await onConfirm({
      title: tools ? "Обновление экологических инструментов?" : "Обновление окружающей среды?",
      body: data?.maintenance?.native
        ? "Сначала сохраняйте контент и завершайте очередь работающих терминалов и Claude Code. Обновление запускает браузер, редактора и файлообменные соединения, история чатов, файлы проекта и логинные данные сохраняются." + (data.maintenance.guest_system === "windows-11" ? "В системном уведомлении подтвердите авторизацию администратора хостинга и подтвердите учетную запись администратора, привязанную к пассажиру." : "")
        : "Прежде всего, сохраняйте содержимое в браузере и редакторе. Браузер, редактор будет перезагружен на короткое время, и терминал в редакторе может закончиться; терминал рабочего стола, файлы проекта и состояние входа будут сохранены.",
      confirm: tools ? "Обновление инструментов" : "Обновление компонентов",
    }))) return;
    setStarting(true); setError("");
    try { await api(tools ? "/environment/tools" : "/environment/update", {}); }
    catch (e) { setError(e.message); }
    finally { setStarting(false); }
  };
  const componentLabels = { current: "С синхронизированы", update_required: "Необходимо обновлять", stopped: "Окружающая среда прекратилась", unknown: "Временно не подтверждено" };
  const toolNames = { chromium: "Браузер", code_server: "Файловый редактор", claude: "Claude Code", mise: "Управляющий версиями инструментов", node: "Node.js", python: "Python", git: "Git", gh: "GitHub CLI", proxy: "Ядро агентов" };
  return (
    <section className="environment-versions" aria-label={"Экологическая версия"}>
      <h4>{"Версии и компоненты"}</h4>
      <div className="setting-summary-row"><span>{"Управление услугами"}</span><strong>{data?.controller?.version || "—"}</strong></div>
      <div className="setting-summary-row"><span>{"Экологические компоненты"}</span><strong>{componentLabels[data?.components?.status] || (loading ? "Я читаю..." : "Временно не подтверждено")}</strong></div>
      {data?.tools && <table className="environment-tool-table">
        <thead><tr><th>{"Инструменты"}</th><th>{"Современная версия"}</th><th>{"Официальное издание"}</th></tr></thead>
        <tbody>{Object.entries(toolNames).filter(([key]) => data.tools[key]).map(([key, name]) => <tr key={key}><td>{name}</td><td>{data.tools[key]?.current || "—"}</td><td>{data.tools[key]?.required || "—"}</td></tr>)}</tbody>
      </table>}
      {(error || data?.error) && <p role="alert" className="error-message"><SafetyMessage message={error || data.error} /></p>}
      <div className="environment-version-actions">
        <button disabled={loading || busy} onClick={refresh}>{loading ? "Я читаю..." : "Обновленная версия"}</button>
        {data?.components?.update_required && <button className="primary" disabled={busy || !status.vm_running} onClick={() => update(false)}>{"Обновление экологических компонентов"}</button>}
        <button disabled={busy || !data?.tools_update_allowed} onClick={() => update(true)}>{"Обновление экологических инструментов"}</button>
      </div>
      <p className="field-help">{data?.maintenance?.native
        ? "Перед обновлением оригинальных компонентов необходимо завершить работу терминала с Claude Code. Система дисков, проектов и учетных записей сохраняются, приостановленная внешняя сеть продолжает оставаться приостановленной."
        : "Обновление компонентов сохраняет виртуальные диски и терминалы. Обновление инструментов требует запуска окружающей среды и синхронизации компонентов, зависит от загрузки через выбранного агента; не требует запуска деловой сети, и не будет автоматически восстанавливаться приостановленная внешняя сеть."}</p>
    </section>
  );
}
