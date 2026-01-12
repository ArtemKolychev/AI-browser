import {ToolName} from './Tool';

export interface LLMConfig {
  apiUrl: string;
  modelName: string;
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

export interface LLMTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, any>;
      required?: string[];
    };
  };
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LLMResponse {
  toolCall?: {
    tool: ToolName;
    parameters: Record<string, any>;
    reasoning?: string;
  };
  error?: string;
  rawResponse?: string;
  tokenUsage?: TokenUsage;
}

export interface ILLMClient {
  generateToolCall(messages: LLMMessage[], tools?: LLMTool[]): Promise<LLMResponse>;
  healthCheck(): Promise<boolean>;
}
