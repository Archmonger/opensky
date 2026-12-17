// Only restore a window we parked ourselves. User-initiated hides take priority.
const _fs = require("fs");
const _cp = require("child_process");
// Diagnostic: is the bar window actually mapped in X? An isolated toolbar
// window re-maps via showInactive after a long hide; the real app (ScreenCast /
// RemoteDesktop portal active during the action) may not. Log the window's
// native handle and the WM client list so we can see whether it re-enters X.
const xinfo = (win) => {
  try {
    const h = win.getNativeWindowHandle();
    const hex = h && h.length ? h.toString("hex") : "null";
    const out = _cp.execFileSync("xprop", ["-root", "_NET_CLIENT_LIST"], {
      encoding: "utf8",
      timeout: 2000,
    });
    const ids = out.replace("_NET_CLIENT_LIST(WINDOW): window id #", "").trim();
    return { hex, list: ids === "" ? [] : ids.split(/\s+/) };
  } catch (e) {
    return { hex: "err:" + e.message, list: [] };
  }
};
// Async variant for the production self-heal below: never blocks the loop.
const xinfoAsync = (win) =>
  new Promise((resolve) => {
    if (process.platform !== "linux" || !win.getNativeWindowHandle)
      return resolve(null);
    _cp.execFile(
      "xprop",
      ["-root", "_NET_CLIENT_LIST"],
      { encoding: "utf8", timeout: 2000 },
      (err, out) => {
        if (err) return resolve(null);
        const hex = win.getNativeWindowHandle().toString("hex");
        const ids = out
          .replace("_NET_CLIENT_LIST(WINDOW): window id #", "")
          .trim();
        resolve({ hex, list: ids === "" ? [] : ids.split(/\s+/) });
      },
    );
  });
// The native handle is the X id in native (little-endian) byte order.
const xidOfHex = (hex) => {
  if (!/^[0-9a-f]{8}$/.test(hex)) return null;
  const bytes = hex.match(/../g);
  return "0x" + bytes.slice().reverse().join("");
};
class Visibility {
  constructor(win) {
    this.win = win;
  }
  // Automatic listening can hand focus back before the first paint on Windows.
  showOnReady(activate, listening, platform = process.platform) {
    if (platform !== "win32" || !listening) return activate();
    if (!this.parked && !this.win.isDestroyed() && !this.win.isVisible())
      this.win.showInactive();
  }
  park(point) {
    const w = this.win;
    if (w.isDestroyed() || !w.isVisible() || w.isFocused()) {
      return false;
    }
    if (point) {
      const b = w.getBounds();
      if (
        point.x < b.x ||
        point.y < b.y ||
        point.x >= b.x + b.width ||
        point.y >= b.y + b.height
      ) {
        return false;
      }
    }
    this.parked = true;
    w.hide();
    setTimeout(() => {
      if (w.isDestroyed()) return;
      const xi = xinfo(w);
    }, 900);
    return true;
  }
  // Temporarily reveal a bar we hid for capture. Hide it again before
  // rechecking the target, unless the user has taken focus.
  review(visible) {
    if (!this.parked || this.win.isDestroyed()) {
      return;
    }
    if (visible) {
      this.win.showInactive();
    } else if (!this.win.isFocused()) {
      this.win.hide();
    } else {
    }
  }
  restore() {
    if (!this.parked) {
      return;
    }
    this.parked = false;
    if (!this.win.isDestroyed() && !this.win.isVisible()) {
      this.win.showInactive();
      const w = this.win;
      [250, 1000, 2500].forEach((d) =>
        setTimeout(() => {
          if (w.isDestroyed()) return;
          const xi = xinfo(w);
        }, d),
      );
      this.ensureManaged(w, 1);
    } else {
    }
  }
  // KWin can drop an XWayland toolbar window from management when it hides
  // and then ignore the map that brings it back: Electron reports the window
  // visible while it never re-enters _NET_CLIENT_LIST, so nothing composites
  // it and the bar vanishes. Verify after showing, and force a fresh
  // unmap/map cycle when the window manager never took the window back.
  ensureManaged(win, attempt, verifyOnly = false) {
    if (process.platform !== "linux") return;
    setTimeout(async () => {
      if (win.isDestroyed()) return;
      if (this.parked || !win.isVisible()) return;
      const xi = await xinfoAsync(win);
      if (!xi) return; // No X tooling here: nothing to verify with.
      const id = xidOfHex(xi.hex);
      if (!id || xi.list.includes(id)) return; // Managed: nothing to do.
      if (verifyOnly) {
        return;
      }
      win.hide();
      setTimeout(() => {
        if (win.isDestroyed()) return;
        win.showInactive();
        if (attempt < 2) this.ensureManaged(win, attempt + 1);
        else this.ensureManaged(win, attempt + 1, true);
      }, 150);
    }, 400);
  }
}

function watchActiveWindow(win, onActive, intervalMs = 200) {
  const timer = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!win.isFocused()) onActive();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { Visibility, watchActiveWindow };
