using System.Collections.Concurrent;
using NAudio.Wave;

sealed class Speaker : ISampleProvider, IDisposable
{
    readonly record struct Piece(string Sentence, float[] Samples);

    readonly ConcurrentQueue<Piece> queue = new();
    readonly List<string> heard = [];
    readonly object gate = new();
    readonly WaveOutEvent? output;
    readonly int rate;
    Piece? current;
    int position;
    DateTime lastSound = DateTime.MinValue;

    public WaveFormat WaveFormat { get; }
    public bool IsSpeaking => current is not null || !queue.IsEmpty || DateTime.UtcNow - lastSound < TimeSpan.FromMilliseconds(250);

    public Speaker(int sampleRate, bool silent)
    {
        rate = sampleRate;
        WaveFormat = WaveFormat.CreateIeeeFloatWaveFormat(sampleRate, 1);
        if (silent) return;
        output = new WaveOutEvent { DesiredLatency = 120 };
        output.Init(this);
        output.Play();
    }

    public void Say(string sentence, float[] samples)
    {
        if (output is null) Screen.Note($"would speak {(double)samples.Length / rate:F1} s");
        else queue.Enqueue(new Piece(sentence, samples));
    }

    public string Stop()
    {
        lock (gate)
        {
            queue.Clear();
            current = null;
            lastSound = DateTime.MinValue;
            var text = string.Join(' ', heard);
            heard.Clear();
            return text;
        }
    }

    public void StartReply()
    {
        lock (gate) heard.Clear();
    }

    public int Read(float[] buffer, int offset, int count)
    {
        lock (gate)
        {
            var written = 0;
            while (written < count)
            {
                if (current is null)
                {
                    if (!queue.TryDequeue(out var next)) break;
                    current = next;
                    position = 0;
                    heard.Add(next.Sentence);
                }
                var samples = current.Value.Samples;
                var take = Math.Min(count - written, samples.Length - position);
                Array.Copy(samples, position, buffer, offset + written, take);
                written += take;
                position += take;
                if (position == samples.Length) current = null;
                lastSound = DateTime.UtcNow;
            }
            Array.Clear(buffer, offset + written, count - written);
            return count;
        }
    }

    public void Dispose() => output?.Dispose();
}
