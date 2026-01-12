# DeepSeek Models

Эта папка предназначена для хранения GGUF моделей DeepSeek для локального запуска.

## Рекомендуемые модели

### DeepSeek-R1-Distill-Qwen-7B (Рекомендуется)

Оптимальный баланс производительности и качества.

```bash
# Q4_K_M (4.37 GB) - рекомендуется для большинства случаев
wget https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B.Q4_K_M.gguf -O deepseek-r1-distill-qwen-7b.Q4_K_M.gguf

# Q5_K_M (5.13 GB) - лучшее качество
wget https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B.Q5_K_M.gguf -O deepseek-r1-distill-qwen-7b.Q5_K_M.gguf

# Q3_K_M (3.28 GB) - для слабых систем
wget https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B.Q3_K_M.gguf -O deepseek-r1-distill-qwen-7b.Q3_K_M.gguf
```

### DeepSeek-R1-Distill-Qwen-1.5B (Для слабых систем)

Легковесная модель для систем с ограниченной памятью.

```bash
# Q4_K_M (0.99 GB)
wget https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B.Q4_K_M.gguf -O deepseek-r1-distill-qwen-1.5b.Q4_K_M.gguf
```

## После скачивания

1. Убедитесь, что файл модели находится в этой папке
2. Обновите `docker-compose.yml` если имя файла отличается:

```yaml
command: >
  --server
  --host 0.0.0.0
  --port 8000
  --model /models/ВАШ_ФАЙЛ_МОДЕЛИ.gguf
  --ctx-size 8192
  --n-gpu-layers 0
```

## Требования к системе

| Модель | RAM | Размер | Качество |
|--------|-----|--------|----------|
| 1.5B Q4_K_M | 4 GB | 0.99 GB | Базовое |
| 7B Q3_K_M | 6 GB | 3.28 GB | Среднее |
| 7B Q4_K_M | 8 GB | 4.37 GB | Хорошее |
| 7B Q5_K_M | 10 GB | 5.13 GB | Отличное |

## Альтернативные источники

Если загрузка с HuggingFace медленная, можно использовать зеркала или загрузить через браузер:

- https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-7B-GGUF/tree/main
- https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/tree/main

## Проверка загрузки

```bash
# Проверить размер файла
ls -lh *.gguf

# Проверить MD5 (опционально)
md5sum *.gguf
```
