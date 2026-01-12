import {BrowserService} from './BrowserService';
import {ILLMClient} from '../types/LLM';
import {PromptBuilder} from '../llm/PromptBuilder';
import {TaskStatus, TaskStep} from '../types/Task';
import {logger} from '../logger';
import {normalizeToolCall} from '../agent/toolNormalizer';
import {TaskManagerService} from './TaskManagerService';
import {ExecutionContextService} from './ExecutionContextService';
import {ToolExecutorService} from './ToolExecutorService';
import {EXPECTED_PAGE_CHANGES, PageChangeDetector, PageChangeResult, PageSnapshot} from './PageChangeDetector';

const DELAYS = {
  PAGE_RENDER: 1000,
  CLICK_NAVIGATE: 1500,
  OTHER: 800,
  RETRY: 500,
  POST_ACTION: 300,
} as const;

// Сколько раз можно выполнить действие без изменения страницы
const MAX_NO_CHANGE_ACTIONS = 2;

export class TaskExecutionService {
  // Счётчик действий без изменения страницы
  private noChangeCounter: Map<string, number> = new Map();

  // Последний snapshot страницы
  private lastSnapshot: Map<string, PageSnapshot> = new Map();

  // Token usage tracking per task
  private tokenUsagePerTask: Map<string, { prompt: number; completion: number; total: number }> = new Map();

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

    // Инициализация tracking
    this.noChangeCounter.set(taskId, 0);
    this.tokenUsagePerTask.set(taskId, { prompt: 0, completion: 0, total: 0 });
    this.resetLLMClientState();

