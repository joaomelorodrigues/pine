// The helper of pine's bundled MCP server "computer" (mcp/computer.ts), for Windows.
//
// It does what Node cannot do (read an app's UI Automation tree, press its controls, make mouse
// and key input, take a picture of a window) and decides nothing. Which app may be operated, what
// a result says and how a picture's coordinates become a point on the screen is all in
// computer.ts, where it is tested. It speaks the protocol of computer.swift: one JSON request per
// line on stdin ({"id", "cmd", ...}), one answer per line on stdout ({"id", "ok", ...} or
// {"id", "ok": false, "code", "error"}).
//
// pine builds it with the C# compiler of .NET Framework 4 that every Windows carries
// (src/csharp.ts): C# 5, so no string interpolation, no "?.", no expression bodies.
//
// Points are physical pixels of the virtual screen (the helper is aware of each monitor's
// scale), origin at the top left corner of the main display. UI Automation, window rectangles,
// pictures and SendInput all use them.
//
// Windows sends input to the desktop, never to a process. Check focus and pointer ownership
// before each event. If either changes, stop (code "moved") and release only what we held.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Microsoft.Win32;

class Fail : Exception {
	public string Code;
	public Fail(string code, string message) : base(message) { Code = code; }
}

static class Native {
	public delegate bool EnumProc(IntPtr hwnd, IntPtr data);

