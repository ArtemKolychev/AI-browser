import { AVAILABLE_TOOLS } from '../types/Tool';
import { PageState, PageElement } from '../types/Browser';
import { TaskStep } from '../types/Task';
import { LLMMessage, LLMTool } from '../types/LLM';

interface BuildMessagesContext {
  failedActions?: string[];
  consecutiveFailures?: number;
  isRecoveryMode?: boolean;
}

export class PromptBuilder {
  // System prompt - IMPROVED with strong anti-repetition rules
  static buildSystemPrompt(): string {
    return `You are an autonomous browser agent that interacts with web pages to complete tasks.

## CRITICAL RULES - MUST FOLLOW

### Rule 1: ONE ACTION PER RESPONSE
You can only execute ONE action at a time. Do NOT try to use parallel or multi-tool calls.
If you need to do multiple things (like click two checkboxes), do them in separate steps.

### Rule 2: NEVER REPEAT FAILED ACTIONS
If an action failed in a previous step, you MUST NOT try the same action again.
Each error tells you what went wrong - use this to choose a DIFFERENT approach.
If you click an element and the Accessibility Tree does not change, the click was likely intercepted or ignored. Do not repeat the same click. Try to scroll, wait, or find the element that is actually 'on top' (like a cookie banner).

### Rule 3: ELEMENT NOT FOUND - RECOVERY STRATEGIES
If an element is not found or not clickable:
1. **Scroll** the page to reveal hidden elements
2. **Look for menu icons** (hamburger ☰, dots ⋮) that might reveal navigation
3. **Check for cookie banners/modals** blocking the page - close them first
4. **Try alternative selectors** - use CSS selectors from accessibility tree
5. **Wait for page load** - use the wait tool if elements might still be loading

### Rule 4: USE SELECTORS
Always prefer CSS selectors (like [data-browser-id="5"]) over text matching.
Selectors are more reliable and precise.

### Rule 5: COMPLETE THE TASK
When you have successfully completed all required actions (form filled, buttons clicked, etc.), 
call task_complete with success=true. Don't leave the task hanging.

## AVAILABLE TOOLS
${AVAILABLE_TOOLS.map((t) => `- **${t.name}**: ${t.description}`).join('\n')}

## TOOL USAGE

1. **click** - For buttons, links, checkboxes, radio buttons
   - Use "selector" parameter (preferred)
   - Use "text" only when selector unavailable

2. **fill_input** - For text input fields
   - REQUIRES selector AND value parameters

3. **fill_by_label** - When input has visible label/placeholder
   - REQUIRES label AND value parameters

4. **scroll** - To reveal off-screen elements
   - direction: "up" or "down"

5. **wait** - After actions that trigger loading
   - type: "time" (value in ms) or "selector" (CSS selector)

6. **task_complete** - IMPORTANT: Call this when done!
   - success: true if task completed, false if stuck
   - message: brief explanation

## RESPONSE FORMAT

Respond with EXACTLY ONE tool call:

\`\`\`json
{
  "tool": "tool_name",
  "parameters": { ... },
  "reasoning": "Why this specific action"
}
\`\`\`

DO NOT use multi_tool_use, parallel tools, or multiple actions. ONE action only.
`;
  }

  // Helper to get element label from PageElement
  private static getElementLabel(el: PageElement): string {
    return el.text || el.placeholder || el.role || el.tagName || 'unnamed';
  }

