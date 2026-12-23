// The command line on Windows. A shell does not wait for a windowed program, so at a prompt the
// app's output comes after the next prompt and its exit code is lost; Electron also prints an empty
// line first. This console program runs the app as Node, waits, and returns its exit code.
using System;
using System.Diagnostics;
using System.IO;

static class Launcher {
  static int Main() {
    // It lives in resources\bin of the installed app.
    var resources = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    // Everything after our own name goes on exactly as typed: nothing is re-quoted or read by a shell.
    var line = Environment.CommandLine;
    var end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOfAny(new[] { ' ', '\t' });
    var rest = end > 0 ? line.Substring(end) : "";
    var start = new ProcessStartInfo(
      Path.Combine(resources, "..", "@APP@.exe"),
      "\"" + Path.Combine(resources, "app.asar", "out", "main", "index.js") + "\" " + rest);
    start.UseShellExecute = false;
    start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
    using (var app = Process.Start(start)) {
      app.WaitForExit();
      return app.ExitCode;
    }
  }
}
