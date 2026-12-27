import { opendirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import packageJson from "../package.json" with { type: "json" };
import { runMetadataKeysCommand } from "./commands/metadata-keys.js";
import { runBomCommand } from "./commands/bom.js";
import { runCatalogCommand } from "./commands/catalog.js";
import { runCiReportCommand } from "./commands/ci-report.js";
import { runDiffCommand } from "./commands/diff.js";
import { runExecutionContractCommand } from "./commands/execution-contract.js";
import { runGraphCommand, type GraphFormat } from "./commands/graph.js";
import type { GraphView } from "./graph-report.js";
import { runGuideCommand } from "./commands/guide.js";
import { runInspectCommand } from "./commands/inspect.js";
import { runInitCommand } from "./commands/init.js";
import { runOwnershipCommand } from "./commands/ownership.js";
import { runReadinessCommand } from "./commands/readiness.js";
import {
  runScaffoldCommand,
  type ScaffoldOptions,
  type ScaffoldResource,
} from "./commands/scaffold.js";
import { runScanCommand } from "./commands/scan.js";
import { runSkillIndexCommand } from "./commands/skill-index.js";
import { runSuggestMetadataCommand } from "./commands/suggest-metadata.js";
import { runSuggestSemanticSplitCommand } from "./commands/suggest-semantic-split.js";
import { runTrustGraphCommand } from "./commands/trust-graph.js";
import {
  commandHelpDefinition,
  commandOptionNames,
  isCommandName,
  renderCommandHelp,
  renderGlobalHelp,
  type CliOptionName,
  type CommandHelp,
  type CommandName,
} from "./cli-help.js";
import { classifyCliError, CLI_EXIT, CliUserError } from "./cli-errors.js";
import { ConfigError, type ConfigOverrides } from "./config.js";
import type { Severity } from "./types/diagnostics.js";

type CliValues = ReturnType<typeof parseArgs>["values"];

type CliOptionConfig = {
  type: "string" | "boolean";
  short?: string;
  multiple?: boolean;
};

const CLI_OPTIONS = {
  config: { type: "string", short: "c" },
  "fail-on": { type: "string" },
  "fail-on-status": { type: "string" },
  entrypoint: { type: "string" },
  focus: { type: "string" },
  format: { type: "string" },
  handoff: { type: "string" },
  from: { type: "string" },
  base: { type: "string" },
  "include-owned": { type: "boolean" },
  id: { type: "string" },
  json: { type: "boolean" },
  lines: { type: "string" },
  "omit-generated-at": { type: "boolean" },
  owner: { type: "string" },
  resources: { type: "string" },
  "source-revision": { type: "string" },
  strict: { type: "boolean" },
  tags: { type: "string", multiple: true },
  title: { type: "string" },
  to: { type: "string" },
  view: { type: "string" },
  "max-context-bytes": { type: "string" },
  "max-source-bytes": { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} satisfies Record<CliOptionName, CliOptionConfig>;

const COMMAND_DEFAULT_FORMATS = {
  "metadata-keys": "text",
  scan: "text",
  catalog: "json",
  graph: "json",
  "execution-contract": "json",
  "skill-index": "markdown",
  "trust-graph": "json",
  readiness: "json",
  bom: "json",
  ownership: "json",
  diff: "json",
  "ci-report": "markdown",
  inspect: "json",
  guide: "prompt",
  scaffold: "file",
  "suggest-metadata": "prompt",
  "suggest-semantic-split": "prompt",
} as const satisfies Partial<Record<CommandName, string>>;

interface CommandContract {
  minPositionals: number;
  maxPositionals: number;
  missingPositionalsMessage?: string;
}

interface CommandExecutionContext {
  values: CliValues;
  positionals: readonly string[];
  target: string;
}

interface CommandSpec {
  name: CommandName;
  positionals: CommandContract;
  optionNames: readonly CliOptionName[];
  help: CommandHelp;
  defaultFormat?: string;
  execute(context: CommandExecutionContext): Promise<number> | number;
  expectedError?(
    context: CommandExecutionContext,
    error: unknown,
  ): string | undefined;
}

function commandSpec(
  name: CommandName,
  positionals: CommandContract,
  defaultFormat: string | undefined,
  execute: CommandSpec["execute"],
  expectedError?: CommandSpec["expectedError"],
): CommandSpec {
  return {
    name,
    positionals,
    optionNames: commandOptionNames(name),
    help: commandHelpDefinition(name),
    ...(defaultFormat === undefined ? {} : { defaultFormat }),
    execute,
    ...(expectedError === undefined ? {} : { expectedError }),
  };
}

const OPTIONAL_ROOT: CommandContract = {
  minPositionals: 0,
  maxPositionals: 1,
};

export const COMMAND_REGISTRY = {
  "metadata-keys": commandSpec(
    "metadata-keys",
    { minPositionals: 0, maxPositionals: 0 },
    COMMAND_DEFAULT_FORMATS["metadata-keys"],
    ({ values }) => {
      const format = values.json
        ? "json"
        : (stringValue(values.format) ??
          COMMAND_DEFAULT_FORMATS["metadata-keys"]);
      if (format !== "text" && format !== "json") {
        return usageError(
          "metadata-keys",
          "--format must be either text or json.",
        );
      }
      return runMetadataKeysCommand(format);
    },
  ),
  init: commandSpec("init", OPTIONAL_ROOT, undefined, ({ target }) =>
    runInitCommand(target),
  ),
  scan: commandSpec(
    "scan",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.scan,
    ({ values, target }) => runScan(values, target),
  ),
  catalog: commandSpec(
    "catalog",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.catalog,
    ({ values, target }) => runCatalog(values, target),
  ),
  graph: commandSpec(
    "graph",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.graph,
    ({ values, target }) => runGraph(values, target),
  ),
  "execution-contract": commandSpec(
    "execution-contract",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS["execution-contract"],
    ({ values, target }) => runExecutionContract(values, target),
  ),
  "skill-index": commandSpec(
    "skill-index",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS["skill-index"],
    ({ values, target }) => runSkillIndex(values, target),
  ),
  "trust-graph": commandSpec(
    "trust-graph",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS["trust-graph"],
    ({ values, target }) => runTrustGraph(values, target),
  ),
  readiness: commandSpec(
    "readiness",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.readiness,
    ({ values, target }) => runReadiness(values, target),
  ),
  bom: commandSpec(
    "bom",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.bom,
    ({ values, target }) => runBom(values, target),
  ),
  ownership: commandSpec(
    "ownership",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.ownership,
    ({ values, target }) => runOwnership(values, target),
  ),
  diff: commandSpec(
    "diff",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS.diff,
    ({ values, target }) => runDiff(values, target),
  ),
  "ci-report": commandSpec(
    "ci-report",
    OPTIONAL_ROOT,
    COMMAND_DEFAULT_FORMATS["ci-report"],
    ({ values, target }) => runCiReport(values, target),
  ),
  inspect: commandSpec(
    "inspect",
    {
      minPositionals: 1,
      maxPositionals: 1,
      missingPositionalsMessage: "inspect requires a target file.",
    },
    COMMAND_DEFAULT_FORMATS.inspect,
    ({ values, target }) => runInspect(values, target),
    expectedReadableTargetError("inspect", true),
  ),
  guide: commandSpec(
    "guide",
    {
      minPositionals: 1,
      maxPositionals: 1,
      missingPositionalsMessage:
        "guide requires a topic. The only supported topic is skill.",
    },
    COMMAND_DEFAULT_FORMATS.guide,
    ({ values, target }) => runGuide(values, target),
  ),
  scaffold: commandSpec(
    "scaffold",
    {
      minPositionals: 2,
      maxPositionals: 2,
      missingPositionalsMessage: "scaffold requires a kind and target path.",
    },
    COMMAND_DEFAULT_FORMATS.scaffold,
    ({ values, target, positionals }) =>
      runScaffold(values, target, positionals[2]),
  ),
  "suggest-metadata": commandSpec(
    "suggest-metadata",
    {
      minPositionals: 1,
      maxPositionals: 1,
      missingPositionalsMessage: "suggest-metadata requires a target file.",
    },
    COMMAND_DEFAULT_FORMATS["suggest-metadata"],
    ({ values, target, positionals }) =>
      runSuggestMetadata(values, target, positionals.length > 1),
  ),
  "suggest-semantic-split": commandSpec(
    "suggest-semantic-split",
    {
      minPositionals: 1,
      maxPositionals: 1,
      missingPositionalsMessage:
        "suggest-semantic-split requires a target file.",
    },
    COMMAND_DEFAULT_FORMATS["suggest-semantic-split"],
    ({ values, target }) => runSuggestSemanticSplit(values, target),
    expectedReadableTargetError("semantic split", false),
  ),
} satisfies Record<CommandName, CommandSpec>;

export async function main(argv = process.argv.slice(2)): Promise<number> {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        options: CLI_OPTIONS,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const requestedCommand = argv[0];
      return requestedCommand && isCommandName(requestedCommand)
        ? usageError(requestedCommand, message)
        : globalUsageError(message);
    }

    const [command = "scan", target = "."] = parsed.positionals;

    if (parsed.values.help) {
      if (parsed.positionals.length === 0) {
        console.log(renderGlobalHelp(packageJson.version));
        return CLI_EXIT.success;
      }

      if (isCommandName(command)) {
        console.log(renderCommandHelp(command, packageJson.version));
        return CLI_EXIT.success;
      }
    }

    if (parsed.values.version) {
      console.log(packageJson.version);
      return CLI_EXIT.success;
    }

    if (!isCommandName(command)) {
      console.error(
        command ? `Unknown command "${command}".` : "Missing command.",
      );
      console.error("Run renma --help for usage.");
      return CLI_EXIT.userError;
    }

    const spec = COMMAND_REGISTRY[command];
    const context: CommandExecutionContext = {
      values: parsed.values,
      positionals: parsed.positionals,
      target,
    };
    const contractError = validateCommandInvocation(spec, context);
    if (contractError) return usageError(command, contractError);

    // Validate live repository roots here. Git comparisons may inspect a
    // subdirectory that exists in only one of their archived revisions.
    if (
      spec.positionals === OPTIONAL_ROOT &&
      command !== "init" &&
      command !== "diff" &&
      command !== "ci-report"
    ) {
      try {
        opendirSync(target).closeSync();
      } catch {
        return usageError(
          command,
          `Expected a readable repository directory: ${target}`,
        );
      }
    }
    try {
      const result = spec.execute(context);
      return typeof result === "number" ? result : await result;
    } catch (error) {
      const message = spec.expectedError?.(context, error);
      if (message) return usageError(command, message);
      throw error;
    }
  } catch (error) {
    const classified = classifyCliError(error);
    console.error(classified.message);
    return classified.exitCode;
  }
}

