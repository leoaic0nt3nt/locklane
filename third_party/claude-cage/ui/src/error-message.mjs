export function operationName(path = "", method = "GET") {
  const reading = method === "GET";
  if (path === "/client/about") return reading ? "Получение версии приложения" : "Проверка обновлений";
  if (path.startsWith("/api/mobile/cli")) return reading ? "Чтение сообщений сессии" : "Управление сессией";
  if (path.startsWith("/api/mobile/browser")) return "Подключение к браузеру";
  if (path.startsWith("/api/mobile/desktop")) return "Подключение к Claude Desktop";
  if (path.startsWith("/environment/resources")) return reading ? "Чтение настроек ресурсов" : "Применение настроек ресурсов";
  if (path === "/environment/initialization") return reading ? "Чтение хода установки" : "Сохранение хода установки";
  if (path.startsWith("/environment/versions")) return "Проверка версий компонентов";
  if (path.startsWith("/environment/macos-screen-sharing")) return "Подключение к экрану виртуального Mac";
  if (path === "/environment/cache/inventory") return "Проверка кеша среды";
  if (path === "/environment/cache/clean") return "Очистка выбранного кеша";
  if (path === "/environment/cache/restore") return "Восстановление кеша";
  if (path.startsWith("/environment/")) return "Обновление среды";
  if (path.startsWith("/input/files") || path.startsWith("/browser/files")) return "Передача файлов";
  if (path.startsWith("/tailscale")) return reading ? "Проверка состояния Tailscale" : "Управление Tailscale";
  if (path.startsWith("/browser")) return "Управление браузером";
  if (path.startsWith("/proxy")) return reading ? "Чтение настроек прокси" : "Применение настроек прокси";
  if (path.startsWith("/safety")) return "Проверка подключения";
  if (path.startsWith("/settings/probe")) return "Проверка выходного IP";
  if (path.startsWith("/settings")) return reading ? "Чтение настроек" : "Сохранение настроек";
  if (path.startsWith("/diagnostics/export")) return "Экспорт диагностического архива";
  if (path.startsWith("/diagnostics")) return "Чтение журнала диагностики";
  if (path.startsWith("/projects")) return "Подключение папки проекта";
  if (path.startsWith("/account")) return "Действие с аккаунтом";
  if (path.startsWith("/claude-desktop")) return "Управление Claude Desktop";
  if (path.startsWith("/terminals")) return "Подключение терминала";
  if (path === "/start") return "Запуск среды";
  if (path === "/stop") return "Остановка среды";
  return "Подключение к рабочей среде Cage";
}

export function httpErrorMessage(path, status, text = "", contentType = "", method = "GET") {
  // Preserve specific upstream diagnostics, while filtering HTML and opaque output.
  const message = text.trim();
  if (contentType.startsWith("text/plain") && message.length <= 2000 && /\p{Script=Han}/u.test(message) && !/<(?:html|body|script|!doctype)\b/i.test(message)) return message;
  if (path === "/settings" && method === "POST" && status === 503) {
    return "Не удалось подтвердить сохранение настроек (HTTP 503). Когда связь восстановится, проверь настройки перед повторным сохранением.";
  }
  const action = operationName(path, method);
  const reasons = {
    400: "Служба отклонила запрос. Проверь введённые данные. Если ошибка повторится, выгрузи архив диагностики в настройках.",
    401: "Сессия входа завершилась. Подключись к Cage заново и повтори действие.",
    403: "Доступ запрещён. Открой рабочую среду заново из приложения Cage.",
    404: "Служба не предоставляет эту функцию. Проверь версии приложения и службы.",
    409: "Состояние среды изменилось или другая операция ещё выполняется. Дождись завершения и обнови состояние.",
    413: "Размер файла или запроса превышает лимит. Уменьши размер или передай файлы частями.",
    423: "Cage заблокирован. Разблокируй аккаунт и повтори действие.",
    429: "Слишком много запросов. Подожди немного перед повторной попыткой.",
    500: "Служба вернула ошибку при обработке запроса. Выгрузи архив диагностики в настройках.",
    502: "Служба не смогла подключиться к среде. Проверь, запущена ли она и работают ли её компоненты.",
    503: "Служба ещё не готова или перезапускается. Дождись восстановления подключения.",
    504: "Истекло время ожидания. После восстановления связи проверь, выполнилось ли действие.",
  };
  return `${action} · ошибка HTTP ${status}. ${reasons[status] || "Причину определить не удалось. Выгрузи архив диагностики в настройках."}`;
}

export function connectionErrorMessage(path, method = "GET") {
  return `${operationName(path, method)}. Связь со службой Cage прервалась. Подключись ещё раз. Если шло сохранение или загрузка, проверь результат перед повторной попыткой.`;
}

export function nativeFailureMessage(action, message = "") {
  if (/\p{Script=Han}/u.test(message) && !["文件操作失败", "原生操作超时，请重试", "操作失败"].includes(message)) return message;
  const names = {
    chooseFolder: "Выбор папки",
    chooseUploadFiles: "Выбор файлов для загрузки",
    uploadHostFiles: "Загрузка файлов с компьютера",
    openHostPath: "Открытие файла на компьютере",
    exportDiagnostics: "Экспорт диагностического архива",
    appUpdate: "Обновление приложения",
    clipboardRead: "Чтение буфера обмена",
    clipboardWrite: "Запись в буфер обмена",
    refreshSession: "Восстановление сессии входа",
  };
  const reason = /timeout|超时/i.test(message) ? "Истекло время ожидания ответа." : "Причину ошибки определить не удалось.";
  return `${names[action] || "Действие на компьютере"}. ${reason} Подключись к Cage ещё раз. Если ошибка повторится, выгрузи архив диагностики в настройках.`;
}
