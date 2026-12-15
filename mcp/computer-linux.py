# The helper of pine's bundled MCP server "computer" (mcp/computer.ts), for Linux with X11.
#
# It does what Node cannot do (read an app's accessibility tree over AT-SPI, find windows and
# where they are on the X server, send input with XTEST, activate windows with xdotool,
# take a picture with ImageMagick's import) and decides nothing. Which app may be operated, what
# a result says and how a picture's coordinates become a point on the screen is all in
# computer.ts, where it is tested. It speaks the protocol of computer.swift: one JSON request per
# line on stdin ({"id", "cmd", ...}), one answer per line on stdout ({"id", "ok", ...} or
# {"id", "ok": false, "code", "error"}).
#
# pine runs it with the system's python3, isolated (-I), and every program it starts by its
# absolute path with fixed arguments. Points are pixels of the X screen, origin top left.
#
# X11 sends keys and clicks to whatever window is in front or under the pointer, not to a
# process. So where a request names the app (`pid`), this helper looks right before each piece
# of input that the app is still in front, or under the position, and stops when it is not
# (code "moved"): that is what "the keys go to this app and to no other" means on X11.
#
# Started with --demo it opens a small GTK window of its own ("Pine Demo") and does nothing
# else, for the tests.
import atexit
import ctypes
import json
import math
import os
import re
import select
import signal
import subprocess
import sys
import threading
import time
import warnings

# libatspi calls its interface functions on an accessible deprecated, and says so on every call.
warnings.filterwarnings("ignore", category=DeprecationWarning)

XDOTOOL = "/usr/bin/xdotool"
IMPORT = "/usr/bin/import"
DEMO = "Pine Demo"


class Fail(Exception):
	def __init__(self, code, message=""):
		super().__init__(message)
		self.code = code
		self.message = message


# ---- the demo window ------------------------------------------------------------------------------


def demo():
	import gi

	gi.require_version("Gtk", "3.0")
	gi.require_version("Gdk", "3.0")
	from gi.repository import Gdk, GLib, Gtk

	GLib.set_application_name(DEMO)
	GLib.set_prgname(DEMO)
	win = Gtk.Window(title=DEMO)
	win.set_default_size(360, 220)
	box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
	bar = Gtk.MenuBar()
	top = Gtk.MenuItem(label="Demo")
	menu = Gtk.Menu()
	reset = Gtk.MenuItem(label="Reset")
	accel = Gtk.AccelGroup()
	win.add_accel_group(accel)
	reset.add_accelerator("activate", accel, ord("r"), Gdk.ModifierType.CONTROL_MASK, Gtk.AccelFlags.VISIBLE)
	menu.append(reset)
	top.set_submenu(menu)
	bar.append(top)
	field = Gtk.Entry()
	field.set_placeholder_text("A word")
	button = Gtk.Button(label="Shout")
	loud = Gtk.CheckButton(label="Loud")
	result = Gtk.Label(label="Nothing yet")

	def shout(_):
		result.set_text(field.get_text().upper() + ("!!!" if loud.get_active() else "!"))

	def clear(_):
		field.set_text("")
		result.set_text("Nothing yet")

	button.connect("clicked", shout)
	reset.connect("activate", clear)
	for w in (bar, field, button, loud, result):
		box.pack_start(w, False, False, 0)
	win.add(box)
	win.connect("destroy", Gtk.main_quit)
	win.show_all()
	Gtk.main()


if "--demo" in sys.argv:
	demo()
	sys.exit(0)


def notice_pill(x, y, w, h, ms, text):
	try:
		import cairo
		import gi

		gi.require_version("Gtk", "3.0")
		gi.require_version("Gdk", "3.0")
		from gi.repository import GLib, Gtk
	except Exception:  # noqa: BLE001
		return

	win = Gtk.Window(type=Gtk.WindowType.POPUP)
	screen = win.get_screen()
	visual = screen.get_rgba_visual()
	if visual is None or not screen.is_composited():
		return

	# Measure text once using a scratch surface so the popup fits just the pill + drop shadow.
	probe = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1, 1)
	pcr = cairo.Context(probe)
	pcr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
	pcr.set_font_size(15.0)
	ext = pcr.text_extents(text)
	dot = 8.0
	gap = 10.0
	pad_x = 20.0
	margin = 28.0
	pill_h = max(44.0, ext.height + 24.0)
	pill_w = pad_x + dot + gap + ext.x_advance + pad_x
	bw = int(math.ceil(pill_w + margin * 2.0))
	bh = int(math.ceil(pill_h + margin * 2.0))

	def rounded_pill(cr, rx, ry, rw, rh):
		r = rh / 2.0
		cr.new_sub_path()
		cr.arc(rx + r, ry + r, r, math.pi / 2.0, 3.0 * math.pi / 2.0)
		cr.arc(rx + rw - r, ry + r, r, -math.pi / 2.0, math.pi / 2.0)
		cr.close_path()

	def on_draw(_widget, cr):
		cr.set_operator(cairo.OPERATOR_SOURCE)
		cr.set_source_rgba(0, 0, 0, 0)
		cr.paint()
		cr.set_operator(cairo.OPERATOR_OVER)

		px = (bw - pill_w) / 2.0
		py = (bh - pill_h) / 2.0
		for i in range(5, 0, -1):
			inflate = i * 2.5
			rounded_pill(cr, px - inflate, py - inflate + 4.0, pill_w + inflate * 2.0, pill_h + inflate * 2.0)
			cr.set_source_rgba(0, 0, 0, 0.03 + (5 - i) * 0.02)
			cr.fill()

		rounded_pill(cr, px, py, pill_w, pill_h)
		cr.set_source_rgba(0.957, 0.986, 0.976, 0.96)
		cr.fill_preserve()
		cr.set_source_rgba(0.24, 0.80, 0.67, 0.32)
		cr.set_line_width(1.0)
		cr.stroke()

		cr.arc(px + pad_x + dot / 2.0, py + pill_h / 2.0, dot / 2.0, 0, 2.0 * math.pi)
		cr.set_source_rgba(0.22, 0.78, 0.65, 0.95)
		cr.fill()

		cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
		cr.set_font_size(15.0)
		cr.set_source_rgba(0.082, 0.420, 0.353, 1.0)
		cr.move_to(px + pad_x + dot + gap - ext.x_bearing, py + (pill_h - ext.height) / 2.0 - ext.y_bearing)
		cr.show_text(text)
		return False

	win.set_visual(visual)
	win.set_app_paintable(True)
	win.set_decorated(False)
	win.set_accept_focus(False)
	win.set_skip_taskbar_hint(True)
	win.set_skip_pager_hint(True)
	win.set_keep_above(True)
	win.set_default_size(bw, bh)
	win.resize(bw, bh)
	win.move(int(round(x + (w - bw) / 2.0)), int(round(y + (h - bh) / 2.0)))
	win.connect("draw", on_draw)
	win.set_opacity(0.0)
	win.show_all()
	win.input_shape_combine_region(cairo.Region())

	total = max(0.8, min(10.0, float(ms) / 1000.0))
	fade_in = min(0.22, total * 0.2)
	fade_out = min(0.55, total * 0.35)
	started = time.monotonic()

	def tick():
		elapsed = time.monotonic() - started
		if elapsed >= total:
			win.destroy()
			Gtk.main_quit()
			return False
		if elapsed < fade_in:
			alpha = elapsed / fade_in
		elif elapsed > total - fade_out:
			alpha = (total - elapsed) / fade_out
		else:
			alpha = 1.0
		win.set_opacity(max(0.0, min(1.0, alpha)))
		return True

	GLib.timeout_add(16, tick)
	Gtk.main()


if "--notice" in sys.argv:
	idx = sys.argv.index("--notice")
	if idx + 6 < len(sys.argv):
		notice_pill(int(sys.argv[idx + 1]), int(sys.argv[idx + 2]), int(sys.argv[idx + 3]), int(sys.argv[idx + 4]), int(sys.argv[idx + 5]), sys.argv[idx + 6].strip())
	sys.exit(0)

import gi  # noqa: E402

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402
from Xlib import X, XK, Xatom, display  # noqa: E402
from Xlib.error import CatchError, XError  # noqa: E402
from Xlib.ext import xtest  # noqa: E402
from Xlib.keysymdef.xkb import XK_ISO_Level3_Shift  # noqa: E402

