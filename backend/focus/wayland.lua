-- Linux Wayland window snapshot using wlr foreign-toplevel v1; no game policy.
-- snapshot() returns { {app_id, active}, ... }, or nil when unavailable.
local M = {}

local CDEF = [[
        struct wl_proxy;
        struct wl_interface;
        struct wl_message { const char *name; const char *signature;
                            const struct wl_interface **types; };
        struct wl_interface { const char *name; int version; int method_count;
            const struct wl_message *methods; int event_count; const struct wl_message *events; };
        struct wl_array { size_t size; size_t alloc; void *data; };
        union wl_argument { int32_t i; uint32_t u; int32_t f; const char *s;
            void *o; uint32_t n; struct wl_array *a; int32_t h; };
        typedef int (*snn_dispatcher)(const void *, void *, uint32_t,
                                     const struct wl_message *, union wl_argument *);
        struct wl_proxy *wl_display_connect_to_fd(int fd);
        void wl_display_disconnect(struct wl_proxy *display);
        int wl_display_get_fd(struct wl_proxy *display);
        int wl_display_dispatch_pending(struct wl_proxy *display);
        int wl_display_prepare_read(struct wl_proxy *display);
        void wl_display_cancel_read(struct wl_proxy *display);
        int wl_display_read_events(struct wl_proxy *display);
        int wl_display_flush(struct wl_proxy *display);
        struct wl_proxy *wl_proxy_marshal_array_constructor_versioned(
            struct wl_proxy *, uint32_t, union wl_argument *, const struct wl_interface *, uint32_t);
        int wl_proxy_add_dispatcher(struct wl_proxy *, snn_dispatcher, const void *, void *);
        void wl_proxy_destroy(struct wl_proxy *);
        extern const struct wl_interface wl_registry_interface;
        extern const struct wl_interface wl_callback_interface;
        extern const struct wl_interface wl_output_interface;
        struct snn_pollfd { int fd; short events; short revents; };
        struct snn_timespec { long tv_sec; long tv_nsec; };
        struct snn_sockaddr_un { unsigned short family; char path[108]; };
        int socket(int, int, int);
        int connect(int, const void *, unsigned int);
        int close(int);
        int poll(struct snn_pollfd *, unsigned long, int);
        int clock_gettime(int, struct snn_timespec *);
]]

-- Every symbol CDEF declares, so a mismatch is found before the first call
-- rather than as a crash inside it.
local WAYLAND_SYMBOLS = {
    'wl_display_connect_to_fd', 'wl_display_disconnect', 'wl_display_get_fd',
    'wl_display_dispatch_pending', 'wl_display_prepare_read', 'wl_display_cancel_read',
    'wl_display_read_events', 'wl_display_flush', 'wl_proxy_marshal_array_constructor_versioned',
    'wl_proxy_add_dispatcher', 'wl_proxy_destroy',
    'wl_registry_interface', 'wl_callback_interface', 'wl_output_interface',
}
local LIBC_SYMBOLS = {'socket', 'connect', 'close', 'poll', 'clock_gettime'}

-- The x86-64/aarch64 Linux layouts the declarations above assume.
local SIZES = {
    ['struct wl_message'] = 24, ['struct wl_interface'] = 40, ['struct wl_array'] = 24,
    ['union wl_argument'] = 8, ['struct snn_pollfd'] = 8, ['struct snn_timespec'] = 16,
    ['struct snn_sockaddr_un'] = 110,
}

-- wl_output grew a method at v3 (release) and two events at v4 (name,
-- description); registry and callback have not changed since v1.
local function interface_counts(name, version)
    if name == 'wl_registry' then return 1, 2 end
    if name == 'wl_callback' then return 0, 1 end
    if version >= 4 then return 1, 6 end
    return version >= 3 and 1 or 0, 4
end

M.SIZES, M.WAYLAND_SYMBOLS, M.LIBC_SYMBOLS = SIZES, WAYLAND_SYMBOLS, LIBC_SYMBOLS