  // Build user prompt with full error context
  static buildUserPrompt(
    taskDescription: string,
    pageState: PageState,
    previousSteps: TaskStep[],
    context?: BuildMessagesContext,
  ): string {
    const sections: string[] = [];

    // Task section
    sections.push(`## TASK\n${taskDescription}`);

    // Steps remaining warning
    const stepsUsed = previousSteps.length;
    if (stepsUsed >= 3) {
      sections.push(`## ⏱️ STEPS USED: ${stepsUsed}
Consider if you're close to completing the task. If the main goal is achieved, use task_complete.`);
    }

    // Failed actions warning
    if (context?.failedActions && context.failedActions.length > 0) {
      sections.push(`## ⛔ FAILED ACTIONS - DO NOT REPEAT
${context.failedActions.map((a) => `- ${a}`).join('\n')}`);
    }

    // Recovery mode warning
    if (context?.isRecoveryMode) {
      sections.push(`## 🚨 RECOVERY MODE - ${context.consecutiveFailures} CONSECUTIVE FAILURES
Try a completely different approach:
1. scroll to reveal elements
2. click menu/hamburger icons
3. wait for page to load
4. use get_page_content to analyze the page`);
    }

    // Previous steps history
    if (previousSteps.length > 0) {
      const stateSensitiveTools = ['click', 'navigate', 'scroll', 'press_key'];

      const historyLines = previousSteps.slice(-8).map((step, idx, array) => {
        const params = step.parameters ? JSON.stringify(step.parameters) : '{}';
        const status = step.error ? '❌' : '✓';
        const errorInfo = step.error ? ` Error: ${step.error}` : '';

        // Определение индекса следующего шага для сравнения хешей
        const absoluteIdx = previousSteps.length - array.length + idx;
        const nextStateHash =
          absoluteIdx < previousSteps.length - 1
            ? previousSteps[absoluteIdx + 1].structuralHash
            : pageState.structuralHash;

        let loopWarning = '';

        // Проверяем изменение состояния для всех инструментов, кроме ввода текста

        if (!step.error && step.structuralHash && nextStateHash) {
          if (stateSensitiveTools.includes(step.tool)) {
            if (step.structuralHash === nextStateHash) {
              // Дифференцированные предупреждения в зависимости от инструмента
              if (step.tool === 'click') {
                loopWarning =
                  ' ⚠️ State Warning: Click successful but page structure did not change. The element might be unresponsive or covered by an invisible layer. TRY A DIFFERENT SELECTOR OR SCROLL.';
              } else if (step.tool === 'scroll') {
                loopWarning =
                  ' ⚠️ State Warning: Scroll performed but no movement. You have reached the edge of the page.';
              } else {
                loopWarning =
                  ' ⚠️ State Warning: Action performed but page state is identical. Verify if this step was necessary.';
              }
            }
          }
        }

        return `${status} Step ${step.stepNumber}: ${step.tool}(${params})${errorInfo}${loopWarning}`;
      });

      sections.push(`## PREVIOUS STEPS\n${historyLines.join('\n')}`);

      // Проверка на серию неудач (ошибки или зацикливание)
      const recentSteps = previousSteps.slice(-3);
      const isStuck =
        recentSteps.length >= 2 &&
        recentSteps.every((s, i, arr) => {
          // Считаем шагом "застревания" либо явную ошибку, либо отсутствие смены хеша
          const nextHash = arr[i + 1]?.structuralHash || pageState.structuralHash;
          return s.error || (s.structuralHash === nextHash && stateSensitiveTools.includes(s.tool));
        });

      if (isStuck) {
        sections.push(
          `⚠️ ATTENTION: You seem to be stuck. The last ${recentSteps.length} steps did not change the page state. Try scrolling, waiting, or interacting with a different element.`,
        );
      }
    } else {
      sections.push(`## PREVIOUS STEPS\nNone yet.`);
    }

    // Current page
    sections.push(`## CURRENT PAGE
URL: ${pageState.url}
Title: ${pageState.title}`);

    // Quick reference
    if (pageState.elements && pageState.elements.length > 0) {
      const clickable = pageState.elements
        .filter(
          (e) =>
            ['button', 'a'].includes(e.tagName) ||
            e.role === 'button' ||
            e.role === 'link' ||
            e.role === 'checkbox' ||
            e.type === 'checkbox' ||
            e.type === 'submit',
        )
        .slice(0, 10);

      const inputs = pageState.elements
        .filter((e) => ['input', 'textarea'].includes(e.tagName) || e.role === 'textbox')
        .slice(0, 8);

      if (clickable.length > 0) {
        const list = clickable
          .map((e) => {
            const label = this.getElementLabel(e);
            const typeInfo = e.type ? ` [${e.type}]` : '';
            return `  - "${label}"${typeInfo} → ${e.selector}`;
          })
          .join('\n');
        sections.push(`### Clickable Elements\n${list}`);
      }

      if (inputs.length > 0) {
        const list = inputs
          .map((e) => {
            const label = this.getElementLabel(e);
            return `  - "${label}" → ${e.selector}`;
          })
          .join('\n');
        sections.push(`### Input Fields\n${list}`);
      }
    }

    // Accessibility tree
    sections.push(`## ACCESSIBILITY TREE\n${pageState.accessibilityTree || 'Not available'}`);

    // Final instruction
    sections.push(`## NEXT ACTION
Choose ONE action. If task is complete, use task_complete with success=true.`);

    return sections.join('\n\n');
  }

  static buildTools(): LLMTool[] {
    return AVAILABLE_TOOLS.map((tool) => {
      const properties: Record<string, any> = {};
      const required: string[] = [];

      tool.parameters.forEach((param) => {
        properties[param.name] = {
          type: param.type === 'object' ? 'object' : param.type,
          description: param.description,
        };
        if (param.required) {
          required.push(param.name);
        }
      });

      return {
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: {
            type: 'object',
            properties,
            required: required.length > 0 ? required : undefined,
          },
        },
      };
    });
  }

  // Build messages - conversation style for better context
  static buildMessages(
    taskDescription: string,
    pageState: PageState,
    previousSteps: TaskStep[],
    context?: BuildMessagesContext,
  ): LLMMessage[] {
    const messages: LLMMessage[] = [
      {
        role: 'system',
        content: this.buildSystemPrompt(),
      },
    ];

    // Add step history as conversation (helps LLM track progress)
    if (previousSteps.length > 0 && previousSteps.length <= 8) {
      for (const step of previousSteps) {
        messages.push({
          role: 'assistant',
          content: JSON.stringify(
            {
              tool: step.tool,
              parameters: step.parameters,
              reasoning: step.reasoning || `Execute ${step.tool}`,
            },
            null,
            2,
          ),
        });

        const resultContent = step.error
          ? `❌ FAILED: ${step.error}\nTry a different approach.`
          : `✓ Success. Continue with the task.`;

        messages.push({
          role: 'user',
          content: resultContent,
        });
      }
    }

    // Final prompt
    messages.push({
      role: 'user',
      content: this.buildUserPrompt(taskDescription, pageState, previousSteps, context),
    });

    return messages;
  }
}
