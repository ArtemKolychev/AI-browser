import {AVAILABLE_TOOLS} from '../types/Tool';
import {PageElement, PageState} from '../types/Browser';
import {TaskStep} from '../types/Task';
import {LLMMessage, LLMTool} from '../types/LLM';

interface BuildMessagesContext {
  failedActions?: string[];
  consecutiveFailures?: number;
  isRecoveryMode?: boolean;
  noChangeWarning?: string;
}

export class PromptBuilder {
  /**
   * Системный промпт с жесткими правилами поведения
   */
  static buildSystemPrompt(): string {
    return `You are an autonomous browser agent that interacts with web pages to complete tasks.

## CRITICAL RULES - MUST FOLLOW

### Rule 1: ONE ACTION PER RESPONSE
You can only execute ONE action at a time. Do NOT try to use parallel or multi-tool calls. If you need to do multiple things, do them in separate steps.

### Rule 2: COOKIE BANNERS & OVERLAYS (PRIORITY)
Before starting the main task, or if you feel "stuck":
1. Check for cookie consent banners, "I Agree" buttons, or privacy overlays. These often block interaction with the main form.
2. Search for buttons like "Accept", "Agree", "Allow all", "Souhlasím", "OK", "Přijmout vše".
3. **Action:** Click the "Accept" button immediately to clear the view before proceeding.

### Rule 3: FORM ERRORS & VALIDATION
If you click a "Submit", "Publish" (Zveřejnit) or "Save" button and the page does not redirect:
1. **Look for error messages:** Scan the page for red text, elements with "error" in class names, or ARIA alerts.
2. **Read the error:** If you see "Field is required", "Invalid format" or "Povinné pole", fix that specific field instead of just clicking "Submit" again.
3. **Check for aria-invalid="true":** If an input or checkbox has aria-invalid="true", it MUST be fixed (clicked or filled) before clicking Submit again.

### Rule 4: PAGE STATE & NO-CHANGE LOOPS
After a click or navigation, the page structure should change. 
- If you receive a warning "Action executed, but page did not change": **DO NOT repeat the same action.**
- Check if a modal/popup appeared or if a validation error appeared near the input field.
- **Action:** Try to scroll, wait, or find the element that is actually "on top".

### Rule 5: NEVER REPEAT FAILED ACTIONS
If an action failed or had no effect, you MUST NOT try the same action again. Use the error message to choose a DIFFERENT approach (different selector, scroll, or tool).

### Rule 6: RECOVERY STRATEGIES
If an element is not found or not clickable:
1. **Scroll** the page to reveal hidden elements.
2. **Look for menu icons** (hamburger ☰, dots ⋮) to reveal navigation.
3. **Check for modals/banners** blocking the page - close them first.
4. **Try alternative selectors** - use CSS selectors from the accessibility tree.

### Rule 7: USE SELECTORS
Always prefer CSS selectors (like [data-browser-id="5"]) over text matching for stability.

### Rule 8: COMPLETE THE TASK
When the main goal is achieved (e.g., you see a "Success" message or the listing is live), call \`task_complete\` with \`success=true\`.

## AVAILABLE TOOLS
${AVAILABLE_TOOLS.map((t) => `- **${t.name}**: ${t.description}`).join('\n')}

## RESPONSE FORMAT
Respond with EXACTLY ONE JSON tool call:
\`\`\`json
{
  "tool": "tool_name",
  "parameters": { ... },
  "reasoning": "Brief explanation of why this specific action was chosen"
}
\`\`\`
`;
  }

  private static getElementLabel(el: PageElement): string {
    return el.text || el.placeholder || el.role || el.tagName || 'unnamed';
  }

