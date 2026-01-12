import {PageState} from '../types/Browser';
import crypto from 'crypto';

export interface PageSnapshot {
  url: string;
  title: string;
  structuralHash: string;
  elementCount: number;
  visibleText: string;
  timestamp: number;
}

export interface PageChangeResult {
  changed: boolean;
  changeType: 'none' | 'url' | 'content' | 'minor' | 'major';
  details: string;
}

export class PageChangeDetector {

  /**
   * Создаёт snapshot текущего состояния страницы
   */
  static createSnapshot(pageState: PageState): PageSnapshot {
    const structuralHash = this.computeStructuralHash(pageState);
    const visibleText = this.extractVisibleText(pageState);

    return {
      url: pageState.url,
      title: pageState.title,
      structuralHash,
      elementCount: pageState.elements?.length || 0,
      visibleText: visibleText.slice(0, 1000), // Первые 1000 символов
      timestamp: Date.now(),
    };
  }

  /**
   * Сравнивает два snapshot и определяет тип изменения
   */
  static compareSnapshots(before: PageSnapshot, after: PageSnapshot): PageChangeResult {
    // 1. URL изменился — явное изменение
    if (before.url !== after.url) {
      return {
        changed: true,
        changeType: 'url',
        details: `URL changed from ${before.url} to ${after.url}`,
      };
    }

    // 2. Структурный хэш изменился — контент изменился
    if (before.structuralHash !== after.structuralHash) {
      const elementDiff = after.elementCount - before.elementCount;

      // Много элементов добавилось/убавилось — major change
      if (Math.abs(elementDiff) > 5) {
        return {
          changed: true,
          changeType: 'major',
          details: `Major content change: ${elementDiff > 0 ? '+' : ''}${elementDiff} elements`,
        };
      }

      return {
        changed: true,
        changeType: 'content',
        details: `Content changed (elements: ${before.elementCount} -> ${after.elementCount})`,
      };
    }

    // 3. Текст изменился но структура та же — minor change
    if (before.visibleText !== after.visibleText) {
      return {
        changed: true,
        changeType: 'minor',
        details: 'Text content changed',
      };
    }

    // 4. Ничего не изменилось
    return {
      changed: false,
      changeType: 'none',
      details: 'No detectable changes',
    };
  }

  /**
   * Вычисляет хэш структуры страницы на основе accessibility tree
   */
  private static computeStructuralHash(pageState: PageState): string {
    // Используем accessibility tree как основу для хэша
    const content = pageState.accessibilityTree || '';

    // Также учитываем количество и типы элементов
    const elementSignature = pageState.elements
      ?.map(e => `${e.tagName}:${e.role || ''}:${e.type || ''}`)
      .sort()
      .join('|') || '';

    const combined = `${pageState.url}|${content}|${elementSignature}`;

    return crypto.createHash('md5').update(combined).digest('hex').slice(0, 16);
  }

  /**
   * Извлекает видимый текст для сравнения
   */
  private static extractVisibleText(pageState: PageState): string {
    if (!pageState.elements) return '';

    return pageState.elements
      .filter(e => e.text && e.text.length > 0)
      .map(e => e.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}

/**
 * Типы действий и ожидаемые изменения страницы
 */
export const EXPECTED_PAGE_CHANGES: Record<string, {
  expectChange: boolean;
  waitAfter: number;
  description: string;
}> = {
  'navigate': {
    expectChange: true,
    waitAfter: 1500,
    description: 'Navigation should change URL',
  },
  'click': {
    expectChange: true, // Клик обычно что-то меняет
    waitAfter: 1000,
    description: 'Click may trigger navigation, modal, or form change',
  },
  'fill_input': {
    expectChange: false, // Заполнение поля не меняет структуру
    waitAfter: 300,
    description: 'Input fill changes field value only',
  },
  'fill_by_label': {
    expectChange: false,
    waitAfter: 300,
    description: 'Input fill changes field value only',
  },
  'upload_file': {
    expectChange: true, // Может показать имя файла
    waitAfter: 500,
    description: 'File upload may show filename',
  },
  'scroll': {
    expectChange: true, // Могут появиться новые элементы
    waitAfter: 500,
    description: 'Scroll may reveal new elements',
  },
  'press_key': {
    expectChange: true, // Enter может submit форму
    waitAfter: 800,
    description: 'Key press may trigger form submit',
  },
  'wait': {
    expectChange: false,
    waitAfter: 0,
    description: 'Wait is passive',
  },
  'get_screenshot': {
    expectChange: false,
    waitAfter: 0,
    description: 'Screenshot is passive',
  },
  'get_page_content': {
    expectChange: false,
    waitAfter: 0,
    description: 'Get content is passive',
  },
  'task_complete': {
    expectChange: false,
    waitAfter: 0,
    description: 'Task complete is terminal',
  },
};