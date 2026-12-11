const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

let sequence = 0;
let calls = [];

async function load(name, environment, modern = true, cron = true) {
    process.env.VERCEL_ENV = environment;
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://example.invalid';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fictional-legacy';

    if (modern) {
        process.env.SUPABASE_SECRET_KEY = 'fictional-modern';
    } else {
        delete process.env.SUPABASE_SECRET_KEY;
    }

    if (cron) {
        process.env.CRON_SECRET = 'fictional-cron';
    } else {
        delete process.env.CRON_SECRET;
    }

    calls = [];

    globalThis.mockClient = (url, key) => {
        calls.push({ url, key });

        if (!key) throw new Error('Missing credential');

        return {
            schema(schema) {
                assert.equal(schema, 'quotes');

                return {
                    from(table) {
                        const result = {
                            data: table === 'fcm_tokens'
                                ? [{ token: 'fictional-device-token' }]
                                : [],
                            error: null
                        };

                        return {
                            select() {
                                return {
                                    ...result,
                                    eq: async () => result
                                };
                            }
                        };
                    }
                };
            }
        };
    };

    let source = fs.readFileSync(`api/${name}.js`, 'utf8');
    source = source.replace(
        "import { createClient } from '@supabase/supabase-js';",
        'const createClient = globalThis.mockClient;'
    );

    source += `\n// test instance ${++sequence}`;

    return (await import(
        'data:text/javascript;base64,' +
        Buffer.from(source).toString('base64')
    )).default;
}

async function invoke(handler, headers = {}, query = {}) {
    const result = {};
    const res = {
        setHeader() {},
        status(code) {
            result.status = code;
            return this;
        },
        json(body) {
            result.body = body;
            return this;
        }
    };

    await handler({ headers, query, body: {} }, res);
    return result;
}

const authorized = {
    authorization: 'Bearer fictional-cron'
};

globalThis.fetch = async () => {
    throw new Error('Network disabled in security tests');
};

for (const name of [
    'check-notifications',
    'send-notifications',
    'test-notification'
]) {
    test(`${name}: rejects unauthenticated requests`, async () => {
        const handler = await load(name, 'production');
        const result = await invoke(handler);
        assert.equal(result.status, 401);
        assert.equal(calls.length, 0);
    });

    test(`${name}: rejects query-only credentials`, async () => {
        const handler = await load(name, 'production');
        const result = await invoke(handler, {}, {
            secret: 'fictional-cron'
        });
        assert.equal(result.status, 401);
        assert.equal(calls.length, 0);
    });

    test(`${name}: fails closed without cron secret`, async () => {
        const handler = await load(name, 'production', true, false);
        const result = await invoke(handler);
        assert.equal(result.status, 401);
        assert.equal(calls.length, 0);
    });
}

test('Spoofed cron user agent cannot authorize delivery', async () => {
    const handler = await load('send-notifications', 'production');
    const result = await invoke(handler, {
        'user-agent': 'vercel-cron'
    });
    assert.equal(result.status, 401);
    assert.equal(calls.length, 0);
});

for (const name of [
    'send-notifications',
    'test-notification'
]) {
    test(`${name}: blocks authorized preview delivery`, async () => {
        const handler = await load(name, 'preview');
        const result = await invoke(handler, authorized);
        assert.equal(result.status, 403);
        assert.equal(calls.length, 0);
    });
}

test('Preview diagnostic uses modern key and hides records', async () => {
    const handler = await load('check-notifications', 'preview');
    const result = await invoke(handler, authorized);

    assert.equal(result.status, 200);
    assert.equal(calls[0].key, 'fictional-modern');
    assert.equal(result.body.totalTokens, 1);
    assert.equal('tokens' in result.body, false);
    assert.equal('preferences' in result.body, false);
    assert.equal('scheduledUsers' in result.body, false);
    assert.equal(
        JSON.stringify(result.body).includes('fictional-device-token'),
        false
    );
});

test('Preview cannot fall back to legacy credential', async () => {
    const handler = await load('check-notifications', 'preview', false);
    const result = await invoke(handler, authorized);

    assert.equal(result.status, 500);
    assert.equal(calls.some(c => c.key === 'fictional-legacy'), false);
});

test('Production cron accepts modern credential', async () => {
    const handler = await load('send-notifications', 'production');
    const result = await invoke(handler, authorized);

    assert.equal(result.status, 200);
    assert.equal(calls[0].key, 'fictional-modern');
});

test('Production retains temporary legacy compatibility', async () => {
    const handler = await load('send-notifications', 'production', false);
    const result = await invoke(handler, authorized);

    assert.equal(result.status, 200);
    assert.equal(calls[0].key, 'fictional-legacy');
});

test('Production manual test requires user ID', async () => {
    const handler = await load('test-notification', 'production');
    const result = await invoke(handler, authorized);

    assert.equal(result.status, 400);
    assert.equal(calls.length, 0);
});