function runGuide(values: CliValues, topicValue: string): number {
  if (topicValue !== "skill") {
    return usageError(
      "guide",
      `Unknown guide topic "${topicValue}". The only supported topic is skill.`,
    );
  }

  const format = values.json
    ? "json"
    : (stringValue(values.format) ?? COMMAND_DEFAULT_FORMATS.guide);
  if (format !== "prompt" && format !== "json") {
    return usageError("guide", "--format must be either prompt or json.");
  }

  return runGuideCommand({
    topic: topicValue,
    format,
    renmaVersion: packageJson.version,
  });
}

async function runScaffold(
  values: CliValues,
  kindValue: string,
  targetPath?: string,
): Promise<number> {
  if (
    kindValue !== "skill" &&
    kindValue !== "context" &&
    kindValue !== "context_lens"
  ) {
    return usageError(
      "scaffold",
      "scaffold requires kind skill, context, or context_lens.",
    );
  }

  if (!targetPath) {
    return usageError("scaffold", "scaffold requires a target path.");
  }

  const format = stringValue(values.format) ?? COMMAND_DEFAULT_FORMATS.scaffold;
  if (format !== "file" && format !== "prompt" && format !== "json") {
    return usageError(
      "scaffold",
      "--format must be one of file, prompt, or json.",
    );
  }

  const handoffPath = stringValue(values.handoff);
  if (handoffPath && kindValue !== "skill") {
    return usageError(
      "scaffold",
      "--handoff is supported only for skill scaffolds.",
    );
  }
  const conflictingHandoffOptions = [
    "id",
    "title",
    "owner",
    "tags",
    "resources",
  ].filter((name) => values[name] !== undefined);
  if (handoffPath && conflictingHandoffOptions.length > 0) {
    return usageError(
      "scaffold",
      `--handoff cannot be combined with ${conflictingHandoffOptions.map((name) => `--${name}`).join(", ")}.`,
    );
  }

  const owner = stringValue(values.owner);
  if (format === "file" && !owner && !handoffPath) {
    return usageError(
      "scaffold",
      "scaffold --format file requires --owner <owner>.",
    );
  }

  const scaffoldOptions: ScaffoldOptions = {
    kind: kindValue,
    targetPath,
    format,
  };
  if (handoffPath) scaffoldOptions.handoffPath = handoffPath;
  const id = stringValue(values.id);
  const title = stringValue(values.title);
  const tags = stringListValue(values.tags);
  const resources = scaffoldResources(stringValue(values.resources));
  if (id) scaffoldOptions.id = id;
  if (title) scaffoldOptions.title = title;
  if (owner) scaffoldOptions.owner = owner;
  if (tags.length > 0) scaffoldOptions.tags = tags;
  if (resources.length > 0) scaffoldOptions.resources = resources;
  try {
    return await runScaffoldCommand(scaffoldOptions);
  } catch (error) {
    if (isUserTargetFileError(error)) {
      throw new CliUserError(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }
    throw error;
  }
}

function scaffoldResources(value: string | undefined): ScaffoldResource[] {
  if (!value) return [];
  const resources = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const allowed: ReadonlySet<string> = new Set([
    "references",
    "scripts",
    "assets",
  ]);
  for (const resource of resources) {
    if (!allowed.has(resource)) {
      throw new CliUserError(
        "--resources must be a comma-separated list of references,scripts,assets.",
      );
    }
  }
  return resources.filter(isScaffoldResource);
}

function isScaffoldResource(value: string): value is ScaffoldResource {
  return value === "references" || value === "scripts" || value === "assets";
}

async function runScan(values: CliValues, target: string): Promise<number> {
  const failOnValue = stringValue(values["fail-on"]);
  const failOn = parseSeverity(failOnValue);
  if (failOnValue && !failOn) {
    return usageError(
      "scan",
      "--fail-on must be one of: low, medium, high, critical.",
    );
  }

  const format = values.json ? "json" : stringValue(values.format);
  if (format !== undefined && format !== "text" && format !== "json") {
    return usageError("scan", "--format must be either text or json.");
  }

  const overrides: ConfigOverrides = {
    ...configOverrides(values),
    ...(failOn ? { failOn } : {}),
    ...(format ? { format } : {}),
  };
  return runScanCommand(target, overrides, {
    strict: values.strict === true,
  });
}

/** Select the shared report formats; callers retain their own validation order. */
function jsonMarkdownFormat(
  values: CliValues,
  command: Pick<CommandSpec, "name" | "defaultFormat">,
): "json" | "markdown" | number {
  const format = values.json
    ? "json"
    : (stringValue(values.format) ?? command.defaultFormat);
  return format === "json" || format === "markdown"
    ? format
    : usageError(command.name, "--format must be either json or markdown.");
}

async function runCatalog(values: CliValues, target: string): Promise<number> {
  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY.catalog);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);

  return runCatalogCommand(target, {
    format,
    overrides,
  });
}

