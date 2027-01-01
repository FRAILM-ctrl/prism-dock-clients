// Shared-server diagnostics must never change the sealed helper directory.
using System.Runtime.ExceptionServices;
using System.Text;

namespace DeepSeek.Cua.Windows;

internal sealed class NativeExceptionLog : IDisposable
{
    private readonly string? path;
    private readonly object gate = new();
    private bool writing;
    private bool disposed;

    internal NativeExceptionLog(string runtime)
    {
        var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (string.IsNullOrWhiteSpace(local) || !Path.IsPathRooted(local)) return;
        path = Path.Combine(local, "dsh-cua-windows", runtime + ".log");
        AppDomain.CurrentDomain.FirstChanceException += FirstChance;
        AppDomain.CurrentDomain.UnhandledException += Unhandled;
        Write("Startup", $"Shared server PID {Environment.ProcessId}");
    }

    private void FirstChance(object? sender, FirstChanceExceptionEventArgs args)
        => Write("FirstChanceException", args.Exception);

    private void Unhandled(object? sender, UnhandledExceptionEventArgs args)
        => Write($"UnhandledException (terminating={args.IsTerminating})", args.ExceptionObject);

    private void Write(string kind, object value)
    {
        lock (gate)
        {
            // First-chance notifications also fire for failures while formatting or writing this log.
            if (disposed || writing || path == null) return;
            writing = true;
            try
            {
                var entry = $"[{DateTimeOffset.UtcNow:O}] {kind} PID={Environment.ProcessId} Thread={Environment.CurrentManagedThreadId}{Environment.NewLine}{value.ToString()}{Environment.NewLine}";
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.AppendAllText(path, entry, Encoding.UTF8);
            }
            catch (Exception error)
            {
                try { Console.Error.WriteLine($"NATIVE_LOG: Could not append to {path}: {error}"); }
                catch (Exception diagnosticError) { _ = diagnosticError; /* Diagnostic failures must not escape an exception event handler. */ }
            }
            finally { writing = false; }
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            AppDomain.CurrentDomain.FirstChanceException -= FirstChance;
            AppDomain.CurrentDomain.UnhandledException -= Unhandled;
        }
    }
}
