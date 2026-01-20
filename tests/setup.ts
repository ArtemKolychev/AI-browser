import {exec} from 'child_process';
import {promisify} from 'util';
import * as fs from 'fs';

const execAsync = promisify(exec);

export default async function globalSetup() {
  // Only run setup when explicitly executing tests
  if (process.env.npm_lifecycle_event !== 'test' && !process.argv.includes('jest')) {
    console.log('⏭️  Skipping test setup (not running tests)\n');
    return;
  }

  console.log('\n🚀 Starting test environment setup...\n');

  try {
    // Check if test-web service is running
    // When running inside Docker, use Docker network hostname
    // When running locally, use localhost
    const isDocker = process.env.RUNNING_IN_DOCKER === 'true' || fs.existsSync('/.dockerenv');
    const defaultUrl = isDocker ? 'http://test-web:3001' : 'http://localhost:3002';
    const testWebUrl = process.env.TEST_WEB_URL || defaultUrl;

    console.log(`Running in Docker: ${isDocker}`);
    console.log(`Checking if test web server is available at ${testWebUrl}...`);

    // Try to ping the test web server
    const maxRetries = 30;
    let retries = 0;
    let isReady = false;

    while (retries < maxRetries && !isReady) {
      try {
        const response = await fetch(testWebUrl);
        if (response.ok) {
          isReady = true;
          console.log('✓ Test web server is ready!\n');
        }
      } catch (error) {
        retries++;
        console.log(`Waiting for test web server... (attempt ${retries}/${maxRetries})`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    if (!isReady) {
      console.error('❌ Test web server is not available after 30 seconds');
      console.error('Please ensure the test-web service is running:');
      console.error('  docker-compose up test-web');
      console.error('Or run it locally:');
      console.error('  cd test-web && npm install && npm start');

      // Don't throw error during npm install or when not explicitly running tests
      if (process.env.npm_lifecycle_event === 'test') {
        throw new Error('Test web server is not available');
      } else {
        console.warn('⚠️ Skipping test setup validation (not running tests)');
        return;
      }
    }

    // Install Playwright browsers if needed
    console.log('Installing Playwright browsers...');
    try {
      await execAsync('npx playwright install chromium');
      console.log('✓ Playwright browsers installed\n');
    } catch (error) {
      console.warn('Warning: Failed to install Playwright browsers:', error);
    }

    console.log('✓ Test environment setup complete!\n');
  } catch (error) {
    console.error('❌ Failed to setup test environment:', error);
    throw error;
  }
}
