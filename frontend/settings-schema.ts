export type Platform = 'windows' | 'linux' | 'macos' | 'unknown';
const all = ['windows', 'linux', 'macos', 'unknown'] as const;
export const SETTINGS_SCHEMA = {
    integrationEnabled: { type: 'boolean', default: true, label: 'Enable Steam Native Notifications', description: 'Turn off to restore Steam’s normal notifications. Your preferences are kept.', group: 'general', platforms: all, developer: false, visible: true },
    notifyInGame: { type: 'boolean', default: true, label: 'Show OS notifications while in a game', description: '', group: 'inside', platforms: all, developer: false, visible: true },
    showSteamInGame: { type: 'boolean', default: true, label: 'Show Steam notifications while in a game', description: '', group: 'inside', platforms: all, developer: false, visible: true },
    notifyOutsideGame: { type: 'boolean', default: true, label: 'Show OS notifications outside a game', description: '', group: 'outside', platforms: all, developer: false, visible: true },
    showSteamOutsideGame: { type: 'boolean', default: false, label: 'Show Steam notifications outside a game', description: '', group: 'outside', platforms: all, developer: false, visible: true },
    notificationCenterOnlyInGame: { type: 'boolean', default: false, label: 'Save to Notification Center only while in a game', description: '', group: 'inside', platforms: ['windows'], developer: false, visible: true },
    notificationCenterOnlyOutsideGame: { type: 'boolean', default: false, label: 'Save to Notification Center only outside a game', description: '', group: 'outside', platforms: ['windows'], developer: false, visible: true },
    devFire: { type: 'boolean', default: false, label: 'Developer: accept test commands', description: "Allow the repository's tools/fire command to send synthesized notifications through Steam.", group: 'developer', platforms: all, developer: true, visible: true },
    verboseDiagnostics: { type: 'boolean', default: false, label: 'Verbose diagnostics', description: 'Include private notification content in diagnostic logs.', group: 'developer', platforms: all, developer: true, visible: false },
    devMode: { type: 'boolean', default: false, label: 'Show developer options', description: 'Enable developer controls explicitly.', group: 'developer', platforms: all, developer: true, visible: false },
} as const;
export type SettingKey = keyof typeof SETTINGS_SCHEMA;
export type Settings = { [K in SettingKey]: boolean };
export type PresentationSettings = Omit<Settings, 'devFire' | 'devMode' | 'verboseDiagnostics'>;
export const DEFAULTS: Settings = Object.fromEntries(Object.entries(SETTINGS_SCHEMA).map(([key, field]) => [key, field.default])) as Settings;
export const PRESENTATION_DEFAULTS: PresentationSettings = {
    integrationEnabled: DEFAULTS.integrationEnabled,
    notifyOutsideGame: DEFAULTS.notifyOutsideGame, notifyInGame: DEFAULTS.notifyInGame,
    showSteamOutsideGame: DEFAULTS.showSteamOutsideGame, showSteamInGame: DEFAULTS.showSteamInGame,
    notificationCenterOnlyOutsideGame: DEFAULTS.notificationCenterOnlyOutsideGame,
    notificationCenterOnlyInGame: DEFAULTS.notificationCenterOnlyInGame,
};
export function isSettingKey(key: string): key is SettingKey { return Object.hasOwn(SETTINGS_SCHEMA, key); }
export function normalizeSettings(raw: unknown): Settings {
    const values = { ...DEFAULTS };
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const key of Object.keys(DEFAULTS) as SettingKey[]) {
            const value = (raw as Record<string, unknown>)[key];
            if (typeof value === 'boolean') values[key] = value;
        }
    }
    return values;
}
/** Strict writes; forgiving normalization is reserved for existing stored values. */
export function validateSettingsPatch(raw: unknown): Partial<Settings> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Settings patch must be an object');
    for (const [key, value] of Object.entries(raw)) {
        if (!isSettingKey(key) || typeof value !== 'boolean') throw new Error(`Invalid setting: ${key}`);
    }
    return { ...raw } as Partial<Settings>;
}
export function settingSupported(key: SettingKey, platform: Platform): boolean {
    return (SETTINGS_SCHEMA[key].platforms as readonly string[]).includes(platform);
}
export function visibleSettings(values: Settings, platform: Platform, schema = SETTINGS_SCHEMA): SettingKey[] {
    return (Object.keys(schema) as SettingKey[]).filter(key => {
        const field = schema[key];
        if (!field.visible || !(field.platforms as readonly string[]).includes(platform) || (field.developer && !values.devMode)) return false;
        if (key === 'notificationCenterOnlyInGame') return values.notifyInGame;
        if (key === 'notificationCenterOnlyOutsideGame') return values.notifyOutsideGame;
        return true;
    });
}
export function preferencePatch(input: unknown, current: Settings, platform: Platform): Partial<Settings> {
    const patch = validateSettingsPatch(input);
    for (const key of Object.keys(patch) as SettingKey[]) {
        if (!settingSupported(key, platform) || key === 'devMode' || (SETTINGS_SCHEMA[key].developer && key !== 'verboseDiagnostics' && !current.devMode)) throw new Error(`Setting unavailable: ${key}`);
    }
    return patch;
}
export function preferenceDefaults(platform: Platform): Partial<Settings> {
    return Object.fromEntries(Object.entries(DEFAULTS).filter(([key]) => key !== 'devMode' && settingSupported(key as SettingKey, platform)));
}

/** The master preserves preferences and leaves developer opt-in independent. */
export function settingDisabled(values: Settings, key: SettingKey): boolean {
    return !values.integrationEnabled && key !== 'integrationEnabled' && !SETTINGS_SCHEMA[key].developer;
}
