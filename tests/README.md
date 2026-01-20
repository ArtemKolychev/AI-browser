# BrowserService Integration Tests

This directory contains integration tests for the BrowserService class, which is responsible for browser automation using Playwright.

## Test Environment

The tests use a dummy web application (`test-web`) that runs in a separate Docker container. This web application contains various test scenarios that emulate real-world behavior including:

- Simple button clicks
- Text-based element selection
- Navigation and links
- Custom components (divs with role="button")
- Delayed/dynamic elements
- Multiple elements with the same text
- Buttons behind overlays
- ARIA labels
- Coordinate-based clicks

## Prerequisites

Before running the tests, ensure you have:

1. **Docker and Docker Compose installed** (for running test-web service)
2. **Node.js 18+** installed
3. **Dependencies installed**: `npm install`

## Running Tests

### Option 1: Using Docker Compose (Recommended)

Start both services:

```bash
docker-compose up -d
```

Run tests inside the Docker container:

```bash
npm run test:docker
```

**Important**: When running tests from an IDE (IntelliJ, WebStorm) that's connected to the Docker container, the test process may cause the container to stop after tests complete (exit code 137). This is because Jest exits the Node.js process, which stops the dev server running in the container.

**Solution**: Run tests from your local machine (not inside Docker) while keeping the services running in Docker:

```bash
# Keep services running
docker-compose up -d

# Run tests locally (requires Node.js installed)
npm test
```

### Option 2: Local Development (No Docker)

Start the test web server:

```bash
docker-compose up test-web
```

In another terminal, run the tests locally:

```bash
npm test
```

### Option 2: Running Test Web Server Locally

If you prefer not to use Docker:

```bash
# Terminal 1: Start test web server
cd test-web
npm install
npm start
```

```bash
# Terminal 2: Run tests
export TEST_WEB_URL=http://localhost:3001
npm test
```

### Running Specific Tests

Run only click tests:

```bash
npm test -- BrowserService.click.test.ts
```

Run tests in watch mode:

```bash
npm test -- --watch
```

Run tests with coverage:

```bash
npm test -- --coverage
```

## Test Structure

### Integration Tests

Located in `tests/integration/`, these tests interact with real browser instances and the test web application.

- **BrowserService.click.test.ts**: Tests for click functionality including:
  - Simple button clicks by selector
  - Clicking by text content
  - Link navigation
  - Custom components
  - Delayed/dynamic elements
  - Multiple elements with same text
  - Overlays
  - ARIA labels
  - Coordinate clicks
  - Error handling

## Test Web Application

The test web application is located in `test-web/` directory:

- **Server**: Express.js server running on port 3001 (mapped to 3002 in Docker)
- **Pages**:
  - `/` - Home page with links to test pages
  - `/click-tests` - Comprehensive click test scenarios
  - `/success` - Simple page for navigation testing

### Test Web Features

The test web emulates real-world behavior:

- **JavaScript interactions**: Buttons trigger JS event handlers
- **Delays**: Some elements appear after delays (simulating dynamic content)
- **Navigation**: Links that navigate to different pages
- **Custom components**: Non-standard clickable elements
- **Event handlers**: Click events that modify the DOM

## Configuration

### Environment Variables

- `TEST_WEB_URL`: URL of the test web server (default: `http://localhost:3002`)
- `BROWSER_HEADLESS`: Run browser in headless mode (default: `true`)

### Jest Configuration

Configuration is in `jest.config.js`:

- **Timeout**: 30 seconds per test (browser operations can be slow)
- **Setup**: `tests/setup.ts` checks test-web availability
- **Teardown**: `tests/teardown.ts` cleanup
- **Transform**: Uses `ts-jest` for TypeScript support

## Troubleshooting

### Container exits with code 137 after tests

**Symptom**: Container `ai-browser-1` stops with "exited with code 137" after tests complete.

**Cause**: When running tests from an IDE connected to the Docker container, Jest exits the Node.js process after test completion, which kills the dev server and stops the container.

**Solutions**:
1. **Run tests locally** (recommended): Keep Docker running for test-web, but run tests on your host machine:
   ```bash
   docker-compose up -d test-web
   npm test
   ```

2. **Use dedicated test command**: Run tests via docker-compose exec:
   ```bash
   docker-compose up -d
   npm run test:docker
   ```

3. **Run tests in separate container**: Don't run tests in the same container as the dev server

Exit code 137 = 128 + 9 (SIGKILL), meaning the process was forcefully terminated.

### Test web server not available

If tests fail with "Test web server is not available":

1. Check if test-web container is running: `docker-compose ps`
2. Check test-web logs: `docker-compose logs test-web`
3. Manually verify: `curl http://localhost:3002/`

### Playwright browser not installed

If tests fail with Playwright errors:

```bash
npx playwright install chromium
```

### Tests timing out

If tests are timing out:

1. Increase test timeout in `jest.config.js`
2. Check browser is not hanging (try headless: false for debugging)
3. Ensure test-web server is responding quickly

### Port conflicts

If port 3002 is already in use:

1. Change the port mapping in `docker-compose.yml`
2. Update `TEST_WEB_URL` environment variable

## Adding New Tests

To add new test scenarios:

1. **Create test page**: Add HTML page to `test-web/pages/`
2. **Add route**: Update `test-web/server.js` with new route
3. **Write test**: Create test file in `tests/integration/`
4. **Run test**: `npm test -- your-new-test.test.ts`

### Example Test Template

```typescript
import { BrowserService } from '../../src/orchestrator/BrowserService';
import { ToolResult } from '../../src/types/Tool';

describe('BrowserService - Your Feature', () => {
  let browserService: BrowserService;
  const TEST_WEB_URL = process.env.TEST_WEB_URL || 'http://localhost:3002';

  jest.setTimeout(30000);

  beforeAll(async () => {
    browserService = new BrowserService({ headless: true });
    await browserService.initialize();
  });

  afterAll(async () => {
    await (browserService as any).browser?.close();
  });

  beforeEach(async () => {
    await browserService.navigate(`${TEST_WEB_URL}/your-test-page`);
    await browserService.wait('time', '1000');
  });

  it('should test your feature', async () => {
    // Your test logic here
  });
});
```

## CI/CD Integration

For CI/CD pipelines:

```yaml
# Example GitHub Actions workflow
- name: Start test web server
  run: docker-compose up -d test-web

- name: Wait for test web
  run: |
    timeout 30 bash -c 'until curl -f http://localhost:3002; do sleep 1; done'

- name: Run tests
  run: npm test

- name: Stop test web server
  run: docker-compose down
```

## Best Practices

1. **Always wait for page load**: Use `wait()` after navigation
2. **Check results**: Verify expected DOM changes after actions
3. **Clean state**: Each test should be independent
4. **Timeouts**: Be generous with timeouts for CI environments
5. **Screenshots**: Enable debug mode to save screenshots on failures
6. **Isolation**: Don't rely on test execution order

## Future Improvements

Potential areas for expansion:

- [ ] Tests for `fillInput()` with various input types
- [ ] Tests for `uploadFile()` functionality
- [ ] Tests for `scroll()` behavior
- [ ] Tests for `pressKey()` with keyboard shortcuts
- [ ] Tests for `wait()` with different conditions
- [ ] Tests for `getPageContent()` in different formats
- [ ] Tests for error recovery scenarios
- [ ] Performance benchmarks
- [ ] Visual regression tests
