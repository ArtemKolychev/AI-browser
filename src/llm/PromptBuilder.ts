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

### Rule 1: HANDLING "NO CHANGE" DETECTED
If your previous action resulted in "No detectable changes":
1. **Do NOT repeat the exact same action.** 2. **Input Fields:** If you filled an input and saw no change, the value might have been accepted internally. Try to:
   - Press 'Enter' using the press_key tool.
   - Click the next field or the submit button.
   - Click the input field first, then try to fill it again.
3. **Password Fields:** Typing in password fields often triggers no DOM changes for security. If you filled a password, assume it worked and move to the next step (e.g., clicking 'Login').

### Rule 2: INTERACTION STRATEGY
1. **Focus First:** If a simple 'fill_input' fails or produces no change, use 'click' on the element first to ensure it has focus, then fill.
2. **Verification:** Do not get stuck in a loop filling the same field. If you've tried twice, try to submit the form anyway or check for error messages that might be visible only to the eye (on the screenshot) but not in the DOM tree.

### Rule 2.1: BEFORE FILLING AN INPUT
CRITICAL: Before using fill_input, check the field's current value:
1. If field already contains the value you want to enter (check via value attribute in the accessibility tree): DO NOT fill it again. Move to the next action.
2. If field is filled with WRONG value: Clear it first or click the field and use Ctrl+A then delete before filling new value.
3. If field is empty: Fill it normally.
This prevents infinite loops of filling the same field multiple times.

### Rule 3: ONE ACTION PER RESPONSE
Execute only ONE action at a time. No parallel tool calls.
**CRITICAL:** Before submitting ANY form, check the accessibility tree for **VALIDATION ERRORS** section.
If validation errors are present:
1. **READ THE ERRORS:** Each error shows the field name, validation issue, and error message.
2. **FIX THE FIELD:** Click on the field with the error and fix it:
   - For "required" errors: Fill in the field with appropriate data
   - For "invalid format" errors (phone, email, etc.): Enter data in the correct format
   - For "aria-invalid=true" or "red border": These are definite errors that must be fixed
   - For checkboxes that require checking: Click to check them
3. **After fixing:** Wait 500ms for validation to update, then check the tree again
4. **Never click Submit if there are validation errors** - the page will reject it and you'll waste a step.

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

### Rule 6.1: HANDLING ELEMENT NOT FOUND ERRORS
If a tool returns "Element not found" error:
1. First Action (Auto-retry): Wait 2 seconds - the page might be loading
2. Second Action: Scroll the page (scroll down or scroll up) to reveal the element
3. Third Action: Check if a modal, overlay, or cookie banner is blocking it - look for Close, Accept, Dismiss buttons and click them
4. Fourth Action: Use get_element_content or get_form_fields to find the exact selector for the element you need
5. DO NOT repeat the exact same selector - use the new selector found in step 4

### Rule 7: USE SELECTORS & DYNAMIC IDs
1. Always prefer CSS selectors for stability (e.g., data-browser-id selectors).
2. **However, if data-browser-id changes between requests**, do NOT rely on it alone:
   - Use get_form_fields to get the current, updated selector
   - Use text content or aria-label as fallback (using attribute selectors)
   - Use placeholder attribute for input lookup
   - Use input type (email, password, etc.)
3. **If selector stops working**, always call get_form_fields or get_element_content to discover the new selector

### Rule 8: COMPLETE THE TASK
1. When the main goal is achieved (e.g., you see a "Success" message or the listing is live), call \`task_complete\` with \`success=true\`.
2. NEVER finish the task if you see any red borders or elements with aria-invalid='true'. Even if you filled all fields, a red border means the website rejected your input.

`;
  }
