static class Screen
{
    static readonly object Gate = new();
    static int liveLength;

    public static void Live(string text)
    {
        if (Console.IsOutputRedirected) return;
        lock (Gate)
        {
            var width = Math.Max(20, Console.WindowWidth - 8);
            var shown = text.Length > width ? text[^width..] : text;
            Console.Write("\r  ... " + shown.PadRight(liveLength));
            liveLength = shown.Length;
        }
    }

    public static void Line(string who, string text, ConsoleColor color)
    {
        lock (Gate)
        {
            if (!Console.IsOutputRedirected) Console.Write("\r" + new string(' ', liveLength + 6) + "\r");
            liveLength = 0;
            Console.ForegroundColor = color;
            Console.WriteLine($"{DateTime.Now:HH:mm:ss.f} {who}: {text}");
            Console.ResetColor();
        }
    }

    public static void Note(string text) => Line("  ", text, ConsoleColor.DarkGray);
}
