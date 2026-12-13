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

-- Steam runs this backend inside its runtime container, where the host's
-- gamescope binary is absent and /proc/N/exe never resolves; the process name
-- then identifies the wrapper. Reapers share the prefix but are not wrappers.
local function is_wrapper(fs, path)
    local exe = fs.canonical(path .. '/exe')
    if exe then return exe:match('/gamescope$') or exe:match('/gamescope%-wl$') end
    local comm = read(path .. '/comm')
    return comm == 'gamescope\n' or comm == 'gamescope-wl\n'
end

function M.owners(fs)
    local owners = {}
    for _, entry in ipairs(fs.list('/proc')) do
        if entry.name:match('^%d+$') then
            local path = '/proc/' .. entry.name
            if is_wrapper(fs, path) then
                local env = read(path .. '/environ')
                local id = env and ('\0' .. env):match('%zSteamAppId=(%d+)%z')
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