async function runBom(values: CliValues, target: string): Promise<number> {
  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY.bom);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);

  return runBomCommand(target, {
    format,
    overrides,
    omitGeneratedAt: values["omit-generated-at"] === true,
  });
}

async function runDiff(values: CliValues, target: string): Promise<number> {
  const refs = comparisonRefs(values, "diff");
  if ("error" in refs) return usageError("diff", refs.error);

  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY.diff);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);

  return runDiffCommand(target, {
    ...refs,
    format,
    overrides,
  });
}

async function runCiReport(values: CliValues, target: string): Promise<number> {
  const refs = comparisonRefs(values, "ci-report");
  if ("error" in refs) return usageError("ci-report", refs.error);

  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY["ci-report"]);
  if (typeof format === "number") return format;

  const failOnStatusValue = stringValue(values["fail-on-status"]);
  if (
    failOnStatusValue !== undefined &&
    failOnStatusValue !== "fail" &&
    failOnStatusValue !== "warn"
  ) {
    return usageError(
      "ci-report",
      "--fail-on-status must be either fail or warn.",
    );
  }

  const overrides = configOverrides(values);

  return runCiReportCommand(target, {
    ...refs,
    format,
    failOnStatus: failOnStatusValue ?? "fail",
    overrides,
  });
}

