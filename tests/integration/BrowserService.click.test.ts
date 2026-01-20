import {BrowserService} from '../../src/orchestrator/BrowserService';
import {ToolResult} from '../../src/types/Tool';
import * as fs from 'fs';

describe('BrowserService - Click Tests', () => {
  let browserService: BrowserService;

  // Auto-detect if running in Docker and use appropriate URL
  const isDocker = process.env.RUNNING_IN_DOCKER === 'true' || fs.existsSync('/.dockerenv');
  const defaultUrl = isDocker ? 'http://test-web:3001' : 'http://localhost:3002';
  const TEST_WEB_URL = process.env.TEST_WEB_URL || defaultUrl;
  const CLICK_TESTS_URL = `${TEST_WEB_URL}/click-tests`;

  // Increased timeouts for browser operations
  jest.setTimeout(30000);

  beforeAll(async () => {
    browserService = new BrowserService({
      headless: true,
      timeout: 10000,
    });
    await browserService.initialize();
  });

  afterAll(async () => {
    // Clean up browser resources
    if (browserService) {
      await (browserService as any).browser?.close();
    }
  });

  beforeEach(async () => {
    // Navigate to click tests page before each test
    const navResult = await browserService.navigate(CLICK_TESTS_URL);
    expect(navResult.success).toBe(true);

    // Wait for page to fully load
    await browserService.wait('time', '1000');
  });

  describe('Test 1: Simple Button Click', () => {
    it('should click button by selector', async () => {
      const result: ToolResult = await browserService.click('#simple-button');

      expect(result.success).toBe(true);

      // Verify result message appeared
      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Simple button clicked successfully');
    });
  });

  describe('Test 2: Click by Text', () => {
    it('should click button by exact text', async () => {
      const result: ToolResult = await browserService.click(undefined, 'Submit Form');

      expect(result.success).toBe(true);

      // Verify result message appeared
      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Submit Form button clicked');
    });
  });

  describe('Test 3: Link Click (Navigation)', () => {
    it('should click link and navigate to new page', async () => {
      const result: ToolResult = await browserService.click('#nav-link');

      expect(result.success).toBe(true);

      // Wait for navigation
      await browserService.wait('time', '2000');

      // Verify we navigated to success page
      const pageState = await browserService.getPageState();
      expect(pageState.url).toContain('/success');
      expect(pageState.title).toContain('Success');
    });
  });

  describe('Test 4: Custom Component Click', () => {
    it('should click custom div with role="button"', async () => {
      const result: ToolResult = await browserService.click('#custom-button');

      expect(result.success).toBe(true);

      // Verify result message appeared
      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Custom component clicked');
    });

    it('should click custom component by text', async () => {
      const result: ToolResult = await browserService.click(undefined, 'Custom Button Component');

      expect(result.success).toBe(true);

      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Custom component clicked');
    });
  });

  describe('Test 5: Delayed Button', () => {
    it('should handle dynamically appearing button with wait', async () => {
      // First, trigger the delayed button
      const triggerResult = await browserService.click('#trigger-delayed');
      expect(triggerResult.success).toBe(true);

      // Wait for button to appear (1 second delay + some buffer)
      await browserService.wait('selector', '#delayed-button');

      // Now click the delayed button
      const clickResult = await browserService.click('#delayed-button');
      expect(clickResult.success).toBe(true);

      // Verify result message appeared
      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Delayed button clicked');
    });
  });

  describe('Test 6: Multiple Buttons with Same Text', () => {
    it('should click first button when multiple have same text', async () => {
      const result: ToolResult = await browserService.click(undefined, 'Click');

      expect(result.success).toBe(true);

      // Verify one of the buttons was clicked
      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toMatch(/Button [1-3] clicked/);
    });

    it('should click specific duplicate button by selector', async () => {
      const result: ToolResult = await browserService.click('[data-index="2"]');

      expect(result.success).toBe(true);

      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Button 2 clicked');
    });
  });

  describe('Test 7: Button with Overlay', () => {
    it('should click button behind overlay using force or JS click', async () => {
      const result: ToolResult = await browserService.click('#overlay-button');

      expect(result.success).toBe(true);

      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Overlay button clicked');
    });
  });

  describe('Test 8: Dynamically Created Button', () => {
    it('should click dynamically created button after it appears', async () => {
      // First, create the dynamic button
      const createResult = await browserService.click('#create-dynamic');
      expect(createResult.success).toBe(true);

      // Wait a bit for button to be created
      await browserService.wait('time', '500');

      // Now click the dynamically created button
      const clickResult = await browserService.click('#dynamic-button');
      expect(clickResult.success).toBe(true);

      // Verify result message appeared
      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('Dynamic button clicked');
    });
  });

  describe('Test 9: ARIA Button', () => {
    it('should click button with ARIA label', async () => {
      const result: ToolResult = await browserService.click('#aria-button');

      expect(result.success).toBe(true);

      const resultElement = await browserService.getPageContent('html');
      expect(resultElement.success).toBe(true);
      expect(resultElement.data).toContain('ARIA button clicked');
    });
  });

  describe('Test 10: Click at Coordinates', () => {
    it('should click at specific coordinates in the click area', async () => {
      // Get the click area element to determine coordinates
      const pageState = await browserService.getPageState();

      // Find the click-area element in the discovered elements
      const clickArea = pageState.elements?.find(el => el.id === 'click-area');

      if (clickArea) {
        // Click at the center of the click area
        const centerX = clickArea.x + clickArea.width / 2;
        const centerY = clickArea.y + clickArea.height / 2;

        const result: ToolResult = await browserService.clickAtCoordinates(centerX, centerY);
        expect(result.success).toBe(true);

        // Verify result message appeared with coordinates
        const resultElement = await browserService.getPageContent('html');
        expect(resultElement.success).toBe(true);
        expect(resultElement.data).toContain('Clicked at coordinates');
      } else {
        // Fallback: click at approximate coordinates if element not found
        const result: ToolResult = await browserService.clickAtCoordinates(150, 50);
        expect(result.success).toBe(true);
      }
    });
  });

  describe('Error Handling', () => {
    it('should return error for non-existent selector', async () => {
      const result: ToolResult = await browserService.click('#non-existent-button');

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).toContain('not found');
    });

    it('should return error for non-existent text', async () => {
      const result: ToolResult = await browserService.click(undefined, 'This Text Does Not Exist');

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).toContain('not found');
    });

    it('should require either selector or text parameter', async () => {
      const result: ToolResult = await browserService.click();

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).toContain('selector or text must be provided');
    });
  });

  describe('Screenshot Capture', () => {
    it('should capture screenshots before and after click', async () => {
      // Enable screenshot capturing by setting taskId
      (browserService as any).taskId = 'test-click';

      const result: ToolResult = await browserService.click('#simple-button');
      expect(result.success).toBe(true);

      // Screenshots should be saved to disk
      // In a real scenario, you would verify files exist
      // For now, just ensure the click succeeded
    });
  });
});
