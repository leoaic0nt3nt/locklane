import React, { useEffect, useRef, useState } from "react";
import { ExternalLink, LoaderCircle, RefreshCw } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import "./about-settings.css";

const repository = "https://github.com/Lee-xeo/Claude-Cage";
const sourceMessages = {
  current: "С синхронизированием с основными филиалами",
  available: "Главные отделения получили новые заявки",
  ahead: "В настоящее время создается предварительная передача в главный отдел",
  diverged: "В настоящее время существуют разделения между зданием и главным отделением, пожалуйста, проверьте различия.",
  unknown: "Это сооружение не предоставляет информацию и не может подтвердить, что оно является новейшим.",
};
const releaseMessages = {
  current: "Последнее издание (включая предварительное издание)",
  available: "Найдено новое распространение",
  ahead: "Текущие версии выше, чем последние",
  unknown: "Невозможно сравнить текущую версию, пожалуйста, проверьте объяснение.",
  missing: "До сих пор нет сравнительной публичной версии",
};

function RepositoryLink({ kind, onError, children }) {
  const url = `${repository}/${kind === "source" ? "commits/main" : "releases"}`;
  return <a href={url} target="_blank" rel="noopener noreferrer" onClick={async event => {
    if (!nativeAvailable()) return;
    event.preventDefault();
    try { await native("appReference", { kind }); }
    catch (error) { onError(error.message); }
  }}>{children}<ExternalLink size={13} aria-hidden="true" /></a>;
}

function CheckResult({ label, item, source, onError }) {
  return <section className="about-result" aria-label={label}>
    <h4>{label}</h4>
    {!item ? <p className="footnote">{"Пока не проверено"}</p> : <>
      <p className={item.error ? "error-message" : "about-result-status"}>
        {item.error || (source ? sourceMessages : releaseMessages)[item.status]}
      </p>
      {item.retryAt && <p className="footnote">{"Это может быть "}{new Date(item.retryAt).toLocaleString()}{" Последующие испытания"}</p>}
      {source && item.commit && <p className="about-result-detail">{"Основные филиалы "}<code title={item.commit}>{item.commit.slice(0, 12)}</code></p>}
      {source && item.status === "available" && item.aheadBy > 0 && <p className="footnote">{"Новый главный филиал "}{item.aheadBy}{" Подача"}</p>}
      {!source && item.version && <p className="about-result-detail">{item.version} · {item.prerelease ? "Предыдущее издание" : "Официальный текст"}</p>}
      <RepositoryLink kind={source ? "source" : "releases"} onError={onError}>{source ? "Смотреть подачу исходного кода" : "Смотреть объявления и скачать"}</RepositoryLink>
    </>}
  </section>;
}

export function AboutSettings() {
  const [build, setBuild] = useState(null);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clock, setClock] = useState(Date.now);
  const retryAt = Math.max(Date.parse(result?.source?.retryAt || "") || 0, Date.parse(result?.release?.retryAt || "") || 0);
  const coolingDown = retryAt > clock;
  useEffect(() => {
    if (!coolingDown) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(60000, retryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [clock, coolingDown, retryAt]);
  const request = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    api("/client/about", undefined, undefined, {}, { signal: controller.signal })
      .then(setBuild).catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); request.current?.abort(); };
  }, []);
  const check = async () => {
    if (request.current || retryAt > Date.now()) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(""); setResult(null);
    try {
      const next = await api("/client/about", {}, undefined, {}, { signal: controller.signal });
      setBuild(next.build); setResult(next); setClock(Date.now());
    } catch (error) { if (!controller.signal.aborted) setError(error.message); }
    finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return <section className="about-settings" aria-label={"О Cage"}>
    <div className="section-title"><h3>{"Что это такое?"}</h3><p>{"Версии и обновления Cage"}</p></div>
    <dl className="about-build">
      <div><dt>{"Программные версии"}</dt><dd>{loading ? "Я читаю..." : build?.version || "Неизвестно"}</dd></div>
      <div><dt>{"Создание представлений"}</dt><dd>{build?.commit ? <code title={build.commit}>{build.commit.slice(0, 12)}</code> : loading ? "Я читаю..." : "Не зарегистрировано"}</dd></div>
    </dl>
    {build?.modified && <p className="footnote">{"Создание содержит непредставленные изменения, сдаваемые проверки только отражают зафиксированные представления."}</p>}
    <div className="about-check-actions">
      <button className="secondary-button" onClick={check} disabled={busy || coolingDown}>
        {busy ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
        {busy ? "Я проверяю..." : coolingDown ? "Ждать повторного испытания" : "Проверка обновлений"}
      </button>
      {result?.checkedAt && <span className="footnote">{"Время проверки:"}{new Date(result.checkedAt).toLocaleString()}</span>}
    </div>
    <p className="footnote">{"Преимущественно проверяется подача и последнее распространение, включая предварительные распространения, через веб-сайт хостинга и системные агенты. При неудаче подключения хостинга попробуйте выбранного агента Cage. После проверки вы можете отправиться на страницу для публикации."}</p>
    {busy && <p role="status">{"Я проверяю подачу и распространение исходного кода..."}</p>}
    {error && <p className="error-message" role="alert">{error}</p>}
    <div className="about-results" aria-live="polite" aria-busy={busy}>
      <CheckResult label={"Обновление исходного кода"} item={result?.source} source onError={setError} />
      <CheckResult label={"Обновление распространения (включая предварительное распространение)"} item={result?.release} onError={setError} />
    </div>
  </section>;
}
