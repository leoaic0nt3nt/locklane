import React, { useState } from "react";
import {
  ShieldCheck,
  ShieldAlert,
  Check,
  CircleHelp,
  X,
  LoaderCircle,
  ArrowUpRight,
  Copy,
  Settings,
  ChevronDown,
} from "lucide-react";
import { api, writeClipboard } from "./api";
import { Modal } from "./views";
import { DeviceChecks } from "./device-checks";
import { networkState, reportForSharing } from "./safety-state.mjs";

const diagnostics = [
  {
    name: "Качество IP",
    source: "ip.net.coffee",
    url: "https://ip.net.coffee/claude/",
    description: "Смотреть свойства IP, ASN, рейтинг доверия и диагностику сети.",
  },
  {
    name: "Информация о браузере",
    source: "fuck-claude.vercel.app",
    url: "https://fuck-claude.vercel.app/",
    description: "Общественное оценивание браузерных сигналов для просмотра часовых поясов, языков, шрифтов и т. д.",
    attribution: "Оригинальный проект FuckClaude был создан и поддерживается Лин Сяо Тао.",
    links: [
      { label: "Официальный сайт проекта", url: "https://fuck-claude.vercel.app/" },
      { label: "Открытые хранилища", url: "https://github.com/LinXiaoTao/FuckClaude" },
      {
        label: "Первоначальное представление",
        url: "https://github.com/LinXiaoTao/FuckClaude/commit/420c79bb0531b12ea2788e726ffbf81075111737",
      },
    ],
  },
];

export async function bindDetectedMacOSExit(ip, onConfirm) {
  if (!(await onConfirm({ title: "Закрепить выходной IP?", body: `Терминал, браузер и прокси в виртуальной машине показали ${ip}. Сохрани адрес, перезапусти виртуальную машину и проверь связь ещё раз.`, confirm: "Закрепить IP" }))) return null;
  return api("/macos/exit-policy", { ip });
}

