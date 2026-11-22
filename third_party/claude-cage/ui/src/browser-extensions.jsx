import React, { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, FolderInput, Puzzle, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { api, uploadFile } from './api';
import { assertConnection, getClientContext } from './client-context.mjs';
import { InlineSelect } from './inline-select';

function Permissions({ item, expanded = false }) {
  const permissions = [...(item.permissions || []), ...(item.hostPermissions || [])];
  return <details className="extension-permissions" open={expanded || undefined}><summary>{"Разрешения и доступ к сайту"}{permissions.length ? `（${permissions.length}）` : ''}</summary>
    {permissions.length ? <ul>{permissions.map((value, index) => <li key={index}>{value}</li>)}</ul> : <p>{"Дополнительные права не заявлены."}</p>}</details>;
}

function LocalExtensionImport({ existing, onUpdated, onClose }) {
  const [profiles, setProfiles] = useState(null), [profileID, setProfileID] = useState('');
  const [selected, setSelected] = useState(new Set()), [results, setResults] = useState({});
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    api('/client/browser-extensions').then(data => { if (alive.current) { setProfiles(data.profiles); setProfileID(data.profiles[0]?.id || ''); } })
      .catch(error => { if (alive.current) setError(error.message); });
    return () => { alive.current = false; };
  }, []);
  const profile = profiles?.find(item => item.id === profileID);
  const installed = new Set(existing.map(item => item.source));
  const completed = Object.values(results).some(value => value.startsWith("Импортировано"));
  const eligible = item => item.compatible && !installed.has(`${profileID}:${item.id}`);
  const importCount = profile?.extensions.filter(item => selected.has(item.id) && eligible(item)).length || 0;
  const choose = value => { setProfileID(value); setSelected(new Set()); setResults({}); setError(''); };
  const importSelected = async () => {
    if (busy || !profile) return;
    const connection = getClientContext().connection_id;
    setBusy(true); setError('');
    for (const item of profile.extensions.filter(item => selected.has(item.id) && eligible(item))) {
      let pending;
      try {
        assertConnection(connection);
        if (!alive.current) break;
        setResults(previous => ({ ...previous, [item.id]: "Импортируем…" }));
        const response = await fetch('/api/client/browser-extensions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: profileID, id: item.id, version: item.version }) });
        if (!response.ok) throw new Error((await response.text()).trim());
        const file = new File([await response.blob()], item.id + '.zip', { type: 'application/zip' });
        assertConnection(connection);
        if (!alive.current) break;
        pending = await uploadFile('/browser/extensions/upload', file);
        assertConnection(connection);
        if (!alive.current) throw new Error("Импорт остановлен");
        const next = await api('/browser/extensions', { mode: 'install', session: pending.session, target: `${profileID}:${item.id}`, enabled: item.state_known && item.enabled });
        pending = null;
        if (alive.current) { onUpdated(next.items); setResults(previous => ({ ...previous, [item.id]: item.state_known && item.enabled ? "Импортировано и включено" : "Импортировано, оставлено выключенным" })); }
      } catch (error) {
        if (pending && getClientContext().connection_id === connection) await api('/browser/extensions', { mode: 'cancel', session: pending.session }).catch(() => {});
        if (alive.current) setResults(previous => ({ ...previous, [item.id]: "Ошибка импорта · " + error.message }));
        if (getClientContext().connection_id !== connection) break;
      }
    }
    if (alive.current) setBusy(false);
  };
  return <section className="extension-import" aria-label={"Ввозимые и расширенные из самолета"}>
    <div className="browser-setting-heading"><h3>{"Ввозимые из браузера"}</h3><button className="icon-button" aria-label={"Выключить внутренний вход"} disabled={busy} onClick={onClose}><X size={16} /></button></div>
    <p>{"Копируя выбранное расширение и состояние отключения. Счет браузера, cookie и данные расширения входа сохраняются в браузере."}</p>
    {error && <p className="browser-settings-error" role="alert">{error}</p>}
    {!profiles && !error && <p role="status">{"Я ищу конфигурацию браузера..."}</p>}
    {profiles?.length === 0 && <p>{"Не удалось найти расширение для Edge, Chrome, Brave или Chromium."}</p>}
    {Boolean(profiles?.length) && <>
      <label className="browser-setting-field">{"Конфигурация браузера"}<InlineSelect aria-label={"Конфигурация браузера"} value={profileID} disabled={busy} onValueChange={choose}>
        {profiles.map(item => <option value={item.id} key={item.id}>{item.browser} · {item.name}</option>)}
      </InlineSelect></label>
      <div className="extension-import-actions"><button disabled={busy} onClick={() => setSelected(new Set(profile?.extensions.filter(eligible).map(item => item.id)))}>{"Выберите все совместимые расширения"}</button>
        {completed && !busy && !importCount ? <button className="primary" onClick={onClose}>{"Завершен и закрыт"}</button> : <button className="primary" disabled={busy || !importCount} onClick={importSelected}><Download size={15} />{busy ? "Ввозится..." : `Ввозить выбранное расширение${importCount}）`}</button>}</div>
      {!profile?.extensions.length && <p>{"В этом конфигурации нет четкого расширения."}</p>}
      {profile?.extensions.map(item => <article className="extension-import-row" key={item.id}>
        <label><input type="checkbox" disabled={busy || !eligible(item)} checked={selected.has(item.id)} onChange={event => setSelected(previous => { const next = new Set(previous); if (event.target.checked) next.add(item.id); else next.delete(item.id); return next; })} />
          <strong>{item.name}</strong><span>{item.version}</span></label>
        <p className="extension-import-state" role={results[item.id] ? 'status' : undefined}>{results[item.id] || (!item.compatible ? "Не поддерживает эту расширенную версию, поддерживает только Manifest V3" : installed.has(`${profileID}:${item.id}`) ? "Импортировано" : !item.state_known ? "Не удалось прочесть состояние включения и отключения после ввоза" : item.enabled ? "Включенный" : "Самолет выключен.")}</p>
        {item.compatible && !item.identity_preserved && <p>{"Идентификация этого расширения может быть изменена, и возможно, потребуется переконфигурировать функции, зависящие от идентификации браузера или авторизации."}</p>}
        <Permissions item={item} />
      </article>)}
    </>}
  </section>;
}

