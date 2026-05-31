# SKILL.md To n8n Agent Skill Runtime Design

## Summary

The preferred design is **runtime-first Agent Skill support**, not a mandatory
`SKILL.md` to workflow JSON conversion pipeline.

An n8n AI Agent node should bind to one primary skill version. At execution time,
n8n resolves that skill, parses its 4C contract, validates the workflow wiring,
injects only the allowed context, runs the existing Agent V3 runtime, and records
Trace Guard evidence for later inspection.

The converter/scaffold still has value, but only as a secondary tool. It should
read the same parsed 4C model and generate a starter workflow for visual editing
or onboarding. It should not become the source of truth.

```text
Primary path:
SKILL.md -> SkillVersion -> AgentSkillBinding -> Agent runtime -> Trace Guard snapshot

Secondary path:
SKILL.md -> parsed 4C model -> workflow JSON scaffold
```

## Core Decision

Use the 4C model as the runtime boundary:

- **Contract:** what the skill is allowed and expected to do.
- **Context:** what the skill is allowed to know for this execution.
- **Control:** how the skill may act, call tools, delegate, and stop.
- **Confidence:** which deterministic checks must pass before accepting output.

Trace Guard is the audit layer around those four pieces. It records which skill
version ran, what context was injected, which tools were called, what evidence
was produced, and why the output was accepted or rejected.

In short:

```text
Contract defines the delegated work.
Context limits the information surface.
Control constrains the execution flow.
Confidence gates acceptance with deterministic checks.
Trace Guard records the evidence needed to verify delegation.
```

## Problem

`SKILL.md` is not just a prompt. It often combines:

- role and behavior instructions
- workflow steps
- tool usage policy
- expected input and output shapes
- examples
- supporting files, scripts, and assets
- validation expectations

n8n already has related concepts:

- AI Agent nodes
- AI Tool nodes
- Tool Workflow nodes
- Output Parser nodes
- Memory nodes
- workflow execution logs
- node-level input/output inspection

The design should avoid reducing a skill to a single system prompt string.
Instead, `SKILL.md` should become a structured runtime contract that n8n can
validate, execute, and observe.

## Non-Goals

- Do not replace the LangChain Tools Agent V3 runtime in the first iteration.
- Do not auto-create credentials.
- Do not execute arbitrary local scripts referenced by a skill.
- Do not silently create or mutate workflow nodes during execution.
- Do not globally change all Agent nodes without explicit skill mode.
- Do not support multiple primary skills on one Agent node in the first
  iteration.
- Do not depend on LLM-as-judge as the only acceptance mechanism.

## One Primary Skill Per Agent

Each Agent node should bind to at most one primary skill.

When a workflow needs different skills for different conditions, the workflow
should branch before the Agent:

```text
Input
  -> IF / Switch
      -> Agent A + Skill A
      -> Agent B + Skill B
      -> Agent C + Skill C
```

This matches n8n's workflow model. Logs, prompt assembly, tool requirements,
test runs, version binding, and Trace Guard snapshots stay easy to inspect.

Sub-skills are allowed only as controlled dependencies of the primary skill.
They should be represented as Tool Workflow nodes, Agent Tool nodes, or explicit
sub-skill references in the skill control policy. They are not merged into the
same Agent as independent primary skills.

## Mapping SKILL.md To n8n Concepts

The design should split a skill into n8n-native surfaces where that improves
control and observability, but it should not force every instruction into a
separate workflow node.

| SKILL.md content | n8n runtime mapping |
|---|---|
| role, behavior, procedure | Agent system message block |
| input requirements | Contract input schema |
| output requirements | Contract output schema and optional Output Parser |
| required tools | connected AI Tool / Tool Workflow validation |
| forbidden tools | Control policy validation |
| sub-skill or delegated workflow | explicit Tool Workflow / Agent Tool dependency |
| examples | system message examples or test fixtures |
| validation rules | Confidence assertions |
| execution evidence | Trace Guard snapshot |

This keeps n8n's strengths: visual wiring, node-level logs, testable tool
boundaries, and execution inspection. The `SKILL.md` remains the source of truth,
while the workflow graph remains the execution surface.

## 4C Skill Model

### Contract

The contract defines the delegated task in a form that can be validated before
the model call.

