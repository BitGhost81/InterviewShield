import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { transformWithEsbuild } from 'vite';

const source = await readFile(new URL('../src/realtime/messages.js', import.meta.url), 'utf8');

async function resolveUrl(pageUrl, override = '', production = false) {
    const { code } = await transformWithEsbuild(source, 'messages.js', {
        format: 'cjs',
        define: {
            'import.meta.env.VITE_REALTIME_URL': JSON.stringify(override),
            'import.meta.env.PROD': JSON.stringify(production),
        },
    });
    const context = { module: { exports: {} }, window: { location: new URL(pageUrl) } };
    runInNewContext(code, context);
    return context.module.exports.REALTIME_URL;
}

test('public development and production use the public origin without a private relay port', async () => {
    for (const production of [false, true]) {
        assert.equal(await resolveUrl('https://demo.example.com/interview/ABC123', '', production),
            'wss://demo.example.com/realtime');
    }
});

test('localhost and LAN retain their frontend port when using the Vite WebSocket proxy', async () => {
    assert.equal(await resolveUrl('https://localhost:5173'), 'wss://localhost:5173/realtime');
    assert.equal(await resolveUrl('https://192.168.1.15:5173'), 'wss://192.168.1.15:5173/realtime');
});

test('HTTP and IPv6 origins resolve correctly', async () => {
    assert.equal(await resolveUrl('http://localhost:5173'), 'ws://localhost:5173/realtime');
    assert.equal(await resolveUrl('https://[::1]:5173'), 'wss://[::1]:5173/realtime');
});

test('an explicit separate relay URL still wins', async () => {
    assert.equal(await resolveUrl('https://demo.example.com', 'wss://relay.example.com:1234'),
        'wss://relay.example.com:1234');
});
