# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

AI Browser Automation Agent is an intelligent system that automates browser tasks using a local LLM (DeepSeek). The agent receives natural language task descriptions and executes them through a Playwright-based browser interface. The system supports multiple LLM providers (DeepSeek, OpenAI, Ollama).

## Core Architecture

The system follows a three-layer architecture:

**User API Layer** (src/index.ts)
- Express server exposing REST endpoints
- Handles task creation with optional file uploads
- Routes: POST /api/task, /api/task-with-file, GET /api/task/:taskId, DELETE /api/task/:taskId

**Orchestration Layer** (src/orchestrator/Orchestrator.ts)
- Coordinates between Browser and LLM services
- Implements task execution loop: get page state → send to LLM → execute tool → repeat
- Tracks execution context (failed actions, consecutive failures) to prevent infinite loops
- Supports recovery mode when 3+ consecutive failures occur
- Runs tasks asynchronously after creation

**Service Layers**
- **BrowserService** (src/browser/BrowserService.ts): Playwright wrapper for browser automation
- **LLMClient** (src/llm/): Interfaces with different LLM providers via LLMFactory pattern
- **PromptBuilder** (src/llm/PromptBuilder.ts): Constructs messages and tool definitions for LLM calls

## Key Concepts

**Tools**: Browser actions the LLM can call (navigate, click, fill_input, upload_file, get_screenshot, scroll, press_key, wait, task_complete). Defined in src/types/Tool.ts.

**Task Execution Loop**:
1. User submits task with URL and description
2. Browser navigates to URL
3. Orchestrator builds prompt with current page state + available tools
4. LLM generates tool call with reasoning
5. Orchestrator executes tool on browser
6. Repeat until maxSteps reached or task_complete called
7. Store all steps with success/failure status

**Failure Handling**:
- Individual tool failures are recorded but don't stop execution
- LLM is given list of previously failed actions to avoid retry loops
- Consecutive failures (3+) trigger recovery mode with adjusted prompts
- Tasks complete on LLM calling task_complete or after maxSteps

## Configuration

Environment variables in `.env` (copy from `.env.example`):
- `LLM_API_URL`: LLM server endpoint
- `LLM_MODEL_NAME`: Model identifier
- `LLM_MAX_TOKENS`: Token limit for LLM responses
- `LLM_TEMPERATURE`: LLM temperature (0.1 recommended for deterministic behavior)
- `BROWSER_HEADLESS`: Run browser without UI (true by default)
- `BROWSER_TIMEOUT`: Page load timeout in ms
- `MAX_TASK_STEPS`: Maximum tool calls per task
- `DEBUG_MODE`: Enable screenshot saving per step

LLM provider selection via `LLM` env var: 'LLMClient' (DeepSeek default), 'OpenAIClient', or 'OllamaClient'.

## Common Commands

**Development**
```bash
npm install              # Install dependencies
npm run dev             # Start with hot-reload (requires LLM running)
npm run build           # Compile TypeScript to dist/
npm start               # Run compiled code
npm test                # Run Jest tests
npm run lint            # Run ESLint
npm run format          # Format with Prettier
```

**Docker**
```bash
docker-compose up --build    # Build and start all services
docker-compose up -d         # Run in background
docker-compose logs -f       # Stream logs
docker-compose down          # Stop and remove containers
docker-compose exec ai-browser npx playwright install chromium  # Install browser deps
```

**Development with external LLM**
```bash
# Start only LLM service
docker-compose up deepseek-llm

# In another terminal, run API locally
cp .env.example .env
npm install
npm run dev
```

## File Organization

```
src/
├── index.ts                      # Server setup and Express routes
├── config.ts                     # Configuration loader from environment
├── logger.ts                     # Winston logger instance
├── api/routes.ts                 # API endpoint definitions
├── orchestrator/Orchestrator.ts  # Main task execution coordinator
├── browser/BrowserService.ts     # Playwright wrapper for browser ops
├── llm/
│   ├── LLMFactory.ts            # Factory for creating LLM clients
│   ├── LLMClient.ts             # Default DeepSeek LLM client
│   ├── OpenAIClient.ts          # OpenAI API client
│   ├── OllamaClient.ts          # Ollama local client
│   └── PromptBuilder.ts         # Constructs prompts and tool definitions
├── agent/
│   └── toolNormalizer.ts        # Normalizes LLM tool calls
└── types/
    ├── Task.ts                  # Task, TaskStep, TaskStatus types
    ├── Tool.ts                  # Tool and ToolDefinition types
    ├── LLM.ts                   # LLM interface definitions
    └── Browser.ts               # Browser-related types
```

## Important Implementation Details

**Task Execution** (Orchestrator.ts:132-312)
- Starts with browser navigation to initial URL
- 1000ms delay after navigation for page render
- Calls LLM.generateToolCall() with messages and tool definitions
- Uses toolNormalizer to standardize LLM responses
- Records failed actions to prevent loops
- Adaptive delays: 1500ms for click/navigate, 800ms for others
- Screenshots saved to disk when debug=true

**Page State Extraction** (BrowserService)
- Full HTML when format='html'
- Plain text when format='text'
- Accessibility tree when format='accessibility'
- Includes page structure hash for change detection

**LLM Integration Pattern**
- Each request includes: task description, current page state, previous steps/failures, available tools
- LLM must return JSON with tool name, parameters, and reasoning
- Factory pattern (LLMFactory.ts) allows swapping providers via config

**File Upload Support**
- Single file: POST /api/task-with-file (multipart form-data)
- Multiple files: POST /api/task-with-files
- File paths encoded in task description for LLM visibility
- Uploaded files stored with UUID names to avoid collisions

## Testing Strategy

Run tests with `npm test`. Jest is configured in package.json. Note: No test files appear in the current repository; this is an area for growth.

## Debugging

**Enable debug mode** in .env: `DEBUG_MODE=true`
- Saves screenshot after each step to `./screenshots/{taskId}/step_{stepNum}.png`
- Check logs in `./logs/` for detailed execution traces

**Common Issues**
- "LLM not responding": LLM service not started or health check failing
- "Browser timeout": Increase BROWSER_TIMEOUT or check page load speed
- "Out of memory": Use smaller quantized models (Q4_K_M instead of Q6_K)
- "LLM suggesting repeated failed actions": Check if consecutiveFailures counter is incrementing correctly

## Performance Considerations

- Quantized models (Q4_K_M) perform well on CPU
- Temperature 0.1 is recommended for consistent task execution
- Set LLM_MAX_TOKENS to reasonable limit (4096 is good) to reduce inference time
- Screenshots at quality 80 are sufficient for LLM vision understanding
- Enable GPU in docker-compose if available (nvidia sections commented out)

## LLM Provider Switching

To use a different LLM provider:
1. Set environment variable: `LLM=OpenAIClient` or `LLM=OllamaClient`
2. Configure provider-specific env vars (OPENAI_API_KEY for OpenAI)
3. Restart server

Each client implements ILLMClient interface with generateToolCall() and healthCheck() methods.

## Adding New Tools

1. Add tool definition to AVAILABLE_TOOLS array in src/types/Tool.ts
2. Add case in Orchestrator.executeTool() (src/orchestrator/Orchestrator.ts:314)
3. Implement tool in BrowserService if it's a browser operation
4. Update PromptBuilder.buildTools() if needed to customize tool descriptions
