import { Task, TaskStatus, CreateTaskRequest } from '../types/Task';
import { logger } from '../logger';
import { config } from '../config';
import { v4 as uuidv4 } from 'uuid';

export class TaskManagerService {
  private tasks: Map<string, Task> = new Map();

  createTask(request: CreateTaskRequest): Task {
    const task: Task = {
      id: uuidv4(),
      description: request.task,
      url: request.url,
      status: TaskStatus.PENDING,
      steps: [],
      maxSteps: request.maxSteps || config.task.maxSteps,
      createdAt: new Date(),
    };

    this.tasks.set(task.id, task);
    logger.info('Task created', { taskId: task.id, description: task.description });

    return task;
  }

  getTask(taskId: string): Task | undefined {
    return this.tasks.get(taskId);
  }

  updateTaskStatus(taskId: string, status: TaskStatus, error?: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;

    task.status = status;
    if (error) task.error = error;

    if (status === TaskStatus.RUNNING && !task.startedAt) {
      task.startedAt = new Date();
    }

    if (
      status === TaskStatus.COMPLETED ||
      status === TaskStatus.FAILED ||
      status === TaskStatus.CANCELLED
    ) {
      task.completedAt = new Date();
    }
  }

  listTasks(): Task[] {
    return Array.from(this.tasks.values());
  }

  cancelTask(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== TaskStatus.RUNNING) {
      return false;
    }

    this.updateTaskStatus(taskId, TaskStatus.CANCELLED);
    logger.info('Task cancelled', { taskId });
    return true;
  }
}
