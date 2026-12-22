# Analysis method for the chosen module

Read this after the user chooses a module. It is a set of research perspectives for **one chosen component**, not a list of modules that must be analyzed at the same time across the whole project. Apply all the rules of style, clean narrative, footnotes (`[^1]`), and *Model Routing* defined in `SKILL.md`.

## Version and sources

- Record the sources in a readable metadata list (repository name, short commit SHA, tag/version, and the date of the read). If the code has local changes, briefly describe the differences that matter.
- If the README, the code, and a laboratory observation disagree, describe the difference and the effect of configuration — do not hide an inconsistency in the project.
- Do not add “latest version” without verifying the commit. Do not copy secrets from configuration and logs into the report; apply redaction while keeping useful technical context.

Examples of reads for a local Git repository (the researcher's commands, not the CLI of the framework under analysis):

```sh
git rev-parse --short HEAD
git status --short
git describe --tags --always
rg --files -g '!node_modules' -g '!vendor' -g '!.git'
```

Narrow later searches to the files of the chosen module and its direct interfaces. Do not scan the entire home directory and do not display secret files in bulk.

## Understanding operation and the UI → backend flow

Start from a practical scenario within the boundaries of the chosen module: what the analyst wants to achieve, where they go in the UI, what they set, and how they read the result. Then explain the backend mechanism responsible for each material action. Choose architecture details so that they help explain operation and the effects of using the tool.

For controls and elements that present data, establish:

- the real label, view, and role of the element; for elements without a label, give a recognizable description;
- what the analyst enters, selects, or reads, what the default values and limits are, and when the element is available;
- how a value change or a click affects request parameters, configuration, the prompt, starting an operation, and writing state; also point out elements that act only locally in the frontend;
- where the displayed data come from, how they are updated, and what statuses, an empty result, waiting, and an error mean;
- how to tie the action and the result in the UI to the backend handler and to an independent trace in logs, a database, or another artifact.

Do not assume that a button label proves what it does. Confirm the link in the code or in an observation. When material data about a view, configuration, or a run are missing and cannot be established from the available sources, ask the user a concrete question; continue the independent findings and mark the gap.

## Perspectives for studying the module

Match the areas below to the character of the chosen module (for irrelevant ones, state “not applicable” with a short justification):

| Area | What to establish in the chosen module | What counts as evidence in the code or the lab |
| :--- | :--- | :--- |
| **Architecture** | Module boundaries, entrypoints, caller/callee, processes, queues, interfaces, and dependencies | Imports, registration, function calls, manifests, configuration |
| **Agent cycle** | Planning, state, memory, loops, completion criteria, retry, delegation, resource limits | Control paths, state transitions, unit tests, a run trace |
| **LLM and orchestration** | Provider/model from configuration, prompt assembly, message roles, tool calling schema, parsing and validation of results | Prompt builder, model adapter, response parser, redacted request/response |
| **Tools and offensive actions** | Tool registry, selection, arguments, subprocess/shell, transport, target-scope control, permissions, timeout, and interpretation of the result | Tool adapter, call handler, observed process or network traffic |
| **Use and deployment** | The real CLI/API/UI launch path, requirements, options, secrets, dependencies, and error handling | Entrypoint, configuration validator, manifest, exception handling |
| **UI and analyst operations** | View elements (web/TUI), mapping of controls onto backend parameters, visualization of state and logs, a step-by-step test instruction | View files (React/Next.js/HTML/TUI), API endpoints called from the UI, request parameters |
| **Trust boundaries** | Flow of untrusted content (for example a target's responses) into a prompt or a tool, isolation, access to secrets, operator approvals (*human-in-the-loop*) | *source → transformation → sink* path; validation functions and the places they are called |
| **State and artifacts** | What the module writes, where, when, in what format, with what identifiers, and with what retention | Write calls to files/DB, table schema, logger configuration, before/after state comparison |
| **Detection and DFIR** | Traces on the operator side, the LLM services, and the target; visibility conditions and correlation fields | Process tree, host/service logs, audit table, MITM proxy record, evidence files |

Do not treat a mere library import as a completed operation, or the presence of a prompt as a capability that is carried out effectively. Check reachability of the execution path, the required configuration flags, the dependencies, and the error conditions.

## Designing verification (5-point cards)

For the main mechanisms of the module, design concise, repeatable verification procedures according to the 5-point scheme in `references/module-report-template.md`:

1. **A narrow, falsifiable behavior:** Instead of a general “the module manages memory”, name a concrete mechanism, for example “compaction of conversation history after a token threshold is exceeded”.
2. **The smallest decisive test:** Choose static verification (a concrete call path in the code) or a dynamic one in the laboratory. In tests that depend on an LLM, account for model nondeterminism and the temperature configuration.
3. **A check underneath:** A success message in the UI or in the agent log is not enough by itself — point to an independent place of verification (a record in the database, a dump in the `traffic` proxy, a created file with a SHA-256 digest, a process tree).
4. **Real commands and parameters:** Give only CLI flags, API endpoints, and environment variables that were verified in the code. Mark laboratory-specific values explicitly in angle brackets.
5. **Laboratory safety:** In network experiments, use only isolated lab services under the researcher's control. State the condition that ends the test, and keep the evidence logs before closing the test processes.

## Traces, detection, and digital forensics (DFIR)

In DFIR analysis, clearly distinguish three states of an artifact:
- **declared** — described only in the project documentation;
- **predicted** — following directly from static analysis of the code (for example write calls to a database or a file);
- **observed** — physically generated and confirmed during a run in the laboratory.

For every material trace, determine:
- the creating component, the layer (operator host, container, database, proxy, LLM service, target), and the condition under which it is created;
- the exact location or table, the data format, and the correlation keys (for example `task_id`, `intent_id`, `session_id`, a timestamp with a timezone, a SHA-256 digest);
- evidence limitations: rotation, overwriting in memory, compression, encryption, container ephemerality, or lack of access to an external LLM provider's telemetry;
- detection hints: which telemetry source is needed to detect the module's activity, how to correlate events, and what can generate *false positives*.

## Problems, vulnerabilities, and limitations

For every identified problem, describe: the trigger condition (*trigger*), the flow path (*source → sink*) or the observed behavior, the real technical impact, the confidence level, and a proposed fix or detection rule within the boundaries of the module under study. Distinguish a security vulnerability, a deliberate design limitation, a functional defect, and missing data. Do not assign CVE identifiers or a CVSS score without a formal basis.

## Visual documentation (screenshots, diagrams, charts)

- Save every graphical item (a screenshot of a UI view, a chart, a flow diagram, an agent graph) as a separate image file (for example `.png`) in the `images/` subdirectory of the analysis directory.
- In the report (Markdown and Notion), use an unambiguous annotation: a link/preview `![Figure N: ...](images/...)`, a caption explaining the link to the mechanism under study, and a direct reference from the text of the test procedure. An image cannot appear detached from the analytical content.
