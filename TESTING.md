# Testing Guide for AI Browser Agent

This document describes the automated testing infrastructure for the BrowserService component.

## Overview

The testing system consists of:

1. **Dummy Web Application** (`test-web/`) - A lightweight Express server with test pages
2. **Integration Tests** (`tests/integration/`) - Jest-based tests for BrowserService
3. **Test Runner** (`run-tests.sh`) - Automated script for running tests
4. **Docker Integration** - Test web runs in a separate container

## Quick Start

### Option 2: Manual Setup

```bash
# Terminal 1: Start test web server
docker-compose up test-web

# Terminal 2: Run tests
npm test
```

### Option 3: Local Development (No Docker)

```bash
# Terminal 1: Start test web locally
cd test-web
npm install
npm start

# Terminal 2: Run tests with custom URL
TEST_WEB_URL=http://localhost:3001 npm test
```

## Test Web Application

### Architecture

The test web application is a simple Express server that serves static HTML pages with various test scenarios:

```
test-web/
├── server.js              # Express server
├── pages/
│   ├── index.html         # Home page with navigation
│   └── click-tests.html   # Click test scenarios
├── Dockerfile             # Docker configuration
└── package.json           # Dependencies
```

### Features

The test web emulates real-world web behavior:

- **JavaScript Events**: All buttons trigger JavaScript event handlers
- **Delays**: Some elements appear with delays (1 second)
- **Navigation**: Links that navigate to different pages
- **Dynamic Content**: Elements created dynamically via JavaScript
- **Custom Components**: Non-standard clickable elements (divs with role="button")
- **Overlays**: Elements that require special handling (behind overlays)
- **ARIA**: Accessibility labels and attributes

### Test Scenarios

#### Page: `/click-tests`

Contains 10 different test scenarios:

1. **Simple Button Click** - Basic button with ID
2. **Click by Text** - Button identified by text content
3. **Link Navigation** - Link that navigates to another page
4. **Custom Component** - Div with role="button"
5. **Delayed Button** - Button that appears after 1 second
6. **Duplicate Buttons** - Multiple buttons with same text
7. **Overlay Button** - Button behind semi-transparent overlay
8. **Dynamic Button** - Button created via JavaScript
9. **ARIA Button** - Button with aria-label
10. **Coordinate Click** - Click at specific coordinates

Each scenario:
- Has a visual result indicator (shows success message)
- Tests multiple strategies in BrowserService
- Emulates real-world complexity

## Test Suite

### File: `tests/integration/BrowserService.click.test.ts`

Comprehensive test suite for the `click()` method of BrowserService:

#### Test Groups

1. **Simple Clicks** - Basic selector-based clicks
2. **Text-based Clicks** - Finding elements by text content
3. **Navigation** - Following links
4. **Custom Components** - Non-standard elements
5. **Dynamic Elements** - Elements that appear with delays
6. **Multiple Elements** - Handling duplicate elements
7. **Overlays** - Elements requiring special handling
8. **ARIA** - Accessibility labels
9. **Coordinates** - Position-based clicking
10. **Error Handling** - Invalid selectors/text

#### Test Statistics

- **Total Tests**: ~15 test cases
- **Coverage**: All click strategies in BrowserService
- **Timeout**: 30 seconds per test
- **Assertions**: Success status + DOM verification

### Test Configuration

#### `jest.config.js`

```javascript
{
  preset: 'ts-jest',
  testEnvironment: 'node',
  testTimeout: 30000,
  globalSetup: './tests/setup.ts',
  globalTeardown: './tests/teardown.ts'
}
```

#### `tests/setup.ts`

- Checks test-web availability (30 second timeout)
- Installs Playwright browsers if needed
- Provides clear error messages if setup fails

#### `tests/teardown.ts`

- Cleanup after all tests complete

## Running Tests

### All Tests

```bash
npm test
```

### Specific Test File

```bash
npm test -- BrowserService.click.test.ts
```

### Watch Mode (for development)

```bash
npm test -- --watch
```

### With Coverage

```bash
npm test -- --coverage
```

### Verbose Output

```bash
npm test -- --verbose
```

### Specific Test Case

```bash
npm test -- -t "should click button by selector"
```

## Docker Integration

### Docker Compose Configuration

The `docker-compose.yml` includes a `test-web` service:

```yaml
test-web:
  build:
    context: ./test-web
    dockerfile: Dockerfile
  container_name: test-web
  ports:
    - "3002:3001"  # External:Internal
  networks:
    - ai-browser-network
  healthcheck:
    test: ["CMD", "wget", "--spider", "-q", "http://localhost:3001/"]
    interval: 10s
    timeout: 5s
    retries: 3
```

### Managing Test Web Container

```bash
# Start only test-web
docker-compose up test-web

# Start in background
docker-compose up -d test-web

# Check status
docker-compose ps test-web

# View logs
docker-compose logs -f test-web

# Stop
docker-compose stop test-web

# Remove
docker-compose down test-web
```

## Environment Variables

### `TEST_WEB_URL`

URL of the test web server (default: `http://localhost:3002`)

```bash
TEST_WEB_URL=http://localhost:3001 npm test
```

### `BROWSER_HEADLESS`

Run browser in headless mode (default: `true`)

```bash
BROWSER_HEADLESS=false npm test  # See browser window
```

## Troubleshooting

### Test Web Not Starting

**Problem**: Tests fail with "Test web server is not available"

**Solutions**:
```bash
# Check if container is running
docker-compose ps

# Check logs for errors
docker-compose logs test-web

# Restart container
docker-compose restart test-web

# Rebuild if needed
docker-compose up --build test-web
```

