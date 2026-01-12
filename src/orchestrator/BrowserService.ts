import { chromium, Browser, Page, BrowserContext } from 'playwright';
import { BrowserConfig, PageElement, PageState } from '../types/Browser';
import { ToolResult } from '../types/Tool';
import { logger } from '../logger';
import { config } from '../config';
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
      logger.info(`Navigating to ${url}`);
      await this.page!.goto(url, { waitUntil: 'networkidle' });
      // Wait a bit for any JS to render
      await this.page!.waitForTimeout(500);
      await this.captureScreenshot(`navigate_${new URL(url).hostname}`);
      return { success: true, data: { url: this.page!.url() } };
    } catch (error) {
      logger.error('Navigation failed', { error, url });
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
    logger.info(`Clicking element: ${selector}`);

    // Strategy 1: Direct click
    try {
      await this.page!.click(selector, { timeout: 5000 });
      logger.info(`Direct click succeeded: ${selector}`);
      await this.page!.waitForTimeout(300);
      return { success: true };
    } catch (e) {
      logger.warn(`Direct click failed, trying alternatives...`);
    }

    // Strategy 2: Scroll into view + click
    try {
      const element = await this.page!.$(selector);
      if (element) {
        await element.scrollIntoViewIfNeeded();
        await this.page!.waitForTimeout(200);
        await element.click({ timeout: 3000 });
        logger.info(`Scroll + click succeeded: ${selector}`);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`Scroll + click failed`);
    }

    // Strategy 3: Force click (bypasses actionability checks)
    try {
      await this.page!.click(selector, { force: true, timeout: 5000 });
      logger.info(`Force click succeeded: ${selector}`);
      return { success: true };
    } catch (e) {
      logger.warn(`Force click failed, trying JS click...`);
    }

    // Strategy 4: JavaScript click
    try {
      const clicked = await this.page!.evaluate((sel) => {
        const el = document.querySelector(sel) as HTMLElement;
        if (el) {
          el.click();
          return true;
        }
        return false;
      }, selector);

      if (clicked) {
        logger.info(`JS click succeeded: ${selector}`);
        await this.page!.waitForTimeout(300);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`JS click failed, trying coordinates...`);
    }

    // Strategy 5: Click by coordinates
    try {
      const element = await this.page!.$(selector);
      if (element) {
        const box = await element.boundingBox();
        if (box) {
          await this.page!.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          logger.info(`Coordinate click succeeded: ${selector}`);
          return { success: true };
        }
      }
    } catch (e) {
      logger.warn(`Coordinate click failed`);
    }

    return {
      success: false,
      error: `All click strategies failed for selector: ${selector}. Element may not exist or be interactable.`,
    };
  }

  // IMPROVED: Click by text with fuzzy matching and alternative search
  private async clickByText(text: string): Promise<ToolResult> {
    logger.info(`Clicking element with text: ${text}`);

    // Strategy 1: Exact text match
    try {
      const exactLocator = this.page!.locator(`text="${text}"`).first();
      if ((await exactLocator.count()) > 0) {
        await exactLocator.scrollIntoViewIfNeeded();
        await exactLocator.click({ timeout: 3000 });
        logger.info(`Exact text click succeeded: ${text}`);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`Exact text click failed`);
    }

    // Strategy 2: Case-insensitive text match
    try {
      const ciLocator = this.page!.locator(`text=${text}`).first();
      if ((await ciLocator.count()) > 0) {
        await ciLocator.scrollIntoViewIfNeeded();
        await ciLocator.click({ timeout: 3000 });
        logger.info(`Case-insensitive text click succeeded: ${text}`);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`Case-insensitive text click failed`);
    }

    // Strategy 3: Role-based search (buttons, links)
    try {
      const buttonLocator = this.page!.getByRole('button', { name: text }).first();
      if ((await buttonLocator.count()) > 0) {
        await buttonLocator.scrollIntoViewIfNeeded();
        await buttonLocator.click({ timeout: 3000 });
        logger.info(`Button role click succeeded: ${text}`);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`Button role click failed`);
    }

    try {
      const linkLocator = this.page!.getByRole('link', { name: text }).first();
      if ((await linkLocator.count()) > 0) {
        await linkLocator.scrollIntoViewIfNeeded();
        await linkLocator.click({ timeout: 3000 });
        logger.info(`Link role click succeeded: ${text}`);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`Link role click failed`);
    }

    // Strategy 4: Partial text match (contains)
    try {
      const partialLocator = this.page!.locator(`*:has-text("${text}")`).first();
      if ((await partialLocator.count()) > 0) {
        // Find the most specific (smallest) element containing this text
        const element = await this.page!.evaluate((searchText) => {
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
            return true;
          }
          return false;
        }, text);

        if (element) {
          logger.info(`Partial text match click succeeded: ${text}`);
          return { success: true };
        }
      }
    } catch (e) {
      logger.warn(`Partial text match failed`);
    }

    // Strategy 5: Search in entire page and click by coordinates
    try {
      const found = await this.page!.evaluate((searchText) => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);

        let node;
        while ((node = walker.nextNode())) {
          if (node.textContent?.toLowerCase().includes(searchText.toLowerCase())) {
            const parent = node.parentElement;
            if (parent) {
              const rect = parent.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
              }
            }
          }
        }
        return null;
      }, text);

      if (found) {
        await this.page!.mouse.click(found.x, found.y);
        logger.info(`Text search + coordinate click succeeded: ${text}`);
        return { success: true };
      }
    } catch (e) {
      logger.warn(`Text search click failed`);
    }

    // If nothing worked, provide helpful error with available alternatives
    const availableElements = await this.findSimilarElements(text);
    let errorMsg = `Element with text "${text}" not found or not clickable.`;

    if (availableElements.length > 0) {
      errorMsg += ` Similar elements found: ${availableElements.slice(0, 5).join(', ')}`;
    }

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

  // Fill input - IMPROVED with multiple strategies for custom components
  async fillInput(selector: string, value: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.info(`Filling input: ${selector} with value: ${value}`);

      // Capture before screenshot
      await this.captureScreenshot(`before_fill_${selector.slice(0, 20)}`);

      // Strategy 1: Standard Playwright fill (works for native inputs)
      try {
        await this.page!.fill(selector, value, { timeout: 3000 });
        logger.info(`Standard fill succeeded: ${selector}`);
        await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`Standard fill failed for ${selector}, trying alternatives...`);
      }

      // Strategy 2: Click + clear + type
      try {
        await this.page!.click(selector, { timeout: 3000 });
        await this.page!.waitForTimeout(100);
        await this.page!.keyboard.press('Control+a');
        await this.page!.keyboard.press('Backspace');
        await this.page!.keyboard.type(value, { delay: 30 });
        logger.info(`Click+clear+type succeeded: ${selector}`);
        await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`Click+clear+type failed for ${selector}`);
      }

      // Strategy 3: Click center of element + wait + Clear + Type
      try {
        const element = await this.page!.$(selector);
        if (element) {
          const box = await element.boundingBox();
          if (box) {
            await this.page!.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await this.page!.waitForTimeout(150);
            await this.page!.keyboard.press('Control+a');
            await this.page!.keyboard.press('Backspace');
            await this.page!.keyboard.type(value, { delay: 30 });
            logger.info(`Center click+type succeeded: ${selector}`);
            await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
            return { success: true };
          }
        }
      } catch (e) {
        logger.warn(`Center click+type failed for ${selector}: ${e}`);
      }

      // Strategy 4: Triple click (select all) + type
      try {
        await this.page!.click(selector, { clickCount: 3, timeout: 3000 });
        await this.page!.waitForTimeout(100);
        await this.page!.keyboard.type(value, { delay: 30 });
        logger.info(`Triple click+type succeeded: ${selector}`);
        await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`Triple click+type failed for ${selector}: ${e}`);
      }

      // Strategy 5: JavaScript direct value setting + events
      try {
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
          logger.info(`JS value setting succeeded: ${selector}`);
          await this.captureScreenshot(`after_fill_${selector.slice(0, 20)}`);
          return { success: true };
        }
      } catch (e) {
        logger.warn(`JS value setting failed: ${e}`);
      }

      return { success: false, error: `All fill strategies failed for ${selector}` };
    } catch (error) {
      logger.error('Fill input failed', { error, selector });
      return { success: false, error: (error as Error).message };
    }
  }

  // Fill input by label text
  async fillInputByLabel(labelText: string, value: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.info(`Filling input by label: "${labelText}" with value: ${value}`);

      // Capture before screenshot
      await this.captureScreenshot(`before_fill_label_${labelText.slice(0, 15)}`);

      // Strategy 1: Use Playwright's getByLabel
      try {
        await this.page!.getByLabel(labelText, { exact: false }).fill(value);
        logger.info(`getByLabel succeeded for: ${labelText}`);
        await this.captureScreenshot(`after_fill_label_${labelText.slice(0, 15)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`getByLabel failed, trying alternatives...`);
      }

      // Strategy 2: Use getByPlaceholder
      try {
        await this.page!.getByPlaceholder(labelText, { exact: false }).fill(value);
        logger.info(`getByPlaceholder succeeded for: ${labelText}`);
        await this.captureScreenshot(`after_fill_label_${labelText.slice(0, 15)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`getByPlaceholder failed, trying click+type...`);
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
            await this.page!.waitForTimeout(100);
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
      logger.info(`Uploading file to: ${selector}, path: ${filePath}`);

      // Capture before screenshot
      await this.captureScreenshot(`before_upload_${selector.slice(0, 20)}`);

      // Strategy 1: Direct setInputFiles
      try {
        await this.page!.setInputFiles(selector, filePath);
        logger.info('Direct setInputFiles succeeded');
        await this.captureScreenshot(`after_upload_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`Direct setInputFiles failed: ${e}`);
      }

      // Strategy 2: Find hidden file input and set files
      try {
        const fileInput = await this.page!.$('input[type="file"]');
        if (fileInput) {
          await fileInput.setInputFiles(filePath);
          logger.info('Found hidden file input and uploaded');
          await this.captureScreenshot(`after_upload_${selector.slice(0, 20)}`);
          return { success: true };
        }
      } catch (e) {
        logger.warn(`Hidden file input approach failed: ${e}`);
      }

      // Strategy 3: Click the selector first to trigger file dialog, then set files
      try {
        // Listen for file chooser before clicking
        const fileChooserPromise = this.page!.waitForEvent('filechooser', { timeout: 5000 });
        await this.page!.click(selector, { timeout: 3000 });
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles(filePath);
        logger.info('File chooser approach succeeded');
        await this.captureScreenshot(`after_upload_${selector.slice(0, 20)}`);
        return { success: true };
      } catch (e) {
        logger.warn(`File chooser approach failed: ${e}`);
      }

      return { success: false, error: `Failed to upload file to: ${selector}` };
    } catch (error) {
      logger.error('File upload failed', { error, selector, filePath });
      return { success: false, error: (error as Error).message };
    }
  }

  // Upload file by label text
  async uploadFileByLabel(labelText: string, filePath: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.info(`Uploading file by label: "${labelText}", path: ${filePath}`);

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
        logger.info(`File upload by label succeeded: ${labelText}`);
        await this.captureScreenshot(`after_upload_label_${labelText.slice(0, 15)}`);
        return { success: true };
      }

      return { success: false, error: `Could not find file input for label: ${labelText}` };
    } catch (error) {
      logger.error('Upload file by label failed', { error, labelText });
      return { success: false, error: (error as Error).message };
    }
  }

  // Get screenshot with optional quality and black/white mode
  async getScreenshot(quality: number = 80, blackWhiteMode: boolean = false): Promise<ToolResult> {
    this.ensureInitialized();
    try {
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
      return { success: true, data: base64, screenshot: base64 };
    } catch (error) {
      logger.error('Screenshot failed', { error });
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
      await this.page!.evaluate((y) => window.scrollBy(0, y), scrollAmount);
      await this.page!.waitForTimeout(300);
      return { success: true };
    } catch (error) {
      logger.error('Scroll failed', { error, direction, amount });
      return { success: false, error: (error as Error).message };
    }
  }

  // Press key
  async pressKey(key: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      logger.info(`Pressing key: ${key}`);
      await this.page!.keyboard.press(key);
      return { success: true };
    } catch (error) {
      logger.error('Press key failed', { error, key });
      return { success: false, error: (error as Error).message };
    }
  }

  // Wait
  async wait(type: 'time' | 'selector', value: string): Promise<ToolResult> {
    this.ensureInitialized();
    try {
      if (type === 'time') {
        const ms = parseInt(value, 10);
        await this.page!.waitForTimeout(ms);
      } else if (type === 'selector') {
        await this.page!.waitForSelector(value, { state: 'visible' });
      } else {
        return { success: false, error: 'Invalid wait type. Use: time or selector' };
      }
      return { success: true };
    } catch (error) {
      logger.error('Wait failed', { error, type, value });
      return { success: false, error: (error as Error).message };
    }
  }

  // Get page content
  async getPageContent(format: 'html' | 'text' | 'accessibility'): Promise<ToolResult> {
    this.ensureInitialized();
    try {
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

      return { success: true, data: content };
    } catch (error) {
      logger.error('Get page content failed', { error, format });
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
        };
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

  private calculateHash(text: string): string {
    return crypto.createHash('md5').update(text).digest('hex');
  }
}
