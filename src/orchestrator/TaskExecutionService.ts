import { BrowserService } from './BrowserService';
import { ILLMClient } from '../types/LLM';
import { PromptBuilder } from '../llm/PromptBuilder';
import { TaskStatus, TaskStep } from '../types/Task';
import { logger } from '../logger';
import { normalizeToolCall } from '../agent/toolNormalizer';
import { TaskManagerService } from './TaskManagerService';
import { ExecutionContextService } from './ExecutionContextService';
import { ToolExecutorService } from './ToolExecutorService';

export class TaskExecutionService {
  constructor(
    private browserService: BrowserService,
    private llmClient: ILLMClient,
    private taskManager: TaskManagerService,
    private executionContext: ExecutionContextService,
    private toolExecutor: ToolExecutorService,
  ) {}

  async execute(taskId: string, debug: boolean = false): Promise<void> {
    const task = this.taskManager.getTask(taskId);
    if (!task) {
      throw new Error('Task not found');
    }

    this.taskManager.updateTaskStatus(taskId, TaskStatus.RUNNING);
    logger.info('Starting task execution', { taskId, description: task.description });

    // Reset LLM client state if it supports it
    if (
      'resetState' in this.llmClient &&
      typeof (this.llmClient as any).resetState === 'function'
    ) {
      (this.llmClient as any).resetState();
    }

    try {
      const navResult = await this.browserService.navigate(task.url);
      if (!navResult.success) {
        throw new Error(`Initial navigation failed: ${navResult.error}`);
      }

      // Wait for page to fully render
      await new Promise((resolve) => setTimeout(resolve, 1000));

      for (let stepNum = 1; stepNum <= task.maxSteps; stepNum++) {
        logger.info(`Executing step ${stepNum}/${task.maxSteps}`, { taskId });

        const pageState = await this.browserService.getPageState();

        // Get context for prompt
        const promptContext = this.executionContext.getPromptContext(taskId);

        // Build messages with context
        const messages = PromptBuilder.buildMessages(
          task.description,
          pageState,
          task.steps,
          promptContext,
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

          this.executionContext.incrementConsecutiveFailures(taskId);
          continue;
        }

        const normalizedDecision = normalizeToolCall(llmResponse.toolCall);

        if (!normalizedDecision) {
          throw new Error('Normalized tool call is undefined');
        }

        Object.freeze(llmResponse.toolCall);

        const { tool, parameters, reasoning } = normalizedDecision;

        // Check if this exact action already failed
        if (this.executionContext.isFailedAction(taskId, tool, parameters)) {
          logger.warn('LLM suggested a previously failed action - skipping', {
            taskId,
            tool,
            parameters,
          });

          // Add a synthetic error step and let LLM try again
          task.steps.push({
            stepNumber: stepNum,
            tool,
            parameters,
            reasoning,
            error: `This exact action was already tried and failed. Skipping to avoid infinite loop.`,
            timestamp: new Date(),
          });

          this.executionContext.incrementConsecutiveFailures(taskId);

          // Don't execute, just continue to next iteration
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }

        logger.info('LLM decision', { taskId, stepNum, tool, parameters, reasoning });

        const result = await this.toolExecutor.execute(tool, parameters);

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

          this.taskManager.updateTaskStatus(taskId, TaskStatus.COMPLETED);
          logger.info('Task completed', {
            taskId,
            success: parameters.success,
            message: parameters.message,
          });
          return;
        }

        if (!result.success) {
          // Record this failed action
          this.executionContext.recordFailedAction(taskId, tool, parameters);
          this.executionContext.incrementConsecutiveFailures(taskId);

          logger.warn('Step failed', {
            taskId,
            stepNum,
            tool,
            error: result.error,
            consecutiveFailures: this.executionContext.getPromptContext(taskId).consecutiveFailures,
          });
        } else {
          // Reset consecutive failures on success
          this.executionContext.resetConsecutiveFailures(taskId);
        }

        // Adaptive delay based on action type
        const delay = tool === 'click' || tool === 'navigate' ? 1500 : 800;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      throw new Error(`Task did not complete within ${task.maxSteps} steps`);
    } catch (error) {
      const err = error as Error;
      logger.error('Task execution error', {
        taskId,
        error: {
          message: err.message,
          stack: err.stack,
        },
      });
      this.taskManager.updateTaskStatus(taskId, TaskStatus.FAILED, err.message);
      task.result = {
        success: false,
        message: err.message,
      };
    } finally {
      // Clean up context
      this.executionContext.deleteContext(taskId);
    }
  }
}