--- Load libwayland and check every assumption the reader makes about it,
--- once. Returns { ffi, wl } or nil and the first mismatch. libwayland's
--- dispatcher calling convention cannot be checked from here: a changed
--- dispatcher signature is undetectable until a callback runs.
function M.check(ffi, load)
    if ffi.os ~= 'Linux' then return nil, 'not Linux: ' .. tostring(ffi.os) end
    if not (ffi.abi('64bit') and ffi.abi('le')) then return nil, 'not a 64-bit little-endian ABI' end
    -- ffi.cdef refuses a second declaration; one per LuaJIT state is enough.
    if not pcall(ffi.typeof, 'struct snn_sockaddr_un') then
        local declared, err = pcall(ffi.cdef, CDEF)
        if not declared then return nil, 'declarations rejected: ' .. tostring(err) end
    end
    local loaded, wl = pcall(load or ffi.load, 'libwayland-client.so.0')
    if not loaded then return nil, 'libwayland-client.so.0 not loadable: ' .. tostring(wl) end
    for _, name in ipairs(WAYLAND_SYMBOLS) do
        if not pcall(function() return wl[name] end) then return nil, 'missing symbol ' .. name end
    end
    for _, name in ipairs(LIBC_SYMBOLS) do
        if not pcall(function() return ffi.C[name] end) then return nil, 'missing libc symbol ' .. name end
    end
    for ctype, size in pairs(SIZES) do
        if ffi.sizeof(ctype) ~= size then
            return nil, ctype .. ' is ' .. tostring(ffi.sizeof(ctype)) .. ' bytes, expected ' .. size
        end
    end
    for _, expected in ipairs({'wl_registry', 'wl_callback', 'wl_output'}) do
        local interface = wl[expected .. '_interface']
        local name = interface.name ~= nil and ffi.string(interface.name) or nil
        local version = tonumber(interface.version)
        if name ~= expected or not version or version < 1 then
            return nil, expected .. '_interface reports ' .. tostring(name) .. ' v' .. tostring(version)
        end
        local methods, events = interface_counts(name, version)
        if interface.method_count ~= methods or interface.event_count < events
            or (name ~= 'wl_output' and interface.event_count ~= events) then
            return nil, string.format('%s v%d has %d methods and %d events, expected %d and %d',
                name, version, interface.method_count, interface.event_count, methods, events)
        end
    end
    return {ffi = ffi, wl = wl}
end

-- Checked once per session and remembered: a mismatch is reported through
-- M.report (main.lua logs it) the first time and focus stays unknown after.
local native, unavailable
local function api()
    if native or unavailable then return native, unavailable end
    local ok, result, reason = pcall(function()
        return M.check(require('ffi'))
    end)
    if ok and result then native = result; return native end
    unavailable = ok and reason or tostring(result)
    pcall(M.report, unavailable)
    return nil, unavailable
end

function M.report() end

-- Only version 1 events are bound. libwayland owns binary decoding and framing.
-- Protocol: wlr-protocols/unstable/wlr-foreign-toplevel-management-unstable-v1.xml
local function interfaces(ffi, wl)
    local handle = ffi.new('struct wl_interface[1]')
    local manager = ffi.new('struct wl_interface[1]')
    local output = ffi.new('const struct wl_interface *[1]', {wl.wl_output_interface})
    local child = ffi.new('const struct wl_interface *[1]', {handle})
    local events = ffi.new('struct wl_message[7]', {
        {'title', 's', nil}, {'app_id', 's', nil},
        {'output_enter', 'o', output}, {'output_leave', 'o', output},
        {'state', 'a', nil}, {'done', '', nil}, {'closed', '', nil},
    })
    local manager_events = ffi.new('struct wl_message[2]', {
        {'toplevel', 'n', child}, {'finished', '', nil},
    })
    handle[0] = {name = 'zwlr_foreign_toplevel_handle_v1', version = 1,
        event_count = 7, events = events}
    manager[0] = {name = 'zwlr_foreign_toplevel_manager_v1', version = 1,
        event_count = 2, events = manager_events}
    -- Keep every backing allocation alive until all proxies are destroyed.
    return {handle, manager, output, child, events, manager_events}
end

