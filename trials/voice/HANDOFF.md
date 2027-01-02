# Prompt for the next session

Paste everything below the line into a new Claude Code session opened in this clone.

---

Continue EMB-714, the hands-free voice call for brainstorming in `embarch-chat`. You are on a new PC and the earlier chat is not available. Read `trials/voice/README.md` first, then EMB-714 and its comments if the desk is connected here. Without the desk, the README and this prompt are enough for the live test.

**Goal of this session:** get the prototype in `trials/voice` running on this PC, take me through its first live test, and bring me to a choice between plan A and plan B.

- **Plan A:** I take turns without a key and can interrupt the agent by talking, on speakers.
- **Plan B:** the microphone is ignored while the agent speaks, and a key cuts it off. Only if plan A proves too much work, and the choice is mine.

**Already decided, do not reopen:** it ends up inside VS Code, with no browser page. Speech is processed locally on the Windows side, and only text goes to the model. Sonnet is the model. It knows a short overview of the suite, refreshed when a session starts, plus read-only lookups in the docs and Linear, and no code reading. A brainstorm is its own kind of work item with no Linear issue at the start. It ends on a summary I approve, which becomes an issue or a scoping doc. A call is capped at 30 minutes, and transcripts stay on the machine for 30 days.

**Do this:**

1. Check what the README's setup section needs: Windows x64, the .NET 10 SDK, disk space, WSL, and `claude` signed in there. The clone must be on the Windows side. Give me the exact install lines for anything missing and wait.
2. Run `setup.ps1`, then the `--say` check. Report the time to first sound.
3. Give me the live test steps from the README and wait for me to run it. I have to do it: it needs my voice, this PC's speakers and its microphone.
4. Read the window's text I paste back. Look for the agent interrupting itself, cutting in during my pauses, missing my interruptions, and slow first sound. Separate what the text shows from what you infer.
5. Fix what the test shows and have me test again. If echo cancellation fails, compare with `--no-echo-cancel` before changing it.
6. When the result is clear, recommend plan A or plan B with the evidence, and wait for my choice.

**What is unproven:** the microphone, the speakers, echo cancellation and interruption by voice have never run. `call/EchoCancelledMic.cs` only compiles; its Windows interface definitions were written from memory, so suspect them first if the microphone fails.

**Rules:**

- Work on this branch. Commit and push as you go, and do not land on `main` until I ask.
- This repo is public: never commit a voice recording, a transcript of me, or a client's name.
- No comments in code.
- Do not start the VS Code extension before I have chosen the plan.
