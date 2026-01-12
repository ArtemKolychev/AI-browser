import {ToolName} from './Tool';
import {PageChangeResult} from "../orchestrator/PageChangeDetector";

export enum TaskStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
}

export interface TaskStep {
  stepNumber: number;
  tool: ToolName | string;
  parameters: Record<string, any>;
  reasoning?: string;
  result?: any;
  error?: string;
  timestamp: Date;
  screenshot?: string;
  accessibilityTree?: string;
  structuralHash?: string;
  pageChanged?: PageChangeResult['changed'];
  pageChangeType?: PageChangeResult['changeType'];
  pageChangeDetails?: PageChangeResult['details'];
}

export interface Task {
  id: string;
  description: string;
  url: string;
  status: TaskStatus;
  steps: TaskStep[];
  maxSteps: number;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  result?: {
    success: boolean;
    message: string;
    data?: any;
  };
  error?: string;
}

export interface CreateTaskRequest {
  task: string;
  url: string;
  maxSteps?: number;
  debug?: boolean;
}
