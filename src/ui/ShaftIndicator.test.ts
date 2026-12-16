import { expect, it } from 'vitest';
import { shaftReport } from './ShaftIndicator';
import { Propulsion } from '../sim/Propulsion';

it('keeps turbine drive distinct from a spinning shaft after steam is cut', () => {
  const p = new Propulsion();
  const whole = { share: 1, imbalance: 0, shaking: false, left: [1, 1, 1] };
  p.setImmediate('FULL_AHEAD');
  expect(shaftReport(whole, p.turbineEngaged, p.turbineRpm).motion).toBe('Engaged');
  p.engines.port.rpm = -1;
  expect(shaftReport(whole, p.turbineEngaged, p.turbineRpm).motion).toBe('Coasting');
  p.setImmediate('FULL_ASTERN');
  expect(shaftReport(whole, p.turbineEngaged, p.turbineRpm).motion).toBe('Idle');
});

it('distinguishes a torn blade, a missing blade under load, and a lost propeller', () => {
  const broken = { share: 0.65, imbalance: 1, shaking: true, left: [1, 1, 0] };
  expect(shaftReport(broken, true, 65).condition).toBe('Blade lost · Vibrating');
  expect(shaftReport({ ...broken, shaking: false }, false, 0).condition).toBe('Blade lost · Unbalanced');
  expect(shaftReport({ ...broken, left: [1, 1, 0.4] }, true, 60).condition).toContain('Damaged');
  expect(shaftReport({ ...broken, share: 0 }, true, 60)).toMatchObject({ motion: 'No thrust', condition: 'Missing' });
});