```ts
type SkillContract = {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
	outputSchema?: Record<string, unknown>;
	requiredTools: Array<SkillToolRequirement>;
	optionalTools: Array<SkillToolRequirement>;
	expectedArtifacts?: Array<SkillArtifactRequirement>;
	errorContract?: {
		retryableErrors?: string[];
		terminalErrors?: string[];
	};
};

type SkillToolRequirement = {
	name: string;
	description?: string;
	connectionType: 'ai_tool' | 'tool_workflow' | 'agent_tool';
	required: boolean;
};

type SkillArtifactRequirement = {
	name: string;
	kind: 'json' | 'text' | 'file' | 'workflow_item';
	schema?: Record<string, unknown>;
	required: boolean;
};
```

Runtime checks:

- Parse the skill and fail on invalid contract syntax.
- Validate `inputSchema` against the Agent input item when provided.
- Validate `outputSchema` after the Agent returns.
- Validate `requiredTools` against connected n8n tools before the model call.
- Fail production execution if a required tool is missing.

This makes the baseline test deterministic. It does not ask an LLM whether the
skill "looks correct"; it checks whether the workflow satisfies the declared
contract.

### Context

The context policy defines what the skill can know. It prevents the Agent from
receiving unrelated workflow state or excessive history by default.

```ts
type SkillContextPolicy = {
	memoryScope: 'none' | 'workflow' | 'session' | 'skill';
	sessionKey?: string;
	allowedInputKeys?: string[];
	allowedStateKeys?: string[];
	allowedCredentialRefs?: string[];
	maxContextTokens?: number;
	redactionPolicy?: {
		redactInputKeys?: string[];
		redactOutputKeys?: string[];
		storeRawInput: boolean;
		storeRawOutput: boolean;
	};
};
```

Runtime context should include only what the policy allows, plus required
execution metadata:

```ts
type SkillRuntimeContext = {
	workflowId: string;
	workflowVersionId?: string;
	executionId: string;
	agentNodeId: string;
	agentNodeName: string;
	skillId: string;
	skillVersionId: string;
	skillContentHash: string;
	sessionId?: string;
	inputHash: string;
	redactedInput?: unknown;
};
```

This is the n8n equivalent of splitting state files and sessions. The skill does
not receive "everything the workflow knows"; it receives a scoped context bundle.

### Control

The control policy defines how the skill may act.

```ts
type SkillControlPolicy = {
	allowedTools?: string[];
	forbiddenTools?: string[];
	allowedSubSkills?: string[];
	allowedWorkflowToolIds?: string[];
	maxIterations?: number;
	timeoutMs?: number;
	tokenBudget?: number;
	costBudget?: number;
	onMissingRequiredTool: 'error' | 'warn';
	onPolicyViolation: 'error' | 'warn';
};
```

Runtime checks:

- Compare connected tools with `requiredTools`, `allowedTools`, and
  `forbiddenTools`.
- Pass `maxIterations` into the Agent executor where supported.
- Stop before the model call when a production workflow violates the policy.
- Record warnings for draft executions when configured to continue.

Control is where orchestration belongs. If a skill needs a child workflow or a
specialized agent, that dependency should be visible as a connected n8n tool or
an explicit sub-skill binding. Hidden prompt-only delegation should be treated as
untrusted behavior unless it produces Trace Guard evidence.

### Confidence

Confidence defines the acceptance gates for an execution.

```ts
type SkillConfidencePolicy = {
	requiredChecks: Array<
		| 'input_schema'
		| 'output_schema'
		| 'required_tools_connected'
		| 'no_forbidden_tools_called'
		| 'required_artifacts_present'
		| 'fixed_version_hash_match'
	>;
	deterministicAssertions?: Array<SkillAssertion>;
	optionalJudge?: {
		enabled: boolean;
		rubricVersionId: string;
		minScore?: number;
	};
};

type SkillAssertion = {
	name: string;
	kind: 'jsonpath_exists' | 'jsonpath_equals' | 'regex_match' | 'tool_called' | 'artifact_exists';
	target: 'input' | 'output' | 'trace' | 'artifact';
	expression: string;
	expected?: unknown;
};
```

The default confidence layer should be deterministic:

- schema validation
- fixed version/hash validation
- required tool connection checks
- forbidden tool call checks
- required artifact presence checks
- explicit JSONPath or regex assertions