  /**
   * Формирование детального промпта пользователя с контекстом страницы
   */
  static buildUserPrompt(
    taskDescription: string,
    pageState: PageState,
    previousSteps: TaskStep[],
    context?: BuildMessagesContext,
  ): string {
    const sections: string[] = [];

    // 1. Task & Progress
    sections.push(`## TASK\n${taskDescription}`);

    if (previousSteps.length >= 3) {
      sections.push(`## ⏱️ STEPS USED: ${previousSteps.length}\nConsider if the task is already finished.`);
    }

    // 2. Warnings & Errors
    if (context?.noChangeWarning) {
      sections.push(`## ⚠️ NO PAGE CHANGE DETECTED\n${context.noChangeWarning}\nYour last action had no effect. Try a different element or approach.`);
    }

    if (context?.failedActions && context.failedActions.length > 0) {
      sections.push(`## ⛔ FAILED ACTIONS - DO NOT REPEAT\n${context.failedActions.slice(-5).map((a) => `- ${a}`).join('\n')}`);
    }

    if (context?.isRecoveryMode) {
      sections.push(`## 🚨 RECOVERY MODE - ${context.consecutiveFailures} FAILURES\nTry: 1. Scroll, 2. Open menus, 3. Wait, 4. Analyze page content.`);
    }

    // 3. History with State Analysis
    if (previousSteps.length > 0) {
      const stateSensitiveTools = ['click', 'navigate', 'scroll', 'press_key'];
      const historyLines = previousSteps.slice(-8).map((step, idx, array) => {
        const params = step.parameters ? JSON.stringify(step.parameters) : '{}';

        let status = step.error ? '❌' : '✓';
        let extraInfo = step.error ? ` Error: ${step.error}` : '';

        // Проверка изменения состояния через хеш или флаг
        const absoluteIdx = previousSteps.length - array.length + idx;
        const nextStateHash = absoluteIdx < previousSteps.length - 1
          ? previousSteps[absoluteIdx + 1].structuralHash
          : pageState.structuralHash;

        const isSameState = step.structuralHash && nextStateHash && step.structuralHash === nextStateHash;
        const manualNoChange = (step as any).pageChanged === false;

        if (!step.error && (isSameState || manualNoChange) && stateSensitiveTools.includes(step.tool)) {
          status = '⚠️';
          extraInfo = ' (no page change)';
        }

        return `${status} Step ${step.stepNumber}: ${step.tool}(${params})${extraInfo}`;
      });
      sections.push(`## PREVIOUS STEPS\n${historyLines.join('\n')}`);
    } else {
      sections.push(`## PREVIOUS STEPS\nNone yet.`);
    }

    // 4. Current Page Info
    sections.push(`## CURRENT PAGE\nURL: ${pageState.url}\nTitle: ${pageState.title}`);

    // 5. Interactive Elements Quick Reference
    if (pageState.elements && pageState.elements.length > 0) {
      const clickable = pageState.elements.filter(e =>
        ['button', 'a'].includes(e.tagName) || e.role === 'button' || e.role === 'link' || e.type === 'checkbox'
      ).slice(0, 12);

      const inputs = pageState.elements.filter(e =>
        ['input', 'textarea'].includes(e.tagName) || e.role === 'textbox'
      ).slice(0, 8);

      if (clickable.length > 0) {
        const list = clickable.map(e => `  - "${this.getElementLabel(e)}"${e.type ? ` [${e.type}]` : ''} → ${e.selector}`).join('\n');
        sections.push(`### Clickable Elements\n${list}`);
      }

      if (inputs.length > 0) {
        const list = inputs.map(e => `  - "${this.getElementLabel(e)}" → ${e.selector}`).join('\n');
        sections.push(`### Input Fields\n${list}`);
      }
    }

    // 6. Accessibility Tree
    sections.push(`## ACCESSIBILITY TREE\n${pageState.accessibilityTree || 'Not available'}`);

    // 7. Final Instruction
    sections.push(`## NEXT ACTION\nChoose ONE action. If task is complete, use task_complete.`);

    return sections.join('\n\n');
  }

