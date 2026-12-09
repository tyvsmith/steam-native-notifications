import { expect, mock, test } from 'bun:test';
import { DEFAULTS } from '../frontend/settings-schema';

let failRead = false, failSetKey = '', exitOnRefresh = false, millennium = true, running = true;
let refreshes = 0, refreshed = true, probeError = 'ENOENT', readiness: any = null;
let settings: Record<string, unknown> = { ...DEFAULTS };
const queued: any[] = [];
mock.module('./lib/mep', () => ({ mepCall: async (method: string, params: any): Promise<any> => {
    if (!millennium) throw Object.assign(new Error('offline'), { code: probeError });
    if (method === 'plugin.status') return { error: null, result: { running } };
    if (method === 'plugin.get') return { error: null, result: { config: { version: '0.2.0', sourceCommit: 'abc123' } } };
    if (method === 'plugin.config.get_all' && failRead) throw new Error('readback unavailable');
    if (method === 'plugin.config.get_all') return { error: null, result: { config: settings } };
    if (method === 'plugin.config.set' && params.key === failSetKey) throw new Error('write interrupted');
    if (method === 'plugin.config.set') { settings[params.key] = params.value; return { error: null, result: null }; }
    throw new Error('unsupported');
} }));
const ready = { state: 'ready', hook: 'installed', control: true, action: null as string | null, capabilities: { settingsWrite: true, sample: true, developerCommands: true } };
mock.module('./lib/millennium-control', () => ({
    refreshMillenniumSettings: async () => { refreshes++; if (exitOnRefresh) millennium = false; return { refreshed, message: refreshed ? 'Running settings refreshed' : 'Settings saved; live reload unconfirmed' }; },
    probeMillennium: async () => ({ hook: 'installed', control: true }),
    millenniumReadiness: () => readiness ?? ready,
    millenniumCommand: async (command: any, sample: boolean) => { queued.push({ command, kind: sample ? 'sample' : 'dev' }); return { stage: 'executed' }; },
}));
mock.module('./lib/cli/capture-millennium', () => ({ captureReport: async () => ['full diagnostic fixture'] }));
const { fire, sample, capture, readConfig, updateConfig, resetConfig, status } = await import('./lib/host-client');
const { developerCommand } = await import('./lib/cli/fire');
const reset = () => { settings = { ...DEFAULTS }; queued.length = 0; refreshes = 0; refreshed = true; millennium = true; running = true; probeError = 'ENOENT'; readiness = null; };

test('settings, developer gate and sample go through Millennium', async () => {
    reset();
    expect((await readConfig()).values.devFire).toBe(false);
    await expect(fire({ call: 'TestFriendOnline', args: [] })).rejects.toThrow('disabled');
    await updateConfig({ devFire: true, notifyInGame: false });
    expect((await readConfig()).values.notifyInGame).toBe(false);
    expect(((await fire({ call: 'TestFriendOnline', args: [] })) as any).stage).toBe('executed');
    await expect(fire({ call: 'TestIncomingVoiceChat', args: [] })).rejects.toThrow('blocked');
    await expect(fire({ call: 'eval', args: [] })).rejects.toThrow('Unsupported');
    expect(((await sample()) as any).stage).toBe('executed');
    expect(queued[1]).toEqual({ command: undefined, kind: 'sample' });
    await resetConfig();
    expect((await readConfig()).values).toEqual({ ...DEFAULTS, devFire: false });
    expect(await capture(1)).toMatchObject({ lines: ['full diagnostic fixture'] });
});

test('the fire dispatcher routes sample, replay and server commands', async () => {
    reset(); settings.devFire = true;
    await developerCommand(['--sample']);
    await developerCommand(['--replay', 'inspect']);
    await developerCommand(['--server', '3', '{"appid":570}']);
    expect(queued).toEqual([
        { command: undefined, kind: 'sample' },
        { command: { replay: { call: 'inspect' } }, kind: 'dev' },
        { command: { server: { type: 3, body: { appid: 570 } } }, kind: 'dev' },
    ]);
    await expect(developerCommand(['TestIncomingVoiceChat'])).rejects.toThrow('blocked');
});

test('a confirmed and an unconfirmed settings refresh each request one reload', async () => {
    reset();
    await readConfig(); expect(refreshes).toBe(0);
    const confirmed = await updateConfig({ devMode: true, devFire: true });
    expect(refreshes).toBe(1); expect(confirmed.runtime.refreshed).toBe(true);
    refreshed = false;
    const result = await updateConfig({ devFire: false });
    expect(result.values.devFire).toBe(false); expect(result.error).toBeNull();
    expect(result.runtime.refreshed).toBe(false); expect(refreshes).toBe(2);
});

test('saved settings survive Steam exiting during the reload wait', async () => {
    reset(); exitOnRefresh = true; refreshed = false;
    try {
        const result = await updateConfig({ devMode: true });
        expect(result.values.devMode).toBe(true);
        expect(result.runtime.refreshed).toBe(false);
    } finally { exitOnRefresh = false; reset(); }
});

test('saved, but the readback failed: reports the saved state and still requests reload', async () => {
    reset(); failRead = true; refreshed = false;
    try {
        await expect(updateConfig({ devMode: true })).rejects.toThrow('Settings saved, but readback failed. Live reload unconfirmed');
        expect(settings.devMode).toBe(true); expect(refreshes).toBe(1);
    } finally { failRead = false; reset(); }
});

test('a partial write failure requests reload without retrying the failed key', async () => {
    reset(); failSetKey = 'devFire';
    try {
        await expect(updateConfig({ devMode: true, devFire: true })).rejects.toThrow('some values may have been saved');
        expect(settings.devMode).toBe(true); expect(settings.devFire).toBe(false); expect(refreshes).toBe(1);
    } finally { failSetKey = ''; reset(); }
});

test('the status probe names the installed source commit and separates absent from inconclusive', async () => {
    reset();
    expect(await status()).toMatchObject({ present: true, state: 'ready', version: '0.2.0', sourceCommit: 'abc123' });
    running = false;
    expect(await status()).toMatchObject({ present: true, state: 'stopped' });
    await expect(sample()).rejects.toThrow('Enable the plugin');
    running = true; millennium = false;
    for (const code of ['ENOENT', 'ECONNREFUSED']) {
        probeError = code;
        expect(await status()).toMatchObject({ present: false, state: 'unavailable' });
    }
    for (const code of ['ETIMEDOUT', 'EACCES', 'EPROTO']) {
        probeError = code;
        expect(await status()).toMatchObject({ present: null, state: 'unknown' });
        await expect(sample()).rejects.toThrow('offline');
    }
    reset(); readiness = { ...ready, state: 'degraded', action: 'Frontend readiness unconfirmed', capabilities: { settingsWrite: true, sample: false, developerCommands: false } };
    await expect(sample()).rejects.toThrow('Frontend readiness unconfirmed');
    reset();
});
