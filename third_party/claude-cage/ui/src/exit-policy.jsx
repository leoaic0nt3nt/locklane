import { InlineSelect } from "./inline-select";
import React from "react";
import { Globe2, LoaderCircle } from "lucide-react";
import { canonicalExitPolicy } from "./safety-state.mjs";

const countries =
  "US GB CA DE FR NL SE FI IE CH AU NZ JP SG KR HK MO TW IN BR".split(" ");
const names = new Intl.DisplayNames(["ru-RU"], { type: "region" });

export function ExitPolicyFields({
  value,
  onChange,
  observation,
  onProbe,
  busy,
  probing,
}) {
  const policy = { ...canonicalExitPolicy(), ...value };
  const update = (key, next) => onChange({ ...policy, [key]: next });
  const bind = () =>
    onChange(
      policy.mode === "static"
        ? { ...policy, ip: observation.ip }
        : {
            ...policy,
            country_code: observation.country_code || "",
            ...(policy.scope === "city" || policy.scope === "region"
              ? {
                  region: observation.region || "",
                  ...(policy.scope === "city" ? { city: observation.city || "" } : {}),
                }
              : {}),
          },
    );
  return (
    <>
      <div className="section-title">
        <h3>{"Правила выходного IP"}</h3>
        <p>{"Выход через материковый Китай блокируется. Для статического IP и режима без привязки к региону также проверяется страна выхода."}</p>
      </div>
      <label className="toggle-row">
        <span>
          <strong>{"Статический IP"}</strong>
          <small>{"Закрепить IPv4 за выбранным выходным сервером. При смене адреса доступ в интернет будет приостановлен."}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={policy.mode === "static"}
          onChange={(e) =>
            update("mode", e.target.checked ? "static" : "dynamic")
          }
        />
      </label>
      {policy.mode === "static" ? (
        <label>{"Закреплённый IPv4"}<input
            value={policy.ip}
            placeholder={"Определить и закрепить IP при первом подключении"}
            spellCheck="false"
            onChange={(e) => update("ip", e.target.value)}
          />
        </label>
      ) : (
        <>
          <label>{"Где может меняться динамический IP"}<InlineSelect
              aria-label={"Где может меняться динамический IP"}
              value={policy.scope}
              onValueChange={(next) => update("scope", next)}
            >
              <option value="city">{"В пределах города"}</option>
              <option value="region">{"В пределах региона"}</option>
              <option value="country">{"В пределах страны"}</option>
              <option value="any">{"Любой регион, кроме материкового Китая"}</option>
            </InlineSelect>
          </label>
          {policy.scope !== "any" && (
            <>
              <label>{"Код разрешённой страны"}<InlineSelect editable
                  aria-label={"Код разрешённой страны"}
                  value={policy.country_code}
                  onValueChange={(next) =>
                    update("country_code", next.toUpperCase())
                  }
                  placeholder={"Например, FI. Оставь пустым, чтобы сохранить страну при первой проверке."}
                  maxLength={2}
                  spellCheck="false"
                >
                  {countries.map((code) => (
                    <option key={code} value={code}>
                      {names.of(code)}
                    </option>
                  ))}
                </InlineSelect>
              </label>
              {(policy.scope === "city" || policy.scope === "region") && (
                <div className="field-row">
                  <label>{"Разрешённый регион"}<input
                      value={policy.region}
                      onChange={(e) => update("region", e.target.value)}
                      placeholder={"Например, California"}
                    />
                  </label>
                  {policy.scope === "city" && (
                    <label>{"Разрешённый город"}<input
                        value={policy.city}
                        onChange={(e) => update("city", e.target.value)}
                        placeholder={"Например, Los Angeles"}
                      />
                    </label>
                  )}
                </div>
              )}
              <p className="field-help">
                {policy.scope === "city"
                  ? "Для города проверяются также регион и страна. Используй названия из результата проверки IP."
                  : policy.scope === "region"
                    ? "Для региона также проверяется страна. Используй название из результата проверки IP."
                    : "Сначала проверь выходной IP, затем подставь найденную страну."}
              </p>
            </>
          )}
        </>
      )}
      <div className="probe-line">
        <button disabled={busy} onClick={onProbe}>
          {probing ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Globe2 size={15} />
          )}{"Проверить выходной IP"}</button>
        <button
          disabled={
            busy ||
            !observation ||
            (policy.mode === "dynamic" && policy.scope === "any")
          }
          onClick={bind}
        >{"Использовать результат проверки"}</button>
      </div>
      {observation && (
        <div className="exit-observation">
          <strong>
            {observation.country} · {observation.region} · {observation.city}
          </strong>
          <code>{observation.ip}</code>
          <small>
            {observation.country_code} ·{" "}
            {new Date(observation.checked_at).toLocaleTimeString("ru-RU")}
          </small>
        </div>
      )}
      <p className="footnote">{"У каждого выходного сервера своё правило. При первом подключении оно привязывается к результату проверки. Перезапуск, повторная проверка и смена промежуточного сервера сохраняют правило. Если страна неизвестна, адрес выходит за заданные границы или относится к материковому Китаю, Cage блокирует интернет. Терминал и файлы доступны локально."}</p>
      <p className="field-help">{"Расположение определяется приблизительно по базе IP. Проверка повторяется примерно раз в 30 секунд. Маршрутизацию внутри прокси определяют его собственные правила."}</p>
    </>
  );
}
