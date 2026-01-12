import {Browser, BrowserContext, chromium, Page} from 'playwright';
import {BrowserConfig, PageElement, PageState} from '../types/Browser';
import {ToolResult} from '../types/Tool';
import {logger} from '../logger';
import {config} from '../config';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as crypto from 'crypto';

export class BrowserService {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private config: BrowserConfig;
  private screenshotCounter: number = 0;
  private taskId: string = 'unknown';

  constructor(browserConfig?: Partial<BrowserConfig>) {
    this.config = {
      headless: browserConfig?.headless ?? config.browser.headless,
      slowMo: browserConfig?.slowMo ?? config.browser.slowMo,
      timeout: browserConfig?.timeout ?? config.browser.timeout,
    };
  }

  async initialize(): Promise<void> {
    logger.info('Initializing browser service');
    this.browser = await chromium.launch({
      headless: this.config.headless,
      slowMo: this.config.slowMo,
    });

    this.context = await this.browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    });

    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(this.config.timeout);
    logger.info('Browser service initialized');
  }

  async close(): Promise<void> {
    logger.info('Closing browser service');
    await this.page?.close();
    await this.context?.close();
    await this.browser?.close();
    this.page = null;
    this.context = null;
    this.browser = null;
  }

  private ensureInitialized(): void {
    if (!this.page) {
      throw new Error('Browser not initialized. Call initialize() first.');
    }
  }

  setTaskId(taskId: string): void {
    this.taskId = taskId;
    this.screenshotCounter = 0;
  }

  private async captureScreenshot(actionName: string): Promise<void> {
    try {
      this.screenshotCounter++;
      const filename = `${this.taskId}_${this.screenshotCounter.toString().padStart(3, '0')}_${actionName}.png`;
      const filepath = path.join(config.storage.screenshotsDir, filename);
      await fs.mkdir(config.storage.screenshotsDir, { recursive: true });
      await this.page!.screenshot({ path: filepath, fullPage: false });
      logger.info(`Screenshot saved: ${filename}`);
    } catch (error) {
      logger.warn(`Failed to capture screenshot for ${actionName}:`, { error });
    }
  }

  // Navigation
  async navigate(url: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Starting navigation to: ${url}`);

      const startTime = Date.now();
      const urlObj = new URL(url);
      const hostname = urlObj.hostname;

      const response = await this.page!.goto(url, { waitUntil: 'networkidle' });
      const navigationDuration = Date.now() - startTime;

      const statusCode = response?.status();
      const finalUrl = this.page!.url();

      logger.info(`Navigation succeeded`, {
        targetUrl: url,
        finalUrl,
        hostname,
        statusCode,
        duration: navigationDuration,
      });

      // Wait a bit for any JS to render
      await this.randomDelay();
      await this.captureScreenshot(`navigate_${hostname}`);

      return { success: true, data: { url: finalUrl } };
    } catch (error) {
      logger.error('Navigation operation failed', {
        url,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // IMPROVED Click - with smart element finding and multiple strategies
  async click(selector?: string, text?: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      // Capture before screenshot
      const actionDesc = selector
        ? `before_click_${selector.slice(0, 20)}`
        : `before_click_${text?.slice(0, 20)}`;
      await this.captureScreenshot(actionDesc);

      let result: ToolResult;
      if (selector) {
        result = await this.clickBySelector(selector);
      } else if (text) {
        result = await this.clickByText(text);
      } else {
        return { success: false, error: 'Either selector or text must be provided' };
      }

      // Capture after screenshot if action was successful
      if (result.success) {
        const afterDesc = selector
          ? `after_click_${selector.slice(0, 20)}`
          : `after_click_${text?.slice(0, 20)}`;
        await this.captureScreenshot(afterDesc);
      }

      return result;
    } catch (error) {
      logger.error('Click failed', { error, selector, text });
      return { success: false, error: (error as Error).message };
    }
  }

  // Click by CSS selector with multiple strategies
  private async clickBySelector(selector: string): Promise<ToolResult> {
    logger.debug(`Starting click operation for selector: ${selector}`);

    // Strategy 1: Direct click
    try {
      const elementInfo = await this.getElementInfo(selector);
      logger.debug(`Strategy 1: Direct click - element found: ${elementInfo.found}`, { selector, elementInfo });

      if (elementInfo.found) {
        await this.page!.click(selector, { timeout: 5000 });
        logger.info(`Direct click succeeded for selector: ${selector}`, {
          selector,
          element: elementInfo.html,
          tagName: elementInfo.tagName,
          classList: elementInfo.classList,
          id: elementInfo.id,
        });
        await this.randomDelay();
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Direct click failed for selector: ${selector}`, { error: (e as Error).message });
    }

    // Strategy 2: Scroll into view + click
    try {
      const element = await this.page!.$(selector);
      if (element) {
        const elementInfo = await this.getElementInfo(selector);
        logger.debug(`Strategy 2: Scroll + click`, { selector, elementInfo });

        await element.scrollIntoViewIfNeeded();
        await this.randomDelay();
        await element.click({ timeout: 3000 });
        logger.info(`Scroll + click succeeded for selector: ${selector}`, { selector, ...elementInfo });
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Scroll + click failed`, { error: (e as Error).message });
    }

    // Strategy 3: Force click (bypasses actionability checks)
    try {
      logger.debug(`Strategy 3: Force click`, { selector });
      const elementInfo = await this.getElementInfo(selector);

      await this.page!.click(selector, { force: true, timeout: 5000 });
      logger.info(`Force click succeeded for selector: ${selector}`, { selector, ...elementInfo });
      return { success: true };
    } catch (e) {
      logger.debug(`Force click failed`, { error: (e as Error).message });
    }

    // Strategy 4: JavaScript click
    try {
      logger.debug(`Strategy 4: JavaScript click`, { selector });
      const elementInfo = await this.getElementInfo(selector);

      const clicked = await this.page!.evaluate((sel) => {
        const el = document.querySelector(sel) as HTMLElement;
        if (el) {
          el.click();
          return true;
        }
        return false;
      }, selector);

      if (clicked) {
        logger.info(`JS click succeeded for selector: ${selector}`, { selector, ...elementInfo });
        await this.randomDelay();
        return { success: true };
      }
    } catch (e) {
      logger.debug(`JS click failed`, { error: (e as Error).message });
    }

    // Strategy 5: Click by coordinates
    try {
      logger.debug(`Strategy 5: Click by coordinates`, { selector });
      const element = await this.page!.$(selector);
      if (element) {
        const box = await element.boundingBox();
        if (box) {
          const elementInfo = await this.getElementInfo(selector);
          await this.page!.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          logger.info(`Coordinate click succeeded for selector: ${selector}`, {
            selector,
            coordinates: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
            ...elementInfo,
          });
          return { success: true };
        }
      }
    } catch (e) {
      logger.debug(`Coordinate click failed`, { error: (e as Error).message });
    }

    const elementInfo = await this.getElementInfo(selector);
    const errorMsg = `All click strategies failed for selector: ${selector}. Element may not exist or be interactable.`;

    logger.error(errorMsg, {
      selector,
      elementFound: elementInfo.found,
      elementInfo: elementInfo.found ? elementInfo : 'Element not found',
    });

    return { success: false, error: errorMsg };
  }

  // Helper: Get detailed element information for logging
  private async getElementInfo(selector: string): Promise<any> {
    try {
      return await this.page!.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) {
          return { found: false };
        }

        const htmlEl = el as HTMLElement;
        const rect = htmlEl.getBoundingClientRect();

        return {
          found: true,
          tagName: el.tagName,
          id: el.id || null,
          classList: Array.from(el.classList),
          html: el.outerHTML.substring(0, 200), // First 200 chars
          textContent: htmlEl.textContent?.substring(0, 100) || null,
          isVisible: rect.width > 0 && rect.height > 0,
          position: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
          isClickable: htmlEl.offsetParent !== null,
        };
      }, selector);
    } catch (error) {
      logger.debug(`Failed to get element info for ${selector}`, { error: (error as Error).message });
      return { found: false };
    }
  }

  // IMPROVED: Click by text with fuzzy matching and alternative search
  private async clickByText(text: string): Promise<ToolResult> {
    logger.debug(`Starting click by text operation: "${text}"`);

    // Strategy 1: Exact text match
    try {
      logger.debug(`Strategy 1: Exact text match for: "${text}"`);
      const exactLocator = this.page!.locator(`text="${text}"`).first();
      const count = await exactLocator.count();

      if (count > 0) {
        const elementInfo = await this.page!.evaluate((searchText) => {
          const el = Array.from(document.querySelectorAll('*')).find(
            (e) => e.textContent?.trim() === searchText
          ) as HTMLElement | undefined;
          if (!el) return { found: false };
          return {
            found: true,
            tagName: el.tagName,
            html: el.outerHTML.substring(0, 200),
            textContent: el.textContent?.substring(0, 100),
          };
        }, text);

        await exactLocator.scrollIntoViewIfNeeded();
        await exactLocator.click({ timeout: 3000 });
        logger.info(`Exact text click succeeded for: "${text}"`, {
          text,
          matchCount: count,
          ...elementInfo,
        });
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Exact text click failed for: "${text}"`, { error: (e as Error).message });
    }

    // Strategy 2: Case-insensitive text match
    try {
      logger.debug(`Strategy 2: Case-insensitive text match for: "${text}"`);
      const ciLocator = this.page!.locator(`text=${text}`).first();
      const count = await ciLocator.count();

      if (count > 0) {
        await ciLocator.scrollIntoViewIfNeeded();
        await ciLocator.click({ timeout: 3000 });
        logger.info(`Case-insensitive text click succeeded for: "${text}"`, { text, matchCount: count });
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Case-insensitive text click failed`, { error: (e as Error).message });
    }

    // Strategy 3: Role-based search (buttons, links)
    try {
      logger.debug(`Strategy 3: Button role search for: "${text}"`);
      const buttonLocator = this.page!.getByRole('button', { name: text }).first();
      const buttonCount = await buttonLocator.count();

      if (buttonCount > 0) {
        await buttonLocator.scrollIntoViewIfNeeded();
        await buttonLocator.click({ timeout: 3000 });
        logger.info(`Button role click succeeded for: "${text}"`, { text, matchCount: buttonCount });
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Button role click failed`, { error: (e as Error).message });
    }

    try {
      logger.debug(`Strategy 3b: Link role search for: "${text}"`);
      const linkLocator = this.page!.getByRole('link', { name: text }).first();
      const linkCount = await linkLocator.count();

      if (linkCount > 0) {
        await linkLocator.scrollIntoViewIfNeeded();
        await linkLocator.click({ timeout: 3000 });
        logger.info(`Link role click succeeded for: "${text}"`, { text, matchCount: linkCount });
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Link role click failed`, { error: (e as Error).message });
    }

    // Strategy 4: Partial text match (contains)
    try {
      logger.debug(`Strategy 4: Partial text match for: "${text}"`);
      const partialLocator = this.page!.locator(`*:has-text("${text}")`).first();
      const count = await partialLocator.count();

      if (count > 0) {
        // Find the most specific (smallest) element containing this text
        const result = await this.page!.evaluate((searchText) => {
          const elements = Array.from(document.querySelectorAll('*'));
          let bestMatch: HTMLElement | null = null;
          let smallestArea = Infinity;

          for (const el of elements) {
            const htmlEl = el as HTMLElement;
            if (htmlEl.innerText?.includes(searchText)) {
              const rect = htmlEl.getBoundingClientRect();
              const area = rect.width * rect.height;
              if (area > 0 && area < smallestArea && rect.width > 10 && rect.height > 10) {
                smallestArea = area;
                bestMatch = htmlEl;
              }
            }
          }

          if (bestMatch) {
            // Try to find a clickable parent
            let clickable: HTMLElement | null = bestMatch;
            while (
              clickable &&
              !['A', 'BUTTON'].includes(clickable.tagName) &&
              clickable.getAttribute('role') !== 'button'
            ) {
              clickable = clickable.parentElement;
            }
            (clickable || bestMatch).click();
            return {
              success: true,
              tagName: (clickable || bestMatch).tagName,
              html: (clickable || bestMatch).outerHTML.substring(0, 200),
            };
          }
          return { success: false };
        }, text);

        if (result.success) {
          logger.info(`Partial text match click succeeded for: "${text}"`, { text, ...result });
          return { success: true };
        }
      }
    } catch (e) {
      logger.debug(`Partial text match failed`, { error: (e as Error).message });
    }

    // Strategy 5: Search in entire page and click by coordinates
    try {
      logger.debug(`Strategy 5: Text search + coordinate click for: "${text}"`);
      const found = await this.page!.evaluate((searchText) => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);

        let node;
        while ((node = walker.nextNode())) {
          if (node.textContent?.toLowerCase().includes(searchText.toLowerCase())) {
            const parent = node.parentElement;
            if (parent) {
              const rect = parent.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                return {
                  x: rect.x + rect.width / 2,
                  y: rect.y + rect.height / 2,
                  tagName: parent.tagName,
                  html: parent.outerHTML.substring(0, 200),
                };
              }
            }
          }
        }
        return null;
      }, text);

      if (found) {
        await this.page!.mouse.click(found.x, found.y);
        logger.info(`Text search + coordinate click succeeded for: "${text}"`, {
          text,
          coordinates: { x: found.x, y: found.y },
          ...found,
        });
        return { success: true };
      }
    } catch (e) {
      logger.debug(`Text search click failed`, { error: (e as Error).message });
    }

    // If nothing worked, provide helpful error with available alternatives
    const availableElements = await this.findSimilarElements(text);
    let errorMsg = `Element with text "${text}" not found or not clickable.`;

    if (availableElements.length > 0) {
      errorMsg += ` Similar elements found: ${availableElements.slice(0, 5).join(', ')}`;
    }

    logger.error(errorMsg, { text, availableElements });

    return { success: false, error: errorMsg };
  }

  // Helper: Find elements with similar text
  private async findSimilarElements(text: string): Promise<string[]> {
    try {
      return await this.page!.evaluate((searchText) => {
        const clickable = document.querySelectorAll(
          'a, button, [role="button"], [role="link"], [onclick]',
        );
        const similar: string[] = [];
        const lowerSearch = searchText.toLowerCase();

        clickable.forEach((el) => {
          const innerText = (el as HTMLElement).innerText?.trim();
          if (innerText && innerText.length < 100) {
            // Check for partial match or similar words
            const lowerText = innerText.toLowerCase();
            if (
              lowerText.includes(lowerSearch) ||
              lowerSearch.includes(lowerText) ||
              lowerText.split(/\s+/).some((word) => lowerSearch.includes(word))
            ) {
              similar.push(innerText);
            }
          }
        });

        return similar;
      }, text);
    } catch {
      return [];
    }
  }

  // Click at specific coordinates
  async clickAtCoordinates(x: number, y: number): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Starting click at coordinates: x=${x}, y=${y}`);

      // Capture before screenshot
      await this.captureScreenshot(`before_click_coords_${x}_${y}`);

      // Click at the specified coordinates
      await this.page!.mouse.click(x, y);

      logger.info(`Click at coordinates succeeded`, { x, y });

      // Capture after screenshot
      await this.captureScreenshot(`after_click_coords_${x}_${y}`);

      return { success: true, data: { x, y } };
    } catch (error) {
      logger.error('Click at coordinates failed', { x, y, error: (error as Error).message });
      return { success: false, error: (error as Error).message };
    }
  }

  // Fill input - IMPROVED with multiple strategies for custom components
  async fillInput(selector: string, value: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Starting fill input operation: selector="${selector}", value="${value.substring(0, 50)}${value.length > 50 ? '...' : ''}"`);

      // Capture before screenshot
      await this.captureScreenshot(`before_fill_${selector.slice(0, 20)}`);

      // Strategy 1: Standard Playwright fill (works for native inputs)
      try {
        logger.debug(`Strategy 1: Standard Playwright fill for selector: ${selector}`);
        const elementInfo = await this.getElementInfo(selector);

        if (elementInfo.found) {
          await this.page!.fill(selector, value, { timeout: 3000 });
          await this.randomDelay();
          logger.info(`Standard fill succeeded for selector: ${selector}`, {
            selector,
            value: value.substring(0, 50),
            ...elementInfo,
          });
          await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
          return { success: true };
        }
      } catch (e) {
        logger.debug(`Standard fill failed for ${selector}`, { error: (e as Error).message });
      }

      // Strategy 2: Click + clear + type
      try {
        logger.debug(`Strategy 2: Click + clear + type for selector: ${selector}`);
        const elementInfo = await this.getElementInfo(selector);

        await this.page!.click(selector, { timeout: 3000 });
        await this.randomDelay();
        await this.page!.keyboard.press('Control+a');
        await this.page!.keyboard.press('Backspace');
        await this.page!.keyboard.type(value, { delay: 30 });
        logger.info(`Click+clear+type succeeded for selector: ${selector}`, {
          selector,
          value: value.substring(0, 50),
          ...elementInfo,
        });
        await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.debug(`Click+clear+type failed for ${selector}`, { error: (e as Error).message });
      }

      // Strategy 3: Click center of element + wait + Clear + Type
      try {
        logger.debug(`Strategy 3: Center click+type for selector: ${selector}`);
        const element = await this.page!.$(selector);
        if (element) {
          const box = await element.boundingBox();
          const elementInfo = await this.getElementInfo(selector);

          if (box) {
            await this.page!.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await this.randomDelay();
            await this.page!.keyboard.press('Control+a');
            await this.page!.keyboard.press('Backspace');
            await this.page!.keyboard.type(value, { delay: 30 });
            logger.info(`Center click+type succeeded for selector: ${selector}`, {
              selector,
              value: value.substring(0, 50),
              coordinates: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
              ...elementInfo,
            });
            await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
            return { success: true };
          }
        }
      } catch (e) {
        logger.debug(`Center click+type failed for ${selector}`, { error: (e as Error).message });
      }

      // Strategy 4: Triple click (select all) + type
      try {
        logger.debug(`Strategy 4: Triple click+type for selector: ${selector}`);
        const elementInfo = await this.getElementInfo(selector);

        await this.page!.click(selector, { clickCount: 3, timeout: 3000 });
        await this.randomDelay();
        await this.page!.keyboard.type(value, { delay: 30 });
        logger.info(`Triple click+type succeeded for selector: ${selector}`, {
          selector,
          value: value.substring(0, 50),
          ...elementInfo,
        });
        await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.debug(`Triple click+type failed for ${selector}`, { error: (e as Error).message });
      }

      // Strategy 5: JavaScript direct value setting + events
      try {
        logger.debug(`Strategy 5: JavaScript value setting for selector: ${selector}`);
        const filled = await this.page!.evaluate(
          ({ sel, val }) => {
            const el = document.querySelector(sel) as HTMLElement | null;
            if (!el) return false;

            el.focus();

            const inputEl = el as HTMLInputElement;
            if ('value' in el && typeof inputEl.value === 'string') {
              inputEl.value = val;
            } else if ((el as HTMLElement).isContentEditable) {
              (el as HTMLElement).textContent = val;
            } else {
              const nestedInput = (el as HTMLElement).querySelector(
                'input, textarea, [contenteditable="true"]',
              ) as HTMLInputElement | null;
              if (nestedInput) {
                nestedInput.focus();
                nestedInput.value = val;
              } else {
                return false;
              }
            }

            // Dispatch events to trigger React/Vue/Angular change detection
            const events = ['input', 'change', 'blur'];
            events.forEach((eventType) => {
              el.dispatchEvent(new Event(eventType, { bubbles: true }));
            });

            el.dispatchEvent(
              new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: val,
              }),
            );

            return true;
          },
          { sel: selector, val: value },
        );

        if (filled) {
          logger.info(`JS value setting succeeded for selector: ${selector}`, {
            selector,
            value: value.substring(0, 50),
          });
          await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
          return { success: true };
        }
      } catch (e) {
        logger.debug(`JS value setting failed for ${selector}`, { error: (e as Error).message });
      }

      const elementInfo = await this.getElementInfo(selector);
      const errorMsg = `All fill strategies failed for ${selector}`;
      logger.error(errorMsg, {
        selector,
        value: value.substring(0, 50),
        elementInfo: elementInfo.found ? elementInfo : 'Element not found',
      });

      return { success: false, error: errorMsg };
    } catch (error) {
      logger.error('Fill input operation failed', {
        selector,
        value: value.substring(0, 50),
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Fill input by label text
  async fillInputByLabel(labelText: string, value: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Starting fill input by label: label="${labelText}", value="${value.substring(0, 50)}${value.length > 50 ? '...' : ''}"`);

      // Capture before screenshot
      await this.captureScreenshot(`before_fill_label_${labelText.slice(0, 15)}`);

      // Strategy 1: Use Playwright's getByLabel
      try {
        logger.debug(`Strategy 1: Using getByLabel for: ${labelText}`);
        await this.page!.getByLabel(labelText, { exact: false }).fill(value);
        logger.info(`getByLabel succeeded for label: ${labelText}`, {
          label: labelText,
          value: value.substring(0, 50),
        });
        await this.captureScreenshot(`after_fill_label_${labelText.slice(0, 15)}`);
        return { success: true };
      } catch (e) {
        logger.debug(`getByLabel failed`, { error: (e as Error).message });
      }

      // Strategy 2: Use getByPlaceholder
      try {
        logger.debug(`Strategy 2: Using getByPlaceholder for: ${labelText}`);
        await this.page!.getByPlaceholder(labelText, { exact: false }).fill(value);
        logger.info(`getByPlaceholder succeeded for label: ${labelText}`, {
          label: labelText,
          value: value.substring(0, 50),
        });
        await this.captureScreenshot(`after_fill_label_${labelText.slice(0, 15)}`);
        return { success: true };
      } catch (e) {
        logger.debug(`getByPlaceholder failed`, { error: (e as Error).message });
      }

      // Strategy 3: Find by placeholder, click center and type
      try {
        const element = await this.page!.$(
          `input[placeholder*="${labelText}" i], textarea[placeholder*="${labelText}" i], [placeholder*="${labelText}" i]`,
        );
        if (element) {
          const box = await element.boundingBox();
          if (box) {
            await this.page!.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await this.randomDelay();
            await this.page!.keyboard.press('Control+a');
            await this.page!.keyboard.press('Backspace');
            await this.page!.keyboard.type(value, { delay: 30 });
            await this.page!.keyboard.press('Tab');
            logger.info(`Direct placeholder element click+type succeeded for: ${labelText}`);
            await this.captureScreenshot(`after_fill_label_${labelText.slice(0, 15)}`);
            return { success: true };
          }
        }
      } catch (e) {
        logger.warn(`Direct placeholder element approach failed: ${e}`);
      }

      // Strategy 4: Find by text content and click nearby input
      try {
        const found = await this.page!.evaluate(
          ({ label, val }) => {
            const allElements = Array.from(document.querySelectorAll('*'));
            let labelElement: Element | null = null;

            for (const el of allElements) {
              if (
                el.textContent?.toLowerCase().includes(label.toLowerCase()) &&
                el.children.length === 0
              ) {
                labelElement = el;
                break;
              }
            }

            if (!labelElement) return false;

            const container =
              labelElement.closest('div, form, fieldset, label') || labelElement.parentElement;
            if (!container) return false;

            const input = container.querySelector(
              'input, textarea, [contenteditable="true"], [role="textbox"]',
            ) as HTMLElement | null;
            if (!input) return false;

            input.focus();
            const inputEl = input as HTMLInputElement;
            if ('value' in input && typeof inputEl.value === 'string') {
              inputEl.value = val;
            } else if ((input as HTMLElement).isContentEditable) {
              (input as HTMLElement).textContent = val;
            }

            ['input', 'change', 'blur'].forEach((evt) => {
              input.dispatchEvent(new Event(evt, { bubbles: true }));
            });

            return true;
          },
          { label: labelText, val: value },
        );

        if (found) {
          logger.info(`Found input near label text: ${labelText}`);
          await this.captureScreenshot(`after_fill_label_${labelText.slice(0, 15)}`);
          return { success: true };
        }
      } catch (e) {
        logger.warn(`Find by text failed: ${e}`);
      }

      return { success: false, error: `Could not find input for label: ${labelText}` };
    } catch (error) {
      logger.error('Fill input by label failed', { error, labelText });
      return { success: false, error: (error as Error).message };
    }
  }

  // Upload file - IMPROVED with multiple strategies
  async uploadFile(selector: string, filePath: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Starting file upload: selector="${selector}", filePath="${filePath}"`);

      // Capture before screenshot
      await this.captureScreenshot(`before_upload_${selector.slice(0, 20)}`);

      // Strategy 1: Direct setInputFiles
      try {
        logger.debug(`Strategy 1: Direct setInputFiles for selector: ${selector}`);
        const elementInfo = await this.getElementInfo(selector);

        await this.page!.setInputFiles(selector, filePath);
        logger.info(`File upload succeeded for selector: ${selector}`, {
          selector,
          filePath,
          ...elementInfo,
        });
        await this.captureScreenshot(`after_upload_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.debug(`Direct setInputFiles failed`, { error: (e as Error).message });
      }

      // Strategy 2: Find hidden file input and set files
      try {
        logger.debug(`Strategy 2: Finding hidden file input`);
        const fileInput = await this.page!.$('input[type="file"]');
        if (fileInput) {
          await fileInput.setInputFiles(filePath);
          logger.info(`File upload succeeded using hidden file input`, {
            filePath,
          });
          await this.captureScreenshot(`after_upload_${selector.slice(0, 20)}`);
          return { success: true };
        }
      } catch (e) {
        logger.debug(`Hidden file input approach failed`, { error: (e as Error).message });
      }

      // Strategy 3: Click the selector first to trigger file dialog, then set files
      try {
        logger.debug(`Strategy 3: Using file chooser dialog for selector: ${selector}`);
        // Listen for file chooser before clicking
        const fileChooserPromise = this.page!.waitForEvent('filechooser', { timeout: 5000 });
        await this.page!.click(selector, { timeout: 3000 });
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles(filePath);
        logger.info(`File upload succeeded using file chooser`, {
          selector,
          filePath,
        });
        await this.captureScreenshot(`after_upload_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.debug(`File chooser approach failed`, { error: (e as Error).message });
      }

      const errorMsg = `Failed to upload file to: ${selector}`;
      logger.error(errorMsg, {
        selector,
        filePath,
      });

      return { success: false, error: errorMsg };
    } catch (error) {
      logger.error('File upload operation failed', {
        selector,
        filePath,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Upload file by label text
  async uploadFileByLabel(labelText: string, filePath: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Starting file upload by label: label="${labelText}", filePath="${filePath}"`);

      // Capture before screenshot
      await this.captureScreenshot(`before_upload_label_${labelText.slice(0, 15)}`);

      // Find file input near the label
      const selector = await this.page!.evaluate((label) => {
        const elements = Array.from(document.querySelectorAll('*'));

        for (const el of elements) {
          if (el.textContent?.toLowerCase().includes(label.toLowerCase())) {
            const container = el.closest('div, form, label') || el.parentElement;
            if (container) {
              const fileInput = container.querySelector('input[type="file"]');
              if (fileInput) {
                fileInput.setAttribute('data-upload-target', 'true');
                return 'input[data-upload-target="true"]';
              }
            }
          }
        }
        return null;
      }, labelText);

      if (selector) {
        await this.page!.setInputFiles(selector, filePath);
        // Clean up
        await this.page!.evaluate(() => {
          document.querySelector('[data-upload-target]')?.removeAttribute('data-upload-target');
        });
        logger.info(`File upload by label succeeded`, {
          label: labelText,
          filePath,
        });
        await this.captureScreenshot(`after_upload_label_${labelText.slice(0, 15)}`);
        return { success: true };
      }

      const errorMsg = `Could not find file input for label: ${labelText}`;
      logger.error(errorMsg, { label: labelText, filePath });

      return { success: false, error: errorMsg };
    } catch (error) {
      logger.error('Upload file by label operation failed', {
        labelText,
        filePath,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Get screenshot with optional quality and black/white mode
  async getScreenshot(quality: number = 80, blackWhiteMode: boolean = false): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Getting screenshot: quality=${quality}, blackWhiteMode=${blackWhiteMode}`);

      let screenshot = await this.page!.screenshot({ fullPage: false, type: 'png' });

      // If quality or blackWhiteMode is needed, process the image
      if (quality < 100 || blackWhiteMode) {
        // Use native Node.js sharp library for image processing if available
        // Otherwise we'd need to install it: npm install sharp
        // For now, we'll return the original but with a note that processing is needed
        const Sharp = require('sharp');
        let pipeline = Sharp(screenshot);

        // Apply black and white mode if requested
        if (blackWhiteMode) {
          pipeline = pipeline.grayscale();
        }

        // Apply quality compression if needed
        if (quality < 100) {
          pipeline = pipeline.png({ quality, compression: 9 });
        }

        screenshot = await pipeline.toBuffer();
      }

      const base64 = screenshot.toString('base64');
      logger.info(`Screenshot acquired successfully`, {
        size: screenshot.length,
        quality,
        blackWhiteMode,
        base64Length: base64.length,
      });

      return { success: true, data: base64, screenshot: base64 };
    } catch (error) {
      logger.error('Screenshot operation failed', {
        quality,
        blackWhiteMode,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Save screenshot to file
  async saveScreenshot(taskId: string, stepNumber: number): Promise<string | null> {
    try {
      const filename = `${taskId}_step_${stepNumber}.png`;
      const filepath = path.join(config.storage.screenshotsDir, filename);
      await fs.mkdir(config.storage.screenshotsDir, { recursive: true });
      await this.page!.screenshot({ path: filepath, fullPage: false });
      return filepath;
    } catch (error) {
      logger.error('Save screenshot failed', { error });
      return null;
    }
  }

  // Scroll
  async scroll(direction: 'up' | 'down', amount: number = 500): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      const scrollAmount = direction === 'down' ? amount : -amount;
      logger.debug(`Scrolling ${direction} by ${amount}px`);

      const positionBefore = await this.page!.evaluate(() => window.scrollY);
      await this.page!.evaluate((y) => window.scrollBy(0, y), scrollAmount);
      const positionAfter = await this.page!.evaluate(() => window.scrollY);

      logger.info(`Scroll succeeded`, {
        direction,
        amount,
        positionBefore,
        positionAfter,
        actualScroll: positionAfter - positionBefore,
      });

      await this.randomDelay();
      await this.captureScreenshot(`after_scroll_${direction}`);

      return { success: true };
    } catch (error) {
      logger.error('Scroll operation failed', {
        direction,
        amount,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Press key
  async pressKey(key: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Pressing key: ${key}`);
      await this.page!.keyboard.press(key);
      logger.info(`Key press succeeded`, { key });
      await this.captureScreenshot(`after_press_${key}`);
      return { success: true };
    } catch (error) {
      logger.error('Press key operation failed', {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Wait
  async wait(type: 'time' | 'selector', value: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      if (type === 'time') {
        const ms = parseInt(value, 10);
        logger.debug(`Waiting for ${ms}ms`);
        await this.page!.waitForTimeout(ms);
        logger.info(`Time wait succeeded`, { ms });
      } else if (type === 'selector') {
        logger.debug(`Waiting for selector to be visible: ${value}`);
        const startTime = Date.now();

        await this.page!.waitForSelector(value, { state: 'visible' });

        const duration = Date.now() - startTime;
        const elementInfo = await this.getElementInfo(value);

        logger.info(`Selector wait succeeded`, {
          selector: value,
          duration,
          elementFound: elementInfo.found,
          ...elementInfo,
        });
      } else {
        return { success: false, error: 'Invalid wait type. Use: time or selector' };
      }

      await this.captureScreenshot(`after_wait_${type}`);
      return { success: true };
    } catch (error) {
      logger.error('Wait operation failed', {
        type,
        value,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Get page content
  async getPageContent(format: 'html' | 'text' | 'accessibility'): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.debug(`Getting page content in format: ${format}`);

      const startTime = Date.now();
      let content: string;

      if (format === 'html') {
        content = await this.page!.content();
      } else if (format === 'text') {
        content = await this.page!.innerText('body');
      } else if (format === 'accessibility') {
        content = await this.getAccessibilityTree();
      } else {
        return { success: false, error: 'Invalid format. Use: html, text, or accessibility' };
      }

      const duration = Date.now() - startTime;
      logger.info(`Page content retrieved successfully`, {
        format,
        contentLength: content.length,
        duration,
      });

      return { success: true, data: content };
    } catch (error) {
      logger.error('Get page content operation failed', {
        format,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Get form fields
  async getFormFields(): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      const fields = await this.page!.evaluate(() => {
        const forms = document.querySelectorAll('form');
        const allInputs: any[] = [];

        const containers = forms.length > 0 ? Array.from(forms) : [document.body];

        containers.forEach((container, formIdx) => {
          const inputs = container.querySelectorAll(
            'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]',
          );

          inputs.forEach((el, inputIdx) => {
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return;

            const inputEl = el as HTMLInputElement;

            let label = '';
            if (inputEl.id) {
              const labelEl = document.querySelector(`label[for="${inputEl.id}"]`);
              if (labelEl) label = labelEl.textContent?.trim() || '';
            }
            if (!label) {
              const parentLabel = el.closest('label');
              if (parentLabel) label = parentLabel.textContent?.trim() || '';
            }
            if (!label) {
              const prev = el.previousElementSibling;
              if (prev && prev.textContent) label = prev.textContent.trim().slice(0, 50);
            }

            allInputs.push({
              formIndex: formIdx,
              inputIndex: inputIdx,
              tagName: el.tagName.toLowerCase(),
              type: inputEl.type || 'text',
              name: inputEl.name || '',
              id: inputEl.id || '',
              placeholder: inputEl.placeholder || el.getAttribute('aria-placeholder') || '',
              ariaLabel: el.getAttribute('aria-label') || '',
              label,
              value: inputEl.value || '',
              required: inputEl.required || el.getAttribute('aria-required') === 'true',
              disabled: inputEl.disabled || el.getAttribute('aria-disabled') === 'true',
              rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            });
          });
        });

        return allInputs;
      });

      return { success: true, data: fields };
    } catch (error) {
      logger.error('Get form fields failed', { error });
      return { success: false, error: (error as Error).message };
    }
  }

  // IMPROVED: Discover all interactive elements
  private async discoverElements(): Promise<{
    accessibilityTree: string;
    elements: PageElement[];
  }> {
    this.ensureInitialized();
    return await this.page!.evaluate(() => {
      // Clear previous IDs
      document
        .querySelectorAll('[data-browser-id]')
        .forEach((el) => el.removeAttribute('data-browser-id'));

      const interactiveSelectors = [
        'input',
        'textarea',
        'select',
        'button',
        'a[href]',
        '[role="button"]',
        '[role="link"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="menuitem"]',
        '[role="tab"]',
        '[role="switch"]',
        '[role="textbox"]',
        '[role="searchbox"]',
        '[role="combobox"]',
        '[role="listbox"]',
        '[role="option"]',
        '[role="slider"]',
        '[contenteditable="true"]',
        '[tabindex]:not([tabindex="-1"])',
        '[class*="input"]',
        '[class*="Input"]',
        '[class*="field"]',
        '[class*="Field"]',
        '[class*="btn"]',
        '[class*="Btn"]',
        '[class*="button"]',
        '[class*="Button"]',
        '[placeholder]',
        '[onclick]',
        '.MuiInputBase-root',
        '.MuiTextField-root',
        '.MuiButton-root',
        '.ant-input',
        '.ant-select',
        '.ant-btn',
      ].join(',');

      const nodes = Array.from(document.querySelectorAll(interactiveSelectors));

      const seen = new Set<Element>();
      const visibleNodes = nodes
        .map((el) => {
          if (seen.has(el)) return null;
          for (const seenEl of seen) {
            if (seenEl.contains(el) || el.contains(seenEl)) {
              seen.add(el);
              return null;
            }
          }
          seen.add(el);

          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const isVisible =
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            style.opacity !== '0';
          return isVisible ? { el, rect } : null;
        })
        .filter((item): item is { el: Element; rect: DOMRect } => item !== null)
        .slice(0, 150);

      // First pass: check for form-level validation errors
      const formLevelErrors: Set<string> = new Set();
      const allContainers = new Set<HTMLElement>();

      // Collect all form containers and check for validation errors
      for (const item of visibleNodes) {
        const el = item.el as HTMLElement;
        const container = el.closest('form') || el.closest('[role="form"]') || el.closest('fieldset');
        if (container) {
          allContainers.add(container);
        }
      }

      // Check each container for form-level error messages
      for (const container of allContainers) {
        const errorElements = container.querySelectorAll('[role="alert"], .error, .error-message, [class*="error"], [class*="Error"], [class*="invalid"], [aria-live="polite"], [aria-live="assertive"]');
        let hasFormError = false;
        Array.from(errorElements).forEach((errorEl) => {
          const errorText = errorEl.textContent?.trim().toLowerCase() || '';
          // Check if it's a form-level error (not field-specific)
          if (errorText.length > 0 && !errorText.includes('this field') && !errorText.includes('this input')) {
            hasFormError = true;
          }
        });
        if (hasFormError) {
          formLevelErrors.add(container.className);
        }
      }

      const discovered = visibleNodes.map((item, idx) => {
        const el = item.el as HTMLElement;
        const browserId = idx.toString();
        el.setAttribute('data-browser-id', browserId);

        const inputEl = el as HTMLInputElement;
        const ariaLabel = el.getAttribute('aria-label') || '';
        const ariaPlaceholder = el.getAttribute('aria-placeholder') || '';
        const placeholder = inputEl.placeholder || ariaPlaceholder || '';
        const name = inputEl.name || '';
        const id = el.id || '';

        let labelText = '';
        if (id) {
          const label = document.querySelector(`label[for="${id}"]`);
          if (label) labelText = label.textContent?.trim() || '';
        }
        if (!labelText) {
          const parentLabel = el.closest('label');
          if (parentLabel) labelText = parentLabel.textContent?.trim() || '';
        }

        let text = el.innerText?.trim().slice(0, 100) || '';
        if (!text && inputEl.value) text = `value: ${inputEl.value.slice(0, 50)}`;

        // Validation error detection
        const ariaInvalid = el.getAttribute('aria-invalid') === 'true';

        // Check for red border (common error indicator)
        const style = window.getComputedStyle(el);
        const borderColor = style.borderColor || '';
        const hasRedBorder = borderColor.toLowerCase().includes('red') ||
                             borderColor.toLowerCase().includes('rgb(255, 0') ||
                             el.classList.toString().toLowerCase().includes('error') ||
                             el.classList.toString().toLowerCase().includes('invalid');

        // Find error message near the element
        let errorMessage = '';
        let hasErrorMessage = false;
        const container = el.closest('div, fieldset, form') || el.parentElement;
        if (container) {
          // Look for error messages in common locations
          const errorElement = container.querySelector(
            '[role="alert"], .error, .error-message, [class*="error"], [class*="Error"], [class*="invalid"]'
          );
          if (errorElement) {
            errorMessage = errorElement.textContent?.trim().slice(0, 100) || '';
            hasErrorMessage = errorMessage.length > 0;
          }
        }

        // If there's a form-level error and this is an empty input field, mark it as invalid
        let isInvalidDueToFormError = false;
        if (formLevelErrors.size > 0 && ['input', 'textarea'].includes(el.tagName.toLowerCase())) {
          const inputValue = inputEl.value?.trim() || '';
          // Mark empty required fields or any empty input when form has errors
          if (inputValue.length === 0) {
            isInvalidDueToFormError = true;
            if (!errorMessage) {
              errorMessage = 'This field is required';
              hasErrorMessage = true;
            }
          }
        }

        return {
          selector: `[data-browser-id="${browserId}"]`,
          tagName: el.tagName.toLowerCase(),
          text,
          type: inputEl.type || '',
          placeholder,
          role: el.getAttribute('role') || '',
          ariaLabel,
          name,
          id,
          labelText,
          visible: true,
          x: item.rect.x,
          y: item.rect.y,
          width: item.rect.width,
          height: item.rect.height,
          ariaInvalid,
          hasRedBorder,
          errorMessage,
          hasErrorMessage,
          validationStatus: ariaInvalid || hasRedBorder || isInvalidDueToFormError ? 'invalid' : (hasErrorMessage ? 'invalid' : 'none'),
        } as PageElement;
      });

      const accessibilityTree = discovered
        .map((el, idx) => {
          const parts = [`[${idx}] ${el.tagName}`];
          if (el.type) parts.push(`[${el.type}]`);
          if (el.role) parts.push(`(role: ${el.role})`);
          if (el.ariaLabel) parts.push(`aria: "${el.ariaLabel}"`);
          if (el.placeholder) parts.push(`placeholder: "${el.placeholder}"`);
          if (el.labelText) parts.push(`label: "${el.labelText}"`);
          if (el.name) parts.push(`name: "${el.name}"`);
          if (el.text && el.text !== el.placeholder) parts.push(`"${el.text}"`);

          // Add validation error indicators
          if ((el as any).ariaInvalid) parts.push('⚠️ INVALID');
          if ((el as any).hasRedBorder) parts.push('🔴 RED_BORDER');
          if ((el as any).errorMessage) parts.push(`ERROR: "${(el as any).errorMessage}"`);

          parts.push(`selector: ${el.selector}`);
          return parts.join(' ');
        })
        .join('\n');

      return { accessibilityTree, elements: discovered };
    });
  }

  // Get accessibility tree
  private async getAccessibilityTree(): Promise<string> {
    const { accessibilityTree } = await this.discoverElements();
    return accessibilityTree;
  }

  // Get interactive elements
  async getInteractiveElements(): Promise<PageElement[]> {
    const { elements } = await this.discoverElements();
    return elements;
  }

  // Get current page state
  async getPageState(): Promise<PageState> {
    this.ensureInitialized();

    try {
      const url = this.page!.url();
      let title = 'Unknown';
      try {
        title = await this.page!.title();
      } catch (e) {
        logger.warn('Failed to get page title', { error: e });
      }

      let accessibilityTree = '';
      let elements: PageElement[] = [];

      try {
        const discovery = await this.discoverElements();
        accessibilityTree = discovery.accessibilityTree;
        elements = discovery.elements;
      } catch (e) {
        logger.error('Failed to discover elements', { error: e });
        accessibilityTree = 'Error discovering elements';
      }

      return {
        url,
        title,
        accessibilityTree,
        structuralHash: this.calculateHash(accessibilityTree),
        elements: elements.slice(0, 50),
      };
    } catch (error) {
      logger.error('Get page state failed', { error });
      return {
        url: 'unknown',
        title: 'Error',
        accessibilityTree: 'Error getting page state',
        structuralHash: '',
        elements: [],
      };
    }
  }

  // Get minimal HTML content (cleaned of CSS, styles, scripts, comments)
  async getMinimalHTML(selector?: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      const minimalHtml = await this.page!.evaluate((sel: string | undefined) => {
        let rootElement: Element | null = null;

        if (sel) {
          rootElement = document.querySelector(sel);
          if (!rootElement) {
            return null;
          }
        } else {
          rootElement = document.body;
        }

        // Clone the element to avoid modifying the original DOM
        const clone = rootElement.cloneNode(true) as Element;

        // Remove script tags
        clone.querySelectorAll('script').forEach(el => el.remove());

        // Remove style tags
        clone.querySelectorAll('style').forEach(el => el.remove());

        // Remove all CSS comments, style attributes (keep inline important styles only)
        clone.querySelectorAll('*').forEach(el => {
          el.removeAttribute('style');
          el.removeAttribute('class');
        });

        // Remove HTML comments
        const walker = document.createTreeWalker(
          clone,
          NodeFilter.SHOW_COMMENT,
          null
        );
        const commentsToRemove: Node[] = [];
        let comment;
        while ((comment = walker.nextNode())) {
          commentsToRemove.push(comment);
        }
        commentsToRemove.forEach(c => c.parentNode?.removeChild(c));

        // Remove link tags except canonical
        clone.querySelectorAll('link').forEach(link => {
          const rel = link.getAttribute('rel');
          if (rel !== 'canonical') {
            link.remove();
          }
        });

        // Remove meta tags (except charset and viewport)
        clone.querySelectorAll('meta').forEach(meta => {
          const name = meta.getAttribute('name');
          const charset = meta.getAttribute('charset');
          if (!name && !charset) {
            meta.remove();
          }
        });

        return clone.outerHTML;
      }, selector);

      if (minimalHtml === null) {
        return {
          success: false,
          error: `Element with selector "${selector}" not found`,
        };
      }

      return { success: true, data: minimalHtml };
    } catch (error) {
      logger.error('Get minimal HTML failed', {
        selector,
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: (error as Error).message };
    }
  }

  // Get element content (cleaned HTML)
  async getElementContent(selector?: string): Promise<ToolResult> {
    // If no selector provided, get minimal HTML of entire page
    if (!selector) {
      return this.getMinimalHTML();
    }

    return this.getMinimalHTML(selector);
  }

  private calculateHash(text: string): string {
    return crypto.createHash('md5').update(text).digest('hex');
  }

  //randomDelay 2-4 sec
  private async randomDelay(): Promise<void> {
    await this.page!.waitForTimeout (Math.random() * 2000 + 2000)
  }
}
