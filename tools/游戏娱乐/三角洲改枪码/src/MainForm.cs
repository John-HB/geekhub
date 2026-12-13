using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace GunCodeTool
{
    public class GunCode
    {
        public string Name = "";
        public string Code = "";
        public string Note = "";
        public string Tags = "";
        public string Category = "突击步枪";
        public string Tier = "";
    }

    public class MainForm : Form
    {
        [DllImport("user32.dll")] private static extern bool ReleaseCapture();
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);
        private const int WM_NCLBUTTONDOWN = 0xA1, HTCAPTION = 0x2;

        // ===== 现代浅色配色（柔和、有层次）=====
        private static readonly Color C_BG = Color.FromArgb(244, 246, 250);
        private static readonly Color C_PANEL = Color.FromArgb(255, 255, 255);
        private static readonly Color C_PANEL2 = Color.FromArgb(243, 246, 251);
        private static readonly Color C_CYAN = Color.FromArgb(37, 99, 235);      // 主强调色：蓝
        private static readonly Color C_CYAN_SOFT = Color.FromArgb(238, 244, 255);
        private static readonly Color C_ORANGE = Color.FromArgb(234, 88, 12);
        private static readonly Color C_GREEN = Color.FromArgb(5, 150, 105);
        private static readonly Color C_RED = Color.FromArgb(220, 38, 38);
        private static readonly Color C_TEXT = Color.FromArgb(30, 41, 59);
        private static readonly Color C_SUBTEXT = Color.FromArgb(71, 85, 105);
        private static readonly Color C_DIM = Color.FromArgb(100, 116, 139);
        private static readonly Color C_BORDER = Color.FromArgb(228, 233, 241);
        private static readonly Color C_GRID = Color.FromArgb(226, 232, 240);
        private static readonly Color C_HOVER = Color.FromArgb(247, 250, 254);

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
        private static void FillRound(Graphics g, Rectangle r, Color c, int rad = 8)
        {
            using (var path = RoundPath(r, rad)) using (var b = new SolidBrush(c)) g.FillPath(b, path);
        }
        private static void StrokeRound(Graphics g, Rectangle r, Color c, int rad = 8, float w = 1f)
        {
            using (var path = RoundPath(r, rad)) using (var pen = new Pen(c, w)) g.DrawPath(pen, path);
        }
        private static void FillStrokeRound(Graphics g, Rectangle r, Color fill, Color border, int rad = 8, float w = 1f)
        {
            FillRound(g, r, fill, rad); StrokeRound(g, r, border, rad, w);
        }

        private Font fTitle, fBig, fLabel, fSmall, fMono, fTag;
        private Timer uiTimer;
        private NotifyIcon tray;
        private List<GunCode> codes = new List<GunCode>();
        private List<string> categories = new List<string> { "突击步枪", "冲锋枪", "狙击枪", "霰弹枪", "轻机枪", "手枪", "其他" };
        private string activeCat = "突击步枪";
        private int selCode = -1, hoverCat = -1, hoverCode = -1, hoverBtn = -1;
        private Point LastMouse = new Point(-1, -1);   // 最近一次鼠标位置，用于绘制悬停态
        private string search = "";
        private bool typing = false;
        private long tickCount = 0;

        private List<Rectangle> catRects = new List<Rectangle>();
        private List<Rectangle> codeRects = new List<Rectangle>();
        private List<Rectangle> btnRects = new List<Rectangle>();
        private Rectangle rcSearch, rcAdd, rcManual, rcImport, rcExport, rcCloud;
        private List<Rectangle> tierRects = new List<Rectangle>();
        private string tierFilter = "";
        private static readonly string[] Tiers = { "35W以下", "40W", "45W", "50W", "55W", "60W", "65W", "70W", "70W以上" };
        private List<int> filtered = new List<int>();

        private string DataDir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GeekHubTools", "三角洲改枪码");
        private string DataFile => Path.Combine(DataDir, "codes.json");

        public MainForm()
        {
            Text = "三角洲改枪码";
            ClientSize = new Size(1000, 660);
            MinimumSize = new Size(860, 560);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.None;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.DoubleBuffer | ControlStyles.OptimizedDoubleBuffer, true);
            BackColor = C_BG;
            KeyPreview = true; KeyDown += MainForm_KeyDown;
            MouseDown += MainForm_MouseDown; MouseMove += MainForm_MouseMove; MouseDoubleClick += MainForm_MouseDblClick;

            fTitle = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold);
            fBig = new Font("Consolas", 22F, FontStyle.Bold);
            fLabel = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold);
            fSmall = new Font("Microsoft YaHei UI", 9F);
            fMono = new Font("Consolas", 10.5F);
            fTag = new Font("Microsoft YaHei UI", 8.5F);

            uiTimer = new Timer { Interval = 60 };
            uiTimer.Tick += (s, e) => { tickCount++; Invalidate(); };
            uiTimer.Start();

            tray = new NotifyIcon { Icon = SystemIcons.Application, Text = "三角洲改枪码", Visible = true };
            tray.DoubleClick += (s, e) => { Show(); Activate(); };
            var menu = new ContextMenuStrip();
            menu.BackColor = C_PANEL; menu.ForeColor = C_TEXT;
            menu.Items.Add("显示 / 隐藏", null, (s, e) => { Visible = !Visible; if (Visible) Activate(); });
            menu.Items.Add("退出", null, (s, e) => { tray.Visible = false; Application.Exit(); });
            tray.ContextMenuStrip = menu;

            LoadData();
            FilterList();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            DrawTacticalBackground(g);
            DrawHeader(g);
            DrawCategories(g);
            DrawCodeList(g);
            DrawFooter(g);
        }

        // ===== 背景：干净纯色，去掉点阵噪点 =====
        private void DrawTacticalBackground(Graphics g)
        {
            g.Clear(C_BG);
        }

        private void DrawCorner(Graphics g, int x, int y, int dx, int dy)
        {
            using (var p = new Pen(C_CYAN, 2))
            {
                g.DrawLine(p, x, y, x + 24 * dx, y);
                g.DrawLine(p, x, y, x, y + 24 * dy);
            }
        }

        private void DrawHeader(Graphics g)
        {
            using (var br = new SolidBrush(C_PANEL)) g.FillRectangle(br, 0, 0, Width, 58);
            using (var p = new Pen(C_BORDER, 1)) g.DrawLine(p, 0, 57, Width, 57);
            // 标题：主标题 + 分隔竖线 + 副标题，简洁排版
            g.DrawString("改枪码库", fTitle, new SolidBrush(C_TEXT), 20, 17);
            float tw = g.MeasureString("改枪码库", fTitle).Width;
            using (var p = new Pen(C_BORDER, 1)) g.DrawLine(p, 20 + tw + 12, 20, 20 + tw + 12, 38);
            g.DrawString("三角洲行动 · 配装管理", fSmall, new SolidBrush(C_DIM), 20 + tw + 24, 22);
            // 右上角窗口按钮
            g.DrawString("—", fLabel, new SolidBrush(C_DIM), Width - 62, 16);
            g.DrawString("✕", fLabel, new SolidBrush(C_DIM), Width - 32, 16);
        }

        private void DrawCategories(Graphics g)
        {
            int px = 20, py = 72, pw = 196, ph = Height - 144;
            FillStrokeRound(g, new Rectangle(px, py, pw, ph), C_PANEL, C_BORDER, 12);
            g.DrawString("武器分类", fTag, new SolidBrush(C_DIM), px + 16, py + 12);

            catRects.Clear();
            int y = py + 36;
            foreach (var cat in categories)
            {
                var r = new Rectangle(px + 10, y, pw - 20, 38);
                catRects.Add(r);
                bool sel = cat == activeCat, hov = categories.IndexOf(cat) == hoverCat;
                int cnt = codes.Count(c => c.Category == cat);
                if (sel) FillRound(g, r, C_CYAN_SOFT, 8);
                else if (hov) FillRound(g, r, C_HOVER, 8);
                // 左侧强调条
                if (sel)
                    using (var b = new SolidBrush(C_CYAN))
                        using (var pth = RoundPath(new Rectangle(r.X + 2, r.Y + 9, 3, 20), 1))
                            g.FillPath(b, pth);
                g.DrawString(cat, fLabel, new SolidBrush(sel ? C_CYAN : C_TEXT), r.X + 16, r.Y + 8);
                g.DrawString(cnt.ToString("00"), fTag, new SolidBrush(sel ? C_CYAN : C_DIM), r.Right - 30, r.Y + 11);
                y += 42;
            }
            // 新建分类按钮
            var nc = new Rectangle(px + 10, y + 8, pw - 20, 34);
            btnRects.Add(nc);
            bool ncHov = nc.Contains(LastMouse);
            FillStrokeRound(g, nc, ncHov ? C_HOVER : C_PANEL, C_BORDER, 8);
            g.DrawString("+  新建分类", fSmall, new SolidBrush(C_DIM), nc.X + 14, nc.Y + 8);
        }

        private void DrawCodeList(Graphics g)
        {
            int px = 230, py = 72, pw = Width - 250, ph = Height - 144;
            FillStrokeRound(g, new Rectangle(px, py, pw, ph), C_PANEL, C_BORDER, 12);

            // 搜索框
            rcSearch = new Rectangle(px + 16, py + 14, pw - 32, 36);
            FillStrokeRound(g, rcSearch, C_PANEL2, typing ? C_CYAN : C_BORDER, 9, typing ? 1.5f : 1f);
            g.DrawString("⌕", fLabel, new SolidBrush(C_DIM), rcSearch.X + 12, rcSearch.Y + 8);
            g.DrawString(string.IsNullOrEmpty(search) ? "搜索名称 / 枪码 / 备注 / 标签…" : search, fSmall,
                new SolidBrush(string.IsNullOrEmpty(search) ? C_DIM : C_TEXT), rcSearch.X + 34, rcSearch.Y + 10);

            // 顶部按钮
            rcAdd = new Rectangle(px + 16, py + 58, 132, 32);
            rcManual = new Rectangle(px + 156, py + 58, 88, 32);
            rcImport = new Rectangle(px + 252, py + 58, 76, 32);
            rcExport = new Rectangle(px + 336, py + 58, 76, 32);
            rcCloud = new Rectangle(px + 420, py + 58, 76, 32);
            DrawSmallBtn(g, rcAdd, "智能粘贴添加", true);
            DrawSmallBtn(g, rcManual, "手动新增", false);
            DrawSmallBtn(g, rcImport, "导入", false);
            DrawSmallBtn(g, rcExport, "导出", false);
            DrawSmallBtn(g, rcCloud, "云端", false);

            // 价值档位筛选行（圆角 chip）
            tierRects.Clear();
            var chipLabels = new List<string> { "全部" };
            chipLabels.AddRange(Tiers);
            chipLabels.Add("未标价");
            int cx = px + 16, cy = py + 100;
            foreach (var lab in chipLabels)
            {
                float tw = g.MeasureString(lab, fSmall).Width + 20;
                var cr = new Rectangle(cx, cy, (int)tw, 26);
                tierRects.Add(cr);
                bool on = tierFilter == (lab == "全部" ? "" : lab);
                if (on) FillStrokeRound(g, cr, C_CYAN, C_CYAN, 13);
                else if (cr.Contains(LastMouse)) FillStrokeRound(g, cr, C_HOVER, C_BORDER, 13);
                else FillStrokeRound(g, cr, C_PANEL2, C_BORDER, 13);
                g.DrawString(lab, fSmall, new SolidBrush(on ? Color.White : C_SUBTEXT), cr.X + 10, cr.Y + 5);
                cx += cr.Width + 6;
            }

            // 卡片列表
            codeRects.Clear();
            int y = py + 138;
            foreach (var idx in filtered)
            {
                var c = codes[idx];
                var r = new Rectangle(px + 16, y, pw - 32, 76);
                codeRects.Add(r);
                bool sel = idx == selCode, hov = idx == hoverCode;
                if (sel) FillStrokeRound(g, r, C_CYAN_SOFT, C_CYAN, 10, 1.5f);
                else if (hov) FillStrokeRound(g, r, C_HOVER, C_BORDER, 10);
                else FillStrokeRound(g, r, Color.FromArgb(252, 253, 255), C_BORDER, 10);

                g.DrawString(c.Name, fLabel, new SolidBrush(sel ? C_CYAN : C_TEXT), r.X + 18, r.Y + 9);
                // 截断显示枪码
                string shown = c.Code.Length > 44 ? c.Code.Substring(0, 44) + "…" : c.Code;
                g.DrawString(shown, fMono, new SolidBrush(C_GREEN), r.X + 18, r.Y + 33);
                if (!string.IsNullOrEmpty(c.Note)) g.DrawString(c.Note, fSmall, new SolidBrush(C_DIM), r.X + 18, r.Y + 55);
                // 价值档位
                if (!string.IsNullOrEmpty(c.Tier))
                {
                    float tw2 = g.MeasureString(c.Tier, fSmall).Width + 16;
                    var tagR = new Rectangle(r.Right - 84 - (int)tw2, r.Y + 10, (int)tw2, 22);
                    FillRound(g, tagR, Color.FromArgb(255, 247, 237), 6);
                    g.DrawString(c.Tier, fSmall, new SolidBrush(C_ORANGE), tagR.X + 8, tagR.Y + 3);
                }
                // 复制按钮
                var copyBtn = new Rectangle(r.Right - 74, r.Y + 40, 58, 26);
                if (copyBtn.Contains(LastMouse)) FillStrokeRound(g, copyBtn, C_CYAN, C_CYAN, 7);
                else FillStrokeRound(g, copyBtn, C_CYAN_SOFT, C_CYAN, 7);
                g.DrawString("复制", fSmall, new SolidBrush(copyBtn.Contains(LastMouse) ? Color.White : C_CYAN), copyBtn.X + 17, copyBtn.Y + 4);
                y += 84;
            }
            if (filtered.Count == 0)
            {
                // 空状态：居中、柔和
                string empty = "暂无改枪码";
                string hint = "点「智能粘贴添加」或按 F1，直接粘贴「武器-模式-枪码」即可识别";
                var sz = g.MeasureString(hint, fSmall);
                float ex = px + (pw - g.MeasureString(empty, fLabel).Width) / 2;
                float hy = py + ph / 2 - 16;
                g.DrawString(empty, fLabel, new SolidBrush(C_SUBTEXT), ex, hy);
                g.DrawString(hint, fSmall, new SolidBrush(C_DIM), px + (pw - sz.Width) / 2, hy + 28);
            }
        }

        private void DrawSmallBtn(Graphics g, Rectangle r, string text, bool primary)
        {
            if (primary)
            {
                Color fill = r.Contains(LastMouse) ? Color.FromArgb(29, 78, 216) : C_CYAN;
                FillRound(g, r, fill, 8);
                var sz = g.MeasureString(text, fSmall);
                g.DrawString(text, fSmall, Brushes.White, r.X + (r.Width - sz.Width) / 2, r.Y + (r.Height - sz.Height) / 2);
            }
            else
            {
                FillStrokeRound(g, r, r.Contains(LastMouse) ? C_HOVER : C_PANEL, C_BORDER, 8);
                var sz = g.MeasureString(text, fSmall);
                g.DrawString(text, fSmall, new SolidBrush(C_SUBTEXT), r.X + (r.Width - sz.Width) / 2, r.Y + (r.Height - sz.Height) / 2);
            }
        }

        private void DrawFooter(Graphics g)
        {
            g.DrawString($"共 {codes.Count} 条  ·  数据: %LOCALAPPDATA%\\GeekHubTools\\三角洲改枪码", fTag, new SolidBrush(C_DIM), 24, Height - 30);
            g.DrawString("F1 粘贴添加    F2 复制选中    Del 删除选中    双击编辑", fTag, new SolidBrush(C_DIM), Width - 400, Height - 30);
        }

        private void DrawGlow(Graphics g, string text, Font font, Color color, float x, float y, int spread)
        {
            for (int i = spread; i >= 1; i -= 2)
                using (var br = new SolidBrush(Color.FromArgb(16, color.R, color.G, color.B)))
                    g.DrawString(text, font, br, x - i / 2, y - i / 2);
            using (var br = new SolidBrush(color)) g.DrawString(text, font, br, x, y);
        }

        // ===== 交互 =====
        private void MainForm_MouseDown(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            if (e.Y < 56)
            {
                if (e.X > Width - 40) { tray.Visible = false; Application.Exit(); return; }
                if (e.X > Width - 70) { WindowState = FormWindowState.Minimized; return; }
                ReleaseCapture(); SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero); return;
            }
            // 分类
            for (int i = 0; i < catRects.Count; i++)
                if (catRects[i].Contains(e.Location)) { activeCat = categories[i]; selCode = -1; FilterList(); return; }
            // 新建分类（btnRects 最后一个）
            if (btnRects.Count > 0 && btnRects[btnRects.Count - 1].Contains(e.Location)) { NewCategory(); return; }
            // 搜索
            if (rcSearch.Contains(e.Location)) { typing = true; return; }
            typing = false;
            // 档位筛选
            for (int i = 0; i < tierRects.Count; i++)
                if (tierRects[i].Contains(e.Location))
                {
                    tierFilter = i == 0 ? "" : (i <= Tiers.Length ? Tiers[i - 1] : "未标价");
                    selCode = -1; FilterList(); Invalidate(); return;
                }
            // 顶部按钮
            if (rcAdd.Contains(e.Location)) { SmartPasteAdd(); return; }
            if (rcManual.Contains(e.Location)) { AddCode(); return; }
            if (rcImport.Contains(e.Location)) { ImportData(); return; }
            if (rcExport.Contains(e.Location)) { ExportData(); return; }
            if (rcCloud.Contains(e.Location)) { OpenCloudSync(); return; }
            // 卡片 & 复制
            for (int i = 0; i < codeRects.Count && i < filtered.Count; i++)
            {
                var r = codeRects[i];
                var copyBtn = new Rectangle(r.Right - 74, r.Y + 40, 58, 26);
                if (copyBtn.Contains(e.Location)) { CopyCode(codes[filtered[i]]); return; }
                if (r.Contains(e.Location)) { selCode = filtered[i]; return; }
            }
        }

        private void MainForm_MouseDblClick(object sender, MouseEventArgs e)
        {
            for (int i = 0; i < codeRects.Count && i < filtered.Count; i++)
                if (codeRects[i].Contains(e.Location)) { selCode = filtered[i]; EditCode(); return; }
        }

        private void MainForm_MouseMove(object sender, MouseEventArgs e)
        {
            LastMouse = e.Location;
            int hc = -1, ho = -1;
            for (int i = 0; i < catRects.Count; i++) if (catRects[i].Contains(e.Location)) hc = i;
            for (int i = 0; i < codeRects.Count; i++) if (codeRects[i].Contains(e.Location)) ho = filtered[i];
            if (hc != hoverCat || ho != hoverCode) { hoverCat = hc; hoverCode = ho; Invalidate(); }
            Cursor = (hc >= 0 || ho >= 0 || rcAdd.Contains(e.Location) || rcManual.Contains(e.Location) || rcSearch.Contains(e.Location)) ? Cursors.Hand : Cursors.Default;
        }

        private void MainForm_KeyDown(object sender, KeyEventArgs e)
        {
            if (typing)
            {
                if (e.KeyCode == Keys.Back && search.Length > 0) { search = search.Substring(0, search.Length - 1); FilterList(); }
                else if (e.KeyCode == Keys.Escape) { typing = false; search = ""; FilterList(); }
                else if (!string.IsNullOrEmpty(e.KeyData.ToString()) && e.KeyData.ToString().Length == 1)
                { search += e.KeyData.ToString(); FilterList(); }
                e.Handled = true; return;
            }
            if (e.KeyCode == Keys.F1) SmartPasteAdd();
            else if (e.KeyCode == Keys.F2 && selCode >= 0) CopyCode(codes[selCode]);
            else if (e.KeyCode == Keys.Delete && selCode >= 0) DeleteCode();
            else return;
            e.Handled = true;
        }

        private void FilterList()
        {
            filtered.Clear();
            for (int i = 0; i < codes.Count; i++)
            {
                var c = codes[i];
                if (c.Category != activeCat) continue;
                if (tierFilter == "未标价") { if (!string.IsNullOrEmpty(c.Tier)) continue; }
                else if (tierFilter.Length > 0 && c.Tier != tierFilter) continue;
                if (!string.IsNullOrEmpty(search))
                {
                    var hay = (c.Name + c.Code + c.Note + c.Tags).ToLower();
                    if (!hay.Contains(search.ToLower())) continue;
                }
                filtered.Add(i);
            }
        }

        // ===== 智能粘贴添加 =====
        private static readonly Tuple<string, string>[] CatKeywords = {
            // 顺序敏感：具体的（m700/s12k）先于宽泛的（m7/s）匹配
            Tuple.Create("狙击枪", "sv-98|sv98|m700|r93|awm|awp|m82|dsr|m24"),
            Tuple.Create("霰弹枪", "m1014|s12k|mp155|spas|m870|saiga"),
            Tuple.Create("轻机枪", "m249|pkm|qjy|qjb|rpd|rpk"),
            Tuple.Create("精确射手", "sr-25|sr25|psg1|ps g1|mk14|mini14|g3|s7"),
            Tuple.Create("手枪", "g17|g18|m9|357|m45|p226|usp|deagle"),
            Tuple.Create("冲锋枪", "smg|uzi|mp5|mp7|p90|sr-3m|sr3m|vector|pp-19|pp19|bizon"),
            Tuple.Create("突击步枪", "m4a1|an94|ak|m4|m7|carv|k416|akm|ak12|ak-12|aug|m16|as val|asval|scar|aks|famas|hk416"),
        };

        private string GuessCategory(string weapon)
        {
            if (string.IsNullOrEmpty(weapon)) return activeCat;
            string w = weapon.ToLower();
            // 首选：武器名自带类别后缀（如「M4A1突击步枪」「AN94突击步枪」），最可靠
            if (w.Contains("突击步枪")) return "突击步枪";
            if (w.Contains("冲锋枪")) return "冲锋枪";
            if (w.Contains("狙击枪") || w.Contains("狙")) return "狙击枪";
            if (w.Contains("霰弹枪")) return "霰弹枪";
            if (w.Contains("轻机枪") || w.Contains("机枪")) return "轻机枪";
            if (w.Contains("精确射手") || w.Contains("射手步枪") || w.Contains("射手")) return "精确射手";
            if (w.Contains("步枪")) return "突击步枪";
            if (w.Contains("手枪")) return "手枪";
            // 次选：型号关键词表
            foreach (var kv in CatKeywords)
                foreach (var kw in kv.Item2.Split('|'))
                    if (w.Contains(kw)) return kv.Item1;
            return "其他";
        }

        private bool LooksLikeCode(string s)
        {
            return !string.IsNullOrEmpty(s) && s.Length >= 4 && s.All(char.IsLetterOrDigit);
        }

        private GunCode ParseLine(string line, string customName, bool single)
        {
            var segs = line.Split(new[] { '-', '—', '－', '|', '｜', '/' }, StringSplitOptions.RemoveEmptyEntries)
                           .Select(x => x.Trim()).Where(x => x.Length > 0).ToList();
            string weapon = null, mode = null, code = null;
            if (segs.Count >= 3)
            {
                code = segs[segs.Count - 1];
                // 模式段：优先找含「烽火/全面/战场/夜战」的中间段
                int modeIdx = -1;
                for (int i = 1; i < segs.Count - 1; i++)
                    if (segs[i].Contains("烽火") || segs[i].Contains("全面") || segs[i].Contains("战场") || segs[i].Contains("夜战")) { modeIdx = i; break; }
                if (modeIdx > 0)
                {
                    // 武器名 = 模式段之前的所有段重新拼回（保留武器名自带横杠，如 AK-12）
                    weapon = string.Join("-", segs.Take(modeIdx));
                    mode = segs[modeIdx];
                }
                else
                {
                    weapon = segs[0];
                    mode = segs[1];
                }
            }
            else if (segs.Count == 2)
            {
                if (LooksLikeCode(segs[1])) { weapon = segs[0]; code = segs[1]; }
                else if (LooksLikeCode(segs[0])) { weapon = segs[1]; code = segs[0]; }
                else { weapon = segs[0]; code = segs[1]; }
            }
            else if (segs.Count == 1)
            {
                if (LooksLikeCode(segs[0])) code = segs[0];
                else return null;
            }
            if (code == null || code.Length < 4) return null;

            string name;
            if (customName.Length > 0 && single) name = customName;
            else
            {
                name = (weapon ?? "");
                if (!string.IsNullOrEmpty(mode)) name = name.Length > 0 ? name + "-" + mode : mode;
                if (string.IsNullOrEmpty(name)) name = "改枪码 " + DateTime.Now.ToString("MMdd-HHmm");
            }
            return new GunCode
            {
                Category = GuessCategory(weapon),
                Name = name,
                Code = code,
                Note = "",
                Tags = mode ?? ""
            };
        }

        private void SmartPasteAdd()
        {
            using (var d = new Form())
            {
                d.Text = "粘贴添加改枪码";
                d.FormBorderStyle = FormBorderStyle.FixedDialog;
                d.StartPosition = FormStartPosition.CenterParent;
                d.Size = new Size(640, 440);
                d.BackColor = C_PANEL; d.ForeColor = C_TEXT;
                d.MinimizeBox = false; d.MaximizeBox = false;
                var tip = new Label { Text = "按 Ctrl+V 粘贴（支持多行批量）· 格式：武器名-模式-枪码，如 M4A1突击步枪-烽火地带-6M5C66C0378HGEGT48RNB", Left = 16, Top = 14, AutoSize = true, ForeColor = C_DIM };
                var tb = new TextBox { Left = 16, Top = 38, Width = 590, Height = 170, Multiline = true, ScrollBars = ScrollBars.Vertical, BackColor = C_BG, ForeColor = C_TEXT, Font = new Font("Consolas", 10F) };
                var lblTier = new Label { Text = "价值档位（可选，批量时全部条目使用此档位）：", Left = 16, Top = 214, AutoSize = true, ForeColor = C_DIM };
                var cbTier = new ComboBox { Left = 16, Top = 236, Width = 200, BackColor = C_BG, ForeColor = C_TEXT, DropDownStyle = ComboBoxStyle.DropDownList };
                cbTier.Items.Add("未标价");
                foreach (var t in Tiers) cbTier.Items.Add(t);
                cbTier.SelectedIndex = 0;
                var lbl = new Label { Text = "名称（可留空 · 不填则自动按「武器-模式」生成，单条粘贴时可自定义）：", Left = 16, Top = 270, AutoSize = true, ForeColor = C_DIM };
                var tbName = new TextBox { Left = 16, Top = 292, Width = 590, BackColor = C_BG, ForeColor = C_TEXT };
                var ok = new Button { Text = "智能识别并添加", DialogResult = DialogResult.OK, Left = 356, Top = 340, Width = 140, Height = 32 };
                var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, Left = 506, Top = 340, Width = 80, Height = 32 };
                d.Controls.AddRange(new Control[] { tip, tb, lblTier, cbTier, lbl, tbName, ok, cancel });
                d.AcceptButton = ok; d.CancelButton = cancel;
                if (d.ShowDialog(this) != DialogResult.OK) return;
                string tier = cbTier.SelectedItem != null && cbTier.SelectedItem.ToString() == "未标价" ? "" : (cbTier.SelectedItem != null ? cbTier.SelectedItem.ToString() : "");

                var lines = tb.Text.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                int added = 0, dup = 0, bad = 0;
                string firstCat = null;
                foreach (var raw in lines)
                {
                    string line = raw.Trim();
                    if (line.Length == 0) continue;
                    GunCode c = ParseLine(line, tbName.Text.Trim(), lines.Length == 1);
                    if (c == null) { bad++; continue; }
                    // 关键：Code 保存完整原始串（含武器名/模式/码），复制后可直接进游戏导入
                    c.Code = line;
                    c.Tier = tier;
                    if (codes.Any(x => x.Code.Equals(c.Code, StringComparison.OrdinalIgnoreCase))) { dup++; continue; }
                    if (!categories.Contains(c.Category)) categories.Add(c.Category);
                    codes.Add(c); added++;
                    if (firstCat == null) firstCat = c.Category;
                }
                if (added > 0)
                {
                    if (firstCat != null) activeCat = firstCat;
                    selCode = -1;
                    SaveData(); FilterList(); Invalidate();
                }
                MessageBox.Show(this,
                    added > 0
                        ? "已添加 " + added + " 条（自动分类）" + (dup > 0 ? " · 跳过重复 " + dup + " 条" : "") + (bad > 0 ? " · 无法识别 " + bad + " 条" : "")
                        : "没有添加任何条目" + (dup > 0 ? "（全部与已有枪码重复）" : bad > 0 ? "（无法识别，格式应为：武器名-模式-枪码）" : ""),
                    added > 0 ? "成功" : "提示",
                    MessageBoxButtons.OK, added > 0 ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            }
        }

        // ===== 数据操作 =====
        private void NewCategory()
        {
            string s = Prompt("新建分类", "分类名称：");
            if (string.IsNullOrEmpty(s)) return;
            if (!categories.Contains(s)) categories.Add(s);
            activeCat = s; SaveData(); FilterList();
        }

        private void AddCode()
        {
            var c = new GunCode { Category = activeCat };
            if (!EditDialog(c, false)) return;
            codes.Add(c); selCode = codes.Count - 1; SaveData(); FilterList();
        }

        private void EditCode()
        {
            if (selCode < 0 || selCode >= codes.Count) return;
            if (!EditDialog(codes[selCode], true)) return;
            SaveData(); FilterList();
        }

        private bool EditDialog(GunCode c, bool editing)
        {
            using (var d = new Form())
            {
                d.Text = editing ? "编辑改枪码" : "新增改枪码";
                d.FormBorderStyle = FormBorderStyle.FixedDialog;
                d.StartPosition = FormStartPosition.CenterParent;
                d.Size = new Size(560, 460);
                d.BackColor = C_PANEL; d.ForeColor = C_TEXT;
                d.MinimizeBox = false; d.MaximizeBox = false;
                int x = 110;
                var tbName = new TextBox { Text = c.Name, Left = x, Top = 18, Width = 410, BackColor = C_BG, ForeColor = C_TEXT };
                var cbCat = new ComboBox { Left = x, Top = 52, Width = 200, BackColor = C_BG, ForeColor = C_TEXT, DropDownStyle = ComboBoxStyle.DropDownList };
                foreach (var cat in categories) cbCat.Items.Add(cat);
                cbCat.SelectedItem = c.Category;
                var tbCode = new TextBox { Text = c.Code, Left = x, Top = 86, Width = 410, Height = 110, Multiline = true, ScrollBars = ScrollBars.Vertical, BackColor = C_BG, ForeColor = C_GREEN, Font = new Font("Consolas", 10F) };
                var tbNote = new TextBox { Text = c.Note, Left = x, Top = 210, Width = 410, Height = 56, Multiline = true, BackColor = C_BG, ForeColor = C_TEXT };
                var tbTags = new TextBox { Text = c.Tags, Left = x, Top = 280, Width = 410, BackColor = C_BG, ForeColor = C_TEXT };
                var cbTier = new ComboBox { Left = x, Top = 314, Width = 200, BackColor = C_BG, ForeColor = C_TEXT, DropDownStyle = ComboBoxStyle.DropDownList };
                cbTier.Items.Add("未标价");
                foreach (var t in Tiers) cbTier.Items.Add(t);
                cbTier.SelectedItem = string.IsNullOrEmpty(c.Tier) ? "未标价" : c.Tier;
                if (cbTier.SelectedItem == null) cbTier.SelectedIndex = 0;
                d.Controls.Add(new Label { Text = "名称：", Left = 20, Top = 21, AutoSize = true });
                d.Controls.Add(new Label { Text = "分类：", Left = 20, Top = 55, AutoSize = true });
                d.Controls.Add(new Label { Text = "改枪码：", Left = 20, Top = 89, AutoSize = true });
                d.Controls.Add(new Label { Text = "备注：", Left = 20, Top = 213, AutoSize = true });
                d.Controls.Add(new Label { Text = "标签：", Left = 20, Top = 283, AutoSize = true });
                d.Controls.Add(new Label { Text = "价值档位：", Left = 20, Top = 317, AutoSize = true });
                d.Controls.Add(tbName); d.Controls.Add(cbCat); d.Controls.Add(tbCode); d.Controls.Add(tbNote); d.Controls.Add(tbTags); d.Controls.Add(cbTier);
                var ok = new Button { Text = "确定", DialogResult = DialogResult.OK, Left = 180, Top = 356, Width = 90 };
                var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, Left = 290, Top = 356, Width = 90 };
                d.Controls.Add(ok); d.Controls.Add(cancel);
                d.AcceptButton = ok; d.CancelButton = cancel;
                if (d.ShowDialog(this) != DialogResult.OK) return false;
                c.Name = tbName.Text.Trim();
                c.Category = cbCat.SelectedItem != null ? cbCat.SelectedItem.ToString() : activeCat;
                c.Code = tbCode.Text.Trim();
                c.Note = tbNote.Text.Trim();
                c.Tags = tbTags.Text.Trim();
                c.Tier = cbTier.SelectedItem != null && cbTier.SelectedItem.ToString() != "未标价" ? cbTier.SelectedItem.ToString() : "";
                if (string.IsNullOrEmpty(c.Name)) return false;
                if (!categories.Contains(c.Category)) { categories.Add(c.Category); activeCat = c.Category; }
                return true;
            }
        }

        private void DeleteCode()
        {
            if (selCode < 0 || selCode >= codes.Count) return;
            if (MessageBox.Show("删除「" + codes[selCode].Name + "」？", "确认", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            codes.RemoveAt(selCode); selCode = -1; SaveData(); FilterList();
        }

        private void CopyCode(GunCode c)
        {
            if (c == null) return;
            try { Clipboard.SetText(c.Code); tray.ShowBalloonTip(2000, "已复制", c.Name + " 的改枪码已复制到剪贴板", ToolTipIcon.Info); }
            catch (Exception ex) { MessageBox.Show("复制失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }

        private void ImportData()
        {
            using (var ofd = new OpenFileDialog { Filter = "JSON 文件|*.json", Title = "导入改枪码" })
            {
                if (ofd.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    var json = File.ReadAllText(ofd.FileName);
                    var obj = new JavaScriptSerializer().Deserialize<Dictionary<string, List<Dictionary<string, string>>>>(json) ?? new Dictionary<string, List<Dictionary<string, string>>>();
                    int n = 0;
                    foreach (var kv in obj)
                    {
                        string cat = kv.Key;
                        if (!categories.Contains(cat)) categories.Add(cat);
                        foreach (var item in kv.Value)
                        {
                            codes.Add(new GunCode {
                                Category = cat,
                                Name = item.ContainsKey("name") ? item["name"] : "未命名",
                                Code = item.ContainsKey("code") ? item["code"] : "",
                                Note = item.ContainsKey("note") ? item["note"] : "",
                                Tags = item.ContainsKey("tags") ? item["tags"] : "",
                                Tier = item.ContainsKey("tier") ? item["tier"] : ""
                            });
                            n++;
                        }
                    }
                    SaveData(); FilterList();
                    MessageBox.Show($"导入完成，共 {n} 条改枪码", "成功", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                catch (Exception ex) { MessageBox.Show("导入失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            }
        }

        private void ExportData()
        {
            using (var sfd = new SaveFileDialog { Filter = "JSON 文件|*.json", FileName = "三角洲改枪码.json", Title = "导出改枪码" })
            {
                if (sfd.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    var exportObj = new Dictionary<string, List<Dictionary<string, string>>>();
                    foreach (var cat in categories)
                    {
                        var list = codes.Where(c => c.Category == cat).ToList();
                        if (list.Count == 0) continue;
                        exportObj[cat] = list.Select(c => new Dictionary<string, string> {
                            { "name", c.Name }, { "code", c.Code }, { "note", c.Note }, { "tags", c.Tags }, { "tier", c.Tier }
                        }).ToList();
                    }
                    var json = new JavaScriptSerializer().Serialize(exportObj);
                    File.WriteAllText(sfd.FileName, json, System.Text.Encoding.UTF8);
                    MessageBox.Show("导出完成", "成功", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                catch (Exception ex) { MessageBox.Show("导出失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            }
        }

        private string Prompt(string title, string label)
        {
            using (var d = new Form())
            {
                d.Text = title; d.FormBorderStyle = FormBorderStyle.FixedDialog;
                d.StartPosition = FormStartPosition.CenterParent; d.Size = new Size(340, 130);
                d.BackColor = C_PANEL; d.ForeColor = C_TEXT;
                var tb = new TextBox { Left = 16, Top = 42, Width = 290, BackColor = C_BG, ForeColor = C_TEXT };
                d.Controls.Add(new Label { Text = label, Left = 16, Top = 16, AutoSize = true });
                d.Controls.Add(tb);
                var ok = new Button { Text = "确定", DialogResult = DialogResult.OK, Left = 140, Top = 78, Width = 80 };
                var cancel = new Button { Text = "取消", DialogResult = DialogResult.Cancel, Left = 230, Top = 78, Width = 80 };
                d.Controls.Add(ok); d.Controls.Add(cancel);
                d.AcceptButton = ok; d.CancelButton = cancel;
                return d.ShowDialog(this) == DialogResult.OK ? tb.Text.Trim() : "";
            }
        }

        private void SaveData()
        {
            try
            {
                if (!Directory.Exists(DataDir)) Directory.CreateDirectory(DataDir);
                var saveObj = new Dictionary<string, object> { { "categories", categories }, { "codes", codes } };
                var json = new JavaScriptSerializer().Serialize(saveObj);
                File.WriteAllText(DataFile, json, System.Text.Encoding.UTF8);
            }
            catch (Exception ex) { MessageBox.Show("保存失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }

        // ===== 云端同步（GitHub 私有 Gist）=====
        private string BuildCloudJson()
        {
            var obj = new Dictionary<string, object> {
                { "categories", categories },
                { "codes", codes },
                { "updatedAt", DateTimeOffset.UtcNow.ToUnixTimeSeconds() },
                { "app", "GeekHub-GunCode" }
            };
            return new JavaScriptSerializer().Serialize(obj);
        }

        private void OpenCloudSync()
        {
            using (var dlg = new CloudForm(DataDir))
            {
                dlg.UploadPayload = BuildCloudJson();
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(dlg.Downloaded))
                    MergeCloud(dlg.Downloaded);
            }
        }

        private void MergeCloud(string json)
        {
            try
            {
                var ser = new JavaScriptSerializer();
                var obj = ser.Deserialize<Dictionary<string, object>>(json);
                if (obj == null) { MessageBox.Show("云端数据格式异常", "云端同步"); return; }

                var remoteCodes = new List<GunCode>();
                if (obj.ContainsKey("codes"))
                    remoteCodes = ser.Deserialize<List<GunCode>>(ser.Serialize(obj["codes"])) ?? new List<GunCode>();

                if (obj.ContainsKey("categories"))
                {
                    var rc = ser.Deserialize<List<string>>(ser.Serialize(obj["categories"])) ?? new List<string>();
                    foreach (var c in rc) if (!string.IsNullOrEmpty(c) && !categories.Contains(c)) categories.Add(c);
                }

                // 按枪码去重合并：本地已有的不覆盖，云端独有的加进来
                var exist = new HashSet<string>();
                foreach (var c in codes) if (!string.IsNullOrEmpty(c.Code)) exist.Add(c.Code.Trim());

                int added = 0;
                foreach (var rc in remoteCodes)
                {
                    if (rc == null || string.IsNullOrEmpty(rc.Code)) continue;
                    string key = rc.Code.Trim();
                    if (exist.Contains(key)) continue;
                    if (string.IsNullOrEmpty(rc.Category)) rc.Category = "其他";
                    if (!categories.Contains(rc.Category)) categories.Add(rc.Category);
                    codes.Add(rc);
                    exist.Add(key);
                    added++;
                }

                if (added > 0)
                {
                    selCode = -1;
                    SaveData(); FilterList(); Invalidate();
                }
                MessageBox.Show(added > 0 ? ("已从云端合并 " + added + " 条新改枪码，本地共 " + codes.Count + " 条")
                                          : "云端没有新的改枪码（本地已全部包含）",
                    "云端同步", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show("合并失败：" + ex.Message, "云端同步", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void LoadData()
        {
            try
            {
                if (!File.Exists(DataFile)) return;
                var json = File.ReadAllText(DataFile);
                var ser = new JavaScriptSerializer();
                var obj = ser.Deserialize<Dictionary<string, object>>(json);
                if (obj.ContainsKey("categories"))
                {
                    categories = ser.Deserialize<List<string>>(ser.Serialize(obj["categories"]));
                    if (categories == null || categories.Count == 0) categories = new List<string> { "其他" };
                }
                if (obj.ContainsKey("codes"))
                    codes = ser.Deserialize<List<GunCode>>(ser.Serialize(obj["codes"])) ?? new List<GunCode>();
                foreach (var c in codes) if (c.Tier == null) c.Tier = "";
                if (!categories.Contains(activeCat)) activeCat = categories[0];
            }
            catch { }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); tray.ShowBalloonTip(2000, "改枪码库", "已最小化到托盘", ToolTipIcon.Info); }
            base.OnFormClosing(e);
        }
    }
}
