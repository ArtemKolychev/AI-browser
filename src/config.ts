import dotenv from 'dotenv';
import * as fs from 'fs';

dotenv.config();

// Helper to detect if running in Docker
const isDocker = process.env.RUNNING_IN_DOCKER === 'true' || fs.existsSync('/.dockerenv');

export const config = {
  server: {
    port: parseInt(process.env.PORT || '3001', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
  },
  llm: {
    provider: process.env.LLM || 'LLMClient',
    apiUrl: process.env.LLM_API_URL || 'http://localhost:8000',
    modelName: process.env.LLM_MODEL_NAME || 'deepseek-r1',
    maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '4096', 10),
    temperature: parseFloat(process.env.LLM_TEMPERATURE || '0.1'),
  },
  browser: {
    headless: process.env.BROWSER_HEADLESS !== 'false',
    slowMo: parseInt(process.env.BROWSER_SLOW_MO || '0', 10),
    timeout: parseInt(process.env.BROWSER_TIMEOUT || '30000', 10),
  },
  task: {
    maxSteps: parseInt(process.env.MAX_TASK_STEPS || '20', 10),
    timeoutMs: parseInt(process.env.TASK_TIMEOUT_MS || '300000', 10),
  },
  logging: {
    level: process.env.LOG_LEVEL || 'info',
    debugMode: process.env.DEBUG_MODE === 'true',
  },
  storage: {
    screenshotsDir: process.env.SCREENSHOTS_DIR || './screenshots',
    logsDir: process.env.LOGS_DIR || './logs',
  },
  security: {
    allowedDomains: process.env.ALLOWED_DOMAINS?.split(',').filter(Boolean) || [],
    blockedDomains: process.env.BLOCKED_DOMAINS?.split(',').filter(Boolean) || [],
  },
  openai: {
    apiKey: process.env.OPENAI_API_KEY || '',
    organization: process.env.OPENAI_ORGANIZATION || '',
  },
  testing: {
    // Auto-detect Docker and use appropriate URL for test web server
    testWebUrl:
      process.env.TEST_WEB_URL || (isDocker ? 'http://test-web:3001' : 'http://localhost:3002'),
  },
};
