import React, { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { api, native, nativeAvailable } from "./api";

export function InitializationStorage({ value, onChange, disabled }) {
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (value) return;
    let live = true;
    api("/environment/storage").then(location => {
      if (live) onChange({ location, directory: location.suggested_directory || location.directory });
    }).catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, [Boolean(value), onChange, attempt]);
  const locked = disabled || !value || value.location.has_environment;
  async function choose() {
    try {
      const directory = await native("chooseFolder", { purpose: "environmentStorage" });
      if (directory) { onChange({ ...value, directory }); setError(""); }
    } catch (error) { setError(error.message); }
  }
  return <section className="initialization-storage" aria-label={"Категория экологического хранения"}>
    <label htmlFor="initialization-directory">{"Сохранение каталогов"}</label>
    <p>{"Здесь хранятся системные зеркалы, загруженные кешевые и виртуальные диски."}</p>
    <p>{"Это каталог экологических данных Cage. Приложения, обновляемые, перемещаемые или демонтируемые, сохраняют данные здесь; не удаляйте их вручную."}</p>
    <div className="initialization-directory-control">
      <input id="initialization-directory" value={value?.directory || ""} disabled={locked} spellCheck={false} placeholder={value ? "Пожалуйста, введите полный маршрут в каталог хранения" : "Я читаю дефолтный каталог..."} onChange={event => onChange({ ...value, directory: event.target.value })} />
      {nativeAvailable() && <button type="button" disabled={locked} onClick={choose}><FolderOpen size={16} />{"Выбрать папку"}</button>}
    </div>
    {value?.location.has_environment && <p>{"Виртуальные диски уже имеются и продолжают использовать оригинальный каталог. После завершения инициирования можно перемещаться в настройках."}</p>}
    {error && <p role="alert">{error}<button onClick={() => { setError(""); retry(value => value + 1); }}>{"Перечитывать"}</button></p>}
  </section>;
}
