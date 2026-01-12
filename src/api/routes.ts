import { Router, Request, Response } from 'express';
import { Orchestrator } from '../orchestrator/Orchestrator';
import { CreateTaskRequest } from '../types/Task';
import { logger } from '../logger';
import { z } from 'zod';

const router = Router();

// Validation schema
const createTaskSchema = z.object({
  task: z.string().min(1, 'Task description is required'),
  url: z.string().url('Valid URL is required'),
  maxSteps: z.number().int().positive().max(50).optional(),
  debug: z.boolean().optional(),
});

export function createRoutes(orchestrator: Orchestrator): Router {
  // Health check
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Create a new task
  router.post('/api/task', async (req: Request, res: Response) => {
    try {
      const validated = createTaskSchema.parse(req.body);

      const task = await orchestrator.createTask(validated as CreateTaskRequest);

      res.status(201).json({
        taskId: task.id,
        status: task.status,
        createdAt: task.createdAt,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({
          error: 'Validation error',
          details: error.errors,
        });
      } else {
        logger.error('Failed to create task', { error });
        res.status(500).json({
          error: 'Failed to create task',
          message: (error as Error).message,
        });
      }
    }
  });

  // Get task status
  router.get('/api/task/:taskId', (req: Request, res: Response) => {
    const { taskId } = req.params;
    const task = orchestrator.getTask(taskId);

    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }

    res.json({
      taskId: task.id,
      description: task.description,
      url: task.url,
      status: task.status,
      steps: task.steps.map((step) => ({
        stepNumber: step.stepNumber,
        tool: step.tool,
        parameters: step.parameters,
        reasoning: step.reasoning,
        success: step.result?.success,
        error: step.result?.error,
        timestamp: step.timestamp,
      })),
      result: task.result,
      error: task.error,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
    });
  });

  // Cancel a task
  router.post('/api/task/:taskId/cancel', async (req: Request, res: Response) => {
    const { taskId } = req.params;
    const cancelled = await orchestrator.cancelTask(taskId);

    if (!cancelled) {
      res.status(400).json({
        error: 'Cannot cancel task (not found or not running)',
      });
      return;
    }

    res.json({ message: 'Task cancelled', taskId });
  });

  // List all tasks
  router.get('/api/tasks', (_req: Request, res: Response) => {
    const tasks = orchestrator.listTasks();

    res.json({
      tasks: tasks.map((task) => ({
        taskId: task.id,
        description: task.description,
        status: task.status,
        createdAt: task.createdAt,
        completedAt: task.completedAt,
      })),
    });
  });

  return router;
}
