import { isWindows, isMac } from "./platform.mjs";
import React, { useEffect, useState } from "react";
import { FolderMinus, FolderOpen, LoaderCircle, PencilLine, Plus } from "lucide-react";
import { api, native, nativeAvailable } from "./api";
import { SafetyMessage } from "./safety-message";
import { Modal } from "./views";
import { MacOSProjectApproval } from "./macos-project-approval";
import { ProjectRecovery } from "./project-recovery";
import { projectGroups, projectName, rememberClientProjectName } from "./workspace-state.mjs";
import { getClientContext, isRemoteClient } from "./client-context.mjs";

export function ProjectDialog({
  status,
  initialPath = "",
  activate = true,
  onClose,
  onOpened,
  onRemoved,
  onSettings,
}) {
  const groups = projectGroups(status);
  const projects = groups.map(group => group.workspace);
  const initialGroup = groups.find(group => group.folders.includes(initialPath));
  const [adding, setAdding] = useState(Boolean(initialPath && !initialGroup) || projects.length === 0);
  const [path, setPath] = useState(initialGroup?.workspace || initialPath || groups.find(group => group.folders.includes(status.workspace))?.workspace || projects[0] || "");
  const [editing, setEditing] = useState("");
  const [name, setName] = useState("");
  const [folders, setFolders] = useState([]);
  const [error, setError] = useState("");
  const [recovery, setRecovery] = useState("");
  const [pending, setPending] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [removeTarget, setRemoveTarget] = useState("");
  const [removed, setRemoved] = useState([]);
  const [directories, setDirectories] = useState(null);
  const [browsing, setBrowsing] = useState(false);
  const remote = isRemoteClient();
  const context = getClientContext();
  const canShare = remote && nativeAvailable() && context.connection?.manifest?.capabilities?.client_project_share === true;
  const [shares, setShares] = useState([]);
  const [writeAccess, setWriteAccess] = useState(false);
  const [sharing, setSharing] = useState(false);
  useEffect(() => {
    if (!canShare) return;
    let current = true;
    api("/client/project-shares").then(({ shares }) => {
      if (current) {
        (shares || []).forEach(rememberClientProjectName);
        setShares(shares || []);
      }
    }).catch((e) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [canShare, context.connection_id]);
  const share = async () => {
    setSubmitting(true); setError("");
    try {
      const item = await native("shareLocalProject", { mode: writeAccess ? "write" : "read" });
      if (item.canceled) return;
      rememberClientProjectName(item);
      setShares((old) => [...old.filter((s) => s.id !== item.id), item]);
      setPath(item.guest_path); setAdding(false); setSharing(false);
      const result = await api("/projects/open", { workspace: item.guest_path, add: false, activate });
      await onOpened(result.workspace);
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  };
  const revoke = async (item) => {
    setSubmitting(true); setError("");
    try {
      await api("/client/project-shares/" + item.id, undefined, "DELETE");
      setShares((old) => old.filter((s) => s.id !== item.id));
      if (path === item.guest_path) setPath(status.workspace || "");
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  };
  const projectList = [...new Set([...projects, ...shares.map((s) => s.guest_path)])].filter(project => !removed.includes(project));
  const displayName = value => projectName(value, groups);
  const selectedGroup = groups.find(group => group.workspace === path);
  const draftFolders = [...new Set([...folders, ...(path.trim() ? [path.trim()] : [])])];
  const appendFolder = value => {
    const folder = value.trim();
    if (!folder) return;
    setFolders(previous => [...new Set([...previous, folder])]);
    setName(previous => previous || projectName(folder));
    setPath(""); setError("");
  };
  const edit = () => {
    if (!selectedGroup) return;
    setEditing(selectedGroup.workspace); setName(selectedGroup.name);
    setFolders(selectedGroup.folders); setPath(""); setAdding(true); setError("");
  };
  const selectedShare = shares.find((item) => item.guest_path === path);
  const busy = submitting || Boolean(status.job?.running);
  const remove = async () => {
    if (busy || !removeTarget) return;
    setSubmitting(true); setError("");
    try {
      const result = await api("/projects/remove", { workspace: removeTarget });
      setRemoved(previous => [...previous, removeTarget]);
      setPath(result.workspace || "");
      if (!result.workspace) setAdding(true);
      setRemoveTarget("");
      await onRemoved?.(removeTarget, result.workspace);
    } catch (e) { setError(e.message); }
    finally { setSubmitting(false); }
  };
  const browse = async (directory = path.trim()) => {
    setBrowsing(true); setError("");
    try { setDirectories(await api(`/projects/directories?${new URLSearchParams({ path: directory })}`)); }
    catch (e) { setError(e.message); }
    finally { setBrowsing(false); }
  };
  const choose = async () => {
    if (remote) { await browse(); return; }
    setBrowsing(true);
    try {
      const selected = await native("chooseFolder");
      if (selected) {
        appendFolder(selected);
      }
    } catch {
      setError("Не удалось выбрать папку, пожалуйста, заполните прямой путь.");
    } finally {
      setBrowsing(false);
    }
  };
  const add = () => {
    setAdding(true);
    setEditing(""); setName(""); setFolders([]);
    setPath("");
    setError("");
    if (remote) void browse("");
    else if (nativeAvailable()) void choose();
  };
  const performOpen = async () => {
    let workspace = path.trim();
    if (adding) {
      const saved = await api("/projects/save", {
        workspace: editing, name: name.trim() || projectName(draftFolders[0]), folders: draftFolders,
      });
      if (saved.approval) {
        setPending({ workspace: saved.workspace, grant: saved.approval });
        return;
      }
      workspace = saved.workspace;
      setEditing(saved.workspace);
    }
    const result = await api("/projects/open", { workspace, add: false, activate });
    if (result.approval) setPending({ workspace: result.workspace, grant: result.approval });
    else await onOpened(result.workspace);
  };
  const open = async (event) => {
    event?.preventDefault();
    if (busy || sharing || removeTarget || !status.ready || !(adding ? draftFolders.length : path.trim())) return;
    setSubmitting(true);
    setError("");
    setRecovery("");
    try {
      await performOpen();
    } catch (e) {
      setError(e.message);
      setRecovery(e.recovery || "");
    } finally {
      setSubmitting(false);
    }
  };
  if (pending) return <MacOSProjectApproval pending={pending} onClose={onClose} onSettings={onSettings} onCheck={async () => {
    await performOpen();
  }} />;
  return (
    <Modal
      title={adding ? editing ? "Редакционные проекты" : "Создание проектов" : activate ? "Открыть проект" : "Выбор работ"}
      onClose={busy ? undefined : onClose}
      footer={
        <>
          <span className="save-note">
            {busy
              ? submitting ? removeTarget ? "Планы сняты..." : "Включаем проект..." : status.job?.message
              : adding ? editing ? "История встречи сохранена" : "Первый папка - это по умолчанию каталог" : "Использование лицензированных проектов Cage"}
          </span>
          <button disabled={busy} onClick={onClose}>{"Отмена"}</button>
          <button
            className="primary"
            form="open-project"
            type="submit"
            disabled={!(adding ? draftFolders.length : path.trim()) || busy || sharing || Boolean(removeTarget) || !status.ready}
          >
            {busy ? (
              <LoaderCircle className="spin" size={15} />
            ) : (
              <FolderOpen size={15} />
            )}
            {adding ? editing ? "Сохранение проектов" : "Создание проектов" : activate ? "Открыть проект" : "Используйте этот проект"}
          </button>
        </>
      }
    >
      <form
        id="open-project"
        className="modal-body project-form"
        onSubmit={open}
      >
        <p>{adding ? "Название проекта и добавление файлов, которые необходимо использовать вместе." : activate ? "Выберите проект, который вы хотите открыть, или добавьте новый проект." : "Выберите рабочий список из списка проектов Cage. Новые проекты лицензированы и распространяются Cage."}</p>
        {canShare && <>
          <button type="button" className="quiet-button project-picker-add" onClick={() => { setSharing(!sharing); setWriteAccess(false); }} disabled={busy} aria-expanded={sharing}>
            <FolderOpen size={16} />{"Поделиться своим проектом..."}</button>
          {sharing && <fieldset className="project-picker-list project-permissions" disabled={busy}>
            <legend>{"Поделиться"}{context.name || "Современный облачный Cage"}</legend>
            <p className="field-help">{"Облачные программы читают проекты по запросу. Документы, Git, элементы данных и цепочки."}</p>
            <label><input type="checkbox" checked={writeAccess} onChange={(e) => setWriteAccess(e.target.checked)} />{"Позвольте облаку изменять и удалять файлы проектов на сети"}</label>
            <button type="button" onClick={share}>{"Выберите домашнюю папку..."}</button>
          </fieldset>}
        </>}
        {!sharing && !adding && <>
          <fieldset className="project-picker-list" disabled={busy || Boolean(removeTarget)}>
            <legend>{"Проекты"}</legend>
            {projectList.map((project) => <div className={`project-picker-row ${path === project ? "selected" : ""}`} key={project}>
              <label className="project-picker-item">
                <input type="radio" name="project" value={project} checked={path === project} onChange={() => { setPath(project); setError(""); }} />
                <FolderOpen size={18} aria-hidden="true" />
                <span>
                  <strong>{displayName(project)}</strong>
                  <small>{shares.find((s) => s.guest_path === project)?.path || groups.find(g => g.workspace === project)?.folders.join(" · ") || project}</small>
                  {status.project_errors?.some((item) => (groups.find(group => group.workspace === project)?.folders || [project]).includes(item.path)) && <small>{"Необходимо пересоединиться, выбрать последующие испытания"}</small>}
                </span>
              </label>
              {path === project && !selectedShare && !removeTarget && <div className="project-picker-actions">
                {selectedGroup && <button type="button" className="icon-button" aria-label={"Название редактирования и папки..."} disabled={busy || !status.ready} onClick={edit}><PencilLine size={16} aria-hidden="true" /></button>}
                {activate && <button type="button" className="icon-button project-picker-remove" aria-label={"Снять проект из Cage"} disabled={busy} onClick={() => { setRemoveTarget(path); setError(""); setRecovery(""); }}><FolderMinus size={16} aria-hidden="true" /></button>}
              </div>}
            </div>)}
          </fieldset>
          {selectedShare && <button type="button" disabled={submitting} onClick={() => revoke(selectedShare)}>{"Прекратите делиться собственными проектами"}{selectedShare.readonly ? "Просто читайте." : "Читать и писать"}）</button>}
          {removeTarget && <section className="project-picker-list" aria-label={"Подтверждение снятия проектов"}>
            <p>{"Удаление цинка"}{displayName(removeTarget)}{"Сноска отменяет использование всех связанных папок. Оригинальные файлы и история сеансов сохраняются, и после того, как они будут добавлены в один и тот же каталог, можно продолжить использовать историю."}</p>
            <p className="field-help">{"Сначала сохраняйте файл и закрывайте терминал проекта, текущие сеансы и редакторы. После удаления текущего проекта выберите оставшиеся проекты; после удаления последнего проекта можно снова добавить папку файлов."}</p>
            <button type="button" disabled={busy} onClick={() => { setRemoveTarget(""); setError(""); }}>{"Отмена отмена"}</button>
            <button type="button" disabled={busy} onClick={remove}>{"Подтверждение снятия проектов"}</button>
          </section>}
          <button type="button" className="quiet-button project-picker-add" onClick={add} disabled={busy || Boolean(removeTarget) || !status.ready}><Plus size={16} />{remote ? "Добавить облачные проекты..." : "Добавить собственный проект..."}</button>
        </>}
        {!sharing && adding && <>
          {projects.length > 0 && <button type="button" className="quiet-button project-picker-add" disabled={busy} onClick={() => { setAdding(false); setEditing(""); setFolders([]); setPending(null); setPath(groups.find(group => group.folders.includes(status.workspace))?.workspace || projects[0]); setError(""); }}>{"Возвращение к уже существующим проектам"}</button>}
          <label htmlFor="project-name">{"Наименование проекта"}</label>
          <input id="project-name" autoFocus value={name} maxLength={100} onChange={event => setName(event.target.value)} placeholder={"Например, учебная система."} disabled={busy} />
          <label>{"Источник файлов"}</label>
          {folders.length > 0 && <ul className="project-folder-list" aria-label={"Завязанные папки"}>
            {folders.map((folder, index) => <li key={folder}>
              <FolderOpen size={16} aria-hidden="true" /><span><strong>{projectName(folder)}</strong><small>{folder}</small></span>
              {index === 0 && <small className="project-folder-default">{"По умолчанию"}</small>}
              <button type="button" disabled={busy || folder === editing} aria-label={`Удаление папок ${projectName(folder)}`} title={folder === editing ? "Дефолтные папки для соединения истории сеансов должны храниться" : "Развязать папки"} onClick={() => setFolders(previous => previous.filter(value => value !== folder))}>{"Удаление"}</button>
            </li>)}
          </ul>}
          <label htmlFor="project-path">{"Добавить папки"}</label>
          <div className="folder-input">
          <input
            id="project-path"
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
              setError("");
            }}
            placeholder={remote ? "/home/cage/Projects/my-project" : isWindows ? "C:/Users/Your name/Projects/my-project" : isMac ? "/Users/Your name/Projects/my-project" : "/home/Твоё имя/Projects/my-project"}
            disabled={busy}
            spellCheck="false"
            autoComplete="off"
          />
          {path.trim() && <button type="button" disabled={busy} onClick={() => appendFolder(path)}>{"Добавить"}</button>}
          {(remote || nativeAvailable()) && (
            <button type="button" onClick={choose} disabled={busy || browsing}>
              {browsing ? "Я читаю..." : remote ? "Просмотреть облачные папки..." : "Выберите папку..."}
            </button>
          )}
          </div>
          {remote && directories && <section className="remote-directory-picker" aria-label={"Облачные папки"}>
            <div className="remote-directory-heading"><strong>{directories.path}</strong><button type="button" disabled={browsing} onClick={() => setDirectories(null)}>{"Восстановить"}</button></div>
            <div className="remote-directory-list">
              {directories.parent && <button type="button" disabled={browsing} onClick={() => browse(directories.parent)}>{"Возвращение в более высокую папку"}</button>}
              {directories.directories?.map((directory) => <button type="button" key={directory.path} disabled={browsing} onClick={() => browse(directory.path)}><FolderOpen size={16} />{directory.name}</button>)}
              {directories.directories?.length === 0 && <p className="field-help">{"В этом каталоге нет просматриваемых папок."}</p>}
            </div>
            <button type="button" disabled={browsing || !directories.selectable} onClick={() => { appendFolder(directories.path); setDirectories(null); }}>{"Выберите этот облачный папка"}</button>
          </section>}
        </>}
        {adding && <p className="field-help">{"Клод запускается из дефолтного папки и может читать и писать остальные файлы. После изменения в пакете, заданные в строй или возобновленные сеансы вступают в силу."}{editing && "Дефолтные папки для использования в истории сеансов, связанных с ними, должны быть сохранены."}</p>}
        <p className="field-help project-picker-note">
          <span>{remote ? "Облачные проекты хранятся на серверах." : "Изменения в связанных папках будут записываться непосредственно в устройство."}</span>
          <span>{"Все проекты используют общую среду Cage, имеют терминалы и веб-страницы, которые будут работать."}</span>
        </p>
        {!status.ready && <p className="field-help">{"Добавить или открыть проекты после того, как окружающая среда будет готова."}</p>}
        {error && (
          <div className="error-message" role="alert">
            <SafetyMessage message={error} />
            {recovery && <ProjectRecovery recovery={recovery} disabled={busy} onRetry={() => void open()}
              onSettings={onSettings} onSessionClosed={() => void open()} />}
          </div>
        )}
      </form>
    </Modal>
  );
}