# ---- the X server ---------------------------------------------------------------------------------

d = display.Display()
root = d.screen().root
_atoms = {}


def atom(name):
	if name not in _atoms:
		_atoms[name] = d.intern_atom(name)
	return _atoms[name]


def prop(w, name, kind=X.AnyPropertyType):
	try:
		p = w.get_full_property(atom(name), kind)
	except XError:
		return None
	return p.value if p is not None else None


def window(wid):
	return d.create_resource_object("window", int(wid))


def supports_client_ids():
	if not d.has_extension("X-Resource"):
		return False
	try:
		v = d.res_query_version()
		return (v.server_major, v.server_minor) >= (1, 2)
	except XError:
		return False


CLIENT_IDS = supports_client_ids()


def wm_pid(w):
	# XRes identifies the client that owns the XID, even for apps and popups that
	# don't set _NET_WM_PID. The property is only a fallback on older servers.
	if CLIENT_IDS:
		from Xlib.ext.res import LocalClientPIDMask
		try:
			ids = d.res_query_client_ids([{"client": w.id, "mask": LocalClientPIDMask}]).ids
			return next((int(i.value[0]) for i in ids if i.value), 0)
		except XError:
			return 0
	v = prop(w, "_NET_WM_PID", Xatom.CARDINAL)
	return int(v[0]) if v is not None and len(v) else 0


def owner_pid(w):
	# Without XRes an app usually puts the PID on its top-level window only.
	for _ in range(32):
		if not hasattr(w, "id") or w.id == root.id:
			return 0
		pid = wm_pid(w)
		if pid or CLIENT_IDS:
			return pid
		w = w.query_tree().parent
	return 0


def title(w):
	v = prop(w, "_NET_WM_NAME", atom("UTF8_STRING"))
	if v is None:
		v = prop(w, "WM_NAME")
	if v is None:
		return ""
	return v.decode("utf-8", "replace") if isinstance(v, bytes) else str(v)


def wm_class(w):
	try:
		c = w.get_wm_class()
	except XError:
		return None
	return c


def has_wm():
	return prop(root, "_NET_SUPPORTING_WM_CHECK") is not None


def clients():
	"""The windows of apps, from the back to the front."""
	v = prop(root, "_NET_CLIENT_LIST_STACKING", Xatom.WINDOW)
	if v is None:
		v = prop(root, "_NET_CLIENT_LIST", Xatom.WINDOW)
	if v is not None:
		return [window(x) for x in v]
	# Without a window manager the apps' windows are the screen's own children.
	out = []
	for w in root.query_tree().children:
		try:
			a = w.get_attributes()
			if a.map_state == X.IsViewable and not a.override_redirect and wm_pid(w):
				out.append(w)
		except XError:
			pass
	return out


def kind_ok(w):
	types = prop(w, "_NET_WM_WINDOW_TYPE", Xatom.ATOM)
	if types is None:
		return True
	bad = {atom(n) for n in ("_NET_WM_WINDOW_TYPE_DOCK", "_NET_WM_WINDOW_TYPE_DESKTOP", "_NET_WM_WINDOW_TYPE_TOOLBAR", "_NET_WM_WINDOW_TYPE_MENU", "_NET_WM_WINDOW_TYPE_SPLASH", "_NET_WM_WINDOW_TYPE_NOTIFICATION")}
	return not any(t in bad for t in types)


def minimized(w):
	state = prop(w, "_NET_WM_STATE", Xatom.ATOM)
	if state is not None and atom("_NET_WM_STATE_HIDDEN") in state:
		return True
	s = prop(w, "WM_STATE")
	return s is not None and len(s) and int(s[0]) == 3


def rect(w):
	"""Where a window is on the screen, with the frame the window manager draws around it."""
	g = w.get_geometry()
	t = root.translate_coords(w, 0, 0)
	x, y, width, height = t.x, t.y, g.width, g.height
	frame = prop(w, "_NET_FRAME_EXTENTS", Xatom.CARDINAL)
	if frame is not None and len(frame) == 4:
		left, right, top, bottom = (int(n) for n in frame)
		x, y, width, height = x - left, y - top, width + left + right, height + top + bottom
	# A window that draws its own frame has a shadow around it that is no part of it.
	gtk = prop(w, "_GTK_FRAME_EXTENTS", Xatom.CARDINAL)
	if gtk is not None and len(gtk) == 4:
		left, right, top, bottom = (int(n) for n in gtk)
		x, y, width, height = x + left, y + top, width - left - right, height - top - bottom
	return (x, y, max(0, width), max(0, height))


def screen_rect():
	g = root.get_geometry()
	return (0, 0, g.width, g.height)


def displays():
	out = []
	try:
		mons = root.xrandr_get_monitors().monitors
		for i, m in enumerate(sorted(mons, key=lambda m: 0 if m.primary else 1)):
			out.append({"index": i + 1, "x": m.x, "y": m.y, "w": m.width_in_pixels, "h": m.height_in_pixels, "main": bool(m.primary) or i == 0})
	except Exception:
		pass
	if not out:
		_, _, w, h = screen_rect()
		out = [{"index": 1, "x": 0, "y": 0, "w": w, "h": h, "main": True}]
	return out


def toplevel(w):
	"""The app window a window belongs to: itself, or the one above it that is an app's."""
	ids = {c.id for c in clients()}
	for _ in range(32):
		if w is None or w.id == root.id:
			return None
		if w.id in ids:
			return w
		try:
			p = w.query_tree().parent
		except XError:
			return None
		w = p
	return None


def active():
	"""The app window in front."""
	v = prop(root, "_NET_ACTIVE_WINDOW", Xatom.WINDOW)
	if v is not None and len(v) and v[0]:
		return window(v[0])
	try:
		f = d.get_input_focus().focus
	except XError:
		return None
	if not hasattr(f, "id"):
		return None
	return toplevel(f)


def front_pid():
	w = active()
	return wm_pid(w) if w is not None else 0


def window_at(x, y):
	# Let X hit-test the actual window tree, not just the rectangles in the WM's
	# client list. That list misses override-redirect menus and other overlays.
	# A window may extend off screen, but X would clamp the pointer to the edge.
	_, _, width, height = screen_rect()
	if not (0 <= x < width and 0 <= y < height):
		return None
	w = root
	for _ in range(32):
		child = w.translate_coords(root, x, y).child
		if not child:
			return w if w.id != root.id else None
		w = child
	return None


# ---- processes and apps ---------------------------------------------------------------------------


def parent_of(pid):
	try:
		with open("/proc/%d/stat" % pid) as f:
			return int(f.read().rsplit(")", 1)[1].split()[1])
	except (OSError, ValueError, IndexError):
		return 0


def comm(pid):
	try:
		with open("/proc/%d/comm" % pid) as f:
			return f.read().strip()
	except OSError:
		return ""


def exe(pid):
	try:
		return os.readlink("/proc/%d/exe" % pid)
	except OSError:
		return ""


def alive(pid):
	return pid > 0 and os.path.exists("/proc/%d" % pid)


def windows_by_pid():
	out = {}
	for w in clients():
		try:
			pid = wm_pid(w)
			if pid and kind_ok(w):
				out.setdefault(pid, []).append(w)
		except XError:
			pass
	# The front window first, as on a Mac.
	for pid in out:
		out[pid].reverse()
	return out


def atspi_apps():
	out = {}
	try:
		desk = Atspi.get_desktop(0)
		if desk is None:
			return out
		for i in range(desk.get_child_count()):
			a = desk.get_child_at_index(i)
			if a is None:
				continue
			try:
				out[a.get_process_id()] = a
			except GLib.Error:
				pass
	except GLib.Error:
		pass
	return out


def host_pids():
	"""The app pine runs in: the first process above this one that has a window, and the terminal window named in WINDOWID."""
	wins = windows_by_pid()
	found = []
	pid = os.getppid()
	for _ in range(32):
		if pid <= 1:
			break
		if pid in wins:
			found.append(pid)
			break
		pid = parent_of(pid)
	wid = os.environ.get("WINDOWID", "")
	if wid.isdigit():
		try:
			p = wm_pid(window(int(wid)))
			if p and p not in found:
				found.append(p)
		except XError:
			pass
	return found


