import React, { useEffect, useState } from 'react';
import { Globe2, Info, LayoutPanelLeft, Puzzle, Search, ShieldCheck, ExternalLink } from 'lucide-react';
import { api } from './api';
import { InlineSelect } from './inline-select';
import { BrowserCookies } from './browser-cookies';
import { BrowserExtensions } from './browser-extensions';
import './browser-settings.css';

const sections = [
  { id: 'general', title: "Новая вкладка", icon: Globe2, search: "Запускать страницу с новыми тегами Главная страница По умолчанию Адрес Адрес" },
  { id: 'appearance', title: "Оформление", icon: LayoutPanelLeft, search: "Оригинальное название: Оригинальное название:" },
  { id: 'privacy', title: "Конфиденциальность и данные сайта", icon: ShieldCheck, search: "Конфиденциальность cookie Данные сайта Разрешения Удаление записи просмотра" },
  { id: 'extensions', title: "Расширение", icon: Puzzle, search: "Расширение плагины Управление установкой Импортировать Edge Chrome" },
  { id: 'about', title: "О браузере", icon: Info, search: "О Chrome версии браузера" },
];
export function BrowserSettingsPage({ tab, tabs, currentHome, layout, onLayoutChange, onSaved, onInternal, onOpenPage, onConfirm, onSectionChange }) {
  const [section, setSection] = useState(tab.url.split('#')[1] || 'general'), [query, setQuery] = useState('');
  const [home, setHome] = useState(currentHome || 'https://www.bing.com/'), [savedHome, setSavedHome] = useState(currentHome || 'https://www.bing.com/');
  const [saving, setSaving] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cookieSession, setCookieSession] = useState('normal');
  const [info, setInfo] = useState(null);
  useEffect(() => { let live = true; api('/browser/info', {}).then(value => { if (live) setInfo(value); }).catch(() => { if (live) setInfo({ error: true }); }); return () => { live = false; }; }, []);
  useEffect(() => { const next = tab.url.split('#')[1]; if (sections.some(item => item.id === next)) { setSection(next); setQuery(''); } }, [tab.url]);
  useEffect(() => {
    let live = true;
    api('/browser/preferences').then(result => { if (live) { setHome(result.browser_home_url); setSavedHome(result.browser_home_url); } }).catch(error => { if (live) setError(error.message); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);
  const changeSection = id => { setSection(id); setQuery(''); onSectionChange?.(id); };
  const save = async event => {
    event.preventDefault(); setSaving(true); setError(''); setSaved(false);
    try { const result = await api('/browser/preferences', { browser_home_url: home }); setHome(result.browser_home_url); setSavedHome(result.browser_home_url); setSaved(true); onSaved(result); }
    catch (error) { setError(error.message); }
    finally { setSaving(false); }
  };
  const privateTab = tabs.find(item => item.incognito && !item.login);
  const cookieTab = cookieSession === 'private' && privateTab ? privateTab : tab;
  const visible = query.trim() ? sections.filter(item => `${item.title} ${item.search}`.toLowerCase().includes(query.trim().toLowerCase())) : sections.filter(item => item.id === section);
  return <section className="browser-settings-page" aria-label={"Настройки браузера"}>
    <header className="browser-settings-top"><h1>{"Настройки"}</h1><label className="browser-settings-search"><Search size={16} /><input aria-label={"Настройки браузера"} placeholder={"Поиск настройки"} value={query} onChange={event => setQuery(event.target.value)} /></label></header>
    <div className="browser-settings-layout">
      <nav className="browser-settings-nav" aria-label={"Классификация браузера"}>{sections.map(({ id, title, icon: Icon }) => <button key={id} aria-label={title} aria-description={id === 'general' && home !== savedHome ? "Не сохранившиеся изменения" : undefined} aria-current={!query && section === id ? 'page' : undefined} onClick={() => changeSection(id)}><Icon size={17} /><span>{title}</span>{id === 'general' && home !== savedHome && <span className="settings-unsaved-dot" title={"Не сохранившиеся изменения"} />}</button>)}</nav>
      <div className="browser-settings-compact-nav"><InlineSelect aria-label={"Классификация браузера"} value={section} onValueChange={changeSection}>
        {sections.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
      </InlineSelect></div>
      <div className="browser-settings-content">
        {visible.length === 0 && <div className="browser-settings-no-results"><Search size={24} /><h2>{"Не найдено соответствующих настроек"}</h2><p>{"Попробуйте настроить страницы с этикетками Cookie cookie или Extender cookie."}</p></div>}
        {visible.map(item => <section key={item.id} className="browser-settings-section" aria-label={item.title}>
          <h2>{item.title}</h2>
          {item.id === 'general' && <><p>{"Настройка сайта, который вы посещаете при открытии нового веб-страницы."}</p><form className="browser-setting-form" onSubmit={save}>
            <label className="browser-setting-field">{"Адрес страницы с новыми тегами"}<input type="url" aria-label={"Адрес страницы с новыми тегами"} required maxLength={8192} value={home} disabled={saving || loading} spellCheck="false" autoComplete="off" onChange={event => { setHome(event.target.value); setSaved(false); }} /></label>
            <p>{"Обычные теги используют один и тот же дефолтный адрес, как и теги без следов."}</p>
            <div className="browser-setting-actions"><button className="primary" disabled={saving || loading || home === savedHome}>{saving ? "Сохранить..." : "Сохранить адрес"}</button>{saved && <span role="status">{"Сохранение"}</span>}</div>
            {error && <p className="browser-settings-error" role="alert">{error}</p>}
          </form></>}
          {item.id === 'appearance' && <><p>{"Настройка тег в веб-странице и файловом редакторе."}</p><div className="browser-setting-row"><div><h3>{"Размещение этикеток"}</h3><p>{"В настоящее время в стране существуют и действуют в режиме непосредственного действия."}</p></div><InlineSelect aria-label={"Размещение этикеток"} value={layout} onValueChange={onLayoutChange}><option value="horizontal">{"В верхней строке"}</option><option value="vertical">{"Сверка (слева)"}</option></InlineSelect></div><p>{"В браузере настраиваются страницы, которые следуют за текущими форматами и цветами Cage."}</p></>}
          {item.id === 'privacy' && <><p>{"Администрация сайта сохраняет данные и права доступа в текущих сеансах браузера."}</p>
            <div className="browser-setting-row"><div><h3>{"Куки и состояние входа"}</h3><p>{"Регулярные сеансы и безотказные сеансы управляются отдельно."}</p></div><InlineSelect aria-label={"Смотреть Cookie"} value={cookieSession} onValueChange={setCookieSession}><option value="normal">{"Обычное заседание"}</option><option value="private" disabled={!privateTab}>{"Безопасное заседание"}</option></InlineSelect></div>
            <BrowserCookies key={cookieTab.id} tab={cookieTab} onClose={() => changeSection('general')} />
            <div className="browser-settings-links"><button onClick={() => onInternal('permissions')}><ExternalLink size={15} />{"Ограничения сайта"}</button><button onClick={() => onInternal('clear')}><ExternalLink size={15} />{"Удаление данных обычных сеансов"}</button></div>
          </>}
          {item.id === 'extensions' && <><p>{"Добавить и управлять расширениями для использования браузера Cage."}</p><BrowserExtensions onInternal={onInternal} onOpenPage={onOpenPage} onConfirm={onConfirm} /></>}
          {item.id === 'about' && <><p>{"Cage браузер загружается Chromium в окружающей среде."}</p><div className="browser-setting-row"><div><h3>{"Ведущий"}</h3><p>{info?.product || (info?.error ? "Информация о версии временно недоступна" : "Я читаю версию...")}</p></div></div><p>{"Загрузка файлов сохраняется через Cage в каталоге временного хранилища загрузки, и может быть сохранена в качестве альтернативы с панели загрузки."}</p></>}

        </section>)}
      </div>
    </div>
  </section>;
}
