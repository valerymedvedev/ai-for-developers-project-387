# Инструкции для агента

React/Vite находится в `apps/web`, NestJS — в `apps/api`, контракт TypeSpec — в `contract`. API реализует `GET /api/health`, `GET /api/meeting-types`, `POST /api/meeting-types`, `GET /api/meeting-types/{id}/availability`, `POST /api/bookings` и `GET /api/bookings/upcoming`. Vite проксирует `/api` в NestJS, а Docker-контейнер обслуживает API и собранный фронтенд с одного адреса.

## Команды

- `mise run setup` — установить зависимости и Git-хуки после установки инструментов через mise.
- `mise run dev` — запустить оба сервера. `mise daemons status` и `mise daemons stop` — проверить состояние и остановить их.
- `mise run check` — регенерировать API и запустить линтеры, проверку типов и тесты компонентов, SQLite, HTTP и контракта.
- `mise run test-e2e` — собрать приложение и проверить его в Chromium. Сначала выполни `mise exec -- npx playwright install chromium`.
- `mise run test-docker` — проверить образ и сохранность типа и записи на изолированном томе, идемпотентный повтор и демоданные на новом томе. `mise run check-all` — выполнить check, test-e2e и test-docker последовательно. В GitHub Actions на push и pull_request после check запускаются параллельно e2e и docker.
- `mise run generate`, `mise run lint`, `mise run typecheck`, `mise run test`, `mise run build` — отдельные задачи. Адреса и команды Docker есть в [README.md](README.md).

## Правила

- Меняй контракт в TypeSpec. Регенерируй OpenAPI, клиентский SDK и серверные маршруты. Подключай реализации через `apps/api/src/app.module.ts`. Каталоги `contract/generated` и `apps/*/src/generated` содержат результаты генерации и исключены из Git. Не редактируй их вручную.
- Используй Conventional Commits, например `feat: add meeting types` или `fix: handle booking conflicts`. Перед коммитом запускай `mise run check`.
- В конце заголовка коммита реализации указывай в скобках номер закрываемого тикета GitHub Issues. Для COL-5 используй заголовок `COL-5: feat: show meeting types (#12)`. Через пустую строку повтори Conventional Commit без префикса проекта, например `feat: show meeting types (#12)`, чтобы release-please распознал тип изменения.
- Сверяй требования со [спецификацией](SPECIFICATION.md). При пересмотре решения добавляй строку в [журнал](DECISIONS.md) со ссылкой на исходный ID.
- Сохраняй существующий workflow Хекслета.

## Agent skills

### Issue tracker

Задачи ведутся в [GitHub Issues проекта 387](https://github.com/valerymedvedev/ai-for-developers-project-387/issues).
См. [issue-tracker.md](docs/agents/issue-tracker.md).

### Triage labels

Используются пять стандартных меток Matt Pocock.
См. [triage-labels.md](docs/agents/triage-labels.md).

### Domain docs

Единый предметный контекст (single-context).
См. [domain.md](docs/agents/domain.md).

## Источники проекта 386

В первом проекте опубликованы [исходная спецификация](https://github.com/valerymedvedev/ai-for-developers-project-386/issues/11), [карта решений](https://github.com/valerymedvedev/ai-for-developers-project-386/issues/1) и [журнал решений](https://github.com/valerymedvedev/ai-for-developers-project-386/blob/master/DECISIONS.md). Используй их для сверки истории. Изменения проекта 387 фиксируй в локальных файлах [SPECIFICATION.md](SPECIFICATION.md) и [DECISIONS.md](DECISIONS.md).
