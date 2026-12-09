import { parseToastName, toastTree, type Toast, type ToastTree } from './toast';

/** Capture Steam's bound dismissal inside this toast's portal, never its click action. */
export function dismissalFromTree(toast: Toast, tree: ToastTree | null): (() => void) | null {
    try {
        const { id } = toast;
        if (!id || !tree) return null;
        let fiber = tree.first;
        let dismiss: (() => void) | null = null;
        let notification: unknown;
        for (let depth = 0; fiber && depth < 80; depth++, fiber = fiber.return) {
            if (fiber.tag === 4) {
                return tree.viaPortal && fiber === tree.root ? dismiss : null;
            }
            const props = fiber.memoizedProps;
            if (typeof props?.onDismiss !== 'function' || !props.notification) continue;
            const value = props.notification;
            if (value.notificationID === undefined || String(value.notificationID) !== id) return null;
            if (dismiss && (dismiss !== props.onDismiss || notification !== value)) return null;
            dismiss = props.onDismiss;
            notification = value;
        }
    } catch { /* Unrecognized React trees preserve Steam's notification. */ }
    return null;
}

/** dismissalFromTree for a popup window; the tests' entry point. */
export function toastDismissal(win: Window): (() => void) | null {
    const toast = parseToastName(win.name);
    if (!toast) return null;
    try { return dismissalFromTree(toast, toastTree(win)); } catch { return null; }
}
