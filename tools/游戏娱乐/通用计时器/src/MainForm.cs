using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace TimerTool
{
    public class MapTimer
    {
        public string Name;
        public int Minutes;      // 对局总时长
        public int EnterEarly;   // 提前几分钟进场（默认10）
        public MapTimer(string n, int m, int early)
        {
            Name = n; Minutes = m; EnterEarly = early > 0 ? early : 10;
        }
        public int EnterAtMinutes => Math.Max(0, Minutes - EnterEarly);
    }

    public class MainForm : Form
    {
        [DllImport("user32.dll")] private static extern bool FlashWindow(IntPtr hwnd, bool bInvert);
        [DllImport("user32.dll")] private static extern bool ReleaseCapture();
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);
        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int HTCAPTION = 0x2;

        // ===== 浅色系配色（与 GeekHub 其他工具统一）=====
        private static readonly Color C_BG = Color.FromArgb(244, 246, 250);
        private static readonly Color C_PANEL = Color.FromArgb(255, 255, 255);
        private static readonly Color C_PANEL2 = Color.FromArgb(243, 246, 251);
        private static readonly Color C_CYAN = Color.FromArgb(37, 99, 235);      // 主强调：蓝
        private static readonly Color C_CYAN_SOFT = Color.FromArgb(238, 244, 255);
        private static readonly Color C_GREEN = Color.FromArgb(5, 150, 105);
        private static readonly Color C_GREEN_SOFT = Color.FromArgb(236, 253, 245);
        private static readonly Color C_RED = Color.FromArgb(220, 38, 38);
        private static readonly Color C_TEXT = Color.FromArgb(30, 41, 59);
        private static readonly Color C_SUBTEXT = Color.FromArgb(71, 85, 105);
        private static readonly Color C_DIM = Color.FromArgb(100, 116, 139);
        private static readonly Color C_BORDER = Color.FromArgb(228, 233, 241);
        private static readonly Color C_BORDER_LIGHT = Color.FromArgb(211, 219, 231);
        private static readonly Color C_TRACK = Color.FromArgb(237, 241, 247);
        private static readonly Color C_GRID = Color.FromArgb(237, 241, 247);

        // ---- 圆角绘制辅助 ----
        private static GraphicsPath RoundPath(Rectangle r, int rad)
        {
            var p = new GraphicsPath();
            int d = Math.Max(1, Math.Min(rad * 2, Math.Min(r.Width, r.Height)));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d - 1, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d - 1, r.Bottom - d - 1, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d - 1, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
        private static void FillRound(Graphics g, Rectangle r, Color c, int rad = 10)
        {
            using (var path = RoundPath(r, rad)) using (var b = new SolidBrush(c)) g.FillPath(b, path);
        }
        private static void StrokeRound(Graphics g, Rectangle r, Color c, int rad = 10, float w = 1f)
        {
            using (var path = RoundPath(r, rad)) using (var pen = new Pen(c, w)) g.DrawPath(pen, path);
        }
        private static void FillStrokeRound(Graphics g, Rectangle r, Color fill, Color border, int rad = 10, float w = 1f)
        {
            FillRound(g, r, fill, rad); StrokeRound(g, r, border, rad, w);
        }

        private Font fTitle, fBig, fLabel, fSmall, fMono, fChip;
        private System.Windows.Forms.Timer tick, flashTimer, uiTimer;
        private NotifyIcon tray;
        private List<MapTimer> maps = new List<MapTimer>();
        private int selected = -1, hoverMap = -1, hoverBtn = -1, hoverChip = -1;
        private TimeSpan remaining, total;
        private bool running, paused;
        private HashSet<int> fired = new HashSet<int>();
        private int todayCount, flashCount;
        private bool topMost, soundOn = true;
        private string statusText = "就绪 · 双击地图开始倒计时";
        private List<Rectangle> mapRects = new List<Rectangle>();
        private List<Rectangle> btnRects = new List<Rectangle>();
        private List<Rectangle> chipRects = new List<Rectangle>();
        private Rectangle rcTop, rcSound;
        private int scroll = 0;

        private string DataDir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GeekHubTools", "通用计时器");
        private string SettingsFile => Path.Combine(DataDir, "settings.txt");
        private string StatsFile => Path.Combine(DataDir, "stats.txt");

        public MainForm()
        {
            // 从 exe 自身资源提取图标设为窗口图标（任务栏/标题栏）
            try { this.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }
            Text = "通用计时器";
            ClientSize = new Size(860, 560);
            MinimumSize = new Size(760, 500);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.None;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.DoubleBuffer | ControlStyles.OptimizedDoubleBuffer, true);
            BackColor = C_BG;

            fTitle = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold);
            fBig = new Font("Consolas", 44F, FontStyle.Bold);
            fMono = new Font("Consolas", 12F, FontStyle.Bold);
            fLabel = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold);
            fSmall = new Font("Microsoft YaHei UI", 9F);
            fChip = new Font("Consolas", 10F, FontStyle.Bold);

            tick = new System.Windows.Forms.Timer { Interval = 200 }; tick.Tick += Tick_Tick;
            flashTimer = new System.Windows.Forms.Timer { Interval = 500 }; flashTimer.Tick += FlashTimer_Tick;
            uiTimer = new System.Windows.Forms.Timer { Interval = 40 }; uiTimer.Tick += (s, e) => Invalidate();
            uiTimer.Start();

            tray = new NotifyIcon { Icon = SystemIcons.Application, Text = "通用计时器", Visible = true };
            tray.DoubleClick += (s, e) => { Show(); Activate(); };
            var menu = new ContextMenuStrip();
            menu.BackColor = C_PANEL; menu.ForeColor = C_TEXT;
            menu.Items.Add("显示 / 隐藏", null, (s, e) => { Visible = !Visible; if (Visible) Activate(); });
            menu.Items.Add("开始 / 暂停", null, (s, e) => { if (running) PauseTimer(); else StartTimer(); });
            menu.Items.Add("重置", null, (s, e) => ResetTimer());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, (s, e) => { tray.Visible = false; Application.Exit(); });
            tray.ContextMenuStrip = menu;

            MouseDown += MainForm_MouseDown;
            MouseMove += MainForm_MouseMove;
            MouseDoubleClick += MainForm_MouseDoubleClick;
            MouseWheel += MainForm_MouseWheel;
            KeyPreview = true; KeyDown += MainForm_KeyDown;

            LoadData();
            if (maps.Count > 0) selected = 0;
            ResetTimer();
        }

        // ===== 绘制 =====
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(C_BG);
            DrawGrid(g);
            DrawHeader(g);
            DrawMapPanel(g);
            DrawMainPanel(g);
            DrawFooter(g);
        }

        private void DrawGrid(Graphics g)
        {
            // 浅色底：干净纯色，顶部一条极淡的蓝色晕染（不抢眼、不噪）
            g.Clear(C_BG);
            using (var lg = new LinearGradientBrush(new Rectangle(0, 0, Width, 160),
                Color.FromArgb(16, Color.FromArgb(37, 99, 235)), Color.FromArgb(0, C_BG), 90f))
                g.FillRectangle(lg, 0, 0, Width, 160);
        }

        private void DrawHeader(Graphics g)
        {
            var r = new Rectangle(0, 0, Width, 54);
            using (var br = new SolidBrush(C_PANEL)) g.FillRectangle(br, r);
            using (var p = new Pen(C_BORDER, 1)) g.DrawLine(p, 0, 53, Width, 53);
            g.DrawString("地图计时器", fTitle, new SolidBrush(C_TEXT), 20, 15);
            float tw = g.MeasureString("地图计时器", fTitle).Width;
            using (var p = new Pen(C_BORDER, 1)) g.DrawLine(p, 20 + tw + 12, 18, 20 + tw + 12, 36);
            g.DrawString("对局倒计时 · 提前进场提醒", fSmall, new SolidBrush(C_DIM), 20 + tw + 24, 20);
            // 右上角状态胶囊（浅色底 + 深色字）
            var st = new Rectangle(Width - 148, 15, 96, 26);
            FillRound(g, st, running ? C_GREEN_SOFT : C_PANEL2, 13);
            using (var br = new SolidBrush(running ? C_GREEN : C_DIM))
                g.FillEllipse(br, st.X + 12, st.Y + 9, 7, 7);
            g.DrawString(running ? "运行中" : "待机", fSmall, new SolidBrush(running ? C_GREEN : C_DIM), st.X + 26, st.Y + 5);
            // 关闭按钮
            g.DrawString("✕", fLabel, new SolidBrush(C_DIM), Width - 32, 16);
        }

        private void DrawMapPanel(Graphics g)
        {
            int px = 14, py = 66, pw = 236, ph = Height - 132;
            FillStrokeRound(g, new Rectangle(px, py, pw, ph), C_PANEL, C_BORDER, 12);
            g.DrawString("地图预设", fSmall, new SolidBrush(C_DIM), px + 16, py + 12);

            mapRects.Clear();
            // 列表绘制区：标题下方 → 底部按钮上方，超出部分裁剪掉（否则地图多时溢出卡片）
            var listClip = new Rectangle(px + 6, py + 30, pw - 12, ph - 30 - 42);
            var oldClip = g.Clip;
            g.SetClip(listClip);
            int y = py + 38 - scroll;
            for (int i = 0; i < maps.Count; i++)
            {
                var mr = new Rectangle(px + 10, y, pw - 20, 48);
                if (mr.Bottom < listClip.Top || mr.Top > listClip.Bottom) { y += 54; continue; }
                mapRects.Add(mr);
                bool sel = i == selected, hov = i == hoverMap;
                if (sel) FillRound(g, mr, C_CYAN_SOFT, 9);
                else if (hov) FillRound(g, mr, C_PANEL2, 9);
                if (sel)
                    using (var br = new SolidBrush(C_CYAN))
                        using (var path = RoundPath(new Rectangle(mr.X + 2, mr.Y + 11, 3, 26), 1))
                            g.FillPath(br, path);
                g.DrawString(maps[i].Name, fLabel, new SolidBrush(sel ? C_CYAN : C_TEXT), mr.X + 16, mr.Y + 5);
                g.DrawString("对局 " + maps[i].Minutes + " 分 · 提前 " + maps[i].EnterEarly + " 分进场", fSmall,
                    new SolidBrush(sel ? C_CYAN : C_DIM), mr.X + 16, mr.Y + 26);
                if (sel && running) g.DrawString("▶", fChip, new SolidBrush(C_GREEN), mr.Right - 26, mr.Y + 14);
                y += 54;
            }
            g.Clip = oldClip;
            // 底部操作：三个独立小按钮
            int by = py + ph - 34;
            var bAdd = new Rectangle(px + 10, by, 66, 26);
            var bEdit = new Rectangle(px + 82, by, 56, 26);
            var bDel = new Rectangle(px + 144, by, 56, 26);
            mapBtnRects[0] = bAdd; mapBtnRects[1] = bEdit; mapBtnRects[2] = bDel;
            DrawTinyBtn(g, bAdd, "+ 添加", C_CYAN);
            DrawTinyBtn(g, bEdit, "改", C_DIM);
            DrawTinyBtn(g, bDel, "删", C_RED);
        }

        private Rectangle[] mapBtnRects = new Rectangle[3];
        private void DrawTinyBtn(Graphics g, Rectangle r, string text, Color color)
        {
            FillStrokeRound(g, r, C_PANEL2, C_BORDER_LIGHT, 7);
            var sz = g.MeasureString(text, fSmall);
            g.DrawString(text, fSmall, new SolidBrush(color), r.X + (r.Width - sz.Width) / 2, r.Y + (r.Height - sz.Height) / 2);
        }

        private void DrawMainPanel(Graphics g)
        {
            int px = 262, py = 66, pw = Width - 276, ph = Height - 132;
            FillStrokeRound(g, new Rectangle(px, py, pw, ph), C_PANEL, C_BORDER, 12);

            // 当前地图名
            string mapName = selected >= 0 && selected < maps.Count ? maps[selected].Name : "未选择地图";
            g.DrawString(mapName, new Font("Microsoft YaHei UI", 16F, FontStyle.Bold), new SolidBrush(C_TEXT), px + 22, py + 16);

            // 环形进度
            int cx = px + pw / 2, cy = py + 176, rad = 92;
            DrawRing(g, cx, cy, rad);

            // 大号时间（不再发光，清爽）
            int secs = (int)Math.Ceiling(remaining.TotalSeconds);
            string t = string.Format("{0:00}:{1:00}", secs / 60, secs % 60);
            Color tc = remaining.TotalMinutes <= 5 ? C_RED : C_TEXT;
            var ts = g.MeasureString(t, fBig);
            g.DrawString(t, fBig, new SolidBrush(tc), cx - ts.Width / 2, cy - ts.Height / 2);

            // 状态
            var ss = g.MeasureString(statusText, fSmall);
            g.DrawString(statusText, fSmall, new SolidBrush(C_DIM), cx - ss.Width / 2, cy + 78);

            // 控制按钮（主按钮填充色）
            btnRects.Clear();
            string[] labels = { running ? "暂停" : "开始", "重置", "收进托盘" };
            int bx = px + 22, bwidth = 118, bgap = 10;
            for (int i = 0; i < labels.Length; i++)
            {
                var br = new Rectangle(bx + i * (bwidth + bgap), py + ph - 112, bwidth, 40);
                btnRects.Add(br);
                bool hov = i == hoverBtn;
                if (i == 0)
                {
                    Color fill = hov ? Color.FromArgb(29, 78, 216) : C_CYAN;
                    FillRound(g, br, fill, 9);
                    var sz = g.MeasureString(labels[i], fLabel);
                    g.DrawString(labels[i], fLabel, Brushes.White, br.X + (br.Width - sz.Width) / 2, br.Y + (br.Height - sz.Height) / 2);
                }
                else
                {
                    FillStrokeRound(g, br, hov ? C_PANEL2 : C_PANEL, C_BORDER_LIGHT, 9);
                    var sz = g.MeasureString(labels[i], fLabel);
                    g.DrawString(labels[i], fLabel, new SolidBrush(i == 2 ? C_GREEN : C_TEXT), br.X + (br.Width - sz.Width) / 2, br.Y + (br.Height - sz.Height) / 2);
                }
            }

            // 提前进场分钟数选择（当前地图）
            int early = selected >= 0 && selected < maps.Count ? maps[selected].EnterEarly : 10;
            g.DrawString("提前进场", fSmall, new SolidBrush(C_DIM), px + 22, py + ph - 50);
            chipRects.Clear();
            int[] presets = { 3, 5, 10, 15, 20 };
            int chipX = px + 100;
            foreach (int rp in presets)
            {
                var cr = new Rectangle(chipX, py + ph - 56, 48, 28);
                chipRects.Add(cr);
                bool on = early == rp;
                bool hov = chipRects.IndexOf(cr) == hoverChip;
                if (on) FillRound(g, cr, C_CYAN, 14);
                else FillStrokeRound(g, cr, hov ? C_PANEL2 : C_PANEL, C_BORDER_LIGHT, 14);
                var sz = g.MeasureString(rp + "m", fSmall);
                g.DrawString(rp + "m", fSmall, new SolidBrush(on ? Color.White : C_DIM), cr.X + (cr.Width - sz.Width) / 2, cr.Y + 6);
                chipX += 54;
            }

            // 开关
            rcTop = new Rectangle(px + 22, py + ph - 20, 90, 18);
            rcSound = new Rectangle(px + 130, py + ph - 20, 90, 18);
            g.DrawString(topMost ? "● 置顶" : "○ 置顶", fSmall, new SolidBrush(topMost ? C_CYAN : C_DIM), rcTop.X, rcTop.Y);
            g.DrawString(soundOn ? "● 声音" : "○ 声音", fSmall, new SolidBrush(soundOn ? C_CYAN : C_DIM), rcSound.X, rcSound.Y);
        }

        private void DrawRing(Graphics g, int cx, int cy, int rad)
        {
            // 外轨道（浅灰，柔和不抢眼）
            using (var p = new Pen(C_TRACK, 10)) g.DrawEllipse(p, cx - rad, cy - rad, rad * 2, rad * 2);
            // 刻度（更淡更短）
            for (int a = 0; a < 360; a += 30)
            {
                double r = a * Math.PI / 180;
                int x1 = cx + (int)((rad + 10) * Math.Cos(r)), y1 = cy + (int)((rad + 10) * Math.Sin(r));
                int x2 = cx + (int)((rad + (a % 90 == 0 ? 16 : 13)) * Math.Cos(r)), y2 = cy + (int)((rad + (a % 90 == 0 ? 16 : 13)) * Math.Sin(r));
                using (var p = new Pen(a % 90 == 0 ? C_BORDER_LIGHT : C_BORDER, 1)) g.DrawLine(p, x1, y1, x2, y2);
            }
            // 进度弧
            double pct = total.TotalSeconds > 0 ? (1 - remaining.TotalSeconds / total.TotalSeconds) : 0;
            Color arc = remaining.TotalMinutes <= 5 ? C_RED : C_CYAN;
            using (var p = new Pen(arc, 9))
            {
                p.StartCap = LineCap.Round; p.EndCap = LineCap.Round;
                g.DrawArc(p, cx - rad, cy - rad, rad * 2, rad * 2, -90, (float)(pct * 360));
            }
            // 端点小圆点（代替原来的光晕）
            double ang = (-90 + pct * 360) * Math.PI / 180;
            int dx = cx + (int)(rad * Math.Cos(ang)), dy = cy + (int)(rad * Math.Sin(ang));
            using (var br = new SolidBrush(arc)) g.FillEllipse(br, dx - 4, dy - 4, 8, 8);
        }

        private void DrawFooter(Graphics g)
        {
            g.DrawString("F1 开始    F2 暂停    F3 重置    F4 收进托盘", fSmall, new SolidBrush(C_DIM), 20, Height - 26);
            g.DrawString("今日完成 " + todayCount + " 局", fSmall, new SolidBrush(C_GREEN), Width - 150, Height - 26);
        }

        private void DrawGlowText(Graphics g, string text, Font font, Color color, float x, float y, int glow = 6, int spread = 4)
        {
            // 保留兼容：glow<=0 时直接平绘（新界面不再用光晕）
            if (glow > 0)
                for (int i = glow; i >= 1; i -= 2)
                    using (var br = new SolidBrush(Color.FromArgb(18, color.R, color.G, color.B)))
                        g.DrawString(text, font, br, x - i / 2, y - i / 2);
            using (var br = new SolidBrush(color)) g.DrawString(text, font, br, x, y);
        }

        // ===== 交互 =====
        private void MainForm_MouseDown(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            // 标题栏拖动
            if (e.Y < 52) { if (e.X > Width - 40) { DockToTray(); return; } ReleaseCapture(); SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero); return; }
            // 地图
            for (int i = 0; i < mapRects.Count; i++)
                if (mapRects[i].Contains(e.Location)) { selected = i; Invalidate(); return; }
            // 地图底部添加/改/删
            if (mapBtnRects[0].Contains(e.Location)) { EditMap(-1); return; }
            if (mapBtnRects[1].Contains(e.Location) && selected >= 0) { EditMap(selected); return; }
            if (mapBtnRects[2].Contains(e.Location) && selected >= 0) { DeleteMap(); return; }
            // 控制按钮
            for (int i = 0; i < btnRects.Count; i++)
                if (btnRects[i].Contains(e.Location))
                {
                    if (i == 0) { if (running) PauseTimer(); else StartTimer(); }
                    else if (i == 1) ResetTimer();
                    else DockToTray();
                    return;
                }
            // 提前进场 chips：设置当前地图的提前分钟数
            for (int i = 0; i < chipRects.Count; i++)
                if (chipRects[i].Contains(e.Location))
                {
                    if (selected < 0 || selected >= maps.Count) { statusText = "请先选择地图"; return; }
                    maps[selected].EnterEarly = new[] { 3, 5, 10, 15, 20 }[i];
                    ResetTimer(); SaveSettings(); return;
                }
            if (rcTop.Contains(e.Location)) { topMost = !topMost; TopMost = topMost; SaveSettings(); return; }
            if (rcSound.Contains(e.Location)) { soundOn = !soundOn; SaveSettings(); return; }
        }

        private void MainForm_MouseDoubleClick(object sender, MouseEventArgs e)
        {
            for (int i = 0; i < mapRects.Count; i++)
                if (mapRects[i].Contains(e.Location)) { selected = i; ResetTimer(); StartTimer(); return; }
        }

        private void MainForm_MouseMove(object sender, MouseEventArgs e)
        {
            int mh = -1, bh = -1, ch = -1;
            for (int i = 0; i < mapRects.Count; i++) if (mapRects[i].Contains(e.Location)) mh = i;
            for (int i = 0; i < btnRects.Count; i++) if (btnRects[i].Contains(e.Location)) bh = i;
            for (int i = 0; i < chipRects.Count; i++) if (chipRects[i].Contains(e.Location)) ch = i;
            if (mh != hoverMap || bh != hoverBtn || ch != hoverChip) { hoverMap = mh; hoverBtn = bh; hoverChip = ch; Invalidate(); }
        }

        private void MainForm_MouseWheel(object sender, MouseEventArgs e)
        {
            // 与 DrawMapPanel 的列表可视区一致：卡片高 Height-132，标题 30，底部按钮 42
            int visibleH = Math.Max(50, (Height - 132) - 30 - 42);
            int max = Math.Max(0, maps.Count * 54 - visibleH);
            scroll = Math.Max(0, Math.Min(max, scroll - e.Delta / 3));
            Invalidate();
        }

        private void MainForm_KeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.F1) StartTimer();
            else if (e.KeyCode == Keys.F2) PauseTimer();
            else if (e.KeyCode == Keys.F3) ResetTimer();
            else if (e.KeyCode == Keys.F4) DockToTray();
            else return;
            e.Handled = true;
        }

        // ===== 业务逻辑（保留） =====
        private void DefaultMaps()
        {
            // 时长由用户实测提供（2026-12-06）
            maps.Clear();
            maps.Add(new MapTimer("零号大坝·常规", 30, 10));
            maps.Add(new MapTimer("零号大坝·机密", 25, 10));
            maps.Add(new MapTimer("长弓溪谷·常规", 35, 10));
            maps.Add(new MapTimer("长弓溪谷·机密", 35, 10));
            maps.Add(new MapTimer("AZ3·常规", 30, 10));
            maps.Add(new MapTimer("AZ3·机密", 30, 10));
            maps.Add(new MapTimer("巴克什·常规", 30, 10));
            maps.Add(new MapTimer("巴克什·机密", 30, 10));
            maps.Add(new MapTimer("航天基地·常规", 30, 10));
            maps.Add(new MapTimer("航天基地·机密", 30, 10));
            maps.Add(new MapTimer("潮汐监狱", 30, 10));
            maps.Add(new MapTimer("攀升", 0, 10));
            maps.Add(new MapTimer("烬区", 0, 10));
            maps.Add(new MapTimer("临界点", 0, 10));
        }

        private void EditMap(int index)
        {
            string oldName = index >= 0 ? maps[index].Name : "";
            int oldMin = index >= 0 ? maps[index].Minutes : 30;
            using (var dlg = new Form())
            {
                dlg.Text = index >= 0 ? "修改地图" : "添加地图";
                dlg.FormBorderStyle = FormBorderStyle.FixedDialog;
                dlg.StartPosition = FormStartPosition.CenterParent;
                dlg.Size = new Size(340, 170);
                dlg.BackColor = C_PANEL; dlg.ForeColor = C_TEXT;
                dlg.MinimizeBox = false; dlg.MaximizeBox = false;
                int oldEarly = index >= 0 ? maps[index].EnterEarly : 10;
                var tb = new TextBox { Text = oldName, Left = 100, Top = 18, Width = 220, BackColor = C_BG, ForeColor = C_TEXT, BorderStyle = BorderStyle.FixedSingle };
                var num = new NumericUpDown { Minimum = 1, Maximum = 600, Value = oldMin > 0 ? oldMin : 30, Left = 100, Top = 48, Width = 100, BackColor = C_BG, ForeColor = C_TEXT };
                var numEarly = new NumericUpDown { Minimum = 1, Maximum = 60, Value = oldEarly, Left = 100, Top = 78, Width = 100, BackColor = C_BG, ForeColor = C_TEXT };
                dlg.Size = new Size(340, 200);
                dlg.Controls.Add(new Label { Text = "地图名：", Left = 16, Top = 21, AutoSize = true });
                dlg.Controls.Add(new Label { Text = "对局时长(分)：", Left = 16, Top = 51, AutoSize = true });
                dlg.Controls.Add(new Label { Text = "提前进场(分)：", Left = 16, Top = 81, AutoSize = true });
                dlg.Controls.Add(tb); dlg.Controls.Add(num); dlg.Controls.Add(numEarly);
                var ok = new Button { Text = "确定", DialogResult = DialogResult.OK, Left = 100, Top = 132, Width = 80 };
                var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, Left = 195, Top = 132, Width = 80 };
                dlg.Controls.Add(ok); dlg.Controls.Add(cancel);
                dlg.AcceptButton = ok; dlg.CancelButton = cancel;
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
                string name = tb.Text.Trim();
                if (string.IsNullOrEmpty(name)) return;
                if (index >= 0) { maps[index].Name = name; maps[index].Minutes = (int)num.Value; maps[index].EnterEarly = (int)numEarly.Value; }
                else { maps.Add(new MapTimer(name, (int)num.Value, (int)numEarly.Value)); selected = maps.Count - 1; }
                SaveSettings();
            }
        }

        private void DeleteMap()
        {
            if (selected < 0 || selected >= maps.Count) return;
            if (MessageBox.Show("删除「" + maps[selected].Name + "」？", "确认", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            tick.Stop(); running = false;
            maps.RemoveAt(selected); selected = maps.Count > 0 ? 0 : -1;
            SaveSettings(); ResetTimer();
        }

        private void StartTimer()
        {
            if (selected < 0 || selected >= maps.Count) { statusText = "请先选择地图"; Invalidate(); return; }
            if (maps[selected].Minutes <= 0) { statusText = "请先设置该地图的对局时长（点「改」）"; Invalidate(); return; }
            if (running && !paused) return;
            if (!running) { total = TimeSpan.FromMinutes(maps[selected].EnterAtMinutes); remaining = total; fired.Clear(); }
            running = true; paused = false; tick.Start();
            statusText = "计时中 · F4 大退到托盘，到点提醒";
        }

        private void PauseTimer()
        {
            if (!running) return;
            paused = !paused;
            if (paused) { tick.Stop(); statusText = "已暂停"; }
            else { tick.Start(); statusText = "计时中"; }
        }

        private void ResetTimer()
        {
            tick.Stop(); flashTimer.Stop(); running = false; paused = false; fired.Clear();
            total = selected >= 0 && selected < maps.Count ? TimeSpan.FromMinutes(maps[selected].EnterAtMinutes) : TimeSpan.FromMinutes(20);
            remaining = total; statusText = "就绪 · 双击地图开始倒计时";
        }

        private void Tick_Tick(object sender, EventArgs e)
        {
            if (paused) return;
            remaining = remaining.Subtract(TimeSpan.FromMilliseconds(tick.Interval));
            if (remaining <= TimeSpan.Zero) { remaining = TimeSpan.Zero; Finish(); return; }
            // 最后 3/2/1 分钟各提醒一次
            double leftMin = remaining.TotalMinutes;
            foreach (int rp in new[] { 3, 2, 1 })
                if (leftMin <= rp && leftMin > rp - 0.05 && !fired.Contains(rp))
                {
                    fired.Add(rp);
                    Notify("还有 " + rp + " 分钟进场", (selected >= 0 && selected < maps.Count ? maps[selected].Name : "地图") + " · 还有 " + rp + " 分钟进场！");
                }
        }

        private void Finish()
        {
            tick.Stop(); running = false; paused = false;
            statusText = "进场时间到 · 快进游戏！";
            todayCount++; SaveStats();
            Notify("进场时间到", (selected >= 0 && selected < maps.Count ? maps[selected].Name : "地图") + " · 现在进场，对局还剩 " + (selected >= 0 && selected < maps.Count ? maps[selected].EnterEarly : 10) + " 分钟！", true);
        }

        private void Notify(string title, string text, bool strong = false)
        {
            tray.ShowBalloonTip(strong ? 15000 : 8000, title, text, ToolTipIcon.Info);
            if (soundOn) try { SystemSounds.Asterisk.Play(); if (strong) for (int i = 0; i < 5; i++) { SystemSounds.Beep.Play(); System.Threading.Thread.Sleep(180); } } catch { }
            if (!Visible || WindowState == FormWindowState.Minimized) { flashCount = strong ? 12 : 6; flashTimer.Start(); }
            else if (strong) FlashWindow(Handle, true);
            statusText = text;
        }

        private void FlashTimer_Tick(object sender, EventArgs e)
        {
            FlashWindow(Handle, true);
            if (--flashCount <= 0) flashTimer.Stop();
        }

        private void DockToTray()
        {
            Hide();
            tray.ShowBalloonTip(3000, "已大退到托盘", "倒计时继续运行，到点提醒你", ToolTipIcon.Info);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            // 只有「托盘菜单 → 退出」走 Application.Exit（CloseReason=ApplicationExitCall）才真正退出；
            // 其余情况（点✕ / Alt+F4 / 任务栏关闭 / 系统关闭）一律收进托盘，避免误关丢计时
            if (e.CloseReason == CloseReason.ApplicationExitCall)
            {
                base.OnFormClosing(e);
                return;
            }
            e.Cancel = true;
            DockToTray();
            base.OnFormClosing(e);
        }

        private void LoadData()
        {
            try
            {
                if (File.Exists(SettingsFile))
                    foreach (var line in File.ReadAllLines(SettingsFile))
                    {
                        if (line.StartsWith("map=")) { var p = line.Substring(4).Split('|'); if (int.TryParse(p[1], out int m)) { int e = p.Length > 2 && int.TryParse(p[2], out int ev) ? ev : 10; maps.Add(new MapTimer(p[0], m, e)); } }
                        else if (line.StartsWith("top=")) topMost = line.Substring(4) == "1";
                        else if (line.StartsWith("sound=")) soundOn = line.Substring(6) == "1";
                    }
                if (maps.Count == 0) DefaultMaps();
                if (File.Exists(StatsFile))
                {
                    var p = File.ReadAllText(StatsFile).Split('|');
                    if (p.Length == 2 && p[0] == DateTime.Now.ToString("yyyy-MM-dd") && int.TryParse(p[1], out int c)) todayCount = c;
                }
            }
            catch { if (maps.Count == 0) DefaultMaps(); }
            TopMost = topMost;
        }

        private void SaveSettings()
        {
            try
            {
                if (!Directory.Exists(DataDir)) Directory.CreateDirectory(DataDir);
                var lines = new List<string>();
                foreach (var m in maps) lines.Add("map=" + m.Name + "|" + m.Minutes + "|" + m.EnterEarly);
                lines.Add("top=" + (topMost ? "1" : "0"));
                lines.Add("sound=" + (soundOn ? "1" : "0"));
                File.WriteAllLines(SettingsFile, lines);
            }
            catch { }
        }

        private void SaveStats()
        {
            try
            {
                if (!Directory.Exists(DataDir)) Directory.CreateDirectory(DataDir);
                File.WriteAllText(StatsFile, DateTime.Now.ToString("yyyy-MM-dd") + "|" + todayCount);
            }
            catch { }
        }
    }
}