HOST = host_pids()


def name_of(pid, app=None):
	if app is None:
		app = atspi_apps().get(pid)
	if app is not None:
		try:
			n = app.get_name()
			if n:
				return n
		except GLib.Error:
			pass
	wins = windows_by_pid().get(pid) or []
	for w in wins:
		c = wm_class(w)
		if c and c[1]:
			return c[1]
	return comm(pid) or ("pid %d" % pid)


def info(pid, app=None):
	return {"name": name_of(pid, app), "pid": pid, "bundle": exe(pid), "host": pid in HOST, "front": front_pid() == pid, "hidden": False}


def names(pid, app=None):
	out = [name_of(pid, app), comm(pid), os.path.basename(exe(pid))]
	for w in windows_by_pid().get(pid) or []:
		c = wm_class(w)
		if c:
			out.extend(c)
	return {n.lower() for n in out if n}


def look_up(query):
	q = query.strip().lower()
	if not q:
		return None
	wins = windows_by_pid()
	apps = atspi_apps()
	# An app with windows before one without.
	for pid in list(wins) + [p for p in apps if p not in wins]:
		if q in names(pid, apps.get(pid)):
			return pid
	return None


def running(p):
	pid = p.get("pid")
	if type(pid) is not int or not alive(pid):
		raise Fail("not_running", "the app is not running any more")
	return pid


# ---- references -----------------------------------------------------------------------------------

elements = {}
refs = {}
counter = [0]


def ref_for(acc):
	r = refs.get(acc)
	if r:
		return r
	if len(elements) > 50000:
		elements.clear()
		refs.clear()
	counter[0] += 1
	r = "e%d" % counter[0]
	refs[acc] = r
	elements[r] = acc
	return r


def element(p):
	acc = elements.get(str(p.get("ref", "")))
	if acc is None:
		raise Fail("gone", "no control has this reference")
	return acc


def win_ref(w):
	return "x%d" % w.id


def win_of(p):
	r = str(p.get("ref", ""))
	if not r.startswith("x") or not r[1:].isdigit():
		return None
	w = window(int(r[1:]))
	try:
		w.get_geometry()
	except XError:
		raise Fail("gone", "this window does not exist any more")
	return w


def app_window(p, pid):
	w = win_of(p)
	if w is None or wm_pid(w) != pid:
		raise Fail("gone", "this window no longer belongs to the app")
	return w


def describe(w, index, front=None):
	x, y, width, height = rect(w)
	out = {"index": index, "ref": win_ref(w), "title": title(w), "x": x, "y": y, "w": width, "h": height}
	if minimized(w):
		out["minimized"] = True
	if front is not None and front.id == w.id:
		out["main"] = True
	return out


def window_list(pid):
	f = active()
	return [describe(w, i + 1, f) for i, w in enumerate(windows_by_pid().get(pid) or [])]


# ---- the outline ----------------------------------------------------------------------------------

# AT-SPI's roles in the words of macOS's accessibility, which computer.ts turns into an outline.
ROLES = {
	"push-button": "AXButton", "button": "AXButton", "toggle-button": ("AXCheckBox", "AXToggle"), "check-box": "AXCheckBox", "radio-button": "AXRadioButton",
	"text": "AXTextField", "entry": "AXTextField", "password-text": ("AXTextField", "AXSecureTextField"), "label": "AXStaticText", "static": "AXStaticText",
	"paragraph": "AXStaticText", "caption": "AXStaticText", "link": "AXLink", "panel": "AXGroup", "filler": "AXGroup", "section": "AXGroup", "form": "AXGroup",
	"grouping": "AXGroup", "viewport": "AXGroup", "scroll-pane": "AXScrollArea", "split-pane": "AXSplitGroup", "layered-pane": "AXGroup", "internal-frame": "AXGroup",
	"table": "AXTable", "tree-table": "AXTable", "tree": "AXOutline", "list": "AXList", "list-box": "AXList", "table-row": "AXRow", "list-item": "AXRow",
	"tree-item": "AXRow", "table-cell": "AXCell", "menu": "AXMenu", "menu-item": "AXMenuItem", "check-menu-item": "AXMenuItem", "radio-menu-item": "AXMenuItem",
	"tool-bar": "AXToolbar", "page-tab-list": "AXTabGroup", "page-tab": ("AXButton", "AXTabButton"), "slider": "AXSlider", "spin-button": "AXIncrementor",
	"combo-box": "AXComboBox", "heading": "AXHeading", "document-web": "AXWebArea", "document-frame": "AXWebArea", "document-text": "AXTextArea",
	"image": "AXImage", "icon": "AXImage", "progress-bar": "AXProgressIndicator", "dialog": "AXSheet", "alert": ("AXSheet", "AXDialog"), "file-chooser": "AXSheet",
	"frame": "AXWindow", "window": "AXWindow", "status-bar": "AXStatusBar", "column-header": "AXColumnHeader", "row-header": "AXRowHeader",
}
SKIPPED = {"scroll-bar", "separator", "menu-bar", "tear-off-menu-item", "redundant-object"}
PRESS = ("click", "press", "activate", "toggle", "jump", "open", "select")
EDITABLE = {"text", "entry", "password-text", "combo-box", "spin-button", "slider", "document-text", "paragraph", "terminal"}
ROWS = {"table-row", "list-item", "tree-item", "page-tab"}
# What holds rows: only those that can be seen are listed, the rest is reached by scrolling.
HOLDERS = {"table", "tree-table", "tree", "list", "list-box"}


def nick(acc):
	try:
		return acc.get_role().value_nick
	except (GLib.Error, AttributeError):
		return "unknown"


def role_of(r):
	m = ROLES.get(r)
	if m is None:
		return ("AX" + "".join(p.capitalize() for p in r.split("-")), None)
	return m if isinstance(m, tuple) else (m, None)


def interfaces(acc):
	try:
		return set(acc.get_interfaces())
	except GLib.Error:
		return set()


def states(acc):
	try:
		s = acc.get_state_set()
	except GLib.Error:
		return set()
	return {t for t in ("SENSITIVE", "ENABLED", "FOCUSED", "SELECTED", "CHECKED", "INDETERMINATE", "EDITABLE", "SHOWING", "VISIBLE", "PRESSED", "EXPANDABLE", "DEFUNCT") if s.contains(getattr(Atspi.StateType, t))}


def action_names(acc, ifs):
	if "Action" not in ifs:
		return []
	try:
		return [Atspi.Action.get_action_name(acc, i) for i in range(Atspi.Action.get_n_actions(acc))]
	except GLib.Error:
		return []


def text_of(acc, ifs, limit=6000):
	if "Text" not in ifs:
		return None, 0
	try:
		n = Atspi.Text.get_character_count(acc)
		return Atspi.Text.get_text(acc, 0, min(n, limit)), max(0, n - limit)
	except GLib.Error:
		return None, 0


def extents(acc):
	try:
		e = Atspi.Component.get_extents(acc, Atspi.CoordType.SCREEN)
		return (e.x, e.y, e.width, e.height)
	except (GLib.Error, AttributeError):
		return None


