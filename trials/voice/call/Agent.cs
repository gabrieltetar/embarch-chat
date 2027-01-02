using System.Diagnostics;
using System.Text;
using System.Text.Json;

sealed class Agent : IDisposable
{
    readonly Process process;
    readonly object gate = new();
    int active;
    int expected;

    public event Action<int, string>? Text;
    public event Action<int>? Done;

    public Agent(string folder)
    {
        var start = new ProcessStartInfo("wsl.exe")
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = Encoding.UTF8,
        };
        string[] arguments = ["--cd", folder, "--exec", "bash", "-l", "./agent.sh"];
        foreach (var argument in arguments) start.ArgumentList.Add(argument);
        process = Process.Start(start)!;
        process.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) Screen.Note("claude: " + e.Data); };
        process.BeginErrorReadLine();
        new Thread(Read) { IsBackground = true }.Start();
    }

    public int Ask(string text)
    {
        lock (gate)
        {
            Write(new { type = "user", message = new { role = "user", content = text } });
            return ++expected;
        }
    }

    public void Interrupt()
    {
        lock (gate)
        {
            if (active < expected)
                Write(new { type = "control_request", request_id = Guid.NewGuid().ToString(), request = new { subtype = "interrupt" } });
        }
    }

    void Write(object message)
    {
        process.StandardInput.WriteLine(JsonSerializer.Serialize(message));
        process.StandardInput.Flush();
    }

    void Read()
    {
        while (process.StandardOutput.ReadLine() is { } line)
        {
            using var json = JsonDocument.Parse(line);
            var root = json.RootElement;
            var type = root.GetProperty("type").GetString();
            if (type == "stream_event")
            {
                var step = root.GetProperty("event");
                if (step.TryGetProperty("delta", out var delta) && delta.TryGetProperty("text", out var text))
                    Text?.Invoke(active + 1, text.GetString()!);
            }
            else if (type == "result")
            {
                if (root.TryGetProperty("is_error", out var failed) && failed.GetBoolean()) Screen.Note("model: " + line);
                int finished;
                lock (gate) finished = ++active;
                Done?.Invoke(finished);
            }
        }
        Screen.Note("the model process ended");
    }

    public void Dispose()
    {
        process.StandardInput.Close();
        if (!process.WaitForExit(3000)) process.Kill(true);
    }
}
