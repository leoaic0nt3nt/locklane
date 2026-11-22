import React, { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { SafetyMessage } from "./safety-message";

export function EnvironmentStorage({ status, onConfirm }) {
  const [location, setLocation] = useState(null);
  const [pending, setPending] = useState(null);
  const [directory, setDirectory] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const job = status.job;
  const recovery = status.storage_recovery?.required ? status.storage_recovery : location?.recovery;
  const storageJob = job?.kind === "storage" || job?.kind === "storage-recovery";
  const busy = submitting || Boolean(pending) || Boolean(job?.running);
  useEffect(() => {
    let live = true;
    if (pending && job?.id === pending.previousJob) return;
    if (storageJob && job.running) return;
    api("/environment/storage").then((next) => {
      if (!live) return;
      setLocation(next);
      if (pending) {
        setPending(null);
        if (job?.id === pending.id && job.error) setError(job.error);
        else if (job?.id === pending.id || next.directory && next.directory === pending.path) { setDirectory(""); setError(""); }
        else setError("Операция завершена, пожалуйста, проверьте текущий каталог окружающей среды.");
      }
    }).catch((e) => {
      if (live) { setError(e.message); setPending(null); }
    });
    return () => { live = false; };
  }, [pending, job?.id, job?.running, storageJob, status.storage_recovery?.required]);

  const choose = async () => {
    setError("");
    try {
      const selected = await native("chooseFolder", { purpose: "environmentStorage" });
      if (selected) setDirectory(selected);
    } catch { setError("Не удалось выбрать папку, пожалуйста, заполните прямо абсолютный путь."); }
  };
  const apply = async () => {
    if (!location?.directory || busy || recovery?.required) return;
    const path = directory.trim();
    if (location.has_environment && !(await onConfirm({
      title: "Перемещение местного окружения?",
      body: `Сначала файлы должны быть сохранены. Cage приостановит работу окружающей среды и терминала, чтобы скопировать виртуальный диск в ${path}, после проверки и смены местоположения. Оригинальные данные сохраняются в резервном копии, и после завершения миграции можно вручную запустить среду.`,
      confirm: "Миграционная среда",
    }))) return;
    setSubmitting(true);
    setError("");
    try {
      const accepted = await api("/environment/storage", {
        directory: path, previous: location.directory, migrate: location.has_environment,
      });
      setPending({ id: accepted.id, previousJob: job?.id, path });
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  };
  const recover = async (repair) => {
    if (busy) return;
    setSubmitting(true);
    setError("");
    try {
      const accepted = await api("/environment/storage/recover", { repair });
      setPending({ id: accepted.id, previousJob: job?.id });
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  };
  return <section className="environment-versions environment-storage" aria-label={"Сохранение в локальной среде"}>
    <h4>{"Сохранение в локальной среде"}</h4>
    {recovery?.required ? <>
      <p className="field-help">{"Восстановление окружающей среды требуется. Пожалуйста, перепробуйте использование дисков, которые были переведены. После завершения восстановления можно запустить среду."}</p>
      <p role="alert" className="error-message"><SafetyMessage message={recovery.error} /></p>
      <div className="storage-actions">
        <button type="button" disabled={busy} onClick={() => recover(false)}>{"Восстановление"}</button>
        {recovery.repair_allowed && <button type="button" disabled={busy} onClick={() => recover(true)}>{"Помощник по восстановлению и восстановлению системы"}</button>}
      </div>
      {recovery.repair_allowed && <p className="field-help storage-repair-help">{"Устройство-помощник требует разрешения на систему Windows."}</p>}
    </> : <>
    <p className="field-help">{"Системные зеркалы, загруженные кешевые и виртуальные диски могут быть помещены на другой локальный диск."}</p>
    <div className="setting-summary-row"><span>{"Текущий экологический каталог"}</span><strong>{location?.directory || "Я читаю..."}</strong></div>
    {status.environment_identity_directory && status.environment_identity_directory !== status.environment_directory &&
      <p className="field-help">{"Документы из оригинального каталога работы сохраняются в "}<code>{status.environment_identity_directory}</code>{"В случае необходимости файл может быть добавлен с рабочей столы; проекты в частном каталоге конфигураций Cage должны быть перенесены за пределами каталога конфигураций."}</p>}
    {location?.backup && <p className="field-help">{"Сохранение резервной копии до переезда "}<code>{location.backup}</code>{"• подтверждение нормальной загрузки новой среды, а также самостоятельное очищение резервной копии после полного состояния файлов и логин."}</p>}
    <label>{"Новое место хранения"}<input value={directory} onChange={(e) => { setDirectory(e.target.value); setError(""); }} spellCheck="false"
        disabled={busy || !location?.directory} placeholder={"Полный маршрут специальных пустых файлов на местном диске"} />
    </label>
    <div className="storage-actions">
      {nativeAvailable() && <button type="button" disabled={busy || !location?.directory} onClick={choose}><FolderOpen size={15} />{"Выбрать папку"}</button>}
      <button type="button" disabled={busy || !location?.directory || !directory.trim() || directory.trim() === location.directory} onClick={apply}>
        {location?.has_environment ? "Переселение в это место" : "Используйте это место"}
      </button>
    </div>
    </>}
    {storageJob && job.running && <p role="status" className="field-help">{job.message}</p>}
    {error && error !== recovery?.error && <p role="alert" className="error-message"><SafetyMessage message={error} /></p>}
  </section>;
}
