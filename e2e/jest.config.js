module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/specs/**/*.e2e.test.js'],
  // Each spec runs CodeceptJS and then polls ReportPortal.
  testTimeout: 180000,
  maxWorkers: 1,
};
