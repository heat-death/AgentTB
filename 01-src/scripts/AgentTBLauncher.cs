using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("AgentTB")]
[assembly: AssemblyProduct("AgentTB")]

internal static class AgentTBLauncher
{
    private static string Quote(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in value)
        {
            if (ch == '\\') { slashes++; continue; }
            if (ch == '"') {
                result.Append('\\', slashes * 2 + 1).Append('"');
                slashes = 0;
                continue;
            }
            result.Append('\\', slashes).Append(ch);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    private static string LibraryPath(string root, string[] args)
    {
        for (var i = 0; i < args.Length; ++i) {
            if (args[i] == "--data" && i + 1 < args.Length) return FullPath(root, args[i + 1]);
            if (args[i].StartsWith("--data=", StringComparison.Ordinal)) return FullPath(root, args[i].Substring(7));
        }
        var configured = Environment.GetEnvironmentVariable("AGENTTB_LIBRARY");
        return FullPath(root, String.IsNullOrEmpty(configured) ? "Library" : configured);
    }

    private static string FullPath(string root, string value)
    {
        return Path.GetFullPath(Path.IsPathRooted(value) ? value : Path.Combine(root, value));
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr attributes,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint capacity, uint flags);

    internal static string CanonicalDirectory(string path)
    {
        path = Path.GetFullPath(path);
        // Open the directory through the link, following Windows junctions and symbolic links.
        using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) return path;
            var result = new StringBuilder(32768);
            var written = GetFinalPathNameByHandle(handle, result, (uint)result.Capacity, 0);
            if (written == 0 || written >= result.Capacity) return path;
            var final = result.ToString();
            if (final.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + final.Substring(8);
            return final.StartsWith(@"\\?\", StringComparison.Ordinal) ? final.Substring(4) : final;
        }
    }

    [STAThread]
    public static int Main(string[] args)
    {
        var root = AppDomain.CurrentDomain.BaseDirectory;
        var node = Path.Combine(root, "runtime", "node.exe");
        var entry = Path.Combine(root, "dist", "server.mjs");
        try {
            if (!File.Exists(node) || !File.Exists(entry)) throw new FileNotFoundException("请完整解压 AgentTB 目录。");
            var headless = args.Contains("--no-browser");
            var browser = args.Contains("--browser");
            var arguments = new List<string>(args.Where(value => value != "--browser"));
            if (!headless && !browser) arguments.Add("--no-browser");
            var command = Quote(entry) + " " + String.Join(" ", arguments.Select(Quote));
            var options = new ProcessStartInfo(node, command) {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true
            };
            using (var child = Process.Start(options)) {
                if (child == null) throw new InvalidOperationException("无法启动本地服务。");
                if (headless || browser) {
                    if (child.WaitForExit(900) && child.ExitCode != 0) throw new InvalidOperationException("本地服务启动失败。请查看 Library 中的启动日志。");
                } else {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    Application.Run(new AgentTBWindow(LibraryPath(root, arguments.ToArray()), child));
                }
            }
            return 0;
        } catch (Exception error) {
            if (!args.Contains("--no-browser")) MessageBox.Show(error.Message, "AgentTB", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

internal sealed class AgentTBWindow : Form
{
    private readonly string library;
    private readonly Process child;
    private readonly Panel loading;
    private readonly Label message;
    private readonly Button openBrowser;
    private readonly WebView2 view;
    private Uri address;

    public AgentTBWindow(string libraryPath, Process service)
    {
        library = libraryPath;
        child = service;
        Text = "AgentTB";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1320, 900);
        MinimumSize = new Size(610, 480);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(248, 249, 250);
        view = new WebView2 { Dock = DockStyle.Fill, Visible = false };
        loading = new Panel { Dock = DockStyle.Fill, Padding = new Padding(28) };
        message = new Label { Dock = DockStyle.Top, Height = 68, Text = "正在连接本地工具库…", Font = new Font("Microsoft YaHei UI", 11) };
        openBrowser = new Button { Dock = DockStyle.Top, Height = 38, Text = "在浏览器打开", Visible = false };
        openBrowser.Click += (sender, eventArgs) => OpenExternal(address);
        loading.Controls.Add(openBrowser);
        loading.Controls.Add(message);
        Controls.Add(view);
        Controls.Add(loading);
        Shown += async (sender, eventArgs) => await Connect();
    }

    private async Task Connect()
    {
        try {
            address = await FindService();
            if (IsDisposed) return;
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(AgentTBLauncher.CanonicalDirectory(library), ".desktop-ui"));
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            core.WebMessageReceived += (sender, args) => {
                Uri source;
                if (!Uri.TryCreate(args.Source, UriKind.Absolute, out source) || source.Scheme != address.Scheme || source.Authority != address.Authority) return;
                string message;
                try { message = args.TryGetWebMessageAsString(); } catch { return; }
                if (message != "agenttb.choose-document-folder") return;
                using (var picker = new FolderBrowserDialog()) {
                    picker.Description = "选择要导入或链接的文档库";
                    picker.ShowNewFolderButton = false;
                    if (picker.ShowDialog(this) == DialogResult.OK) {
                        var json = new JavaScriptSerializer().Serialize(new { action = "agenttb.document-folder", path = picker.SelectedPath });
                        core.PostWebMessageAsJson(json);
                    }
                }
            };
            core.NavigationStarting += (sender, args) => {
                Uri target;
                if (!Uri.TryCreate(args.Uri, UriKind.Absolute, out target) ||
                    target.Scheme != address.Scheme || target.Authority != address.Authority) {
                    args.Cancel = true;
                    if (args.IsUserInitiated) OpenExternal(target);
                }
            };
            core.NewWindowRequested += (sender, args) => {
                args.Handled = true;
                Uri target;
                if (args.IsUserInitiated && Uri.TryCreate(args.Uri, UriKind.Absolute, out target)) OpenExternal(target);
            };
            core.DocumentTitleChanged += (sender, args) => {
                if (core.DocumentTitle.StartsWith("AgentTB", StringComparison.Ordinal)) Text = core.DocumentTitle;
            };
            core.NavigationCompleted += (sender, args) => {
                if (args.IsSuccess) {
                    loading.Visible = false;
                    view.Visible = true;
                } else {
                    ShowProblem("本地工作台页面加载失败。");
                }
            };
            core.Navigate(address.AbsoluteUri);
        } catch (Exception error) {
            if (!IsDisposed) ShowProblem(error.Message);
        }
    }

    private void ShowProblem(string detail)
    {
        view.Visible = false;
        loading.Visible = true;
        message.Text = "桌面工作台未能加载。\r\n" + detail;
        openBrowser.Visible = address != null;
    }

    private async Task<Uri> FindService()
    {
        for (var attempt = 0; attempt < 52; attempt++) {
            var ready = await Task.Run(() => Probe());
            if (ready != null) return ready;
            if (IsDisposed) throw new OperationCanceledException();
            if (child.HasExited && child.ExitCode != 0) break;
            await Task.Delay(150);
        }
        throw new InvalidOperationException("本地服务未就绪。请查看 Library 中的启动日志。");
    }

    private Uri Probe()
    {
        try {
            var parse = new JavaScriptSerializer();
            var state = parse.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(library, ".runtime.json")));
            Uri url;
            if (!Uri.TryCreate(Convert.ToString(state["url"]), UriKind.Absolute, out url) ||
                url.Scheme != "http" || url.Host != "127.0.0.1" || url.IsDefaultPort || url.AbsolutePath != "/" ||
                !String.IsNullOrEmpty(url.UserInfo) || !String.IsNullOrEmpty(url.Query) || !String.IsNullOrEmpty(url.Fragment)) return null;
            var request = (HttpWebRequest)WebRequest.Create(new Uri(url, "/api/health"));
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.Timeout = 600;
            request.ReadWriteTimeout = 600;
            request.Headers["Authorization"] = "Bearer " + Convert.ToString(state["key"]);
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream())) {
                var health = parse.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                return response.StatusCode == HttpStatusCode.OK &&
                    String.Equals(AgentTBLauncher.CanonicalDirectory(Convert.ToString(health["library"])),
                        AgentTBLauncher.CanonicalDirectory(library), StringComparison.OrdinalIgnoreCase) ? url : null;
            }
        } catch { return null; }
    }

    private static void OpenExternal(Uri target)
    {
        if (target == null || (target.Scheme != "https" && target.Scheme != "http") || !String.IsNullOrEmpty(target.UserInfo)) return;
        try { Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true }); } catch {}
    }
}
