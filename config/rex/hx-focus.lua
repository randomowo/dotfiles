-- Focus the nearest pane in a direction, but only if it runs hx in the foreground.
-- Usage: rex do hx-focus.lua direction=left|right|up|down source=<block id>

local EPS = 1e-6

local function leaves_of(window)
  local leaves = {}
  for _, layer in ipairs(window.layers or {}) do
    if layer.kind == "tiled" then
      local function walk(node)
        if type(node) ~= "table" then
          return
        end
        if node.split then
          walk(node.split.before)
          walk(node.split.after)
        elseif node.block_id then
          leaves[#leaves + 1] = node
        end
      end
      walk(layer.layout)
      return leaves
    end
  end
  return leaves
end

-- Nearest leaf whose edge in `direction` is closest to the current rect,
-- requiring overlap on the perpendicular axis. Rex's own focus uses the
-- same nearest-with-overlap rule, so this matches where `rex focus` would go.
local function neighbor(leaves, current, direction)
  local cl, ct, cw, ch = current.rect[1], current.rect[2], current.rect[3], current.rect[4]
  local cr, cb = cl + cw, ct + ch
  local best, best_edge, best_overlap
  for _, leaf in ipairs(leaves) do
    if leaf.block_id ~= current.block_id then
      local l, t, w, h = leaf.rect[1], leaf.rect[2], leaf.rect[3], leaf.rect[4]
      local r, b = l + w, t + h
      local edge, overlap
      if direction == "left" and r <= cl + EPS then
        edge, overlap = r, math.min(b, cb) - math.max(t, ct)
      elseif direction == "right" and l >= cr - EPS then
        edge, overlap = -l, math.min(b, cb) - math.max(t, ct)
      elseif direction == "up" and b <= ct + EPS then
        edge, overlap = b, math.min(r, cr) - math.max(l, cl)
      elseif direction == "down" and t >= cb - EPS then
        edge, overlap = -t, math.min(r, cr) - math.max(l, cl)
      end
      if edge and overlap and overlap > EPS then
        if not best or edge > best_edge or (edge == best_edge and overlap > best_overlap) then
          best, best_edge, best_overlap = leaf, edge, overlap
        end
      end
    end
  end
  return best
end

local function basename(path)
  if type(path) ~= "string" then
    return nil
  end
  return path:match("([^/]+)$")
end

local function runs_hx(block_id)
  local ok, process = pcall(
    rex.call,
    "block.method",
    { session_id = rex.session_id, block_id = block_id, method = "process" }
  )
  local foreground = ok and type(process) == "table" and process.foreground or nil
  if type(foreground) ~= "table" then
    return false
  end
  return basename(foreground.name) == "hx" or basename(foreground.argv0) == "hx"
end

local direction = rex.args.direction
local source = rex.args.source or rex.block_id
if not (direction and source) then
  error("hx-focus: direction and source are required")
end

local session = rex.call("session.view", { session_id = rex.session_id })
local current, leaves
for _, window in ipairs(session.windows or {}) do
  local window_leaves = leaves_of(window)
  for _, leaf in ipairs(window_leaves) do
    if leaf.block_id == source then
      current, leaves = leaf, window_leaves
    end
  end
end

if not current then
  return { focused = false, reason = "source block not found" }
end

local target = neighbor(leaves, current, direction)
if not target then
  return { focused = false }
end
if not runs_hx(target.block_id) then
  return { focused = false, skipped = target.block_id }
end

rex.call("session.focus_block", { session_id = rex.session_id, block_id = target.block_id })
return { focused = true, block = target.block_id }
