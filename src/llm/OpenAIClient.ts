import axios, {AxiosError, AxiosInstance} from 'axios';
import {ILLMClient, LLMConfig, LLMMessage, LLMResponse, LLMTool} from '../types/LLM';
import {logger} from '../logger';
import {config} from '../config';

export class OpenAIClient implements ILLMClient {
  private client: AxiosInstance;
  private config: LLMConfig;
  private lastToolCall: { tool: string; parameters: any } | null = null;
  private repeatCount: number = 0;

  constructor(openAIConfig?: Partial<LLMConfig>) {
    this.config = {
      apiUrl: openAIConfig?.apiUrl || 'https://api.openai.com',
      modelName: openAIConfig?.modelName || config.llm.modelName || 'gpt-4.1-nano',
      maxTokens: openAIConfig?.maxTokens || config.llm.maxTokens,
      temperature: openAIConfig?.temperature || config.llm.temperature,
      timeoutMs: openAIConfig?.timeoutMs || config.task.timeoutMs,
    };

    if (!config.openai.apiKey) {
      throw new Error('OpenAI API key is not configured');
    }

    this.client = axios.create({
      baseURL: this.config.apiUrl,
      timeout: this.config.timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.openai.apiKey}`,
      },
    });
  }

  resetState(): void {
    this.lastToolCall = null;
    this.repeatCount = 0;
  }

  async generateToolCall(messages: LLMMessage[], tools?: LLMTool[]): Promise<LLMResponse> {
    try {
      logger.info('Sending request to OpenAI', {
        messageCount: messages.length,
        toolsCount: tools?.length,
      });

      // Debug: log full messages for debugging
      if (process.env.DEBUG_MODE === 'true') {
        logger.debug('OpenAI Request - Full Messages', {
          messages: messages.map(msg => ({
            role: msg.role,
            contentPreview: typeof msg.content === 'string'
              ? msg.content.substring(0, 500) + (msg.content.length > 500 ? '...' : '')
              : msg.content
          }))
        });

        if (tools && tools.length > 0) {
          logger.debug('OpenAI Request - Available Tools', {
            toolDefinitions: tools.map(t => ({
              name: t.function?.name,
              description: t.function?.description?.substring(0, 200)
            }))
          });
        }
      }

      // Increase temperature if we're seeing repeated actions
      let temperature = this.config.temperature;
      if (this.repeatCount > 0) {
        temperature = Math.min(1.0, temperature + this.repeatCount * 0.15);
        logger.info('Increased temperature due to repeated actions', {
          repeatCount: this.repeatCount,
          temperature,
        });
      }

      const response = await this.client.post('/v1/chat/completions', {
        model: this.config.modelName,
        messages,
        tools: tools && tools.length > 0 ? tools : undefined,
        tool_choice: tools && tools.length > 0 ? 'auto' : undefined,
        max_tokens: this.config.maxTokens,
        temperature,
        stream: false,
        // Disable parallel tool use
        parallel_tool_calls: false,
      });

      const message = response.data.choices?.[0]?.message;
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

      logger.debug('OpenAI request completed', {
        model: this.config.modelName,
        tokenUsage,
      });

      let toolCall: LLMResponse['toolCall'] = undefined;

      // Native OpenAI tool call
      if (toolCalls && toolCalls.length > 0) {
        const tc = toolCalls[0];

        // Handle multi_tool_use.parallel - extract first tool
        if (tc.function.name === 'multi_tool_use.parallel') {
          logger.warn('LLM tried to use parallel tools, extracting first tool');
          try {
            const args =
              typeof tc.function.arguments === 'string'
                ? JSON.parse(tc.function.arguments)
                : tc.function.arguments;

            if (args.tool_uses && args.tool_uses.length > 0) {
              const firstTool = args.tool_uses[0];
              // Extract tool name from recipient_name (e.g., "functions.click" -> "click")
              const toolName =
                firstTool.recipient_name?.replace('functions.', '') || firstTool.tool;

              toolCall = {
                tool: toolName,
                parameters: firstTool.parameters || {},
                reasoning: content || 'Extracted from parallel call',
              };

              logger.info('Extracted first tool from parallel call', { tool: toolName });
            }
          } catch (e) {
            logger.error('Failed to parse multi_tool_use.parallel', { error: e });
          }
        } else {
          logger.info('OpenAI returned native tool call', { tool: tc.function.name });

          let parameters = {};
          try {
            parameters =
              typeof tc.function.arguments === 'string'
                ? JSON.parse(tc.function.arguments)
                : tc.function.arguments;
          } catch (e) {
            logger.error('Failed to parse OpenAI tool call arguments', {
              error: e,
              arguments: tc.function.arguments,
            });
          }

          toolCall = {
            tool: tc.function.name,
            parameters,
            reasoning: content || undefined,
          };
          logger.debug('OpenAI returned native tool call', toolCall);
        }
      }

      // Fallback: parse from content if no native tool call
      if (!toolCall && content) {
        toolCall = this.parseToolCall(content);

        if (toolCall) {
          logger.info('Parsed tool call from OpenAI text response', { tool: toolCall.tool });
        }
      }

      if (!toolCall) {
        logger.error('No content or tool_calls in OpenAI response');
        return { error: 'No response returned from OpenAI' };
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
        rawResponse: JSON.stringify(message),
        tokenUsage,
      };
    } catch (error) {
      const errorMessage = this.extractErrorMessage(error);
      logger.error('OpenAI request failed', { error: errorMessage });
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
        return `OpenAI API error ${error.response.status}: ${
          error.response.data?.error?.message || error.response.statusText
        }`;
      }
      if (error.request) {
        return `OpenAI API no response: ${error.message}`;
      }
      return `OpenAI request setup error: ${error.message}`;
    }

    if (error instanceof Error) {
      return error.message;
    }

    return 'Unknown OpenAI error';
  }

  private parseToolCall(content: string): LLMResponse['toolCall'] {
    try {
      let cleanContent = content;

      // Remove <think>...</think> blocks if present
      const thinkMatch = cleanContent.match(/<think>[\s\S]*?<\/think>/);
      if (thinkMatch) {
        cleanContent = cleanContent.replace(thinkMatch[0], '').trim();
        logger.debug('Removed thinking block from OpenAI response', {
          length: thinkMatch[0].length,
        });
      }

      const jsonCandidates: string[] = [];

      // Extract JSON from markdown blocks
      const mdMatches = cleanContent.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g);
      if (mdMatches) {
        for (const block of mdMatches) {
          const match = block.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
          if (match?.[1]) {
            jsonCandidates.push(match[1]);
          }
        }
      }

      // Extract raw JSON-like structures
      const extracted = this.extractJsonCandidates(cleanContent);
      for (const candidate of extracted) {
        if (!jsonCandidates.includes(candidate)) {
          jsonCandidates.push(candidate);
        }
      }

      if (jsonCandidates.length === 0) {
        logger.warn('No JSON candidates found in OpenAI response');
        return undefined;
      }

      // Try parsing from the end (most likely final answer)
      for (const json of [...jsonCandidates].reverse()) {
        try {
          const parsed = JSON.parse(json);

          // Handle multi_tool_use in text response too
          if (parsed.tool === 'multi_tool_use.parallel' && parsed.parameters?.tool_uses) {
            const first = parsed.parameters.tool_uses[0];
            if (first) {
              const toolName = first.recipient_name?.replace('functions.', '') || first.tool;
              return {
                tool: toolName,
                parameters: first.parameters || {},
                reasoning: parsed.reasoning || 'Extracted from parallel call',
              };
            }
          }

          if (parsed.tool && typeof parsed.tool === 'string') {
            return {
              tool: parsed.tool,
              parameters: parsed.parameters || {},
              reasoning: parsed.reasoning,
            };
          }

          if (parsed.name && typeof parsed.name === 'string') {
            let parameters = parsed.arguments || parsed.parameters || {};
            if (typeof parameters === 'string') {
              try {
                parameters = JSON.parse(parameters);
              } catch {
                /* ignore */
              }
            }

            return {
              tool: parsed.name,
              parameters,
              reasoning: parsed.reasoning || parsed.thought,
            };
          }

          if (parsed.function && typeof parsed.function === 'string') {
            return {
              tool: parsed.function,
              parameters: parsed.parameters || {},
              reasoning: parsed.reasoning,
            };
          }
        } catch {

        }
      }

      logger.warn('No valid tool call found in OpenAI response JSON');
      return undefined;
    } catch (error) {
      logger.error('Failed to parse OpenAI tool call', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return undefined;
    }
  }

  private extractJsonCandidates(text: string): string[] {
    const results: string[] = [];
    let pos = 0;

    while ((pos = text.indexOf('{', pos)) !== -1) {
      let depth = 0;
      let inString = false;
      let escape = false;
      let end = -1;

      for (let i = pos; i < text.length; i++) {
        const char = text[i];

        if (char === '"' && !escape) {
          inString = !inString;
        }

        if (!inString) {
          if (char === '{') depth++;
          if (char === '}') depth--;

          if (depth === 0) {
            end = i;
            break;
          }
        }

        escape = char === '\\' && !escape;
      }

      if (end !== -1) {
        results.push(text.slice(pos, end + 1));
      }

      pos++;
    }

    return results;
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.get('/v1/models');
      return true;
    } catch (error) {
      logger.warn('OpenAI health check failed', {
        error: this.extractErrorMessage(error),
      });
      return false;
    }
  }
}
