import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {brotliDecompressSync, gunzipSync} from 'node:zlib';

import {compressAndEncodeBrotli, compressAndEncodeGzip} from '../src/libs/compress';

describe('compress', () => {
  const payload = JSON.stringify({items: Array.from({length: 50}, (_unused, index) => ({index, name: 'ñandú'}))});

  it('gzip output is Base64 that decompresses back to the input', async () => {
    const encoded = await compressAndEncodeGzip(payload);

    assert.equal(gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'), payload);
    assert.ok(encoded.length < payload.length);
  });

  it('brotli output is Base64 that decompresses back to the input', async () => {
    const encoded = await compressAndEncodeBrotli(payload);

    assert.equal(brotliDecompressSync(Buffer.from(encoded, 'base64')).toString('utf8'), payload);
  });
});