LLM-as-judge can be added as a secondary signal, similar in spirit to an
evaluation metric. It should not be the only gate for production acceptance
because it is expensive, non-deterministic, and harder to reproduce.

### Trace Guard

Trace Guard records enough evidence for a parent workflow, reviewer, or later
test run to verify what happened.

```ts
type SkillExecutionSnapshot = {
	id: string;
	executionId: string;
	workflowId: string;
	workflowVersionId?: string;
	agentNodeId: string;
	agentNodeName: string;
	skillId: string;
	skillVersionId: string;
	skillContentHash: string;
	bindingId?: string;
	inputHash: string;
	outputHash?: string;
	redactedInput?: unknown;
	redactedOutput?: unknown;
	toolCalls: Array<{
		name: string;
		inputHash?: string;
		outputHash?: string;
		startedAt: string;
		finishedAt?: string;
		status: 'success' | 'error';
		error?: string;
	}>;
	artifacts: Array<{
		name: string;
		kind: string;
		hash?: string;
		ref?: string;
	}>;
	validation: {
		contractPassed: boolean;
		contextPassed: boolean;
		controlPassed: boolean;
		confidencePassed: boolean;
		violations: Array<{
			layer: 'contract' | 'context' | 'control' | 'confidence';
			code: string;
			message: string;
		}>;
	};
	model?: {
		provider?: string;
		name?: string;
	};
	tokenUsage?: {
		prompt?: number;
		completion?: number;
		total?: number;
	};
	status: 'success' | 'rejected' | 'error';
	error?: string;
	createdAt: string;
};
```

Parent/child verification should work like this:

```text
Parent Agent or workflow
  -> calls child Agent / Tool Workflow
  -> receives child output plus SkillExecutionSnapshot reference
  -> validates snapshot against expected contract/control/confidence result
  -> accepts output only when required evidence exists
```

This is how a parent can verify delegated work without trusting the child's final
message alone.

## Recommended SKILL.md Shape

Use Markdown for human-readable instructions and fenced YAML or JSON blocks for
machine-readable 4C configuration. Pure frontmatter is too small for this model,
and free-form Markdown alone is too ambiguous for deterministic validation.

Example:

````markdown
---
name: repository-reviewer
version: 1.2.0
description: Review a focused code change and return actionable findings.
---

# Repository Reviewer

Review the provided diff and identify correctness, regression, and test risks.

## Contract

```yaml
inputSchema:
  type: object
  required: [diff]
  properties:
    diff:
      type: string
outputSchema:
  type: object
  required: [findings]
  properties:
    findings:
      type: array
requiredTools:
  - name: read_file
    connectionType: ai_tool
    required: true
```

## Context

```yaml
memoryScope: session
allowedInputKeys: [diff, changedFiles]
redactionPolicy:
  redactInputKeys: []
  redactOutputKeys: []
  storeRawInput: false
  storeRawOutput: false
```

## Control

```yaml
allowedTools: [read_file, search_code]
forbiddenTools: [write_file, shell_exec]
maxIterations: 8
onMissingRequiredTool: error
onPolicyViolation: error
```

## Confidence

```yaml
requiredChecks:
  - input_schema
  - output_schema
  - required_tools_connected
  - no_forbidden_tools_called
  - fixed_version_hash_match
deterministicAssertions:
  - name: findings array exists
    kind: jsonpath_exists
    target: output
    expression: $.findings
```

## Instructions

Prioritize concrete bugs over style comments. Include file and line references
when available.
````

The runtime compiler should preserve the free-form instruction sections as the
Agent system message block and parse the 4C sections into typed policies.

## Runtime Flow

```text
Agent V3 execute
  -> read AgentSkillConfig
  -> resolve AgentSkillBinding
  -> resolve immutable SkillVersion
  -> verify version mode and content hash
  -> parse SKILL.md frontmatter and sections
  -> compile Contract / Context / Control / Confidence
  -> validate contract syntax and input schema
  -> validate connected n8n tools against control policy
  -> build scoped runtime context
  -> merge skill instructions into Agent system message
  -> run existing ToolsAgent V3 execution
  -> collect tool calls, artifacts, output, token usage
  -> validate output schema and deterministic confidence checks
  -> persist SkillExecutionSnapshot
  -> return output or fail with validation details
```

