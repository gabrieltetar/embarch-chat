# Voice call trial

**Status:** trial, 2027-01-01, for EMB-714. A throwaway Windows prototype of a hands-free brainstorm call: you talk, it answers aloud, you can talk over it. It is not part of the extension, and the `.vsix` leaves it out.

The question it answers: is plan A (turns without a key, interruption by voice on speakers, speech processed locally) good enough to build into `embarch-chat`, or does the owner fall back to plan B (microphone ignored while the agent speaks, a key to cut it off) ?

## Where it stands

Built and run without live sound. **The live test has not been done**: the microphone, the speakers, echo cancellation and interruption by voice have never run.

| Piece | Choice | Seen so far |
|---|---|---|
| Echo cancellation | Windows' own Voice Capture component, `call/EchoCancelledMic.cs` | Compiles, never run |
| Speech detection | Silero VAD in sherpa-onnx | Works on a recording |
| Live text | Kroko streaming model | 50 s of audio in 1.4 s on mains power |
| Final text | Parakeet TDT 0.6B v2, int8, with a term list | 50 s in 3.1 to 5.1 s, ordinary sentences nearly all right |
| End of turn | Silence plus the words said, `call/Turns.cs` | Waited through a 2.5 s "let me think" pause |
| Model | Sonnet through `claude -p`, kept open, `call/agent.sh` | Answers, and keeps the topic after an interrupt |
| Voice | Piper `en_US-lessac-medium` | 3.5 s of speech in 0.2 s |

Measured on an Intel Core Ultra 7 265U with no GPU, one or two runs each.

**Speed is the weak point.** Time to first sound after the turn was accepted: 3.6 and 2.8 s in one run, 1.8 and 2.7 s in a later one, where the models also loaded in 6 s instead of 23. The first run was on battery, the later one on mains power. On battery the recorded turn was accepted 2.2 s after the speaker stopped; that is not measured on mains power yet.

## Setting up another PC

Needs Windows 10 or 11 x64, the .NET 10 SDK, git, about 1.5 GB of disk, and WSL as the default distribution with `claude` installed and signed in. `call/agent.sh` uses the login in `~/.claude-personal` when that folder exists, otherwise the default one.

1. Clone on the Windows side, not inside WSL, and check out this branch.
2. From `trials\voice`, fetch the models and build:

   ```
   powershell -ExecutionPolicy Bypass -File setup.ps1
   ```

3. Check the model and voice without microphone or sound:

   ```
   call\bin\Release\net10.0-windows\win-x64\call.exe --say "What should we settle first ?"
   ```

## The next step: the live test

1. Plug in the charger and set the Windows sound output to speakers. A headset makes no echo to cancel.
2. Run `call.exe` with no arguments and wait for "listening". Loading took 6 to 23 s.
3. Talk for a minute or two. Pause mid-sentence once, and talk over the agent at least twice.
4. Ctrl+C ends the call. Keep the window's text: it holds the turns, the silence waited and the time to first sound.

What to look for: the agent interrupting itself (echo cancellation is not enough), cutting in during a pause (the limits at the top of `call/Turns.cs`), and missing an interruption. `--no-echo-cancel` gives the comparison run.

`record.ps1` shows a text with EmbArch terms and records 50 s to `voice.wav`; `call.exe --file <full path>` replays it as a call, with no sound. Recordings are ignored by git and stay on the machine.

## Already tried, do not repeat

- **Nemotron streaming** took 33 s for 50 s of audio and was no more accurate.
- **Kokoro int8** took 4.9 s to make 3.9 s of speech.
- **Silence alone as the end of a turn** cut in at the thinking pause.
- **Transcribing the whole turn again at each pause** piled up to 18 s. Each phrase is now transcribed once.
- **A term-list score of 3** fixed more names than 1.5 but dropped ordinary words. "EmbArch" comes out as "Embatch" at both, so the prompt tells Sonnet how names are misheard.
- **sherpa-onnx 2.x ignores `--vits-data-dir`** and skips words missing from its pronunciation list. `call/extra-lexicon.txt` adds them, "or" and "her" included.

## After the live test

Record the result and the owner's choice of plan A or B in `embarch-doc/embarch-chat`, as EMB-714 asks. Then build the audio half as a second VS Code extension with `"extensionKind": ["ui"]`, which runs on the Windows side of a WSL window. The project overview, the docs and Linear lookups, the approved summary and the transcripts are not in this trial.
