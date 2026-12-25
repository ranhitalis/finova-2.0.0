# Finova

Finova — учебная финансовая платформа с локальным SQLite-режимом, web-режимом на PostgreSQL, портфелем, вкладами, инвестиционными операциями, новостями и AI-контуром Grok/xAI.

## Что находится в репозитории

- `client/` — React + TypeScript frontend.
- `server/` — текущий Node.js/Express/tRPC backend, SQLite и PostgreSQL adapters.
- `electron/` — Windows desktop wrapper.
- `services/` — заготовка Go-модулей для будущего backend-перехода.
- `drizzle/` — SQL schema и relations.
- `docs/` — техническая документация и мастер-промпты.
- `release/Finova 1.0.0.exe` — Windows portable x64 artifact.
- `requirements.md` — текущие продуктовые требования.
- `docs/architecture.md` — архитектурные решения.

## Текущий статус

Репозиторий содержит переходную рабочую версию. Текущий backend написан на Node.js и запускается как единый процесс. SQLite используется для local/desktop режима, PostgreSQL — для web режима. В проекте есть simulator-покупка активов, создание и усреднение позиций, проводки, runtime XAI key и передача в AI контекста пользователя и новостей.

Целевая версия должна принимать реальные импортированные брокерские операции, получать проверенные котировки и настоящие новости, рассчитывать фактический портфель и передавать этот контекст в Grok с source IDs. Simulator-операции нельзя смешивать с реальными импортированными операциями.

## Локальная разработка

Требуется Node.js и pnpm 10.18.0.

```bash
pnpm install
pnpm check
pnpm test -- --run
pnpm build
pnpm dev
```

Для desktop portable-сборки:

```bash
pnpm desktop:build
```

Production web требует `FINOVA_POSTGRES_URL`. Desktop/local режим использует `FINOVA_DATA_DIR` и SQLite.

Не помещайте API keys, `.env`-файлы, локальные базы или реальные брокерские выписки в Git. XAI key должен задаваться через защищённую переменную окружения или вводиться в приложении.

## Документы

- [Техническое описание backend](docs/finova_backend_technical_spec.txt)
- [Мастер-промпт информационно-аналитической системы](docs/master_prompt_finova_real_market_analytics.txt)
- [Промпт для исправления Finova другой ИИ](docs/prompt_for_other_ai_finova_working_system.txt)