    try {
      await this.navigateToInitialUrl(taskId, task.url);

      // Создаём начальный snapshot
      const initialPageState = await this.browserService.getPageState();
      this.lastSnapshot.set(taskId, PageChangeDetector.createSnapshot(initialPageState));

      for (let stepNum = 1; stepNum <= task.maxSteps; stepNum++) {
        logger.info(`Executing step ${stepNum}/${task.maxSteps}`, { taskId });

        const pageState = await this.browserService.getPageState();
        const isCompleted = await this.processExecutionStep(taskId, task, stepNum, pageState, debug);

        if (isCompleted) {
          return;
        }
      }

      throw new Error(`Task did not complete within ${task.maxSteps} steps`);
    } catch (error) {
      this.handleExecutionError(taskId, task, error);
    } finally {
      this.cleanup(taskId);
    }
  }

  private cleanup(taskId: string): void {
    const tokenUsage = this.tokenUsagePerTask.get(taskId);
    if (tokenUsage) {
      logger.info('Task token usage summary', {
        taskId,
        promptTokens: tokenUsage.prompt,
        completionTokens: tokenUsage.completion,
        totalTokens: tokenUsage.total,
      });
    }

    this.executionContext.deleteContext(taskId);
    this.noChangeCounter.delete(taskId);
    this.lastSnapshot.delete(taskId);
    this.tokenUsagePerTask.delete(taskId);
  }

  private resetLLMClientState(): void {
    if (
      'resetState' in this.llmClient &&
      typeof (this.llmClient as any).resetState === 'function'
    ) {
      (this.llmClient as any).resetState();
    }
  }

  private async navigateToInitialUrl(_taskId: string, url: string): Promise<void> {
    const navResult = await this.browserService.navigate(url);
    if (!navResult.success) {
      throw new Error(`Initial navigation failed: ${navResult.error}`);
    }
    await this.delay(DELAYS.PAGE_RENDER);
  }

  private async processExecutionStep(
    taskId: string,
    task: any,
    stepNum: number,
    pageState: any,
    debug: boolean,
  ): Promise<boolean> {
    const promptContext = this.executionContext.getPromptContext(taskId);

    // Добавляем информацию о no-change actions в контекст
    const noChangeCount = this.noChangeCounter.get(taskId) || 0;
    let promptContextEnriched = promptContext;
    if (noChangeCount > 0) {
      promptContextEnriched = { ...promptContext, noChangeWarning: `Warning: Last ${noChangeCount} action(s) did not change the page. Try a different approach.` };
    }

    const messages = PromptBuilder.buildMessages(
      task.description,
      pageState,
      task.steps,
      promptContextEnriched,
    );
    const tools = PromptBuilder.buildTools();

    const llmResponse = await this.llmClient.generateToolCall(messages, tools);

    // Track token usage
    if (llmResponse.tokenUsage) {
      const currentUsage = this.tokenUsagePerTask.get(taskId) || { prompt: 0, completion: 0, total: 0 };
      const updatedUsage = {
        prompt: currentUsage.prompt + llmResponse.tokenUsage.promptTokens,
        completion: currentUsage.completion + llmResponse.tokenUsage.completionTokens,
        total: currentUsage.total + llmResponse.tokenUsage.totalTokens,
      };
      this.tokenUsagePerTask.set(taskId, updatedUsage);

      logger.info('LLM response token usage', {
        taskId,
        stepNum,
        stepTokens: {
          prompt: llmResponse.tokenUsage.promptTokens,
          completion: llmResponse.tokenUsage.completionTokens,
          total: llmResponse.tokenUsage.totalTokens,
        },
        cumulativeTokens: updatedUsage,
      });
    }

    if (llmResponse.error || !llmResponse.toolCall) {
      this.handleLLMError(taskId, task, stepNum, llmResponse);
      return false;
    }

    const normalizedDecision = normalizeToolCall(llmResponse.toolCall);
    if (!normalizedDecision) {
      throw new Error('Normalized tool call is undefined');
    }

    Object.freeze(llmResponse.toolCall);
    const { tool, parameters, reasoning } = normalizedDecision;

    // Проверка на повторение failed action
    if (this.executionContext.isFailedAction(taskId, tool, parameters)) {
      this.handleRepeatedFailedAction(taskId, task, stepNum, tool, parameters, reasoning);
      await this.delay(DELAYS.RETRY);
      return false;
    }

    logger.info('LLM decision', {
      taskId,
      stepNum,
      tool,
      parameters,
      reasoning,
      cumulativeTokens: this.tokenUsagePerTask.get(taskId),
    });

    // === SNAPSHOT ДО ДЕЙСТВИЯ ===
    const snapshotBefore = PageChangeDetector.createSnapshot(pageState);

    // Выполняем действие
    const result = await this.toolExecutor.execute(tool, parameters);

    // Ждём чтобы страница обновилась
    const expectedChange = EXPECTED_PAGE_CHANGES[tool];
    if (expectedChange?.waitAfter > 0) {
      await this.delay(expectedChange.waitAfter);
    }

    // === SNAPSHOT ПОСЛЕ ДЕЙСТВИЯ ===
    const pageStateAfter = await this.browserService.getPageState();
    const snapshotAfter = PageChangeDetector.createSnapshot(pageStateAfter);

    // Сравниваем snapshots
    const changeResult = PageChangeDetector.compareSnapshots(snapshotBefore, snapshotAfter);

    logger.info('Page change detection', {
      taskId,
      stepNum,
      tool,
      changed: changeResult.changed,
      changeType: changeResult.changeType,
      details: changeResult.details,
    });

    // Обрабатываем результат с учётом изменения страницы
    const enhancedResult = this.enhanceResultWithPageChange(
      taskId,
      tool,
      result,
      changeResult,
      expectedChange?.expectChange || false,
    );

    logger.info('Step execution finished', {
      taskId,
      stepNum,
      tool,
      success: enhancedResult.success,
      error: enhancedResult.error,
      pageChanged: changeResult.changed,
    });

    const step = await this.buildTaskStep(
      stepNum,
      tool,
      parameters,
      reasoning,
      enhancedResult,
      pageState,
      taskId,
      debug,
      changeResult,
    );

    task.steps.push(step);

    // Обновляем последний snapshot
    this.lastSnapshot.set(taskId, snapshotAfter);

    if (tool === 'task_complete') {
      this.completeTask(taskId, task, parameters);
      return true;
    }

    this.updateFailureTracking(taskId, tool, parameters, enhancedResult, changeResult);

    // Adaptive delay
    const delay = tool === 'click' || tool === 'navigate' ? DELAYS.CLICK_NAVIGATE : DELAYS.OTHER;
    await this.delay(delay);

    return false;
  }

  /**
   * Улучшаем результат с учётом изменения страницы
   */
  private enhanceResultWithPageChange(
    taskId: string,
    tool: string,
    result: any,
    changeResult: PageChangeResult,
    expectChange: boolean,
  ): any {
    // Если действие "успешно" но страница не изменилась (а должна была)
    if (result.success && expectChange && !changeResult.changed) {
      const noChangeCount = (this.noChangeCounter.get(taskId) || 0) + 1;
      this.noChangeCounter.set(taskId, noChangeCount);

      logger.warn('Action succeeded but page did not change', {
        taskId,
        tool,
        noChangeCount,
      });

      // После нескольких таких действий — считаем это ошибкой
      if (noChangeCount >= MAX_NO_CHANGE_ACTIONS) {
        return {
          success: false,
          error: `Action "${tool}" executed ${noChangeCount} times without page change. The element may not be interactive or the action has no effect. Try a different approach.`,
          originalSuccess: true,
          noPageChange: true,
        };
      }

      // Добавляем warning но не fail
      return {
        ...result,
        warning: `Page did not change after ${tool}. This action may not have had the intended effect.`,
        noPageChange: true,
      };
    }

    // Страница изменилась — сбрасываем счётчик
    if (changeResult.changed) {
      this.noChangeCounter.set(taskId, 0);
    }

    return result;
  }

  private handleLLMError(taskId: string, task: any, stepNum: number, llmResponse: any): void {
    const errorMsg = `LLM error: ${llmResponse.error || 'No tool call returned'}`;
    logger.error(errorMsg, { taskId, stepNum });

    task.steps.push({
      stepNumber: stepNum,
      tool: 'llm_error',
      parameters: {},
      error: errorMsg,
      timestamp: new Date(),
    });

    this.executionContext.incrementConsecutiveFailures(taskId);
  }

  private handleRepeatedFailedAction(
    taskId: string,
    task: any,
    stepNum: number,
    tool: string,
    parameters: any,
    reasoning: string | undefined,
  ): void {
    logger.warn('LLM suggested a previously failed action - skipping', {
      taskId,
      tool,
      parameters,
    });

    task.steps.push({
      stepNumber: stepNum,
      tool,
      parameters,
      reasoning,
      error: 'This exact action was already tried and failed. Skipping to avoid infinite loop.',
      timestamp: new Date(),
    });

    this.executionContext.incrementConsecutiveFailures(taskId);
  }

  private async buildTaskStep(
    stepNum: number,
    tool: string,
    parameters: any,
    reasoning: string | undefined,
    result: any,
    pageState: any,
    taskId: string,
    debug: boolean,
    changeResult?: PageChangeResult,
  ): Promise<TaskStep> {
    let screenshot: string | undefined;
    if (debug) {
      const screenshotPath = await this.browserService.saveScreenshot(taskId, stepNum);
      if (screenshotPath) screenshot = screenshotPath;
    }

    return {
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
      pageChanged: changeResult?.changed,
      pageChangeType: changeResult?.changeType,
      pageChangeDetails: changeResult?.details,
    };
  }

  private completeTask(taskId: string, task: any, parameters: any): void {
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
  }

  private updateFailureTracking(
    taskId: string,
    tool: string,
    parameters: any,
    result: any,
    changeResult: PageChangeResult,
  ): void {
    /**
     * Считаем действие неудачным (failed), если:
     * 1. Технический результат выполнения вернул ошибку (!result.success)
     * 2. ИЛИ состояние страницы не изменилось после действия (!changeResult.changed)
     * * Примечание: Для некоторых инструментов (например, 'wait' или 'get_screenshot')
     * отсутствие изменений может быть нормальным, это стоит учитывать в логике Orchestrator
     * перед вызовом этой функции.
     */
    const isFailed = !result.success || !changeResult.changed;

    if (isFailed) {
      // Регистрация неудачного действия для передачи контекста в LLM (предотвращение циклов)
      this.executionContext.recordFailedAction(taskId, tool, parameters);
      this.executionContext.incrementConsecutiveFailures(taskId);

      logger.warn('Step failed or produced no change', {
        taskId,
        tool,
        error: result.error,
        changeType: changeResult.changeType, // 'none', 'minor' и т.д.
        changeDetails: changeResult.details,
        consecutiveFailures: this.executionContext.getPromptContext(taskId).consecutiveFailures,
      });
    } else {
      // Если действие успешно и страница изменилась, сбрасываем счетчик ошибок
      this.executionContext.resetConsecutiveFailures(taskId);

      logger.debug('Step successful with page changes', {
        taskId,
        tool,
        changeType: changeResult.changeType
      });
    }
  }

  private async delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private handleExecutionError(taskId: string, task: any, error: unknown): void {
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
  }
}