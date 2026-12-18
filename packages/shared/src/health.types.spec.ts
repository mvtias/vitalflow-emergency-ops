import { SHARED_PACKAGE_NAME } from './index';

describe('@vitalflow/shared', () => {
  it('exporta la constante de identidad del paquete', () => {
    expect(SHARED_PACKAGE_NAME).toBe('@vitalflow/shared');
  });
});
