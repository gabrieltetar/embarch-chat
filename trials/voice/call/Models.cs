using SherpaOnnx;

sealed class Models
{
    const string Kroko = "sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06";
    const string Parakeet = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8";
    const string Piper = "vits-piper-en_US-lessac-medium";
    const int Threads = 4;
    const float TermScore = 1.5f;

    public readonly VoiceActivityDetector Detector;
    public readonly OnlineRecognizer Live;
    public readonly OfflineRecognizer Final;
    public readonly OfflineTts Voice;

    public Models(string root)
    {
        string At(params string[] parts) => Path.Combine([root, .. parts]);

        var vad = new VadModelConfig { SampleRate = Turns.SampleRate };
        vad.SileroVad.Model = At("silero_vad.onnx");
        vad.SileroVad.MinSilenceDuration = Turns.DetectorSilenceSeconds;
        vad.SileroVad.MinSpeechDuration = 0.1f;
        vad.SileroVad.MaxSpeechDuration = 120f;
        Detector = new VoiceActivityDetector(vad, 180f);
        Screen.Note("loaded Detector");

        var live = new OnlineRecognizerConfig();
        live.FeatConfig.SampleRate = Turns.SampleRate;
        live.ModelConfig.Transducer.Encoder = At(Kroko, "encoder.onnx");
        live.ModelConfig.Transducer.Decoder = At(Kroko, "decoder.onnx");
        live.ModelConfig.Transducer.Joiner = At(Kroko, "joiner.onnx");
        live.ModelConfig.Tokens = At(Kroko, "tokens.txt");
        live.ModelConfig.NumThreads = 2;
        Live = new OnlineRecognizer(live);
        Screen.Note("loaded Live");

        var final = new OfflineRecognizerConfig();
        final.FeatConfig.SampleRate = Turns.SampleRate;
        final.ModelConfig.Transducer.Encoder = At(Parakeet, "encoder.int8.onnx");
        final.ModelConfig.Transducer.Decoder = At(Parakeet, "decoder.int8.onnx");
        final.ModelConfig.Transducer.Joiner = At(Parakeet, "joiner.int8.onnx");
        final.ModelConfig.Tokens = At(Parakeet, "tokens.txt");
        final.ModelConfig.ModelType = "nemo_transducer";
        final.ModelConfig.ModelingUnit = "bpe";
        final.ModelConfig.BpeVocab = At(Parakeet, "bpe.vocab");
        final.ModelConfig.NumThreads = Threads;
        final.DecodingMethod = "modified_beam_search";
        final.HotwordsFile = At("call", "terms.txt");
        final.HotwordsScore = TermScore;
        Final = new OfflineRecognizer(final);
        Screen.Note("loaded Final");

        var tts = new OfflineTtsConfig();
        tts.Model.Vits.Model = At(Piper, "en_US-lessac-medium.onnx");
        tts.Model.Vits.Tokens = At(Piper, "tokens.txt");
        tts.Model.Vits.Lexicon = At("call", "lexicon.txt");
        tts.Model.NumThreads = Threads;
        Voice = new OfflineTts(tts);
        Screen.Note("loaded Voice");
    }

    public string Transcribe(float[] samples)
    {
        using var stream = Final.CreateStream();
        stream.AcceptWaveform(Turns.SampleRate, samples);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Final.Decode(stream);
        Screen.Note($"{(double)samples.Length / Turns.SampleRate:F1} s transcribed in {clock.Elapsed.TotalSeconds:F1} s");
        return stream.Result.Text.Trim();
    }

    public float[] Speak(string sentence)
    {
        var audio = Voice.Generate(sentence, 1.0f, 0);
        try { return audio.Samples; }
        finally { audio.Dispose(); }
    }
}
