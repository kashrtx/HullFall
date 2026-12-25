import { expect, it } from 'vitest';
import { Ocean } from './Ocean';
import { WaveField } from './Waves';

it('constructs the ocean and rain shader graph during startup', () => {
  const ocean = new Ocean(new WaveField(), { resolution: 32 });
  expect(ocean.mesh.material).toBeDefined();
});