def node(acc, depth, walk, holder=False):
	if walk["count"] >= walk["limit"] or depth > 60:
		walk["cut"] = True
		return None
	r = nick(acc)
	if r in SKIPPED:
		return None
	st = states(acc)
	if "DEFUNCT" in st or (holder and "SHOWING" not in st):
		return None
	walk["count"] += 1
	role, subrole = role_of(r)
	n = {"role": role}
	if subrole:
		n["subrole"] = subrole
	try:
		name = acc.get_name() or ""
		desc = acc.get_description() or ""
	except GLib.Error:
		name, desc = "", ""
	if name:
		n["title"] = name
	if desc and desc != name:
		n["desc"] = desc
	ifs = interfaces(acc)
	if r in EDITABLE or role == "AXTextField":
		value, more = text_of(acc, ifs)
		if subrole == "AXSecureTextField":
			value = None
		if value:
			n["value"] = value
			if more:
				n["more"] = more
	if "Value" in ifs and r in ("slider", "spin-button", "progress-bar", "scroll-bar"):
		try:
			n["value"] = Atspi.Value.get_current_value(acc)
		except GLib.Error:
			pass
	if role in ("AXCheckBox", "AXRadioButton"):
		n["value"] = 2 if "INDETERMINATE" in st else 1 if ("CHECKED" in st or "PRESSED" in st) else 0
	if "SENSITIVE" not in st and "ENABLED" not in st:
		n["disabled"] = True
	if "FOCUSED" in st:
		n["focused"] = True
	if "SELECTED" in st:
		n["selected"] = True
	acts = action_names(acc, ifs)
	press = any(a in PRESS for a in acts) and r not in ("frame", "window", "panel", "filler", "scroll-pane", "label")
	edit = ("EditableText" in ifs and "EDITABLE" in st) or ("Value" in ifs and r in ("slider", "spin-button"))
	if press:
		n["press"] = True
	if edit:
		n["edit"] = True
	if press or edit or r in ROWS or r in EDITABLE and ("EDITABLE" in st):
		n["ref"] = ref_for(acc)
	children = []
	try:
		count = acc.get_child_count()
	except GLib.Error:
		count = 0
	# A list of thousands is its rows on the screen.
	for i in range(min(count, 5000)):
		try:
			kid = acc.get_child_at_index(i)
		except GLib.Error:
			continue
		if kid is None:
			continue
		c = node(kid, depth + 1, walk, r in HOLDERS)
		if c is not None:
			children.append(c)
	if children:
		n["children"] = children
	return n


def frame_for(pid, w):
	"""The accessible of an app that is a window of the X server."""
	apps = atspi_apps()
	app = apps.get(pid)
	if app is None:
		raise Fail("undescribed", "")
	want = title(w)
	wx, wy, ww, wh = rect(w)
	frames = []
	try:
		for i in range(app.get_child_count()):
			c = app.get_child_at_index(i)
			if c is not None:
				frames.append(c)
	except GLib.Error:
		pass
	best = None
	for c in frames:
		try:
			if want and c.get_name() == want:
				return c
		except GLib.Error:
			continue
	for c in frames:
		e = extents(c)
		if e and abs(e[0] - wx) < 60 and abs(e[1] - wy) < 60 and abs(e[2] - ww) < 120 and abs(e[3] - wh) < 120:
			best = best or c
	if best is not None:
		return best
	if len(frames) == 1:
		return frames[0]
	raise Fail("undescribed", "")


def descendant(acc, roles, depth=0):
	if depth > 8:
		return None
	try:
		count = acc.get_child_count()
	except GLib.Error:
		return None
	for i in range(min(count, 200)):
		try:
			kid = acc.get_child_at_index(i)
		except GLib.Error:
			continue
		if kid is None:
			continue
		if nick(kid) in roles:
			return kid
		found = descendant(kid, roles, depth + 1)
		if found is not None:
			return found
	return None


MODS_SHORT = {"control": "ctrl", "primary": "ctrl", "ctrl": "ctrl", "alt": "alt", "mod1": "alt", "shift": "shift", "super": "super", "meta": "meta"}


def shortcut(acc, ifs):
	"""A menu entry's shortcut as GTK writes it ("<Control>s", the third of "mnemonic;sequence;shortcut") in pine's words."""
	if "Action" not in ifs:
		return None
	try:
		raw = Atspi.Action.get_key_binding(acc, 0) or ""
	except GLib.Error:
		return None
	parts = raw.split(";")
	key = parts[2] if len(parts) > 2 and parts[2] else (parts[0] if len(parts) == 1 and "<" in parts[0] else "")
	if not key:
		return None
	mods = [MODS_SHORT.get(m.lower(), m.lower()) for m in re.findall(r"<([^>]+)>", key)]
	rest = re.sub(r"<[^>]+>", "", key).lower()
	return "+".join(mods + [rest]) if rest else None


def menu_items(parent):
	out = []
	try:
		count = parent.get_child_count()
	except GLib.Error:
		return out
	for i in range(min(count, 200)):
		try:
			kid = parent.get_child_at_index(i)
		except GLib.Error:
			continue
		if kid is None:
			continue
		r = nick(kid)
		if r not in ("menu", "menu-item", "check-menu-item", "radio-menu-item"):
			continue
		try:
			t = kid.get_name() or ""
		except GLib.Error:
			continue
		if not t:
			continue
		st = states(kid)
		item = {"ref": ref_for(kid), "title": t}
		if "SENSITIVE" not in st and "ENABLED" not in st:
			item["disabled"] = True
		if "CHECKED" in st:
			item["mark"] = "✓"
		s = shortcut(kid, interfaces(kid))
		if s:
			item["shortcut"] = s
		if r == "menu":
			item["submenu"] = True
		out.append(item)
	return out


# ---- input ----------------------------------------------------------------------------------------