async function runGraph(values: CliValues, target: string): Promise<number> {
  const format = values.json
    ? "json"
    : (stringValue(values.format) ?? COMMAND_DEFAULT_FORMATS.graph);
  if (format !== "json" && format !== "markdown" && format !== "mermaid") {
    return usageError(
      "graph",
      "--format must be one of: json, markdown, mermaid.",
    );
  }
  const viewValue =
    stringValue(values.view) ?? (format === "json" ? "full" : "summary");
  const view = normalizeGraphView(viewValue);
  if (!view) {
    return usageError(
      "graph",
      "--view must be one of: summary, workflow, full, layered, lens, composition, impact, dependencies, asset-impact, discovery, executable.",
    );
  }

  const overrides = configOverrides(values);

  const graphOptions: {
    format: GraphFormat;
    view: GraphView;
    focus?: string;
    overrides: ConfigOverrides;
  } = {
    format,
    view,
    overrides,
  };
  const focus = stringValue(values.focus);
  if (focus) {
    graphOptions.focus = focus;
  }
  return runGraphCommand(target, graphOptions);
}

async function runExecutionContract(
  values: CliValues,
  target: string,
): Promise<number> {
  const format = values.json
    ? "json"
    : (stringValue(values.format) ??
      COMMAND_DEFAULT_FORMATS["execution-contract"]);
  if (format !== "json") {
    return usageError(
      "execution-contract",
      "--format must be json for this experimental command.",
    );
  }
  const entrypoint = stringValue(values.entrypoint);
  if (!entrypoint) {
    return usageError(
      "execution-contract",
      "execution-contract requires --entrypoint <skill-id-or-SKILL.md-path>.",
    );
  }
  const sourceRevision = stringValue(values["source-revision"]);
  return runExecutionContractCommand(target, {
    entrypoint,
    ...(sourceRevision === undefined ? {} : { sourceRevision }),
    overrides: configOverrides(values),
  });
}

