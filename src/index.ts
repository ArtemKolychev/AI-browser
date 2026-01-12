import express, { Router, Request, Response, Express } from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { Orchestrator } from './orchestrator/Orchestrator';
import { logger } from './logger';

// Директория для загруженных файлов
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/ai-browser-uploads';

// Создаём директорию если не существует
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Настройка multer для хранения файлов
const storage = multer.diskStorage({
  destination: (
    _req: Express.Request,
    _file: Express.Multer.File,
    cb: (error: Error | null, destination: string) => void,
  ) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (
    _req: Express.Request,
    file: Express.Multer.File,
    cb: (error: Error | null, filename: string) => void,
  ) => {
    // Уникальное имя + оригинальное расширение
    const ext = path.extname(file.originalname);
    const uniqueName = `${uuidv4()}${ext}`;
    cb(null, uniqueName);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB max
  },
});

export function createRoutes(orchestrator: Orchestrator): Router {
  const router = Router();

  // Health check
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  /**
   * POST /api/task
   * Создание задачи (без файла)
   */
  router.post('/api/task', async (req: Request, res: Response): Promise<void> => {
    try {
      const { task, url, maxSteps, debug } = req.body;

      if (!task || !url) {
        res.status(400).json({
          error: 'Missing required fields',
          required: ['task', 'url'],
        });
        return;
      }

      const createdTask = await orchestrator.createTask({
        task,
        url,
        maxSteps: maxSteps || 10,
        debug: debug || false,
      });

      res.json({
        taskId: createdTask.id,
        status: createdTask.status,
        description: createdTask.description,
      });
    } catch (error) {
      logger.error('Failed to create task', { error });
      res.status(500).json({
        error: 'Failed to create task',
        message: (error as Error).message,
      });
    }
  });

  /**
   * POST /api/task-with-file
   * Создание задачи с файлом для загрузки
   *
   * Form-data fields:
   * - task: string (required) - описание задачи
   * - url: string (required) - URL страницы
   * - file: File (optional) - файл для загрузки
   * - fileFieldLabel: string (optional) - label поля загрузки (например "Upload CV")
   * - fileFieldSelector: string (optional) - CSS selector поля загрузки
   * - maxSteps: number (optional, default 10)
   * - debug: boolean (optional)
   *
   * Пример с curl:
   * curl -X POST http://localhost:3000/api/task-with-file \
   *   -F "task=Заполни форму регистрации, email: test@test.com" \
   *   -F "url=https://example.com/register" \
   *   -F "file=@/path/to/document.pdf" \
   *   -F "fileFieldLabel=Загрузить документ"
   */
  router.post(
    '/api/task-with-file',
    upload.single('file'),
    async (req: Request, res: Response): Promise<void> => {
      try {
        const { task, url, fileFieldLabel, fileFieldSelector, maxSteps, debug } = req.body;
        const file = req.file;

        if (!task || !url) {
          res.status(400).json({
            error: 'Missing required fields',
            required: ['task', 'url'],
          });
          return;
        }

        // Формируем описание задачи с информацией о файле
        let enhancedTask = task;

        if (file) {
          const filePath = file.path;
          const fileName = file.originalname;

          logger.info('File attached to task', {
            originalName: fileName,
            savedPath: filePath,
            size: file.size,
            mimetype: file.mimetype,
          });

          // Добавляем инструкции по загрузке файла
          enhancedTask += `\n\n--- FILE UPLOAD INSTRUCTIONS ---`;
          enhancedTask += `\nYou have a file to upload: "${fileName}"`;
          enhancedTask += `\nFile path on server: ${filePath}`;

          if (fileFieldLabel) {
            enhancedTask += `\nUpload it to the field with label containing "${fileFieldLabel}".`;
            enhancedTask += `\nUse: upload_file tool with parameters: { "label": "${fileFieldLabel}", "filePath": "${filePath}" }`;
          } else if (fileFieldSelector) {
            enhancedTask += `\nUpload it to the field with selector: ${fileFieldSelector}`;
            enhancedTask += `\nUse: upload_file tool with parameters: { "selector": "${fileFieldSelector}", "filePath": "${filePath}" }`;
          } else {
            enhancedTask += `\nFind the file input field on the page and upload this file.`;
            enhancedTask += `\nUse: upload_file tool with filePath: "${filePath}"`;
          }
        }

        const createdTask = await orchestrator.createTask({
          task: enhancedTask,
          url,
          maxSteps: parseInt(maxSteps) || 10,
          debug: debug === 'true' || debug === true,
        });

        // Сохраняем путь к файлу для cleanup
        if (file) {
          (createdTask as any)._uploadedFile = {
            path: file.path,
            originalName: file.originalname,
          };
        }

        res.json({
          taskId: createdTask.id,
          status: createdTask.status,
          description: task, // Возвращаем оригинальное описание
          file: file
            ? {
                originalName: file.originalname,
                size: file.size,
                mimetype: file.mimetype,
              }
            : null,
        });
      } catch (error) {
        logger.error('Failed to create task with file', { error });
        res.status(500).json({
          error: 'Failed to create task',
          message: (error as Error).message,
        });
      }
    },
  );

  /**
   * POST /api/task-with-files
   * Создание задачи с несколькими файлами
   *
   * Form-data fields:
   * - task: string (required)
   * - url: string (required)
   * - files: File[] (multiple files)
   * - fileMapping: JSON string - маппинг файлов к полям
   *   Example: [{"label": "Resume", "fileIndex": 0}, {"label": "Photo", "fileIndex": 1}]
   */
  router.post(
    '/api/task-with-files',
    upload.array('files', 10),
    async (req: Request, res: Response): Promise<void> => {
      try {
        const { task, url, fileMapping, maxSteps, debug } = req.body;
        const files = req.files as Express.Multer.File[];

        if (!task || !url) {
          res.status(400).json({
            error: 'Missing required fields',
            required: ['task', 'url'],
          });
          return;
        }

        let enhancedTask = task;

        if (files && files.length > 0) {
          enhancedTask += `\n\n--- FILES TO UPLOAD ---`;

          // Парсим маппинг если есть
          let mapping: Array<{ label?: string; selector?: string; fileIndex: number }> = [];
          if (fileMapping) {
            try {
              mapping = JSON.parse(fileMapping);
            } catch (e) {
              logger.warn('Failed to parse fileMapping', { fileMapping });
            }
          }

          files.forEach((file, index) => {
            const filePath = file.path;
            const fileName = file.originalname;

            enhancedTask += `\n\nFile ${index + 1}: "${fileName}"`;
            enhancedTask += `\nPath: ${filePath}`;

            // Ищем маппинг для этого файла
            const fileMap = mapping.find((m) => m.fileIndex === index);
            if (fileMap?.label) {
              enhancedTask += `\nUpload to field: "${fileMap.label}"`;
              enhancedTask += `\nUse: upload_file with { "label": "${fileMap.label}", "filePath": "${filePath}" }`;
            } else if (fileMap?.selector) {
              enhancedTask += `\nUpload to selector: ${fileMap.selector}`;
              enhancedTask += `\nUse: upload_file with { "selector": "${fileMap.selector}", "filePath": "${filePath}" }`;
            } else {
              enhancedTask += `\nFind appropriate file input for this file.`;
            }
          });

          logger.info('Multiple files attached to task', {
            count: files.length,
            files: files.map((f) => ({ name: f.originalname, size: f.size })),
          });
        }

        const createdTask = await orchestrator.createTask({
          task: enhancedTask,
          url,
          maxSteps: parseInt(maxSteps) || 15,
          debug: debug === 'true' || debug === true,
        });

        res.json({
          taskId: createdTask.id,
          status: createdTask.status,
          description: task,
          files:
            files?.map((f) => ({
              originalName: f.originalname,
              size: f.size,
              mimetype: f.mimetype,
            })) || [],
        });
      } catch (error) {
        logger.error('Failed to create task with files', { error });
        res.status(500).json({
          error: 'Failed to create task',
          message: (error as Error).message,
        });
      }
    },
  );

  /**
   * GET /api/task/:taskId
   * Получить статус задачи
   */
  router.get('/api/task/:taskId', (req: Request, res: Response): void => {
    const { taskId } = req.params;
    const task = orchestrator.getTask(taskId);

    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }

    res.json(task);
  });

  /**
   * DELETE /api/task/:taskId
   * Отменить задачу
   */
  router.delete('/api/task/:taskId', async (req: Request, res: Response): Promise<void> => {
    const { taskId } = req.params;
    const cancelled = await orchestrator.cancelTask(taskId);

    if (!cancelled) {
      res.status(400).json({ error: 'Task cannot be cancelled' });
      return;
    }

    res.json({ success: true, taskId });
  });

  /**
   * GET /api/tasks
   * Список всех задач
   */
  router.get('/api/tasks', (_req: Request, res: Response) => {
    const tasks = orchestrator.listTasks();
    res.json(tasks);
  });

  return router;
}

// Initialize and start the server
async function startServer() {
  const app: Express = express();
  const port = process.env.PORT || 3001;

  // Middleware
  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // Initialize orchestrator
  let orchestrator: Orchestrator;
  try {
    orchestrator = new Orchestrator();
    await orchestrator.initialize();
    logger.info('Orchestrator initialized successfully');
    // Register routes
    app.use('/', createRoutes(orchestrator));
  } catch (error) {
    logger.error('Failed to initialize Orchestrator', { error });
    process.exit(1);
  }

  // Health check endpoint
  app.get('/health', (_: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Error handling middleware
  app.use((err: any, _: Request, res: Response) => {
    logger.error('Unhandled error', { error: err });
    res.status(500).json({
      error: 'Internal server error',
      message: err.message,
    });
  });

  // Start listening
  app.listen(port, () => {
    logger.info(`AI Browser Agent API started`, {
      port,
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
    });
  });
}

// Start the server
startServer().catch((error) => {
  logger.error('Failed to start server', { error });
  process.exit(1);
});