def xdo(*args, timeout=10):
	try:
		p = subprocess.run([XDOTOOL] + [str(a) for a in args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
	except subprocess.TimeoutExpired:
		raise Fail("failed", "xdotool did not finish")
	return p.returncode, p.stdout.decode("utf-8", "replace"), p.stderr.decode("utf-8", "replace")


def focused(pid, w=None):
	# The WM's active window can lag behind X's actual keyboard focus.
	f = active()
	return f is not None and (w is None or f.id == w.id) and wm_pid(f) == pid and owner_pid(d.get_input_focus().focus) == pid


# The MCP server closes stdin on cancellation. Stop even in the middle of a hold.
connection = select.poll()
connection.register(sys.stdin, select.POLLHUP | select.POLLERR | select.POLLRDHUP)


def in_front(pid):
	if connection.poll(0):
		raise Fail("ended", "input cancelled")
	if not alive(pid) or not focused(pid):
		raise Fail("moved")


def idle_input():
	# Don't take over a drag or release a key the owner was holding.
	if any(d.query_keymap()) or root.query_pointer().mask & (X.Button1Mask | X.Button2Mask | X.Button3Mask | X.Button4Mask | X.Button5Mask):
		raise Fail("failed", "a key or mouse button is already down. Wait until it's released and try again")


def point(e):
	# computer.ts sends pixel centres. Rounding up can put the last pixel outside the window.
	return math.floor(num(e, "x")), math.floor(num(e, "y"))


def check_pointer(pid, expected=None):
	pos = root.query_pointer()
	at = (pos.root_x, pos.root_y)
	if not pos.same_screen or (expected is not None and at != expected) or owner_pid(window_at(*at)) != pid:
		raise Fail("moved")


BUTTONS = {"left": 1, "middle": 2, "right": 3, "back": 8, "forward": 9}
NAMED = {
	"return": "Return", "tab": "Tab", "space": "space", "delete": "BackSpace", "forwarddelete": "Delete",
	"escape": "Escape", "left": "Left", "right": "Right", "up": "Up", "down": "Down", "home": "Home", "end": "End",
	"pageup": "Prior", "pagedown": "Next", "insert": "Insert", "menu": "Menu", "pause": "Pause", "printscreen": "Print",
	"scrolllock": "Scroll_Lock", "numlock": "Num_Lock", "capslock": "Caps_Lock",
	"ctrl": "Control_L Control_R", "shift": "Shift_L Shift_R", "alt": "Alt_L Alt_R",
	"rightctrl": "Control_R", "rightshift": "Shift_R", "rightalt": "Alt_R ISO_Level3_Shift",
	"numpadadd": "KP_Add", "numpadsubtract": "KP_Subtract", "numpadmultiply": "KP_Multiply", "numpaddivide": "KP_Divide",
	"numpaddecimal": "KP_Decimal KP_Separator", "numpadenter": "KP_Enter", "numpadequal": "KP_Equal", "numpadclear": "Clear",
	**{"f%d" % i: "F%d" % i for i in range(1, 25)},
	**{"numpad%d" % i: "KP_%d" % i for i in range(10)},
}


class XkbState(ctypes.Structure):
	_fields_ = [("group", ctypes.c_ubyte), ("locked_group", ctypes.c_ubyte), ("base_group", ctypes.c_ushort),
		("latched_group", ctypes.c_ushort), ("modifiers", ctypes.c_ubyte * 9), ("ptr_buttons", ctypes.c_ushort)]


def keyboard(typing=False):
	# python-xlib's core keymap conflates alternate layouts with AltGr levels.
	# Ask XKB (in xdotool's libX11) what each key actually produces in this group.
	x = ctypes.CDLL("libX11.so.6")
	x.XOpenDisplay.restype = ctypes.c_void_p
	conn = ctypes.c_void_p(x.XOpenDisplay(None))
	if not conn:
		raise Fail("failed", "X11 can't read the current keyboard layout")
	try:
		state = XkbState()
		if x.XkbGetState(conn, 0x100, ctypes.byref(state)) != 0:  # XkbUseCoreKbd
			raise Fail("failed", "X11 can't read the current keyboard layout")
		# Find the physical keypad digits even with Num Lock off. Never toggle it here.
		# Text, unlike a shortcut, must account for Caps Lock as it stands (locked_mods).
		base = (state.group << 13) | (state.modifiers[3] if typing else x.XkbKeysymToModifiers(conn, ctypes.c_ulong(XK.XK_Num_Lock)))
		level3 = x.XkbKeysymToModifiers(conn, ctypes.c_ulong(XK_ISO_Level3_Shift))
		keys = {}
		used, sym = ctypes.c_uint(), ctypes.c_ulong()
		for mask in dict.fromkeys((0, X.ShiftMask, level3, level3 | X.ShiftMask)):
			mods = ()
			if mask & X.ShiftMask:
				mods = keys.get(XK.XK_Shift_L) or keys.get(XK.XK_Shift_R)
				if not mods:
					continue
			if mask & level3:
				if XK_ISO_Level3_Shift not in keys:
					continue
				mods += keys[XK_ISO_Level3_Shift]
			for code in range(d.display.info.min_keycode, d.display.info.max_keycode + 1):
				if x.XkbLookupKeySym(conn, code, base | mask, ctypes.byref(used), ctypes.byref(sym)) and sym.value:
					keys.setdefault(sym.value, mods + (code,))
		return keys
	finally:
		x.XCloseDisplay(conn)


def key_codes(key, keys):
	if len(key) == 1:
		n = ord(key)
		syms = [n if n <= 255 else 0x01000000 | n]
		if n > 255 and syms[0] not in keys:
			# Some layouts (e.g. Greek) still use pre-Unicode X keysyms.
			try:
				syms.append(ctypes.CDLL("libxkbcommon.so.0").xkb_utf32_to_keysym(n))
			except (OSError, AttributeError):
				pass
	else:
		syms = [XK.string_to_keysym(s) for s in NAMED.get(key, "").split()]
	for sym in syms:
		if sym in keys:
			return keys[sym]
	raise Fail("unknown_key", 'the current keyboard layout has no key for "%s"' % key)


def inject(kind, code=0, x=0, y=0):
	# xtest_fake_input normally only logs an asynchronous X error. Catch it on
	# this request so a rejected event stops the sequence before the next one.
	err = CatchError()
	xtest.FakeInput(display=d.display, opcode=d.display.get_extension_major(xtest.extname), onerror=err,
		event_type=kind, detail=code, time=X.CurrentTime, root=root if kind == X.MotionNotify else X.NONE, x=x, y=y)
	d.sync()
	if err.get_error():
		raise Fail("failed", "the X server rejected this input. Check the app before trying again")


def input_events(pid, events, request, validate_only):
	if not d.has_extension(xtest.extname):
		raise Fail("failed", "this X server doesn't support simulated input (XTEST)")
	# Resolve the whole sequence before moving the pointer or pressing any keys.
	names = {e["key"] for e in events if e["type"] in ("keyDown", "keyUp")}
	keys = keyboard() if names else {}
	codes = {name: key_codes(name, keys) for name in names}
	# Resolve missing characters before the first edit, even across visual checkpoints.
	batches = 0
	for e in events:
		if e["type"] == "text":
			batches += sum(bool(extra) for _, extra in text_batches(e["text"]))
	if batches > MAX_KEYMAP_BATCHES:
		raise Fail("failed", "split the text into shorter calls for this keyboard layout")
	if validate_only:
		return []
	if "ref" in request and not focused(pid, app_window(request, pid)):
		raise Fail("moved")
	frames = []
	idle_input()
	held = {}

	def guard(at=None):
		in_front(pid)
		if at is not None or any(release == X.ButtonRelease for release, _ in held):
			check_pointer(pid, at)

	def send(down, release, code, at=None):
		guard(at)
		# A symbol and an explicit chord can both need the same Shift key.
		item = (release, code)
		if down:
			held[item] = held.get(item, 0) + 1
			if held[item] == 1:
				inject(X.ButtonPress if at is not None else X.KeyPress, code)
		elif held[item] > 1:
			held[item] -= 1
		else:
			inject(release, code)
			del held[item]

	try:
		for e in events:
			kind = e["type"]
			if kind == "move":
				x, y = point(e)
				guard()
				if owner_pid(window_at(x, y)) != pid:
					raise Fail("moved")
				inject(X.MotionNotify, x=x, y=y)
			elif kind in ("down", "up"):
				# X clients count clicks by timing the individual press/release pairs.
				send(kind == "down", X.ButtonRelease, BUTTONS[e["button"]], point(e))
			elif kind == "scroll":
				at = point(e)
				for amount, positive, negative in ((e["dy"], 4, 5), (e["dx"], 6, 7)):
					if not amount:
						continue
					button = positive if amount > 0 else negative
					ticks = abs(amount) if e["unit"] == "tick" else max(1, round(abs(amount) / 3))
					for i in range(ticks):
						if i:
							time.sleep(0.02)
						send(True, X.ButtonRelease, button, at)
						send(False, X.ButtonRelease, button, at)
			elif kind == "capture":
				guard()
				frames.append(handle("shot", request))
				guard()
			elif kind == "text":
				type_text(e["text"], pid, e["delayMs"])
			elif kind in ("keyDown", "keyUp"):
				combo = codes[e["key"]]
				down = kind == "keyDown"
				for code in combo if down else reversed(combo):
					send(down, X.KeyRelease, code)
			elif kind == "wait":
				# A held key may auto-repeat while we wait. Stop promptly on focus loss.
				end = time.monotonic() + e["ms"] / 1000
				while True:
					guard()
					left = end - time.monotonic()
					if left <= 0:
						break
					time.sleep(min(left, 0.05))
			else:
				raise Fail("failed", "unknown input event: %s" % kind)
		return frames
	finally:
		# XTEST is global. On focus loss release only what we pressed, never send Escape.
		for release, code in reversed(held):
			try:
				inject(release, code)
			except Exception:  # still try to release the rest
				pass


# Reserve less than five seconds of the native request timeout for XKB map changes.
MAX_KEYMAP_BATCHES = 10


def text_batches(text):
	# XTEST names a keycode, not a character. Like xdotool, use unbound codes for
	# missing characters. Unlike xdotool, keep each mapping until the app has read
	# the events: Blender may translate an entire frame's worth of keycodes at once.
	keys = keyboard(typing=True)
	lo = d.display.info.min_keycode
	mapping = d.get_keyboard_mapping(lo, d.display.info.max_keycode - lo + 1)
	mods = {code for group in d.get_modifier_mapping() for code in group}
	spare = [code for code, row in enumerate(mapping, lo) if not any(row) and code not in mods]
	caps = root.query_pointer().mask & X.LockMask
	batch, extra = [], {}
	for ch in text.replace("\r\n", "\n"):
		try:
			combo = key_codes({"\r": "return", "\n": "return", "\t": "tab"}.get(ch, ch), keys)
		except Fail:
			if not spare:
				raise Fail("failed", "the keyboard has no unused key for a character outside this layout")
			if ch not in extra:
				if len(extra) == len(spare):
					yield batch, extra
					batch, extra = [], {}
				extra[ch] = spare[len(extra)]
			shift = caps and ch.islower() and len(ch.upper()) == 1
			combo = (key_codes("shift", keys) if shift else ()) + (extra[ch],)
		batch.append(combo)
	if batch:
		yield batch, extra


def type_text(text, pid, delay_ms):
	if not d.has_extension(xtest.extname):
		raise Fail("failed", "this X server doesn't support simulated input (XTEST)")
	idle_input()
	in_front(pid)
	batches = list(text_batches(text))
	if len(batches) > MAX_KEYMAP_BATCHES:
		raise Fail("failed", "split the text into shorter calls for this keyboard layout")

	def pause(ms):
		end = time.monotonic() + ms / 1000
		while True:
			in_front(pid)
			left = end - time.monotonic()
			if left <= 0:
				return
			time.sleep(min(left, 0.04))

	# XKB handles Caps Lock for Latin-1 keysyms but not their Unicode aliases.
	def symbol(c):
		return ord(c) if 0xa0 <= ord(c) <= 0xff else 0x01000000 | ord(c)

	first = True
	for batch, extra in batches:
		assigned = {}
		try:
			for ch, code in extra.items():
				old = d.get_keyboard_mapping(code, 1)[0]
				if any(old):
					raise Fail("moved")
				# Set both levels explicitly or XKB can lowercase a capital letter.
				upper = ch.upper()
				pair = (symbol(ch), symbol(upper) if len(upper) == 1 else symbol(ch))
				assigned[code] = (old, pair)
				d.change_keyboard_mapping(code, [pair])
			if assigned:
				d.sync()
				for code, (_, pair) in assigned.items():
					if tuple(d.get_keyboard_mapping(code, 1)[0][:2]) != pair:
						raise Fail("failed", "X11 couldn't map a character on this keyboard layout")
				pause(65)
			for combo in batch:
				if not first:
					pause(10 + delay_ms)
				first = False
				down = []
				try:
					for code in combo:
						in_front(pid)
						inject(X.KeyPress, code)
						down.append(code)
				finally:
					for code in reversed(down):
						inject(X.KeyRelease, code)
			if assigned:
				# XSync acknowledges the server, not the editor's event loop. A software-
				# rendered Blender frame under load can take well over 100 ms.
				pause(400)
		finally:
			# Don't overwrite another client's mapping if the layout changed under us.
			for code, (old, pair) in assigned.items():
				row = d.get_keyboard_mapping(code, 1)[0]
				if tuple(row[:2]) == pair and all(sym == 0 or sym == pair[i % 2] for i, sym in enumerate(row)):
					d.change_keyboard_mapping(code, [old])
			if assigned:
				d.sync()


# ---- pictures -------------------------------------------------------------------------------------


def clip(r):
	sx, sy, sw, sh = screen_rect()
	x0, y0 = max(r[0], sx), max(r[1], sy)
	x1, y1 = min(r[0] + r[2], sx + sw), min(r[1] + r[3], sy + sh)
	if x1 - x0 < 2 or y1 - y0 < 2:
		return None
	return (x0, y0, x1 - x0, y1 - y0)


def picture(area, directory, edge, most, png, sample):
	x, y, w, h = area
	scale = min(1.0, edge / max(w, h), (most / (w * h)) ** 0.5)
	pw, ph = max(1, round(w * scale)), max(1, round(h * scale))
	fmt = "rgb" if sample else "png" if png else "jpg"
	name = os.path.join(directory, "shot-%d-%d.%s" % (os.getpid(), int(time.time() * 1000), fmt))
	screen_glow.mask(True)
	try:
		p = subprocess.run([IMPORT, "-silent", "-window", "root", "-crop", "%dx%d+%d+%d" % (w, h, x, y), "+repage", "-resize", "%dx%d!" % (pw, ph), "-depth", "8", "-quality", "80", fmt + ":" + name], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=20)
	except subprocess.TimeoutExpired:
		raise Fail("failed", "the picture could not be taken: import did not finish")
	finally:
		screen_glow.mask(False)
	if p.returncode != 0 or not os.path.exists(name):
		raise Fail("failed", "the picture could not be taken: " + p.stderr.decode("utf-8", "replace").strip()[-300:])
	return name, pw, ph


# ---- full-display steering glow -------------------------------------------------------------------


class ScreenGlow:
	"""Pmndre green (#5de4c7) border around the display pine is steering. Click-through, override-redirect, hidden during shots."""

	def __init__(self):
		self._lock = threading.Lock()
		self._dpy = None
		self._wins = []
		self._rect = None
		self._visible = False
		self._masked = False
		self._timer = None
		self._pill = None

	def _conn(self):
		if self._dpy is None:
			self._dpy = display.Display()
		return self._dpy

	def _destroy_wins(self):
		for w in self._wins:
			try:
				w.destroy()
			except Exception:  # noqa: BLE001
				pass
		self._wins = []
		self._rect = None

	def _build(self, area):
		d = self._conn()
		scr = d.screen()
		root = scr.root
		self._destroy_wins()
		x, y, w, h = area
		if w < 8 or h < 8:
			return
		# Allocate pmndre green (#5de4c7) in the screen's colormap.
		cmap = scr.default_colormap
		pixel = cmap.alloc_color(93 * 257, 228 * 257, 199 * 257).pixel
		cm_atom = d.intern_atom("_NET_WM_CM_S%d" % d.get_default_screen())
		composited = d.get_selection_owner(cm_atom) != X.NONE
		opacity_atom = d.intern_atom("_NET_WM_WINDOW_OPACITY")
		cardinal = d.intern_atom("CARDINAL")
		try:
			from Xlib.ext import shape as xshape
		except Exception:  # noqa: BLE001
			xshape = None
		# With a compositor, three concentric opacity-stepped bands give a soft inward fade; without one, a crisp 4px edge.
		bands = [(0, 3, 0.92), (3, 10, 0.34), (13, 18, 0.14)] if composited else [(0, 4, 1.0)]
		for inset, thick, alpha in bands:
			bw = w - inset * 2
			bh = h - inset * 2
			if bw <= thick * 2 or bh <= thick * 2:
				continue
			strips = [
				(x + inset, y + inset, bw, thick),
				(x + inset, y + h - inset - thick, bw, thick),
				(x + inset, y + inset + thick, thick, bh - thick * 2),
				(x + w - inset - thick, y + inset + thick, thick, bh - thick * 2),
			]
			for sx, sy, sw, sh in strips:
				if sw < 1 or sh < 1:
					continue
				win = root.create_window(sx, sy, sw, sh, 0, scr.root_depth, X.InputOutput, X.CopyFromParent, background_pixel=pixel, override_redirect=True)
				if composited:
					win.change_property(opacity_atom, cardinal, 32, [int(alpha * 0xFFFFFFFF)])
				if xshape is not None:
					try:
						win.shape_rectangles(xshape.SO.Set, xshape.SK.Input, X.Unsorted, 0, 0, [])
					except Exception:  # noqa: BLE001
						pass
				self._wins.append(win)
		self._rect = area

	def _stop_pill_locked(self):
		proc = self._pill
		self._pill = None
		if proc is not None and proc.poll() is None:
			try:
				proc.terminate()
				proc.wait(timeout=0.3)
			except Exception:  # noqa: BLE001
				try:
					proc.kill()
				except Exception:  # noqa: BLE001
					pass

	def show(self, area, ms, text=None, notice_ms=2800):
		with self._lock:
			if self._timer is not None:
				self._timer.cancel()
				self._timer = None
			if ms <= 0:
				self._hide_locked()
				return
			try:
				if self._rect != area or not self._wins:
					self._build(area)
				self._visible = True
				if not self._masked:
					for w in self._wins:
						w.map()
					self._conn().sync()
					if text and notice_ms > 0:
						self._stop_pill_locked()
						try:
							self._pill = subprocess.Popen(
								[sys.executable, "-I", os.path.abspath(__file__), "--notice", str(area[0]), str(area[1]), str(area[2]), str(area[3]), str(int(notice_ms)), text],
								stdin=subprocess.DEVNULL,
								stdout=subprocess.DEVNULL,
								stderr=subprocess.DEVNULL,
							)
						except OSError:
							pass
			except Exception:  # noqa: BLE001
				return
			self._timer = threading.Timer(ms / 1000.0, self._expire)
			self._timer.daemon = True
			self._timer.start()

	def _expire(self):
		with self._lock:
			self._timer = None
			self._hide_locked()

	def _hide_locked(self):
		self._visible = False
		self._stop_pill_locked()
		if not self._wins:
			return
		try:
			for w in self._wins:
				w.unmap()
			if self._dpy is not None:
				self._dpy.sync()
		except Exception:  # noqa: BLE001
			pass

	def mask(self, on):
		with self._lock:
			self._masked = on
			if on:
				self._stop_pill_locked()
			if not self._visible or not self._wins:
				return
			try:
				for w in self._wins:
					if on:
						w.unmap()
					else:
						w.map()
				if self._dpy is not None:
					self._dpy.sync()
			except Exception:  # noqa: BLE001
				pass


screen_glow = ScreenGlow()
atexit.register(lambda: screen_glow.show((0, 0, 0, 0), 0))


def pick_display(pid=None, x=None, y=None):
	all_ = displays()
	if not all_:
		return screen_rect()
	def at_pt(px, py):
		for s in all_:
			if s["x"] <= px < s["x"] + s["w"] and s["y"] <= py < s["y"] + s["h"]:
				return (s["x"], s["y"], s["w"], s["h"])
		return None
	if isinstance(x, (int, float)) and isinstance(y, (int, float)):
		found = at_pt(x, y)
		if found is not None:
			return found
	if isinstance(pid, int) and pid > 0:
		for w in windows_by_pid().get(pid, []):
			try:
				if minimized(w):
					continue
				wx, wy, ww, wh = rect(w)
				if ww > 1 and wh > 1:
					found = at_pt(wx + ww / 2.0, wy + wh / 2.0)
					if found is not None:
						return found
			except XError:
				continue
	s = all_[0]
	return (s["x"], s["y"], s["w"], s["h"])


# ---- commands -------------------------------------------------------------------------------------


def num(p, key):
	v = p.get(key)
	if not isinstance(v, (int, float)):
		raise Fail("failed", "%s is missing" % key)
	return v


def bounded(fn, seconds=3.0):
	"""A press that opens a dialog may not be answered until the dialog is closed: then it is said to be unsure."""
	box = {}

	def run():
		try:
			box["value"] = fn()
		except Exception as e:  # noqa: BLE001
			box["error"] = e

	t = threading.Thread(target=run, daemon=True)
	t.start()
	t.join(seconds)
	if t.is_alive():
		return None, True
	if "error" in box:
		raise box["error"]
	return box.get("value"), False


def handle(cmd, p):
	if cmd == "status":
		try:
			desk = Atspi.get_desktop(0)
			ok = desk is not None and desk.get_child_count() >= 0
		except GLib.Error:
			ok = False
		r = {"accessibility": ok, "screen": True, "pid": os.getpid(), "system": "linux"}
		if HOST:
			r["host"] = info(HOST[0])
		return r

	if cmd == "apps":
		wins = windows_by_pid()
		apps = atspi_apps()
		f = active()
		out = []
		for pid, ws in wins.items():
			a = info(pid, apps.get(pid))
			a["windows"] = [describe(w, i + 1, f) for i, w in enumerate(ws)]
			out.append(a)
		return {"apps": out, "displays": displays(), "accessibility": True}

	if cmd == "find":
		pid = look_up(str(p.get("app", "")))
		if not pid:
			return {"running": False}
		r = info(pid, atspi_apps().get(pid))
		r["running"] = True
		return r

	if cmd == "open":
		query = str(p.get("app", "")).strip()
		if not query:
			raise Fail("failed", "app is missing")
		pid = look_up(query)
		if pid:
			r = info(pid)
			r["launched"] = False
			return r
		names_seen = open_app(query)
		for _ in range(150):
			for n in names_seen:
				pid = look_up(n)
				if pid and windows_by_pid().get(pid):
					r = info(pid)
					r["launched"] = True
					return r
			time.sleep(0.1)
		raise Fail("failed", "the app was started but did not appear")

	if cmd == "activate":
		pid = running(p)
		target = app_window(p, pid) if "ref" in p else None
		if focused(pid, target):
			return {"front": True}
		w = target
		if w is None:
			ws = windows_by_pid().get(pid) or []
			if not ws:
				return {"front": False}
			w = next((x for x in ws if not minimized(x)), ws[0])
		if wm_pid(w) != pid:
			raise Fail("gone", "this window no longer belongs to the app")
		if has_wm():
			xdo("windowactivate", "--sync", w.id, timeout=4)
		else:
			# Without a window manager that speaks EWMH: raised and given the keyboard.
			xdo("windowmap", w.id, "windowraise", w.id, "windowfocus", "--sync", w.id, timeout=4)
		for _ in range(30):
			if focused(pid, target):
				# An app that has just come forward drops the keys of its first moment.
				time.sleep(0.2)
				return {"front": focused(pid, target)}
			time.sleep(0.05)
		return {"front": False}

	if cmd == "windows":
		return {"windows": window_list(running(p))}

	if cmd == "frame":
		w = win_of(p)
		if w is not None:
			x, y, width, height = rect(w)
		else:
			e = extents(element(p))
			if not e:
				raise Fail("gone", "this control does not exist any more")
			x, y, width, height = e
		return {"x": x, "y": y, "w": width, "h": height}

	if cmd == "tree":
		pid = running(p)
		ws = windows_by_pid().get(pid) or []
		r = {"windows": window_list(pid)}
		chosen = None
		n = p.get("window")
		if isinstance(n, int):
			if n < 1 or n > len(ws):
				raise Fail("not_found", "there is no window %d" % n)
			chosen = ws[n - 1]
		else:
			f = active()
			chosen = f if f is not None and wm_pid(f) == pid else (next((x for x in ws if not minimized(x)), None) or (ws[0] if ws else None))
		if chosen is None:
			return r
		index = next(i for i, x in enumerate(ws) if x.id == chosen.id) + 1
		r["window"] = describe(chosen, index, active())
		acc = frame_for(pid, chosen)
		walk = {"count": 0, "cut": False, "limit": int(p.get("max") or 2500)}
		root_node = node(acc, 0, walk)
		if root_node is not None:
			root_node["role"] = "AXWindow"
			root_node["title"] = title(chosen) or root_node.get("title", "")
			root_node.pop("ref", None)
			r["root"] = root_node
		r["cut"] = walk["cut"]
		return r

	if cmd == "menu":
		pid = running(p)
		if p.get("ref"):
			parent = element(p)
		else:
			ws = windows_by_pid().get(pid) or []
			f = active()
			w = f if f is not None and wm_pid(f) == pid else (ws[0] if ws else None)
			if w is None:
				return {"items": []}
			parent = descendant(frame_for(pid, w), {"menu-bar"})
			if parent is None:
				return {"items": []}
		return {"items": menu_items(parent)}

	if cmd == "whose":
		acc = element(p)
		try:
			pid = acc.get_process_id()
		except GLib.Error:
			raise Fail("gone", "this control does not exist any more")
		role, subrole = role_of(nick(acc))
		r = {"pid": pid, "role": role}
		if subrole:
			r["subrole"] = subrole
		try:
			t = acc.get_name() or acc.get_description()
		except GLib.Error:
			t = ""
		if t:
			r["title"] = t
		return r

	if cmd == "press":
		acc = element(p)
		ifs = interfaces(acc)
		acts = action_names(acc, ifs)
		for want in PRESS:
			if want in acts:
				i = acts.index(want)
				done, unsure = bounded(lambda: Atspi.Action.do_action(acc, i))
				if unsure:
					return {"done": True, "unsure": True}
				if not done:
					raise Fail("failed", "this control cannot be pressed")
				return {"done": True}
		# A row or a tab is selected by what holds it.
		try:
			parent = acc.get_parent()
			if parent is not None and "Selection" in interfaces(parent):
				if Atspi.Selection.select_child(parent, acc.get_index_in_parent()):
					return {"done": True, "selected": True}
		except GLib.Error:
			pass
		e = extents(acc)
		if not e or e[2] <= 0 or e[3] <= 0:
			raise Fail("failed", "this control cannot be pressed")
		return {"done": False, "x": e[0] + e[2] / 2, "y": e[1] + e[3] / 2}

	if cmd == "set":
		acc = element(p)
		text = p.get("text")
		if not isinstance(text, str):
			raise Fail("failed", "text is missing")
		ifs = interfaces(acc)
		try:
			acc.grab_focus()
		except GLib.Error:
			pass
		try:
			if "EditableText" in ifs and "EDITABLE" in states(acc):
				if Atspi.EditableText.set_text_contents(acc, text):
					return {"done": True}
			if "Value" in ifs:
				try:
					if Atspi.Value.set_current_value(acc, float(text)):
						return {"done": True}
				except ValueError:
					pass
		except GLib.Error as e:
			raise Fail("failed", "writing did not work: %s" % e.message)
		e = extents(acc)
		if not e or e[2] <= 0 or e[3] <= 0:
			raise Fail("failed", "this control takes no text")
		return {"done": False, "x": e[0] + e[2] / 2, "y": e[1] + e[3] / 2}

	if cmd == "at":
		x, y = point(p)
		w = window_at(x, y)
		wpid = owner_pid(w)
		if not alive(wpid):
			return {}
		# X alone identifies e.g. a Blender viewport. AT-SPI can add a control
		# description, but a missing accessibility tree must not hide its owner.
		r = {"wpid": wpid, "wname": name_of(wpid)}
		try:
			top = toplevel(w)
			if top is None or wm_pid(top) != wpid:
				return r
			acc = frame_for(wpid, top)
			pid = acc.get_process_id()
			if pid > 0:
				r["pid"] = pid
				r["name"] = r["wname"] if pid == wpid else name_of(pid)
			for _ in range(60):
				kid = Atspi.Component.get_accessible_at_point(acc, int(x), int(y), Atspi.CoordType.SCREEN) if "Component" in interfaces(acc) else None
				if kid is None:
					break
				acc = kid
			role, subrole = role_of(nick(acc))
			r["role"] = role
			if subrole:
				r["subrole"] = subrole
			t = acc.get_name()
			if t:
				r["title"] = t
		except (Fail, GLib.Error):
			pass
		return r

	if cmd in ("input", "validate"):
		pid = running(p)
		events = p.get("events")
		if not isinstance(events, list) or not events:
			raise Fail("failed", "the input sequence is missing")
		return {"frames": input_events(pid, events, p, cmd == "validate")}

	if cmd == "type":
		text = p.get("text")
		if not isinstance(text, str):
			raise Fail("failed", "text is missing")
		type_text(text, running(p), p.get("delayMs", 0))
		return {}

	if cmd == "shot":
		directory = p.get("dir")
		if not isinstance(directory, str):
			raise Fail("failed", "dir is missing")
		edge = float(p.get("edge") or 1280)
		most = float(p.get("area") or 1150000)
		r = {}
		window_shot = "ref" in p or "pid" in p
		if window_shot:
			pid = running(p)
			w = app_window(p, pid)
			if minimized(w):
				raise Fail("minimized", "")
			# A picture of the screen shows the window only while it is in front.
			if not focused(pid, w):
				raise Fail("behind", "this window is behind another one")
			whole = rect(w)
			area = clip(whole)
			if area is None:
				raise Fail("failed", "this window is not on a screen")
			r["wx"], r["wy"] = whole[0], whole[1]
		else:
			all_ = displays()
			n = int(p.get("display") or 1)
			if n < 1 or n > len(all_):
				raise Fail("not_found", "there is no screen %d; there %s" % (n, "is 1 screen" if len(all_) == 1 else "are %d screens" % len(all_)))
			s = all_[n - 1]
			area = (s["x"], s["y"], s["w"], s["h"])
			r["display"] = n
			r["displays"] = len(all_)
		try:
			pos = root.query_pointer()
			if pos.same_screen:
				r.update({"cursorX": pos.root_x, "cursorY": pos.root_y})
		except XError:
			pass
		capture = area
		if "crop" in p:
			c = p["crop"]
			ax, ay, width, height = area
			x, y = math.floor(c["x"] * width), math.floor(c["y"] * height)
			cw = min(width, math.ceil((c["x"] + c["w"]) * width)) - x
			ch = min(height, math.ceil((c["y"] + c["h"]) * height)) - y
			capture = (ax + x, ay + y, cw, ch)
			r["crop"] = {"x": x / width, "y": y / height, "w": cw / width, "h": ch / height}
		name, pw, ph = picture(capture, directory, edge, most, "crop" in p, p.get("sample", False))
		if window_shot:
			try:
				if not focused(pid, w) or rect(w) != whole:
					raise Fail("moved")
			except (Fail, XError):
				os.remove(name)
				raise
		r.update({"file": name, "width": pw, "height": ph, "x": area[0], "y": area[1], "w": area[2], "h": area[3]})
		return r

	if cmd == "glow":
		ms = int(p.get("ms") if p.get("ms") is not None else 5500)
		text = str(p.get("text") or "").strip() or None
		notice_ms = int(p.get("noticeMs") if p.get("noticeMs") is not None else 2800)
		area = pick_display(p.get("pid"), p.get("x"), p.get("y"))
		screen_glow.show(area, ms, text=text, notice_ms=notice_ms)
		return {}

	raise Fail("failed", "unknown command %s" % cmd)


# ---- opening an app -------------------------------------------------------------------------------

APP_DIRS = ["/usr/share/applications", "/usr/local/share/applications", os.path.expanduser("~/.local/share/applications"), "/var/lib/flatpak/exports/share/applications", os.path.expanduser("~/.local/share/flatpak/exports/share/applications"), "/var/lib/snapd/desktop/applications"]
BIN_DIRS = ["/usr/bin", "/usr/local/bin", "/bin", "/snap/bin"]


def open_app(query):
	"""Starts an app by its name: its menu entry (a .desktop file) or a program of that name in the system's folders. Returns the names it may show up under."""
	if not re.match(r"^[A-Za-z0-9][A-Za-z0-9 ._+-]*$", query):
		raise Fail("not_found", "no app is called that")
	q = query.lower()
	from gi.repository import Gio

	for folder in APP_DIRS:
		try:
			files = sorted(os.listdir(folder))
		except OSError:
			continue
		for f in files:
			if not f.endswith(".desktop"):
				continue
			path = os.path.join(folder, f)
			try:
				a = Gio.DesktopAppInfo.new_from_filename(path)
			except (TypeError, GLib.Error):
				a = None
			if a is None:
				continue
			stem = f[: -len(".desktop")].lower()
			called = {(a.get_name() or "").lower(), stem, stem.rsplit(".", 1)[-1], (a.get_executable() or "").lower(), os.path.basename(a.get_executable() or "").lower()}
			if q not in called:
				continue
			if not a.launch([], None):
				raise Fail("failed", "the app could not be started")
			seen = {query, a.get_name() or "", os.path.basename(a.get_executable() or ""), a.get_startup_wm_class() or ""}
			return [s for s in seen if s]
	for folder in BIN_DIRS:
		path = os.path.join(folder, query)
		if os.path.isfile(path) and os.access(path, os.X_OK):
			subprocess.Popen([path], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
			return [query]
	raise Fail("not_found", "no app called %s was found" % query)


# ---- main -----------------------------------------------------------------------------------------


def main():
	# Unwind input_events even if a SIGTERM interrupts a hold.
	signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
	Atspi.init()
	# An app that hangs must not hang pine with it.
	try:
		Atspi.set_timeout(3000, 15000)
	except (AttributeError, TypeError):
		pass
	out = sys.stdout
	for line in sys.stdin:
		try:
			msg = json.loads(line)
		except ValueError:
			continue
		if not isinstance(msg, dict) or not isinstance(msg.get("cmd"), str):
			continue
		mid = msg.get("id")
		try:
			r = handle(msg["cmd"], msg)
			r["id"] = mid
			r["ok"] = True
		except Fail as f:
			r = {"id": mid, "ok": False, "code": f.code, "error": f.message}
		except GLib.Error as e:
			gone = any(s in (e.message or "") for s in ("UnknownObject", "ServiceUnknown", "UnknownMethod", "defunct", "no longer exists"))
			r = {"id": mid, "ok": False, "code": "gone" if gone else "failed", "error": "this control does not exist any more" if gone else e.message}
		except XError as e:
			r = {"id": mid, "ok": False, "code": "gone", "error": "this window does not exist any more (%s)" % e.__class__.__name__}
		except Exception as e:  # noqa: BLE001
			r = {"id": mid, "ok": False, "code": "failed", "error": "%s: %s" % (e.__class__.__name__, e)}
		out.write(json.dumps(r) + "\n")
		out.flush()


main()
