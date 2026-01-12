import axios, {AxiosError, AxiosInstance} from 'axios';
import {ILLMClient, LLMConfig, LLMMessage, LLMResponse, LLMTool} from '../types/LLM';
import {logger} from '../logger';
import {config} from '../config';

export class OllamaClient implements ILLMClient {
  private client: AxiosInstance;
  private config: LLMConfig;

  constructor(ollamaConfig?: Partial<LLMConfig>) {
    this.config = {
      apiUrl: ollamaConfig?.apiUrl || config.llm.apiUrl || 'http://127.0.0.1:11434',
      modelName: ollamaConfig?.modelName || 'deepseek-r1:8b',
      maxTokens: ollamaConfig?.maxTokens || config.llm.maxTokens,
      temperature: ollamaConfig?.temperature || config.llm.temperature,
      timeoutMs: ollamaConfig?.timeoutMs || config.task.timeoutMs,
    };

    this.client = axios.create({
      baseURL: this.config.apiUrl,
      timeout: this.config.timeoutMs,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }

  /**
   * Generates a tool call using Ollama /api/chat endpoint.
   * Ollama does NOT support native tool calls, so we always parse from text.
   */
  async generateToolCall(messages: LLMMessage[], tools?: LLMTool[]): Promise<LLMResponse> {
    try {
      const startedAt = Date.now();

      logger.info('LLM request started', {
        model: this.config.modelName,
        messageCount: messages.length,
        toolsCount: tools?.length,
      });

      // Debug: log full messages for debugging
      if (process.env.DEBUG_MODE === 'true') {
        logger.debug('Ollama Request - Full Messages', {
          messages: messages.map(msg => ({
            role: msg.role,
            contentPreview: typeof msg.content === 'string'
              ? msg.content.substring(0, 500) + (msg.content.length > 500 ? '...' : '')
              : msg.content
          }))
        });

        if (tools && tools.length > 0) {
          logger.debug('Ollama Request - Available Tools', {
            toolDefinitions: tools.map(t => ({
              name: t.function?.name,
              description: t.function?.description?.substring(0, 200)
            }))
          });
        }
      }

      // Soft warning if inference takes too long
      const warnTimer = setTimeout(() => {
        logger.warn('LLM is still thinking...', {
          model: this.config.modelName,
          elapsedMs: Date.now() - startedAt,
        });
      }, 10_000); // 10 seconds

      // IMPORTANT:
      // Ollama does not understand OpenAI "tools".
      // Tools MUST be described in the system prompt.
      const response = await this.client.post('/api/chat', {
        model: this.config.modelName,
        messages,
        stream: false,
        options: {
          temperature: this.config.temperature,
          num_ctx: this.config.maxTokens,
          // optional but recommended for DeepSeek R1
          // stop: ['</think>'],
        },
      });

      clearTimeout(warnTimer);

      const durationMs = Date.now() - startedAt;

      logger.info('LLM response received', {
        model: this.config.modelName,
        durationMs,
      });

      const content: string | undefined = response.data?.message?.content;

      if (!content) {
        logger.error('No content in Ollama response', {
          response: response.data,
        });
        return { error: 'No response returned from Ollama' };
      }

      logger.debug('Ollama raw response (content)', {
        completion: content.slice(0, 2000),
      });

      // Ollama never returns native tool_calls
      // We must parse tool call from text
      const toolCall = this.parseToolCall(content);

      if (toolCall) {
        logger.info('Parsed tool call from Ollama text response', {
          tool: toolCall.tool,
        });
      } else {
        logger.warn('No tool call parsed from Ollama response');
      }

      return {
        toolCall,
        rawResponse: content,
      };
    } catch (error) {
      const errorMessage = this.extractErrorMessage(error);
      logger.error('Ollama request failed', { error: errorMessage });
      return { error: errorMessage };
    }
  }

  private extractErrorMessage(error: unknown): string {
    if (error instanceof AxiosError) {
      if (error.response) {
        return `Ollama API error ${error.response.status}: ${
          typeof error.response.data === 'string'
            ? error.response.data
            : JSON.stringify(error.response.data)
        }`;
      }
      if (error.request) {
        return `Ollama API no response: ${error.message}`;
      }
      return `Ollama request setup error: ${error.message}`;
    }

    if (error instanceof Error) {
      return error.message;
    }

    return 'Unknown Ollama error';
  }

  /**
   * Attempts to parse a tool call from plain text output.
   * Supports multiple JSON formats produced by LLMs.
   */
  private parseToolCall(content: string): LLMResponse['toolCall'] {
    try {
      let cleanContent = content;

      // Remove <think>...</think> blocks if present (DeepSeek R1 style)
      const thinkMatch = cleanContent.match(/<think>[\s\S]*?<\/think>/);
      if (thinkMatch) {
        cleanContent = cleanContent.replace(thinkMatch[0], '').trim();
        logger.debug('Removed thinking block from Ollama response', {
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

      // Extract raw JSON-like structures using brace counting
      const extracted = this.extractJsonCandidates(cleanContent);
      for (const candidate of extracted) {
        if (!jsonCandidates.includes(candidate)) {
          jsonCandidates.push(candidate);
        }
      }

      if (jsonCandidates.length === 0) {
        logger.warn('No JSON found in Ollama response', {
          content: content.slice(0, 1000),
        });
        return undefined;
      }

      // Try candidates from the end (final answer is usually last)
      for (const json of [...jsonCandidates].reverse()) {
        try {
          const parsed = JSON.parse(json);

          // Preferred format:
          // { "tool": "click", "parameters": { ... } }
          if (parsed.tool && typeof parsed.tool === 'string') {
            return {
              tool: parsed.tool,
              parameters: parsed.parameters || {},
              reasoning: parsed.reasoning,
            };
          }

          // Alternative format:
          // { "name": "click", "arguments": { ... } }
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

          // Another fallback format:
          // { "function": "click", "parameters": { ... } }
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

      logger.warn('No valid tool call in Ollama JSON candidates', {
        candidatesCount: jsonCandidates.length,
      });
      return undefined;
    } catch (error) {
      logger.error('Failed to parse tool call from Ollama response', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return undefined;
    }
  }

  /**
   * Extracts JSON candidates using brace counting.
   */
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
      await this.client.get('/api/tags');
      return true;
    } catch (error) {
      logger.warn('Ollama health check failed', {
        error: this.extractErrorMessage(error),
      });
      return false;
    }
  }
}
