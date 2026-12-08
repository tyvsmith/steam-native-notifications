import { preferenceDefaults, preferencePatch } from '../shared/settings-policy';
import { sampleCommand } from '../shared/dev-command';
import { sampleMessage } from '../shared/command-result';
import * as React from 'react';
import {
    ConfirmModal, DialogBodyText, DialogButton, DialogControlsSection,
    DialogControlsSectionHeader, DropdownItem, showModal, ToggleField,
} from 'millennium';
import { useSettingsActions } from '../shared/settings-actions';
import { settingsContent } from '../shared/settings-content';
import { DEFAULTS, refreshSettings, subscribeSettings, writeSettings, type Settings } from './settings';
import { loadPlatform } from './platform';
import type { Platform } from '../shared/settings';
import { executeDevCommand } from './devfire';

const { useEffect, useState } = React;

const controls = {
    Section: ({ label, children }: React.PropsWithChildren<{ label: string }>) => (
        <DialogControlsSection>
            <DialogControlsSectionHeader>{label}</DialogControlsSectionHeader>
            {children}
        </DialogControlsSection>
    ),
    Theme: React.Fragment,
    Toggle: ToggleField,
    Dropdown: DropdownItem,
    Button: DialogButton,
    Description: DialogBodyText,
    ConfirmDialog: ConfirmModal,
    ShowModal: showModal,
};

export function SettingsPanel() {
    const [platform, setPlatform] = useState<Platform>('unknown');
    const [values, setValues] = useState<Settings>({ ...DEFAULTS });
    const [ready, setReady] = useState(false);
    const { busy, message, error, refresh, run } = useSettingsActions(React);
    useEffect(() => {
        let active = true;
        const read = () => refresh(refreshSettings, next => { setValues(next); setReady(true); }, () => setReady(false));
        const unsubscribe = subscribeSettings(() => { void read(); });
        void read();
        void loadPlatform().then(next => { if (active) setPlatform(next); });
        return () => { active = false; unsubscribe(); };
    }, []);
    const save = writeSettings;
    const saved = (next: Settings) => { setValues(next); return 'Saved.'; };
    return settingsContent(React, controls, {
        values, platform, disabled: !ready || busy,
        sampleDisabled: !ready || busy || !values.integrationEnabled,
        status: !ready ? 'Settings unavailable. Reopen this page to retry.' : '',
        error, message: busy ? 'Saving…' : message,
        onPatch: patch => { void run(() => save(preferencePatch(patch, values, platform)), saved); },
        onSample: () => { void run(() => executeDevCommand({ id: crypto.randomUUID(), createdAt: Date.now(), deadline: Date.now() + 7000, command: sampleCommand() }, true), sampleMessage); },
        onReset: () => { void run(() => save(preferenceDefaults(platform)), next => { setValues(next); return 'Defaults restored.'; }); },
    });
}
