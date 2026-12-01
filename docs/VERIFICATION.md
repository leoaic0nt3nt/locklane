# Проверка сборок Locklane

## Managed 0.3.0-beta.1 · 1 декабря 2026

На Mac с Apple Silicon запущен лаунчер и отдельный временный Docker-стенд с WireGuard и сервером доступа по TLS. Для проверки экрана использован одноразовый тестовый профиль. В графическом прогоне тестовая обвязка подставляла положительный ответ только на проверку системной политики хоста. Отдельно обычный бинарник на этом Mac распознал отсутствие настроенной политики Locklane и отказал в запуске. Настройки рабочего Mac сохранялись.

| Проверка | Наблюдаемый результат |
| --- | --- |
| Код, проект, установка | Сервер выдал допуск, лаунчер скопировал Git-проект, проверил IP и скачал пакеты Claude через шлюз от непривилегированного пользователя. Пакеты установились на стадии Docker-сборки с отключённой сетью. Хеши Desktop для arm64 и amd64 сверены с подписанным индексом Anthropic. |
| Официальное окно | В браузере панели отобразился стартовый экран Claude for Linux 6.28899.6. Из его контейнера измерен выданный IPv4. [Снимок реального окна](managed-desktop-guest.png) |
| Обрыв работающего WireGuard | Интерфейс выключили при открытом окне. Проверка не получила прямого IPv4 или IPv6, рабочий контейнер остановился. Штатная кнопка подключения пересобрала повреждённый сетевой маршрут и вернула прежний IP. |
| Сбой и повторный запуск | Лаунчер завершили аварийно при доступном интернете. По истечении пульса контейнер потерял выход. После запуска лаунчера вернулся только шлюз. Окно Claude осталось закрытым. |
| Ручное выключение и отзыв доступа | Ручное отключение сохранилось после рестарта. Отозванная подписка закрыла новый запуск. В обоих случаях архив проекта удалось сохранить. |
| Политика Windows | PowerShell сформировал восемь правил и сохранил постороннюю пустую коллекцию. Тесты отклонили режим аудита, отсутствующее правило, другую группу и исключение. Проверка выполнялась в PowerShell на macOS. |
| Автоматические проверки | Go-тесты с детектором гонок и vet. Регрессии охватывают срок пульса, неполную запись, сохранение inode на общем диске VM, Origin и токен WebSocket, изоляцию Compose и отрисовку кадров noVNC. |

Для публичного релиза остаются нативная установка с перезагрузкой Mac и Windows, запуск обычного Claude из Finder и меню «Пуск» при активных политиках, вход реального подписчика в Anthropic и платный запрос во вкладке Code. Preview-архивы настроены на локальный сервер доступа. Коммерческое распространение требует рабочего адреса сервера, пула IP и подписанных выпусков.

## Managed 0.2.0-beta.2 · 1 декабря 2026

На Mac с Apple Silicon запущен лаунчер из скачанного архива. Отдельная временная Linux-машина обслуживала WireGuard, сервер доступа по TLS и Docker. Локальный адрес предварительной сборки направлял запросы в этот тестовый сервер.

| Сценарий | Результат |
| --- | --- |
| Код и скачивание | Администратор выдал код. Страница предложила сборки Mac и Windows. Неверный код отклонён. У архива Mac совпал SHA-256 и прошла проверка локальной подписи. |
| Первый запуск | В браузере введён код, выбрана папка Git и создана копия последнего коммита. Тестовый файл `.env` исключён. |
| Защищённый терминал | Официальный Claude Code 2.1.333 открылся в терминале лаунчера. Контейнер работал с UID 1000, Docker socket отсутствовал, внешний IPv4 совпал с закреплённым. |
| Потеря связи | При остановке монитора истёк допуск в ядре. После удаления WireGuard и восстановления обычного маршрута подключение по IPv4, DNS и IPv6 из тестовой среды осталось закрытым. Повторный запуск терминала был отклонён. |
| Возврат и отзыв | После продления и перезапуска среда подтвердила тот же IPv4. Отзыв закрыл сетевой доступ, скачивание по коду и запуск терминала. |
| Сохранение работы | Тестовая запись внутри контейнера изменила только копию. Список изменений и ZIP проверены. ZIP также скачан кнопкой в браузере после отзыва и перезапуска лаунчера. |

Интерфейс отрисован на 1280 × 820 и 390 × 844. Пройдены Go-тесты с детектором гонок, go vet и проверка целостности обоих архивов. Нативный запуск Windows, банковская оплата, логин и платный запрос к Anthropic в этот прогон не входили.

## Исходная версия · 18 ноября 2026

Runtime proof: [CI workflow and public runs](https://github.com/leoaic0nt3nt/locklane/actions/workflows/ci.yml). The initial beta was tested in the private development repository before publication.

- Go tests passed on actual macOS, Windows and Ubuntu runners.
- Real upstream Xray / sing-box binaries accepted ten generated protocol/transport fixtures.
- Fifteen integration checks passed on an isolated Linux Docker engine with synthetic WireGuard and Shadowsocks servers. They include positive routes, exact IP verification, the actual Claude Code `--version` without account login, least privilege, blocked private networks/Docker DNS/IPv6/direct-interface attempts, an existing TCP stream after tunnel removal, a restored ordinary route, wrong pinned IP, locked IP discovery, the private SOCKS bridge, and proxy TUN removal.
- The real local HTTP backend passed token/Origin enforcement, redacted import, separate secret storage, denial of launch/pin without a verified gateway and single-panel reopening.
- The redesigned UI was rendered at 1280×800 and 390×844. Home contains no visible setup inputs. Settings tabs, Escape and first-launch setup were exercised in Chromium without JS errors. Additional **UI-only fixtures** checked saving, discovery, pinning, IP refresh, launcher visibility, wrong IP and stale status. UI fixtures are not VPN/network proof.
- Four architecture-specific archives are built: macOS arm64 / amd64, Windows arm64 / amd64. Local Mac bundles are signed ad hoc and checked with `codesign --verify --deep --strict`. Binary headers are inspected; archives are scanned for local profiles and QA data.

Not claimed: live paid-provider accounts; every transport against a real remote server; real Tailscale account setup in this new container; Windows ARM native installation; native Windows/Mac full cold boot, sleep/wake and network handover; independent security review; Apple notarization / Windows Authenticode. Those remain gates for a stable broad release; see ACCEPTANCE.md. Existing host VPN, LuLu and Claude settings were not modified by product setup/testing.
