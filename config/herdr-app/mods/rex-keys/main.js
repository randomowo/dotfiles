import { View, div } from "gpui-kit";
import { focused, panes, spaces, run, nextCommand } from "herdr";

const CAP = 100;

export default class RexKeys extends View {
  init(_props, cx) {
    this.last = null;
    this.back = [];
    this.fwd = [];
    this.splitDir = {};
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          const c = await nextCommand();
          this.dispatch(c);
        } catch {
          await cx.sleep(250);
        }
      }
    });
  }

  dispatch(c) {
    if (c === "next") this.step(1);
    else if (c === "prev") this.step(-1);
    else if (c === "back") this.goBack();
    else if (c === "fwd") this.goFwd();
    else if (c === "close") this.closeSmart();
    else if (c === "split_auto") this.splitAuto();
  }

  currentPane() {
    const all = panes();
    const f = focused();
    const cur = all.find((p) => p.focused) ?? (f?.pane ? all.find((p) => p.pane === f.pane) : null);
    return cur ? { cur, all, f } : null;
  }

  step(dir) {
    const found = this.currentPane();
    if (!found) return;
    const same = found.all.filter((p) => p.tab === found.cur.tab);
    if (same.length < 2) return;
    const next = same[(same.indexOf(found.cur) + dir + same.length) % same.length];
    run("pane.focus", { pane: next.pane });
  }

  goBack() {
    const alive = panes().map((p) => p.pane);
    while (this.back.length > 0) {
      const target = this.back.pop();
      if (!alive.includes(target)) continue;
      const cur = this.last;
      run("pane.focus", { pane: target });
      this.last = target;
      if (cur && cur !== target) this.fwd.push(cur);
      return;
    }
  }

  goFwd() {
    const alive = panes().map((p) => p.pane);
    while (this.fwd.length > 0) {
      const target = this.fwd.pop();
      if (!alive.includes(target)) continue;
      const cur = this.last;
      run("pane.focus", { pane: target });
      this.last = target;
      if (cur && cur !== target) {
        this.back.push(cur);
        if (this.back.length > CAP) this.back.shift();
      }
      return;
    }
  }

  closeSmart() {
    const found = this.currentPane();
    if (!found) return;
    const tab = spaces().flatMap((s) => s.tabs).find((t) => t.id === found.cur.tab);
    if (!tab || tab.panes > 1) {
      run("pane.close", { pane: found.cur.pane });
      return;
    }
    const shownId = found.f?.space;
    const space = spaces().find((s) => s.id === shownId) ?? spaces().find((s) => s.active);
    if (space && space.tabs.length > 1) {
      run("tab.close", {});
      return;
    }
    if (space) {
      run("tab.new", { space: space.id, focus: true });
      run("tab.close", { id: found.cur.tab });
    }
  }

  splitAuto() {
    const found = this.currentPane();
    if (!found) return;
    const count = found.all.filter((p) => p.tab === found.cur.tab).length;
    const direction = count === 1 ? "right" : this.splitDir[found.cur.tab] === "down" ? "right" : "down";
    this.splitDir[found.cur.tab] = direction;
    run("pane.split", { direction, pane: found.cur.pane });
  }

  record(leaving) {
    this.fwd = [];
    this.back.push(leaving);
    if (this.back.length > CAP) this.back.shift();
  }

  render(cx) {
    const cur = focused()?.pane;
    if (cur && this.last && cur !== this.last) this.record(this.last);
    if (cur) this.last = cur;
    return div().id("rex-keys");
  }
}
