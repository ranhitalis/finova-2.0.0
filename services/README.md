# Finova Go Microservices

Демонстрационная структура backend для Finova. Каждый домен разворачивается независимо, имеет собственное хранилище и общается через API Gateway и события.

## Сервисы

- `api-gateway` — авторизация, rate limit, маршрутизация REST/gRPC.
- `accounts` — счета, карты, балансы и реквизиты.
- `payments` — переводы, операции, идемпотентность.
- `deposits` — продукты вкладов, ставки, начисление процентов.
- `investments` — портфель, сделки, котировки и доходность.
- `analytics` — агрегация расходов и финансовые рекомендации.
- `market-news` — нормализация новостных источников и рыночных индикаторов.
- `ai-insights` — структурированный JSON-анализ новостей и портфеля.
- `notifications` — push, email и SMS уведомления.

## Принципы

- Go 1.23, стандартный `net/http`, structured logging.
- Database-per-service: PostgreSQL; Redis для кэша и идемпотентности.
- NATS JetStream/Kafka для событий `PaymentCreated`, `DepositOpened`, `PortfolioUpdated`.
- OpenTelemetry + Prometheus для трассировки и метрик.
- Контракты API находятся в `contracts/openapi.yaml`.
