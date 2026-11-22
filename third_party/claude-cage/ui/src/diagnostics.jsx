import React, { useEffect, useState } from "react";
import { ArrowDownToLine, LoaderCircle } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { reportDiagnostic } from "./diagnostics.mjs";
import { isRemoteClient, runtimeURL } from "./client-context.mjs";

export function DiagnosticSettings() {
  const remote = isRemoteClient();
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api("/diagnostics").then(value => { if (live) setInfo(value); })
      .catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, []);
  const save = async () => {
    setBusy(true); setError(""); setNotice("");
    try {
      if (nativeAvailable()) {
        const result = await native("exportDiagnostics");
        if (!result?.canceled) setNotice("Диагностический пакет сохранен.");
      } else {
        // Fetch before downloading so authentication or disk failures are shown.
        const response = await fetch(runtimeURL("/diagnostics/export"));
        if (!response.ok) throw new Error((await response.text()).trim() || "Диагностические пакеты неудачи");
        if (!response.headers.get("content-type")?.startsWith("application/zip")) throw new Error("Не поддерживает диагностические выводы, пожалуйста, откройте Cage");
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a"); link.href = url; link.download = "cage-diagnostics.zip"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setNotice("Диагностические пакеты загружены.");
      }
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  };
  return <section className="settings-group" aria-label={"Дневник и диагноз"}>
    <h3>{"Дневник и диагноз"}</h3>
    <p className="footnote">{"Автоматическая запись неисправностей при применении и деактивность, сохраняемая 14 дней. Каждый задней журнал не превышает 40 МиБ, бюджет экологических услуг 10 МиБ. Диагностический пакет собирает одновременно записи о рабочем столе и текущей среде, максимум 96 МиБ."}</p>
    {info && <p className="footnote">{remote ? "Сервер" : "Этот компьютер"}{"Дневник "}{(info.bytes / 1024 / 1024).toFixed(1)} MiB · {info.files}{" Документ"}</p>}
    <button className="secondary-button" disabled={busy} onClick={save}>
      {busy ? <LoaderCircle size={14} className="spin" /> : <ArrowDownToLine size={14} />}
      {busy ? "Вывозили..." : remote ? "Экспорт диагностических пакетов серверов" : "Экспорт диагностических пакетов"}
    </button>
    <p className="footnote">{remote ? "Диагностические пакеты содержат дискомфортный дневник, версии и состояние сборки локальных интерфейсов с текущим облачным хостингом, которые требуют удаленной связи." : "Диагностические пакеты содержат десентифицированный дневник интерфейса и окружающей среды, версию и состояние сбора, которые могут быть вывезены из локальной записи, когда окружающая среда не работает."}</p>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="error-message">{error}</p>}
  </section>;
}

export class DiagnosticBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error, info) { reportDiagnostic("react", new Error(`${error.message}\n${error.stack || ""}\n${info.componentStack || ""}`)); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main style={{ padding: 32 }}>
      <h2>{"Рабочие столы показывают, что встречаются аномалии"}</h2>
      <p>{"Заявки на заднем плане могут продолжать работать."}</p>
      <DiagnosticSettings />
      <button className="primary-button" onClick={() => location.reload()}>{"Перезагрузка интерфейса"}</button>
    </main>;
  }
}
