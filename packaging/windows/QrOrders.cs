// QrOrders.exe — помощната програма на местния вариант (реш. 24). Без външни библиотеки:
// строи се с компилатора на .NET Framework, който е част от всеки Windows 10/11.
//   (без параметри)          отваря „Помощник“ в браузъра
//   reset                    нова парола за собственика (иска администратор)
//   service                  услугата „QR Orders“: държи сървъра пуснат и компютъра буден
//   printers                 списък на инсталираните принтери
//   print <име> <файл>       праща суровите байтове на бележката към принтер на Windows
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing.Printing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("QR поръчки")]
[assembly: AssemblyProduct("QR поръчки")]

static class Paths
{
    public static readonly string App = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
    public static readonly string Data = Environment.GetEnvironmentVariable("QR_DATA_DIR")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "QR Orders");
    public static string PortFile { get { return Path.Combine(Data, "public", "port.txt"); } }
    public static string Config { get { return Path.Combine(Data, "config.json"); } }
}

static class Program
{
    public const string ServiceName = "QrOrders";
    const string Title = "QR поръчки";

    [STAThread]
    static int Main(string[] args)
    {
        string cmd = args.Length > 0 ? args[0].ToLowerInvariant() : "open";
        try
        {
            switch (cmd)
            {
                case "service": ServiceBase.Run(new QrService()); return 0;
                case "printers":
                    using (var o = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                        foreach (string p in PrinterSettings.InstalledPrinters) o.WriteLine(p);
                    return 0;
                case "print": return args.Length == 3 ? RawPrinter.Send(args[1], File.ReadAllBytes(args[2])) : 1;
                case "reset": return Reset();
                default: return Open();
            }
        }
        catch (Exception e)
        {
            if (cmd == "open" || cmd == "reset") MessageBox.Show(e.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            else Console.Error.WriteLine(e);
            return 1;
        }
    }

    static string BaseUrl()
    {
        string port = File.Exists(Paths.PortFile) ? File.ReadAllText(Paths.PortFile).Trim() : "";
        return port == "" ? null : port == "80" ? "http://localhost" : "http://localhost:" + port;
    }

    static bool Healthy(string url)
    {
        try
        {
            var r = (HttpWebRequest)WebRequest.Create(url + "/api/health");
            r.Timeout = 2000; r.Proxy = null;
            using (var a = (HttpWebResponse)r.GetResponse()) return a.StatusCode == HttpStatusCode.OK;
        }
        catch (WebException) { return false; }
    }

    // Чака сървъра (първото пускане прави базата и може да отнеме минута) с малък прозорец.
    static string WaitForServer(int seconds)
    {
        string url = BaseUrl();
        if (url != null && Healthy(url)) return url;
        Application.EnableVisualStyles();
        string found = null;
        using (var f = new Form { Text = Title, Width = 420, Height = 150, StartPosition = FormStartPosition.CenterScreen,
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, TopMost = true })
        {
            f.Controls.Add(new Label { Text = "Системата се стартира. Първия път може да отнеме до минута…", Left = 20, Top = 18, Width = 370, Height = 36 });
            f.Controls.Add(new ProgressBar { Style = ProgressBarStyle.Marquee, Left = 20, Top = 62, Width = 365, Height = 18 });
            DateTime end = DateTime.Now.AddSeconds(seconds);
            var t = new System.Windows.Forms.Timer { Interval = 700 };
            t.Tick += delegate
            {
                string u = BaseUrl();
                if (u != null && Healthy(u)) { found = u; f.Close(); }
                else if (DateTime.Now > end) f.Close();
            };
            t.Start();
            f.ShowDialog();
        }
        return found;
    }

    static int Open()
    {
        string url = WaitForServer(120);
        if (url == null)
        {
            MessageBox.Show("Сървърът не отговаря.\n\n1. Рестартирайте компютъра и опитайте пак.\n" +
                "2. Ако не помогне, пуснете инсталатора отново и изберете „Поправи“ (Repair).\n\nДневникът е в:\n" +
                Path.Combine(Paths.Data, "logs"), Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
        // През explorer браузърът се отваря с правата на потребителя, дори ако инсталаторът е бил с администраторски.
        Process.Start("explorer.exe", "\"" + url + "/helper\"");
        return 0;
    }

    static bool IsAdmin() { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }

    static int Reset()
    {
        if (!IsAdmin())
        {
            try { Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "reset") { Verb = "runas", UseShellExecute = true }); return 0; }
            catch (Win32Exception) { return 1; } // отказано
        }
        if (MessageBox.Show("Да направя ли нова парола за собственика? Старата спира да важи.", Title,
            MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return 0;
        string url = WaitForServer(60);
        if (url == null) throw new Exception("Сървърът не отговаря.");
        string token = Regex.Match(File.ReadAllText(Paths.Config), "\"adminToken\"\\s*:\\s*\"([^\"]+)\"").Groups[1].Value;
        var r = (HttpWebRequest)WebRequest.Create(url + "/api/helper/reset-owner");
        r.Method = "POST"; r.Proxy = null; r.ContentType = "application/json";
        r.Headers["Origin"] = url; r.Headers["X-Admin-Token"] = token;
        byte[] body = Encoding.UTF8.GetBytes("{}");
        r.ContentLength = body.Length;
        using (var s = r.GetRequestStream()) s.Write(body, 0, body.Length);
        string json;
        try { using (var a = r.GetResponse()) using (var sr = new StreamReader(a.GetResponseStream(), Encoding.UTF8)) json = sr.ReadToEnd(); }
        catch (WebException) { throw new Exception("Паролата не беше сменена. Първо направете първоначалната настройка."); }
        string email = Regex.Match(json, "\"email\":\"([^\"]+)\"").Groups[1].Value, pass = Regex.Match(json, "\"password\":\"([^\"]+)\"").Groups[1].Value;
        try { Clipboard.SetText(pass); } catch (ExternalException) { }
        MessageBox.Show("Имейл: " + email + "\nНова парола: " + pass + "\n\nПаролата е копирана. Влезте с нея и я сменете.", Title,
            MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }
}

/// Държи node.exe server.mjs пуснат: спре ли неочаквано, пуска го пак. Спирането е меко — затваря му входа.
class QrService : ServiceBase
{
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    const uint Continuous = 0x80000000, SystemRequired = 0x1;

    readonly ManualResetEvent stop = new ManualResetEvent(false);
    Thread worker;

    public QrService() { ServiceName = Program.ServiceName; CanShutdown = true; }
    protected override void OnStart(string[] args) { worker = new Thread(Work) { IsBackground = false }; worker.Start(); }
    protected override void OnStop() { Finish(); }
    protected override void OnShutdown() { Finish(); }
    void Finish()
    {
        try { RequestAdditionalTime(60000); } catch (InvalidOperationException) { } // при изключване на Windows не е позволено
        stop.Set();
        if (worker != null) worker.Join(55000);
    }

    void Work()
    {
        // Докато услугата работи, компютърът не заспива. Настройките на Windows не се пипат.
        SetThreadExecutionState(Continuous | SystemRequired);
        int delay = 2000;
        while (!stop.WaitOne(0))
        {
            DateTime from = DateTime.Now;
            Process p = null;
            try { p = Start(); } catch (Exception e) { Log("Сървърът не може да се пусне: " + e.Message); }
            if (p != null)
            {
                using (p)
                {
                    var exited = new ManualResetEvent(false);
                    p.EnableRaisingEvents = true;
                    p.Exited += delegate { exited.Set(); };
                    if (p.HasExited) exited.Set();
                    if (WaitHandle.WaitAny(new WaitHandle[] { stop, exited }) == 0)
                    {
                        try { p.StandardInput.Close(); } catch (IOException) { } catch (InvalidOperationException) { }
                        if (!p.WaitForExit(45000)) { try { p.Kill(); } catch (InvalidOperationException) { } }
                        break;
                    }
                    Log("Сървърът спря неочаквано (код " + p.ExitCode + "). Пускам го наново.");
                }
            }
            // Ако пада веднага, чака все по-дълго (до 30 с).
            delay = (DateTime.Now - from).TotalSeconds > 60 ? 2000 : Math.Min(delay * 2, 30000);
            if (stop.WaitOne(delay)) break;
        }
        SetThreadExecutionState(Continuous);
    }

    static Process Start()
    {
        var i = new ProcessStartInfo(Path.Combine(Paths.App, "node.exe"), "\"" + Path.Combine(Paths.App, "server.mjs") + "\"")
        { UseShellExecute = false, RedirectStandardInput = true, CreateNoWindow = true, WorkingDirectory = Paths.App };
        i.EnvironmentVariables["QR_STOP_ON_STDIN"] = "1";
        i.EnvironmentVariables["QR_APP_DIR"] = Paths.App;
        i.EnvironmentVariables["QR_DATA_DIR"] = Paths.Data;
        i.EnvironmentVariables["NODE_ENV"] = "production";
        return Process.Start(i);
    }

    static void Log(string m)
    {
        try { string d = Path.Combine(Paths.Data, "logs"); Directory.CreateDirectory(d);
            File.AppendAllText(Path.Combine(d, "service.log"), DateTime.Now.ToString("s") + " " + m + Environment.NewLine, Encoding.UTF8); }
        catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
}

static class RawPrinter
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    class DocInfo { public string Name; public string Output; public string Type; }
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern int StartDocPrinter(IntPtr h, int level, [In] DocInfo d);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
    [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int written);

    /// 0 = изпратено, 2 = няма такъв принтер, 3 = грешка при печат.
    public static int Send(string printer, byte[] data)
    {
        IntPtr h;
        if (!OpenPrinter(printer, out h, IntPtr.Zero)) return 2;
        try
        {
            if (StartDocPrinter(h, 1, new DocInfo { Name = "QR поръчка", Type = "RAW" }) == 0) return 3;
            int written = 0;
            bool ok = StartPagePrinter(h) && WritePrinter(h, data, data.Length, out written) && written == data.Length;
            EndPagePrinter(h); EndDocPrinter(h);
            return ok ? 0 : 3;
        }
        finally { ClosePrinter(h); }
    }
}
