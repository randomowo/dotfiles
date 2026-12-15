rex.bind("space>w>h", "pane.focus.left")
rex.bind("space>w>j", "pane.focus.down")
rex.bind("space>w>k", "pane.focus.up")
rex.bind("space>w>l", "pane.focus.right")
rex.bind("space>space", "pane.send_key", { key = "space" })

rex.set("resume.trust.randhelix", {
  command = {
    "/Users/randomowo/.local/share/cargo/bin/hx",
    "--resume",
    rex.match.id { prefix = "session-" },
  },
})
