# Quick Start Guide

Минимальная инструкция для запуска AI Browser Agent за 5 минут.

## Шаг 1: Скачать модель

```bash
cd src/AI-Browser/models
curl -L \
  https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B.Q4_K_M.gguf \
  -o deepseek-r1-distill-qwen-7b.Q4_K_M.gguf
cd ..
```

## Шаг 2: Настроить окружение

```bash
cp .env.example .env
```

## Шаг 3: Запустить

```bash
docker-compose up --build
```

Подождите 1-2 минуты пока запустятся сервисы.

## Шаг 4: Проверить

```bash
# Проверить API
curl http://localhost:3001/health

# Проверить LLM
curl http://localhost:8000/health
```

## Шаг 5: Создать первую задачу

```bash
curl -X POST http://localhost:3001/api/task \
  -H "Content-Type: application/json" \
  -d '{
    "task": "Search for \"AI browser automation\" on Google",
    "url": "https://google.com",
    "maxSteps": 5
  }'
```

Сохраните `taskId` из ответа.

## Шаг 6: Проверить результат

```bash
# Замените YOUR_TASK_ID на полученный taskId
curl http://localhost:3001/api/task/YOUR_TASK_ID
```

## Готово!

Теперь можно создавать свои задачи. Примеры в `/examples/tasks.json`.

## Остановка

```bash
docker-compose down
```

## Troubleshooting

**Проблема**: "Cannot download model"
- Скачайте модель вручную через браузер с https://huggingface.co

**Проблема**: "Out of memory"
- Используйте меньшую модель (1.5B вместо 7B)
- Закройте другие приложения

**Проблема**: "LLM not responding"
- Подождите 1-2 минуты после запуска
- Проверьте логи: `docker-compose logs deepseek-llm`

**Проблема**: "Browser timeout"
- Увеличьте `BROWSER_TIMEOUT` в .env
- Проверьте интернет соединение
