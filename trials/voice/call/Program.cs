using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using NAudio.Wave;

Console.OutputEncoding = Encoding.UTF8;
var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", ".."));
var file = Value("--file");
var typed = Value("--say");
var cancelEcho = !args.Contains("--no-echo-cancel");
var limit = TimeSpan.FromMinutes(30);

Screen.Note("loading the speech models");
var loading = Stopwatch.StartNew();
var models = new Models(root);
models.Speak("Ready.");
models.Transcribe(new float[Turns.SampleRate]);
Screen.Note($"models ready in {loading.Elapsed.TotalSeconds:F1} s");

using var agent = new Agent(Path.Combine(root, "call"));
using var speaker = new Speaker(models.Voice.SampleRate, file is not null || typed is not null);
using var stop = new CancellationTokenSource(limit);
var sentences = new BlockingCollection<(int Turn, string Text)>();
var building = new StringBuilder();
var sentenceEnd = new Regex(@"(?<=[.!?])\s+", RegexOptions.Compiled);
var turnClock = new Stopwatch();
var currentTurn = 0;
var firstSound = false;
string? cutOff = null;

agent.Text += (turn, text) =>
{
    if (turn != Volatile.Read(ref currentTurn)) return;
    building.Append(text);
    var parts = sentenceEnd.Split(building.ToString());
    for (var i = 0; i < parts.Length - 1; i++) sentences.Add((turn, parts[i]));
    building.Clear().Append(parts[^1]);
};
agent.Done += turn =>
{
    if (turn == Volatile.Read(ref currentTurn) && building.Length > 0) sentences.Add((turn, building.ToString()));
    building.Clear();
};

var talking = new Thread(() =>
{
    foreach (var (turn, text) in sentences.GetConsumingEnumerable())
    {
        if (turn != Volatile.Read(ref currentTurn)) continue;
        var samples = models.Speak(text);
        if (turn != Volatile.Read(ref currentTurn)) continue;
        speaker.Say(text, samples);
        Screen.Line("agent", text, ConsoleColor.Cyan);
        if (firstSound) continue;
        firstSound = true;
        Screen.Note($"first sound {turnClock.Elapsed.TotalSeconds:F1} s after the turn ended");
    }
}) { IsBackground = true };
talking.Start();

void Interrupt()
{
    Volatile.Write(ref currentTurn, -1);
    agent.Interrupt();
    cutOff = speaker.Stop();
    Screen.Line("  ", "you interrupted the agent", ConsoleColor.Yellow);
}

void Turn(string text, double waited)
{
    Screen.Line("you", text, ConsoleColor.Green);
    Screen.Note($"turn ended after {waited:F1} s of silence");
    turnClock.Restart();
    firstSound = false;
    speaker.StartReply();
    var message = string.IsNullOrEmpty(cutOff) ? text : $"[They cut you off while you were saying: \"{cutOff}\"] {text}";
    cutOff = null;
    Volatile.Write(ref currentTurn, -1);
    Volatile.Write(ref currentTurn, agent.Ask(message));
}

var turns = new Turns(models, () => speaker.IsSpeaking, Interrupt, Turn);

if (typed is not null)
{
    Turn(typed, 0);
    Thread.Sleep(TimeSpan.FromSeconds(6));
    Interrupt();
    Turn("What were we talking about ?", 0);
    Thread.Sleep(TimeSpan.FromSeconds(8));
    return;
}

if (file is not null)
{
    PlayFile(file);
    return;
}

Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
Screen.Line("  ", $"listening, echo cancellation {(cancelEcho ? "on" : "off")}. Ctrl+C ends the call", ConsoleColor.Yellow);
var audio = new BlockingCollection<float[]>();
var capture = new Thread(() =>
{
    try { EchoCancelledMic.Run(cancelEcho, audio.Add, stop.Token); }
    catch (Exception e) { Screen.Line("  ", "microphone failed: " + e.Message, ConsoleColor.Red); stop.Cancel(); }
});
capture.SetApartmentState(ApartmentState.MTA);
capture.Start();
try { foreach (var samples in audio.GetConsumingEnumerable(stop.Token)) turns.Accept(samples); }
catch (OperationCanceledException) { }
capture.Join();
Screen.Note("call ended");

void PlayFile(string path)
{
    using var reader = new AudioFileReader(path);
    var chunk = new float[Turns.SampleRate / 50];
    var clock = Stopwatch.StartNew();
    var played = 0L;
    var slowest = 0.0;
    while (played < reader.TotalTime.TotalSeconds * Turns.SampleRate + 8 * Turns.SampleRate)
    {
        var read = reader.Read(chunk, 0, chunk.Length);
        if (read < chunk.Length) Array.Clear(chunk, read, chunk.Length - read);
        turns.Accept((float[])chunk.Clone());
        played += chunk.Length;
        var ahead = (double)played / Turns.SampleRate - clock.Elapsed.TotalSeconds;
        slowest = Math.Min(slowest, ahead);
        if (ahead > 0) Thread.Sleep(TimeSpan.FromSeconds(ahead));
    }
    Screen.Note($"fell behind by at most {-slowest:F1} s");
}

string? Value(string name)
{
    var index = Array.IndexOf(args, name);
    return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
}
