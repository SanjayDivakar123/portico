import { systemPreferences } from 'electron';

const ZONE = 5, SLACK = 12, SHADOW = 26, OPEN_AFTER = 90, CLOSE_AFTER = 280, SLIDE = 190;

/**
 * Slides the sidebar over the page while it is hidden and the pointer rests at the window's left edge.
 * The pointer is read from the screen, not from page events, so it works the same over any page, in split view
 * and in full screen, and a page can neither block nor fake it.
 */
export class Peek {
  constructor({ win, view, browser, cursor, blocked }) {
    Object.assign(this, { win, view, browser, cursor, blocked, open: false, hold: new Set(), inside: 0, outside: 0, timer: null, closing: null, hinting: null });
  }
  /** Call after the sidebar is hidden or shown. Watches the pointer only while it is hidden. */
  sync({ hint = false } = {}) {
    const hidden = this.browser.ui.hidden;
    if (!hidden) { clearInterval(this.timer); this.timer = null; this.hide(true); this.buttons(true); return; }
    this.timer ??= setInterval(() => this.tick(), 45);
    this.buttons(this.open);
    if (hint && (this.browser.ui.hints ?? 0) < 3) { this.browser.ui.hints = (this.browser.ui.hints ?? 0) + 1; this.hint(); }
  }
  buttons(on) { if (!this.win.isDestroyed() && !this.win.isFullScreen()) this.win.setWindowButtonVisibility(on); }
  at() { const c = this.cursor(), b = this.win.getContentBounds(); return { x: c.x - b.x, y: c.y - b.y, w: b.width, h: b.height }; }
  tick(now = Date.now()) {
    if (this.win.isDestroyed()) return void clearInterval(this.timer);
    const usable = this.win.isVisible() && !this.win.isMinimized() && this.win.isFocused(), { x, y, h } = this.at(), row = y >= 0 && y < h;
    if (!this.open) {
      // A pressed button means the person is selecting text or dragging something, not reaching for the sidebar.
      const reach = usable && row && x >= -SLACK && x < ZONE && !this.browser.mouseDown && !this.browser.full && !this.browser.menuOpen && !this.blocked();
      if (!reach) { this.inside = 0; return; }
      this.inside ||= now; if (now - this.inside >= OPEN_AFTER) this.show();
      return;
    }
    if (this.blocked()) return this.hide();
    const near = usable && row && x > -60 && x < this.browser.ui.sidebar + 14;
    if (near || this.hold.size || this.browser.menuOpen) { this.outside = 0; return; }
    this.outside ||= now; if (now - this.outside >= CLOSE_AFTER) this.hide();
  }
  bounds() {
    const [w, h] = this.win.getContentSize();
    if (this.hinting) return { x: 14, y: h - 70, width: Math.min(360, w - 28), height: 56 };
    return { x: 0, y: 0, width: Math.min(w, this.browser.ui.sidebar + SHADOW), height: h };
  }
  /** Keeps the panel in front of pages and behind prompts. */
  raise(root) { if (!this.view.getVisible()) return; this.view.setBounds(this.bounds()); if (root.children.at(-1) !== this.view) root.addChildView(this.view); }
  place() { clearTimeout(this.closing); this.closing = null; this.view.setBounds(this.bounds()); this.view.setVisible(true); this.browser.layout(); }
  show() {
    clearTimeout(this.hinting); this.hinting = null; this.open = true; this.inside = this.outside = 0; this.hold.clear();
    this.place(); this.view.webContents.send('peek', 'open'); this.buttons(true);
  }
  hide(now = false) {
    clearTimeout(this.hinting); this.hinting = null; const had = this.open;
    this.open = false; this.inside = this.outside = 0; this.hold.clear();
    if (!this.view.getVisible()) return;
    this.view.webContents.send('peek', 'closed'); if (had) this.buttons(!this.browser.ui.hidden);
    clearTimeout(this.closing);
    const done = () => { this.closing = null; if (this.win.isDestroyed()) return; const focused = this.view.webContents.isFocused(); this.view.setVisible(false); if (focused) this.browser.focusPage(); };
    if (now || systemPreferences.getAnimationSettings().prefersReducedMotion) done(); else this.closing = setTimeout(done, SLIDE);
  }
  hint() {
    this.hinting = setTimeout(() => this.hide(), 5200);
    this.place(); this.view.webContents.send('peek', 'hint');
  }
}
