-- Read-only correction for Steam focus inside a uniquely identified Gamescope.
local M = {}

function M.select(appid, windows, owners)
    if not windows or #owners ~= 1 or owners[1] ~= appid then return 'unknown' end
    local wrappers, active, game = 0, 0, false
    for _, window in ipairs(windows) do
        if window[2] then active = active + 1 end
        if window[1] == 'gamescope' then
            wrappers, game = wrappers + 1, window[2]
        end
    end
    if wrappers ~= 1 or active ~= 1 then return 'unknown' end
    return game and 'game' or 'desktop'
end

local function read(path)
    local file = io.open(path, 'rb')
    if not file then return nil end
    local data = file:read('*a')
    file:close()
    return data
end

-- Steam runs this backend in its runtime container, a separate user namespace:
-- a host process's exe and environ are unreadable there, but comm and cmdline
-- are not. Steam launches a wrapped game as `gamescope ... -- ... SteamLaunch
-- AppId=N ...`; the reapers share that command line but not the wrapper name.
function M.owners(fs)
    local owners = {}
    for _, entry in ipairs(fs.list('/proc')) do
        if entry.name:match('^%d+$') then
            local path = '/proc/' .. entry.name
            local comm = read(path .. '/comm')
            if comm == 'gamescope\n' or comm == 'gamescope-wl\n' then
                local cmdline = read(path .. '/cmdline')
                local id = cmdline and ('\0' .. cmdline):match('%zSteamLaunch%zAppId=(%d+)%z')
                owners[#owners + 1] = tonumber(id) or false
            end
        end
    end
    return owners
end

-- Linux Gamescope provider. Protocol details stay in focus.wayland.
function M.query(appid)
    local owners = M.owners(require('fs'))
    if #owners ~= 1 or owners[1] ~= appid then return 'unknown' end
    return M.select(appid, require('focus.wayland').snapshot(), owners)
end

return M
