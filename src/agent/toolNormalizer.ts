import { LLMResponse } from '../types/LLM';
import { logger } from '../logger';

export function normalizeToolCall(
  call: LLMResponse['toolCall'],
): LLMResponse['toolCall'] {
  if (!call) return undefined;

  const { tool, parameters } = call;

  // Case 1: click with selector + text → input typing mistake
  if (
    tool === 'click' &&
    typeof parameters?.selector === 'string' &&
    typeof parameters?.text === 'string'
  ) {
    logger.warn('Detected input typing mistake.');

    return {
      tool: 'fill_input',
      parameters: {
        selector: parameters.selector,
        text: parameters.text,
      },
      reasoning: call.reasoning,
    };
  }

  // Case 2: click with ONLY text → button by label (VALID)
  if (
    tool === 'click' &&
    typeof parameters?.text === 'string' &&
    !parameters.selector
  ) {
    logger.info('Detected button by label.');
    // This is likely a button click by visible text
    return call;
  }

  // Default: no normalization needed
  return call;
}