  /**
   * Генерация описания инструментов для API
   */
  static buildTools(): LLMTool[] {
    return AVAILABLE_TOOLS.map((tool) => {
      const properties: Record<string, any> = {};
      const required: string[] = [];
      tool.parameters.forEach((param) => {
        properties[param.name] = {
          type: param.type === 'object' ? 'object' : param.type,
          description: param.description,
        };
        if (param.required) required.push(param.name);
      });

      // Add score hint to description if available
      let description = tool.description;
      if (tool.score !== undefined) {
        const scoreLabel =
          tool.score >= 8 ? '⭐ Preferred' :
          tool.score >= 6 ? '✓ Good' :
          tool.score >= 4 ? 'Neutral' :
          'Low priority';
        description = `${description} [${scoreLabel}]`;
      }

      return {
        type: 'function',
        function: {
          name: tool.name,
          description,
          parameters: {
            type: 'object',
            properties,
            required: required.length > 0 ? required : undefined,
          },
        },
      };
    });
  }

  /**
   * Сборка сообщений в формате диалога
   */
  static buildMessages(
    taskDescription: string,
    pageState: PageState,
    previousSteps: TaskStep[],
    context?: BuildMessagesContext,
  ): LLMMessage[] {
    const messages: LLMMessage[] = [
      {role: 'system', content: this.buildSystemPrompt()},
    ];

    // Добавляем историю как диалог (помогает LLM лучше понимать контекст прогресса)
    if (previousSteps.length > 0) {
      previousSteps.slice(-6).forEach((step) => {
        // 1. Сначала добавляем то, что агент РЕАЛЬНО ответил на прошлом шаге (его оригинальный reasoning)
        messages.push({
          role: 'assistant',
          content: JSON.stringify({
            tool: step.tool,
            parameters: step.parameters,
            reasoning: step.reasoning || `Step ${step.stepNumber}`,
          }, null, 2),
        });

        // 2. Формируем ответ от системы (результат действия)
        let resultMsg = step.error ? `❌ FAILED: ${step.error}` : `✓ Success.`;

        // 3. Если успеха не было (страница не изменилась), расширяем системный ответ подсказками
        if (!step.error && (step as any).pageChanged === false) {
          // Ищем элементы с ошибками в текущем состоянии страницы
          const invalidElements = pageState.elements?.filter(() => {
            // Note: PageElement doesn't have attributes/textContent in the current schema
            // This filter will need proper attribute detection once schema is extended
            return false;
          }) || [];

          if (invalidElements.length > 0) {
            // 2. Формируем список конкретных ошибок для модели
            const errorList = invalidElements.map(el => {
              const name = el.tagName;
              const text = el.text?.trim().substring(0, 50) || "Element";
              return `- ${name} (${text}): MARKED AS INVALID (RED BORDER)`;
            }).join('\n');

            resultMsg = `⚠️ STOP! The last action failed validation. 
                 The page did not change because these elements have errors:
                 ${errorList}
                 
                 ACTION: You must interact with these elements (e.g., check the checkbox or fix the input) before you can submit the form.`;
          } else if (step.tool === 'click') {
            resultMsg = `⚠️ WARNING: Click executed but the page state/URL did not change.
                            POSSIBLE REASONS:
                            1. A cookie banner or overlay (like "Allow") intercepted the click.
                            2. Form validation errors appeared (red text or "required" labels).
                            3. The button is disabled or requires another field.
                            
                            ACTION: Look at the screenshot for RED TEXT or POPUPS. Fix errors or close banners before clicking again.`;
          } else {
            resultMsg = `⚠️ Action had no detectable effect. Check if the element is visible or if a modal is blocking it.`;
          }
        }

        messages.push({ role: 'user', content: resultMsg });
      });
    }

    // Финальный промпт со всеми данными
    messages.push({
      role: 'user',
      content: this.buildUserPrompt(taskDescription, pageState, previousSteps, context),
    });

    return messages;
  }
}