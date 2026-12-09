-- The Wayland reader's one-time native ABI check (backend/focus/wayland.lua).
package.path = './backend/?.lua;' .. package.path
local ffi = require('ffi')
local wayland = require('focus.wayland')

local real, reason = wayland.check(ffi)
assert(real, 'this host must pass the check: ' .. tostring(reason))
local wl = real.wl

local function expect_refusal(load, pattern, label)
    local result, why = wayland.check(ffi, load)
    assert(result == nil, label .. ': accepted')
    assert(tostring(why):find(pattern, 1, true), label .. ': reason was ' .. tostring(why))
end

expect_refusal(function() error('cannot open shared object file') end,
    'libwayland-client.so.0 not loadable', 'missing library')

local function with(overrides)
    return function() return setmetatable({}, { __index = function(_, key)
        local value = overrides[key]
        if value == false then error('undefined symbol: ' .. key) end
        if value ~= nil then return value end
        return wl[key]
    end }) end
end
expect_refusal(with({ wl_proxy_destroy = false }), 'missing symbol wl_proxy_destroy', 'missing symbol')

local keep = {}
local function interface(name, version, methods, events)
    local text = ffi.new('char[?]', #name + 1, name)
    local value = ffi.new('struct wl_interface')
    value.name, value.version, value.method_count, value.event_count = text, version, methods, events
    keep[#keep + 1] = { text, value }
    return value
end
expect_refusal(with({ wl_registry_interface = interface('wl_seat', 1, 1, 2) }),
    'wl_registry_interface reports wl_seat', 'wrong interface name')
expect_refusal(with({ wl_callback_interface = interface('wl_callback', 1, 0, 2) }),
    'wl_callback v1 has 0 methods and 2 events', 'wrong event count')
expect_refusal(with({ wl_output_interface = interface('wl_output', 4, 0, 6) }),
    'wl_output v4 has 0 methods', 'wrong method count')
expect_refusal(with({ wl_registry_interface = interface('wl_registry', 0, 1, 2) }),
    'wl_registry_interface reports wl_registry v0', 'version zero')
assert(wayland.check(ffi, with({ wl_output_interface = interface('wl_output', 3, 1, 4) })),
    'an older wl_output v3 must pass')

local fake_ffi = { os = 'Linux', abi = function(flag) return flag ~= '64bit' end }
local result, why = wayland.check(fake_ffi)
assert(result == nil and why == 'not a 64-bit little-endian ABI', tostring(why))
result, why = wayland.check({ os = 'OSX', abi = function() return true end })
assert(result == nil and why == 'not Linux: OSX', tostring(why))

-- A failed check is remembered: snapshot() answers nil every time and the
-- reason is reported exactly once.
package.loaded['focus.wayland'] = nil
package.loaded.ffi = { os = 'Linux', abi = function() return true end,
    typeof = function() error('undeclared') end, cdef = function() end,
    load = function() error('cannot open shared object file') end }
local fresh = require('focus.wayland')
local reports = {}
fresh.report = function(line) reports[#reports + 1] = line end
local getenv = os.getenv
os.getenv = function(name)
    if name == 'WAYLAND_DISPLAY' then return 'wayland-test' end
    if name == 'XDG_RUNTIME_DIR' then return '/tmp' end
    return getenv(name)
end
for _ = 1, 3 do
    local windows, err = fresh.snapshot()
    assert(windows == nil and tostring(err):find('not loadable', 1, true), tostring(err))
end
os.getenv = getenv
package.loaded.ffi = ffi
assert(#reports == 1, 'reported ' .. #reports .. ' times')
assert(reports[1]:find('libwayland-client.so.0 not loadable', 1, true), reports[1])
print('PASS wayland ABI check')