async function runSkillIndex(
  values: CliValues,
  target: string,
): Promise<number> {
  const explicitFormat = stringValue(values.format);
  if (values.json && explicitFormat && explicitFormat !== "json") {
    return usageError(
      "skill-index",
      "--json conflicts with a non-JSON --format value.",
    );
  }
  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY["skill-index"]);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);
  const focus = stringValue(values.focus);

  return runSkillIndexCommand(target, {
    format,
    ...(focus !== undefined ? { focus } : {}),
    overrides,
  });
}

async function runTrustGraph(
  values: CliValues,
  target: string,
): Promise<number> {
  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY["trust-graph"]);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);

  return runTrustGraphCommand(target, {
    format,
    overrides,
  });
}

function normalizeGraphView(value: string): GraphView | undefined {
  if (value === "lens") return "layered";
  if (
    value === "summary" ||
    value === "workflow" ||
    value === "full" ||
    value === "layered" ||
    value === "composition" ||
    value === "impact" ||
    value === "dependencies" ||
    value === "asset-impact" ||
    value === "discovery" ||
    value === "executable"
  ) {
    return value;
  }
  return undefined;
}

async function runOwnership(
  values: CliValues,
  target: string,
): Promise<number> {
  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY.ownership);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);

  const owner = stringValue(values.owner)?.trim();
  return runOwnershipCommand(target, {
    format,
    includeOwned: values["include-owned"] === true,
    ...(owner ? { owner } : {}),
    overrides,
  });
}

