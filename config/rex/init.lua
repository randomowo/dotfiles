rex.set("resume.trust.randhelix", {
  command = {
    "/Users/randomowo/.local/share/cargo/bin/hx",
    "--resume",
    rex.match.id { prefix = "session-" },
  },
})
