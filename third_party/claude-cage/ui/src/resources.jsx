import React, { useEffect, useState } from "react";
import { api } from "./api";
import { SafetyMessage } from "./safety-message";

const gib = (bytes) => `${(bytes / 1073741824).toFixed(1)} GiB`;
const allocationFrom = (data) => ({ automatic: data.automatic, memory_gib: data.memory_gib, cpus: data.cpus });

export function ResourceSettings({ status, onConfirm, onDirtyChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (data && data.runtime !== "container") setDraft((current) => current || allocationFrom(data));
  }, [data]);
  const save = async (event) => {
    event.preventDefault();
    setStarting(true);
    setSaved(false);
    try {
      await api("/environment/resources", { allocation: draft });
      const next = await api("/environment/resources");
      setData(next);
      setDraft(allocationFrom(next));
      setSaved(true);
      setError("");
    } catch (e) { setError(e.message); }
    finally { setStarting(false); }
  };
  useEffect(() => {
    let live = true;
    let timer;
    const refresh = async () => {
      try {
        const next = await api("/environment/resources");
        if (live) { setData(next); setReadError(""); }
      } catch (e) { if (live) setReadError(e.message); }
      if (live) timer = setTimeout(refresh, 4000);
    };
    refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [status.vm_running, status.job?.running]);
  const apply = async () => {
    if (!(await onConfirm({
      title: "Возобновить и применить сохраненные ресурсы?",
      body: "Заканчивается выполняемое командование, браузер и редактор запускаются повторно. Сохранить содержимое; сохранить файлы проекта и логинные данные.",
      confirm: "Возобновление и применение",
    }))) return;
    setStarting(true);
    try { await api("/environment/resources", {}); setError(""); }
    catch (e) { setError(e.message); }
    finally { setStarting(false); }
  };
  const observation = data?.observation;
  const guest = observation?.guest;
  const macOS = data?.runtime === "vz-macos" || data?.runtime === "qemu-macos";
  const fresh = observation && Date.now() - Date.parse(observation.observed_at) < 10000;
  const resourceError = error || readError || data?.resource_error;
  const resourcesVerified = data?.resources_verified === true && !resourceError;
  const busy = starting || status.job?.running;
  const dirty = draft && data && (draft.automatic !== data.automatic || (!draft.automatic && (draft.memory_gib !== data.memory_gib || draft.cpus !== data.cpus)));
  useEffect(() => {
    onDirtyChange?.(Boolean(dirty));
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  const edit = (key, value) => {
    setDraft((current) => ({ ...current, automatic: false, [key]: value === "" ? "" : Number(value) }));
    setSaved(false);
  };
  const reset = () => {
    setDraft({ automatic: true, memory_gib: data.recommended_memory_bytes / 1073741824, cpus: data.recommended_cpus });
    setSaved(false);
    setError("");
  };
  if (data?.runtime === "container") return <section className="environment-versions" aria-label={"Вычислительные ресурсы"}>
    <h4>{"Ограничение ресурсов серверных емкостей"}</h4>
    <p className="field-help">{"CPU, количество памяти и процессов ограничено группой ресурсов контейнеров на сервере."}</p>
    <div className="setting-summary-row"><span>{"Ограничение ресурсов проверки"}</span><strong>{data.running ? resourcesVerified ? "Проверено" : "Не проверенные" : "Окружающая среда не работает"}</strong></div>
    <div className="setting-summary-row"><span>{"Максимальная память контейнеров"}</span><strong>{data.running ? resourcesVerified ? gib(data.configured_memory_bytes) : "Не проверенные" : gib(data.recommended_memory_bytes)}</strong></div>
    <div className="setting-summary-row"><span>{"Ограничение емкости CPU"}</span><strong>{data.running ? resourcesVerified ? `${data.configured_cpus} Логическое ядро` : "Не проверенные" : `${data.recommended_cpus} Логическое ядро`}</strong></div>
    <div className="setting-summary-row"><span>{"Максимальная сумма процессов и нитей"}</span><strong>{data.running ? resourcesVerified ? data.pids_limit : "Не проверенные" : "Послепроверка"}</strong></div>
    <p className="field-help">{data.running ? resourcesVerified ? "Фактические ограничения на группу ресурсов, принадлежащих к контейнерам проверки сервера." : "Не удается подтвердить фактические ресурсные ограничения на ход контейнера, пожалуйста, ознакомьтесь с ошибкой ниже или ждите повторного проверки." : "Окружающая среда не работает, пока показывает предельные ресурсы в развертываемых конфигурациях."}</p>
    {resourceError && <p role="alert" className="error-message"><SafetyMessage message={resourceError} /></p>}
  </section>;
  return <section className="environment-versions resource-settings" aria-label={"Вычислительные ресурсы"}>
    <h4>{"Вычислительные ресурсы"}</h4>
    <p className="field-help resource-intro">{"По умолчанию используйте половину ресурсов хостинга, которые можно скорректировать ниже."}{macOS ? "MacOS-посетитель использует фиксированный пуск памяти: во время работы память не возвращается к хозяину, и заполнение в хозяинском мониторинге деятельности постепенно приближается к установленному пределу, что не является утечкой памяти; если вам нужно оставить больше памяти хозяину, пожалуйста, снизите максимальный предел и перезагрузите хозяин." : "Меморию используют по мере необходимости и постепенно возвращаются к хозяину после постоянного пустого времени."}{"CPU используется в соответствии с фактическими задачами."}</p>
    {draft ? <form className="resource-allocation" onSubmit={save}>
      <fieldset disabled={busy} className="resource-fields">
        <legend className="sr-only">{"Настройка ресурсов"}</legend>
        <label><span>{"Внутренний"}{macOS ? "Объем" : "Ограничение"}</span>
          <span className="resource-input"><input aria-label={"Ограничение памяти GiB"} aria-describedby="resource-memory-help" type="number" min={data.min_memory_gib || 2} max={data.max_memory_gib} step="1" required value={draft.memory_gib} onChange={(e) => edit("memory_gib", e.target.value)} /><span aria-hidden="true">GiB</span></span>
          <small id="resource-memory-help">{"По умолчанию "}{gib(data.recommended_memory_bytes)}{" • Настройка "}{data.min_memory_gib || 2}–{data.max_memory_gib} GiB</small>
        </label>
        <label><span>{"Ограничение CPU"}</span>
          <span className="resource-input"><input aria-label={"Количество логических яд CPU"} aria-describedby="resource-cpu-help" type="number" min={data.min_cpus || 1} max={data.max_cpus} step="1" required value={draft.cpus} onChange={(e) => edit("cpus", e.target.value)} /><span aria-hidden="true">{"Логическое ядро"}</span></span>
          <small id="resource-cpu-help">{"По умолчанию "}{data.recommended_cpus}{" 1 · Подстраиваемое "}{data.min_cpus || 1}–{data.max_cpus}{" Я не знаю."}</small>
        </label>
      </fieldset>
      <div className="resource-actions">
        <span className="resource-mode">{draft.automatic ? "По умолчанию" : "Конфигурация настройки"}{dirty ? " • Не сохраненные" : ""}</span>
        <button className="text-button" type="button" disabled={busy || draft.automatic} onClick={reset}>{"Восстановление по умолчанию"}</button>
        <button type="submit" disabled={busy || !dirty}>{starting ? "Сохранить..." : "Сохранение ресурсов"}</button>
      </div>
      <p role={saved ? "status" : undefined} className="field-help resource-save-note">{saved ? "Сохранили." : "Сохранение"}{data.running ? "Вступает в силу после возобновления экологической работы." : "Вступает в силу при следующем запуске экосистемы."}</p>
    </form> : !resourceError && <p role="status" className="field-help">{"Я читаю ресурсные распределения..."}</p>}
    {macOS && data.minimum_requirements?.source === "existing-configuration" && <p className="field-help resource-minimum-note">{"В настоящее время минимальные значения уже находятся в строке."}</p>}
    {data?.running && <div className="resource-runtime">
      <div className="resource-runtime-heading"><h5>{"В настоящее время"}</h5>{data.restart_required && <button className="text-button" disabled={busy} onClick={apply}>{"Резагрузить и применить сохраненные конфигурации"}</button>}</div>
      <div className="setting-summary-row"><span>{"Ограничение памяти запуска"}</span><strong>{gib(data.configured_memory_bytes)}</strong></div>
      <div className="setting-summary-row"><span>{"Ограничения на запуск CPU"}</span><strong>{data.configured_cpus}{" Логическое ядро"}</strong></div>
      <div className="setting-summary-row"><span>{macOS ? "Оценка использования экологической памяти" : "Экологическая память"}</span><strong>{fresh && guest ? gib(guest.total_bytes - guest.available_bytes) : "Ждем образцов."}</strong></div>
      <div className="setting-summary-row"><span>{macOS ? "Память виртуальной машины" : "Доступная память среды"}</span><strong>{fresh && guest ? gib(guest.total_bytes) : "—"}</strong></div>
      <div className="setting-summary-row"><span>{"Использование процессора"}</span><strong>{fresh && Number.isFinite(observation.cpu_percent) ? `${observation.cpu_percent.toFixed(0)}% / ${observation.cpus} Ядро` : "Ждем образцов."}</strong></div>
      {fresh && guest?.oom_kills > 0 && <p className="field-help" role="status">{"После запуска системы, в которой есть недостаточная память. "}{guest.oom_kills}{" Процесс: пожалуйста, уменьшите параллельное количество тяжелых задач или используйте больше памяти на хостинге."}</p>}
      {(observation?.pressure || observation?.host_pressure) && <p className="field-help" role="status">{macOS ? "Возвышается давление на память пассажиров, пожалуйста, уменьшите параллельные задачи или, сохранив работу, скорректируйте лимит памяти и перезагрузите его." : observation.host_pressure ? "В связи с напряженностью хостинговой памяти, расширение распределения задерживается." : "Нарушительная память напряжена и увеличивается в пределах пределов доступной памяти."}</p>}
    </div>}
    {(resourceError || observation?.error) && <p role="alert" className="error-message"><SafetyMessage message={resourceError || observation.error} /></p>}
    {data?.running && <details className="resource-observation-note"><summary>{"Статистика ресурсов"}</summary><p className="field-help">{macOS ? "Мемориальная оценка использует физическую емкость пассажирского самолета для удаления пустого и неактивных страниц, сжатия объемов учета страниц. CPU из двух последовательных проб с учетом Маха." : data.runtime === "hyperv" ? "Меморию и CPU-потребление от системных наблюдений на Windows-хостингах. Hyper-V распределяет и восстанавливает память в пределах установленной предельной нормы памяти; монитор хостинговой системы также оценивает расходы на виртуализацию." : "В запасном состоянии нет рециклируемого кеша; эти значения отражают внутреннее состояние окружающей среды, и монитор системы хостинга также составляет статистику расходов на виртуализацию."}</p></details>}
  </section>;
}