export function BrowserExtensions({ onOpenPage, onInternal, onConfirm }) {
  const [items, setItems] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState('');
  const [preview, setPreview] = useState(null), [importing, setImporting] = useState(false);
  const file = useRef(), alive = useRef(true), pending = useRef(null);
  const connection = useRef(getClientContext().connection_id);
  const load = async () => {
    setError('');
    try { const result = await api('/browser/extensions', { mode: 'list' }); if (alive.current) setItems(result.items); }
    catch (error) { if (alive.current) setError(error.message); }
  };
  useEffect(() => {
    void load();
    return () => { alive.current = false; if (pending.current && getClientContext().connection_id === connection.current) void api('/browser/extensions', { mode: 'cancel', session: pending.current }).catch(() => {}); };
  }, []);
  const select = async event => {
    const selected = event.target.files?.[0]; event.target.value = '';
    if (!selected) return;
    if (selected.size > 32 << 20) { setError("Расширение ZIP не может превышать 32 МБ"); return; }
    setBusy('upload'); setError('');
    try {
      const result = await uploadFile('/browser/extensions/upload', selected);
      if (!alive.current) { if (getClientContext().connection_id === connection.current) await api('/browser/extensions', { mode: 'cancel', session: result.session }); return; }
      pending.current = result.session; setPreview(result);
    } catch (error) { if (alive.current) setError(error.message); }
    finally { if (alive.current) setBusy(''); }
  };
  const act = async (mode, id) => {
    if (busy) return;
    if (mode === 'remove' && !(await onConfirm({ title: "Снять это расширение?", body: "Расширение будет удалено из браузера Cage.", confirm: "Удаление расширения" }))) return;
    setBusy(id || mode); setError('');
    try {
      const result = await api('/browser/extensions', { mode, id, ...(mode === 'install' ? { session: preview.session } : {}) });
      if (mode === 'install' || mode === 'cancel') { pending.current = null; setPreview(null); }
      if (result.native) await onInternal('extensions', result.id);
      else if (result.id && result.url) await onOpenPage(result);
      else if (result.items) setItems(result.items);
    } catch (error) { setError(error.message); }
    finally { setBusy(''); }
  };
  const cancel = async () => {
    setBusy('cancel'); setError('');
    try { await api('/browser/extensions', { mode: 'cancel', session: preview.session }); pending.current = null; setPreview(null); }
    catch (error) { setError(error.message); }
    finally { setBusy(''); }
  };
  return <div className="browser-extensions">
    <div className="browser-setting-actions">
      <button className="primary" disabled={Boolean(busy || preview)} onClick={() => file.current?.click()}><Upload size={15} />{"Добавить расширение ZIP"}</button>
      <button disabled={Boolean(busy || preview)} onClick={() => setImporting(true)}><FolderInput size={15} />{"Ввозимые из самолета"}</button>
      <button aria-label={"Восстановление расширения"} disabled={Boolean(busy)} onClick={load}><RefreshCw size={15} /></button>
    </div>
    <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={select} aria-label={"Выбор расширения ZIP"} />
    <p>{"Поддерживает расширение Chromium Manifest V3. Расширение работает в среде Cage и имеет доступ к веб-сайтам с заявленными разрешениями."}</p>
    {error && <p className="browser-settings-error" role="alert">{error}</p>}
    {busy === 'upload' && <p role="status">{"Я читаю расширение..."}</p>}
    {preview && <section className="extension-install-preview" aria-label={"Подтверждение расширенной установки"}>
      <h3>{"Подтверждение установки "}{preview.name}</h3><p>{"Издание "}{preview.version}</p><p>{preview.description}</p>
      <Permissions item={preview} expanded />
      <div className="browser-setting-actions"><button className="primary" disabled={Boolean(busy)} onClick={() => act('install')}>{"Установка расширения"}</button><button disabled={Boolean(busy)} onClick={cancel}>{"Отмена"}</button></div>
    </section>}
    {importing && <LocalExtensionImport existing={items || []} onUpdated={setItems} onClose={() => setImporting(false)} />}
    <div className="browser-setting-heading"><h3>{"Установленные расширения"}{items ? `（${items.length}）` : ''}</h3></div>
    {items === null && !error ? <p role="status">{"Я читаю расширение..."}</p> : items?.length === 0 ? <div className="extension-empty"><Puzzle size={28} /><strong>{"Удобнее использовать браузер"}</strong><p>{"Добавить расширение, или импортировать его из своего браузера."}</p></div> : items?.map(item => <article className="extension-item" key={item.id}>
      <div className="browser-setting-heading"><div><strong>{item.name}</strong><span className="extension-version">{item.version}</span></div>
        <label className="extension-enable"><input type="checkbox" aria-label={`Включение ${item.name}`} checked={Boolean(item.enabled)} disabled={Boolean(busy) || item.mayDisable === false} onChange={() => act(item.enabled ? 'disable' : 'enable', item.id)} />{item.enabled ? "Включено" : "Выключено"}</label></div>
      {item.description && <p>{item.description}</p>}{item.error && <p role="alert" className="browser-settings-error">{item.error}</p>}
      <Permissions item={item} />
      <div className="extension-item-footer"><span>{item.id}</span><div className="browser-setting-actions">
        {item.optionsUrl && <button disabled={Boolean(busy) || !item.enabled} onClick={() => act('options', item.id)}>{"Выбор расширения"}</button>}
        <button disabled={Boolean(busy) || item.mayDisable === false} onClick={() => act('remove', item.id)}><Trash2 size={14} />{item.managed ? "Удаление" : "Управление"}</button>
      </div></div>
    </article>)}
    <div className="browser-settings-links"><button onClick={() => onInternal('extensions')}><ExternalLink size={15} />{"Chromium расширяет управление"}</button>
      <button onClick={() => onOpenPage({ url: 'https://chromewebstore.google.com/', kind: 'web' })}><ExternalLink size={15} />{"Открытие расширенного магазина"}</button></div>
  </div>;
}