export function SafetyPanel({
  status,
  onClose,
  onSettings,
  onOpenPage,
  onConfirm,
}) {
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const network = networkState(status),
    safety = status.safety || {},
    report = safety.report;
  const busy = Boolean(status.job?.running),
    online = network.mode === "open";
  const passed =
    report?.checks?.filter((c) => c.critical && c.state === "passed").length ||
    0;
  const total = report?.checks?.filter((c) => c.critical).length || 0;
  const run = async () => {
    setError("");
    if (
      status.vm_running &&
      !safety.gate &&
      !(await onConfirm({
        title: "Перезапустить среду для сетевой проверки?",
        body: "Сохрани работу в терминале. Сессия завершится. Файлы проекта и данные браузера сохранятся.",
        confirm: "Перезапустить и проверить",
      }))
    )
      return;
    try {
      await api(status.ready && safety.gate ? "/safety/check" : "/start", {});
    } catch (e) {
      setError(e.message);
    }
  };
  const pause = async () => {
    setError("");
    try {
      await api("/safety/close", {});
    } catch (e) {
      setError(e.message);
    }
  };
  const copy = async () => {
    try {
      await writeClipboard(JSON.stringify(reportForSharing(report), null, 2));
      setNotice("Копированный отчет, без удостоверений агента, IP-адресов и маршрута самолета");
    } catch {
      setError("Не удалось написать в домашнюю скрипку, пожалуйста, проверьте разрешения на скрипку в браузере.");
    }
  };
  const open = async (url) => {
    if (await onOpenPage(url)) onClose();
  };
  return (
    <Modal
      title={"Сеть и изоляционный контроль"}
      wide
      onClose={onClose}
      footer={
        <>
          <span className="save-note">
            {busy ? status.job.message : "Онлайн-терминал и файлы остаются доступны, когда Интернет закрыт"}
          </span>
          {(online || network.mode === "checking") && (
            <button onClick={pause}>
              {network.mode === "checking" ? "Отключить отслеживание и отключить сеть" : "Задержка сети"}
            </button>
          )}
          <button className="primary" disabled={busy} onClick={run}>
            {busy ? (
              <LoaderCircle size={15} className="spin" />
            ) : (
              <ShieldCheck size={15} />
            )}
            {busy
              ? "Проведение проверки"
              : online
                ? "Приостановка и повторная проверка"
                : status.ready && safety.gate
                  ? "Повторить проверку"
                  : status.vm_running
                    ? "Перезапустить и проверить"
                    : "Запуск и проверка"}
          </button>
        </>
      }
    >
      <div className="modal-body safety-body">
        {safety.macos_exit_candidate?.ip && <button disabled={busy} onClick={async () => {
          try { if (await bindDetectedMacOSExit(safety.macos_exit_candidate.ip, onConfirm)) setNotice("Фиксированный экспорт представлен, пожалуйста, запустите пассажирский самолет после его сохранения и проверьте его повторно."); }
          catch (e) { setError(e.message); }
        }}>{"Закрепить проверенный выходной IP "}{safety.macos_exit_candidate.ip}</button>}
        <div className={`safety-summary ${network.mode}`}>
          {online ? (
            <ShieldCheck size={27} />
          ) : network.mode === "checking" ? (
            <LoaderCircle size={27} className="spin" />
          ) : (
            <ShieldAlert size={27} />
          )}
          <div>
            <h3>{network.label}</h3>
            <p>
              {busy
                ? status.job.message
                : online
                  ? status.network_error || "Проверки пройдены. Cage продолжает следить за выходным IP и состоянием среды."
                  : status.network_error || safety.error ||
                    safety.gate?.reason ||
                    "Доступ откроется после успешной проверки."}
            </p>
          </div>
          <button className="text-button" onClick={() => onSettings("network")}>
            <Settings size={15} />{"Правила выходного IP"}</button>
        </div>
        {(error || notice) && (
          <div
            role="status"
            className={error ? "error-message" : "inline-info"}
          >
            {error || notice}
          </div>
        )}
        <div className="safety-section-heading">
          <h4>{"Ключевые проверки"}</h4>
          <span>{total ? `${passed} / ${total} Пройдено` : "Проверки ещё не запускались"}</span>
          {report && (
            <button className="text-button" onClick={copy}>
              <Copy size={14} />{"Скопировать отчёт"}</button>
          )}
        </div>
        {report ? (
          <>
            <p className="safety-timestamp">{"Проверка "}{new Date(report.created_at).toLocaleString("ru-RU")} ·{" "}
              {online ? "Интернет доступен" : "Интернет заблокирован"}
            </p>
            <div className="safety-checks">
              {report.checks
                .filter((check) => check.critical)
                .map((check) => {
                  const Icon =
                    check.state === "passed"
                      ? Check
                      : check.state === "failed"
                        ? X
                        : CircleHelp;
                  return (
                    <details
                      className={`safety-check ${check.state}`}
                      key={check.id}
                    >
                      <summary>
                        <Icon size={16} />
                        <strong>{check.title}</strong>
                        <span>
                          {check.state === "passed"
                            ? "Пройдено"
                            : check.state === "failed"
                              ? "Не пройдено"
                              : busy && check.checked_at === report.created_at
                                ? "Проверка"
                                : "Неизвестно"}
                        </span>
                        <ChevronDown size={14} />
                      </summary>
                      <div>
                        <p>{check.evidence}</p>
                        {check.state !== "passed" && check.remedy && (
                          <p className="check-remedy">{check.remedy}</p>
                        )}
                      </div>
                    </details>
                  );
                })}
            </div>
          </>
        ) : (
          <p className="safety-empty">{"Проверка охватывает правила выхода, провайдерские неисправности, DNS, общий каталог, хост-адрес управления, а также фактические настройки систем и браузеров."}</p>
        )}
        <DeviceChecks disabled={busy || !status.vm_running} />
        {report?.checks?.some((check) => !check.critical) && (
          <div className="safety-advisories">
            {report.checks
              .filter((check) => !check.critical)
              .map((check) => (
                <p key={check.id}>
                  <CircleHelp size={15} />
                  <span>
                    <strong>{check.title}</strong>
                    {check.evidence}
                  </span>
                </p>
              ))}
          </div>
        )}
        <div className="safety-section-heading">
          <h4>{"Общественное дополнение"}</h4>
          <span>{"Уведомления о том, как не участвовать в доступе к сети"}</span>
        </div>
        <div className="diagnostic-sites">
          {diagnostics.map((site) => (
            <div key={site.url}>
              <strong>{site.name}</strong>
              <small>{site.source}</small>
              <p>{site.description}</p>
              <button disabled={!online || busy} onClick={() => open(site.url)}>{"Открывается в Cage."}<ArrowUpRight size={14} />
              </button>
              {site.attribution && (
                <div className="safety-scope">
                  <p>{site.attribution}</p>
                  <div className="safety-sources">
                    {site.links.map((link) => (
                      <button
                        key={link.url}
                        className="text-button"
                        disabled={!online || busy}
                        onClick={() => open(link.url)}
                      >
                        {link.label}
                        <ArrowUpRight size={12} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
        <p className="field-help">{"После нажатия на сайт третьего лица. Сайт получает выходный IP Cage и может читать информацию о браузере, доступную на странице."}</p>
        <details className="safety-scope">
          <summary>{"Сфера и источники проверки"}</summary>
          <p>{"Текущая версия проверяет выход IPv4, закрывается IPv6 и UDP. Окончается мониторинг экспорта примерно каждые 30 секунд; местоположение исходит из IP-базы данных, а городские решения ошибочны."}</p>
          <p>{"Отчет содержит стратегию и образцовые данные о времени работы, которые не могут заменить полный виртуализированный аудит и не представляют собой предсказания по аккаунтам платформы или блокировке."}</p>
          <div className="safety-sources">
            <span>{"Методы ссылки"}</span>
            <button
              className="text-button"
              disabled={!online}
              onClick={() =>
                open("https://github.com/YOURSJEYO/claude-switcher")
              }
            >
              claude-switcher
              <ArrowUpRight size={12} />
            </button>
            <button
              className="text-button"
              disabled={!online}
              onClick={() =>
                open("https://github.com/DUNHKpcc/Claude-Guardian")
              }
            >
              Claude-Guardian
              <ArrowUpRight size={12} />
            </button>
          </div>
        </details>
      </div>
    </Modal>
  );
}