async function runReadiness(
  values: CliValues,
  target: string,
): Promise<number> {
  const format = jsonMarkdownFormat(values, COMMAND_REGISTRY.readiness);
  if (typeof format === "number") return format;

  const overrides = configOverrides(values);

  return runReadinessCommand(target, {
    format,
    overrides,
  });
}

function runSuggestSemanticSplit(
  values: CliValues,
  target: string,
): Promise<number> {
  const format = values.json
    ? "json"
    : (stringValue(values.format) ??
      COMMAND_DEFAULT_FORMATS["suggest-semantic-split"]);
  if (format !== "prompt" && format !== "json") {
    return Promise.resolve(
      usageError(
        "suggest-semantic-split",
        "--format must be either prompt or json.",
      ),
    );
  }

  let maxContextBytes: number | undefined;
  let maxSourceBytes: number | undefined;
  try {
    maxContextBytes = parseOptionalPositiveInt(
      stringValue(values["max-context-bytes"]),
      "--max-context-bytes",
    );
    maxSourceBytes = parseOptionalPositiveInt(
      stringValue(values["max-source-bytes"]),
      "--max-source-bytes",
    );
  } catch (error) {
    return Promise.resolve(
      usageError(
        "suggest-semantic-split",
        error instanceof Error ? error.message : String(error),
      ),
    );
  }

  return runSuggestSemanticSplitCommand(target, {
    format,
    ...(maxContextBytes ? { maxContextBytes } : {}),
    ...(maxSourceBytes ? { maxSourceBytes } : {}),
  });
}

function runSuggestMetadata(
  values: CliValues,
  target: string,
  targetProvided: boolean,
): Promise<number> {
  if (!targetProvided) {
    return Promise.resolve(
      usageError(
        "suggest-metadata",
        "suggest-metadata requires a target file.",
      ),
    );
  }

  const format = values.json
    ? "json"
    : (stringValue(values.format) ??
      COMMAND_DEFAULT_FORMATS["suggest-metadata"]);
  if (format !== "prompt" && format !== "json") {
    return Promise.resolve(
      usageError("suggest-metadata", "--format must be either prompt or json."),
    );
  }

  const owner = stringValue(values.owner)?.trim();
  return runSuggestMetadataCommand(target, {
    format,
    ...(owner ? { owner } : {}),
  });
}

function runInspect(values: CliValues, target: string): Promise<number> {
  const format = values.json
    ? "json"
    : (stringValue(values.format) ?? COMMAND_DEFAULT_FORMATS.inspect);
  if (format !== "text" && format !== "json") {
    return Promise.resolve(
      usageError("inspect", "--format must be either text or json."),
    );
  }
  const lines = stringValue(values.lines);

  return runInspectCommand(target, {
    format,
    ...(lines ? { lines } : {}),
  });
}

function usageError(
  command: CommandName,
  message: string,
): typeof CLI_EXIT.userError {
  console.error(message);
  console.error(`Run \`renma ${command} --help\` for usage.`);
  return CLI_EXIT.userError;
}

function globalUsageError(message: string): typeof CLI_EXIT.userError {
  console.error(message);
  console.error("Run `renma --help` for usage.");
  return CLI_EXIT.userError;
}

function configOverrides(values: CliValues): ConfigOverrides {
  const configPath = stringValue(values.config);
  return configPath ? { configPath } : {};
}

export function comparisonRefs(
  values: { from?: unknown; base?: unknown; to?: unknown },
  command: "diff" | "ci-report",
): { fromRef: string; toRef: string } | { error: string } {
  const fromProvided = values.from !== undefined;
  const baseProvided = values.base !== undefined;
  if (fromProvided && baseProvided) {
    return { error: "Use either --from or --base, not both." };
  }

  const fromRef = stringValue(values.from) ?? stringValue(values.base);
  if (!fromRef?.trim()) {
    return {
      error: `${command} requires a comparison baseline via --from <ref> or --base <ref>.`,
    };
  }
  const toRef = stringValue(values.to) ?? "HEAD";
  if (!toRef.trim()) return { error: "--to requires a non-empty ref." };
  return { fromRef, toRef };
}

