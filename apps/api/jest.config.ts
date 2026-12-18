import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  moduleFileExtensions: ['ts', 'js', 'json'],
  // `**/` evita el bug de Jest 29 con rutas `.worktrees/` en Windows.
  testMatch: ['**/src/**/*.spec.ts'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/main.ts',
    '!src/**/*.module.ts',
    '!src/**/*.dto.ts',
    '!src/**/*.fixture.ts',
    '!src/application/ports/**',
    '!src/infrastructure/persistence/prisma.service.ts',
  ],
  coverageDirectory: 'coverage',
  moduleNameMapper: {
    '^@vitalflow/shared$': '<rootDir>/../../packages/shared/src/index.ts',
    '^@vitalflow/shared/(.*)$': '<rootDir>/../../packages/shared/src/$1',
  },
  coverageThreshold: {
    global: {
      branches: 45,
      functions: 70,
      lines: 70,
      statements: 70,
    },
  },
};

export default config;
