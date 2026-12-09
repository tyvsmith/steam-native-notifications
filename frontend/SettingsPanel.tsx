import * as React from 'react';
import {
    ConfirmModal, DialogBodyText, DialogButton, DialogControlsSection,
    DialogControlsSectionHeader, DropdownItem, showModal, ToggleField,
} from 'millennium';
import { sampleCommand } from './devcommand';
import { executeDevCommand } from './devfire';
import { loadPlatform } from './platform';
import { useSettingsActions } from './settings-actions';
import {
    preferenceDefaults, preferencePatch, settingDisabled, SETTINGS_SCHEMA, visibleSettings,
    type Platform, type SettingKey,
} from './settings-schema';
import { DEFAULTS, refreshSettings, subscribeSettings, writeSettings, type Settings } from './settings';

const { useEffect, useState } = React;

/** Each context's two booleans as one choice: bit 2 is the OS, bit 1 is Steam. */
const DELIVERY = [
    { label: 'In game', native: 'notifyInGame', steam: 'showSteamInGame' },
    { label: 'On desktop', native: 'notifyOutsideGame', steam: 'showSteamOutsideGame' },
] as const;
const DELIVERY_KEYS: readonly SettingKey[] = DELIVERY.flatMap(row => [row.native, row.steam]);
const DELIVERY_OPTIONS = [
    { data: 1, label: 'Steam only' }, { data: 2, label: 'System only' },
    { data: 3, label: 'Steam + System' }, { data: 0, label: 'Off' },
];

/** Execution acknowledgement never implies capture or visible desktop delivery. */
const SAMPLE_RAN = 'Steam ran the sample command. Notification capture, delivery and banner visibility have not been confirmed.';

export function SettingsPanel() {
    const [platform, setPlatform] = useState<Platform>('unknown');
    const [values, setValues] = useState<Settings>({ ...DEFAULTS });
    const [ready, setReady] = useState(false);
    const { busy, message, error, refresh, run } = useSettingsActions(React);
    // One subscription re-reads the whole store, so every row stays consistent
    // with the policy that spans rows, whoever wrote the change.
    useEffect(() => {
        let active = true;
        const read = () => refresh(refreshSettings, next => { setValues(next); setReady(true); }, () => setReady(false));
        const unsubscribe = subscribeSettings(() => { void read(); });
        void read();
        void loadPlatform().then(next => { if (active) setPlatform(next); });
        return () => { active = false; unsubscribe(); };
    }, []);

    const disabled = !ready || busy;
    const patch = (input: Partial<Settings>) => {
        void run(() => writeSettings(preferencePatch(input, values, platform)), next => { setValues(next); return 'Saved.'; });
    };
    const sample = () => {
        void run(() => executeDevCommand({ id: crypto.randomUUID(), createdAt: Date.now(), deadline: Date.now() + 7000, command: sampleCommand() }, true), () => SAMPLE_RAN);
    };
    const confirmReset = (event: { currentTarget: EventTarget }) => {
        const owner = (event.currentTarget as HTMLElement).ownerDocument?.defaultView;
        if (!owner) return;
        showModal(
            <ConfirmModal
                strTitle="Reset notification settings?"
                strDescription="Restores this integration’s notification preferences to their defaults. Steam’s own settings are kept."
                strOKButtonText="Restore defaults"
                strCancelButtonText="Cancel"
                onOK={() => { void run(() => writeSettings(preferenceDefaults(platform)), next => { setValues(next); return 'Defaults restored.'; }); }}
            />,
            owner,
        );
    };

    const toggle = (key: SettingKey) => (
        <ToggleField
            key={key}
            label={SETTINGS_SCHEMA[key].label}
            description={SETTINGS_SCHEMA[key].description || undefined}
            checked={values[key]}
            disabled={disabled || settingDisabled(values, key)}
            onChange={(value: boolean) => patch({ [key]: value })}
        />
    );
    const others = visibleSettings(values, platform).filter(key => key !== 'integrationEnabled' && !DELIVERY_KEYS.includes(key));

    return (
        <DialogControlsSection>
            <DialogControlsSectionHeader>Steam Native Notifications</DialogControlsSectionHeader>
            {!ready && <DialogBodyText role="status">Settings unavailable. Reopen this page to retry.</DialogBodyText>}
            {toggle('integrationEnabled')}
            <DialogBodyText>Choose where Steam notifications are sent.</DialogBodyText>
            {DELIVERY.map(row => (
                <DropdownItem
                    key={row.native}
                    label={row.label}
                    rgOptions={DELIVERY_OPTIONS}
                    selectedOption={(values[row.native] ? 2 : 0) + (values[row.steam] ? 1 : 0)}
                    disabled={disabled || !values.integrationEnabled}
                    onChange={({ data }) => {
                        if (Number.isInteger(data) && data >= 0 && data <= 3) patch({ [row.native]: !!(data & 2), [row.steam]: !!(data & 1) });
                    }}
                />
            ))}
            <DialogBodyText>System notifications use your operating system’s notification service, including Do Not Disturb and notification history where supported.</DialogBodyText>
            {others.map(toggle)}
            <DialogButton disabled={disabled || !values.integrationEnabled} onClick={sample}>Send test notification</DialogButton>
            <DialogButton disabled={disabled} onClick={confirmReset}>Reset notification settings</DialogButton>
            <DialogBodyText role={error ? 'alert' : 'status'}>{error || (busy ? 'Saving…' : message)}</DialogBodyText>
        </DialogControlsSection>
    );
}
