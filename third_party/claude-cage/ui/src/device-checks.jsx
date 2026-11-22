import React, { useState } from "react";
import { api } from "./api";
import { Modal } from "./modal";
import { SafetyMessage } from "./safety-message";
import "./device-checks.css";

const labels = { passed: "Пройдено", failed: "Не пройдено", unknown: "Не наблюдается", warning: "Внимание", observed: "Замеченные" };
const renderers = { software: "Программное обеспечение", "virtual-gpu": "Виртуальные GPU", "driver-reported": "Рендер, который управляет отчетом", unobserved: "Не наблюдается" };

export function DeviceChecks({ target, disabled = false }) {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(selected) {
    setBusy(true); setError(""); setReport(null);
    try { setReport(await api("/environment/device-check", { target: selected })); }
    catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  return <section className="device-checks" aria-label={"Конфигурация оборудования и рентгенология"}>
    <h4>{"Конфигурация оборудования и рентгенология"}</h4>
    <p>{"Проверка фактических конфигураций, идентификации браузера и графических способностей. Результаты используются в качестве несовместимых отслеживаний, а не в качестве физических устройств или анонимного удостоверения."}</p>
    <div className="device-check-actions">
      {(!target || target === "browser") && <button disabled={busy || disabled} onClick={() => run("browser")}>{busy ? "Я проверяю..." : "Проверка браузера"}</button>}
      {(!target || target === "desktop") && <button disabled={busy || disabled} onClick={() => run("desktop")}>{busy ? "Я проверяю..." : "Проверка рабочего стола Claude Desktop"}</button>}
    </div>
    {error && <p role="alert"><SafetyMessage message={error} /></p>}
    {report && <div aria-live="polite">
      <p>{report.target === "desktop" ? "Claude Desktop" : "Браузер"} · {new Date(report.checked_at).toLocaleString()}</p>
      {report.renderer_class && <p>{"Реальная графическая среда:"}{renderers[report.renderer_class] || "Не наблюдается"}</p>}
      {report.browser && <details><summary>{"Фактическое наблюдение браузера"}</summary><dl>
        <dt>User Agent</dt><dd>{report.browser.user_agent}</dd>
        <dt>{"Графические фильтры"}</dt><dd>{report.browser.webgl.renderer || "Не наблюдается"}</dd>
        <dt>{"Показать размер"}</dt><dd>{report.browser.screen.width} × {report.browser.screen.height}{"Пикселей "}{report.browser.screen.pixel_ratio}</dd>
        <dt>{"Диагностическая документация"}</dt><dd>{report.browser.viewport.width} × {report.browser.viewport.height}</dd>
      </dl></details>}
      <ul className="device-check-results">{report.checks.map(check => <li key={check.id} data-state={check.state}><strong>{check.title}</strong><span>{labels[check.state] || "Не наблюдается"}</span><p>{check.evidence}</p></li>)}</ul>
    </div>}
  </section>;
}

export function DeviceCheckButton({ target = "desktop", disabled = false }) {
  const [open, setOpen] = useState(false);
  return <><button disabled={disabled} onClick={() => setOpen(true)}>{"Экологические исследования"}</button>{open && <Modal title={"Конфигурация оборудования и рентгенология"} onClose={() => setOpen(false)}><div className="modal-body"><DeviceChecks target={target} /></div></Modal>}</>;
}