The model call should happen only after static checks pass. Production runs must
fail before the model call if the fixed skill version or content hash does not
match.

## Agent Node Configuration

```ts
type AgentSkillConfig = {
	enabled: boolean;
	source: 'inline' | 'file' | 'registry';
	inlineMarkdown?: string;
	filePath?: string;
	registrySkillId?: string;
	versionMode: 'latestPublished' | 'fixed' | 'draft';
	skillVersionId?: string;
	expectedSkillHash?: string;
	onMissingRequiredTool: 'error' | 'warn';
	onPolicyViolation: 'error' | 'warn';
};
```

Initial implementation should support:

- `enabled: false`
- `source: 'inline'`
- `source: 'file'` for trusted local development
- `versionMode: 'fixed'` for production-like runs

`registry` should follow after skill storage, discovery, trust boundaries, and UI
selection are designed.

## Skill Registry And Agent Assignment

The full design needs a skill registry so users can register skills once and
assign them from the Agent node UI.

Recommended user flow:

```text
Skill registry
  -> create/import SKILL.md
  -> parse 4C sections
  -> show contract, context, control, confidence summary
  -> run deterministic validation tests
  -> publish immutable SkillVersion

Agent node
  -> enable Skill mode
  -> select one skill
  -> select version mode
  -> show required tools and output contract
  -> validate connected tools
  -> save AgentSkillBinding
```

The Agent node should show only assignable skill versions. For production
workflows, the UI should prefer fixed versions and store `expectedSkillHash`.
For draft workflows, the UI can allow `latestPublished` or `draft` to speed up
iteration.

When the selected skill requires tools, the node should surface those
requirements before execution. It should not create credentials or silently add
tool nodes. The user still wires tools in the n8n graph, which keeps permission
and execution boundaries visible.

## Versioning Model

`Skill` represents the reusable identity:

```ts
type Skill = {
	id: string;
	name: string;
	description?: string;
	currentPublishedVersionId?: string;
	createdAt: string;
	updatedAt: string;
};
```

`SkillVersion` represents immutable content:

```ts
type SkillVersion = {
	id: string;
	skillId: string;
	version: string;
	status: 'draft' | 'published' | 'deprecated';
	contentHash: string;
	markdown: string;
	parsedContractHash: string;
	createdAt: string;
	publishedAt?: string;
};
```

`AgentSkillBinding` selects one skill for one Agent node:

```ts
type AgentSkillBinding = {
	id: string;
	workflowId: string;
	agentNodeId: string;
	skillId: string;
	versionMode: 'latestPublished' | 'fixed' | 'draft';
	skillVersionId?: string;
	expectedSkillHash?: string;
};
```

Version policy:

```text
Draft workflow execution
  -> allow latestPublished
  -> allow draft
  -> allow fixed

Published / production workflow execution
  -> require fixed skillVersionId
  -> require expectedSkillHash
  -> fail before model call on hash mismatch
```

This keeps development fast while preserving reproducibility for production.

## n8n Integration Points

Agent node definition:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/V3/AgentV3.node.ts`
- Add a dedicated `Skill` collection under Agent options.

Prompt and input descriptions:

- `packages/@n8n/nodes-langchain/utils/descriptions.ts`
- Keep existing prompt type behavior. Skill instructions augment the system
  message and do not replace the user input prompt.

System message options:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/options.ts`
- Keep the existing `systemMessage` option. Skill instructions are assembled
  before `prepareMessages()`.

Item preparation:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/V3/helpers/prepareItemContext.ts`
- Resolve, parse, compile, and validate the skill before prompt preparation.

Prompt assembly:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/common.ts`
- Keep `prepareMessages()` mostly unchanged if the final system message has
  already been assembled.

