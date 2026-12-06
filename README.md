# Tabchemy

Transform your tabs into interactive experiences.

Tabchemy is a Chrome side panel that uses the pages you select and the task you describe to generate an interactive workspace. Preview the excerpts before sharing them, then ask a question or create a workspace with tables, charts, and checklists tailored to the material.

## Screenshots

![Chrome side panel showing a selected tab and its source preview](docs/screenshots/tabchemy-panel.png)

![Studio launch brief sample workspace showing a progress metric and charts](docs/screenshots/tabchemy-workspace.png)

The panel screenshot uses a synthetic page served on localhost. The workspace screenshot shows the bundled fictional dataset.

![Generated Hyderabad-to-Vietnam trip planning workspace beside the Tabchemy chat and its Open workspace button](docs/screenshots/tabchemy-generated-workspace.png)

This generated workspace shows fare comparisons and source links alongside the chat that created it. The fares reflect the data shown at the time of capture.

## Features

- Select specific tabs and review the extracted text before sending it. Use source IDs to ask about one excerpt or compare several.
- Ask follow-up questions within a session, or start a new chat to clear it. Web research runs when requested, and its results can be reused in a workspace.
- Generate workspaces with sortable and filterable tables, charts with data tables, checklists, timelines, and accordions.
- Open the bundled **Studio launch brief** sample without a backend or API key.

## Architecture and implementation

```mermaid
flowchart LR
    Tabs[Selected browser tabs] --> Preview[Local extraction and preview]
    Preview --> Panel[Chrome side panel]
    Panel -->|Message and reviewed sources| API[FastAPI]
    API <-->|Bounded context| Memory[In-memory conversations]
    API --> Graph{LangGraph intent routing}
    Graph -->|Chat or analysis| Groq[Groq answer]
    Graph -->|Explicit web authorization| Search[Tavily or optional Firecrawl]
    Search -->|Research answer| Groq
    Graph -->|Workspace request without new search| Model[Gemini by default]
    Search -->|Workspace request with web authorization| Model
    Model --> Schema[Pydantic workspace validation]
    Schema -->|Validated JSON| Panel
    Groq -->|Typed answer| Panel
    Panel -->|Chrome session storage| Viewer[Bundled workspace viewer]
    Sample[Bundled sample data] --> Viewer
```

The extension extracts text only from the tabs you select for preview. It skips common navigation, hidden elements, and form controls, and strips query strings and fragments from source URLs. Opening the panel makes no backend request. Review the preview before sending because visible text can still contain private information.

Explicit actions route directly. Other requests can use a structured Groq classifier. Web research requires separate authorization and receives the user's query without the selected-tab excerpts. Conversation history is bounded and held in memory. Browser-derived turns can be reused while the same reviewed selection is active.

A model returns versioned JSON for a fixed set of workspace components. Pydantic checks the document and resolves source IDs against the references authorized for that turn. The extension renders the result with bundled DOM and SVG code. A content security policy blocks network connections from the viewer. Workspaces expire after 30 minutes in Chrome session storage and can be deleted from the viewer.

Extraction can miss content in frames, canvas, or embedded viewers. Source IDs identify the evidence available to the model. Checking whether the evidence supports each generated claim remains future work. Conversation history clears when the server restarts, and workspace edits are outside this version.

## Tech stack

Chrome Manifest V3, JavaScript and CSS, Python, FastAPI, Pydantic, and LangGraph. Groq handles chat and routing. Tavily provides web research, with optional Firecrawl support. The generation adapters support Gemini, Groq, and OpenAI.

## Local setup

From the repository root on Windows with Python 3.14, prepare the unpacked extension.

```powershell
python -B .\scripts\prepare_extension.py
```

At `chrome://extensions/`, enable **Developer mode**, choose **Load unpacked**, and select `.extension-dev`. Open Tabchemy and choose **Open sample** to try the viewer. Rerun the packaging script and reload the extension after changing browser files.

For live requests, install the backend dependencies and create the local environment file.

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r .\server\requirements.txt
if (-not (Test-Path .\server\.env)) { Copy-Item .\server\.env.example .\server\.env }
notepad .\server\.env
```

Set `GROQ_API_KEY` and `TAVILY_API_KEY` in the ignored `server/.env`. Add `GEMINI_API_KEY` for default workspace generation. Set `DASHBOARD_PROVIDER` or `DASHBOARD_MODEL` to override the defaults. [Groq keys](https://console.groq.com/keys) · [Tavily dashboard](https://app.tavily.com/) · [Google AI Studio keys](https://aistudio.google.com/api-keys)

```powershell
& .\.venv\Scripts\python.exe -B -m uvicorn server.main:app --host 127.0.0.1 --port 8000
```

The API docs are at `http://localhost:8000/docs`. The regression suite passed 36 Python tests, 7 Node tests, and a Chrome end-to-end test. The Chrome test uses synthetic pages and a mock server, and verifies that opening the sample makes zero HTTP requests.

```powershell
& .\.venv\Scripts\python.exe -B -m unittest server.test_workspace server.test_generation server.test_browser_context server.test_conversation
node --test .\tests\browser_context.test.mjs .\tests\chat_format.test.mjs .\tests\workspace_storage.test.mjs
node .\tests\browser_context.chrome.cjs
```

## Acknowledgements

Tabchemy builds on **Cynaptics Google Disco**, the original team project previously documented as **GenTab**. The initial project commits are credited to `kavyajshah240706`, and `SarathChandra` contributed documentation in `70ee7ed`.

Subsequent development on `product-improvements` added source selection and preview, conversation memory, configurable generation providers, and the Tabchemy workspace viewer, branding, and offline sample.