	[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
	[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
	[StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
		public uint cbSize, flags;
		public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
		public RECT rcCaret;
	}
	[StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; }
	[StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }

	[StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
	[StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
	[StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
	[StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }

	[StructLayout(LayoutKind.Sequential)] public struct POINTER_INFO {
		public uint pointerType, pointerId, frameId, pointerFlags;
		public IntPtr sourceDevice, hwndTarget;
		public POINT ptPixelLocation, ptHimetricLocation, ptPixelLocationRaw, ptHimetricLocationRaw;
		public uint dwTime, historyCount;
		public int InputData;
		public uint dwKeyStates;
		public ulong PerformanceCount;
		public uint ButtonChangeType;
	}
	// Both variants of POINTER_TYPE_INFO start with POINTER_INFO. Touch uses the
	// larger union member, even in an array of pen samples. Leave its optional fields zero.
	[StructLayout(LayoutKind.Sequential)] public struct PenData { public uint flags, mask, pressure, rotation; public int tiltX, tiltY; }
	[StructLayout(LayoutKind.Sequential)] public struct TouchData { public uint flags, mask; public RECT area, raw; public uint orientation, pressure; }
	[StructLayout(LayoutKind.Explicit)] public struct PointerData { [FieldOffset(0)] public PenData pen; [FieldOffset(0)] public TouchData touch; }
	[StructLayout(LayoutKind.Sequential)] public struct POINTER_TYPE_INFO { public uint type; public POINTER_INFO info; public PointerData data; }
	[DllImport("user32.dll", SetLastError = true)] public static extern IntPtr CreateSyntheticPointerDevice(uint type, uint count, uint feedback);
	[DllImport("user32.dll", SetLastError = true)] public static extern bool InjectSyntheticPointerInput(IntPtr device, [In] POINTER_TYPE_INFO[] frame, uint count);
	[DllImport("user32.dll")] public static extern void DestroySyntheticPointerDevice(IntPtr device);

	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
	public struct PROCESSENTRY32 {
		public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID;
		public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase; public uint dwFlags;
		[MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
	}

	[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr data);
	[DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr data);
	[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
	[DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
	[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
	[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hwnd);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
	[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
	[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hwnd, int index);
	[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
	[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
	[DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hwnd);
	[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
	[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
	[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
	[DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
	[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
	[DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
	[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
	[DllImport("user32.dll")] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
	[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
	[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char ch, IntPtr layout);
	[DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint MapVirtualKeyEx(uint code, uint type, IntPtr layout);
	[DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint ms);
	[DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint ms);
	[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
	[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint param, ref uint value, uint ini);
	[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
	[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
	[DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, uint dwFlags);
	[DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
	[DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hwnd);
	[DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
	[DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
	[DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
	[DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
	[DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
	[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT value, int size);
	[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
	[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
	[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
	[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);
	[DllImport("kernel32.dll")] public static extern uint GetFileType(IntPtr handle);
	[DllImport("kernel32.dll")] public static extern bool PeekNamedPipe(IntPtr pipe, IntPtr data, uint size, IntPtr read, IntPtr available, IntPtr remaining);
	[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
	[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
	[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
	[DllImport("kernel32.dll")] public static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
	[DllImport("kernel32.dll")] public static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
	[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32 entry);
	[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32 entry);
	[DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
	[DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int size, out int returned);
}

/**
 * Pmndre green (#5de4c7) faded border drawn around the display pine is actively steering.
 * Click-through, non-activating, layered, and excluded from screen captures.
 */
class GlowForm : System.Windows.Forms.Form {
	public bool ExcludedFromCapture;
	private Bitmap layer;
	private Rectangle lastBounds;
	private System.Windows.Forms.Timer anim;
	private int phase; // 0 = hidden, 1 = showing, 2 = fading out
	private long startTick;
	private long fadeStartTick;
	private long hideAtTick;
	private byte currentAlpha;
	private byte fadeFromAlpha;
	private bool masked;

	public GlowForm() {
		FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
		ShowInTaskbar = false;
		TopMost = true;
		StartPosition = System.Windows.Forms.FormStartPosition.Manual;
		anim = new System.Windows.Forms.Timer();
		anim.Interval = 30;
		anim.Tick += OnTick;
	}

	protected override bool ShowWithoutActivation { get { return true; } }

	protected override System.Windows.Forms.CreateParams CreateParams {
		get {
			System.Windows.Forms.CreateParams cp = base.CreateParams;
			// WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
			cp.ExStyle |= 0x00080000 | 0x00000020 | 0x00000008 | 0x08000000 | 0x00000080;
			return cp;
		}
	}

	protected override void OnHandleCreated(EventArgs e) {
		base.OnHandleCreated(e);
		try {
			// WDA_EXCLUDEFROMCAPTURE (Windows 10 2004+): invisible to screen capture.
			ExcludedFromCapture = Native.SetWindowDisplayAffinity(Handle, 0x00000011u);
		} catch (Exception) {
			ExcludedFromCapture = false;
		}
	}

	private void EnsureBitmap(Rectangle b) {
		if (layer != null && lastBounds.Width == b.Width && lastBounds.Height == b.Height) return;
		if (layer != null) { layer.Dispose(); layer = null; }
		int w = Math.Max(4, b.Width), h = Math.Max(4, b.Height);
		Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
		using (Graphics g = Graphics.FromImage(bmp)) {
			g.Clear(Color.Transparent);
			g.SmoothingMode = SmoothingMode.AntiAlias;
			int d = Math.Max(4, Math.Min(38, Math.Min(w, h) / 4));
			ColorBlend blend = new ColorBlend(3);
			blend.Colors = new Color[] { Color.FromArgb(87, 93, 228, 199), Color.FromArgb(31, 93, 228, 199), Color.FromArgb(0, 93, 228, 199) };
			blend.Positions = new float[] { 0f, 0.35f, 1f };

			DrawEdge(g, new Point[] { new Point(0, 0), new Point(w, 0), new Point(w - d, d), new Point(d, d) }, new Point(0, 0), new Point(0, d), blend);
			DrawEdge(g, new Point[] { new Point(0, h), new Point(w, h), new Point(w - d, h - d), new Point(d, h - d) }, new Point(0, h), new Point(0, h - d), blend);
			DrawEdge(g, new Point[] { new Point(0, 0), new Point(0, h), new Point(d, h - d), new Point(d, d) }, new Point(0, 0), new Point(d, 0), blend);
			DrawEdge(g, new Point[] { new Point(w, 0), new Point(w, h), new Point(w - d, h - d), new Point(w - d, d) }, new Point(w, 0), new Point(w - d, 0), blend);

			using (Pen halo = new Pen(Color.FromArgb(92, 93, 228, 199), 6f)) g.DrawRectangle(halo, 3f, 3f, w - 6f, h - 6f);
			using (Pen edge = new Pen(Color.FromArgb(235, 93, 228, 199), 2.5f)) g.DrawRectangle(edge, 1.25f, 1.25f, w - 2.5f, h - 2.5f);
		}
		layer = bmp;
		lastBounds = b;
	}

	private static void DrawEdge(Graphics g, Point[] pts, Point start, Point end, ColorBlend blend) {
		using (GraphicsPath path = new GraphicsPath()) {
			path.AddPolygon(pts);
			using (LinearGradientBrush brush = new LinearGradientBrush(start, end, Color.Transparent, Color.Transparent)) {
				brush.InterpolationColors = blend;
				g.FillPath(brush, path);
			}
		}
	}

	private void PushLayer(byte alpha) {
		currentAlpha = alpha;
		if (layer == null || !IsHandleCreated) return;
		IntPtr screenDc = Native.GetDC(IntPtr.Zero);
		IntPtr memDc = Native.CreateCompatibleDC(screenDc);
		IntPtr hBmp = IntPtr.Zero;
		IntPtr oldBmp = IntPtr.Zero;
		try {
			hBmp = layer.GetHbitmap(Color.FromArgb(0));
			oldBmp = Native.SelectObject(memDc, hBmp);
			Native.SIZE sz = new Native.SIZE { cx = lastBounds.Width, cy = lastBounds.Height };
			Native.POINT src = new Native.POINT { X = 0, Y = 0 };
			Native.POINT dst = new Native.POINT { X = lastBounds.X, Y = lastBounds.Y };
			Native.BLENDFUNCTION bf = new Native.BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = masked ? (byte)0 : alpha, AlphaFormat = 1 };
			Native.UpdateLayeredWindow(Handle, screenDc, ref dst, ref sz, memDc, ref src, 0, ref bf, 2u);
		} finally {
			if (oldBmp != IntPtr.Zero) Native.SelectObject(memDc, oldBmp);
			if (hBmp != IntPtr.Zero) Native.DeleteObject(hBmp);
			Native.DeleteDC(memDc);
			Native.ReleaseDC(IntPtr.Zero, screenDc);
		}
	}

	private static long NowMs() { return Stopwatch.GetTimestamp() * 1000L / Stopwatch.Frequency; }

	public void ShowOn(Rectangle bounds, int ms) {
		EnsureBitmap(bounds);
		lastBounds = bounds;
		long now = NowMs();
		if (phase != 1) startTick = now;
		hideAtTick = now + ms;
		phase = 1;
		if (!Visible) Native.ShowWindow(Handle, 4); // SW_SHOWNOACTIVATE
		PushLayer(Math.Max(currentAlpha, (byte)32));
		if (!anim.Enabled) anim.Start();
	}

	public void HideNow() {
		anim.Stop();
		phase = 0;
		currentAlpha = 0;
		if (Visible) {
			PushLayer(0);
			Hide();
		}
	}

	public void SetMasked(bool on) {
		masked = on;
		if (phase != 0 && Visible) PushLayer(currentAlpha);
	}

	private void OnTick(object sender, EventArgs e) {
		long now = NowMs();
		if (phase == 1) {
			if (now >= hideAtTick) {
				phase = 2;
				fadeStartTick = now;
				fadeFromAlpha = currentAlpha;
				return;
			}
			long elapsed = Math.Max(0, now - startTick);
			double fade = Math.Min(1.0, elapsed / 180.0);
			double pulse = 0.87 + 0.13 * Math.Cos((elapsed / 1150.0) * Math.PI);
			PushLayer((byte)Math.Round(255.0 * fade * pulse));
		} else if (phase == 2) {
			double t = Math.Min(1.0, Math.Max(0, now - fadeStartTick) / 420.0);
			byte a = (byte)Math.Round(fadeFromAlpha * (1.0 - t));
			if (t >= 1.0 || a == 0) HideNow();
			else PushLayer(a);
		}
	}

	protected override void Dispose(bool disposing) {
		if (disposing) {
			if (anim != null) anim.Dispose();
			if (layer != null) layer.Dispose();
		}
		base.Dispose(disposing);
	}
}

/** Centered floating pill ("Pine is using your computer") shown briefly when steering begins. */
class PillForm : System.Windows.Forms.Form {
	public bool ExcludedFromCapture;
	private Bitmap layer;
	private Rectangle lastBounds;
	private string lastText;
	private System.Windows.Forms.Timer anim;
	private bool active;
	private long startTick;
	private double totalMs;
	private double fadeInMs;
	private double fadeOutMs;
	private byte currentAlpha;
	private bool masked;

	public PillForm() {
		FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
		ShowInTaskbar = false;
		TopMost = true;
		StartPosition = System.Windows.Forms.FormStartPosition.Manual;
		anim = new System.Windows.Forms.Timer();
		anim.Interval = 30;
		anim.Tick += OnTick;
	}

	protected override bool ShowWithoutActivation { get { return true; } }

	protected override System.Windows.Forms.CreateParams CreateParams {
		get {
			System.Windows.Forms.CreateParams cp = base.CreateParams;
			// WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
			cp.ExStyle |= 0x00080000 | 0x00000020 | 0x00000008 | 0x08000000 | 0x00000080;
			return cp;
		}
	}

	protected override void OnHandleCreated(EventArgs e) {
		base.OnHandleCreated(e);
		try {
			ExcludedFromCapture = Native.SetWindowDisplayAffinity(Handle, 0x00000011u);
		} catch (Exception) {
			ExcludedFromCapture = false;
		}
	}

	private static GraphicsPath PillPath(RectangleF r) {
		GraphicsPath path = new GraphicsPath();
		float d = r.Height;
		path.AddArc(r.Left, r.Top, d, d, 90, 180);
		path.AddArc(r.Right - d, r.Top, d, d, 270, 180);
		path.CloseFigure();
		return path;
	}

	private void EnsureBitmap(Rectangle screen, string text) {
		float scale = Math.Max(1f, Math.Min(2.5f, Math.Min(screen.Width, screen.Height) / 1080f));
		if (layer != null && lastText == text) {
			lastBounds = new Rectangle(screen.Left + (screen.Width - layer.Width) / 2, screen.Top + (screen.Height - layer.Height) / 2, layer.Width, layer.Height);
			return;
		}
		if (layer != null) { layer.Dispose(); layer = null; }
		using (Font font = new Font("Segoe UI", 15f * scale, FontStyle.Bold, GraphicsUnit.Pixel)) {
			SizeF ts;
			using (Bitmap probe = new Bitmap(1, 1))
			using (Graphics pg = Graphics.FromImage(probe)) {
				pg.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
				ts = pg.MeasureString(text, font);
			}
			float dot = 8f * scale;
			float gap = 10f * scale;
			float padX = 20f * scale;
			float margin = 28f * scale;
			float pillH = Math.Max(44f * scale, ts.Height + 20f * scale);
			float pillW = padX + dot + gap + ts.Width + padX;
			int bw = Math.Max(4, (int)Math.Ceiling(pillW + margin * 2f));
			int bh = Math.Max(4, (int)Math.Ceiling(pillH + margin * 2f));
			Bitmap bmp = new Bitmap(bw, bh, PixelFormat.Format32bppPArgb);
			using (Graphics g = Graphics.FromImage(bmp)) {
				g.Clear(Color.Transparent);
				g.SmoothingMode = SmoothingMode.AntiAlias;
				g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
				RectangleF pill = new RectangleF((bw - pillW) / 2f, (bh - pillH) / 2f, pillW, pillH);
				for (int i = 5; i >= 1; i--) {
					RectangleF sr = RectangleF.Inflate(pill, i * 2.5f * scale, i * 2.5f * scale);
					sr.Offset(0, 4f * scale);
					using (GraphicsPath sp = PillPath(sr))
					using (SolidBrush sb = new SolidBrush(Color.FromArgb(10 + (5 - i) * 6, 0, 0, 0))) g.FillPath(sb, sp);
				}
				using (GraphicsPath pp = PillPath(pill)) {
					using (SolidBrush bg = new SolidBrush(Color.FromArgb(245, 244, 251, 248))) g.FillPath(bg, pp);
					using (Pen bd = new Pen(Color.FromArgb(82, 61, 204, 171), Math.Max(1f, scale))) g.DrawPath(bd, pp);
				}
				float dotX = pill.Left + padX;
				float dotY = pill.Top + (pill.Height - dot) / 2f;
				using (SolidBrush db = new SolidBrush(Color.FromArgb(242, 56, 199, 166))) g.FillEllipse(db, dotX, dotY, dot, dot);
				using (SolidBrush tb = new SolidBrush(Color.FromArgb(255, 21, 107, 90))) g.DrawString(text, font, tb, dotX + dot + gap, pill.Top + (pill.Height - ts.Height) / 2f);
			}
			layer = bmp;
			lastText = text;
			lastBounds = new Rectangle(screen.Left + (screen.Width - bw) / 2, screen.Top + (screen.Height - bh) / 2, bw, bh);
		}
	}

	private void PushLayer(byte alpha) {
		currentAlpha = alpha;
		if (layer == null || !IsHandleCreated) return;
		IntPtr screenDc = Native.GetDC(IntPtr.Zero);
		IntPtr memDc = Native.CreateCompatibleDC(screenDc);
		IntPtr hBmp = IntPtr.Zero;
		IntPtr oldBmp = IntPtr.Zero;
		try {
			hBmp = layer.GetHbitmap(Color.FromArgb(0));
			oldBmp = Native.SelectObject(memDc, hBmp);
			Native.SIZE sz = new Native.SIZE { cx = lastBounds.Width, cy = lastBounds.Height };
			Native.POINT src = new Native.POINT { X = 0, Y = 0 };
			Native.POINT dst = new Native.POINT { X = lastBounds.X, Y = lastBounds.Y };
			Native.BLENDFUNCTION bf = new Native.BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = masked ? (byte)0 : alpha, AlphaFormat = 1 };
			Native.UpdateLayeredWindow(Handle, screenDc, ref dst, ref sz, memDc, ref src, 0, ref bf, 2u);
		} finally {
			if (oldBmp != IntPtr.Zero) Native.SelectObject(memDc, oldBmp);
			if (hBmp != IntPtr.Zero) Native.DeleteObject(hBmp);
			Native.DeleteDC(memDc);
			Native.ReleaseDC(IntPtr.Zero, screenDc);
		}
	}

	private static long NowMs() { return Stopwatch.GetTimestamp() * 1000L / Stopwatch.Frequency; }

	public void ShowNotice(Rectangle screen, string text, int ms) {
		EnsureBitmap(screen, text);
		totalMs = Math.Max(800.0, Math.Min(10000.0, ms));
		fadeInMs = Math.Min(220.0, totalMs * 0.2);
		fadeOutMs = Math.Min(550.0, totalMs * 0.35);
		startTick = NowMs();
		active = true;
		if (!Visible) Native.ShowWindow(Handle, 4); // SW_SHOWNOACTIVATE
		PushLayer(0);
		if (!anim.Enabled) anim.Start();
	}

	public void HideNow() {
		anim.Stop();
		active = false;
		currentAlpha = 0;
		if (Visible) {
			PushLayer(0);
			Hide();
		}
	}

	public void SetMasked(bool on) {
		masked = on;
		if (active && Visible) PushLayer(currentAlpha);
	}

	private void OnTick(object sender, EventArgs e) {
		if (!active) { HideNow(); return; }
		double elapsed = Math.Max(0.0, NowMs() - startTick);
		if (elapsed >= totalMs) { HideNow(); return; }
		double a = 1.0;
		if (elapsed < fadeInMs) a = elapsed / fadeInMs;
		else if (elapsed > totalMs - fadeOutMs) a = (totalMs - elapsed) / fadeOutMs;
		byte alpha = (byte)Math.Max(0, Math.Min(255, (int)Math.Round(a * 255.0)));
		PushLayer(alpha);
	}

	protected override void Dispose(bool disposing) {
		if (disposing) {
			if (anim != null) anim.Dispose();
			if (layer != null) layer.Dispose();
		}
		base.Dispose(disposing);
	}
}

static class ScreenGlow {
	private static readonly object gate = new object();
	private static GlowForm form;
	private static PillForm pill;
	private static ManualResetEvent ready;

	private static GlowForm Ensure() {
		lock (gate) {
			if (form != null) return form;
			ready = new ManualResetEvent(false);
			Thread t = new Thread(delegate() {
				GlowForm f = new GlowForm();
				PillForm p = new PillForm();
				IntPtr unused1 = f.Handle;
				IntPtr unused2 = p.Handle;
				form = f;
				pill = p;
				ready.Set();
				System.Windows.Forms.Application.Run();
			});
			t.IsBackground = true;
			t.SetApartmentState(ApartmentState.STA);
			t.Start();
			ready.WaitOne(3000);
			return form;
		}
	}

	public static void Show(Rectangle bounds, int ms, string text, int noticeMs) {
		try {
			GlowForm f = Ensure();
			if (f == null || f.IsDisposed) return;
			f.BeginInvoke(new System.Windows.Forms.MethodInvoker(delegate() {
				f.ShowOn(bounds, ms);
				PillForm p = pill;
				if (p != null && !p.IsDisposed && !string.IsNullOrEmpty(text) && noticeMs > 0) p.ShowNotice(bounds, text, noticeMs);
			}));
		} catch (Exception) { }
	}

	public static void Hide() {
		try {
			GlowForm f = form;
			if (f == null || f.IsDisposed) return;
			f.BeginInvoke(new System.Windows.Forms.MethodInvoker(delegate() {
				f.HideNow();
				PillForm p = pill;
				if (p != null && !p.IsDisposed) p.HideNow();
			}));
		} catch (Exception) { }
	}

	/** Hides the overlay during screen capture only when Windows lacks WDA_EXCLUDEFROMCAPTURE. */
	public static bool Mask(bool on) {
		try {
			GlowForm f = form;
			PillForm p = pill;
			if (f == null || f.IsDisposed) return false;
			bool needGlow = !f.ExcludedFromCapture;
			bool needPill = p != null && !p.IsDisposed && !p.ExcludedFromCapture;
			if (!needGlow && !needPill) return false;
			f.Invoke(new System.Windows.Forms.MethodInvoker(delegate() {
				if (needGlow) f.SetMasked(on);
				if (needPill) p.SetMasked(on);
			}));
			return true;
		} catch (Exception) {
			return false;
		}
	}
}

static class Helper {
	static JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 1000 };

	// ---- references ------------------------------------------------------------------------------

	static Dictionary<string, AutomationElement> elements = new Dictionary<string, AutomationElement>();
	static Dictionary<string, string> names = new Dictionary<string, string>();
	static int counter = 0;

	static string RefFor(AutomationElement el, int[] runtime) {
		string key = runtime != null ? string.Join(".", Array.ConvertAll<int, string>(runtime, delegate(int n) { return n.ToString(CultureInfo.InvariantCulture); })) : null;
		string r;
		if (key != null && names.TryGetValue(key, out r)) return r;
		// Controls that are gone are forgotten all at once, rarely: a reference that was dropped is answered with "gone".
		if (elements.Count > 50000) { elements.Clear(); names.Clear(); }
		counter++;
		r = "e" + counter.ToString(CultureInfo.InvariantCulture);
		elements[r] = el;
		if (key != null) names[key] = r;
		return r;
	}

	static string RefFor(AutomationElement el) {
		int[] runtime = null;
		try { runtime = el.GetRuntimeId(); } catch (Exception) { }
		return RefFor(el, runtime);
	}

	static AutomationElement Element(Dictionary<string, object> p) {
		object r;
		AutomationElement el;
		if (!p.TryGetValue("ref", out r) || r == null || !elements.TryGetValue(r.ToString(), out el)) throw new Fail("gone", "no control has this reference");
		return el;
	}

	// ---- windows and processes -------------------------------------------------------------------

	const int GWL_EXSTYLE = -20;
	const int WS_EX_TOOLWINDOW = 0x80;
	const int WS_EX_APPWINDOW = 0x40000;
	const uint GW_OWNER = 4;
	const uint GA_ROOT = 2;

	static string Text(IntPtr h) {
		int n = Native.GetWindowTextLength(h);
		if (n <= 0) return "";
		StringBuilder sb = new StringBuilder(n + 1);
		Native.GetWindowText(h, sb, sb.Capacity);
		return sb.ToString();
	}

	static string ClassOf(IntPtr h) {
		StringBuilder sb = new StringBuilder(256);
		Native.GetClassName(h, sb, sb.Capacity);
		return sb.ToString();
	}

	static int RawPid(IntPtr h) {
		uint pid;
		return Native.GetWindowThreadProcessId(h, out pid) == 0 ? 0 : (int)pid;
	}

	struct CachedName { public long started; public string name; }
	static Dictionary<int, CachedName> exeNames = new Dictionary<int, CachedName>();

	static string ExePath(int pid) {
		IntPtr h = Native.OpenProcess(0x1000, false, pid);
		if (h == IntPtr.Zero) return "";
		try {
			StringBuilder sb = new StringBuilder(1024);
			uint size = (uint)sb.Capacity;
			return Native.QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : "";
		} finally { Native.CloseHandle(h); }
	}

	static string ProcessName(int pid) {
		long started = Started(pid);
		CachedName c;
		if (started != long.MaxValue && exeNames.TryGetValue(pid, out c) && c.started == started) return c.name;
		string n;
		try { n = Process.GetProcessById(pid).ProcessName; } catch (Exception) { n = ""; }
		if (started != long.MaxValue) {
			if (exeNames.Count > 512) exeNames.Clear();
			exeNames[pid] = new CachedName { started = started, name = n };
		}
		return n;
	}

	/**
	 * The process a top-level window is of. An app of the Store draws its window in a process of
	 * its own inside a frame that ApplicationFrameHost owns: the window is that app's.
	 */
	static int OwnerOf(IntPtr h) {
		if (h == IntPtr.Zero) return 0;
		int pid = RawPid(h);
		if (pid == 0 || !string.Equals(ProcessName(pid), "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) return pid;
		int inner = 0;
		Native.EnumChildWindows(h, delegate(IntPtr c, IntPtr data) {
			int other = RawPid(c);
			if (other != pid) { inner = other; return false; }
			return true;
		}, IntPtr.Zero);
		return inner != 0 ? inner : pid;
	}

	static IntPtr Root(IntPtr h) {
		if (h == IntPtr.Zero) return h;
		IntPtr r = Native.GetAncestor(h, GA_ROOT);
		return r == IntPtr.Zero ? h : r;
	}

	static bool InFront(int pid, IntPtr window) {
		IntPtr front = Root(Native.GetForegroundWindow());
		return pid > 0 && (window == IntPtr.Zero || window == front) && OwnerOf(front) == pid;
	}

	static bool IsAppWindow(IntPtr h) {
		if (!Native.IsWindowVisible(h)) return false;
		int cloaked;
		// A window of another virtual desktop, or of a Store app that is not running, is there and cannot be seen.
		if (Native.DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
		int ex = Native.GetWindowLong(h, GWL_EXSTYLE);
		if ((ex & WS_EX_TOOLWINDOW) != 0 && (ex & WS_EX_APPWINDOW) == 0) return false;
		string cls = ClassOf(h);
		if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return false;
		Native.RECT r;
		if (!Native.GetWindowRect(h, out r) || r.Right - r.Left < 2 || r.Bottom - r.Top < 2) return false;
		// An owned window without a title is a popup of its app, not a window of its own.
		if (Native.GetWindow(h, GW_OWNER) != IntPtr.Zero && Text(h).Length == 0) return false;
		return true;
	}

	/** The apps' windows from the front to the back. */
	static List<IntPtr> TopWindows() {
		List<IntPtr> all = new List<IntPtr>();
		Native.EnumWindows(delegate(IntPtr h, IntPtr data) { if (IsAppWindow(h)) all.Add(h); return true; }, IntPtr.Zero);
		return all;
	}

	static Dictionary<int, List<IntPtr>> WindowsByPid() {
		Dictionary<int, List<IntPtr>> map = new Dictionary<int, List<IntPtr>>();
		foreach (IntPtr h in TopWindows()) {
			int pid = OwnerOf(h);
			List<IntPtr> l;
			if (!map.TryGetValue(pid, out l)) { l = new List<IntPtr>(); map[pid] = l; }
			l.Add(h);
		}
		return map;
	}

	static List<IntPtr> WindowsOf(int pid) {
		List<IntPtr> l;
		return WindowsByPid().TryGetValue(pid, out l) ? l : new List<IntPtr>();
	}

	/** Where a window is drawn, without the invisible border Windows keeps around it for resizing. */
	static Native.RECT Frame(IntPtr h) {
		Native.RECT r;
		if (Native.DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(Native.RECT))) == 0 && r.Right > r.Left) return r;
		Native.GetWindowRect(h, out r);
		return r;
	}

	static string WinRef(IntPtr h) { return "w" + h.ToInt64().ToString(CultureInfo.InvariantCulture); }

	static IntPtr WinOf(Dictionary<string, object> p) {
		object r;
		if (!p.TryGetValue("ref", out r) || r == null) return IntPtr.Zero;
		string s = r.ToString();
		long n;
		if (!s.StartsWith("w") || !long.TryParse(s.Substring(1), NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) return IntPtr.Zero;
		IntPtr h = new IntPtr(n);
		if (!Native.IsWindow(h)) throw new Fail("gone", "this window does not exist any more");
		return h;
	}

	// Window handles can be reused between listing a window and acting on its reference.
	static void CheckWindow(IntPtr h, int pid) {
		if (h == IntPtr.Zero || Root(h) != h || OwnerOf(h) != pid) throw new Fail("gone", "that window is gone or belongs to another app");
	}

	static Dictionary<string, object> Describe(IntPtr h, int index, IntPtr front) {
		Native.RECT r = Frame(h);
		Dictionary<string, object> d = new Dictionary<string, object>();
		d["index"] = index;
		d["ref"] = WinRef(h);
		d["title"] = Text(h);
		if (Native.IsIconic(h)) d["minimized"] = true;
		if (h == front) d["main"] = true;
		d["x"] = r.Left; d["y"] = r.Top; d["w"] = r.Right - r.Left; d["h"] = r.Bottom - r.Top;
		return d;
	}

	static List<object> WindowList(int pid) {
		List<object> l = new List<object>();
		IntPtr front = Root(Native.GetForegroundWindow());
		int i = 0;
		foreach (IntPtr h in WindowsOf(pid)) l.Add(Describe(h, ++i, front));
		return l;
	}

	// The app pine runs in: the window of the console it was started from, or else the first
	// process above this one that has a window (Windows Terminal, the editor's terminal).
	static List<int> hosts = FindHosts();

	static List<int> FindHosts() {
		List<int> found = new List<int>();
		try {
			IntPtr console = Native.GetConsoleWindow();
			if (console != IntPtr.Zero && Native.IsWindowVisible(console)) found.Add(OwnerOf(console));
			if (found.Count > 0) return found;
			Dictionary<int, int> parents = new Dictionary<int, int>();
			IntPtr snap = Native.CreateToolhelp32Snapshot(2, 0);
			Native.PROCESSENTRY32 e = new Native.PROCESSENTRY32();
			e.dwSize = (uint)Marshal.SizeOf(typeof(Native.PROCESSENTRY32));
			if (Native.Process32FirstW(snap, ref e)) {
				do { parents[(int)e.th32ProcessID] = (int)e.th32ParentProcessID; } while (Native.Process32NextW(snap, ref e));
			}
			Native.CloseHandle(snap);
			Dictionary<int, List<IntPtr>> wins = WindowsByPid();
			int child = Process.GetCurrentProcess().Id;
			int pid;
			for (int i = 0; i < 32 && parents.TryGetValue(child, out pid) && pid > 4; i++) {
				// A process id is used again after its process ended: a "parent" younger than its child is another program.
				if (Started(pid) > Started(child)) break;
				if (wins.ContainsKey(pid)) { found.Add(pid); break; }
				child = pid;
			}
		} catch (Exception) { }
		return found;
	}

	static long Started(int pid) {
		IntPtr h = Native.OpenProcess(0x1000, false, pid);
		if (h == IntPtr.Zero) return long.MaxValue;
		try {
			long c, x, k, u;
			return Native.GetProcessTimes(h, out c, out x, out k, out u) ? c : long.MaxValue;
		} finally { Native.CloseHandle(h); }
	}

	/**
	 * Whether a process runs as administrator. Windows drops input to it from a program without
	 * those rights, and says nothing. A process whose token cannot be read is not called so: the
	 * look before each piece of input still holds there.
	 */
	static bool Elevated(int pid) {
		IntPtr h = Native.OpenProcess(0x1000, false, pid);
		if (h == IntPtr.Zero) return false;
		try {
			IntPtr token;
			if (!Native.OpenProcessToken(h, 8, out token)) return false;
			try {
				int elevated, size;
				return Native.GetTokenInformation(token, 20, out elevated, 4, out size) && elevated != 0;
			} finally { Native.CloseHandle(token); }
		} finally { Native.CloseHandle(h); }
	}

	static bool selfElevated = Elevated(Process.GetCurrentProcess().Id);

	static Dictionary<int, CachedName> appNames = new Dictionary<int, CachedName>();

	static string NameOf(int pid) {
		long started = Started(pid);
		CachedName c;
		if (started != long.MaxValue && appNames.TryGetValue(pid, out c) && c.started == started) return c.name;
		string n = "";
		string file = ExePath(pid);
		if (file.Length > 0) {
			try {
				string desc = FileVersionInfo.GetVersionInfo(file).FileDescription;
				if (!string.IsNullOrEmpty(desc) && desc.Trim().Length > 0 && desc.Length < 60) n = desc.Trim();
			} catch (Exception) { }
		}
		if (n.Length == 0) n = ProcessName(pid);
		if (n.Length == 0) n = "pid " + pid.ToString(CultureInfo.InvariantCulture);
		if (started != long.MaxValue) {
			if (appNames.Count > 512) appNames.Clear();
			appNames[pid] = new CachedName { started = started, name = n };
		}
		return n;
	}

	static Dictionary<string, object> Info(int pid) {
		Dictionary<string, object> d = new Dictionary<string, object>();
		d["name"] = NameOf(pid);
		d["pid"] = pid;
		d["bundle"] = ExePath(pid);
		d["host"] = hosts.Contains(pid);
		d["front"] = InFront(pid, IntPtr.Zero);
		d["hidden"] = false;
		return d;
	}

	static bool Called(int pid, string q) {
		if (string.Equals(NameOf(pid), q, StringComparison.OrdinalIgnoreCase)) return true;
		string p = ProcessName(pid);
		return string.Equals(p, q, StringComparison.OrdinalIgnoreCase) || string.Equals(p + ".exe", q, StringComparison.OrdinalIgnoreCase);
	}

	/** The running app somebody means by a name: its name, or the name of its program. One with windows first. */
	static int LookUp(string query) {
		string q = query.Trim();
		if (q.Length == 0) return 0;
		foreach (int pid in WindowsByPid().Keys) if (Called(pid, q)) return pid;
		string bare = q.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? q.Substring(0, q.Length - 4) : q;
		try {
			Process[] ps = Process.GetProcessesByName(bare);
			if (ps.Length > 0) return ps[0].Id;
		} catch (Exception) { }
		return 0;
	}

	static int Running(Dictionary<string, object> p) {
		object raw;
		if (p.TryGetValue("pid", out raw) && raw is int && (int)raw > 0) {
			try {
				using (Process process = Process.GetProcessById((int)raw)) return process.Id;
			} catch (ArgumentException) { }
		}
		throw new Fail("not_running", "the app is no longer running");
	}

	// ---- the outline -----------------------------------------------------------------------------

	static Dictionary<int, string> roles = new Dictionary<int, string>();

	static void Role(ControlType t, string role) { roles[t.Id] = role; }

	static Helper() {
		Role(ControlType.Button, "AXButton"); Role(ControlType.Calendar, "AXGroup"); Role(ControlType.CheckBox, "AXCheckBox");
		Role(ControlType.ComboBox, "AXComboBox"); Role(ControlType.Custom, "AXGroup"); Role(ControlType.DataGrid, "AXTable");
		Role(ControlType.DataItem, "AXRow"); Role(ControlType.Document, "AXTextArea"); Role(ControlType.Edit, "AXTextField");
		Role(ControlType.Group, "AXGroup"); Role(ControlType.Header, "AXGroup"); Role(ControlType.HeaderItem, "AXColumnHeader");
		Role(ControlType.Hyperlink, "AXLink"); Role(ControlType.Image, "AXImage"); Role(ControlType.List, "AXList");
		Role(ControlType.ListItem, "AXListItem"); Role(ControlType.Menu, "AXMenu"); Role(ControlType.MenuItem, "AXMenuItem");
		Role(ControlType.Pane, "AXGroup"); Role(ControlType.ProgressBar, "AXProgressIndicator"); Role(ControlType.RadioButton, "AXRadioButton");
		Role(ControlType.Slider, "AXSlider"); Role(ControlType.Spinner, "AXIncrementor"); Role(ControlType.SplitButton, "AXMenuButton");
		Role(ControlType.StatusBar, "AXStatusBar"); Role(ControlType.Tab, "AXTabGroup"); Role(ControlType.TabItem, "AXButton");
		Role(ControlType.Table, "AXTable"); Role(ControlType.Text, "AXStaticText"); Role(ControlType.TitleBar, "AXGroup");
		Role(ControlType.ToolBar, "AXToolbar"); Role(ControlType.ToolTip, "AXHelpTag"); Role(ControlType.Tree, "AXOutline");
		Role(ControlType.TreeItem, "AXRow"); Role(ControlType.Window, "AXSheet");
	}

	/** Not worth a line in an outline, with everything inside. */
	static bool Skipped(ControlType t) {
		return t == ControlType.ScrollBar || t == ControlType.Separator || t == ControlType.Thumb || t == ControlType.MenuBar;
	}

	/** What holds rows: only those that can be seen are listed, the rest is reached by scrolling. */
	static bool Holder(ControlType t) {
		return t == ControlType.List || t == ControlType.DataGrid || t == ControlType.Tree || t == ControlType.Table;
	}

	static string RoleName(ControlType t) {
		string r;
		if (t != null && roles.TryGetValue(t.Id, out r)) return r;
		return "AXGroup";
	}

	static AutomationProperty[] cached = {
		AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty,
		AutomationElement.IsOffscreenProperty, AutomationElement.HelpTextProperty, AutomationElement.RuntimeIdProperty, AutomationElement.IsPasswordProperty,
		AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsSelectionItemPatternAvailableProperty,
		AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsRangeValuePatternAvailableProperty,
		ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty,
		RangeValuePattern.ValueProperty, RangeValuePattern.IsReadOnlyProperty,
	};

	static object C(AutomationElement e, AutomationProperty p) {
		try {
			object v = e.GetCachedPropertyValue(p, true);
			return v == AutomationElement.NotSupported ? null : v;
		} catch (Exception) { return null; }
	}

	static bool B(object v) { return v is bool && (bool)v; }

	class Walk { public int Count; public bool Cut; public int Limit; }

	static Dictionary<string, object> Node(AutomationElement e, int depth, Walk walk, bool holder) {
		if (walk.Count >= walk.Limit || depth > 60) { walk.Cut = true; return null; }
		ControlType t = C(e, AutomationElement.ControlTypeProperty) as ControlType;
		if (t != null && Skipped(t)) return null;
		if (holder && B(C(e, AutomationElement.IsOffscreenProperty))) return null;
		walk.Count++;
		string role = depth == 0 ? "AXWindow" : RoleName(t);
		Dictionary<string, object> n = new Dictionary<string, object>();
		string name = C(e, AutomationElement.NameProperty) as string;
		if (!string.IsNullOrEmpty(name)) n["title"] = name;
		string help = C(e, AutomationElement.HelpTextProperty) as string;
		if (!string.IsNullOrEmpty(help)) n["help"] = help;
		bool invoke = B(C(e, AutomationElement.IsInvokePatternAvailableProperty));
		bool toggle = B(C(e, AutomationElement.IsTogglePatternAvailableProperty));
		bool selectable = B(C(e, AutomationElement.IsSelectionItemPatternAvailableProperty));
		bool expand = B(C(e, AutomationElement.IsExpandCollapsePatternAvailableProperty));
		bool hasValue = B(C(e, AutomationElement.IsValuePatternAvailableProperty));
		bool hasRange = B(C(e, AutomationElement.IsRangeValuePatternAvailableProperty));
		bool password = B(C(e, AutomationElement.IsPasswordProperty));
		if (t == ControlType.TabItem) n["subrole"] = "AXTabButton";
		if (t == ControlType.Edit && password) n["subrole"] = "AXSecureTextField";
		// A button that stays pressed is a switch.
		if (t == ControlType.Button && toggle) { role = "AXCheckBox"; n["subrole"] = "AXToggle"; }
		// A document that cannot be written into is a page to read: a web page, a help text.
		if (t == ControlType.Document && !(hasValue && !B(C(e, ValuePattern.IsReadOnlyProperty)))) role = "AXWebArea";
		n["role"] = role;
		if (role == "AXCheckBox" && toggle) {
			object s = C(e, TogglePattern.ToggleStateProperty);
			n["value"] = s is ToggleState ? ((ToggleState)s == ToggleState.On ? 1 : (ToggleState)s == ToggleState.Indeterminate ? 2 : 0) : 0;
		} else if (role == "AXRadioButton") {
			n["value"] = B(C(e, SelectionItemPattern.IsSelectedProperty)) ? 1 : 0;
		} else if (hasRange && (t == ControlType.Slider || t == ControlType.Spinner || t == ControlType.ProgressBar)) {
			object v = C(e, RangeValuePattern.ValueProperty);
			if (v is double && !double.IsNaN((double)v) && !double.IsInfinity((double)v)) n["value"] = (double)v;
		} else if (hasValue && !password && t != ControlType.Text) {
			string v = C(e, ValuePattern.ValueProperty) as string;
			if (!string.IsNullOrEmpty(v)) {
				if (v.Length > 6000) { n["more"] = v.Length - 6000; v = v.Substring(0, 6000); }
				n["value"] = v;
			}
		}
		if (t != null && t != ControlType.RadioButton && selectable && B(C(e, SelectionItemPattern.IsSelectedProperty))) n["selected"] = true;
		if (!B(C(e, AutomationElement.IsEnabledProperty))) n["disabled"] = true;
		if (B(C(e, AutomationElement.HasKeyboardFocusProperty))) n["focused"] = true;
		bool press = depth > 0 && (invoke || toggle || selectable || (expand && t != ControlType.Tree && t != ControlType.Window));
		bool edit = (hasValue && !B(C(e, ValuePattern.IsReadOnlyProperty)) && (t == ControlType.Edit || t == ControlType.ComboBox || t == ControlType.Document || t == ControlType.Spinner))
			|| (hasRange && !B(C(e, RangeValuePattern.IsReadOnlyProperty)) && (t == ControlType.Slider || t == ControlType.Spinner));
		if (press) n["press"] = true;
		if (edit) n["edit"] = true;
		if (depth > 0 && (press || edit || t == ControlType.ListItem || t == ControlType.TreeItem || t == ControlType.DataItem || t == ControlType.Edit)) {
			n["ref"] = RefFor(e, C(e, AutomationElement.RuntimeIdProperty) as int[]);
		}
		List<object> children = new List<object>();
		AutomationElementCollection kids = null;
		try { kids = e.CachedChildren; } catch (Exception) { }
		if (kids != null) {
			bool holds = t != null && Holder(t);
			foreach (AutomationElement kid in kids) {
				Dictionary<string, object> c = Node(kid, depth + 1, walk, holds);
				if (c != null) children.Add(c);
			}
		}
		if (children.Count > 0) n["children"] = children;
		return n;
	}

	static AutomationElement Cached(AutomationElement el, TreeScope scope) {
		CacheRequest cr = new CacheRequest();
		cr.TreeScope = scope;
		cr.TreeFilter = Automation.ControlViewCondition;
		cr.AutomationElementMode = AutomationElementMode.Full;
		foreach (AutomationProperty p in cached) cr.Add(p);
		return el.GetUpdatedCache(cr);
	}

	// ---- menus -----------------------------------------------------------------------------------

	static List<object> MenuItems(AutomationElement parent) {
		List<object> items = new List<object>();
		AutomationElementCollection kids = parent.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
		foreach (AutomationElement kid in kids) {
			string title;
			try { title = kid.Current.Name; } catch (Exception) { continue; }
			if (string.IsNullOrEmpty(title)) continue;
			Dictionary<string, object> d = new Dictionary<string, object>();
			d["ref"] = RefFor(kid);
			d["title"] = title;
			try {
				if (!kid.Current.IsEnabled) d["disabled"] = true;
				string keys = kid.Current.AcceleratorKey;
				if (!string.IsNullOrEmpty(keys)) d["shortcut"] = keys.Replace(" ", "").ToLowerInvariant();
				object pat;
				if (kid.TryGetCurrentPattern(TogglePattern.Pattern, out pat) && ((TogglePattern)pat).Current.ToggleState == ToggleState.On) d["mark"] = "✓";
				if (kid.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat) && ((ExpandCollapsePattern)pat).Current.ExpandCollapseState != ExpandCollapseState.LeafNode) d["submenu"] = true;
			} catch (Exception) { }
			items.Add(d);
		}
		return items;
	}

	static AutomationElement MenuBarOf(IntPtr window) {
		AutomationElement w = AutomationElement.FromHandle(window);
		Condition bar = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuBar);
		AutomationElementCollection found = w.FindAll(TreeScope.Children, bar);
		if (found.Count == 0) found = w.FindAll(TreeScope.Descendants, bar);
		foreach (AutomationElement m in found) {
			// The title bar's own menu (move, size, close) is the system's.
			string id = "";
			try { id = m.Current.AutomationId; } catch (Exception) { }
			if (id != "SystemMenuBar") return m;
		}
		return null;
	}

	// ---- input -----------------------------------------------------------------------------------

	const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
	const uint KEYUP = 2, UNICODE = 4, EXTENDED = 1;

	static readonly int inputSize = Marshal.SizeOf(typeof(Native.INPUT));

	static void Send(Native.INPUT input) {
		if (Native.SendInput(1, new Native.INPUT[] { input }, inputSize) != 1)
			throw new Fail("failed", "Windows didn't accept the input. Check the app before trying again");
	}

	static Native.INPUT Mouse(uint flags, int dx, int dy, int data) {
		Native.INPUT i = new Native.INPUT();
		i.type = INPUT_MOUSE;
		i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.dwFlags = flags; i.u.mi.mouseData = unchecked((uint)data);
		return i;
	}

	static Native.INPUT Key(ushort vk, ushort scan, uint flags) {
		Native.INPUT i = new Native.INPUT();
		i.type = INPUT_KEYBOARD;
		i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags;
		return i;
	}

	// Picture coordinates denote pixel centres. Hit-test and move to the same pixel, even on a
	// monitor to the left of the primary one, where the coordinates are negative.
	static Native.POINT Pixel(Dictionary<string, object> p) {
		return new Native.POINT { X = (int)Math.Floor(Num(p, "x")), Y = (int)Math.Floor(Num(p, "y")) };
	}

	static Native.INPUT MoveTo(Native.POINT pt) {
		int vx = Native.GetSystemMetrics(76), vy = Native.GetSystemMetrics(77), vw = Native.GetSystemMetrics(78), vh = Native.GetSystemMetrics(79);
		if (pt.X < vx || pt.Y < vy || pt.X >= vx + vw || pt.Y >= vy + vh) throw new Fail("moved", "");
		// SendInput divides the virtual desktop into 65536 units. Aim for the middle of the pixel.
		int nx = (int)((pt.X - vx + 0.5) * 65536 / vw), ny = (int)((pt.Y - vy + 0.5) * 65536 / vh);
		// MOVE | MOVE_NOCOALESCE | ABSOLUTE | VIRTUALDESK: keep intermediate drag samples.
		return Mouse(0x0001 | 0x2000 | 0x8000 | 0x4000, nx, ny, 0);
	}

	static bool BelongsTo(IntPtr h, int pid) {
		IntPtr root = Root(h);
		if (OwnerOf(root) != pid) return false;
		// A child in another process can take focus or mouse capture. Only the app and its
		// own frame (ApplicationFrameHost for Store apps) are part of this target.
		if (h == root) return true;
		int child = RawPid(h);
		return child != 0 && (child == pid || child == RawPid(root));
	}

	static IntPtr FrontLayout(int pid) {
		Native.GUITHREADINFO g = new Native.GUITHREADINFO { cbSize = (uint)Marshal.SizeOf(typeof(Native.GUITHREADINFO)) };
		if (pid <= 0 || !Native.GetGUIThreadInfo(0, ref g) || !BelongsTo(g.hwndActive, pid)
			|| (g.hwndFocus != IntPtr.Zero && !BelongsTo(g.hwndFocus, pid))
			|| (g.hwndCapture != IntPtr.Zero && !BelongsTo(g.hwndCapture, pid))
			|| (g.hwndMenuOwner != IntPtr.Zero && !BelongsTo(g.hwndMenuOwner, pid))
			|| (g.hwndMoveSize != IntPtr.Zero && !BelongsTo(g.hwndMoveSize, pid))) throw new Fail("moved", "");
		uint dummy;
		uint thread = Native.GetWindowThreadProcessId(g.hwndFocus != IntPtr.Zero ? g.hwndFocus : g.hwndActive, out dummy);
		IntPtr layout = thread == 0 ? IntPtr.Zero : Native.GetKeyboardLayout(thread);
		if (layout == IntPtr.Zero || Native.GetForegroundWindow() != g.hwndActive) throw new Fail("moved", "");
		return layout;
	}

	class Binding {
		public Native.INPUT Down, Up;
		public int Mods, Uses;
		public Binding(Native.INPUT down, Native.INPUT up) { Down = down; Up = up; }
	}

	static Dictionary<string, ushort> named = new Dictionary<string, ushort> {
		{ "return", 0x0D }, { "enter", 0x0D }, { "tab", 0x09 }, { "space", 0x20 }, { "delete", 0x08 }, { "backspace", 0x08 }, { "forwarddelete", 0x2E },
		{ "escape", 0x1B }, { "esc", 0x1B }, { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "home", 0x24 }, { "end", 0x23 },
		{ "pageup", 0x21 }, { "pagedown", 0x22 }, { "f1", 0x70 }, { "f2", 0x71 }, { "f3", 0x72 }, { "f4", 0x73 }, { "f5", 0x74 }, { "f6", 0x75 },
		{ "f7", 0x76 }, { "f8", 0x77 }, { "f9", 0x78 }, { "f10", 0x79 }, { "f11", 0x7A }, { "f12", 0x7B },
		{ "f13", 0x7C }, { "f14", 0x7D }, { "f15", 0x7E }, { "f16", 0x7F }, { "f17", 0x80 }, { "f18", 0x81 },
		{ "f19", 0x82 }, { "f20", 0x83 }, { "f21", 0x84 }, { "f22", 0x85 }, { "f23", 0x86 }, { "f24", 0x87 },
		{ "shift", 0x10 }, { "ctrl", 0x11 }, { "alt", 0x12 }, { "insert", 0x2D }, { "menu", 0x5D }, { "pause", 0x13 },
		{ "rightshift", 0xA1 }, { "rightctrl", 0xA3 }, { "rightalt", 0xA5 },
		{ "printscreen", 0x2C }, { "scrolllock", 0x91 }, { "numlock", 0x90 }, { "capslock", 0x14 },
		{ "numpad0", 0x60 }, { "numpad1", 0x61 }, { "numpad2", 0x62 }, { "numpad3", 0x63 }, { "numpad4", 0x64 },
		{ "numpad5", 0x65 }, { "numpad6", 0x66 }, { "numpad7", 0x67 }, { "numpad8", 0x68 }, { "numpad9", 0x69 },
		{ "numpadmultiply", 0x6A }, { "numpadadd", 0x6B }, { "numpadsubtract", 0x6D }, { "numpaddecimal", 0x6E },
		{ "numpaddivide", 0x6F }, { "numpadenter", 0x0D }, { "numpadequal", 0x92 }, { "numpadclear", 0x0C },
	};

	static readonly byte[] numpadScans = { 0x52, 0x4F, 0x50, 0x51, 0x4B, 0x4C, 0x4D, 0x47, 0x48, 0x49 };

	static Fail UnknownKey(string key) {
		return new Fail("unknown_key", "this keyboard layout has no key for \"" + key + "\"");
	}

	static Binding ResolveKey(string key, IntPtr layout) {
		ushort vk;
		int mods = 0;
		if (!named.TryGetValue(key, out vk)) {
			if (key.Length != 1 || char.IsControl(key[0])) throw UnknownKey(key);
			int mapped = Native.VkKeyScanEx(key[0], layout);
			// Only shift, ctrl and alt can be expressed, including ctrl+alt for AltGr.
			if (mapped < 0 || (mapped >> 8) > 7) throw UnknownKey(key);
			vk = (ushort)(mapped & 0xFF);
			mods = mapped >> 8;
		}
		uint scan = Native.MapVirtualKeyEx(vk, 4, layout); // MAPVK_VK_TO_VSC_EX, including the E0 prefix
		// The keypad shares scans with the navigation keys, and shares VK_RETURN with Return.
		if (vk >= 0x60 && vk <= 0x69) scan = numpadScans[vk - 0x60];
		if (vk == 0x6E) scan = 0x53;
		if (key == "numpadclear") scan = 0x4C;
		if (key == "numpadenter") scan = 0xE01C;
		if (key == "numpaddivide") scan = 0xE035;
		if (key == "pause") scan = 0x45;
		if (key == "numlock") scan = 0xE045;
		if (key == "printscreen") scan = 0xE037;
		// VK_OEM_NEC_EQUAL is a different key on some layouts. Never substitute the main '='.
		if (scan == 0 || (key == "numpadequal" && scan != 0x59)) throw UnknownKey(key);
		bool navigation = (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E;
		uint flags = navigation || (scan >> 8) == 0xE0 ? EXTENDED : 0;
		ushort code = (ushort)(scan & 0xFF);
		return new Binding(Key(vk, code, flags), Key(vk, code, flags | KEYUP)) { Mods = mods };
	}

	// One request owns all its held inputs, including modifiers implied by the app's keyboard
	// layout. An explicit Shift can outlive the '+' that also needed it, or vice versa.
	class Playback : IDisposable {
		readonly int pid;
		readonly IntPtr layout;
		readonly IntPtr stdin = Native.GetStdHandle(-10);
		readonly List<Binding> held = new List<Binding>();
		readonly Dictionary<string, Binding> keys = new Dictionary<string, Binding>();
		readonly Binding[] modifiers;
		readonly Dictionary<string, Binding> buttons = new Dictionary<string, Binding> {
			{ "left", new Binding(Mouse(0x02, 0, 0, 0), Mouse(0x04, 0, 0, 0)) },
			{ "right", new Binding(Mouse(0x08, 0, 0, 0), Mouse(0x10, 0, 0, 0)) },
			{ "middle", new Binding(Mouse(0x20, 0, 0, 0), Mouse(0x40, 0, 0, 0)) },
			{ "back", new Binding(Mouse(0x80, 0, 0, 1), Mouse(0x100, 0, 0, 1)) },
			{ "forward", new Binding(Mouse(0x80, 0, 0, 2), Mouse(0x100, 0, 0, 2)) },
		};

		public Playback(int target) {
			pid = target;
			if (!selfElevated && Elevated(pid)) throw new Fail("elevated", "");
			layout = FrontLayout(pid);
			// SendInput inherits physical modifier state. Don't type a shortcut instead of text,
			// or move the pointer in the middle of someone else's drag.
			foreach (int vk in new int[] { 1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x5B, 0x5C }) {
				if (Native.GetAsyncKeyState(vk) < 0) throw new Fail("failed", "a modifier or mouse button is already down. Wait until it's released and try again");
			}
			modifiers = new Binding[] { Lookup("shift"), Lookup("ctrl"), Lookup("alt") };
		}

		Binding Lookup(string key) {
			Binding b;
			if (!keys.TryGetValue(key, out b)) keys[key] = b = ResolveKey(key, layout);
			return b;
		}

		void Check() {
			// A cancelled call closes stdin. A hard kill would skip Dispose and leave keys down.
			if (Native.GetFileType(stdin) == 3 && !Native.PeekNamedPipe(stdin, IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero)) throw new Fail("ended", "input cancelled");
			if (FrontLayout(pid) != layout) throw new Fail("moved", "the keyboard layout changed");
		}

		void Pointer(Native.INPUT input, Native.POINT pt, bool move) {
			if (!BelongsTo(Native.WindowFromPoint(pt), pid)) throw new Fail("moved", "");
			Check();
			// Button and wheel events have no coordinates. A clipped or displaced pointer
			// would send them elsewhere even when the requested point still belongs to us.
			Native.POINT actual;
			if (!move && (!Native.GetCursorPos(out actual) || pt.X != actual.X || pt.Y != actual.Y)) throw new Fail("moved", "");
			Send(input);
		}

		void Change(Binding b, bool down, Native.POINT? pt = null) {
			if (!down && b.Uses == 0) throw new Fail("failed", "the key or mouse button isn't down");
			if (b.Uses == (down ? 0 : 1)) {
				Native.INPUT input = down ? b.Down : b.Up;
				if (pt.HasValue) Pointer(input, pt.Value, false);
				else { Check(); Send(input); }
				if (down) held.Add(b); else held.Remove(b);
			} else Check();
			b.Uses += down ? 1 : -1;
		}

		void ChangeKey(Binding b, bool down) {
			if (down) for (int i = 0; i < modifiers.Length; i++) if ((b.Mods & (1 << i)) != 0) Change(modifiers[i], true);
			Change(b, down);
			if (!down) for (int i = modifiers.Length - 1; i >= 0; i--) if ((b.Mods & (1 << i)) != 0) Change(modifiers[i], false);
		}

		void Scroll(Native.POINT pt, int dx, int dy, bool ticks) {
			uint lines = 1;
			if (!ticks && (!Native.SystemParametersInfo(0x68, 0, ref lines, 0) || lines == 0 || lines > 100)) lines = 3;
			// A hardware notch is 120. Vertical is positive up, horizontal positive right.
			int vertical = (int)Math.Round(dy * 120.0 / lines), horizontal = (int)Math.Round(dx * -120.0 / lines);
			while (vertical != 0 || horizontal != 0) {
				int v = Math.Max(-120, Math.Min(120, vertical)), h = Math.Max(-120, Math.Min(120, horizontal));
				if (v != 0) Pointer(Mouse(0x0800, 0, 0, v), pt, false);
				if (h != 0) Pointer(Mouse(0x1000, 0, 0, h), pt, false);
				vertical -= v; horizontal -= h;
				if (vertical != 0 || horizontal != 0) Thread.Sleep(8);
			}
		}

		const uint TOUCH = 2, PEN = 3, DOWN = 0x10000, UPDATE = 0x20000, UP = 0x40000, CANCELED = 0x8000;
		readonly Dictionary<uint, IntPtr> devices = new Dictionary<uint, IntPtr>();
		readonly List<Native.POINTER_TYPE_INFO> contacts = new List<Native.POINTER_TYPE_INFO>();

		void Prepare(uint type) {
			if (devices.ContainsKey(type)) return;
			IntPtr device;
			try { device = Native.CreateSyntheticPointerDevice(type, type == PEN ? 1u : 10u, 3); } // POINTER_FEEDBACK_NONE
			catch (EntryPointNotFoundException) { throw new Fail("failed", "pen and touch need Windows 10 version 1809 or later"); }
			if (device == IntPtr.Zero) throw new Fail("failed", "Windows couldn't create a pen or touch device (error " + Marshal.GetLastWin32Error() + ")");
			devices.Add(type, device);
		}

		static Native.POINTER_TYPE_INFO Contact(uint type, uint id, Native.POINT at, string phase) {
			Native.POINTER_TYPE_INFO p = new Native.POINTER_TYPE_INFO();
			p.info.pointerType = p.type = type;
			p.info.pointerId = id;
			p.info.ptPixelLocation = at;
			// INRANGE | INCONTACT. A pen tip is the first button.
			p.info.pointerFlags = phase == "up" ? UP : (phase == "down" ? DOWN : UPDATE) | (type == PEN ? 0x16u : 6u);
			return p;
		}

		void Inject(Native.POINTER_TYPE_INFO[] frame, bool cancel = false) {
			// WindowFromPoint takes desktop pixels. Synthetic devices count from the
			// virtual desktop's top left, which may be above or left of the primary screen.
			Native.POINTER_TYPE_INFO[] wire = (Native.POINTER_TYPE_INFO[])frame.Clone();
			int x = Native.GetSystemMetrics(76), y = Native.GetSystemMetrics(77);
			for (int i = 0; i < wire.Length; i++) {
				wire[i].info.ptPixelLocation.X -= x;
				wire[i].info.ptPixelLocation.Y -= y;
				if (cancel) wire[i].info.pointerFlags = UP | CANCELED;
			}
			for (int attempt = 0; ; attempt++) {
				if (!cancel) {
					foreach (Native.POINTER_TYPE_INFO p in frame) if (!BelongsTo(Native.WindowFromPoint(p.info.ptPixelLocation), pid)) throw new Fail("moved", "");
					Check();
				}
				if (Native.InjectSyntheticPointerInput(devices[frame[0].type], wire, (uint)wire.Length)) break;
				int err = Marshal.GetLastWin32Error();
				// ERROR_NOT_READY: the system timestamp still belongs to the preceding frame.
				if (err != 21 || attempt >= 3) throw new Fail("failed", "Windows rejected pen or touch input (error " + err + "). Check the app before trying again");
				Thread.Sleep(1);
			}
			contacts.Clear();
			for (int i = 0; !cancel && i < frame.Length; i++) {
				if ((frame[i].info.pointerFlags & UP) != 0) continue;
				frame[i].info.pointerFlags = (frame[i].info.pointerFlags & ~DOWN) | UPDATE;
				contacts.Add(frame[i]);
			}
		}

		void Digitizer(Dictionary<string, object> e, string type) {
			if (type == "touch") {
				List<Native.POINTER_TYPE_INFO> frame = new List<Native.POINTER_TYPE_INFO>();
				foreach (Dictionary<string, object> c in (IList)e["contacts"]) frame.Add(Contact(TOUCH, (uint)Int(c, "id", 0), Pixel(c), Str(c, "phase")));
				Inject(frame.ToArray());
			} else {
				Dictionary<string, object> tip = (Dictionary<string, object>)e["pen"];
				Native.POINTER_TYPE_INFO p = Contact(PEN, 1, Pixel(e), type);
				p.data.pen.mask = 1 | 4 | 8; // PEN_MASK_PRESSURE | TILT_X | TILT_Y
				p.data.pen.pressure = (uint)Math.Round(Num(tip, "pressure") * 1024);
				p.data.pen.tiltX = (int)Math.Round(Num(tip, "tiltX") * 90);
				p.data.pen.tiltY = (int)Math.Round(Num(tip, "tiltY") * 90);
				Inject(new Native.POINTER_TYPE_INFO[] { p });
			}
		}

		void Wait(int ms) {
			if (ms < 0) throw new Fail("failed", "the wait time can't be negative");
			Stopwatch timer = Stopwatch.StartNew();
			while (true) {
				Check();
				long left = ms - timer.ElapsedMilliseconds;
				if (left <= 0) return;
				Thread.Sleep((int)Math.Min(30, left));
				// A stationary touch still needs updates for long press recognition.
				if (left >= 30 && contacts.Count > 0 && contacts[0].type == TOUCH) Inject(contacts.ToArray());
			}
		}

		public void Validate(IList events) {
			// Resolve every key before the first event, not halfway through a drag.
			foreach (Dictionary<string, object> e in events) {
				string type = Str(e, "type");
				if (type == "keyDown" || type == "keyUp" || type == "keyRepeat") Lookup(Str(e, "key") ?? "");
				if (type == "touch") Prepare(TOUCH);
				if (e.ContainsKey("pen")) Prepare(PEN);
			}
		}

		public void Play(IList events, Action capture) {
			// Otherwise Windows can round each interpolated move's wait up to a 16 ms clock tick.
			bool fine = Native.timeBeginPeriod(1) == 0;
			try {
				foreach (Dictionary<string, object> e in events) {
					string type = Str(e, "type");
					if (type == "touch" || e.ContainsKey("pen")) { Digitizer(e, type); continue; }
					switch (type) {
					case "wait": Wait(Int(e, "ms", 0)); break;
					case "capture": Check(); capture(); Check(); break;
					case "text": TypeText(Str(e, "text"), Int(e, "delayMs", 0)); break;
					case "keyDown": case "keyUp": ChangeKey(keys[Str(e, "key")], type == "keyDown"); break;
					case "keyRepeat": Check(); Send(keys[Str(e, "key")].Down); break;
					case "move": {
						Native.POINT pt = Pixel(e);
						Pointer(MoveTo(pt), pt, true);
						break;
					}
					case "down": case "up": {
						// Windows counts consecutive clicks by position and time. Each event is one edge.
						string button = Str(e, "button") ?? "";
						Binding b;
						if (!buttons.TryGetValue(button, out b)) throw new Fail("failed", "unknown mouse button: " + button);
						Change(b, type == "down", Pixel(e));
						break;
					}
					case "scroll": Scroll(Pixel(e), Int(e, "dx", 0), Int(e, "dy", 0), Str(e, "unit") == "tick"); break;
					default: throw new Fail("failed", "unknown input event: " + type);
					}
				}
			} finally {
				if (fine) Native.timeEndPeriod(1);
			}
		}

		public void TypeText(string text, int delayMs) {
			bool first = true;
			foreach (char ch in text.Replace("\r\n", "\n")) {
				if (!first && delayMs > 0 && !char.IsLowSurrogate(ch)) Wait(delayMs);
				first = false;
				// Custom editors may ignore VK_PACKET. Send actual keys for ordinary unaccented
				// letters and digits when available. Never turn text into a Ctrl/Alt shortcut.
				Binding physical = null;
				if (ch == '\n' || ch == '\r') physical = Lookup("return");
				else if (ch == '\t') physical = Lookup("tab");
				else if (ch == ' ') physical = Lookup("space");
				else if (ch < 128 && char.IsLetterOrDigit(ch) && !Console.CapsLock) {
					short mapping = Native.VkKeyScanEx(ch, layout);
					if (mapping >= 0 && mapping < 512) physical = Lookup(ch.ToString());
				}
				Binding b = physical ?? new Binding(Key(0, ch, UNICODE), Key(0, ch, UNICODE | KEYUP));
				ChangeKey(b, true);
				ChangeKey(b, false);
			}
		}

		public void Dispose() {
			if (contacts.Count != 0) {
				try { Inject(contacts.ToArray(), true); } catch (Exception) { }
			}
			foreach (IntPtr device in devices.Values) Native.DestroySyntheticPointerDevice(device);
			// The using block releases in reverse order even after a target change or a refused
			// SendInput. Only ups, never an Escape or a new press in the new foreground app.
			for (int i = held.Count - 1; i >= 0; i--) {
				try { Send(held[i].Up); } catch (Exception) { }
			}
		}
	}

	static void Focus(IntPtr h, int pid) {
		CheckWindow(h, pid);
		if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
		CheckWindow(h, pid);
		if (Native.SetForegroundWindow(h) && Root(Native.GetForegroundWindow()) == h) return;
		uint dummy;
		uint front = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out dummy);
		uint me = Native.GetCurrentThreadId();
		bool attached = front != 0 && front != me && Native.AttachThreadInput(me, front, true);
		try {
			CheckWindow(h, pid);
			Native.BringWindowToTop(h);
			Native.SetForegroundWindow(h);
		} finally {
			if (attached) Native.AttachThreadInput(me, front, false);
		}
	}

	// ---- pictures --------------------------------------------------------------------------------

	static bool Blank(Bitmap b) {
		// PrintWindow gives a black picture for a window it cannot draw.
		for (int i = 1; i < 16; i++) for (int j = 1; j < 16; j++) {
			Color c = b.GetPixel(b.Width * i / 16, b.Height * j / 16);
			if (c.R > 8 || c.G > 8 || c.B > 8) return false;
		}
		return true;
	}

	static Bitmap FromScreen(Native.RECT r) {
		bool hid = ScreenGlow.Mask(true);
		try {
			Bitmap b = new Bitmap(r.Right - r.Left, r.Bottom - r.Top, PixelFormat.Format32bppArgb);
			using (Graphics g = Graphics.FromImage(b)) g.CopyFromScreen(r.Left, r.Top, 0, 0, b.Size, CopyPixelOperation.SourceCopy);
			return b;
		} finally {
			if (hid) ScreenGlow.Mask(false);
		}
	}

	static Native.RECT Clip(Native.RECT r) {
		Native.RECT v;
		v.Left = Native.GetSystemMetrics(76); v.Top = Native.GetSystemMetrics(77);
		v.Right = v.Left + Native.GetSystemMetrics(78); v.Bottom = v.Top + Native.GetSystemMetrics(79);
		Native.RECT o;
		o.Left = Math.Max(r.Left, v.Left); o.Top = Math.Max(r.Top, v.Top); o.Right = Math.Min(r.Right, v.Right); o.Bottom = Math.Min(r.Bottom, v.Bottom);
		if (o.Right - o.Left < 2 || o.Bottom - o.Top < 2) throw new Fail("failed", "this window is not on a screen");
		return o;
	}

	/** Writes a picture no larger than asked for, as JPEG: a model is sent every picture again with every turn. */
	static string Shrink(Bitmap b, string dir, double edge, double area, bool png, bool sample, out int w, out int h) {
		double W = b.Width, H = b.Height;
		double scale = Math.Min(1, Math.Min(edge / Math.Max(W, H), Math.Sqrt(area / (W * H))));
		w = Math.Max(1, (int)Math.Round(W * scale));
		h = Math.Max(1, (int)Math.Round(H * scale));
		string file = Path.Combine(dir, "shot-" + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) + "-" + DateTime.UtcNow.Ticks.ToString(CultureInfo.InvariantCulture) + ".jpg");
		using (Bitmap small = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
			using (Graphics g = Graphics.FromImage(small)) {
				g.InterpolationMode = InterpolationMode.HighQualityBicubic;
				g.DrawImage(b, 0, 0, w, h);
			}
			if (sample) {
				file = Path.ChangeExtension(file, ".rgb");
				using (BinaryWriter writer = new BinaryWriter(File.Create(file))) {
					for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
						Color c = small.GetPixel(x, y);
						writer.Write(c.R); writer.Write(c.G); writer.Write(c.B);
					}
				}
				return file;
			}
			if (png) {
				file = Path.ChangeExtension(file, ".png");
				small.Save(file, ImageFormat.Png);
				return file;
			}
			ImageCodecInfo jpeg = null;
			foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) jpeg = c;
			EncoderParameters ps = new EncoderParameters(1);
			ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
			small.Save(file, jpeg, ps);
		}
		return file;
	}

	static List<System.Windows.Forms.Screen> Screens() {
		List<System.Windows.Forms.Screen> l = new List<System.Windows.Forms.Screen>();
		foreach (System.Windows.Forms.Screen s in System.Windows.Forms.Screen.AllScreens) if (s.Primary) l.Add(s);
		foreach (System.Windows.Forms.Screen s in System.Windows.Forms.Screen.AllScreens) if (!s.Primary) l.Add(s);
		return l;
	}

	static List<object> Displays() {
		List<object> l = new List<object>();
		int i = 0;
		foreach (System.Windows.Forms.Screen s in Screens()) {
			Dictionary<string, object> d = new Dictionary<string, object>();
			d["index"] = ++i; d["x"] = s.Bounds.X; d["y"] = s.Bounds.Y; d["w"] = s.Bounds.Width; d["h"] = s.Bounds.Height; d["main"] = s.Primary;
			l.Add(d);
		}
		return l;
	}

	static Rectangle PickScreen(int pid, bool hasPt, double x, double y) {
		if (hasPt) return System.Windows.Forms.Screen.FromPoint(new Point((int)Math.Round(x), (int)Math.Round(y))).Bounds;
		if (pid > 0) {
			foreach (IntPtr h in WindowsOf(pid)) {
				if (Native.IsIconic(h)) continue;
				Native.RECT f = Frame(h);
				if (f.Right - f.Left > 1 && f.Bottom - f.Top > 1) {
					return System.Windows.Forms.Screen.FromPoint(new Point((f.Left + f.Right) / 2, (f.Top + f.Bottom) / 2)).Bounds;
				}
			}
		}
		return System.Windows.Forms.Screen.PrimaryScreen.Bounds;
	}

	// ---- opening an app --------------------------------------------------------------------------

	/** An app by its name: a program registered under App Paths, one of Windows' own, or an entry of the Start menu. Never a path. */
	static string Find(string q) {
		if (!Regex.IsMatch(q, "^[A-Za-z0-9][A-Za-z0-9 ._+-]*$")) return null;
		string exe = q.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? q : q + ".exe";
		foreach (RegistryKey hive in new RegistryKey[] { Registry.CurrentUser, Registry.LocalMachine }) {
			try {
				using (RegistryKey k = hive.OpenSubKey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe)) {
					if (k == null) continue;
					string v = k.GetValue("") as string;
					if (string.IsNullOrEmpty(v)) continue;
					v = Environment.ExpandEnvironmentVariables(v.Trim().Trim('\x22'));
					if (File.Exists(v)) return v;
				}
			} catch (Exception) { }
		}
		foreach (string dir in new string[] { Environment.SystemDirectory, Environment.GetFolderPath(Environment.SpecialFolder.Windows) }) {
			string f = Path.Combine(dir, exe);
			if (File.Exists(f)) return f;
		}
		foreach (Environment.SpecialFolder sf in new Environment.SpecialFolder[] { Environment.SpecialFolder.StartMenu, Environment.SpecialFolder.CommonStartMenu }) {
			string found = Shortcut(Environment.GetFolderPath(sf), q + ".lnk", 0);
			if (found != null) return found;
		}
		return null;
	}

	static string Shortcut(string dir, string name, int depth) {
		if (string.IsNullOrEmpty(dir) || depth > 4) return null;
		try {
			foreach (string f in Directory.GetFiles(dir, "*.lnk")) if (string.Equals(Path.GetFileName(f), name, StringComparison.OrdinalIgnoreCase)) return f;
			foreach (string d in Directory.GetDirectories(dir)) {
				string found = Shortcut(d, name, depth + 1);
				if (found != null) return found;
			}
		} catch (Exception) { }
		return null;
	}

	// ---- commands --------------------------------------------------------------------------------

	static double Num(Dictionary<string, object> p, string key) {
		object v;
		if (!p.TryGetValue(key, out v) || v == null || v is string) throw new Fail("failed", key + " is missing");
		return Convert.ToDouble(v, CultureInfo.InvariantCulture);
	}

	static int Int(Dictionary<string, object> p, string key, int fallback) {
		object v;
		if (!p.TryGetValue(key, out v) || v == null || v is string) return fallback;
		return Convert.ToInt32(v, CultureInfo.InvariantCulture);
	}

	static string Str(Dictionary<string, object> p, string key) {
		object v;
		return p.TryGetValue(key, out v) && v is string ? (string)v : null;
	}

	static Dictionary<string, object> Center(AutomationElement el, string why) {
		System.Windows.Rect r = el.Current.BoundingRectangle;
		if (r.IsEmpty || r.Width <= 0 || r.Height <= 0) throw new Fail("failed", why);
		Dictionary<string, object> d = new Dictionary<string, object>();
		d["done"] = false; d["x"] = r.X + r.Width / 2; d["y"] = r.Y + r.Height / 2;
		return d;
	}

	/** A press that opens a dialog may not be answered until the dialog is closed: then it is said to be unsure. */
	static bool Bounded(ThreadStart work) {
		Exception failed = null;
		Thread t = new Thread(delegate() { try { work(); } catch (Exception e) { failed = e; } });
		t.IsBackground = true;
		t.Start();
		if (!t.Join(3000)) return false;
		if (failed != null) {
			if (failed is ElementNotEnabledException) throw new Fail("failed", "this control is disabled");
			throw failed;
		}
		return true;
	}

	static Dictionary<string, object> Done(bool answered) {
		Dictionary<string, object> d = new Dictionary<string, object>();
		d["done"] = true;
		if (!answered) d["unsure"] = true;
		return d;
	}

	static Dictionary<string, object> Handle(string cmd, Dictionary<string, object> p) {
		Dictionary<string, object> r = new Dictionary<string, object>();
		switch (cmd) {
		case "status": {
			r["accessibility"] = true; r["screen"] = true; r["system"] = "windows";
			r["pid"] = Process.GetCurrentProcess().Id;
			if (hosts.Count > 0) r["host"] = Info(hosts[0]);
			return r;
		}

		case "apps": {
			List<object> list = new List<object>();
			IntPtr front = Root(Native.GetForegroundWindow());
			foreach (KeyValuePair<int, List<IntPtr>> kv in WindowsByPid()) {
				Dictionary<string, object> a = Info(kv.Key);
				List<object> wins = new List<object>();
				int i = 0;
				foreach (IntPtr h in kv.Value) wins.Add(Describe(h, ++i, front));
				a["windows"] = wins;
				list.Add(a);
			}
			r["apps"] = list; r["displays"] = Displays(); r["accessibility"] = true;
			return r;
		}

		case "find": {
			int pid = LookUp(Str(p, "app") ?? "");
			if (pid == 0) { r["running"] = false; return r; }
			r = Info(pid);
			r["running"] = true;
			return r;
		}

		case "open": {
			string q = (Str(p, "app") ?? "").Trim();
			if (q.Length == 0) throw new Fail("failed", "app is missing");
			int pid = LookUp(q);
			if (pid != 0) { r = Info(pid); r["launched"] = false; return r; }
			string file = Find(q);
			if (file == null) throw new Fail("not_found", "no app called " + q + " was found");
			ProcessStartInfo si = new ProcessStartInfo(file);
			// Through the shell: the app gets none of this helper's handles, and a shortcut opens what it points at.
			si.UseShellExecute = true;
			si.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
			Process started = Process.Start(si);
			string stem = Path.GetFileNameWithoutExtension(file);
			for (int i = 0; i < 150; i++) {
				Dictionary<int, List<IntPtr>> wins = WindowsByPid();
				foreach (int candidate in wins.Keys) {
					if ((started != null && candidate == started.Id) || Called(candidate, q) || Called(candidate, stem)) {
						r = Info(candidate); r["launched"] = true; return r;
					}
				}
				Thread.Sleep(100);
			}
			throw new Fail("failed", "the app was started but did not appear");
		}

		case "activate": {
			int pid = Running(p);
			IntPtr asked = WinOf(p);
			if (p.ContainsKey("ref")) CheckWindow(asked, pid);
			IntPtr h = asked;
			if (h == IntPtr.Zero) {
				foreach (IntPtr w in WindowsOf(pid)) { if (!Native.IsIconic(w)) { h = w; break; } }
				if (h == IntPtr.Zero) { List<IntPtr> all = WindowsOf(pid); if (all.Count > 0) h = all[0]; }
			}
			bool was = InFront(pid, asked);
			if (h == IntPtr.Zero) { r["front"] = was; return r; }
			if (!selfElevated && Elevated(pid)) throw new Fail("elevated", "");
			if (!was || Native.IsIconic(h)) Focus(h, pid);
			for (int i = 0; i < 30; i++) {
				if (InFront(pid, asked)) {
					// An app that has just come forward drops the keys and clicks of its first moment.
					if (!was) Thread.Sleep(200);
					r["front"] = InFront(pid, asked);
					return r;
				}
				Thread.Sleep(50);
			}
			r["front"] = false;
			return r;
		}

		case "windows":
			r["windows"] = WindowList(Running(p));
			return r;

		case "frame": {
			IntPtr h = WinOf(p);
			if (h != IntPtr.Zero) {
				Native.RECT f = Frame(h);
				r["x"] = f.Left; r["y"] = f.Top; r["w"] = f.Right - f.Left; r["h"] = f.Bottom - f.Top;
				return r;
			}
			System.Windows.Rect b = Element(p).Current.BoundingRectangle;
			if (b.IsEmpty) throw new Fail("gone", "this control does not exist any more");
			r["x"] = b.X; r["y"] = b.Y; r["w"] = b.Width; r["h"] = b.Height;
			return r;
		}

		case "tree": {
			int pid = Running(p);
			List<IntPtr> all = WindowsOf(pid);
			IntPtr front = Root(Native.GetForegroundWindow());
			r["windows"] = WindowList(pid);
			IntPtr chosen = IntPtr.Zero;
			int n = Int(p, "window", 0);
			if (n != 0) {
				if (n < 1 || n > all.Count) throw new Fail("not_found", "there is no window " + n.ToString(CultureInfo.InvariantCulture));
				chosen = all[n - 1];
			} else if (all.Contains(front)) {
				chosen = front;
			} else {
				foreach (IntPtr w in all) { if (!Native.IsIconic(w)) { chosen = w; break; } }
				if (chosen == IntPtr.Zero && all.Count > 0) chosen = all[0];
			}
			if (chosen == IntPtr.Zero) return r;
			r["window"] = Describe(chosen, all.IndexOf(chosen) + 1, front);
			Walk walk = new Walk();
			walk.Limit = Int(p, "max", 2500);
			AutomationElement root = Cached(AutomationElement.FromHandle(chosen), TreeScope.Subtree);
			Dictionary<string, object> node = Node(root, 0, walk, false);
			if (node != null) { node["title"] = Text(chosen); r["root"] = node; }
			r["cut"] = walk.Cut;
			return r;
		}

		case "menu": {
			int pid = Running(p);
			AutomationElement parent;
			if (Str(p, "ref") != null) {
				parent = Element(p);
				object pat;
				// What is in a menu of Windows is there once the menu is open.
				if (parent.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat) && ((ExpandCollapsePattern)pat).Current.ExpandCollapseState == ExpandCollapseState.Collapsed) {
					ExpandCollapsePattern ec = (ExpandCollapsePattern)pat;
					Bounded(delegate() { ec.Expand(); });
					Thread.Sleep(250);
				}
				List<object> items = MenuItems(parent);
				if (items.Count == 0) {
					// A classic menu opens as a window of its own, beside the entry and not inside it.
					AutomationElement menu = parent.FindFirst(TreeScope.Children, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Menu));
					if (menu == null) {
						AutomationElementCollection popups = AutomationElement.RootElement.FindAll(TreeScope.Children, new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Menu), new PropertyCondition(AutomationElement.ProcessIdProperty, pid)));
						if (popups.Count > 0) menu = popups[0];
					}
					if (menu != null) items = MenuItems(menu);
				}
				r["items"] = items;
				return r;
			}
			IntPtr front = Root(Native.GetForegroundWindow());
			List<IntPtr> wins = WindowsOf(pid);
			IntPtr w = wins.Contains(front) ? front : (wins.Count > 0 ? wins[0] : IntPtr.Zero);
			AutomationElement bar = w == IntPtr.Zero ? null : MenuBarOf(w);
			r["items"] = bar == null ? new List<object>() : MenuItems(bar);
			return r;
		}

		case "whose": {
			AutomationElement el = Element(p);
			AutomationElement.AutomationElementInformation c = el.Current;
			r["pid"] = c.ProcessId;
			r["role"] = c.ControlType == ControlType.Button && el.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty) is bool && (bool)el.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty) ? "AXCheckBox" : RoleName(c.ControlType);
			if (!string.IsNullOrEmpty(c.Name)) r["title"] = c.Name;
			return r;
		}

		case "press": {
			AutomationElement el = Element(p);
			object pat;
			if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) { InvokePattern ip = (InvokePattern)pat; return Done(Bounded(delegate() { ip.Invoke(); })); }
			if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) { TogglePattern tp = (TogglePattern)pat; return Done(Bounded(delegate() { tp.Toggle(); })); }
			if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) {
				SelectionItemPattern sp = (SelectionItemPattern)pat;
				r = Done(Bounded(delegate() { sp.Select(); }));
				r["selected"] = true;
				return r;
			}
			if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) {
				ExpandCollapsePattern ep = (ExpandCollapsePattern)pat;
				bool open = ep.Current.ExpandCollapseState == ExpandCollapseState.Collapsed;
				return Done(Bounded(delegate() { if (open) ep.Expand(); else ep.Collapse(); }));
			}
			// Nothing to press by name: the caller clicks in its middle instead.
			return Center(el, "this control cannot be pressed");
		}

		case "set": {
			AutomationElement el = Element(p);
			string text = Str(p, "text");
			if (text == null) throw new Fail("failed", "text is missing");
			try { el.SetFocus(); } catch (Exception) { }
			object pat;
			if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat) && !((ValuePattern)pat).Current.IsReadOnly) {
				((ValuePattern)pat).SetValue(text);
				r["done"] = true;
				return r;
			}
			double number;
			if (el.TryGetCurrentPattern(RangeValuePattern.Pattern, out pat) && !((RangeValuePattern)pat).Current.IsReadOnly && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out number)) {
				((RangeValuePattern)pat).SetValue(number);
				r["done"] = true;
				return r;
			}
			return Center(el, "this control takes no text");
		}

		case "at": {
			Native.POINT pt = Pixel(p);
			try {
				AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(pt.X, pt.Y));
				AutomationElement.AutomationElementInformation c = el.Current;
				r["pid"] = c.ProcessId;
				r["name"] = NameOf(c.ProcessId);
				r["role"] = RoleName(c.ControlType);
				if (!string.IsNullOrEmpty(c.Name)) r["title"] = c.Name;
			} catch (Exception) { }
			int owner = OwnerOf(Root(Native.WindowFromPoint(pt)));
			if (owner != 0) { r["wpid"] = owner; r["wname"] = NameOf(owner); }
			return r;
		}

		case "input": case "validate": {
			object events;
			if (!p.TryGetValue("events", out events) || !(events is IList)) throw new Fail("failed", "the input sequence is missing");
			int pid = Running(p);
			using (Playback input = new Playback(pid)) {
				input.Validate((IList)events);
				if (cmd == "validate") return r;
				IntPtr window = WinOf(p);
				if (p.ContainsKey("ref") && !InFront(pid, window)) throw new Fail("moved", "");
				List<object> frames = new List<object>();
				input.Play((IList)events, delegate() {
					if (window == IntPtr.Zero || !InFront(pid, window)) throw new Fail("moved", "");
					frames.Add(Handle("shot", p));
					if (!InFront(pid, window)) throw new Fail("moved", "");
				});
				r["frames"] = frames;
			}
			return r;
		}

		case "type": {
			string text = Str(p, "text");
			if (text == null) throw new Fail("failed", "text is missing");
			using (Playback input = new Playback(Running(p))) input.TypeText(text, Int(p, "delayMs", 0));
			return r;
		}

		case "shot": {
			string dir = Str(p, "dir");
			if (dir == null) throw new Fail("failed", "dir is missing");
			double edge = p.ContainsKey("edge") ? Num(p, "edge") : 1280, area = p.ContainsKey("area") ? Num(p, "area") : 1150000;
			Native.RECT shown;
			Bitmap picture = null;
			try {
				if (p.ContainsKey("ref") || p.ContainsKey("pid")) {
					int pid = Running(p);
					IntPtr h = WinOf(p);
					CheckWindow(h, pid);
					if (Native.IsIconic(h)) throw new Fail("minimized", "");
					Native.RECT outer, f = Frame(h);
					Native.GetWindowRect(h, out outer);
					shown = f;
					// The window itself, also where another one covers it.
					using (Bitmap whole = new Bitmap(Math.Max(1, outer.Right - outer.Left), Math.Max(1, outer.Bottom - outer.Top), PixelFormat.Format32bppArgb)) {
						bool drawn;
						using (Graphics g = Graphics.FromImage(whole)) {
							IntPtr hdc = g.GetHdc();
							drawn = Native.PrintWindow(h, hdc, 2);
							g.ReleaseHdc(hdc);
						}
						if (drawn && !Blank(whole)) {
							picture = new Bitmap(f.Right - f.Left, f.Bottom - f.Top, PixelFormat.Format32bppArgb);
							using (Graphics g = Graphics.FromImage(picture)) g.DrawImage(whole, new Rectangle(0, 0, picture.Width, picture.Height), new Rectangle(f.Left - outer.Left, f.Top - outer.Top, picture.Width, picture.Height), GraphicsUnit.Pixel);
						}
					}
					if (picture == null) {
						// A part of the screen shows the app only while the app is in front: pine brings it there and asks again.
						if (!InFront(pid, h)) throw new Fail("behind", "this window is behind another app");
						shown = Clip(f);
						picture = FromScreen(shown);
						if (!InFront(pid, h)) throw new Fail("moved", "");
					}
					CheckWindow(h, pid);
					r["wx"] = f.Left; r["wy"] = f.Top;
				} else {
					List<System.Windows.Forms.Screen> all = Screens();
					int n = Int(p, "display", 1);
					if (n < 1 || n > all.Count) throw new Fail("not_found", "there is no screen " + n.ToString(CultureInfo.InvariantCulture) + "; there " + (all.Count == 1 ? "is 1 screen" : "are " + all.Count.ToString(CultureInfo.InvariantCulture) + " screens"));
					Rectangle b = all[n - 1].Bounds;
					shown.Left = b.Left; shown.Top = b.Top; shown.Right = b.Right; shown.Bottom = b.Bottom;
					picture = FromScreen(shown);
					r["display"] = n; r["displays"] = all.Count;
				}
				Native.POINT cursor;
				if (Native.GetCursorPos(out cursor)) { r["cursorX"] = cursor.X; r["cursorY"] = cursor.Y; }
				int w, hgt;
				if (p.ContainsKey("crop")) {
					Dictionary<string, object> c = (Dictionary<string, object>)p["crop"];
					double W = picture.Width, H = picture.Height;
					int x = (int)Math.Floor(Num(c, "x") * W), y = (int)Math.Floor(Num(c, "y") * H);
					int right = (int)Math.Min(W, Math.Ceiling((Num(c, "x") + Num(c, "w")) * W));
					int bottom = (int)Math.Min(H, Math.Ceiling((Num(c, "y") + Num(c, "h")) * H));
					Bitmap part = picture.Clone(Rectangle.FromLTRB(x, y, right, bottom), picture.PixelFormat);
					picture.Dispose();
					picture = part;
					r["crop"] = new Dictionary<string, double> { { "x", x / W }, { "y", y / H }, { "w", part.Width / W }, { "h", part.Height / H } };
				}
				if (p.ContainsKey("sample") && !InFront(Running(p), WinOf(p))) throw new Fail("moved", "");
				r["file"] = Shrink(picture, dir, edge, area, p.ContainsKey("crop"), p.ContainsKey("sample"), out w, out hgt);
				r["width"] = w; r["height"] = hgt;
				r["x"] = shown.Left; r["y"] = shown.Top; r["w"] = shown.Right - shown.Left; r["h"] = shown.Bottom - shown.Top;
				return r;
			} finally {
				if (picture != null) picture.Dispose();
			}
		}

		case "glow": {
			int pid = Int(p, "pid", 0);
			int ms = Int(p, "ms", 5500);
			string text = (Str(p, "text") ?? "").Trim();
			int noticeMs = Int(p, "noticeMs", 2800);
			bool hasPt = p.ContainsKey("x") && p.ContainsKey("y") && p["x"] != null && p["y"] != null;
			double x = hasPt ? Num(p, "x") : 0, y = hasPt ? Num(p, "y") : 0;
			if (ms <= 0) ScreenGlow.Hide();
			else ScreenGlow.Show(PickScreen(pid, hasPt, x, y), ms, text, noticeMs);
			return r;
		}

		default:
			throw new Fail("failed", "unknown command " + cmd);
		}
	}

	// ---- main ------------------------------------------------------------------------------------

	[MTAThread]
	static void Main(string[] args) {
		// Physical pixels everywhere: what UI Automation, window rectangles and SendInput say agree only then.
		try { if (!Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) Native.SetProcessDPIAware(); } catch (Exception) { try { Native.SetProcessDPIAware(); } catch (Exception) { } }
		StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
		StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
		output.AutoFlush = true;
		string line;
		while ((line = input.ReadLine()) != null) {
			Dictionary<string, object> msg;
			try { msg = json.Deserialize<Dictionary<string, object>>(line); } catch (Exception) { continue; }
			if (msg == null || !(msg.ContainsKey("cmd") && msg["cmd"] is string)) continue;
			object id = msg.ContainsKey("id") ? msg["id"] : null;
			Dictionary<string, object> r;
			try {
				r = Handle((string)msg["cmd"], msg);
				r["id"] = id;
				r["ok"] = true;
			} catch (Exception e) {
				r = new Dictionary<string, object>();
				r["id"] = id;
				r["ok"] = false;
				Fail f = e as Fail;
				if (f != null) { r["code"] = f.Code; r["error"] = f.Message; }
				else if (e is ElementNotAvailableException) { r["code"] = "gone"; r["error"] = "this control does not exist any more"; }
				else if (e is ElementNotEnabledException) { r["code"] = "failed"; r["error"] = "this control is disabled"; }
				else { r["code"] = "failed"; r["error"] = e.GetType().Name + ": " + e.Message; }
			}
			output.WriteLine(json.Serialize(r));
		}
	}
}
