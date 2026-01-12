export const AVAILABLE_TOOL_NAMES = [
  'navigate',
  'click',
  'fill_input',
  'upload_file',
  'get_screenshot',
  'get_page_content',
  'scroll',
  'press_key',
  'wait',
  'task_complete',
  'fill_by_label',
] as const;

export type ToolName = (typeof AVAILABLE_TOOL_NAMES)[number];

export interface ToolParameter {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object';
  description: string;
  required: boolean;
}

export interface ToolDefinition {
  name: ToolName;
  description: string;
  parameters: ToolParameter[];
}

export interface ToolCall {
  tool: ToolName;
  parameters: Record<string, any>;
  reasoning?: string;
}

export interface ToolResult {
  success: boolean;
  data?: any;
  error?: string;
  screenshot?: string;
}

// Available tools
export const AVAILABLE_TOOLS: ToolDefinition[] = [
  {
    name: 'navigate',
    description: 'Navigate to a URL',
    parameters: [
      { name: 'url', type: 'string', description: 'The URL to navigate to', required: true },
    ],
  },
  {
    name: 'click',
    description: 'Click on an element using CSS selector or text content',
    parameters: [
      {
        name: 'selector',
        type: 'string',
        description: 'CSS selector of the element',
        required: false,
      },
      {
        name: 'text',
        type: 'string',
        description: 'Text content to find and click',
        required: false,
      },
    ],
  },
  {
    name: 'fill_input',
    description: 'Fill an input field with a value',
    parameters: [
      {
        name: 'selector',
        type: 'string',
        description: 'CSS selector of the input field',
        required: true,
      },
      { name: 'value', type: 'string', description: 'Value to fill in the field', required: true },
    ],
  },
  {
    name: 'upload_file',
    description: 'Upload a file to a file input element',
    parameters: [
      {
        name: 'selector',
        type: 'string',
        description: 'CSS selector of the file input',
        required: true,
      },
      {
        name: 'filePath',
        type: 'string',
        description: 'Path to the file on the agent',
        required: true,
      },
    ],
  },
  {
    name: 'get_screenshot',
    description: 'Take a screenshot of the current page and return it as an image to the LLM',
    parameters: [
      {
        name: 'quality',
        type: 'number',
        description: 'Image quality (1-100). Lower values reduce token usage. Default: 80',
        required: false,
      },
      {
        name: 'blackWhiteMode',
        type: 'boolean',
        description: 'Convert to black and white to reduce token usage. Default: false',
        required: false,
      },
    ],
  },
  {
    name: 'get_page_content',
    description: 'Get page HTML, text, or accessibility tree',
    parameters: [
      {
        name: 'format',
        type: 'string',
        description: 'Format: html, text, or accessibility',
        required: true,
      },
    ],
  },
  {
    name: 'scroll',
    description: 'Scroll the page',
    parameters: [
      { name: 'direction', type: 'string', description: 'Direction: up or down', required: true },
      { name: 'amount', type: 'number', description: 'Amount in pixels', required: false },
    ],
  },
  {
    name: 'press_key',
    description: 'Press a keyboard key',
    parameters: [
      {
        name: 'key',
        type: 'string',
        description: 'Key to press (Enter, Escape, etc.)',
        required: true,
      },
    ],
  },
  {
    name: 'wait',
    description: 'Wait for a specified time or element',
    parameters: [
      { name: 'type', type: 'string', description: 'Wait type: time or selector', required: true },
      { name: 'value', type: 'string', description: 'Time in ms or CSS selector', required: true },
    ],
  },
  {
    name: 'task_complete',
    description: 'Mark the task as completed',
    parameters: [
      {
        name: 'success',
        type: 'boolean',
        description: 'Whether the task succeeded',
        required: true,
      },
      { name: 'message', type: 'string', description: 'Completion message', required: true },
      { name: 'data', type: 'object', description: 'Optional result data', required: false },
    ],
  },
  {
    name: 'fill_by_label',
    description: 'Fill an input field by label',
    parameters: [
      { name: 'label', type: 'string', description: 'Label text', required: true },
      { name: 'value', type: 'string', description: 'Value to fill', required: true },
    ],
  },
];
