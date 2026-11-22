import React, { useEffect, useRef, useState } from "react";
import { api, writeClipboard } from "./api";
import { QrCode } from "lucide-react";

export function MobilePairSettings({ relay, savedRelay, onChange, onConfirm }) {
  const [custom, setCustom] = useState(Boolean(relay));
  const [token, setToken] = useState("");
  const [code, setCode] = useState(null);
  const [paired, setPaired] = useState(false);
  const [device, setDevice] = useState(null);
  const [power, setPower] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const statusRevision = useRef(0);
  useEffect(() => {
    let active = true;
    const check = async () => {
      const revision = statusRevision.current;
      try {
        const state = await api("/mobile-pair");
        if (!active || revision !== statusRevision.current) return;
        setPaired(state.paired);
        setDevice(state.paired ? state.device ?? null : null);
        setPower(state.paired ? state.keep_awake ?? null : null);
        if (state.paired) setCode(null);
        else if (code && Date.now() >= Date.parse(code.expires)) {
          setCode(null);
          setNotice("2D-код истек, пожалуйста, перепроизведите.");
        } else if (code && state.status.includes("未完成")) {
          setCode(null);
          setNotice(state.status);
        }
      } catch (e) {
        if (active && revision === statusRevision.current) setNotice(e.message);
      }
    };
    check();
    const timer = setInterval(check, code ? 1500 : 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [code]);
  async function generate() {
    setBusy(true);
    setNotice("");
    setCode(null);
    try {
      setCode(
        await api("/mobile-pair", {
          relay: savedRelay,
          admin: custom ? token : "",
        }),
      );
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (
      !(await onConfirm({
        title: "Убрать параллельный телефон?",
        body: device?.model
          ? `Удаление ${device.model} После этого мобильный телефон должен быть перепрограммирован, чтобы получить доступ к рабочему столу.`
          : "Он должен быть перепрофилирован, чтобы получить доступ к рабочей площадке.",
        confirm: "Снять мобильный",
      }))
    )
      return;
    setBusy(true);
    try {
      await api("/mobile-pair", {}, "DELETE");
      statusRevision.current++;
      setPaired(false);
      setDevice(null);
      setPower(null);
      setNotice("");
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }
  // Center the QR and its actions. Relay controls use the same theme below.
  return (
    <section className="remote-link-settings" aria-label={"Дистанционная связь"}>
      <div className="section-title">
        <h3>{"Дистанционная связь"}</h3>
        <p>{"После сочетания мобильных устройств можно открыть удаленный браузер и Claude Desktop, а также продолжить Claude Code беседу."}</p>
      </div>
      <section className="remote-pair-card" aria-label={"Мобильные пары"}>
        <h4>{paired ? "Мобильные телефоны уже в паре." : "Включить Кэйдж с мобильным телефоном"}</h4>
        {paired && (
          <p className="remote-pair-device" aria-label={"Смотреть мобильные телефоны"}>
            {device?.model ? (
              <>
                <strong>{device.model}</strong>
                <span>{device.platform === "ios" ? "iOS" : "Android"}</span>
              </>
            ) : (
              <span>{"Модель остается в наличии, после обновления мобильного устройства Cage свяжитесь снова."}</span>
            )}
          </p>
        )}
        {paired ? (
          <p role="status">{"На мобильном телефоне можно нажать \"пересоединение\" и открыть рабочий стол."}</p>
        ) : (
          <p className="remote-pair-instruction">{"Откройте телефон Cage, выберите \"соединение компьютера\", сканируйте двойной диаграммный код с помощью \"связи с помощью сканирования\" или выберите \"С помощью параллельного кода\" наклеить параллельный код, скопированный на компьютере."}</p>
        )}
        {paired && power?.active && <p className="note">{"Дистанционные станции просят хозяина сохранить работу, чтобы экраны могли нормально выключаться."}</p>}
        {paired && power?.error && <p role="alert">{"Неэффективность противозачаточного сна:"}{power.error}</p>}
        {code && (
          <div className="remote-pair-code">
            <img
              src={code.image}
              alt={"Мобильные коды в двухмерном паре"}
              width="320"
              height="320"
            />
            <p className="field-help">{"Двухмерный код действует около двух минут и может быть обновлен после его истечения."}</p>
          </div>
        )}
        {!code && !paired && (
          <div className="remote-pair-placeholder" aria-hidden="true">
            <QrCode size={64} strokeWidth={1.25} />
          </div>
        )}
        <div className="remote-pair-actions">
          {paired ? (
            <button type="button" disabled={busy} onClick={remove}>{"Удаление параллельных телефонов"}</button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy || relay !== savedRelay || (custom && !relay)}
              onClick={generate}
            >
              <QrCode size={18} />
              {busy ? "- Я думаю, что это..." : code ? "Обновление двухмерного кода" : "Создание двойного двумерного кода"}
            </button>
          )}
          {code && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await writeClipboard(code.manual);
                  setNotice("Код одноразового двойства скопирован и может быть напечатан на мобильном телефоне.");
                } catch {
                  setNotice("Не удалось скопировать, пожалуйста, используйте двумерный код.");
                }
              }}
            >{"Копировать пароль"}</button>
          )}
        </div>
        {!paired && (
          <p className="remote-pair-privacy">{"Вы можете только предоставить 2D-код или паре кодов для телефона, который вы хотите разрешить."}</p>
        )}
        {notice && <p role="status">{notice}</p>}
      </section>
      <section className="remote-relay-settings" aria-label={"Установка второстепенного"}>
        <div className="remote-relay-row">
          <div>
            <h4>{"Услуги по регенерации"}</h4>
            <p className="field-help">{"Официальные или самостоятельные сервисы могут быть использованы с помощью подключения мобильных телефонов к компьютерам."}</p>
          </div>
          <div
            className="remote-relay-options"
            role="group"
            aria-label={"Услуги по регенерации"}
          >
            <button
              type="button"
              aria-pressed={!custom}
              onClick={() => {
                setCustom(false);
                setToken("");
                onChange("");
                setCode(null);
              }}
            >{"Официальный ретрансляционный канал Cage"}</button>
            <button
              type="button"
              aria-pressed={custom}
              onClick={() => setCustom(true)}
            >{"Самоустройство восстановления"}</button>
          </div>
        </div>
        {custom && (
          <>
            <label>{"Адрес самосоздания"}<input
                value={relay}
                placeholder="https://relay.example.com"
                onChange={(e) => {
                  onChange(e.target.value);
                  setToken("");
                  setCode(null);
                }}
              />
            </label>
            <label>{"Управление значками (выборный)"}<input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
          </>
        )}
        {relay !== savedRelay && (
          <small>{"После сохранения настройки можно использовать новый последовательный код для создания паров."}</small>
        )}
      </section>
    </section>
  );
}
