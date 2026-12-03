import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serviceUrls } from './server.ts';

test('a release build talks to the F&B https address, both services through it', () => {
  assert.deepEqual(serviceUrls('https://fandb.example.com/fandb/', '192.168.1.5'), {
    auth: 'https://fandb.example.com/fandb/api/v1',
    organization: 'https://fandb.example.com/fandb/api/v1',
  });
});

test('a plain http address is never used: only the development stack is reached over http', () => {
  assert.deepEqual(serviceUrls('http://fandb.example.com/fandb', '192.168.1.5'), {
    auth: 'http://192.168.1.5:4001/api/v1',
    organization: 'http://192.168.1.5:4003/api/v1',
  });
  assert.deepEqual(serviceUrls(undefined, undefined), {
    auth: 'http://localhost:4001/api/v1',
    organization: 'http://localhost:4003/api/v1',
  });
});
