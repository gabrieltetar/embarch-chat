using System.Diagnostics;
using System.Text.RegularExpressions;
using SherpaOnnx;

sealed class Turns(Models models, Func<bool> agentIsSpeaking, Action interrupt, Action<string, double> onTurn)
{
    public const int SampleRate = 16000;
    public const float DetectorSilenceSeconds = 0.25f;
    const int Window = 512;
    const float PrerollSeconds = 0.5f;
    const float EarlyTranscriptSeconds = 0.45f;
    const float FinishedSentenceSeconds = 0.8f;
    const float UnclearSeconds = 1.4f;
    const float TrailingWordSeconds = 2.5f;
    const float ThinkingSeconds = 5f;
    const float InterruptSeconds = 0.3f;
    const float InterruptWithoutWordsSeconds = 0.9f;

    static readonly Regex Thinking = new(
        @"(let me (think|see)|give me a (second|minute|moment)|hold on|wait|one (second|moment)|for a second|hmm+|\bum+|\buh+)\W*$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);
    static readonly Regex Trailing = new(
        @"\b(and|so|but|or|because|the|a|an|to|of|for|with|in|on|my|is|are|that|like|if|when|then|maybe|i|we|it)\W*$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    readonly List<float> pending = [];
    readonly List<float> segment = [];
    readonly Queue<float> preroll = new();
    OnlineStream live = models.Live.CreateStream();
    Task<string> transcript = Task.FromResult("");
    bool segmentHasSpeech;
    string partial = "";
    float speechSeconds;
    float silenceSeconds;
    bool inTurn;

    public void Accept(float[] samples)
    {
        pending.AddRange(samples);
        while (pending.Count >= Window)
        {
            Step(pending.GetRange(0, Window).ToArray());
            pending.RemoveRange(0, Window);
        }
    }

    void Step(float[] window)
    {
        const float seconds = (float)Window / SampleRate;
        models.Detector.AcceptWaveform(window);
        while (!models.Detector.IsEmpty()) models.Detector.Pop();
        var speech = models.Detector.IsSpeechDetected();

        if (!inTurn)
        {
            foreach (var sample in window) preroll.Enqueue(sample);
            while (preroll.Count > PrerollSeconds * SampleRate) preroll.Dequeue();
            if (!speech) return;
            inTurn = true;
            segment.AddRange(preroll);
            Follow([.. preroll]);
            preroll.Clear();
        }
        else
        {
            segment.AddRange(window);
            Follow(window);
        }

        if (speech)
        {
            segmentHasSpeech = true;
            silenceSeconds = 0;
            speechSeconds += seconds;
            if (agentIsSpeaking() && IsRealInterruption()) interrupt();
            return;
        }

        if (silenceSeconds == 0) silenceSeconds = DetectorSilenceSeconds;
        silenceSeconds += seconds;
        if (agentIsSpeaking())
        {
            if (silenceSeconds > FinishedSentenceSeconds) Reset();
            return;
        }
        if (segmentHasSpeech && silenceSeconds >= EarlyTranscriptSeconds) TranscribeSegment();
        if (silenceSeconds >= SilenceNeeded()) Finish();
    }

    void TranscribeSegment()
    {
        var samples = segment.ToArray();
        segment.Clear();
        segmentHasSpeech = false;
        transcript = transcript.ContinueWith(before => $"{before.Result} {models.Transcribe(samples)}".Trim());
    }

    bool IsRealInterruption() =>
        (speechSeconds >= InterruptSeconds && partial.Length > 0) || speechSeconds >= InterruptWithoutWordsSeconds;

    void Follow(float[] samples)
    {
        live.AcceptWaveform(SampleRate, samples);
        while (models.Live.IsReady(live)) models.Live.Decode(live);
        var text = models.Live.GetResult(live).Text.Trim();
        if (text == partial) return;
        partial = text;
        Screen.Live(partial);
    }

    float SilenceNeeded()
    {
        var text = transcript.IsCompletedSuccessfully && transcript.Result.Length > 0 ? transcript.Result : partial;
        if (Thinking.IsMatch(text) || Thinking.IsMatch(partial)) return ThinkingSeconds;
        if (Trailing.IsMatch(text)) return TrailingWordSeconds;
        return text.EndsWith('.') || text.EndsWith('?') || text.EndsWith('!') ? FinishedSentenceSeconds : UnclearSeconds;
    }

    void Finish()
    {
        var clock = Stopwatch.StartNew();
        var text = transcript.Result;
        var waited = silenceSeconds + clock.Elapsed.TotalSeconds;
        Reset();
        if (text.Any(char.IsLetter)) onTurn(text, waited);
    }

    void Reset()
    {
        segment.Clear();
        segmentHasSpeech = false;
        transcript = Task.FromResult("");
        partial = "";
        speechSeconds = silenceSeconds = 0;
        inTurn = false;
        live.Dispose();
        live = models.Live.CreateStream();
    }
}
