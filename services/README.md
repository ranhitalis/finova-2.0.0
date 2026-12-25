# Finova Go Backend

Go-каркас backend для дальнейшего развития Finova. Это не заявление о готовых production-микросервисах: часть сервисов является рабочим каркасом, а внешние провайдеры требуют настройки. В коде запрещены выдуманные балансы, котировки, новости и AI-ответы.

## Сервисы

- `portfolio` — SQLite-backed API для сохранённых операций, summary и idempotency.
- `accounts` — честный API-каркас без seeded fake accounts.
- `ai-insights` — честный статус `GROK_NOT_CONFIGURED` до подключения xAI.
- `market-news` — каркас news domain.
- `contracts/` — API contracts.
- `migrations/` — SQLite/PostgreSQL migration starting points.

Планируемые домены:

- `api-gateway` — маршрутизация REST/gRPC и rate limit.
- `import-service` — CSV/XLSX и брокерские выписки.
- `instruments` — тикеры, ISIN, FIGI и биржи.
- `market-data` — адаптеры реальных провайдеров котировок.
- `analytics` — P&L, доходность, drawdown и риск.
- `ai-analysis` — context builder и интеграция Grok/xAI.
- `notifications` — уведомления по подтверждённым событиям.

## Принципы

- Go 1.23, стандартный `net/http`, structured logging.
- SQLite используется для desktop/local portfolio service; PostgreSQL готовится для web.
- Database-per-service допускается только после фиксации доменных контрактов.
- NATS JetStream/Kafka для событий `PaymentCreated`, `DepositOpened`, `PortfolioUpdated`.
- OpenTelemetry + Prometheus для трассировки и метрик.
- Контракты API находятся в `contracts/openapi.yaml`.

## Запуск portfolio service

```bash
cd services
go mod tidy
FINOVA_DATA_DB=/path/to/finova.sqlite PORT=8090 go run ./portfolio
```

Сервис создаёт schema migrations и таблицу transactions, но не вставляет demo-операции. Для записи операции обязателен заголовок `Idempotency-Key`.

```bash
curl http://localhost:8090/health
curl http://localhost:8090/v1/portfolio/summary?profile_id=local
curl http://localhost:8090/v1/transactions?profile_id=local
```

Если Grok не настроен, `ai-insights` возвращает честный HTTP 503, а не выдуманный ответ. Реальный xAI provider и market/news providers должны быть подключены через конфигурацию и отдельные адаптеры.