Tool validation:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/common.ts`
- `packages/@n8n/nodes-langchain/utils/helpers.ts`
- Compare connected `AiTool` names with the contract/control policies.

Agent execution:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/V3/helpers/createAgentSequence.ts`
- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/V3/helpers/runAgent.ts`
- Reuse the existing Tools Agent V3 path.

Execution metadata:

- `packages/@n8n/nodes-langchain/nodes/agents/Agent/agents/ToolsAgent/V3/execute.ts`
- Add skill version, hash, validation result, and snapshot reference to tracing
  metadata.

## Runtime Metadata

Tracing metadata should include:

```ts
{
	'ai.agent.skill.enabled': boolean;
	'ai.agent.skill.id'?: string;
	'ai.agent.skill.version_id'?: string;
	'ai.agent.skill.hash'?: string;
	'ai.agent.skill.source'?: 'inline' | 'file' | 'registry';
	'ai.agent.skill.validation.contract'?: 'passed' | 'failed';
	'ai.agent.skill.validation.context'?: 'passed' | 'failed';
	'ai.agent.skill.validation.control'?: 'passed' | 'failed';
	'ai.agent.skill.validation.confidence'?: 'passed' | 'failed';
	'ai.agent.skill.snapshot_id'?: string;
}
```

The full snapshot should be stored separately from tracing metadata because it
may contain redacted inputs, outputs, tool call summaries, and artifact refs.

## Testing And Evaluation

Skill tests should be versioned against a specific `SkillVersion`.

```ts
type SkillTestCase = {
	id: string;
	skillVersionId: string;
	name: string;
	input: unknown;
	expectedOutput?: unknown;
	expectedAssertions: SkillAssertion[];
	requiredTraceAssertions?: SkillAssertion[];
};

type SkillTestRun = {
	id: string;
	skillVersionId: string;
	workflowId?: string;
	agentNodeId?: string;
	testCaseId: string;
	snapshotId?: string;
	status: 'passed' | 'failed' | 'error';
	assertionResults: Array<{
		name: string;
		passed: boolean;
		message?: string;
	}>;
	createdAt: string;
};
```

Recommended test layers:

- Parser tests for frontmatter, sections, and fenced 4C blocks.
- Contract tests for input/output schema validation.
- Context tests for allowed keys, redaction, and session scoping.
- Control tests for missing required tools and forbidden tools.
- Version tests for fixed `skillVersionId` and `expectedSkillHash` mismatch.
- Confidence tests for deterministic assertions.
- Trace Guard tests for snapshot persistence and evidence shape.
- Agent integration tests proving that skill instructions reach the final system
  message without breaking existing prompt input behavior.

n8n's existing evaluation runner can be used as a reference for test orchestration
and result storage, but the first custom slice should keep the skill test runner
small and deterministic.

## Runtime Versus Converter

Runtime support is the primary feature:

- `SKILL.md` remains the source of truth.
- Skill edits do not require workflow regeneration.
- Skill versions can be reused across workflows.
- Production execution can be tied to immutable version/hash pairs.
- Trace Guard can show exactly which skill version ran.

The converter/scaffold is still useful:

- generate a starter workflow from a skill
- make tool requirements visible in the n8n editor
- create an Agent node pre-bound to the skill
- create placeholder Tool Workflow or Output Parser nodes
- help users debug or understand the skill visually

The converter should not invent behavior that is absent from the 4C model. It
should emit warnings when a skill section cannot be mapped to n8n nodes.

## First Implementation Slice

The smallest useful runtime-first slice:

- Add `AgentSkillConfig` to Agent V3.
- Enforce one primary skill per Agent node.
- Support inline skill content.
- Parse frontmatter, Markdown sections, and fenced YAML/JSON 4C blocks.
- Compile skill instructions into a system message block.
- Validate `requiredTools` against connected `AiTool` names.
- Validate fixed `expectedSkillHash` before the model call.
- Add skill metadata to Agent V3 tracing.
- Persist a minimal `SkillExecutionSnapshot`.
- Add tests for parser, compiler, tool validation, hash validation, prompt merge,
  and snapshot shape.

After this slice works, add file source, registry-backed skill versions, UI skill
selection, deterministic confidence assertions, and scaffold conversion.

## Open Decisions

- Use YAML or JSON as the preferred fenced block format. YAML is easier for
  humans; JSON is simpler for strict schema validation.
- Define the local file source policy for production. Registry-backed immutable
  versions are safer for production than arbitrary file paths.
- Decide whether output contracts are enforced through n8n Output Parser nodes,
  runtime validation, or both.
- Define snapshot retention and redaction defaults.
- Decide whether optional LLM-as-judge metrics live inside the skill test system
  or reuse existing n8n evaluation infrastructure.
- Decide how much of Trace Guard should be visible in the execution UI versus
  stored as downloadable diagnostic evidence.
