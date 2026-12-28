/*
 * Copyright 2025 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
/* eslint-disable consistent-return */
import assert from 'node:assert';
import esmock from 'esmock';

describe('Config', () => {
  it('Test postConfig has permission', async () => {
    const ctx = { key: '', aclCtx: { pathLookup: new Map([['test@example.com', []]]) } };
    const env = {};
    const req = {};

    const putKVCalled = [];
    const putKV = async (r, q, c) => {
      putKVCalled.push({ r, q, c });
      return 'called';
    };

    const hasPermission = (c, k, a, kw) => {
      if (k === 'CONFIG' && a === 'write' && kw === true) {
        return true;
      }
    };

    const { postConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/put.js': {
        default: putKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
      },
    });

    const res = await postConfig({ req, env, daCtx: ctx });
    assert.strictEqual(res, 'called');
    assert.deepStrictEqual(putKVCalled, [{ r: req, q: env, c: ctx }]);
  });

  it('Test getConfig has permission', async () => {
    const ctx = {};
    const env = {};

    const getKVCalled = [];
    const getKV = async (e, c) => {
      getKVCalled.push({ e, c });
      return 'called';
    };

    const hasPermission = (c, k, a, kw) => {
      if (k === 'CONFIG' && a === 'read' && kw === true) {
        return true;
      }
    };

    const { getConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/get.js': {
        default: getKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
      },
    });

    const res = await getConfig({ env, daCtx: ctx });
    assert.strictEqual(res, 'called');
    assert.deepStrictEqual(getKVCalled, [{ e: env, c: ctx }]);
  });

  it('Test postConfig site config uses /{site}/CONFIG permission', async () => {
    const ctx = { site: 'mysite', key: 'mysite' };
    const env = {};
    const req = {};

    const putKVCalled = [];
    const putKV = async (r, q, c) => {
      putKVCalled.push({ r, q, c });
      return 'called';
    };

    const hasPermission = (c, k, a, kw) => k === '/mysite/CONFIG' && a === 'write' && kw === true;

    const { postConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/put.js': {
        default: putKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
        configPermissionPath: (c) => `/${c.site}/CONFIG`,
      },
    });

    const res = await postConfig({ req, env, daCtx: ctx });
    assert.strictEqual(res, 'called');
    assert.deepStrictEqual(putKVCalled, [{ r: req, q: env, c: ctx }]);
  });

  it('Test getConfig site config uses /{site}/CONFIG permission', async () => {
    const ctx = { site: 'mysite' };
    const env = {};

    const getKVCalled = [];
    const getKV = async (e, c) => {
      getKVCalled.push({ e, c });
      return 'called';
    };

    const hasPermission = (c, k, a, kw) => k === '/mysite/CONFIG' && a === 'read' && kw === true;

    const { getConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/get.js': {
        default: getKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
        configPermissionPath: (c) => `/${c.site}/CONFIG`,
      },
    });

    const res = await getConfig({ env, daCtx: ctx });
    assert.strictEqual(res, 'called');
    assert.deepStrictEqual(getKVCalled, [{ e: env, c: ctx }]);
  });

  it('Test getConfig site config granted via the site keyword', async () => {
    // Real configPermissionPath derives /mysite/CONFIG from the key.
    const ctx = { key: 'mysite' };
    const env = {};

    const getKVCalled = [];
    const getKV = async (e, c) => {
      getKVCalled.push({ e, c });
      return 'called';
    };

    const hasPermission = (c, k, a, kw) => k === '/mysite/CONFIG' && a === 'read' && kw === true;

    const { getConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/get.js': {
        default: getKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
      },
    });

    const res = await getConfig({ env, daCtx: ctx });
    assert.strictEqual(res, 'called');
    assert.deepStrictEqual(getKVCalled, [{ e: env, c: ctx }]);
  });

  it('Test getConfig site config granted via the org CONFIG fallback', async () => {
    // No /mysite/CONFIG permission, but the user holds the org CONFIG keyword.
    const ctx = { key: 'mysite' };
    const env = {};

    const getKVCalled = [];
    const getKV = async (e, c) => {
      getKVCalled.push({ e, c });
      return 'called';
    };

    const hasPermission = (c, k, a, kw) => k === 'CONFIG' && a === 'read' && kw === true;

    const { getConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/get.js': {
        default: getKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
      },
    });

    const res = await getConfig({ env, daCtx: ctx });
    assert.strictEqual(res, 'called');
    assert.deepStrictEqual(getKVCalled, [{ e: env, c: ctx }]);
  });

  it('Test no permission', async () => {
    const ctx = {};
    const env = {};
    const req = {};

    const putKVCalled = [];
    const putKV = async (r, e, c) => {
      putKVCalled.push({ r, e, c });
    };
    const getKVCalled = [];
    const getKV = async (e, c) => {
      getKVCalled.push({ e, c });
    };

    const hasPermission = () => false;

    const { getConfig, postConfig } = await esmock('../../src/routes/config.js', {
      '../../src/storage/kv/get.js': {
        default: getKV,
      },
      '../../src/storage/kv/put.js': {
        default: putKV,
      },
      '../../src/utils/auth.js': {
        hasPermission,
      },
    });

    const res = await getConfig({ env, daCtx: ctx });
    assert.strictEqual(getKVCalled.length, 0, 'Should not have read permission on config');
    assert.strictEqual(res.status, 403);

    const res2 = await postConfig({ req, env, daCtx: ctx });
    assert.strictEqual(res2.status, 403);
    assert.strictEqual(putKVCalled.length, 0);
  });
});
