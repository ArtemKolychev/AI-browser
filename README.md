# AI Browser Automation Agent

Интеллектуальный агент для автоматизации браузера с использованием локальной LLM (DeepSeek). Агент принимает задачи на естественном языке и выполняет их через набор инструментов (tools).

## Возможности

- 🤖 Управление браузером через LLM (DeepSeek)
- 🔧 Набор инструментов: навигация, клики, заполнение форм, скриншоты
- 🐳 Полностью в Docker (включая локальную LLM)
- 📝 REST API для создания и мониторинга задач
- 🔍 Debug mode с сохранением скриншотов по шагам
- 📊 Логирование всех действий

## Архитектура

```
User → REST API → Orchestrator → Browser Service (Playwright)
                              → LLM Service (DeepSeek)
```

## Быстрый старт

### 1. Скачать модель DeepSeek

Скачайте GGUF модель DeepSeek и поместите в папку `models/`:

```bash
mkdir -p models
cd models

# Скачать модель (примерно 4-8 GB)
# Вариант 1: DeepSeek-R1-Distill-Qwen-7B (рекомендуется)
wget https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B.Q4_K_M.gguf

# Переименовать для удобства (или обновить docker-compose.yml)
mv DeepSeek-R1-Distill-Qwen-7B.Q4_K_M.gguf deepseek-r1-distill-qwen-7b.Q4_K_M.gguf
```

### 2. Настроить окружение

```bash
# Скопировать пример конфигурации
cp .env.example .env

# Отредактировать .env при необходимости
nano .env
```

### 3. Запустить с Docker Compose

```bash
# Собрать и запустить все сервисы
docker-compose up --build

# Или в фоновом режиме
docker-compose up -d

# Проверить логи
docker-compose logs -f ai-browser
```

Сервисы будут доступны:
- **AI Browser API**: http://localhost:3001
- **DeepSeek LLM**: http://localhost:8000

### 4. Проверить работоспособность

```bash
# Health check API
curl http://localhost:3001/health

# Health check LLM
curl http://localhost:8000/health
```

## Использование API

### Создать задачу

```bash
curl -X POST http://localhost:3001/api/task \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Fill the login form with email test@example.com and password demo123",
    "url": "https://example.com/login",
    "maxSteps": 10,
    "debug": true
  }'
```

Ответ:
```json
{
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "pending",
  "createdAt": "2026-01-05T10:30:00.000Z"
}
```

### Получить статус задачи

```bash
curl http://localhost:3001/api/task/550e8400-e29b-41d4-a716-446655440000
```

Ответ:
```json
{
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "description": "Fill the login form...",
  "url": "https://example.com/login",
  "status": "completed",
  "steps": [
    {
      "stepNumber": 1,
      "tool": "navigate",
      "parameters": { "url": "https://example.com/login" },
      "reasoning": "Navigate to the login page",
      "success": true
    },
    {
      "stepNumber": 2,
      "tool": "fill_input",
      "parameters": { "selector": "#email", "value": "test@example.com" },
      "reasoning": "Fill email field",
      "success": true
    }
  ],
  "result": {
    "success": true,
    "message": "Login form filled successfully"
  }
}
```

### Отменить задачу

```bash
curl -X POST http://localhost:3001/api/task/550e8400-e29b-41d4-a716-446655440000/cancel
```

### Список всех задач

```bash
curl http://localhost:3001/api/tasks
```

## Разработка (без Docker)

### Установка зависимостей

```bash
npm install
```

### Запуск LLM отдельно

```bash
# Запустить только DeepSeek LLM
docker-compose up deepseek-llm
```

### Запуск API в dev режиме

```bash
# Создать .env
cp .env.example .env

# Установить LLM_API_URL=http://localhost:8000
echo "LLM_API_URL=http://localhost:8000" >> .env

# Запустить в dev режиме с hot-reload
npm run dev
```

### Сборка

```bash
npm run build
npm start
```

## Примеры задач

### Пример 1: Поиск на Google

```bash
curl -X POST http://localhost:3001/api/task \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Search for \"browser automation\" and click on the first result",
    "url": "https://google.com"
  }'
```

### Пример 2: Заполнение формы

```bash
curl -X POST http://localhost:3001/api/task \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Fill the contact form with name: John Doe, email: john@example.com, message: Hello World",
    "url": "https://example.com/contact"
  }'
```

### Пример 3: Навигация

```bash
curl -X POST http://localhost:3001/api/task \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Go to the pricing page and take a screenshot",
    "url": "https://example.com"
  }'
```

## Доступные инструменты (Tools)

