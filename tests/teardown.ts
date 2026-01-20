export default async function globalTeardown() {
  console.log('\n🧹 Cleaning up test environment...\n');

  // Add any cleanup logic here if needed
  // For example, stopping test servers, cleaning up test files, etc.

  console.log('✓ Test environment cleanup complete!\n');
}
