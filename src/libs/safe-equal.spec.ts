import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {safeEqual} from './safe-equal';

describe('safeEqual', () => {
  it('accepts only the exact value', () => {
    assert.equal(safeEqual('secret', 'secret'), true);
    assert.equal(safeEqual('Secret', 'secret'), false);
  });

  it('compares values of different length without throwing', () => {
    assert.equal(safeEqual('', 'secret'), false);
    assert.equal(safeEqual('secret and more', 'secret'), false);
  });
});