### Port Conflict

**Problem**: Port 3002 already in use

**Solutions**:
```bash
# Find what's using the port
lsof -i :3002

# Change port in docker-compose.yml
ports:
  - "3003:3001"  # Use different external port

# Update TEST_WEB_URL
TEST_WEB_URL=http://localhost:3003 npm test
```

### Playwright Not Installed

**Problem**: Tests fail with "Executable doesn't exist"

**Solution**:
```bash
npx playwright install chromium
```

### Tests Timing Out

**Problem**: Tests fail with timeout errors

**Solutions**:
```bash
# Increase timeout in jest.config.js
testTimeout: 60000  # 60 seconds

# Or set per test
jest.setTimeout(60000);

# Check if test-web is responding slowly
curl -w "@-" -o /dev/null -s http://localhost:3002/
```

### Browser Hanging

**Problem**: Browser doesn't close after tests

**Solution**:
```bash
# Kill all chromium processes
pkill -9 chromium

# Or restart Docker
docker-compose restart
```

## Best Practices

### Writing New Tests

1. **Use beforeEach for navigation**
   ```typescript
   beforeEach(async () => {
     await browserService.navigate(TEST_URL);
     await browserService.wait('time', '1000');
   });
   ```

2. **Verify both success and DOM changes**
   ```typescript
   const result = await browserService.click('#button');
   expect(result.success).toBe(true);

   const content = await browserService.getPageContent('html');
   expect(content.data).toContain('Success message');
   ```

3. **Use specific selectors**
   ```typescript
   // Good
   await browserService.click('#submit-button');

   // Less reliable
   await browserService.click('button');
   ```

4. **Wait for dynamic elements**
   ```typescript
   await browserService.click('#trigger');
   await browserService.wait('selector', '#dynamic-element');
   await browserService.click('#dynamic-element');
   ```

5. **Test error cases**
   ```typescript
   const result = await browserService.click('#non-existent');
   expect(result.success).toBe(false);
   expect(result.error).toContain('not found');
   ```

### Test Organization

- One test file per method (e.g., `BrowserService.click.test.ts`)
- Group related tests with `describe()`
- Use clear test names: "should [expected behavior]"
- Keep tests independent (no shared state)

### Performance Tips

- Use `headless: true` for faster execution
- Run tests in parallel when possible
- Mock external APIs if not testing integration
- Clean up browser instances in `afterAll`

## CI/CD Integration

### GitHub Actions Example

```yaml
name: Tests

on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest

    steps:
      - uses: actions/checkout@v2

      - name: Setup Node.js
        uses: actions/setup-node@v2
        with:
          node-version: '18'

      - name: Install dependencies
        run: npm install

      - name: Start test web
        run: docker-compose up -d test-web

      - name: Wait for test web
        run: |
          timeout 30 bash -c 'until curl -f http://localhost:3002; do sleep 1; done'

      - name: Run tests
        run: npm test

      - name: Stop services
        run: docker-compose down
```

### GitLab CI Example

```yaml
test:
  image: node:18
  services:
    - docker:dind
  before_script:
    - npm install
    - docker-compose up -d test-web
  script:
    - npm test
  after_script:
    - docker-compose down
```

## Future Improvements

### Planned Test Coverage

- [ ] `fillInput()` tests - various input types (text, email, password, number)
- [ ] `uploadFile()` tests - single and multiple files
- [ ] `scroll()` tests - up, down, custom amounts
- [ ] `pressKey()` tests - Enter, Escape, Tab, shortcuts
- [ ] `wait()` tests - time and selector conditions
- [ ] `getPageContent()` tests - html, text, accessibility formats
- [ ] `navigate()` tests - redirects, errors, timeouts
- [ ] `getFormFields()` tests - form discovery
- [ ] Error recovery tests - network failures, timeouts

### Enhancements

- [ ] Visual regression testing (screenshot comparison)
- [ ] Performance benchmarks
- [ ] Load testing (multiple concurrent tasks)
- [ ] Cross-browser testing (Firefox, WebKit)
- [ ] Mobile viewport testing
- [ ] Network condition simulation
- [ ] Cookie and localStorage tests
- [ ] Authentication flow tests

### Test Web Improvements

- [ ] Form submission page (for fillInput tests)
- [ ] File upload page
- [ ] Complex forms (multi-step, validation)
- [ ] Infinite scroll page
- [ ] Modal/dialog page
- [ ] Drag & drop page
- [ ] Keyboard navigation page

## Metrics

### Current Coverage

- **BrowserService.click()**: ✓ Fully covered (10 strategies)
- **BrowserService.fillInput()**: ⚠️ Not covered yet
- **BrowserService.navigate()**: ⚠️ Partial (basic navigation only)
- **Other methods**: ❌ Not covered

### Test Execution Time

- Setup: ~5-10 seconds (waiting for test-web)
- Per test: ~2-5 seconds
- Total suite: ~30-60 seconds

### Reliability

- Success rate: 100% (in stable environment)
- Flakiness: Low (deterministic test cases)
- False positives: None reported

## Resources

- [Jest Documentation](https://jestjs.io/docs/getting-started)
- [Playwright Documentation](https://playwright.dev/docs/intro)
- [Docker Compose Documentation](https://docs.docker.com/compose/)
- [tests/README.md](tests/README.md) - Detailed test documentation

## Support

For issues or questions:

1. Check the troubleshooting section above
2. Review test-web logs: `docker-compose logs test-web`
3. Review test output with verbose flag: `npm test -- --verbose`
4. Open an issue on GitHub with logs and error messages
