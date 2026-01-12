import { BrowserService } from '../browser/BrowserService';
import { ILLMClient } from '../types/LLM';
import { LLMFactory } from '../llm/LLMFactory';
import { PromptBuilder } from '../llm/PromptBuilder';
import { Task, TaskStatus, TaskStep, CreateTaskRequest } from '../types/Task';
import { ToolResult } from '../types/Tool';
import { logger } from '../logger';
import { config } from '../config';
import { v4 as uuidv4 } from 'uuid';
import { normalizeToolCall } from "../agent/toolNormalizer";

interface TaskExecutionContext {
  failedActions: Set<string>;
  consecutiveFailures: number;
}

export class Orchestrator {
  private browserService: BrowserService;
  private llmClient: ILLMClient;
  private tasks: Map<string, Task> = new Map();

  // Track execution context per task
  private taskContexts: Map<string, TaskExecutionContext> = new Map();

  constructor() {
    this.browserService = new BrowserService();
    this.llmClient = LLMFactory.createClient();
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

    // Initialize execution context for this task
    this.taskContexts.set(task.id, {
      failedActions: new Set(),
      consecutiveFailures: 0,
    });

    logger.info('Task created', { taskId: task.id, description: task.description });

    this.executeTask(task.id, request.debug || false).catch(error => {
      logger.error('Task execution failed', { taskId: task.id, error });
      this.updateTaskStatus(task.id, TaskStatus.FAILED, error.message);
    });

    return task;
  }

  getTask(taskId: string): Task | undefined {
    return this.tasks.get(taskId);
  }

  private updateTaskStatus(taskId: string, status: TaskStatus, error?: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;

    task.status = status;
    if (error) task.error = error;

    if (status === TaskStatus.RUNNING && !task.startedAt) {
      task.startedAt = new Date();
    }

    if (status === TaskStatus.COMPLETED || status === TaskStatus.FAILED || status === TaskStatus.CANCELLED) {
      task.completedAt = new Date();
      // Clean up context
      this.taskContexts.delete(taskId);
    }
  }

  // Helper: Create action key for tracking
  private createActionKey(tool: string, parameters: Record<string, any>): string {
    return `${tool}::${JSON.stringify(parameters)}`;
  }

  // Helper: Record a failed action
  private recordFailedAction(taskId: string, tool: string, parameters: Record<string, any>): void {
    const ctx = this.taskContexts.get(taskId);
    if (ctx) {
      const key = this.createActionKey(tool, parameters);
      ctx.failedActions.add(key);
      logger.debug('Recorded failed action', { taskId, tool, totalFailed: ctx.failedActions.size });
    }
  }

  // Helper: Check if action was already tried and failed
  private isFailedAction(taskId: string, tool: string, parameters: Record<string, any>): boolean {
    const ctx = this.taskContexts.get(taskId);
    if (!ctx) return false;
    const key = this.createActionKey(tool, parameters);
    return ctx.failedActions.has(key);
  }

  // Helper: Get context for prompt building
  private getPromptContext(taskId: string): { failedActions: string[]; consecutiveFailures: number; isRecoveryMode: boolean } {
    const ctx = this.taskContexts.get(taskId);
    if (!ctx) {
      return { failedActions: [], consecutiveFailures: 0, isRecoveryMode: false };
    }
    return {
      failedActions: Array.from(ctx.failedActions),
      consecutiveFailures: ctx.consecutiveFailures,
      isRecoveryMode: ctx.consecutiveFailures >= 3,
    };
  }

