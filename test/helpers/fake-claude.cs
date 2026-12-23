// A stand-in for claude.exe, for scripts/start-check.js (compiled there with the csc.exe that comes with Windows): it
// tells HQ that it started, draws an input box, takes pasted text and says when it was sent. No model, no network.
// In the session's folder: starts.txt (each start), got.txt (each message), mode.txt (read, one line per start: what this
// start does): ok | hang | exit <code> | slow <seconds> | ask (the trust question) | banner (some text, then nothing) |
// theme, text (other questions; Enter ends it, as "Exit" would)
using System; using System.IO; using System.Net; using System.Text; using System.Text.RegularExpressions; using System.Threading; using System.Runtime.InteropServices;
static class FakeClaude {
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint m);
  [DllImport("kernel32.dll")] static extern bool SetConsoleOutputCP(uint c);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCP(uint c);
  static string url, auth, sid = "", box = ""; static Stream o;
  static string Arg(string[] a, string name) { int i = Array.IndexOf(a, name); return i >= 0 && i + 1 < a.Length ? a[i + 1] : null; }
  static void Out(string s) { byte[] b = Encoding.UTF8.GetBytes(s); o.Write(b, 0, b.Length); o.Flush(); }
  static void Hook(string ev, string more) {
    try {
      var q = (HttpWebRequest)WebRequest.Create(url); q.Method = "POST"; q.ContentType = "application/json"; q.Headers["Authorization"] = auth; q.Timeout = 4000; q.Proxy = null;
      byte[] b = Encoding.UTF8.GetBytes("{\"hook_event_name\":\"" + ev + "\",\"session_id\":\"" + sid + "\"" + more + "}");
      using (var s = q.GetRequestStream()) s.Write(b, 0, b.Length);
      q.GetResponse().Close();
    } catch (Exception) { }
  }
  static void Draw() {
    string rule = new string('\u2500', 80);
    Out("\x1b[2J\x1b[H\u25cf Done.\r\n\r\n" + rule + "\r\n\u276f " + box.Replace("\r", "").Replace("\n", "\r\n  ") + "\x1b" + "7\r\n" + rule + "\r\n  ? for shortcuts\x1b" + "8");
  }
  static int Main(string[] a) {
    o = Console.OpenStandardOutput();
    if (Array.IndexOf(a, "-p") >= 0) return 1; // the usage reading
    SetConsoleOutputCP(65001); SetConsoleCP(65001);
    SetConsoleMode(GetStdHandle(-10), 0x0200); SetConsoleMode(GetStdHandle(-11), 0x0005); // raw keys with escape codes, both ways
    string mode = "ok", mf = "mode.txt";
    if (File.Exists(mf)) { var l = File.ReadAllLines(mf); if (l.Length > 0) { mode = l[0].Trim(); File.WriteAllLines(mf, new ArraySegment<string>(l, 1, l.Length - 1)); } }
    int dd = Array.IndexOf(a, "--"); sid = Arg(a, "--resume") ?? Arg(a, "--session-id") ?? "";
    File.AppendAllText("starts.txt", DateTime.UtcNow.ToString("HH:mm:ss.fff") + " " + mode + " " + (Arg(a, "--resume") != null ? "resume" : "new") + " " + sid + (dd >= 0 && dd + 1 < a.Length ? " BRIEF " + a[dd + 1].Replace("\n", " ") : "") + "\n");
    string set = File.ReadAllText(Arg(a, "--settings"));
    url = Regex.Match(set, "\"url\":\\s*\"([^\"]+)\"").Groups[1].Value; auth = Regex.Match(set, "Bearer [0-9A-Za-z_.\\-]+").Value;
    if (mode.StartsWith("exit")) { Out("something went wrong\r\n"); return int.Parse(mode.Substring(5)); }
    if (mode == "hang") Thread.Sleep(Timeout.Infinite);
    if (mode == "ask") { Out("Quick safety check: Is this a project you created or one you trust?\r\n\r\n \u276f 1. Yes, I trust this folder\r\n   2. No, exit\r\n\r\n Enter to confirm\r\n"); Thread.Sleep(Timeout.Infinite); }
    if (mode == "banner") { Out("Claude Code\r\nchecking for updates\r\n"); Thread.Sleep(Timeout.Infinite); }
    if (mode == "theme") Out("Let's get started.\r\n\r\n Choose the text style that looks best\r\n\r\n \u276f 1. Dark mode\r\n   2. Light mode\r\n\r\n Enter to confirm\r\n");
    if (mode == "text") Out("Paste the code from the browser here to go on >\r\n");
    if (mode == "theme" || mode == "text") { var k = new byte[64]; var si = Console.OpenStandardInput(); for (int n; (n = si.Read(k, 0, 64)) > 0;) if (Array.IndexOf(k, (byte)13, 0, n) >= 0) return 0; return 0; }
    if (mode.StartsWith("slow")) for (int i = int.Parse(mode.Substring(5)); i > 0; i--) { Out("loading " + i + "\r\n"); Thread.Sleep(1000); }
    Hook("SessionStart", ",\"source\":\"resume\""); Draw();
    var input = Console.OpenStandardInput(); var buf = new byte[65536]; bool paste = false; string rest = "";
    for (int n; (n = input.Read(buf, 0, buf.Length)) > 0;) {
      rest += Encoding.UTF8.GetString(buf, 0, n);
      while (rest.Length > 0) {
        if (rest.StartsWith("\x1b[200~")) { paste = true; rest = rest.Substring(6); continue; }
        if (rest.StartsWith("\x1b[201~")) { paste = false; rest = rest.Substring(6); continue; }
        if (rest[0] == '\x1b') { var m = Regex.Match(rest, "^\x1b(\\[[0-9;?]*[A-Za-z~]|.)"); if (!m.Success) break; rest = rest.Substring(m.Length); continue; }
        char c = rest[0]; rest = rest.Substring(1);
        if (c == '\r' && !paste) {
          if (box == "") continue;
          File.AppendAllText("got.txt", box.Replace("\n", " ") + "\n"); box = ""; Draw();
          Hook("UserPromptSubmit", ""); Thread.Sleep(200); Hook("Stop", "");
        } else box += c == '\r' ? '\n' : c;
      }
      Draw();
    }
    return 0;
  }
}
