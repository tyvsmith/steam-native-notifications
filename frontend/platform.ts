import { platform } from './backend';
import type { Platform } from '../shared/settings';

const PLATFORM_TIMEOUT_MS = 1500;
let pending: Promise<Platform> | undefined;

/** Share one authoritative backend query; allow retries if the backend was unavailable. */
export function loadPlatform(): Promise<Platform> {
	if (!pending) {
		const query = Promise.resolve().then(platform).catch((): Platform => 'unknown');
		let timer: ReturnType<typeof setTimeout>;
		const timeout = new Promise<Platform>((resolve) => {
			timer = setTimeout(() => resolve('unknown'), PLATFORM_TIMEOUT_MS);
		});
		pending = Promise.race([query, timeout]).then((value) => {
			clearTimeout(timer);
			if (value === 'unknown') pending = undefined;
			return value;
		});
	}
	return pending;
}
