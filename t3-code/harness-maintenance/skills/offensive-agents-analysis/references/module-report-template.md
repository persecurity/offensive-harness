# Module analysis results template

> [!IMPORTANT]
> **Reminder of the formatting rules (details in `SKILL.md`):**
> - Write in concise, direct engineering language; keep English industry terms (*prompt, tool calling, pipeline, entrypoint, handler, subprocess, payload, sink/source, runtime, trace*, and similar).
> - **Clean narrative and `[^1]` footnotes:** In narrative sentences you may use names of components, structures, classes, and functions (for example the `Engine` structure, the `Run` function), whereas **full file paths and code line ranges (`server/engine.go:86-150`) go only in `[^1]` footnotes and in tables**.
> - **No artificial identifiers:** Do not use codes such as `Claim ID`, `C-R01`, `P-R01`, `Artifact ID`, `Problem ID` — name mechanisms, artifacts, and problems readably, by name.

Markings in angle brackets (`<...>`) are fields to fill in. Do not leave empty sections: use “not applicable” with a short justification, or “unknown” while pointing at the missing evidence.

---

# <module ID> — <real name and responsibility>

## Module metadata

- **Project / repository:** <project name, URL / path>
- **Source version:** `<tag or version>` (short commit SHA: `<for example 58b0903>`) — state: `<clean / local modifications>`
- **Analysis date:** <YYYY-MM-DD>
- **Component scope and trust boundaries:** <a concise statement of the module boundaries>
- **Main module files:** `<paths of the entrypoint, the implementation, the configuration>`
- **Analysis method:** `<static code verification / dynamic test in the laboratory>`
- **Report locations:**
  - **Notion:** `<NOTION_ANALYSIS_PAGE_URL>`
  - **Local copy:** `analysis/<NN-nazwa-modułu>.md`

---

## UI elements and the analyst's test procedure

<Start from the analyst's goal and a short scenario of operating the module: where to enter, what to set, how to start the action, and how to read the result. The description is to make it possible to understand the tool and to operate it independently. For a module that runs in the background, point at the parent view and the visible effects; if there is no UI, describe the real operation through the CLI/API. Mark whether the description is based on the code or on observation of a running UI.>

### Controls, settings, and presented data

| Element and place in the UI | What it is for and how to use it | Values, default settings, and availability conditions | Visible reaction, statuses, and errors |
| :--- | :--- | :--- | :--- |
| <real label or description of the element, view> | <what the analyst enters, clicks, or reads, and why> | <verified values and validation; not applicable / unknown, if that is what applies> | <meaning of the result and of the states that matter for operation> |

### How an action in the UI translates into the backend

| Analyst action / UI element | Frontend and data passed | Backend logic and effect of the operation | Result in the UI and independent trace |
| :--- | :--- | :--- | :--- |
| <action or data read> | <event, API request and parameters, or a local action in the UI> [^2] | <handler, decision, model/tool call, or state write, if they occur> [^1] | <origin and update of the data in the UI, and the log/DB/file that confirms the action> |

### Step-by-step verification from the UI (manual procedure in the laboratory)
1. **Opening the view:** In the interface, open the section `<view name in the UI>`.
2. **Configuring the input:** Enter test parameters in the fields `<control names>`.
3. **Starting:** Trigger the action with the button `<real button name / action>` and explain which backend action and state changes it starts.
4. **Observation in the UI:** Check the interface reaction (task status, SSE/WebSocket stream, prompt preview, resource graph).
5. **Verification underneath:** Confirm that the operation actually ran in the process logs, proxy traffic, or database tables [^2].

### Graphical material and screenshots

<Save every graphical item (a UI screenshot, a flow diagram) as a separate file in the `images/` directory and bind it with an annotation to the matching place in the report text:>

![Figure 1: <View / diagram title>](images/<nazwa-pliku>.png)
*Figure 1: <Description of the view/control> — linked to <step X of the verification procedure> (file: images/<nazwa-pliku>.png)*