local function snapshot()
    local display_name, runtime = os.getenv('WAYLAND_DISPLAY'), os.getenv('XDG_RUNTIME_DIR')
    if not display_name or not runtime then return nil end
    local a, reason = api()
    if not a then return nil, reason end
    local ffi, wl = a.ffi, a.wl
    local definitions = interfaces(ffi, wl)
    local path = display_name:sub(1, 1) == '/' and display_name or runtime .. '/' .. display_name
    if #path >= 108 then return nil end
    -- Own a new nonblocking socket; never consume Steam's WAYLAND_SOCKET fd.
    local fd = ffi.C.socket(1, 1 + 2048 + 524288, 0)
    if fd < 0 then return nil end
    local address = ffi.new('struct snn_sockaddr_un', {family = 1})
    ffi.copy(address.path, path)
    if ffi.C.connect(fd, address, 2 + #path + 1) ~= 0 then ffi.C.close(fd); return nil end
    local display = wl.wl_display_connect_to_fd(fd)
    if display == nil then return nil end -- libwayland closes fd on failure
    local proxies, kinds, windows = {}, {}, {}
    local callback, prepared, failed, manager_name, synced
    local now_buf = ffi.new('struct snn_timespec[1]')
    local function now()
        assert(ffi.C.clock_gettime(1, now_buf) == 0)
        return tonumber(now_buf[0].tv_sec) + tonumber(now_buf[0].tv_nsec) / 1e9
    end
    local function track(proxy, kind)
        assert(proxy ~= nil, 'missing proxy')
        proxies[#proxies + 1] = proxy
        kinds[tostring(proxy)] = kind
        assert(wl.wl_proxy_add_dispatcher(proxy, callback, nil, nil) == 0)
        return proxy
    end
    local function dispatch(_, target, opcode, _, args)
        local key = tostring(ffi.cast('struct wl_proxy *', target))
        local kind = kinds[key]
        if kind == 'registry' and opcode == 0 then
            if ffi.string(args[1].s) == 'zwlr_foreign_toplevel_manager_v1' then
                manager_name = tonumber(args[0].u)
            end
        elseif kind == 'sync' then synced = true
        elseif kind == 'manager' then
            if opcode == 1 then failed = true; return end
            local proxy = track(ffi.cast('struct wl_proxy *', args[0].o), 'window')
            windows[tostring(proxy)] = {'', false}
        elseif kind == 'window' then
            local window = windows[key]
            if opcode == 1 then window[1] = ffi.string(args[0].s)
            elseif opcode == 4 then
                local states = args[0].a
                assert(states.size % 4 == 0)
                window[2] = false
                local values = ffi.cast('uint32_t *', states.data)
                for i = 0, tonumber(states.size) / 4 - 1 do
                    if values[i] == 2 then window[2] = true end
                end
            elseif opcode == 6 then windows[key] = nil end
        end
    end
    callback = ffi.cast('snn_dispatcher', function(...)
        if not pcall(dispatch, ...) then failed = true end
        return 0
    end)
    local ok, result = pcall(function()
        local deadline = now() + 0.5
        local pollfd = ffi.new('struct snn_pollfd[1]', {{fd, 1, 0}})
        local function roundtrip()
            synced = false
            track(wl.wl_proxy_marshal_array_constructor_versioned(display, 0,
                ffi.new('union wl_argument[1]'), wl.wl_callback_interface, 1), 'sync')
            while not synced do
                assert(now() < deadline and not failed, 'focus query timed out or failed')
                assert(wl.wl_display_dispatch_pending(display) >= 0)
                if synced then break end
                assert(wl.wl_display_prepare_read(display) == 0)
                prepared = true
                -- The tiny request set should flush immediately; fail closed on backpressure.
                assert(wl.wl_display_flush(display) >= 0)
                pollfd[0].revents = 0
                assert(ffi.C.poll(pollfd, 1, math.max(0, math.ceil((deadline - now()) * 1000))) > 0)
                assert(pollfd[0].revents == 1)
                prepared = false -- read_events consumes the preparation even on failure
                assert(wl.wl_display_read_events(display) >= 0)
            end
            assert(not failed)
        end
        local registry = track(wl.wl_proxy_marshal_array_constructor_versioned(display, 1,
            ffi.new('union wl_argument[1]'), wl.wl_registry_interface, 1), 'registry')
        roundtrip()
        if not manager_name then return nil end
        local args = ffi.new('union wl_argument[4]')
        args[0].u, args[1].s, args[2].u = manager_name, definitions[2][0].name, 1
        track(wl.wl_proxy_marshal_array_constructor_versioned(registry, 0, args,
            definitions[2], 1), 'manager')
        roundtrip()
        local snapshot = {}
        for _, window in pairs(windows) do snapshot[#snapshot + 1] = window end
        return snapshot
    end)
    if prepared then wl.wl_display_cancel_read(display) end
    for i = #proxies, 1, -1 do wl.wl_proxy_destroy(proxies[i]) end
    wl.wl_display_disconnect(display)
    callback:free()
    -- Explicit reference protects protocol metadata through native cleanup.
    assert(definitions[1])
    if not ok then return nil, tostring(result) end
    return result
end

-- Native dispatch calls back into Lua; it must not run from a compiled trace.
if jit then jit.off(snapshot, true) end

function M.snapshot()
    local ok, windows, err = pcall(snapshot)
    if not ok then return nil, tostring(windows) end
    return windows, err
end

return M
