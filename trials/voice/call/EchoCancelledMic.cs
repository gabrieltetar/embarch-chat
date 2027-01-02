using System.Runtime.InteropServices;

[ComImport, Guid("59eff8b9-938c-4a26-82f2-95cb84cdc837"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMediaBuffer
{
    [PreserveSig] int SetLength(int length);
    [PreserveSig] int GetMaxLength(out int max);
    [PreserveSig] int GetBufferAndLength(IntPtr buffer, IntPtr length);
}

[StructLayout(LayoutKind.Sequential)]
struct OutputDataBuffer
{
    [MarshalAs(UnmanagedType.Interface)] public IMediaBuffer Buffer;
    public uint Status;
    public long Timestamp;
    public long Duration;
}

[StructLayout(LayoutKind.Sequential)]
struct MediaType
{
    public Guid Major;
    public Guid Sub;
    public int FixedSizeSamples;
    public int TemporalCompression;
    public int SampleSize;
    public Guid FormatType;
    public IntPtr Unknown;
    public int FormatSize;
    public IntPtr Format;
}

[StructLayout(LayoutKind.Sequential, Pack = 2)]
struct WaveFormatEx
{
    public short Tag;
    public short Channels;
    public int SamplesPerSec;
    public int BytesPerSec;
    public short BlockAlign;
    public short BitsPerSample;
    public short ExtraSize;
}

[ComImport, Guid("d8ad0f58-5494-4102-97c5-ec798e59bcf4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMediaObject
{
    void GetStreamCount(out int inputs, out int outputs);
    void GetInputStreamInfo(int index, out int flags);
    void GetOutputStreamInfo(int index, out int flags);
    void GetInputType(int index, int typeIndex, IntPtr type);
    void GetOutputType(int index, int typeIndex, IntPtr type);
    void SetInputType(int index, IntPtr type, int flags);
    void SetOutputType(int index, ref MediaType type, int flags);
    void GetInputCurrentType(int index, IntPtr type);
    void GetOutputCurrentType(int index, IntPtr type);
    void GetInputSizeInfo(int index, out int size, out int lookahead, out int alignment);
    void GetOutputSizeInfo(int index, out int size, out int alignment);
    void GetInputMaxLatency(int index, out long latency);
    void SetInputMaxLatency(int index, long latency);
    void Flush();
    void Discontinuity(int index);
    void AllocateStreamingResources();
    void FreeStreamingResources();
    void GetInputStatus(int index, out int flags);
    void ProcessInput(int index, IMediaBuffer buffer, int flags, long timestamp, long duration);
    [PreserveSig] int ProcessOutput(int flags, int count, ref OutputDataBuffer buffer, out int status);
    void Lock(int locked);
}

[StructLayout(LayoutKind.Sequential, Pack = 4)]
struct PropertyKey
{
    public Guid Format;
    public int Id;
}

[StructLayout(LayoutKind.Explicit, Size = 24)]
struct PropVariant
{
    [FieldOffset(0)] public ushort Type;
    [FieldOffset(8)] public int Int;
    [FieldOffset(8)] public short Bool;
}

[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore
{
    void GetCount(out int count);
    void GetAt(int index, out PropertyKey key);
    void GetValue(ref PropertyKey key, out PropVariant value);
    void SetValue(ref PropertyKey key, ref PropVariant value);
    void Commit();
}

sealed class NativeMediaBuffer(int capacity) : IMediaBuffer, IDisposable
{
    readonly IntPtr memory = Marshal.AllocHGlobal(capacity);
    public int Length { get; private set; }

    public int SetLength(int length)
    {
        Length = length;
        return 0;
    }

    public int GetMaxLength(out int max)
    {
        max = capacity;
        return 0;
    }

    public int GetBufferAndLength(IntPtr buffer, IntPtr length)
    {
        if (buffer != IntPtr.Zero) Marshal.WriteIntPtr(buffer, memory);
        if (length != IntPtr.Zero) Marshal.WriteInt32(length, Length);
        return 0;
    }

    public float[] TakeSamples()
    {
        var pcm = new short[Length / sizeof(short)];
        Marshal.Copy(memory, pcm, 0, pcm.Length);
        Length = 0;
        return Array.ConvertAll(pcm, s => s / 32768f);
    }

    public void Dispose() => Marshal.FreeHGlobal(memory);
}

sealed class EchoCancelledMic
{
    static readonly Guid VoiceCaptureClass = new("745057c7-f353-4f2d-a7ee-58434477730e");
    static readonly Guid VoiceCaptureProperties = new("6f52c567-0360-4bd2-9617-ccbf1421c939");
    static readonly Guid MajorTypeAudio = new("73647561-0000-0010-8000-00aa00389b71");
    static readonly Guid SubTypePcm = new("00000001-0000-0010-8000-00aa00389b71");
    static readonly Guid FormatWaveEx = new("05589f81-c356-11ce-bf01-00aa0055595a");
    const int SystemModeProperty = 2;
    const int SourceModeProperty = 3;
    const int SingleChannelWithEchoCancellation = 0;
    const int SingleChannelWithoutEchoCancellation = 5;
    const ushort VariantInt = 3;
    const ushort VariantBool = 11;
    const uint MoreDataAvailable = 0x01000000;
    const int PollMilliseconds = 10;
    const int BufferBytes = Turns.SampleRate * sizeof(short);

    public static void Run(bool cancelEcho, Action<float[]> onSamples, CancellationToken stop)
    {
        var mic = Activator.CreateInstance(Type.GetTypeFromCLSID(VoiceCaptureClass, true)!)!;
        var properties = (IPropertyStore)mic;
        var mode = cancelEcho ? SingleChannelWithEchoCancellation : SingleChannelWithoutEchoCancellation;
        Set(properties, SystemModeProperty, new PropVariant { Type = VariantInt, Int = mode });
        Set(properties, SourceModeProperty, new PropVariant { Type = VariantBool, Bool = -1 });

        var media = (IMediaObject)mic;
        SetPcmOutput(media);
        media.AllocateStreamingResources();
        using var buffer = new NativeMediaBuffer(BufferBytes);
        while (!stop.IsCancellationRequested)
        {
            OutputDataBuffer output;
            do
            {
                output = new OutputDataBuffer { Buffer = buffer };
                var result = media.ProcessOutput(0, 1, ref output, out _);
                if (result < 0) Marshal.ThrowExceptionForHR(result);
                if (buffer.Length > 0) onSamples(buffer.TakeSamples());
            } while ((output.Status & MoreDataAvailable) != 0);
            Thread.Sleep(PollMilliseconds);
        }
        media.FreeStreamingResources();
    }

    static void Set(IPropertyStore store, int id, PropVariant value)
    {
        var key = new PropertyKey { Format = VoiceCaptureProperties, Id = id };
        store.SetValue(ref key, ref value);
    }

    static void SetPcmOutput(IMediaObject media)
    {
        var format = new WaveFormatEx
        {
            Tag = 1,
            Channels = 1,
            SamplesPerSec = Turns.SampleRate,
            BytesPerSec = Turns.SampleRate * sizeof(short),
            BlockAlign = sizeof(short),
            BitsPerSample = 8 * sizeof(short),
        };
        var size = Marshal.SizeOf<WaveFormatEx>();
        var pointer = Marshal.AllocCoTaskMem(size);
        try
        {
            Marshal.StructureToPtr(format, pointer, false);
            var type = new MediaType
            {
                Major = MajorTypeAudio,
                Sub = SubTypePcm,
                FixedSizeSamples = 1,
                SampleSize = sizeof(short),
                FormatType = FormatWaveEx,
                FormatSize = size,
                Format = pointer,
            };
            media.SetOutputType(0, ref type, 0);
        }
        finally
        {
            Marshal.FreeCoTaskMem(pointer);
        }
    }
}