- **navigate** - переход по URL
- **click** - клик по элементу (по селектору или тексту)
- **fill_input** - заполнение input полей
- **upload_file** - загрузка файла
- **get_screenshot** - скриншот страницы
- **get_page_content** - получить HTML/текст/accessibility tree
- **scroll** - прокрутка страницы
- **press_key** - нажатие клавиш (Enter, Escape и т.д.)
- **wait** - ожидание (время или появление элемента)
- **task_complete** - завершение задачи

## Конфигурация

### Переменные окружения (.env)

```bash
# Server
PORT=3001
NODE_ENV=development

# LLM
LLM_API_URL=http://deepseek-llm:8000
LLM_MODEL_NAME=deepseek-r1
LLM_MAX_TOKENS=4096
LLM_TEMPERATURE=0.1

# Browser
BROWSER_HEADLESS=true
BROWSER_TIMEOUT=30000

# Tasks
MAX_TASK_STEPS=20
TASK_TIMEOUT_MS=300000

# Logging
LOG_LEVEL=info
DEBUG_MODE=false
```

## Тестирование

Проект включает интеграционные тесты для BrowserService с использованием dummy web приложения.

### Быстрый запуск тестов

```bash
# Запустить тесты (автоматически запустит test-web сервер)
./run-tests.sh

# Или вручную:
docker-compose up -d test-web
npm test
```

### Что тестируется

- ✓ Клики по кнопкам (по селектору и тексту)
- ✓ Навигация по ссылкам
- ✓ Кастомные компоненты (div с role="button")
- ✓ Динамические элементы (появляющиеся с задержкой)
- ✓ Элементы за overlay
- ✓ ARIA labels
- ✓ Клики по координатам
- ✓ Обработка ошибок

### Архитектура тестов

```
tests/
├── integration/
│   └── BrowserService.click.test.ts  # Тесты для метода click()
├── setup.ts                          # Настройка окружения
├── teardown.ts                       # Очистка
└── README.md                         # Детальная документация

test-web/                             # Dummy web приложение
├── pages/
│   ├── index.html                    # Главная страница
│   └── click-tests.html              # Страница с тестами кликов
├── server.js                         # Express сервер
├── Dockerfile
└── package.json
```

Подробнее: [tests/README.md](tests/README.md)

## Структура проекта

```
src/AI-Browser/
├── src/
│   ├── index.ts              # Entry point
│   ├── config.ts             # Configuration
│   ├── logger.ts             # Winston logger
│   ├── api/
│   │   └── routes.ts         # Express routes
│   ├── browser/
│   │   └── BrowserService.ts # Playwright wrapper
│   ├── llm/
│   │   ├── LLMClient.ts      # DeepSeek client
│   │   └── PromptBuilder.ts  # Prompt engineering
│   ├── orchestrator/
│   │   └── Orchestrator.ts   # Main coordinator
│   └── types/
│       ├── Task.ts
│       ├── Tool.ts
│       ├── Browser.ts
│       └── LLM.ts
├── tests/
│   ├── integration/          # Интеграционные тесты
│   └── README.md            # Документация по тестам
├── test-web/                # Dummy web для тестирования
├── docker-compose.yml
├── Dockerfile
├── package.json
└── tsconfig.json
```

## Troubleshooting

### LLM не отвечает

```bash
# Проверить логи DeepSeek
docker-compose logs deepseek-llm

# Проверить доступность
curl http://localhost:8000/health
```

### Браузер не запускается

```bash
# Проверить логи AI Browser
docker-compose logs ai-browser

# Убедиться, что установлены зависимости Playwright
docker-compose exec ai-browser npx playwright install chromium
```

### Модель не загружается

Убедитесь, что:
1. Модель скачана в папку `models/`
2. Имя файла совпадает с указанным в `docker-compose.yml`
3. Достаточно RAM (минимум 8GB для Q4 модели)

### Низкая производительность

Для ускорения:
1. Используйте квантизованные модели (Q4_K_M)
2. Уменьшите `LLM_MAX_TOKENS`
3. Используйте GPU (раскомментируйте секцию nvidia в docker-compose.yml)

## Производительность

### Требования к системе

- **RAM**: минимум 8GB (16GB рекомендуется)
- **CPU**: 4+ cores
- **GPU**: опционально (значительно ускоряет LLM)
- **Диск**: 10GB+ для модели и зависимостей

### Оптимизация

- Используйте меньшие модели (1.5B-7B)
- Включите GPU через nvidia-docker
- Уменьшите context size (`LLM_MAX_TOKENS`)
- Используйте headless режим браузера

## Лицензия

MIT

## Contributing

Pull requests приветствуются!

1. Fork проект
2. Создайте feature branch (`git checkout -b feature/amazing`)
3. Commit изменения (`git commit -am 'Add amazing feature'`)
4. Push в branch (`git push origin feature/amazing`)
5. Создайте Pull Request
