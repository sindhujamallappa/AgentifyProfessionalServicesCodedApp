# video-add-agent

A Python LangGraph agent that processes **video walkthroughs** into Agent Design Documents (ADDs) and writes them back into the senior's Agentify Coded App. Lives inside this repo as a sibling to the TypeScript app.

The TS app (this repo's `src/`) handles BRD/PDF/transcript inputs in-browser. **Video inputs are handled here** — the browser-side `add` stage skips them, and a Python daemon picks them up from the `AgentifyStage` entity and runs this agent against them.

## Why a separate Python project?

- **Whisper** (local audio transcription), **ffmpeg** (frame extraction), and **imagehash** (perceptual-hash dedup) all rely on the Python ecosystem. Porting them to TypeScript would be a multi-week rewrite for no functional gain.
- Browser SPAs can't run Python directly, so a small daemon ([scripts/poll_daemon.py](scripts/poll_daemon.py)) bridges between the senior's TS UI and this agent.
- All data stays inside UiPath: bucket reads/writes, Data Fabric entity updates, and LLM calls all go to the same UiPath cloud the senior's app uses.

## Pipeline (11 LangGraph nodes)

```
validate_artifact
      ↓
transcribe_raw                    ← local Whisper
      ├──────────────────────────────┐
      ▼                              ▼
filter_transcript          screenshot_pipeline   ← ffmpeg dump + pHash gate
      │                              │              + cluster + dedup + bucket upload
      └────────────┬─────────────────┘
                   ▼
              align_steps  ◄────────┐
                   ▼                 │ (gaps & retries left)
            coverage_check ──────────┘
                   ▼
          generate_sections  ◄──────┐
                   ▼                 │ (validation_errors & retries left)
           validate_output ──────────┘
                   ▼
           persist_output            ← content.json + content.md + stage update
                   ▼
                  END

Any node setting state.error → handle_error → END
```

All LLM calls go through **UiPath AI Fabric LLM Gateway** (Claude Opus 4.7 by default). No direct OpenAI/Anthropic API keys.

## How the senior's TS app dispatches video jobs

When a user uploads a video via the upload form:

1. The senior's TS app creates `AgentifyProject` (`inputType='video'`), `AgentifyArtifact` (`kind='video'`), and `AgentifyStage` (`kind='add'`, `status='running'`) rows in Data Fabric.
2. `firstStageKickoff` ([src/uipath/dataAdapter.ts](../../src/uipath/dataAdapter.ts)) detects `inputType='video'` and **skips** the in-browser `runStage` call. The stage row is left at `status='running'`.
3. The Python daemon ([scripts/poll_daemon.py](scripts/poll_daemon.py)) polls `AgentifyStage` every 10s. When it sees a `running` ADD row whose project's artifact has `mimeType` starting with `video/`, it loads the active ADD template (mirroring senior's `loadActiveTemplate('add')`) and calls `run_video_agent(input_dict)`.
4. The agent processes (Whisper → filter → screenshots → LLM → validate), writes `content.json` + `content.md` to the bucket, uploads 16 screenshots to `/projects/{projectId}/raw/image-{N}/screenshot-{NN}.jpg`, and updates the row to `status='awaiting_approval'`.
5. The senior's review screen polls the row, sees `awaiting_approval`, and renders content from the bucket.

## Setup (first-time only)

```sh
cd agents/video-add-agent
python -m venv .venv
.venv/Scripts/pip install -e .
cp .env.example .env
# edit .env: set UIPATH_URL and UIPATH_ACCESS_TOKEN to match the senior's tenant
```

`ffmpeg` must be on PATH. On Windows: `winget install Gyan.FFmpeg` or download from https://ffmpeg.org and add to PATH.

## Running the daemon

```sh
cd agents/video-add-agent
.venv/Scripts/python.exe scripts/poll_daemon.py
```

Leave the terminal open. The daemon stays alive until `Ctrl+C`. See [scripts/poll_daemon.md](scripts/poll_daemon.md) for env vars, single-instance constraint, log lines, and troubleshooting.

## One-shot manual run (for development)

```sh
.venv/Scripts/python.exe scripts/setup_run.py     # uploads a local test video + writes a fixture
.venv/Scripts/python.exe scripts/run_local.py     # runs the agent against the live tenant
.venv/Scripts/python.exe scripts/run_local_dry.py # runs the agent end-to-end with bucket + entities mocked
```

## Tests

```sh
.venv/Scripts/pytest.exe tests/ -q
```

66 tests covering every node, routing function, template parsing, and stitching logic.

## Trust boundary

| Data | Stays in | Transits through user's machine? |
|---|---|---|
| Video bytes | UiPath bucket | yes — briefly, while ffmpeg + Whisper run |
| Audio extracted from video | local temp file → deleted | yes — briefly |
| Transcript, frames, screenshots, ADD content | UiPath bucket | no — generated locally then uploaded |
| LLM calls | UiPath AI Fabric Gateway | no — never to OpenAI/Anthropic directly |
| Entity updates | UiPath Data Fabric | no |

Future direction: deploy this agent inside UiPath's runtime (`langgraph.json` + `plugin_manifest.json` are already shaped for it). That eliminates the local-machine transit of audio/video. Out of scope for this PR.
