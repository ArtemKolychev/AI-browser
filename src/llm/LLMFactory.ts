import { ILLMClient } from '../types/LLM';
import { LLMClient } from './LLMClient';
import { OllamaClient } from './OllamaClient';
import { OpenAIClient } from './OpenAIClient';
import { config } from '../config';
import { logger } from '../logger';

export class LLMFactory {
  static createClient(): ILLMClient {
    const provider = config.llm.provider;
    logger.info(`Creating LLM client for provider: ${provider}`);

    switch (provider) {
      case 'OpenAIClient':
        return new OpenAIClient();
      case 'OllamaClient':
        return new OllamaClient();
      case 'LLMClient':
      default:
        return new LLMClient();
    }
  }
}
