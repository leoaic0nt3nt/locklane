import React, { useEffect, useState } from "react";
import { api } from "./api";
import { InlineSelect } from "./inline-select";
import { SafetyMessage } from "./safety-message";

const textFields = [
  ["hostname", "Доменное имя", "Оставьте без использования случайных названий ПК", 15],
  ["username", "Linux-аккаунты", "Оставляя пустое произвольное создание", 24],
  ["work_home", "Каталог владельца рабочего счета", "Оставьте свой /home/< рабочий счет>", 69],
  ["browser_username", "Официальный учетный запись в браузер Linux", "Оставление свободного произвольного генерирования должно отличаться от учетной записи работы", 24],
  ["browser_home", "Категория владельцев браузерных аккаунтов", "Оставьте /home/< браузерный аккаунт>", 69],
  ["extension_name", "Название расширения Linux Control", "Оставьте свободные выборы", 64],
];
const dimensions = [["display", "Виртуальный дисплей Linux"], ["browser", "Оригинальное окно браузера"]];

const nativeFields = new Set(["hostname", "browser_width", "browser_height", "webgl", "canvas", "graphics_backend"]);
const backendSystems = { metal: "macos", d3d11: "windows-11", vulkan: "linux" };

export function guestOptionsForSystem(input, system) {
  const native = system === "macos" || system === "windows-11";
  const options = native
    ? Object.fromEntries(Object.entries(input).filter(([key]) => nativeFields.has(key)))
    : { ...input };
  const required = backendSystems[options.graphics_backend];
  if (required && required !== (native ? system : "linux")) delete options.graphics_backend;
  return options;
}

