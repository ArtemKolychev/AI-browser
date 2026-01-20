# Quick Start - Running Tests

## For Local Development (Recommended)

### Step 1: Start test-web server

```bash
docker-compose up -d test-web
```

Wait for it to be ready (should take ~5-10 seconds).

### Step 2: Run tests locally

```bash
npm test
```

This will:
- Use your local Node.js and dependencies
- Connect to test-web at `http://localhost:3002`
- Run all tests with proper output

### Step 3: Stop test-web when done

```bash
docker-compose stop test-web
```

## Using the Automated Script

```bash
./run-tests.sh
```

This handles everything automatically:
- Starts test-web
- Waits for it to be ready
- Runs tests
- Asks if you want to stop test-web

## Running Tests Inside Docker Container

If you want to run tests inside the ai-browser container:

```bash
# Start both containers
docker-compose up -d test-web ai-browser

# Run tests inside ai-browser container
docker-compose exec ai-browser npm test

# The container will auto-detect Docker environment and use http://test-web:3001
```

## Troubleshooting

### "Test web server is not available"

```bash
# Check if test-web is running
docker-compose ps test-web

# Check test-web logs
docker-compose logs test-web

# Restart test-web
docker-compose restart test-web
```

### "Port 3002 already in use"

```bash
# Find what's using the port
lsof -i :3002

# Or use a different port in docker-compose.yml
ports:
  - "3003:3001"

# Then set TEST_WEB_URL
TEST_WEB_URL=http://localhost:3003 npm test
```

### Tests hang or timeout

```bash
# Make sure test-web is responding
curl http://localhost:3002/

# Check browser processes
ps aux | grep chromium

# Kill hanging browsers
pkill -9 chromium
```

## Environment Variables

- `TEST_WEB_URL` - Override test-web URL (default: auto-detected)
- `BROWSER_HEADLESS` - Show browser window (default: true)
- `RUNNING_IN_DOCKER` - Force Docker mode (auto-detected)

## Examples

```bash
# Run specific test file
npm test -- BrowserService.click.test.ts

# Run tests with visible browser
BROWSER_HEADLESS=false npm test

# Run tests in watch mode
npm test -- --watch

# Run with coverage
npm test -- --coverage

# Run specific test
npm test -- -t "should click button by selector"
```