// path.resolve would discard a trailing separator, "." or ".." before
// the file reader could distinguish a directory request from a filename.
function hasDirectorySuffix(value: string): boolean {
  const native = path.sep === "\\" ? value.replaceAll("\\", "/") : value;
  return /\/(?:\.{1,2})?$/u.test(native);
}

function validateCommandInvocation(
  spec: CommandSpec,
  context: CommandExecutionContext,
): string | undefined {
  const allowedOptions = new Set<string>(spec.optionNames);
  for (const option of Object.keys(context.values)) {
    if (option === "version" || allowedOptions.has(option)) continue;
    return `${spec.name} does not support --${option}.`;
  }

  for (const [option, value] of Object.entries(context.values)) {
    const entries = Array.isArray(value) ? value : [value];
    if (entries.some((entry) => typeof entry === "string" && !entry.trim())) {
      return `--${option} requires a non-empty value.`;
    }
  }

  const positionalCount =
    context.positionals.length === 0 ? 0 : context.positionals.length - 1;
  const contract = spec.positionals;
  if (positionalCount < contract.minPositionals) {
    return (
      contract.missingPositionalsMessage ??
      `${spec.name} requires ${contract.minPositionals} positional argument(s).`
    );
  }
  if (positionalCount > contract.maxPositionals) {
    const unexpected = context.positionals[contract.maxPositionals + 1];
    return `${spec.name} received unexpected positional argument${
      unexpected ? ` "${unexpected}"` : ""
    }.`;
  }
  if (
    (spec.name === "diff" || spec.name === "ci-report") &&
    context.target === ""
  ) {
    return "Expected a non-empty repository directory.";
  }
  if (
    (spec.name === "inspect" ||
      spec.name === "suggest-metadata" ||
      spec.name === "suggest-semantic-split") &&
    hasDirectorySuffix(context.target)
  ) {
    return "Target must end in a filename.";
  }
  const config = stringValue(context.values.config);
  if (config && hasDirectorySuffix(config)) {
    return "--config must end in a filename.";
  }
  return undefined;
}

function expectedReadableTargetError(
  label: string,
  includeLineErrors: boolean,
): NonNullable<CommandSpec["expectedError"]> {
  return ({ target }, error): string | undefined => {
    if (
      includeLineErrors &&
      error instanceof Error &&
      error.message.startsWith("--lines ")
    ) {
      return error.message;
    }
    const code = nodeErrorCode(error);
    if (code === "ENOENT") {
      return `Could not read ${label} target ${target}: file does not exist.`;
    }
    if (code === "ENOTDIR") {
      return `Could not read ${label} target ${target}: a path component is not a directory.`;
    }
    if (code === "EISDIR") {
      return `Could not read ${label} target ${target}: target is a directory.`;
    }
    if (code === "EACCES" || code === "EPERM") {
      return `Could not read ${label} target ${target}: target is not readable.`;
    }
    return undefined;
  };
}

function nodeErrorCode(error: unknown): string | undefined {
  return error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

function isUserTargetFileError(error: unknown): boolean {
  const code = nodeErrorCode(error);
  return (
    code === "EACCES" ||
    code === "EEXIST" ||
    code === "EISDIR" ||
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    code === "EPERM"
  );
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringListValue(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? [value]
      : [];
  return values
    .flatMap((item) => item.split(","))
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseSeverity(value: string | undefined): Severity | undefined {
  if (
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "critical"
  )
    return value;
  return undefined;
}

function parseOptionalPositiveInt(
  value: string | undefined,
  name: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!/^[1-9]\d*$/.test(value)) {
    throw new ConfigError(`${name} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new ConfigError(`${name} must be a positive integer.`);
  }
  return parsed;
}
