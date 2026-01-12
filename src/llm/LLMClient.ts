import axios, {AxiosError, AxiosInstance} from 'axios';
import {ILLMClient, LLMConfig, LLMMessage, LLMResponse, LLMTool} from '../types/LLM';
import {logger} from '../logger';
import {config} from '../config';

export class LLMClient implements ILLMClient {
  private client: AxiosInstance;
  private config: LLMConfig;
  private lastToolCall: { tool: string; parameters: any } | null = null;
  private repeatCount: number = 0;
  private failedActions: Set<string> = new Set();

  constructor(llmConfig?: Partial<LLMConfig>) {
    this.config = {
      apiUrl: llmConfig?.apiUrl || config.llm.apiUrl,
      modelName: llmConfig?.modelName || config.llm.modelName,
      maxTokens: llmConfig?.maxTokens || config.llm.maxTokens,
      temperature: llmConfig?.temperature || config.llm.temperature,
      timeoutMs: llmConfig?.timeoutMs || config.task.timeoutMs,
    };

    this.client = axios.create({
      baseURL: this.config.apiUrl,
      timeout: this.config.timeoutMs,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }

  // Reset state between tasks
  resetState(): void {
    this.lastToolCall = null;
    this.repeatCount = 0;
    this.failedActions.clear();
  }

  // Record a failed action to prevent repetition
  recordFailedAction(tool: string, parameters: any): void {
    const key = `${tool}:${JSON.stringify(parameters)}`;
    this.failedActions.add(key);
    logger.info('Recorded failed action', {
      tool,
      parameters,
      totalFailed: this.failedActions.size,
    });
  }

  // Check if action was already tried and failed
  isFailedAction(tool: string, parameters: any): boolean {
    const key = `${tool}:${JSON.stringify(parameters)}`;
    return this.failedActions.has(key);
  }

  async generateToolCall(messages: LLMMessage[], tools?: LLMTool[]): Promise<LLMResponse> {
    try {
      logger.info('Sending request to LLM', {
        messageCount: messages.length,
        toolsCount: tools?.length,
      });

      // Debug: log full messages for debugging
      if (process.env.DEBUG_MODE === 'true') {
        logger.debug('LLM Request - Full Messages', {
          messages: messages.map(msg => ({
            role: msg.role,
            contentPreview: typeof msg.content === 'string'
              ? msg.content.substring(0, 500) + (msg.content.length > 500 ? '...' : '')
              : msg.content
          }))
        });

        if (tools && tools.length > 0) {
          logger.debug('LLM Request - Available Tools', {
            toolDefinitions: tools.map(t => ({
              name: t.function?.name,
              description: t.function?.description?.substring(0, 200)
            }))
          });
        }
      }

      const isDeepSeek = this.config.modelName.toLowerCase().includes('deepseek');

      // Increase temperature if we're seeing repeated actions
      let temperature = this.config.temperature;
      if (this.repeatCount > 0) {
        temperature = Math.min(1.0, temperature + this.repeatCount * 0.2);
        logger.info('Increased temperature due to repeated actions', {
          repeatCount: this.repeatCount,
          temperature,
        });
      }

      const response = await this.client.post('/v1/chat/completions', {
        model: this.config.modelName,
        messages,
        tools: tools && tools.length > 0 && !isDeepSeek ? tools : undefined,
        tool_choice: tools && tools.length > 0 && !isDeepSeek ? 'auto' : undefined,
        max_tokens: this.config.maxTokens,
        temperature,
        stream: false,
      });

      const message = response.data.choices[0]?.message;
      const content = message?.content;
      const toolCalls = message?.tool_calls;

      // Extract token usage from response
      const tokenUsage = response.data.usage
        ? {
            promptTokens: response.data.usage.prompt_tokens || 0,
            completionTokens: response.data.usage.completion_tokens || 0,
            totalTokens: response.data.usage.total_tokens || 0,
          }
        : undefined;

      logger.debug('LLM request completed', {
        model: this.config.modelName,
        tokenUsage,
      });

      let toolCall: LLMResponse['toolCall'] = undefined;

      if (toolCalls && toolCalls.length > 0) {
        const tc = toolCalls[0];
        logger.info('LLM returned native tool call', { tool: tc.function.name });

        let parameters = {};
        try {
          parameters =
            typeof tc.function.arguments === 'string'
              ? JSON.parse(tc.function.arguments)
              : tc.function.arguments;
        } catch (e) {
          logger.error('Failed to parse tool call arguments', {
            error: e,
            arguments: tc.function.arguments,
          });
        }

        toolCall = {
          tool: tc.function.name,
          parameters,
          reasoning: content || undefined,
        };
      } else if (content) {
        logger.debug('LLM raw response (content)', { completion: content.slice(0, 2000) });
        toolCall = this.parseToolCall(content);

        if (toolCall) {
          logger.info('LLM returned tool call (parsed from text)', { tool: toolCall.tool });
        }
      }

      if (!toolCall) {
        logger.error('No content or tool_calls in LLM response');
        return { error: 'No response returned from LLM' };
      }

      // Check if this action was already tried and failed
      if (this.isFailedAction(toolCall.tool, toolCall.parameters)) {
        logger.warn('LLM suggested a previously failed action', {
          tool: toolCall.tool,
          parameters: toolCall.parameters,
        });
        // Log warning but still return the tool call - Orchestrator will handle it
      }

      // Check for repeated tool calls
      if (this.isRepeatedToolCall(toolCall)) {
        this.repeatCount++;
        logger.warn('Detected repeated tool call', {
          tool: toolCall.tool,
          parameters: toolCall.parameters,
          repeatCount: this.repeatCount,
        });
      } else {
        this.repeatCount = 0;
      }

      // Update last tool call
      this.lastToolCall = {
        tool: toolCall.tool,
        parameters: toolCall.parameters,
      };

      return {
        toolCall,
        rawResponse: content || JSON.stringify(message),
        tokenUsage,
      };
    } catch (error) {
      const errorMessage = this.extractErrorMessage(error);
      logger.error('LLM request failed', { error: errorMessage });
      return { error: errorMessage };
    }
  }

  private isRepeatedToolCall(toolCall: { tool: string; parameters: any }): boolean {
    if (!this.lastToolCall) return false;

    return (
      this.lastToolCall.tool === toolCall.tool &&
      JSON.stringify(this.lastToolCall.parameters) === JSON.stringify(toolCall.parameters)
    );
  }

  private extractErrorMessage(error: unknown): string {
    if (error instanceof AxiosError) {
      if (error.response) {
        return `LLM API error ${error.response.status}: ${error.response.data?.error || error.response.statusText}`;
      } else if (error.request) {
        return `LLM API no response: ${error.message}`;
      } else {
        return `LLM request setup error: ${error.message}`;
      }
    }
    if (error instanceof Error) {
      return error.message;
    }
    return 'Unknown error';
  }

  private parseToolCall(content: string): LLMResponse['toolCall'] {
    try {
      let cleanContent = content;

      // R1 models output <think>...</think> before the answer
      const thinkMatch = content.match(/<think>[\s\S]*?<\/think>/);
      if (thinkMatch) {
        cleanContent = content.replace(thinkMatch[0], '').trim();
        logger.debug('Removed R1 thinking block', { thinkingLength: thinkMatch[0].length });
      }

      const jsonMatches: string[] = [];

      // Try to find JSON in markdown blocks first
      const mdJsonMatches = cleanContent.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g);
      if (mdJsonMatches) {
        for (const block of mdJsonMatches) {
          const contentMatch = block.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
          if (contentMatch && contentMatch[1]) {
            jsonMatches.push(contentMatch[1]);
          }
        }
      }

      // Also search for any JSON-like structures using brace counting
      const moreCandidates = this.extractJsonCandidates(cleanContent);
      for (const candidate of moreCandidates) {
        if (!jsonMatches.includes(candidate)) {
          jsonMatches.push(candidate);
        }
      }

      if (jsonMatches.length === 0) {
        logger.warn('No JSON found in LLM response', { content: content.slice(0, 2000) });
        return undefined;
      }

      // Try candidates in reverse order (usually the final answer is at the end)
      const candidates = [...jsonMatches].reverse();

      for (const jsonStr of candidates) {
        try {
          const parsed = JSON.parse(jsonStr);

          // Support our format: { tool: "...", parameters: {...} }
          if (parsed.tool && typeof parsed.tool === 'string') {
            return {
              tool: parsed.tool,
              parameters: parsed.parameters || {},
              reasoning: parsed.reasoning,
            };
          }

          // Support OpenAI-like format in text: { name: "...", arguments: {...} }
          if (
            parsed.name &&
            typeof parsed.name === 'string' &&
            (parsed.arguments || parsed.parameters)
          ) {
            let parameters = parsed.arguments || parsed.parameters || {};
            if (typeof parameters === 'string') {
              try {
                parameters = JSON.parse(parameters);
              } catch (e) {
                logger.warn('Failed to parse arguments string in tool call', {
                  error: e,
                  arguments: parameters,
                });
              }
            }
            return {
              tool: parsed.name,
              parameters: parameters,
              reasoning: parsed.reasoning || parsed.thought,
            };
          }

          // Support another format: { function: "...", parameters: {...} }
          if (parsed.function && typeof parsed.function === 'string') {
            return {
              tool: parsed.function,
              parameters: parsed.parameters || {},
              reasoning: parsed.reasoning,
            };
          }

          logger.debug('JSON candidate did not match any tool call format', {
            json: jsonStr.slice(0, 200),
          });
        } catch {

        }
      }

      logger.warn('No valid tool call in JSON candidates', {
        candidatesCount: candidates.length,
        candidates: candidates.map((c) => c.slice(0, 500)),
        fullContent: content.slice(0, 2000),
      });
      return undefined;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Unknown parse error';
      logger.error('Failed to parse tool call', { error: errMsg, content: content.slice(0, 300) });
      return undefined;
    }
  }

  private extractJsonCandidates(text: string): string[] {
    const candidates: string[] = [];
    let pos = 0;
    while ((pos = text.indexOf('{', pos)) !== -1) {
      let braceCount = 0;
      let endPos = -1;
      let inString = false;
      let escape = false;

      for (let i = pos; i < text.length; i++) {
        const char = text[i];

        if (char === '"' && !escape) {
          inString = !inString;
        }

        if (!inString) {
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;

          if (braceCount === 0) {
            endPos = i;
            break;
          }
        }

        if (char === '\\' && !escape) {
          escape = true;
        } else {
          escape = false;
        }
      }

      if (endPos !== -1) {
        candidates.push(text.substring(pos, endPos + 1));
        pos++;
      } else {
        pos++;
      }
    }
    return candidates;
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.client.get('/health');
      return response.status === 200;
    } catch (error) {
      const errorMessage = this.extractErrorMessage(error);
      logger.warn('LLM health check failed', { error: errorMessage });
      return false;
    }
  }
}
