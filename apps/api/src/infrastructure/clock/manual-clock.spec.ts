import { InvalidDurationError } from '../../domain/errors';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { ManualClock } from './manual-clock';

describe('Reloj manual', () => {
  const start = ClinicalTime.parse('2030-01-15T08:00');

  it('debe entregar el instante configurado sin consultar la hora del sistema', () => {
    const spy = jest.spyOn(Date, 'now');
    const clock = new ManualClock(start);
    expect(clock.now().toString()).toBe('2030-01-15T08:00');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('debe avanzar por minutos y hasta un instante', () => {
    const clock = new ManualClock(start);
    clock.advanceMinutes(65);
    expect(clock.now().toString()).toBe('2030-01-15T09:05');
    clock.advanceTo(ClinicalTime.parse('2030-01-15T11:00'));
    expect(clock.now().toString()).toBe('2030-01-15T11:00');
    clock.advanceTo(ClinicalTime.parse('2030-01-15T11:00'));
    expect(clock.now().toString()).toBe('2030-01-15T11:00');
  });

  it('no debe retroceder', () => {
    const clock = new ManualClock(start);
    expect(() => clock.advanceMinutes(-1)).toThrow(InvalidDurationError);
    expect(() => clock.advanceTo(ClinicalTime.parse('2030-01-15T07:59'))).toThrow(
      InvalidDurationError,
    );
    expect(clock.now()).toBe(start);
  });
});
