import { expect, test } from 'bun:test';
import { planFire } from './lib/devtools';
import { validateDevCommand } from '../frontend/devcommand';
test('host focus grammar and shared validation', () => {
    expect(planFire(['--host-focus', '17'])).toMatchObject({ kind: 'queue', command: { focus: { appid: 17 } } });
    for (const args of [[], ['0'], ['-1'], ['1.5'], ['4294967296'], ['17', 'extra']]) expect(planFire(['--host-focus', ...args]).kind).toBe('error');
    expect(validateDevCommand({ focus: { appid: 17 } })).toEqual({ focus: { appid: 17 } });
    for (const focus of [{ appid: 0 }, { appid: 17, extra: true }, { appid: '17' }]) expect(() => validateDevCommand({ focus })).toThrow();
});
