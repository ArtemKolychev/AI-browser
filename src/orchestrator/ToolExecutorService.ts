import {BrowserService} from './BrowserService';
import {AVAILABLE_TOOL_NAMES, ToolName, ToolResult} from '../types/Tool';
import {logger} from '../logger';

export class ToolExecutorService {
  constructor(private browserService: BrowserService) {}

  async execute(tool: ToolName, parameters: Record<string, any>): Promise<ToolResult> {
    logger.debug('Executing tool', { tool, parameters });

    try {
      let result: ToolResult;

      switch (tool) {
        case 'navigate':
          result = await this.executeNavigate(parameters);
          break;
        case 'click':
          result = await this.executeClick(parameters);
          break;
        case 'click_at_coordinates':
          result = await this.executeClickAtCoordinates(parameters);
          break;
        case 'fill_input':
          result = await this.executeFillInput(parameters);
          break;
        case 'fill_by_label':
          result = await this.executeFillByLabel(parameters);
          break;
        case 'upload_file':
          result = await this.executeUploadFile(parameters);
          break;
        case 'get_screenshot':
          result = await this.executeGetScreenshot(parameters);
          break;
        case 'get_page_content':
          result = await this.executeGetPageContent(parameters);
          break;
        case 'get_form_fields':
          result = await this.executeGetFormFields();
          break;
        case 'get_element_content':
          result = await this.executeGetElementContent(parameters);
          break;
        case 'scroll':
          result = await this.executeScroll(parameters);
          break;
        case 'press_key':
          result = await this.executePressKey(parameters);
          break;
        case 'wait':
          result = await this.executeWait(parameters);
          break;
        case 'task_complete':
          result = await this.executeTaskComplete(parameters);
          break;
        default:
          logger.error('Unknown tool', { tool });
          return {
            success: false,
            error: `Unknown tool: ${tool}. Available tools: ${AVAILABLE_TOOL_NAMES.join(', ')}`,
          };
      }

      // Log successful tool execution
      if (result.success) {
        logger.info(`Tool execution succeeded: ${tool}`, {
          tool,
          parameters,
          result: typeof result.data === 'object' ? JSON.stringify(result.data) : result.data
        });
      } else {
        logger.warn(`Tool execution failed: ${tool}`, {
          tool,
          parameters,
          error: result.error
        });
      }

      return result;
    } catch (error) {
      logger.error(`Tool execution error: ${tool}`, {
        tool,
        parameters,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      });
      throw error;
    }
  }

  private executeNavigate(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.url) {
      return Promise.resolve({ success: false, error: 'navigate requires "url" parameter' });
    }
    return this.browserService.navigate(parameters.url);
  }

  private executeClick(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.selector && !parameters.text) {
      return Promise.resolve({
        success: false,
        error: 'click requires "selector" or "text" parameter',
      });
    }
    return this.browserService.click(parameters.selector, parameters.text);
  }

  private executeClickAtCoordinates(parameters: Record<string, any>): Promise<ToolResult> {
    if (parameters.x === undefined || parameters.x === null) {
      return Promise.resolve({
        success: false,
        error: 'click_at_coordinates requires "x" parameter (number)',
      });
    }
    if (parameters.y === undefined || parameters.y === null) {
      return Promise.resolve({
        success: false,
        error: 'click_at_coordinates requires "y" parameter (number)',
      });
    }
    return (this.browserService as any).clickAtCoordinates(Number(parameters.x), Number(parameters.y));
  }

  private executeFillInput(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.selector) {
      return Promise.resolve({ success: false, error: 'fill_input requires "selector" parameter' });
    }
    if (parameters.value === undefined || parameters.value === null || parameters.value === '') {
      return Promise.resolve({
        success: false,
        error:
          'fill_input requires "value" parameter - the text to enter. Example: {"tool": "fill_input", "parameters": {"selector": "[data-browser-id=\'5\']", "value": "your text here"}}',
      });
    }
    return this.browserService.fillInput(parameters.selector, String(parameters.value));
  }

  private executeFillByLabel(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.label) {
      return Promise.resolve({
        success: false,
        error: 'fill_by_label requires "label" parameter (e.g., "Email", "Name", "Phone")',
      });
    }
    if (parameters.value === undefined || parameters.value === null || parameters.value === '') {
      return Promise.resolve({
        success: false,
        error:
          'fill_by_label requires "value" parameter - the text to enter. Example: {"tool": "fill_by_label", "parameters": {"label": "Email", "value": "user@example.com"}}',
      });
    }
    return this.browserService.fillInputByLabel(parameters.label, String(parameters.value));
  }

  private executeUploadFile(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.selector && !parameters.label) {
      return Promise.resolve({
        success: false,
        error: 'upload_file requires "selector" or "label" parameter',
      });
    }
    if (!parameters.filePath && !parameters.file_path) {
      return Promise.resolve({
        success: false,
        error: 'upload_file requires "filePath" parameter - path to the file to upload',
      });
    }
    const filePath = parameters.filePath || parameters.file_path;
    // Check if browserService has uploadFileByLabel method
    if (parameters.label && typeof (this.browserService as any).uploadFileByLabel === 'function') {
      return (this.browserService as any).uploadFileByLabel(parameters.label, filePath);
    }
    return this.browserService.uploadFile(parameters.selector, filePath);
  }

  private executeGetScreenshot(parameters: Record<string, any>): Promise<ToolResult> {
    const quality = parameters.quality || 80;
    const blackWhiteMode = parameters.blackWhiteMode || false;
    return this.browserService.getScreenshot(quality, blackWhiteMode);
  }

  private executeGetPageContent(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.format) {
      return Promise.resolve({
        success: false,
        error: 'get_page_content requires "format" parameter (html, text, or accessibility)',
      });
    }
    return this.browserService.getPageContent(parameters.format);
  }

  private executeScroll(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.direction) {
      return Promise.resolve({
        success: false,
        error: 'scroll requires "direction" parameter (up or down)',
      });
    }
    return this.browserService.scroll(parameters.direction, parameters.amount);
  }

  private executePressKey(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.key) {
      return Promise.resolve({
        success: false,
        error: 'press_key requires "key" parameter (e.g., Enter, Tab, Escape)',
      });
    }
    return this.browserService.pressKey(parameters.key);
  }

  private executeWait(parameters: Record<string, any>): Promise<ToolResult> {
    if (!parameters.type) {
      return Promise.resolve({
        success: false,
        error: 'wait requires "type" parameter (time or selector)',
      });
    }
    if (!parameters.value) {
      return Promise.resolve({
        success: false,
        error: 'wait requires "value" parameter (ms for time, CSS selector for selector)',
      });
    }
    return this.browserService.wait(parameters.type, parameters.value);
  }

  private executeGetFormFields(): Promise<ToolResult> {
    return this.browserService.getFormFields();
  }

  private executeGetElementContent(parameters: Record<string, any>): Promise<ToolResult> {
    const selector = parameters.selector;
    return this.browserService.getElementContent(selector);
  }

  private executeTaskComplete(parameters: Record<string, any>): Promise<ToolResult> {
    if (parameters.success === undefined) {
      return Promise.resolve({
        success: false,
        error: 'task_complete requires "success" parameter (true or false)',
      });
    }
    return Promise.resolve({ success: true, data: parameters });
  }
}
