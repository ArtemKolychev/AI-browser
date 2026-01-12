import { BrowserService } from './BrowserService';
import { ILLMClient } from '../types/LLM';
import { LLMFactory } from '../llm/LLMFactory';
import { Task, CreateTaskRequest } from '../types/Task';
import { logger } from '../logger';
import { TaskManagerService } from './TaskManagerService';
import { ExecutionContextService } from './ExecutionContextService';
import { ToolExecutorService } from './ToolExecutorService';
import { TaskExecutionService } from './TaskExecutionService';

/**
 * Orchestrator coordinates all services for task execution.
 * It acts as a facade to the underlying service layer.
 */
export class Orchestrator {
  private readonly browserService: BrowserService;
  private readonly llmClient: ILLMClient;
  private readonly taskManager: TaskManagerService;
  private readonly executionContext: ExecutionContextService;
  private readonly toolExecutor: ToolExecutorService;
  private readonly taskExecutor: TaskExecutionService;

  constructor() {
    this.browserService = new BrowserService();
    this.llmClient = LLMFactory.createClient();
    this.taskManager = new TaskManagerService();
    this.executionContext = new ExecutionContextService();
    this.toolExecutor = new ToolExecutorService(this.browserService);
    this.taskExecutor = new TaskExecutionService(
      this.browserService,
      this.llmClient,
      this.taskManager,
      this.executionContext,
      this.toolExecutor,
    );
  }

  async initialize(): Promise<void> {
    logger.info('Initializing orchestrator');
    await this.browserService.initialize();
    const llmHealthy = await this.llmClient.healthCheck();
    if (!llmHealthy) {
      logger.warn('LLM health check failed, but continuing...');
    }
    logger.info('Orchestrator initialized');
  }

  async shutdown(): Promise<void> {
    logger.info('Shutting down orchestrator');
    await this.browserService.close();
  }

  async createTask(request: CreateTaskRequest): Promise<Task> {
    const task = this.taskManager.createTask(request);
    this.executionContext.initializeContext(task.id);

    this.taskExecutor.execute(task.id, request.debug || false).catch((error) => {
      logger.error('Task execution failed', { taskId: task.id, error });
    });

    return task;
  }

  getTask(taskId: string): Task | undefined {
    return this.taskManager.getTask(taskId);
  }

  async cancelTask(taskId: string): Promise<boolean> {
    return this.taskManager.cancelTask(taskId);
  }

  listTasks(): Task[] {
    return this.taskManager.listTasks();
  }
}
