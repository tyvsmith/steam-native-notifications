import { expect, test } from 'bun:test';
import { DEFAULTS, SETTINGS_SCHEMA, normalizeSettings, settingSupported, validateSettingsPatch } from '../frontend/settings-schema';

test('schema preserves ten defaults, platform availability and strict write validation', () => {
    expect(Object.keys(SETTINGS_SCHEMA)).toHaveLength(10);
    expect(DEFAULTS).toEqual({ integrationEnabled: true, notifyOutsideGame: true, notifyInGame: true, showSteamOutsideGame: false, showSteamInGame: true, notificationCenterOnlyOutsideGame: false, notificationCenterOnlyInGame: false, devMode: false, devFire: false, verboseDiagnostics: false });
    expect(normalizeSettings({ notifyInGame: false, devFire: 'true', old: true })).toEqual({ ...DEFAULTS, notifyInGame: false });
    for (const value of ([null, [], { devFire: 'true' }, { old: true }] as unknown[])) expect(() => validateSettingsPatch(value)).toThrow();
    expect(settingSupported('notificationCenterOnlyInGame', 'linux')).toBe(false);
    expect(settingSupported('notificationCenterOnlyInGame', 'windows')).toBe(true);
});