  private async executeTask(taskId: string, debug: boolean = false): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error('Task not found');
    }

    this.updateTaskStatus(taskId, TaskStatus.RUNNING);
    logger.info('Starting task execution', { taskId, description: task.description });

    // Reset LLM client state if it supports it
    if ('resetState' in this.llmClient && typeof (this.llmClient as any).resetState === 'function') {
      (this.llmClient as any).resetState();
    }

    try {
      const navResult = await this.browserService.navigate(task.url);
      if (!navResult.success) {
        throw new Error(`Initial navigation failed: ${navResult.error}`);
      }

      // Wait for page to fully render
      await new Promise(resolve => setTimeout(resolve, 1000));

      for (let stepNum = 1; stepNum <= task.maxSteps; stepNum++) {
        logger.info(`Executing step ${stepNum}/${task.maxSteps}`, { taskId });

        const ctx = this.taskContexts.get(taskId)!;
        const pageState = await this.browserService.getPageState();

        // Get context for prompt
        const promptContext = this.getPromptContext(taskId);

        // Build messages with context
        const messages = PromptBuilder.buildMessages(
          task.description,
          pageState,
          task.steps,
          promptContext
        );

        const tools = PromptBuilder.buildTools();

        const llmResponse = await this.llmClient.generateToolCall(messages, tools);

        if (llmResponse.error || !llmResponse.toolCall) {
          const errorMsg = `LLM error: ${llmResponse.error || 'No tool call returned'}`;
          logger.error(errorMsg, { taskId, stepNum });

          // Record as a step but continue trying
          task.steps.push({
            stepNumber: stepNum,
            tool: 'llm_error',
            parameters: {},
            error: errorMsg,
            timestamp: new Date(),
          });

          ctx.consecutiveFailures++;
          continue;
        }

        const normalizedDecision = normalizeToolCall(llmResponse.toolCall);

        if (!normalizedDecision) {
          throw new Error('Normalized tool call is undefined');
        }

        Object.freeze(llmResponse.toolCall);

        const { tool, parameters, reasoning } = normalizedDecision;

        // Check if this exact action already failed
        if (this.isFailedAction(taskId, tool, parameters)) {
          logger.warn('LLM suggested a previously failed action - skipping', { taskId, tool, parameters });

          // Add a synthetic error step and let LLM try again
          task.steps.push({
            stepNumber: stepNum,
            tool,
            parameters,
            reasoning,
            error: `This exact action was already tried and failed. Skipping to avoid infinite loop.`,
            timestamp: new Date(),
          });

          ctx.consecutiveFailures++;

          // Don't execute, just continue to next iteration
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }

        logger.info('LLM decision', { taskId, stepNum, tool, parameters, reasoning });

        const result = await this.executeTool(tool, parameters);

        logger.info('Step execution finished', {
          taskId,
          stepNum,
          tool,
          success: result.success,
          error: result.error,
        });

        let screenshot: string | undefined;
        if (debug) {
          const screenshotPath = await this.browserService.saveScreenshot(taskId, stepNum);
          if (screenshotPath) screenshot = screenshotPath;
        }

        const step: TaskStep = {
          stepNumber: stepNum,
          tool,
          parameters,
          reasoning,
          result,
          error: result.error,
          timestamp: new Date(),
          screenshot,
          accessibilityTree: pageState.accessibilityTree,
          structuralHash: pageState.structuralHash,
        };

        task.steps.push(step);

        if (tool === 'task_complete') {
          task.result = {
            success: parameters.success,
            message: parameters.message,
            data: parameters.data,
          };

          this.updateTaskStatus(taskId, TaskStatus.COMPLETED);
          logger.info('Task completed', {
            taskId,
            success: parameters.success,
            message: parameters.message,
          });
          return;
        }

        if (!result.success) {
          // Record this failed action
          this.recordFailedAction(taskId, tool, parameters);
          ctx.consecutiveFailures++;

          logger.warn('Step failed', {
            taskId,
            stepNum,
            tool,
            error: result.error,
            consecutiveFailures: ctx.consecutiveFailures,
          });
        } else {
          // Reset consecutive failures on success
          ctx.consecutiveFailures = 0;
        }

        // Adaptive delay based on action type
        const delay = tool === 'click' || tool === 'navigate' ? 1500 : 800;
        await new Promise(resolve => setTimeout(resolve, delay));
      }

      throw new Error(`Task did not complete within ${task.maxSteps} steps`);

    } catch (error) {
      const err = error as Error;
      logger.error('Task execution error', {
        taskId,
        error: {
          message: err.message,
          stack: err.stack
        }
      });
      this.updateTaskStatus(taskId, TaskStatus.FAILED, err.message);
      task.result = {
        success: false,
        message: err.message,
      };
    }
  }

  private async executeTool(
    tool: string,
    parameters: Record<string, any>
  ): Promise<ToolResult> {
    logger.debug('Executing tool', { tool, parameters });

    switch (tool) {
      case 'navigate':
        if (!parameters.url) {
          return { success: false, error: 'navigate requires "url" parameter' };
        }
        return this.browserService.navigate(parameters.url);

      case 'click':
        if (!parameters.selector && !parameters.text) {
          return { success: false, error: 'click requires "selector" or "text" parameter' };
        }
        return this.browserService.click(parameters.selector, parameters.text);

      case 'fill_input': {
        if (!parameters.selector) {
          return { success: false, error: 'fill_input requires "selector" parameter' };
        }
        if (parameters.value === undefined || parameters.value === null || parameters.value === '') {
          return {
            success: false,
            error: 'fill_input requires "value" parameter - the text to enter. Example: {"tool": "fill_input", "parameters": {"selector": "[data-browser-id=\'5\']", "value": "your text here"}}'
          };
        }
        return this.browserService.fillInput(parameters.selector, String(parameters.value));
      }

      case 'fill_by_label': {
        if (!parameters.label) {
          return { success: false, error: 'fill_by_label requires "label" parameter (e.g., "Email", "Name", "Phone")' };
        }
        if (parameters.value === undefined || parameters.value === null || parameters.value === '') {
          return {
            success: false,
            error: 'fill_by_label requires "value" parameter - the text to enter. Example: {"tool": "fill_by_label", "parameters": {"label": "Email", "value": "user@example.com"}}'
          };
        }
        return this.browserService.fillInputByLabel(parameters.label, String(parameters.value));
      }

      case 'upload_file':
        if (!parameters.selector && !parameters.label) {
          return { success: false, error: 'upload_file requires "selector" or "label" parameter' };
        }
        if (!parameters.filePath && !parameters.file_path) {
          return { success: false, error: 'upload_file requires "filePath" parameter - path to the file to upload' };
        }
        const filePath = parameters.filePath || parameters.file_path;
        // Check if browserService has uploadFileByLabel method
        if (parameters.label && typeof (this.browserService as any).uploadFileByLabel === 'function') {
          return (this.browserService as any).uploadFileByLabel(parameters.label, filePath);
        }
        return this.browserService.uploadFile(parameters.selector, filePath);

      case 'get_screenshot':
        const quality = parameters.quality || 80;
        const blackWhiteMode = parameters.blackWhiteMode || false;
        return this.browserService.getScreenshot(quality, blackWhiteMode);

      case 'get_page_content':
        if (!parameters.format) {
          return { success: false, error: 'get_page_content requires "format" parameter (html, text, or accessibility)' };
        }
        return this.browserService.getPageContent(parameters.format);

      case 'scroll':
        if (!parameters.direction) {
          return { success: false, error: 'scroll requires "direction" parameter (up or down)' };
        }
        return this.browserService.scroll(parameters.direction, parameters.amount);

      case 'press_key':
        if (!parameters.key) {
          return { success: false, error: 'press_key requires "key" parameter (e.g., Enter, Tab, Escape)' };
        }
        return this.browserService.pressKey(parameters.key);

      case 'wait':
        if (!parameters.type) {
          return { success: false, error: 'wait requires "type" parameter (time or selector)' };
        }
        if (!parameters.value) {
          return { success: false, error: 'wait requires "value" parameter (ms for time, CSS selector for selector)' };
        }
        return this.browserService.wait(parameters.type, parameters.value);

      case 'task_complete':
        if (parameters.success === undefined) {
          return { success: false, error: 'task_complete requires "success" parameter (true or false)' };
        }
        return { success: true, data: parameters };

      default:
        logger.error('Unknown tool', { tool });
        return { success: false, error: `Unknown tool: ${tool}. Available tools: navigate, click, fill_input, fill_by_label, upload_file, scroll, press_key, wait, task_complete` };
    }
  }

  async cancelTask(taskId: string): Promise<boolean> {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== TaskStatus.RUNNING) {
      return false;
    }

    this.updateTaskStatus(taskId, TaskStatus.CANCELLED);
    logger.info('Task cancelled', { taskId });
    return true;
  }

  listTasks(): Task[] {
    return Array.from(this.tasks.values());
  }
}