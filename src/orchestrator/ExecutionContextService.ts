import {logger} from '../logger';

interface TaskExecutionContext {
  failedActions: Set<string>;
  consecutiveFailures: number;
}

export class ExecutionContextService {
  private taskContexts: Map<string, TaskExecutionContext> = new Map();

  initializeContext(taskId: string): void {
    this.taskContexts.set(taskId, {
      failedActions: new Set(),
      consecutiveFailures: 0,
    });
  }

  deleteContext(taskId: string): void {
    this.taskContexts.delete(taskId);
  }

  private createActionKey(tool: string, parameters: Record<string, any>): string {
    return `${tool}::${JSON.stringify(parameters)}`;
  }

  recordFailedAction(taskId: string, tool: string, parameters: Record<string, any>): void {
    const ctx = this.taskContexts.get(taskId);
    if (ctx) {
      const key = this.createActionKey(tool, parameters);
      ctx.failedActions.add(key);
      logger.debug('Recorded failed action', { taskId, tool, totalFailed: ctx.failedActions.size });
    }
  }

  isFailedAction(taskId: string, tool: string, parameters: Record<string, any>): boolean {
    const ctx = this.taskContexts.get(taskId);
    if (!ctx) return false;
    const key = this.createActionKey(tool, parameters);
    return ctx.failedActions.has(key);
  }

  incrementConsecutiveFailures(taskId: string): void {
    const ctx = this.taskContexts.get(taskId);
    if (ctx) {
      ctx.consecutiveFailures++;
    }
  }

  resetConsecutiveFailures(taskId: string): void {
    const ctx = this.taskContexts.get(taskId);
    if (ctx) {
      ctx.consecutiveFailures = 0;
    }
  }

  getPromptContext(taskId: string): {
    failedActions: string[];
    consecutiveFailures: number;
    isRecoveryMode: boolean;
    noChangeWarning?: string;
  } {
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
}
