using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace GunCodeTool
{
    // ===== 云端同步：GitHub 私有 Gist（免费、免服务器、换设备可用） =====
    public static class GistCloud
    {
        private static readonly HttpClient http = CreateClient();
        private static HttpClient CreateClient()
        {
            var c = new HttpClient();
            c.DefaultRequestHeaders.Add("User-Agent", "GeekHub-GunCode");
            c.Timeout = TimeSpan.FromSeconds(30);
            return c;
        }
        private static string StatusHint(int code)
        {
            if (code == 401) return "Token 无效或已过期，请重新生成";
            if (code == 403) return "Token 权限不足：创建时请勾选 gist 权限";
            if (code == 404) return "云端备份不存在（可能被删除）";
            return "HTTP " + code;
        }
        // 读 Gist 内容
        public static async Task<string> ReadAsync(string token, string gistId)
        {
            using (var req = new HttpRequestMessage(HttpMethod.Get, "https://api.github.com/gists/" + gistId))
            {
                req.Headers.Add("Authorization", "token " + token);
                using (var resp = await http.SendAsync(req).ConfigureAwait(false))
                {
                    var txt = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    if (!resp.IsSuccessStatusCode) throw new Exception(StatusHint((int)resp.StatusCode));
                    return txt;
                }
            }
        }
        // 写 Gist（gistId 为空则新建，返回新 id）
        public static async Task<string> WriteAsync(string token, string gistId, string content)
        {
            var payload = new Dictionary<string, object>
            {
                { "description", "GeekHub 改枪码云备份" },
                { "public", false },
                { "files", new Dictionary<string, object> {
                    { "guncode.json", new Dictionary<string, object> { { "content", content } } }
                } }
            };
            var body = new JavaScriptSerializer().Serialize(payload);
            var url = string.IsNullOrEmpty(gistId) ? "https://api.github.com/gists" : "https://api.github.com/gists/" + gistId;
            // .NET Framework 的 HttpMethod 没有 Patch 常量，需要手动构造
            var method = string.IsNullOrEmpty(gistId) ? HttpMethod.Post : new HttpMethod("PATCH");
            using (var req = new HttpRequestMessage(method, url))
            {
                req.Headers.Add("Authorization", "token " + token);
                req.Content = new StringContent(body, Encoding.UTF8, "application/json");
                using (var resp = await http.SendAsync(req).ConfigureAwait(false))
                {
                    var txt = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    if (!resp.IsSuccessStatusCode) throw new Exception(StatusHint((int)resp.StatusCode));
                    try
                    {
                        var obj = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(txt);
                        if (obj != null && obj.ContainsKey("id")) return obj["id"] as string;
                    }
                    catch (Exception) { }
                    return gistId;
                }
            }
        }
        // 从 Gist JSON 响应里取出 guncode.json 的 content
        public static string ExtractFileContent(string gistJson)
        {
            var obj = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(gistJson);
            if (obj == null || !obj.ContainsKey("files")) return null;
            var files = obj["files"] as Dictionary<string, object>;
            if (files == null) return null;
            foreach (var kv in files)
            {
                var f = kv.Value as Dictionary<string, object>;
                if (f != null && f.ContainsKey("content")) return f["content"] as string;
            }
            return null;
        }
        // 列出一个用户所有 gist（用于没记 id 时自动找回）
        public static async Task<List<string[]>> ListAsync(string token)
        {
            var result = new List<string[]>();
            using (var req = new HttpRequestMessage(HttpMethod.Get, "https://api.github.com/gists?per_page=100"))
            {
                req.Headers.Add("Authorization", "token " + token);
                using (var resp = await http.SendAsync(req).ConfigureAwait(false))
                {
                    var txt = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
                    if (!resp.IsSuccessStatusCode) throw new Exception(StatusHint((int)resp.StatusCode));
                    var arr = new JavaScriptSerializer().Deserialize<List<Dictionary<string, object>>>(txt);
                    if (arr == null) return result;
                    foreach (var g in arr)
                    {
                        var files = g.ContainsKey("files") ? g["files"] as Dictionary<string, object> : null;
                        if (files != null && files.ContainsKey("guncode.json"))
                            result.Add(new[] { g["id"] as string, g.ContainsKey("updated_at") ? Convert.ToString(g["updated_at"]) : "" });
                    }
                }
            }
            return result;
        }
    }

    // ===== 云端同步对话框（浅色风）=====
    public class CloudForm : Form
    {
        private readonly string dataDir;
        private readonly string tokenFile;
        private readonly string idFile;
        private TextBox txtToken;
        private Label lblStatus;
        private Button btnUpload, btnPull, btnClose;
        private Timer pulse;
        private int dot;

        public string UploadPayload;      // 由主界面提供：要上传的 JSON
        public string Downloaded;         // 拉取到的 JSON（拉取成功时赋值）

        public CloudForm(string dataDir)
        {
            this.dataDir = dataDir;
            tokenFile = Path.Combine(dataDir, "cloud-token.txt");
            idFile = Path.Combine(dataDir, "cloud-id.txt");

            Text = "云端同步";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MaximizeBox = false; MinimizeBox = false;
            ClientSize = new Size(460, 300);
            BackColor = Color.FromArgb(244, 246, 250);
            Font = new Font("Microsoft YaHei UI", 9.5F);

            // 标题
            var lblTitle = new Label
            {
                Text = "云端同步",
                Font = new Font("Microsoft YaHei UI", 14F, FontStyle.Bold),
                ForeColor = Color.FromArgb(30, 41, 59),
                Location = new Point(22, 18),
                AutoSize = true
            };
            Controls.Add(lblTitle);

            var lblSub = new Label
            {
                Text = "用 GitHub 私有 Gist 备份，换设备填同一个 Token 即可拉取",
                Font = new Font("Microsoft YaHei UI", 9F),
                ForeColor = Color.FromArgb(100, 116, 139),
                Location = new Point(24, 52),
                AutoSize = true
            };
            Controls.Add(lblSub);

            // 白卡片（圆角自绘，与主界面风格一致）
            var card = new Panel
            {
                Location = new Point(18, 82),
                Size = new Size(424, 140),
                BackColor = Color.FromArgb(244, 246, 250)
            };
            card.Paint += (s, e) =>
            {
                e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                var r = new Rectangle(0, 0, card.Width - 1, card.Height - 1);
                using (var path = RoundPath(r, 10))
                {
                    using (var b = new SolidBrush(Color.White)) e.Graphics.FillPath(b, path);
                    using (var p = new Pen(Color.FromArgb(228, 233, 241), 1)) e.Graphics.DrawPath(p, path);
                }
            };
            Controls.Add(card);

            var lblToken = new Label
            {
                Text = "GitHub Token",
                ForeColor = Color.FromArgb(71, 85, 105),
                Location = new Point(14, 14),
                AutoSize = true
            };
            card.Controls.Add(lblToken);

            txtToken = new TextBox
            {
                Location = new Point(14, 36),
                Size = new Size(396, 26),
                UseSystemPasswordChar = true,
                BorderStyle = BorderStyle.FixedSingle,
                Text = ReadAll(tokenFile)
            };
            card.Controls.Add(txtToken);

            var lblTip = new Label
            {
                Text = "GitHub → Settings → Developer settings → Tokens，创建时勾选 gist 权限",
                Font = new Font("Microsoft YaHei UI", 8F),
                ForeColor = Color.FromArgb(148, 163, 184),
                Location = new Point(14, 70),
                Size = new Size(400, 20)
            };
            card.Controls.Add(lblTip);

            btnUpload = MakeBtn("上传到云端", Color.FromArgb(37, 99, 235), Color.White);
            btnUpload.Location = new Point(14, 100);
            btnUpload.Click += async (s, e) => await DoUpload();
            card.Controls.Add(btnUpload);

            btnPull = MakeBtn("从云端拉取", Color.White, Color.FromArgb(37, 99, 235));
            btnPull.Location = new Point(140, 100);
            btnPull.FlatAppearance.BorderColor = Color.FromArgb(37, 99, 235);
            btnPull.Click += async (s, e) => await DoPull();
            card.Controls.Add(btnPull);

            // 状态
            lblStatus = new Label
            {
                Text = "就绪",
                ForeColor = Color.FromArgb(100, 116, 139),
                Location = new Point(22, 236),
                Size = new Size(300, 22)
            };
            Controls.Add(lblStatus);

            btnClose = MakeBtn("关闭", Color.FromArgb(243, 246, 251), Color.FromArgb(71, 85, 105));
            btnClose.Location = new Point(348, 232);
            btnClose.Size = new Size(94, 32);
            btnClose.Click += (s, e) => Close();
            Controls.Add(btnClose);

            pulse = new Timer { Interval = 400 };
            pulse.Tick += (s, e) => { dot = (dot + 1) % 4; };
        }

        private static System.Drawing.Drawing2D.GraphicsPath RoundPath(Rectangle r, int rad)
        {
            var p = new System.Drawing.Drawing2D.GraphicsPath();
            int d = Math.Max(1, Math.Min(rad * 2, Math.Min(r.Width, r.Height)));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d - 1, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d - 1, r.Bottom - d - 1, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d - 1, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        private Button MakeBtn(string text, Color back, Color fore)
        {
            var b = new Button
            {
                Text = text,
                Size = new Size(116, 32),
                FlatStyle = FlatStyle.Flat,
                BackColor = back,
                ForeColor = fore,
                Font = new Font("Microsoft YaHei UI", 9F),
                Cursor = Cursors.Hand
            };
            b.FlatAppearance.BorderSize = 1;
            b.FlatAppearance.BorderColor = back == Color.White ? Color.FromArgb(228, 233, 241) : back;
            return b;
        }

        private static string ReadAll(string path)
        {
            try { return File.Exists(path) ? File.ReadAllText(path).Trim() : ""; } catch (Exception) { return ""; }
        }
        private void WriteAll(string path, string text)
        {
            try
            {
                if (!Directory.Exists(dataDir)) Directory.CreateDirectory(dataDir);
                File.WriteAllText(path, text ?? "", Encoding.UTF8);
            }
            catch (Exception) { }
        }

        private string Token() { return (txtToken.Text ?? "").Trim(); }

        private bool CheckToken()
        {
            if (Token().Length >= 20) return true;
            SetStatus("请先填入 GitHub Token", true);
            txtToken.Focus();
            return false;
        }

        private void SetStatus(string msg, bool error = false)
        {
            lblStatus.Text = msg;
            lblStatus.ForeColor = error ? Color.FromArgb(220, 38, 38) : Color.FromArgb(5, 150, 105);
        }

        private void Busy(bool on, string what = "")
        {
            btnUpload.Enabled = !on;
            btnPull.Enabled = !on;
            txtToken.Enabled = !on;
            if (on) { pulse.Start(); SetStatus(what); }
            else pulse.Stop();
        }

        private async Task DoUpload()
        {
            if (!CheckToken()) return;
            if (string.IsNullOrEmpty(UploadPayload)) { SetStatus("没有可上传的数据", true); return; }
            WriteAll(tokenFile, Token());
            Busy(true, "正在上传到云端…");
            try
            {
                var id = ReadAll(idFile);
                string newId = await Task.Run(() => GistCloud.WriteAsync(Token(), id, UploadPayload)).ConfigureAwait(true);
                if (!string.IsNullOrEmpty(newId)) WriteAll(idFile, newId);
                SetStatus("上传成功（" + DateTime.Now.ToString("HH:mm:ss") + "）");
            }
            catch (Exception ex) { SetStatus("上传失败：" + ex.Message, true); }
            finally { Busy(false); }
        }

        private async Task DoPull()
        {
            if (!CheckToken()) return;
            WriteAll(tokenFile, Token());
            Busy(true, "正在从云端拉取…");
            try
            {
                string id = ReadAll(idFile);
                // 没记 id 时，自动在用户所有 gist 里找改枪码备份
                if (string.IsNullOrEmpty(id))
                {
                    var list = await Task.Run(() => GistCloud.ListAsync(Token())).ConfigureAwait(true);
                    if (list.Count == 0) { SetStatus("云端还没有改枪码备份，先点「上传到云端」", true); return; }
                    id = list[0][0];
                    WriteAll(idFile, id);
                }
                var gistJson = await Task.Run(() => GistCloud.ReadAsync(Token(), id)).ConfigureAwait(true);
                var content = GistCloud.ExtractFileContent(gistJson);
                if (string.IsNullOrEmpty(content)) { SetStatus("云端备份为空", true); return; }
                Downloaded = content;
                DialogResult = DialogResult.OK;
                SetStatus("拉取成功");
                Close();
            }
            catch (Exception ex) { SetStatus("拉取失败：" + ex.Message, true); }
            finally { Busy(false); }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && pulse != null) { pulse.Stop(); pulse.Dispose(); }
            base.Dispose(disposing);
        }
    }
}
