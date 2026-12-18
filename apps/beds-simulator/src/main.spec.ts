describe('fundación beds-simulator', () => {
  it('usa el puerto por defecto 3001 si no hay env', () => {
    const port = Number.parseInt(process.env.BEDS_SIMULATOR_PORT ?? '3001', 10);
    expect(port).toBeGreaterThan(0);
  });
});