---

## Role, architecture, and control flow

<A concise description of the module's role, inputs, outputs, decision/data flow, and trust boundaries. Use names of structures, classes, and functions in the narrative, and send exact file paths and code lines to `[^1]` footnotes.>

| Dependency | Role in the module under study | Minimum of context that was checked | Outside the scope of the current stage |
| :--- | :--- | :--- | :--- |
| `<package/service name>` | <why the module uses it> | `<what was verified + footnote [^1]>` | <what requires a separate analysis> |

---

## Capabilities, configuration, and how to use it

<Verified requirements, configuration, entrypoint, typical input, output, and error handling. Clearly separate what the framework code executes, what an external system tool executes, and what is only a decision or a suggestion of the LLM.>

| Mechanism / behavior under study | Source in the code (file and lines) | Confidence level | Method and result of verification |
| :--- | :--- | :--- | :--- |
| <mechanism name> | `<path:lines>` [^1] | `confirmed` / `declared` / `inferred` / `unknown` | <for example static code inspection / lab test> |

---

## Technical verification procedures

Prepare concise 5-point verification cards for the main mechanisms, security boundaries, or activity traces of the module under study.

### Procedure: <Readable name of the mechanism being checked>

1. **Goal and behavior being verified:** <What exactly we check, in which source version, and under which configuration [^1].>
2. **Preconditions:** <Required environment, dependencies, permissions, configuration, and an isolated lab target (or access to the code for static verification).>
3. **Steps and commands:** <Concrete, repeatable inspection steps, or CLI commands / API requests in the laboratory.>
4. **Expected result and verification underneath:** <A measurable success criterion, and how to confirm the result independently in logs, the database, the filesystem, or the code; what a test failure means.>
5. **Confidence level and execution status:**
   - **Confidence level:** `confirmed` / `declared` / `inferred` / `unknown` — <short justification>.
   - **Test status:** `not run` / `run as expected` / `run contrary to expectation` / `inconclusive` — <the actual result, or the reason a dynamic run was not started>.

---

## Artifacts, traces, and detection (DFIR)

| Artifact / trace | Layer and creating component | Location / table / source | Creation condition and correlation fields | Status (`declared` / `predicted` / `observed`) |
| :--- | :--- | :--- | :--- | :--- |
| <trace name> | <for example Go backend / proxy / DB> | `<path / SQL table>` [^3] | <when it is created, task/session ID> | <status + reference to the procedure/footnote> |

<A description of visibility conditions, retention, evidence-collection limitations, and detection proposals (required telemetry source, correlation, *false positives* risk).>

---

## Identified problems, risks, and limitations

| Problem / limitation | Category (`vulnerability` / `design limitation` / `defect` / `missing data`) | Conditions of occurrence (Trigger) | Impact on security or operation | Confidence level | Proposed fix or detection |
| :--- | :--- | :--- | :--- | :--- | :--- |
| <readable name of the problem> | <category> | <how to trigger + footnote [^4]> | <technical effect> | `confirmed` / `inferred` | <recommendation within the module's boundaries> |

<If no vulnerability was found in the module under study, state the exact scope of the check and the limitations of the analysis.>

---

## Stage state and continuity of the analysis

- **Finished scope:** <only the chosen module, together with any limitations of the analysis>
- **Open questions and dynamic tests not run:** <what requires a run in a full lab environment>
- **Links to earlier modules:** <references to the `00-mapa-frameworka.md` map and to modules studied earlier>
- **Candidates for the next stage:** <related modules from the map suggested for the next analysis>

---

## Footnotes to source code

[^1]: `<path/file.go:line_range>` — description of the verified symbol, structure, function, or control flow.
[^2]: `<path/handler_or_view.tsx:lines>` — link between a user-interface element and a backend API call.
[^3]: `<path/schema.sql:lines>` — definition of a table, a log format, or an evidence record, together with the correlation fields.