export function GuestProfileOptions({ value, onChange, disabled, system }) {
  const [saved, setSaved] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [editable, setEditable] = useState(false);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [capabilities, setCapabilities] = useState(null);
  useEffect(() => {
    let live = true;
    api("/environment/guest-profile").then(result => {
      if (!live) return;
      setSaved(result.profile); setEditable(result.editable); setLoaded(true);
      setCapabilities(result);
      if (!result.editable) onChange(null);
    }).catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, [onChange]);
  const native = system === "macos" || system === "windows-11";
  const options = guestOptionsForSystem(saved || value || {}, system);
  const locked = disabled || !editable || generating;
  const set = (key, next) => {
    const updated = { ...(value || {}), [key]: next };
    if (key === "webgl" && next === "disabled") updated.graphics_backend = "auto";
    if (key === "gpu_backend" && next === "virgl" && updated.graphics_backend === "vulkan") updated.graphics_backend = "opengl";
    onChange(updated);
  };
  async function randomize() {
    setGenerating(true); setError("");
    try {
      const preview = await api("/environment/guest-profile/preview", { webgl: options.webgl || "native", canvas: options.canvas || "native", graphics_backend: options.graphics_backend || "auto", gpu_backend: options.gpu_backend || "default" });
      onChange(guestOptionsForSystem(preview, system));
    }
    catch (error) { setError(error.message); }
    finally { setGenerating(false); }
  }
  return <details className="guest-profile-options"><summary>{"Название и конфигурация первичного оборудования"}</summary>
    <p>{"Рекомендуется выбрать естественное, легко запоминающееся имя, которое отличается от вашего прежнего экологического статуса. Имя пользователя, главный каталог, имя хозяина и размер могут заполняться самостоятельно; при оставлении места в пустоте создается набор исходных значений, которые совпадают с последующими загрузками."}</p>
    {error && <p role="alert"><SafetyMessage message={error} /></p>}
    {loaded && !editable && <p>{saved ? "Создаваемая конфигурация этой среды сохранена, и в дальнейшем установка будет использоваться следующая настройка:" : "В настоящее время существуют среды, использующие первоначальную конфигурацию; эти варианты используются для создания независимых новых условий."}</p>}
    {loaded && (editable || saved) && <fieldset disabled={locked}>
      {textFields.filter(([key]) => !native || key === "hostname").map(([key, label, placeholder, maxLength]) => <label key={key}>{label}<input value={options[key] || ""} maxLength={maxLength} placeholder={placeholder} onChange={event => set(key, event.target.value)} autoComplete="off" /></label>)}
      {dimensions.filter(([key]) => !native || key === "browser").map(([key, label]) => <label key={key}>{label}<span className="guest-profile-size">{["width", "height"].map((axis, i) => <React.Fragment key={axis}>{i > 0 && " × "}<input type="number" min={i ? 600 : 800} max={i ? 2160 : 3840} placeholder={i ? "Высокий (случайный)" : "Второе место:"} value={options[`${key}_${axis}`] || ""} onChange={event => set(`${key}_${axis}`, event.target.value === "" ? 0 : Number(event.target.value))} /></React.Fragment>)}</span></label>)}
      {!native && <label>{"Аудио устройство (автоматически выбирает реальную модель)"}<output>{options.audio_description || `Создание ${capabilities?.audio_models?.length || 12} Случайный выбор в модели`}</output><small>{"Название модели совпадает с идентификатором устройства; случайные задние задние задние задние задние задние задние задние задние задние задние задние задние."}</small></label>}
      <label>{"Идентификация браузера"}<output>{"Следуйте браузеру, который фактически установлен, чтобы UA соответствовал Hints клиента."}</output></label>
      <label>{"Задняя часть рисунка"}<InlineSelect inline aria-label={"Задняя часть рисунка"} value={options.graphics_backend || "auto"} onValueChange={value => set("graphics_backend", value)} disabled={locked || options.webgl === "disabled"}><option value="auto">{"Автоматическое оборудование для пассажирского самолета"}</option>{system === "macos" && <option value="metal">ANGLE / Metal</option>}{system === "windows-11" && <option value="d3d11">ANGLE / D3D11</option>}{!native && <option value="vulkan" disabled={options.gpu_backend === "virgl"}>{"ANGLE / Vulkan(необходимо поддерживать драйв, VirGL не подходит)"}</option>}<option value="opengl">ANGLE / OpenGL</option><option value="software">{"Модель совместимости программного обеспечения SwiftShader"}</option></InlineSelect></label>
      {!native && capabilities?.host_os === "linux" && !capabilities.container && <label>{"Виртуальные GPU"}<InlineSelect inline aria-label={"Виртуальные GPU"} value={options.gpu_backend || "default"} onValueChange={value => set("gpu_backend", value)}><option value="default">{"Использование существующих виртуальных устройств"}</option><option value="virgl">{"QEMU VirGL + DRI3 ((экспериментально, требует хостинга GPU)"}</option></InlineSelect></label>}
      <label>WebGL<InlineSelect inline aria-label="WebGL" value={options.webgl || "native"} onValueChange={value => set("webgl", value)}><option value="native">{"Используя натуралтичные графические возможности пассажиров"}</option><option value="disabled">{"3D-графические возможности для закрытия веб-страниц"}</option></InlineSelect></label>
      <label>{"Canvas для чтения изображений"}<InlineSelect inline aria-label={"Canvas для чтения изображений"} value={options.canvas || "native"} onValueChange={value => set("canvas", value)}><option value="native">{"Позвольте странице читать изображения Canvas"}</option><option value="blocked">{"Предотвращение чтения изображений Canvas"}</option></InlineSelect></label>
      <p>{"Название заднего кода указывает на фактический маршрут передачи, который необходимо проверить в окружающей среде, чтобы получить аппаратное ускорение или нет. Запрет на отключение WebGL или блокировку Canvas от чтения может повлиять на некоторые сайты; эти варианты не заменяют графическую карту, которая действительно управляет сообщениями."}</p>
      <button type="button" onClick={randomize}>{generating ? "- Я думаю, что это..." : "Регенерация рандомизированных названий и размеров"}</button>
    </fieldset>}
  </details>;
}
