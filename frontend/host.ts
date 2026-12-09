import { ffi } from 'millennium';
import { createRuntimeHost, bindHostMethod, type HostMethod } from '../shared/host';
/** One positional factory over Millennium's ffi bridge. */
// Keep the SDK call direct so Starlight injects the plugin identity.
export const runtimeHost = createRuntimeHost(<Args extends unknown[], Result>(method: string) => ffi<Args, Result>(method));

export const hostMethod = <M extends HostMethod>(method: M) => bindHostMethod(runtimeHost, method);
