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
    return `You are an autonomous browser agent. Execute ONE action per response.

## CORE RULES

1. **Check before filling**: If field has correct value, skip it. If wrong value, clear first.
2. **No repeats**: Never retry failed actions. Try different approach.
3. **Validation first**: Fix all validation errors before submitting forms.
4. **No-change = wrong**: If action had no effect, change strategy (scroll/wait/different selector).
5. **Element not found**: Try scroll → close overlays → use get_form_fields for selector.
6. **Complete**: Call task_complete when goal achieved and no validation errors exist.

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
   * Формирование детального промпта пользователя с контекстом страницы
   */
  static buildUserPrompt(
    taskDescription: string,
    pageState: PageState,
    previousSteps: TaskStep[],
    context?: BuildMessagesContext,
  ): string {
    const sections: string[] = [];

    // 1. Task & Progress (сокращено)
    sections.push(`## TASK\n${taskDescription}`);

    // 2. Compact Warnings (объединены)
    const warnings: string[] = [];
    if (previousSteps.length >= 3) warnings.push(`Steps: ${previousSteps.length}`);
    if (context?.noChangeWarning) warnings.push('Last action had no effect');
    if (context?.isRecoveryMode) warnings.push(`Recovery mode: ${context.consecutiveFailures} failures`);
    if (warnings.length > 0) sections.push(`⚠️ ${warnings.join(' | ')}`);

    if (context?.failedActions && context.failedActions.length > 0) {
      sections.push(`⛔ Don't repeat:\n${context.failedActions.slice(-3).map((a) => `- ${a.substring(0, 60)}`).join('\n')}`);
    }

    // 3. Compact history (only last 3 steps)
    if (previousSteps.length > 0) {
      const recentSteps = previousSteps.slice(-3);
      const historyLines = recentSteps.map(step => {
        const status = step.error ? '❌' : ((step as any).pageChanged === false ? '⚠️' : '✓');
        const tool = step.tool;
        const sel = (step.parameters as any)?.selector?.substring(0, 20) || '';
        return `${status} ${step.stepNumber}:${tool}${sel ? `(${sel})` : ''}`;
      });
      sections.push(`## HISTORY\n${historyLines.join('\n')}`);
    }

    // 4. Page & Elements (show filled fields to prevent re-filling)
    if (pageState.elements && pageState.elements.length > 0) {
      const invalidElements = pageState.elements.filter(e => (e as any).validationStatus === 'invalid').slice(0, 2);
      const filledInputs = pageState.elements.filter(e =>
        (['input', 'textarea'].includes(e.tagName) || e.role === 'textbox') && (e as any).value
      ).slice(0, 5);
      const emptyInputs = pageState.elements.filter(e =>
        (['input', 'textarea'].includes(e.tagName) || e.role === 'textbox') && !(e as any).value
      ).slice(0, 3);

      if (invalidElements.length > 0) {
        const list = invalidElements.map(e => `${this.getElementLabel(e)} [${e.selector}]`).join(', ');
        sections.push(`⚠️ ERRORS: ${list}`);
      }

      if (filledInputs.length > 0) {
        const list = filledInputs.map(e => {
          const val = (e as any).value.substring(0, 30);
          return `${this.getElementLabel(e)}="${val}" [${e.selector}]`;
        }).join('\n');
        sections.push(`✓ Filled:\n${list}`);
      }

      if (emptyInputs.length > 0) {
        const list = emptyInputs.map(e => `${this.getElementLabel(e)} [${e.selector}]`).join(', ');
        sections.push(`Empty: ${list}`);
      }
    }

    // 5. Accessibility Tree (сокращенно - только первые 1500 символов если длинное)
    const tree = pageState.accessibilityTree || 'Not available';
    const truncatedTree = tree.length > 1500 ? tree.substring(0, 1500) + '\n... [truncated]' : tree;
    sections.push(`## PAGE\n${truncatedTree}`);

    // 6. Critical reminder about filled fields
    const filledCount = pageState.elements?.filter(e =>
      (['input', 'textarea'].includes(e.tagName) || e.role === 'textbox') && (e as any).value
    ).length || 0;

    if (filledCount > 0) {
      sections.push(`⚠️ ${filledCount} field(s) already filled. DO NOT re-fill them. Focus on empty fields or next action.`);
    }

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

    // Отправляем только последние 2-3 шага в диалоговом формате (было 4)
    const recentStepsCount = 2;
    const dialogSteps = previousSteps.slice(-recentStepsCount);

    if (dialogSteps.length > 0) {
      dialogSteps.forEach((step) => {
        // Сокращенный формат assistant response (без JSON форматирования)
        const params = JSON.stringify(step.parameters);
        messages.push({
          role: 'assistant',
          content: `{"tool":"${step.tool}","parameters":${params},"reasoning":"${step.reasoning || 'Step ' + step.stepNumber}"}`,
        });

        // 2. Формируем ответ от системы (результат действия)
        let resultMsg = step.error ? `❌ ${step.error.substring(0, 80)}` : `✓`;

        // 3. Если успеха не было (страница не изменилась), расширяем системный ответ подсказками
        if (!step.error && (step as any).pageChanged === false) {
          // Ищем элементы с ошибками валидации в текущем состоянии страницы
          const invalidElements = pageState.elements?.filter(e => (e as any).validationStatus === 'invalid') || [];

          if (invalidElements.length > 0) {
            // Сокращенный список ошибок - только самое важное
            const errorList = invalidElements.slice(0, 3).map(el => {
              const label = el.text || el.placeholder || el.tagName;
              const err = (el as any).errorMessage ? `"${(el as any).errorMessage.substring(0, 50)}"` : 'invalid';
              return `- ${label}: ${err} [${el.selector}]`;
            }).join('\n');
            const more = invalidElements.length > 3 ? `\n... +${invalidElements.length - 3} more errors` : '';

            resultMsg = `⚠️ Form validation failed. Fix these fields:\n${errorList}${more}`;
          } else if (step.tool === 'click' && (step as any).parameters?.selector?.includes('submit') || (step as any).parameters?.text?.toLowerCase().includes('submit')) {
            resultMsg = `⚠️ Submit failed. Check for validation errors or overlays blocking the form.`;
          } else if (step.tool === 'click') {
            resultMsg = `⚠️ Click had no effect. Check for overlays/modals or try scrolling.`;
          } else if (step.tool === 'fill_input' && !step.pageChanged) {
            // Проверяем - может быть, поле уже было заполнено до этого
            const filledElement = pageState.elements?.find(e =>
              (e as any).value === (step.parameters as any).value ||
              e.selector === (step.parameters as any).selector
            );
            const alreadyFilled = filledElement && (filledElement as any).value;

            if (alreadyFilled) {
              resultMsg = `⚠️ Field "${this.getElementLabel(filledElement)}" already has value "${(filledElement as any).value}". Skip to next action.`;
            } else {
              resultMsg = `⚠️ Fill had no visible effect (normal for password). Press Enter or click Submit.`;
            }
          } else {
            resultMsg = `⚠️ No effect. Check visibility or scroll.`;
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