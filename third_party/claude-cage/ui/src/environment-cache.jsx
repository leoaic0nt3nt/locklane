import React, { useState } from "react";
import { api } from "./api";
import "./environment-cache.css";

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function EnvironmentCache({ status, onConfirm }) {
  const [inventory, setInventory] = useState(null);
  const [selected, setSelected] = useState([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const disabled = working || !status.ready || status.job?.running;

  async function inspect() {
    const next = await api("/environment/cache/inventory", {});
    setInventory(next);
    setSelected([]);
  }

  async function refresh() {
    setWorking(true);
    setError("");
    setResult(null);
    try { await inspect(); }
    catch (failure) { setInventory(null); setSelected([]); setError(failure.message); }
    finally { setWorking(false); }
  }

  async function mutate(action, batch) {
    setWorking(true);
    setError("");
    try {
      const cleaning = action === "clean";
      const choices = inventory.items.filter(item => selected.includes(item.id));
      const confirmed = await onConfirm({
        title: cleaning ? "Выбор кеша для очистки?" : "Восстановление этих запасов?",
        body: cleaning
          ? `Перемещение ${choices.length} Кашевая запись${size(choices.reduce((total, item) => total + item.bytes, 0))}"Все, что мы делаем, - это мы делаем".${choices.map(item => item.title).join("、")}Отрицание аккаунтов, логин, сеансов, проектов и перманентных дисков. Восстановленные копии все еще занимают место, и клиент может воспроизводить кеширование в следующий раз.`
          : "Только восстановление этих наборов кешеров. Используемые кешеры и новые данные, созданные в первоначальном месте, сохраняются, и восстановление не охватывает их.",
        confirm: cleaning ? "Уборка резерва" : "Восстановление кеша",
      });
      if (!confirmed) return;
      const outcome = await api(`/environment/cache/${action}`, cleaning
        ? { plan_id: inventory.plan_id, items: selected }
        : { batch });
      setResult({ ...outcome, action, titles: Object.fromEntries(inventory.items.map(item => [item.id, item.title])) });
      // Refresh only as part of the explicit user operation, never on mount or a timer.
      await inspect();
    } catch (failure) {
      setInventory(null);
      setSelected([]);
      setError(failure.message);
    } finally { setWorking(false); }
  }

  return <section className="environment-cache" aria-label={"Очистка окружающей среды"} aria-busy={working}>
    <h4>{"Очистка окружающей среды"}</h4>
    <p className="field-help">{"Кашевые и защищенные данные о текущей среде ручной дискеты. Учитывание только мобильных, разрешающих кашевые данные в списке, сохранение записей, сеансов, проектов, настроек и перманентных дисков."}</p>
    <div className="environment-version-actions">
      <button disabled={disabled} onClick={refresh}>{working ? "Я работаю над..." : inventory ? "Возобновление рынка" : "Просто прочитайте таблицы."}</button>
      {inventory && <button disabled={disabled || !selected.length} onClick={() => mutate("clean")}>{"Выбранное кеше"}{selected.length ? `（${selected.length}）` : ""}</button>}
    </div>
    {!status.ready && <p className="field-help">{"Прежде всего, запустите текущую среду. Это не сканирует данные других приложений."}</p>}
    {error && <p role="alert" className="error-message">{error}</p>}
    {result && <div role="status" className="cache-result">
      <strong>{result.status === "partial" ? "Некоторые проекты не завершены, посмотрите, почему" : result.action === "clean" ? "Завершены очистки кеша, сохранены восстановленные копии" : "Кашевое восстановление завершено"}</strong>
      {result.outcomes.map(item => <p key={item.id}>{result.titles[item.id] || item.id}：{item.reason}</p>)}
    </div>}
    {inventory && <>
      <p className="field-help">{inventory.notice}</p>
      <div className="cache-items">
        {inventory.items.filter(item => item.state !== "absent").map(item => <label className="check-line cache-item" key={item.id}>
          <input type="checkbox" aria-label={item.title} checked={selected.includes(item.id)} disabled={disabled || item.state !== "ready"}
            onChange={event => setSelected(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))} />
          <span><strong>{item.title}</strong><small>{item.location}</small><small>{item.reason}</small></span>
          <span className="cache-size">{size(item.bytes)}<small>{item.files}{" Документ"}</small></span>
        </label>)}
      </div>
      {!inventory.items.some(item => item.state !== "absent") && <p>{"Не найдено кеширование в разрешенном списке."}</p>}
      <p className="field-help">{"Задерживается каталог, к которому не могут быть отнесены или содержится ссылка. Проверка будет проведена еще раз до очистки, и премьера будет действовать в течение 10 минут."}</p>
      <div className="cache-protected" aria-label={"Защищенные материалы"}>
        <strong>{"Сохранение:"}</strong>
        {inventory.protected.map(item => <p key={item.title}>{item.title}{"Выяснилось: "}{item.present}{" Где?"}{item.unknown ? `，${item.unknown} Не подтверждено` : ""}</p>)}
        <p>{"Системные базы данных, содержание проектов и перманентные диски не участвуют в сканировании или очистке."}</p>
      </div>
      <div className="cache-recovery" aria-label={"Кашевое восстановление партий"}>
        <h4>{"Кашевое восстановление партий"}</h4>
        <p className="field-help">{"Копия все еще занимает дисковое пространство и не будет автоматически удалена."}</p>
        {!inventory.batches.length && <p className="field-help">{"В настоящее время нет возможности восстановить их."}</p>}
        {inventory.batches.map(batch => <div className="setting-summary-row" key={batch.id}>
          <span>{new Date(batch.created_at * 1000).toLocaleString()} · {batch.count}{" Кэширование"}</span>
          <button disabled={disabled} onClick={() => mutate("restore", batch.id)}>{"Восстановление запасов"}</button>
        </div>)}
      </div>
    </>}
    <p className="field-help">{"Оценки, защитные данные и процессы восстановительной очистки ссылаются на claude-post-ban-cleanup и Claude-Guardian, реализованные независимым компанией Cage."}</p>
  </section>;
}