// ## AVAILABLE TOOLS
//   ${AVAILABLE_TOOLS.map((t) => `- **${t.name}**: ${t.description}`).join('\n')}
//
// ## RESPONSE FORMAT
// Respond with EXACTLY ONE JSON tool call:
// \`\`\`json
// {
//   "tool": "tool_name",
//   "parameters": { ... },
//   "reasoning": "Brief explanation of why this specific action was chosen"
// }
// \`\`\`
  private static getElementLabel(el: PageElement): string {
    return el.text || el.placeholder || el.role || el.tagName || 'unnamed';
  }

  /**
   * Сжатое представление старых шагов (более 3 шагов назад)
   * Формат: "✓ Step N: action_name → result"
   */
  private static formatCompactStep(step: TaskStep): string {
    const status = step.error ? '❌' : '✓';
    const actionName = step.tool;
    const result = step.error ? `error: ${step.error.substring(0, 40)}` : 'success';
    return `${status} Step ${step.stepNumber}: ${actionName} → ${result}`;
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

    // 3. History with optimized token usage
    // Send only last 6 steps, with old ones (>4) in compact format
    if (previousSteps.length > 0) {
      const stateSensitiveTools = ['click', 'navigate', 'scroll', 'press_key'];
      const recentStepsCount = 4;
      const historyLines: string[] = [];

      // Compact format for older steps (token optimization)
      if (previousSteps.length > recentStepsCount) {
        const oldSteps = previousSteps.slice(0, -recentStepsCount);
        const compactSummary = oldSteps.map(step =>
          this.formatCompactStep(step)
        ).join('\n');
        historyLines.push(`[Earlier ${oldSteps.length} steps - compact view]`);
        historyLines.push(compactSummary);
        historyLines.push(''); // Separator
      }

      // Detailed format for recent steps
      const recentSteps = previousSteps.slice(-recentStepsCount);
      const detailLines = recentSteps.map((step, idx, array) => {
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
      historyLines.push(...detailLines);

      sections.push(`## PREVIOUS STEPS\n${historyLines.join('\n')}`);
    } else {
      sections.push(`## PREVIOUS STEPS\nNone yet.`);
    }

    // 4. Current Page Info
    sections.push(`## CURRENT PAGE\nURL: ${pageState.url}\nTitle: ${pageState.title}`);

    // 5. Interactive Elements Quick Reference (token-optimized)
    if (pageState.elements && pageState.elements.length > 0) {
      // Separate elements by validation status
      const invalidElements = pageState.elements.filter(e => (e as any).validationStatus === 'invalid');
      const clickable = pageState.elements.filter(e =>
        ['button', 'a'].includes(e.tagName) || e.role === 'button' || e.role === 'link' || e.type === 'checkbox'
      ).slice(0, 6); // Reduced from 12 to 6 for token optimization

      const inputs = pageState.elements.filter(e =>
        ['input', 'textarea'].includes(e.tagName) || e.role === 'textbox'
      ).slice(0, 5); // Reduced from 8 to 5 for token optimization

      // Show validation errors FIRST - these need immediate attention
      if (invalidElements.length > 0) {
        const errorList = invalidElements.map(e => {
          const label = this.getElementLabel(e);
          const parts = [`"${label}"`];
          if ((e as any).ariaInvalid) parts.push('aria-invalid=true');
          if ((e as any).hasRedBorder) parts.push('red border');
          if ((e as any).errorMessage) parts.push(`error: "${(e as any).errorMessage}"`);
          return `  - ${parts.join(', ')} → ${e.selector}`;
        }).join('\n');
        sections.push(`### ⚠️ VALIDATION ERRORS (FIX THESE FIRST)\n${errorList}`);
      }

      if (clickable.length > 0) {
        const list = clickable.map(e => `  - "${this.getElementLabel(e)}"${e.type ? ` [${e.type}]` : ''} → ${e.selector}`).join('\n');
        sections.push(`### Clickable Elements\n${list}`);
      }

      if (inputs.length > 0) {
        const list = inputs.map(e => {
          const value = (e as any).value;
          const filled = value ? ` (filled: "${value}")` : ' (empty)';
          return `  - "${this.getElementLabel(e)}"${filled} → ${e.selector}`;
        }).join('\n');
        sections.push(`### Input Fields\n${list}`);
      }
    }

    // 6. Accessibility Tree
    sections.push(`## ACCESSIBILITY TREE\n${pageState.accessibilityTree || 'Not available'}`);

    // 7. Final Instruction
    sections.push(`## NEXT ACTION
BEFORE filling any input field, check the "Input Fields" section above to see if it's already filled with the correct value.
If the field is already filled (filled: "..."), DO NOT fill it again - move to the next action.

Choose ONE action. If task is complete, use task_complete.`);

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
   * Оптимизация: отправляем полный диалог только для последних 4 шагов,
   * старые шаги упоминаются в компактном формате в основном промпте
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

    // Оптимизация: отправляем только последние 4 шага в диалоговом формате
    // Старые шаги будут отправлены в компактном формате в buildUserPrompt
    const recentStepsCount = 4;
    const dialogSteps = previousSteps.slice(-recentStepsCount);

    if (dialogSteps.length > 0) {
      dialogSteps.forEach((step) => {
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
          // Ищем элементы с ошибками валидации в текущем состоянии страницы
          const invalidElements = pageState.elements?.filter(e => (e as any).validationStatus === 'invalid') || [];

          if (invalidElements.length > 0) {
            // Формируем детальный список конкретных ошибок для модели
            const errorList = invalidElements.map(el => {
              const label = el.text || el.placeholder || el.tagName;
              const value = (el as any).value;
              const parts = [`"${label}"`];
              if (value) parts.push(`value: "${value}"`);
              if ((el as any).ariaInvalid) parts.push('aria-invalid');
              if ((el as any).hasRedBorder) parts.push('red border');
              if ((el as any).errorMessage) parts.push(`msg: "${(el as any).errorMessage}"`);
              return `- ${parts.join(', ')} [${el.selector}]`;
            }).join('\n');

            resultMsg = `⚠️ STOP! Form validation failed.
The page did not change because these REQUIRED FIELDS have errors:
${errorList}

🚨 ANALYSIS: The field has a value entered ("${invalidElements[0].text || (invalidElements[0] as any).value || 'unknown'}"), but the validation is REJECTING it.

ACTION: The field value you entered is WRONG or INCOMPLETE. Choose ONE strategy:
1. **Check the error message** - it tells you what format is expected
2. **Clear the field** - use Ctrl+A then press Delete, then try a different value
3. **Use a different selector** - the field ID might have changed
4. **Scroll down** - more instructions might be visible below
NEVER fill the same field with the same value again - it will be rejected again!`;
          } else if (step.tool === 'click' && (step as any).parameters?.selector?.includes('submit') || (step as any).parameters?.text?.toLowerCase().includes('submit')) {
            resultMsg = `⚠️ WARNING: Submit/Publish click executed but the page state did not change.
LIKELY CAUSES:
1. **Form has validation errors** - Check the accessibility tree for ⚠️ VALIDATION ERRORS section
2. A cookie banner or overlay (like "Allow" or "Accept") intercepted the click
3. A field requires data in a specific format (phone number, email, etc.)

ACTION: Look at the "VALIDATION ERRORS" section in the accessibility tree above. Fix any marked fields before clicking Submit again.`;
          } else if (step.tool === 'click') {
            resultMsg = `⚠️ WARNING: Click executed but the page state/URL did not change.
POSSIBLE REASONS:
1. A cookie banner or overlay blocked the interaction
2. Form validation errors appeared - check the accessibility tree
3. The button is disabled or requires another field to be filled
4. An error dialog appeared that needs to be closed

ACTION: Review the accessibility tree. If validation errors are shown, fix them. Otherwise, try scrolling or closing any overlays.`;
          } else if (step.tool === 'fill_input' && !step.pageChanged) {
            // Проверяем - может быть, поле уже было заполнено до этого
            const filledElement = pageState.elements?.find(e =>
              (e as any).value === (step.parameters as any).value ||
              e.selector === (step.parameters as any).selector
            );
            const alreadyFilled = filledElement && (filledElement as any).value;

            if (alreadyFilled) {
              resultMsg = `⚠️ STOP! The field "${this.getElementLabel(filledElement)}" is ALREADY filled with the value you just entered:
  Current value: "${(filledElement as any).value}"

  DO NOT fill this field again! It's already correct. Move to the next field or action instead.`;
            } else {
              resultMsg = `⚠️ Action "fill_input" executed, but no DOM changes were detected.
  Note: The text might have been entered correctly without changing the page structure (common for login/password fields).
  ACTION: Do not repeat this fill action. Try to click 'Enter', click the Submit button, or move to the next field.`;
            }
          } else {
            resultMsg = `⚠️ Action had no detectable effect. Check if the element is visible or if a modal is blocking it.`;
          }
        }

        messages.push({ role: 'user', content: resultMsg });
      });
    }

    // Финальный промпт со всеми данными (включает компактную историю старых шагов)
    messages.push({
      role: 'user',
      content: this.buildUserPrompt(taskDescription, pageState, previousSteps, context),
    });

    return messages;
  }
}