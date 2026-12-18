import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/**/*.integration-spec.ts'],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: {
          esModuleInterop: true,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          strict: true,
        },
      },
    ],
  },
  moduleNameMapper: {
    '^@vitalflow/shared$': '<rootDir>/../packages/shared/src/index.ts',
    '^@vitalflow/shared/(.*)$': '<rootDir>/../packages/shared/src/$1',
  },
  // Integration suite for scaffolding; full E2E with DB is optional until compose is up.
  testTimeout: 30000,
};

export default config;
