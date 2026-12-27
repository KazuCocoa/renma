import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";

import { bom, formatBomMarkdown } from "../src/commands/bom.js";
import { buildExecutionContract } from "../src/commands/execution-contract.js";
import {
  BUILT_IN_EXECUTABLE_DEPENDENCY_ANALYZERS,
  collectExecutableDependencyCandidates,
} from "../src/executable-dependency-analyzer.js";
import { JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER } from "../src/executable-dependency-js-ts.js";
import { PYTHON_EXECUTABLE_DEPENDENCY_ANALYZER } from "../src/executable-dependency-python.js";
import { SHELL_EXECUTABLE_DEPENDENCY_ANALYZER } from "../src/executable-dependency-shell.js";
import { POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER } from "../src/executable-dependency-powershell.js";
import { BATCH_EXECUTABLE_DEPENDENCY_ANALYZER } from "../src/executable-dependency-batch.js";
import {
  canonicalExecutableDependencyGraphEdges,
  resolveExecutableDependencies,
} from "../src/executable-dependency-resolution.js";
import { buildExecutableSurfaceDiff } from "../src/executable-surface-diff.js";
import {
  evaluateExecutableSurfaceCiPolicy,
  EXECUTABLE_SURFACE_CI_MATCH_IDS,
} from "../src/executable-surface-ci-policy.js";
import { parseDocument } from "../src/markdown.js";
import { collectRepositorySnapshot } from "../src/repository-evidence.js";
import {
  formatExecutableSurfaceInventoryText,
  formatJson,
  formatText,
} from "../src/report.js";
import { scan } from "../src/scanner.js";
import type { Artifact } from "../src/types/artifact.js";

test("built-in analyzer registry is fixed, ordered, and extension bounded", () => {
  assert.deepEqual(
    BUILT_IN_EXECUTABLE_DEPENDENCY_ANALYZERS.map((analyzer) => analyzer.id),
    ["js-ts", "python", "shell", "powershell", "batch"],
  );
  for (const extension of [".js", ".mjs", ".ts", ".mts", ".cts"]) {
    assert.equal(
      JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      true,
    );
  }
  for (const extension of [".cjs", ".jsx", ".tsx", ".py", ".rb"]) {
    assert.equal(
      JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      false,
    );
  }
  assert.equal(
    PYTHON_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
      path: "tools/check.py",
      contentClassification: "text",
    }),
    true,
  );
  for (const extension of [".pyi", ".pyc", ".js"]) {
    assert.equal(
      PYTHON_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      false,
    );
  }
  assert.equal(
    PYTHON_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
      path: "tools/check.py",
      contentClassification: "binary",
    }),
    false,
  );
  for (const extension of [".sh", ".bash"]) {
    assert.equal(
      SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      true,
    );
  }
  for (const extension of [".zsh", ".fish", ".command", ".js"]) {
    assert.equal(
      SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      false,
    );
  }
  assert.equal(
    SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
      path: "tools/check.sh",
      contentClassification: "binary",
    }),
    false,
  );
  assert.equal(
    POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
      path: "tools/check.ps1",
      contentClassification: "text",
    }),
    true,
  );
  for (const extension of [".psm1", ".psd1", ".sh", ".cmd"]) {
    assert.equal(
      POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      false,
    );
  }
  for (const extension of [".bat", ".cmd"]) {
    assert.equal(
      BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      true,
    );
  }
  for (const extension of [".ps1", ".btm", ".sh"]) {
    assert.equal(
      BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
        path: `tools/check${extension}`,
        contentClassification: "text",
      }),
      false,
    );
  }
  assert.equal(
    BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.supports({
      path: "tools/check.cmd",
      contentClassification: "binary",
    }),
    false,
  );
});

test("shell collector recognizes only bounded static relative execution and source forms", () => {
  const content = [
    "./direct.sh",
    "bash ./bash-helper.sh",
    "sh '../shared/sh-helper.sh'",
    'source "./lib.sh"',
    ". './dot-lib.bash'",
    '"./quoted.sh" --check',
    "./direct.sh",
    "bash $HELPER",
    'sh "${HELPER}"',
    "source $(helper_path)",
    ". `helper_path`",
    "bash /opt/vendor/external.sh",
    "source https://example.com/external.sh",
    "helper.sh",
    "bash -e ./option-helper.sh",
    "env bash ./env-helper.sh",
    "# ./comment.sh",
    "echo ./argument.sh",
    '"./quoted.sh"suffix',
  ].join("\n");
  const first = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/check.sh",
    content,
  });
  const second = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/check.sh",
    content,
  });

  assert.deepEqual(second, first);
  assert.deepEqual(
    first.map((candidate) => ({
      line: candidate.line,
      relation: candidate.relation,
      rawSpecifier: candidate.rawSpecifier,
      targets: candidate.normalizedTargetCandidates,
      unsafe: candidate.unsafe,
    })),
    [
      {
        line: 1,
        relation: "static-execution",
        rawSpecifier: "./direct.sh",
        targets: ["tools/sub/direct.sh"],
        unsafe: false,
      },
      {
        line: 2,
        relation: "static-execution",
        rawSpecifier: "./bash-helper.sh",
        targets: ["tools/sub/bash-helper.sh"],
        unsafe: false,
      },
      {
        line: 3,
        relation: "static-execution",
        rawSpecifier: "../shared/sh-helper.sh",
        targets: ["tools/shared/sh-helper.sh"],
        unsafe: false,
      },
      {
        line: 4,
        relation: "static-source",
        rawSpecifier: "./lib.sh",
        targets: ["tools/sub/lib.sh"],
        unsafe: false,
      },
      {
        line: 5,
        relation: "static-source",
        rawSpecifier: "./dot-lib.bash",
        targets: ["tools/sub/dot-lib.bash"],
        unsafe: false,
      },
      {
        line: 6,
        relation: "static-execution",
        rawSpecifier: "./quoted.sh",
        targets: ["tools/sub/quoted.sh"],
        unsafe: false,
      },
      {
        line: 7,
        relation: "static-execution",
        rawSpecifier: "./direct.sh",
        targets: ["tools/sub/direct.sh"],
        unsafe: false,
      },
    ],
  );
  assert.ok(first.every((candidate) => candidate.snippet.length <= 240));
});

test("shell collector skips heredoc, multiline literal, and continued data regions", () => {
  const content = [
    "cat <<'EOF'",
    "./heredoc-worker.sh",
    "source ./heredoc-lib.sh",
    "EOF",
    "cat <<-TAB_EOF",
    "\t./tab-heredoc-worker.sh",
    "\tTAB_EOF",
    "payload='",
    "./single-quoted-worker.sh",
    "'",
    'payload="',
    "bash ./double-quoted-worker.sh",
    '"',
    "printf '%s\\n' \\",
    "./continued-argument.sh",
    "./real-worker.sh",
  ].join("\n");

  const candidates = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.sh",
    content,
  });

  assert.deepEqual(
    candidates.map((candidate) => ({
      line: candidate.line,
      rawSpecifier: candidate.rawSpecifier,
      relation: candidate.relation,
    })),
    [
      {
        line: 16,
        rawSpecifier: "./real-worker.sh",
        relation: "static-execution",
      },
    ],
  );
});

test("shell collector ignores arithmetic shifts and resumes with later commands", () => {
  const content = [
    "mask=$((1 << 2))",
    "((mask <<= 1))",
    "multiline=$((",
    "1 << ./arithmetic-data.sh",
    "))",
    "./real-worker.sh",
    "source ./real-lib.sh",
    "cat <<'EOF'",
    "./heredoc-only.sh",
    "EOF",
  ].join("\n");

  const candidates = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.sh",
    content,
  });

  assert.deepEqual(
    candidates.map((candidate) => ({
      line: candidate.line,
      rawSpecifier: candidate.rawSpecifier,
      relation: candidate.relation,
    })),
    [
      {
        line: 6,
        rawSpecifier: "./real-worker.sh",
        relation: "static-execution",
      },
      {
        line: 7,
        rawSpecifier: "./real-lib.sh",
        relation: "static-source",
      },
    ],
  );
});

test("shell collector treats here-strings as non-heredoc data", () => {
  const content = [
    'read -r value <<< "./here-string-only.sh"',
    "./real-worker.sh",
    "source ./real-lib.sh",
  ].join("\n");

  const candidates = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.sh",
    content,
  });

  assert.deepEqual(
    candidates.map((candidate) => ({
      line: candidate.line,
      rawSpecifier: candidate.rawSpecifier,
      relation: candidate.relation,
    })),
    [
      {
        line: 2,
        rawSpecifier: "./real-worker.sh",
        relation: "static-execution",
      },
      {
        line: 3,
        rawSpecifier: "./real-lib.sh",
        relation: "static-source",
      },
    ],
  );
});

test("an unsupported dynamic heredoc delimiter fails closed for later topology", () => {
  for (const content of [
    "cat <<$DELIMITER\n./not-a-command.sh\n$DELIMITER\n./later.sh\n",
    "cat <<EOF#suffix\n./not-a-command.sh\nEOF#suffix\n./later.sh\n",
  ]) {
    const candidates = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
      path: "tools/check.sh",
      content,
    });

    assert.deepEqual(candidates, []);
  }
});

test("shell collector retains repository-escape evidence without inventing a target", () => {
  const [candidate] = SHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.sh",
    content: "bash ../../outside.sh\n",
  });

  assert.equal(candidate?.unsafe, true);
  assert.deepEqual(candidate?.normalizedTargetCandidates, []);
});

test("PowerShell collector recognizes bounded execution, dot-source, and PSScriptRoot forms", () => {
  const content = [
    ".\\direct.ps1",
    "& .\\call.ps1",
    '& ".\\quoted.ps1"',
    "& '.\\single-quoted.ps1'",
    "pwsh -File .\\pwsh-file.ps1",
    "powershell -File ..\\shared\\windows.ps1",
    ". .\\lib.ps1",
    '. "$PSScriptRoot\\root-lib.ps1"',
    '& "$PSScriptRoot\\..\\shared\\anchor.ps1"',
    "& .\\call.ps1",
    "& $helper",
    '& "$dir\\dynamic.ps1"',
    '& "$(Get-Path)\\dynamic.ps1"',
    "Invoke-Expression $command",
    "Get-Command helper",
    "helper.ps1",
    "<#",
    "& .\\block-comment.ps1",
    "#>",
    "$single = @'",
    ".\\single-here-string.ps1",
    "'@",
    '$double = @"',
    "& .\\double-here-string.ps1",
    '"@',
    '$multiline = "',
    ".\\multiline-data.ps1",
    '"',
    "Write-Output `",
    ".\\continued-data.ps1",
    ".\\after-data.ps1",
  ].join("\n");
  const first = POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/entry.ps1",
    content,
  });
  const second = POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/entry.ps1",
    content,
  });

  assert.deepEqual(second, first);
  assert.deepEqual(
    first.map((candidate) => ({
      line: candidate.line,
      relation: candidate.relation,
      rawSpecifier: candidate.rawSpecifier,
      targets: candidate.normalizedTargetCandidates,
    })),
    [
      {
        line: 1,
        relation: "static-execution",
        rawSpecifier: ".\\direct.ps1",
        targets: ["tools/sub/direct.ps1"],
      },
      {
        line: 2,
        relation: "static-execution",
        rawSpecifier: ".\\call.ps1",
        targets: ["tools/sub/call.ps1"],
      },
      {
        line: 3,
        relation: "static-execution",
        rawSpecifier: ".\\quoted.ps1",
        targets: ["tools/sub/quoted.ps1"],
      },
      {
        line: 4,
        relation: "static-execution",
        rawSpecifier: ".\\single-quoted.ps1",
        targets: ["tools/sub/single-quoted.ps1"],
      },
      {
        line: 5,
        relation: "static-execution",
        rawSpecifier: ".\\pwsh-file.ps1",
        targets: ["tools/sub/pwsh-file.ps1"],
      },
      {
        line: 6,
        relation: "static-execution",
        rawSpecifier: "..\\shared\\windows.ps1",
        targets: ["tools/shared/windows.ps1"],
      },
      {
        line: 7,
        relation: "static-source",
        rawSpecifier: ".\\lib.ps1",
        targets: ["tools/sub/lib.ps1"],
      },
      {
        line: 8,
        relation: "static-source",
        rawSpecifier: "$PSScriptRoot\\root-lib.ps1",
        targets: ["tools/sub/root-lib.ps1"],
      },
      {
        line: 9,
        relation: "static-execution",
        rawSpecifier: "$PSScriptRoot\\..\\shared\\anchor.ps1",
        targets: ["tools/shared/anchor.ps1"],
      },
      {
        line: 10,
        relation: "static-execution",
        rawSpecifier: ".\\call.ps1",
        targets: ["tools/sub/call.ps1"],
      },
      {
        line: 31,
        relation: "static-execution",
        rawSpecifier: ".\\after-data.ps1",
        targets: ["tools/sub/after-data.ps1"],
      },
    ],
  );
  assert.ok(first.every((candidate) => candidate.snippet.length <= 240));
});

test("PowerShell repository escapes remain unsafe and duplicate occurrences stay auditable", () => {
  const candidates = POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/entry.ps1",
    content: [
      '& "$PSScriptRoot\\..\\..\\outside.ps1"',
      "& .\\repeat.ps1",
      "& .\\repeat.ps1",
    ].join("\n"),
  });
  assert.equal(candidates[0]?.unsafe, true);
  assert.deepEqual(candidates[0]?.normalizedTargetCandidates, []);
  const dependencies = resolveExecutableDependencies(
    candidates,
    new Map([["tools/repeat.ps1", "parsed"]]),
    new Map([["tools/repeat.ps1", "repository-tool"]]),
  );
  assert.deepEqual(
    dependencies.map(({ resolution, occurrenceOrdinal }) => ({
      resolution,
      occurrenceOrdinal,
    })),
    [
      { resolution: "unsafe", occurrenceOrdinal: 1 },
      { resolution: "resolved", occurrenceOrdinal: 1 },
      { resolution: "resolved", occurrenceOrdinal: 2 },
    ],
  );
  assert.deepEqual(canonicalExecutableDependencyGraphEdges(dependencies), [
    {
      sourcePath: "tools/entry.ps1",
      normalizedTarget: "tools/repeat.ps1",
    },
  ]);
});

test("PowerShell grammar casing is ignored without folding repository path casing", () => {
  const candidates = POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/Entry.PS1",
    content: [
      '& "$psscriptroot\\Worker.PS1"',
      '& "$PSSCRIPTROOT\\worker.ps1"',
      "PWSH -fIlE .\\Mixed.Ps1",
      '& "$SCRIPTROOT\\arbitrary.ps1"',
      '& "${PSScriptRoot}\\braced.ps1"',
      '& "$psscriptrootExtra\\prefixed.ps1"',
      '& "$PSSCRIPTROOT\\$(Get-Path).ps1"',
    ].join("\n"),
  });

  assert.deepEqual(
    candidates.map(({ rawSpecifier, normalizedTargetCandidates }) => ({
      rawSpecifier,
      target: normalizedTargetCandidates[0],
    })),
    [
      {
        rawSpecifier: "$psscriptroot\\Worker.PS1",
        target: "tools/Worker.PS1",
      },
      {
        rawSpecifier: "$PSSCRIPTROOT\\worker.ps1",
        target: "tools/worker.ps1",
      },
      {
        rawSpecifier: ".\\Mixed.Ps1",
        target: "tools/Mixed.Ps1",
      },
    ],
  );

  assert.deepEqual(
    resolveExecutableDependencies(
      candidates.slice(0, 2),
      new Map([["tools/Worker.PS1", "parsed"]]),
      new Map([["tools/Worker.PS1", "repository-tool"]]),
    ).map(({ normalizedTarget, resolution }) => ({
      normalizedTarget,
      resolution,
    })),
    [
      { normalizedTarget: "tools/Worker.PS1", resolution: "resolved" },
      { normalizedTarget: "tools/worker.ps1", resolution: "missing" },
    ],
  );
});

test("a PowerShell data statement fails closed for later topology", () => {
  const candidates = POWERSHELL_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/entry.ps1",
    content: [
      ".\\before-data.ps1",
      "data Messages {",
      "  .\\data-only.ps1",
      "}",
      ".\\after-data.ps1",
    ].join("\n"),
  });

  assert.deepEqual(
    candidates.map((candidate) => candidate.rawSpecifier),
    [".\\before-data.ps1"],
  );
});

test("batch collector recognizes bounded direct, call, cmd, and percent-dp0 forms", () => {
  const content = [
    ".\\direct.bat",
    ".\\direct.cmd",
    "call .\\called.bat",
    "call .\\called.cmd",
    'call ".\\quoted.bat"',
    'cmd /c ".\\nested.cmd"',
    'call "%~dp0anchored.bat"',
    '"%~dp0..\\shared\\anchored.cmd"',
    "@call .\\called.cmd",
    "call %HELPER%",
    "call !HELPER!",
    "call :localLabel",
    "cmd /c %COMMAND%",
    "helper.cmd",
    "REM call .\\comment.bat",
    ":: .\\comment.cmd",
    "echo argument ^",
    ".\\continued-data.cmd",
    ".\\after-data.cmd",
  ].join("\n");
  const first = BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/entry.cmd",
    content,
  });
  const second = BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/entry.cmd",
    content,
  });

  assert.deepEqual(second, first);
  assert.deepEqual(
    first.map((candidate) => ({
      line: candidate.line,
      rawSpecifier: candidate.rawSpecifier,
      target: candidate.normalizedTargetCandidates[0],
      relation: candidate.relation,
    })),
    [
      {
        line: 1,
        rawSpecifier: ".\\direct.bat",
        target: "tools/sub/direct.bat",
        relation: "static-execution",
      },
      {
        line: 2,
        rawSpecifier: ".\\direct.cmd",
        target: "tools/sub/direct.cmd",
        relation: "static-execution",
      },
      {
        line: 3,
        rawSpecifier: ".\\called.bat",
        target: "tools/sub/called.bat",
        relation: "static-execution",
      },
      {
        line: 4,
        rawSpecifier: ".\\called.cmd",
        target: "tools/sub/called.cmd",
        relation: "static-execution",
      },
      {
        line: 5,
        rawSpecifier: ".\\quoted.bat",
        target: "tools/sub/quoted.bat",
        relation: "static-execution",
      },
      {
        line: 6,
        rawSpecifier: ".\\nested.cmd",
        target: "tools/sub/nested.cmd",
        relation: "static-execution",
      },
      {
        line: 7,
        rawSpecifier: "%~dp0anchored.bat",
        target: "tools/sub/anchored.bat",
        relation: "static-execution",
      },
      {
        line: 8,
        rawSpecifier: "%~dp0..\\shared\\anchored.cmd",
        target: "tools/shared/anchored.cmd",
        relation: "static-execution",
      },
      {
        line: 9,
        rawSpecifier: ".\\called.cmd",
        target: "tools/sub/called.cmd",
        relation: "static-execution",
      },
      {
        line: 19,
        rawSpecifier: ".\\after-data.cmd",
        target: "tools/sub/after-data.cmd",
        relation: "static-execution",
      },
    ],
  );
});

test("batch repository escapes remain unsafe and duplicate occurrences stay auditable", () => {
  const candidates = BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/entry.cmd",
    content: [
      'call "%~dp0..\\..\\outside.cmd"',
      "call .\\repeat.cmd",
      "call .\\repeat.cmd",
    ].join("\n"),
  });
  assert.equal(candidates[0]?.unsafe, true);
  assert.deepEqual(candidates[0]?.normalizedTargetCandidates, []);
  const dependencies = resolveExecutableDependencies(
    candidates,
    new Map([["tools/repeat.cmd", "parsed"]]),
    new Map([["tools/repeat.cmd", "repository-tool"]]),
  );
  assert.deepEqual(
    dependencies.map(({ resolution, occurrenceOrdinal }) => ({
      resolution,
      occurrenceOrdinal,
    })),
    [
      { resolution: "unsafe", occurrenceOrdinal: 1 },
      { resolution: "resolved", occurrenceOrdinal: 1 },
      { resolution: "resolved", occurrenceOrdinal: 2 },
    ],
  );
  assert.deepEqual(canonicalExecutableDependencyGraphEdges(dependencies), [
    {
      sourcePath: "tools/entry.cmd",
      normalizedTarget: "tools/repeat.cmd",
    },
  ]);
});

test("batch grammar casing is ignored without folding repository path casing", () => {
  const candidates = BATCH_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/Entry.CMD",
    content: [
      "CALL .\\Worker.CMD",
      "CMD /C .\\Runner.BAT",
      'call "%~DP0Anchored.CmD"',
      'CaLl "%~dP0Mixed.BaT"',
      'call "%OTHER%\\arbitrary.CMD"',
      'call "%~DP0%HELPER%.CMD"',
    ].join("\n"),
  });

  assert.deepEqual(
    candidates.map(({ rawSpecifier, normalizedTargetCandidates }) => ({
      rawSpecifier,
      target: normalizedTargetCandidates[0],
    })),
    [
      { rawSpecifier: ".\\Worker.CMD", target: "tools/Worker.CMD" },
      { rawSpecifier: ".\\Runner.BAT", target: "tools/Runner.BAT" },
      {
        rawSpecifier: "%~DP0Anchored.CmD",
        target: "tools/Anchored.CmD",
      },
      { rawSpecifier: "%~dP0Mixed.BaT", target: "tools/Mixed.BaT" },
    ],
  );
});

test("JS and TypeScript collector recognizes only bounded static declarations", () => {
  const content = [
    'import "./side.js";',
    "import value from '../default.mjs'",
    'import { value } from "./named.ts";',
    "import * as helper",
    '  from "./namespace.mts"',
    'export { value } from "./named-export.cts";',
    "export *",
    '  from "./star.cjs"',
    'import data from "./data.py" with { type: "json" };',
    'import shell from "./run.sh";',
    'import bash from "./run.bash";',
    '// import "./comment.js";',
    '/* export * from "./block.js"; */',
    "const text = 'import \"./string.js\"';",
    'const template = `import "./template.js"`;',
    'const escaped = "quote \\" import \\"./escaped.js\\"";',
    "import.meta.url;",
    'import("./dynamic.js");',
    'require("./required.cjs");',
    'import packageName from "package-name";',
    'import fs from "node:fs";',
    'import absolute from "/absolute.js";',
    'import query from "./query.js?mode=test";',
    'import fragment from "./fragment.js#part";',
    'import type { Value } from "./types.ts";',
    'export type { Value } from "./types.ts";',
    'import Value = require("./assignment.js");',
    'import extensionless from "./extensionless";',
  ].join("\n");
  const candidates = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/sub/check.ts",
    content,
  });

  assert.deepEqual(
    candidates.map((candidate) => ({
      relation: candidate.relation,
      rawSpecifier: candidate.rawSpecifier,
      targets: candidate.normalizedTargetCandidates,
    })),
    [
      {
        relation: "static-import",
        rawSpecifier: "./side.js",
        targets: ["tools/sub/side.js"],
      },
      {
        relation: "static-import",
        rawSpecifier: "../default.mjs",
        targets: ["tools/default.mjs"],
      },
      {
        relation: "static-import",
        rawSpecifier: "./named.ts",
        targets: ["tools/sub/named.ts"],
      },
      {
        relation: "static-import",
        rawSpecifier: "./namespace.mts",
        targets: ["tools/sub/namespace.mts"],
      },
      {
        relation: "static-reexport",
        rawSpecifier: "./named-export.cts",
        targets: ["tools/sub/named-export.cts"],
      },
      {
        relation: "static-reexport",
        rawSpecifier: "./star.cjs",
        targets: ["tools/sub/star.cjs"],
      },
      {
        relation: "static-import",
        rawSpecifier: "./data.py",
        targets: ["tools/sub/data.py"],
      },
      {
        relation: "static-import",
        rawSpecifier: "./run.sh",
        targets: ["tools/sub/run.sh"],
      },
      {
        relation: "static-import",
        rawSpecifier: "./run.bash",
        targets: ["tools/sub/run.bash"],
      },
    ],
  );
  assert.deepEqual(
    candidates.map((candidate) => candidate.line),
    [1, 2, 3, 4, 6, 7, 9, 10, 11],
  );
  assert.ok(candidates.every((candidate) => candidate.snippet.length <= 240));
});

test("JS and TypeScript collector excludes only pure inline type-only named clauses", () => {
  const typeOnlyDeclarations = [
    'import { type Foo } from "./one-import.ts";',
    'import { type Foo, type Bar as Alias } from "./many-imports.ts";',
    'export { type Foo } from "./one-export.ts";',
    'export { type Foo, type Bar as Alias } from "./many-exports.ts";',
    [
      "import {",
      "  type Foo,",
      "  type Bar as Alias,",
      '} from "./multiline-import.ts";',
    ].join("\n"),
    [
      "export {",
      "  type Foo,",
      "  type Bar as Alias,",
      '} from "./multiline-export.ts";',
    ].join("\n"),
  ];
  for (const content of typeOnlyDeclarations) {
    assert.deepEqual(
      JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
        path: "tools/check.ts",
        content,
      }),
      [],
    );
  }

  const runtimeDeclarations = [
    'import { type Foo, runtimeValue } from "./mixed-import.ts";',
    'export { type Foo, runtimeValue } from "./mixed-export.ts";',
    'import runtimeDefault, { type Foo } from "./default-import.ts";',
    'import * as runtimeNamespace from "./namespace-import.ts";',
    'import { type } from "./literal-type.ts";',
    'import { type as renamed } from "./renamed-type.ts";',
  ].join("\n");
  const first = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.ts",
    content: runtimeDeclarations,
  });
  const second = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.ts",
    content: runtimeDeclarations,
  });
  assert.deepEqual(
    first.map((candidate) => [candidate.relation, candidate.rawSpecifier]),
    [
      ["static-import", "./mixed-import.ts"],
      ["static-reexport", "./mixed-export.ts"],
      ["static-import", "./default-import.ts"],
      ["static-import", "./namespace-import.ts"],
      ["static-import", "./literal-type.ts"],
      ["static-import", "./renamed-type.ts"],
    ],
  );
  assert.deepEqual(first, second);
});

test("a default binding named type is a runtime import, even before a named or namespace clause", () => {
  const content = [
    'import type from "./default.js";',
    'import type, { value } from "./named.js";',
    'import type /* default */ , * as ns from "./namespace.js";',
    'import type from from "./type-named-from.js";',
    'import type Foo from "./type-only.js";',
    'import type * as Types from "./types.js";',
    'export type { Foo } from "./export-types.js";',
  ].join("\n");
  const candidates = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.ts",
    content,
  });
  assert.deepEqual(
    candidates.map(({ line, relation, rawSpecifier }) => [
      line,
      relation,
      rawSpecifier,
    ]),
    [
      [1, "static-import", "./default.js"],
      [2, "static-import", "./named.js"],
      [3, "static-import", "./namespace.js"],
    ],
  );
});

test("JS and TypeScript normalization rejects repository escape without substitution", () => {
  const candidates = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.mjs",
    content: ['import "../../../outside.js";', 'import "./exact.js";'].join(
      "\n",
    ),
  });
  assert.equal(candidates[0]?.unsafe, true);
  assert.deepEqual(candidates[0]?.normalizedTargetCandidates, []);
  assert.deepEqual(candidates[1]?.normalizedTargetCandidates, [
    "tools/exact.js",
  ]);
});

test("Python collector recognizes explicit relative modules and imported module names", () => {
  const content = [
    "from .helper import run",
    "from ..shared.helper import run",
    "from . import helper",
    "from . import helper as helper_alias, parser",
    "from . import (",
    "  alpha,",
    "  beta as beta_alias,",
    ")",
    "from . import gamma, \\",
    "  delta",
    "# from .comment import nope",
    'text = "from .string import nope"',
    "other = '''from .triple import nope'''",
    "import helper",
    "import package.helper",
    "from package.helper import run",
    "importlib.import_module(name)",
    "__import__(name)",
  ].join("\n");
  const candidates = PYTHON_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/setup/check.py",
    content,
  });

  assert.deepEqual(
    candidates.map((candidate) => candidate.rawSpecifier),
    [
      ".helper",
      "..shared.helper",
      ".helper",
      ".helper",
      ".parser",
      ".alpha",
      ".beta",
      ".gamma",
      ".delta",
    ],
  );
  assert.deepEqual(candidates[0]?.normalizedTargetCandidates, [
    "tools/setup/helper.py",
    "tools/setup/helper/__init__.py",
  ]);
  assert.deepEqual(candidates[1]?.normalizedTargetCandidates, [
    "tools/shared/helper.py",
    "tools/shared/helper/__init__.py",
  ]);
  assert.deepEqual(
    candidates.map((candidate) => candidate.line),
    [1, 2, 3, 4, 4, 5, 5, 9, 9],
  );
});

test("generic resolver preserves ambiguity, scope, unavailable state, and ordinals", () => {
  const candidates = [
    pythonCandidate("tools/check.py", ".helper", [
      "tools/helper.py",
      "tools/helper/__init__.py",
    ]),
    pythonCandidate("tools/check.py", ".missing", [
      "tools/missing.py",
      "tools/missing/__init__.py",
    ]),
    pythonCandidate("tools/check.py", ".outside", [], true),
    pythonCandidate("tools/check.py", ".not_inventory", [
      "tools/not_inventory.py",
    ]),
    pythonCandidate("tools/check.py", ".noncanonical", [
      "contexts/scripts/noncanonical.py",
    ]),
    pythonCandidate("tools/check.py", ".excluded", ["tools/excluded.py"]),
    pythonCandidate("tools/check.py", ".repeat", ["tools/repeat.py"]),
    pythonCandidate("tools/check.py", ".repeat", ["tools/repeat.py"]),
  ];
  const dependencies = resolveExecutableDependencies(
    candidates,
    new Map([
      ["tools/helper.py", "parsed"],
      ["tools/helper/__init__.py", "parsed"],
      ["tools/not_inventory.py", "parsed"],
      ["contexts/scripts/noncanonical.py", "parsed"],
      ["tools/excluded.py", "excluded"],
      ["tools/repeat.py", "parsed"],
    ]),
    new Map([
      ["contexts/scripts/noncanonical.py", "noncanonical"],
      ["tools/repeat.py", "repository-tool"],
    ]),
  );

  assert.deepEqual(
    Object.fromEntries(
      dependencies.map((dependency) => [
        dependency.rawSpecifier,
        dependency.resolution,
      ]),
    ),
    {
      ".helper": "ambiguous",
      ".missing": "missing",
      ".outside": "unsafe",
      ".not_inventory": "not-inventory",
      ".noncanonical": "noncanonical",
      ".excluded": "excluded",
      ".repeat": "resolved",
    },
  );
  assert.equal(
    dependencies.find((dependency) => dependency.rawSpecifier === ".excluded")
      ?.targetPathState,
    "excluded",
  );
  // Exact duplicate evidence is the only evidence deduplicated.
  assert.equal(
    dependencies.filter((dependency) => dependency.rawSpecifier === ".repeat")
      .length,
    1,
  );
});

test("repeated dependency declarations retain stable occurrence ordinals", () => {
  const candidates = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
    path: "tools/check.mjs",
    content: 'import "./helper.mjs";\nimport "./helper.mjs";\n',
  });
  const dependencies = resolveExecutableDependencies(
    candidates,
    new Map([["tools/helper.mjs", "parsed"]]),
    new Map([["tools/helper.mjs", "repository-tool"]]),
  );
  assert.deepEqual(
    dependencies.map((dependency) => dependency.occurrenceOrdinal),
    [1, 2],
  );
});

test("identical same-line JS declarations retain separate public evidence rows", () => {
  for (const [content, relation] of [
    ['import "./helper.mjs"; import "./helper.mjs";', "static-import"],
    [
      'export * from "./helper.mjs"; export * from "./helper.mjs";',
      "static-reexport",
    ],
  ] as const) {
    const candidates = JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
      path: "tools/check.mjs",
      content,
    });
    const dependencies = resolveExecutableDependencies(
      candidates,
      new Map([["tools/helper.mjs", "parsed"]]),
      new Map([["tools/helper.mjs", "repository-tool"]]),
    );
    assert.equal(candidates.length, 2);
    assert.deepEqual(
      dependencies.map((dependency) => ({
        line: dependency.line,
        relation: dependency.relation,
        occurrenceOrdinal: dependency.occurrenceOrdinal,
        exposesPrivateOffset: Object.hasOwn(dependency, "declarationOffset"),
      })),
      [
        {
          line: 1,
          relation,
          occurrenceOrdinal: 1,
          exposesPrivateOffset: false,
        },
        {
          line: 1,
          relation,
          occurrenceOrdinal: 2,
          exposesPrivateOffset: false,
        },
      ],
    );
  }
});

test("shell dependency evidence propagates through graph reachability and semantic diff", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-shell-dependency-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "skills", "demo"), { recursive: true });
  await mkdir(path.join(root, "tools"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "demo", "SKILL.md"),
    [
      "---",
      "name: demo",
      "description: Check shell dependencies. Use when static execution evidence needs review.",
      "---",
      "# Demo",
      "```sh",
      "bash tools/entry.sh",
      "```",
    ].join("\n"),
  );
  await writeFile(path.join(root, "tools", "entry.sh"), "#!/bin/sh\n");
  await writeFile(path.join(root, "tools", "lib.sh"), "#!/bin/sh\n");
  await writeFile(path.join(root, "tools", "worker.sh"), "#!/bin/sh\n");
  await writeFile(path.join(root, "tools", "heredoc-only.sh"), "#!/bin/sh\n");
  await writeFile(
    path.join(root, "tools", "here-string-only.sh"),
    "#!/bin/sh\n",
  );

  const before = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  await writeFile(
    path.join(root, "tools", "entry.sh"),
    [
      "#!/bin/sh",
      'read -r value <<< "./here-string-only.sh"',
      "mask=$((1 << 2))",
      "((mask <<= 1))",
      "source ./lib.sh",
      '. "./lib.sh"',
      "bash ./worker.sh",
      "./worker.sh",
      "bash $DYNAMIC_HELPER",
      "bash /opt/vendor/external.sh",
      "cat <<'EOF'",
      "./heredoc-only.sh",
      "EOF",
      "",
    ].join("\n"),
  );

  const after = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.deepEqual(
    after.dependencies.map((dependency) => ({
      analyzer: dependency.analyzer,
      relation: dependency.relation,
      target: dependency.normalizedTarget,
      ordinal: dependency.occurrenceOrdinal,
    })),
    [
      {
        analyzer: "shell",
        relation: "static-source",
        target: "tools/lib.sh",
        ordinal: 1,
      },
      {
        analyzer: "shell",
        relation: "static-source",
        target: "tools/lib.sh",
        ordinal: 2,
      },
      {
        analyzer: "shell",
        relation: "static-execution",
        target: "tools/worker.sh",
        ordinal: 1,
      },
      {
        analyzer: "shell",
        relation: "static-execution",
        target: "tools/worker.sh",
        ordinal: 2,
      },
    ],
  );
  assert.deepEqual(
    canonicalExecutableDependencyGraphEdges(after.dependencies),
    [
      { sourcePath: "tools/entry.sh", normalizedTarget: "tools/lib.sh" },
      { sourcePath: "tools/entry.sh", normalizedTarget: "tools/worker.sh" },
    ],
  );
  assert.equal(
    surface(after, "tools/lib.sh").dependencyEvidence
      .staticInvocationReachability,
    "transitive",
  );
  assert.equal(
    surface(after, "tools/worker.sh").dependencyEvidence
      .minimumInvocationDependencyDepth,
    1,
  );
  assert.equal(
    surface(after, "tools/heredoc-only.sh").dependencyEvidence
      .staticInvocationReachability,
    "unreached",
  );
  assert.equal(
    surface(after, "tools/here-string-only.sh").dependencyEvidence
      .staticInvocationReachability,
    "unreached",
  );

  const diff = buildExecutableSurfaceDiff(before, after);
  assert.equal(diff.addedDependencies.length, 4);
  assert.ok(
    diff.changedSurfaces.some(
      (change) =>
        change.path === "tools/entry.sh" &&
        change.reasons.includes("dependency-graph"),
    ),
  );
});

test("PowerShell and batch Skill chains propagate through inventory, contracts, diff, and CI evidence", async (t) => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "renma-windows-dependency-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "skills", "powershell"), { recursive: true });
  await mkdir(path.join(root, "skills", "batch"), { recursive: true });
  await mkdir(path.join(root, "tools", "powershell"), { recursive: true });
  await mkdir(path.join(root, "tools", "batch"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "powershell", "SKILL.md"),
    [
      "---",
      "name: powershell",
      "description: Check PowerShell dependencies. Use when Windows automation topology needs review.",
      "---",
      "# PowerShell",
      "```powershell",
      "pwsh -FILE tools/powershell/Entry.PS1",
      "```",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "skills", "batch", "SKILL.md"),
    [
      "---",
      "name: batch",
      "description: Check batch dependencies. Use when Windows command topology needs review.",
      "---",
      "# Batch",
      "```bat",
      "CMD /C tools\\batch\\Entry.CMD",
      "```",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "powershell", "Entry.PS1"),
    "# no dependencies yet\n",
  );
  await writeFile(
    path.join(root, "tools", "powershell", "Worker.PS1"),
    "# worker\n",
  );
  await writeFile(
    path.join(root, "tools", "batch", "Entry.CMD"),
    "REM no dependencies yet\n",
  );
  await writeFile(
    path.join(root, "tools", "batch", "Worker.BAT"),
    "@echo off\n",
  );

  const before = await collectRepositorySnapshot(root);
  await writeFile(
    path.join(root, "tools", "powershell", "Entry.PS1"),
    ['& "$psscriptroot\\Worker.PS1"', "& $dynamic", ""].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "batch", "Entry.CMD"),
    ['CALL "%~DP0Worker.BAT"', "call %DYNAMIC%", ""].join("\n"),
  );

  const after = await collectRepositorySnapshot(root);
  const inventory = after.executableSurfaceInventory;
  assert.deepEqual(
    inventory.invocations.map(({ launcher, normalizedTarget }) => ({
      launcher,
      normalizedTarget,
    })),
    [
      { launcher: "cmd", normalizedTarget: "tools/batch/Entry.CMD" },
      {
        launcher: "pwsh",
        normalizedTarget: "tools/powershell/Entry.PS1",
      },
    ],
  );
  assert.deepEqual(
    canonicalExecutableDependencyGraphEdges(inventory.dependencies),
    [
      {
        sourcePath: "tools/batch/Entry.CMD",
        normalizedTarget: "tools/batch/Worker.BAT",
      },
      {
        sourcePath: "tools/powershell/Entry.PS1",
        normalizedTarget: "tools/powershell/Worker.PS1",
      },
    ],
  );
  assert.deepEqual(inventory.summary.dependencyAnalyzers, [
    { analyzer: "batch", count: 1 },
    { analyzer: "powershell", count: 1 },
  ]);
  assert.equal(
    surface(inventory, "tools/powershell/Entry.PS1").dependencyEvidence
      .staticInvocationReachability,
    "direct",
  );
  assert.equal(
    surface(inventory, "tools/powershell/Worker.PS1").dependencyEvidence
      .minimumInvocationDependencyDepth,
    1,
  );
  assert.deepEqual(
    surface(inventory, "tools/powershell/Worker.PS1").interpreterHints,
    ["powershell"],
  );
  assert.equal(
    surface(inventory, "tools/batch/Worker.BAT").dependencyEvidence
      .staticInvocationReachability,
    "transitive",
  );
  assert.deepEqual(
    surface(inventory, "tools/batch/Worker.BAT").interpreterHints,
    ["cmd"],
  );
  assert.equal(
    inventory.dependencies.some(
      (dependency) =>
        dependency.rawSpecifier === "$dynamic" ||
        dependency.rawSpecifier === "%DYNAMIC%",
    ),
    false,
  );

  for (const [entrypoint, analyzer, worker] of [
    ["skills/powershell/SKILL.md", "powershell", "tools/powershell/Worker.PS1"],
    ["skills/batch/SKILL.md", "batch", "tools/batch/Worker.BAT"],
  ] as const) {
    const contract = buildExecutionContract(after, { entrypoint });
    const relationship = contract.executableEvidence.relationships.find(
      (candidate) => candidate.to.sourcePath === worker,
    );
    assert.equal(relationship?.reachability, "transitive");
    assert.equal(relationship?.minimumTargetDepth, 2);
    assert.equal(
      relationship?.evidence.some(
        (evidence) =>
          evidence.type === "dependency" && evidence.analyzer === analyzer,
      ),
      true,
    );
  }

  const diff = buildExecutableSurfaceDiff(
    before.executableSurfaceInventory,
    inventory,
  );
  assert.deepEqual(
    diff.addedDependencies.map(({ analyzer, target }) => ({
      analyzer,
      target,
    })),
    [
      { analyzer: "batch", target: "tools/batch/Worker.BAT" },
      { analyzer: "powershell", target: "tools/powershell/Worker.PS1" },
    ],
  );
  assert.deepEqual(diff.newlyTransitivelyReachableSurfacePaths, [
    "tools/batch/Worker.BAT",
    "tools/powershell/Worker.PS1",
  ]);
  const ci = evaluateExecutableSurfaceCiPolicy(diff, {
    from: "fail",
    to: "fail",
  });
  assert.deepEqual(
    ci.matches
      .filter(
        (match) =>
          match.id ===
          EXECUTABLE_SURFACE_CI_MATCH_IDS.TRANSITIVE_REACHABILITY_ADDED,
      )
      .map((match) => (match.kind === "surface" ? match.path : undefined)),
    ["tools/batch/Worker.BAT", "tools/powershell/Worker.PS1"],
  );
});

test("pure inline type-only imports do not create transitive reachability", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-inline-types-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "skills", "demo"), { recursive: true });
  await mkdir(path.join(root, "tools"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "demo", "SKILL.md"),
    [
      "---",
      "name: demo",
      "description: Check inline type imports. Use when dependency evidence needs review.",
      "---",
      "# Demo",
      "```sh",
      "node tools/check.ts",
      "```",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "check.ts"),
    'import { type Foo, type Bar as Alias } from "./types.ts";\n',
  );
  await writeFile(
    path.join(root, "tools", "types.ts"),
    "export interface Foo {}\nexport interface Bar {}\n",
  );

  const typeOnly = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.equal(typeOnly.dependencies.length, 0);
  assert.equal(
    surface(typeOnly, "tools/types.ts").dependencyEvidence
      .staticInvocationReachability,
    "unreached",
  );

  await writeFile(
    path.join(root, "tools", "check.ts"),
    'import { type Foo, runtimeValue } from "./types.ts";\nvoid runtimeValue;\n',
  );
  const mixed = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.equal(mixed.dependencies.length, 1);
  assert.equal(mixed.dependencies[0]?.rawSpecifier, "./types.ts");
  assert.equal(
    surface(mixed, "tools/types.ts").dependencyEvidence
      .staticInvocationReachability,
    "transitive",
  );
});

test("dependency declarations remain auditable while graph edges are unique", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-unique-edges-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "skills", "demo"), { recursive: true });
  await mkdir(path.join(root, "tools"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "demo", "SKILL.md"),
    [
      "---",
      "name: demo",
      "description: Check unique dependency edges. Use when graph evidence needs review.",
      "---",
      "# Demo",
      "```sh",
      "node tools/source.mjs",
      "```",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "source.mjs"),
    'import "./target.mjs";\n',
  );
  await writeFile(path.join(root, "tools", "target.mjs"), "export {};\n");

  const single = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  await writeFile(
    path.join(root, "tools", "source.mjs"),
    'import "./target.mjs"; import "./target.mjs";\n',
  );
  const duplicate = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const duplicateAgain = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.deepEqual(duplicateAgain, duplicate);
  assert.equal(duplicate.dependencies.length, 2);
  assert.equal(duplicate.summary.totalDependencies, 2);
  assert.deepEqual(
    duplicate.dependencies.map((dependency) => dependency.occurrenceOrdinal),
    [1, 2],
  );
  assert.deepEqual(
    canonicalExecutableDependencyGraphEdges(duplicate.dependencies),
    [
      {
        sourcePath: "tools/source.mjs",
        normalizedTarget: "tools/target.mjs",
      },
    ],
  );
  assert.deepEqual(surface(duplicate, "tools/source.mjs").dependencyEvidence, {
    incomingResolvedDependencyCount: 0,
    outgoingResolvedDependencyCount: 1,
    staticInvocationReachability: "direct",
    minimumInvocationDependencyDepth: 0,
  });
  assert.deepEqual(surface(duplicate, "tools/target.mjs").dependencyEvidence, {
    incomingResolvedDependencyCount: 1,
    outgoingResolvedDependencyCount: 0,
    staticInvocationReachability: "transitive",
    minimumInvocationDependencyDepth: 1,
  });

  const addedDuplicate = buildExecutableSurfaceDiff(single, duplicate);
  assert.equal(addedDuplicate.addedDependencies.length, 1);
  assert.ok(
    addedDuplicate.changedSurfaces.some(
      (change) =>
        change.path === "tools/source.mjs" &&
        change.reasons.includes("content") &&
        !change.reasons.includes("dependency-graph") &&
        !change.reasons.includes("invocation-reachability"),
    ),
  );
  assert.equal(
    addedDuplicate.changedSurfaces.some(
      (change) => change.path === "tools/target.mjs",
    ),
    false,
  );

  await writeFile(
    path.join(root, "tools", "source.mjs"),
    'import "./target.mjs";\nexport * from "./target.mjs";\n',
  );
  const importAndReexport = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.equal(importAndReexport.dependencies.length, 2);
  assert.deepEqual(
    importAndReexport.dependencies.map((dependency) => dependency.relation),
    ["static-import", "static-reexport"],
  );
  assert.equal(
    surface(importAndReexport, "tools/source.mjs").dependencyEvidence
      .outgoingResolvedDependencyCount,
    1,
  );
  assert.equal(
    surface(importAndReexport, "tools/target.mjs").dependencyEvidence
      .incomingResolvedDependencyCount,
    1,
  );

  await writeFile(
    path.join(root, "tools", "source.mjs"),
    'import "./target.mjs";\n',
  );
  const oneRemaining = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const removedDuplicate = buildExecutableSurfaceDiff(duplicate, oneRemaining);
  assert.equal(removedDuplicate.removedDependencies.length, 1);
  assert.equal(
    removedDuplicate.changedSurfaces.some((change) =>
      change.reasons.includes("dependency-graph"),
    ),
    false,
  );
  assert.equal(
    surface(oneRemaining, "tools/target.mjs").dependencyEvidence
      .minimumInvocationDependencyDepth,
    1,
  );

  await writeFile(path.join(root, "tools", "source.mjs"), "export {};\n");
  const noneRemaining = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const removedFinal = buildExecutableSurfaceDiff(oneRemaining, noneRemaining);
  assert.equal(removedFinal.removedDependencies.length, 1);
  assert.ok(
    removedFinal.changedSurfaces.some(
      (change) =>
        change.path === "tools/source.mjs" &&
        change.reasons.includes("dependency-graph"),
    ),
  );
  assert.equal(
    surface(noneRemaining, "tools/target.mjs").dependencyEvidence
      .staticInvocationReachability,
    "unreached",
  );
});

test("repository snapshot projects shared JS/TS and Python dependencies into minimum-depth reachability", async (t) => {
  const root = await integrationFixture();
  t.after(() => rm(root, { recursive: true, force: true }));

  const snapshot = await collectRepositorySnapshot(root);
  const inventory = snapshot.executableSurfaceInventory;
  assert.deepEqual(inventory.summary.dependencyAnalyzers, [
    { analyzer: "js-ts", count: 3 },
    { analyzer: "python", count: 2 },
  ]);
  assert.equal(inventory.summary.resolvedDependencies, 5);
  assert.equal(inventory.summary.directlyInvokedSurfaces, 2);
  assert.equal(inventory.summary.transitivelyReachableSurfaces, 4);

  const check = surface(inventory, "tools/check-node-env.mjs");
  assert.equal(check.dependencyEvidence.staticInvocationReachability, "direct");
  assert.equal(check.dependencyEvidence.minimumInvocationDependencyDepth, 0);
  const helper = surface(inventory, "tools/env-check-helpers.mjs");
  assert.deepEqual(helper.dependencyEvidence, {
    incomingResolvedDependencyCount: 2,
    outgoingResolvedDependencyCount: 1,
    staticInvocationReachability: "transitive",
    minimumInvocationDependencyDepth: 1,
  });
  assert.equal(helper.invocationCount, 0);
  assert.deepEqual(helper.invocationGovernance, {
    invocationsWithEffectivePolicyEvidence: 0,
    invocationsWithoutEffectivePolicyEvidence: 0,
    distinctEffectivePolicyFingerprints: [],
  });
  const worker = surface(inventory, "tools/worker.py");
  assert.equal(worker.dependencyEvidence.minimumInvocationDependencyDepth, 2);
  const unused = surface(inventory, "tools/check-unused-env.mjs");
  assert.equal(
    unused.dependencyEvidence.staticInvocationReachability,
    "unreached",
  );
  const pythonHelper = surface(inventory, "tools/python/helper.py");
  assert.equal(
    pythonHelper.dependencyEvidence.minimumInvocationDependencyDepth,
    1,
  );
  const parser = surface(inventory, "tools/python/shared/parser.py");
  assert.equal(parser.dependencyEvidence.minimumInvocationDependencyDepth, 1);

  assert.equal(inventory.summary.invokedSurfaces, 2);
  assert.equal(inventory.summary.uninvokedSurfaces, 5);
  assert.equal(snapshot.diagnostics.length, 0);
  assert.deepEqual(snapshot.executableSurfaceInventory, inventory);

  const result = await scan(root);
  assert.deepEqual(result.executableSurfaceInventory, inventory);
  const rendered = formatText(result);
  assert.match(
    rendered,
    /Executable surfaces: 7; static reachability 2 direct, 4 transitive; invocations 2\/2 resolved; invocation-context policy evidence 2\/2/,
  );
  assert.doesNotMatch(rendered, /Executable Surface Review/);
  assert.doesNotMatch(rendered, /env-check-helpers\.mjs/);
  const jsonInventory = JSON.parse(
    formatJson(result),
  ).executableSurfaceInventory;
  assert.deepEqual(jsonInventory.dependencies, inventory.dependencies);

  const manifest = await bom(root, {}, { omitGeneratedAt: true });
  assert.deepEqual(manifest.executableSurfaceInventory, inventory);
  const markdown = formatBomMarkdown(manifest);
  assert.match(markdown, /### Executable dependencies/);
  assert.match(markdown, /env-check-helpers\.mjs/);
  assert.match(markdown, /4 transitive/);
});

test("dependency diff identity ignores line movement and reports resolution changes", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-dependency-diff-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "tools"), { recursive: true });
  await writeFile(
    path.join(root, "tools", "check.mjs"),
    'import "./helper.mjs";\n',
  );

  const before = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const review = formatExecutableSurfaceInventoryText(before).join("\n");
  assert.match(review, /Review dependencies:/);
  assert.match(review, /tools\/check\.mjs:L1 js-ts static-import/);
  assert.match(review, /resolution missing/);
  await writeFile(
    path.join(root, "tools", "check.mjs"),
    '// preceding line\n\nimport "./helper.mjs";\n',
  );
  const shifted = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const lineOnly = buildExecutableSurfaceDiff(before, shifted);
  assert.deepEqual(lineOnly.addedDependencies, []);
  assert.deepEqual(lineOnly.removedDependencies, []);
  assert.deepEqual(lineOnly.dependencyResolutionChanges, []);

  await writeFile(path.join(root, "tools", "helper.mjs"), "export {};\n");
  const resolved = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const changed = buildExecutableSurfaceDiff(shifted, resolved);
  assert.equal(changed.dependencyResolutionChanges.length, 1);
  assert.deepEqual(
    changed.dependencyResolutionChanges.map((change) => ({
      from: change.fromResolution,
      to: change.toResolution,
    })),
    [{ from: "missing", to: "resolved" }],
  );
  assert.ok(
    changed.changedSurfaces.some(
      (change) =>
        change.path === "tools/check.mjs" &&
        change.reasons.includes("dependency-graph"),
    ),
  );

  await writeFile(path.join(root, "tools", "other.mjs"), "export {};\n");
  const bothTargets = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  await writeFile(
    path.join(root, "tools", "check.mjs"),
    '// preceding line\n\nimport "./other.mjs";\n',
  );
  const retargeted = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const retargetedDiff = buildExecutableSurfaceDiff(bothTargets, retargeted);
  assert.equal(retargetedDiff.addedDependencies.length, 1);
  assert.equal(retargetedDiff.removedDependencies.length, 1);
  assert.ok(
    retargetedDiff.changedSurfaces.some(
      (change) =>
        change.path === "tools/check.mjs" &&
        change.reasons.includes("dependency-graph"),
    ),
  );
});

test("TypeScript surfaces participate in direct invocation and dependency reachability without TSX expansion", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-typescript-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "skills", "demo"), { recursive: true });
  await mkdir(path.join(root, "tools"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "demo", "SKILL.md"),
    [
      "---",
      "name: demo",
      "description: Run TypeScript evidence. Use when static tooling needs review.",
      "---",
      "# Demo",
      "```sh",
      "node tools/check.ts",
      "```",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "check.ts"),
    'import "./helper.cts";\n',
  );
  await writeFile(path.join(root, "tools", "helper.cts"), "export {};\n");
  await writeFile(path.join(root, "tools", "ignored.tsx"), "export {};\n");

  const inventory = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.equal(
    surface(inventory, "tools/check.ts").dependencyEvidence
      .staticInvocationReachability,
    "direct",
  );
  assert.equal(
    surface(inventory, "tools/helper.cts").dependencyEvidence
      .minimumInvocationDependencyDepth,
    1,
  );
  assert.equal(
    inventory.surfaces.some((candidate) => candidate.path.endsWith(".tsx")),
    false,
  );
});

test("minimum-depth traversal is deterministic across multiple paths and cycles", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-cycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "skills", "demo"), { recursive: true });
  await mkdir(path.join(root, "tools"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "demo", "SKILL.md"),
    [
      "---",
      "name: demo",
      "description: Traverse dependencies. Use when cycle handling needs review.",
      "---",
      "# Demo",
      "```sh",
      "node tools/a.mjs",
      "node tools/d.mjs",
      "```",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "a.mjs"),
    'import "./b.mjs";\nimport "./c.mjs";\n',
  );
  await writeFile(
    path.join(root, "tools", "b.mjs"),
    'import "./d.mjs";\nimport "./e.mjs";\n',
  );
  await writeFile(path.join(root, "tools", "c.mjs"), 'import "./e.mjs";\n');
  await writeFile(path.join(root, "tools", "d.mjs"), 'import "./b.mjs";\n');
  await writeFile(path.join(root, "tools", "e.mjs"), 'import "./b.mjs";\n');
  await writeFile(path.join(root, "tools", "f.mjs"), 'import "./g.mjs";\n');
  await writeFile(path.join(root, "tools", "g.mjs"), "export {};\n");

  const first = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  const second = (await collectRepositorySnapshot(root))
    .executableSurfaceInventory;
  assert.deepEqual(first, second);
  assert.equal(
    surface(first, "tools/a.mjs").dependencyEvidence
      .minimumInvocationDependencyDepth,
    0,
  );
  assert.equal(
    surface(first, "tools/b.mjs").dependencyEvidence
      .minimumInvocationDependencyDepth,
    1,
  );
  assert.equal(
    surface(first, "tools/c.mjs").dependencyEvidence
      .minimumInvocationDependencyDepth,
    1,
  );
  assert.equal(
    surface(first, "tools/d.mjs").dependencyEvidence
      .minimumInvocationDependencyDepth,
    0,
  );
  assert.equal(
    surface(first, "tools/d.mjs").dependencyEvidence
      .staticInvocationReachability,
    "direct",
  );
  assert.equal(
    surface(first, "tools/e.mjs").dependencyEvidence
      .minimumInvocationDependencyDepth,
    2,
  );
  assert.equal(
    surface(first, "tools/g.mjs").dependencyEvidence
      .staticInvocationReachability,
    "unreached",
  );
});

test("bounded lexical false-positive forms remain candidate-free", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.constantFrom(
          '// import "./comment.js";',
          '/* import "./block.js"; */',
          'const value = "import \\"./string.js\\"";',
          'const value = `import "./template.js"`;',
          'const value = `${condition ? `import "./nested.js"` : "none"}`;',
          'import("./dynamic.js");',
          'require("./required.cjs");',
          'import value from "package-name";',
          'import type { Value } from "./types.ts";',
        ),
        { maxLength: 30 },
      ),
      (lines) => {
        assert.deepEqual(
          JS_TS_EXECUTABLE_DEPENDENCY_ANALYZER.collect({
            path: "tools/check.ts",
            content: lines.join("\n"),
          }),
          [],
        );
      },
    ),
    { numRuns: 100 },
  );
});

test("single-candidate repository states preserve the resolution partition", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(
        "excluded",
        "deep",
        "oversize",
        "unsupported",
        "symlink",
        "unreadable",
        "absent",
      ),
      (state) => {
        const [dependency] = resolveExecutableDependencies(
          [pythonCandidate("tools/check.py", ".target", ["tools/target.py"])],
          new Map([["tools/target.py", state]]),
          new Map(),
        );
        assert.equal(
          dependency?.resolution,
          state === "absent" ? "missing" : state,
        );
      },
    ),
  );
});

function pythonCandidate(
  sourcePath: string,
  rawSpecifier: string,
  normalizedTargetCandidates: string[],
  unsafe = false,
  declarationOffset = 0,
) {
  return {
    analyzer: "python" as const,
    sourcePath,
    declarationOffset,
    line: 1,
    snippet: `from ${rawSpecifier} import value`,
    relation: "static-import" as const,
    rawSpecifier,
    normalizedTargetCandidates,
    unsafe,
  };
}

function surface(
  inventory: Awaited<
    ReturnType<typeof collectRepositorySnapshot>
  >["executableSurfaceInventory"],
  surfacePath: string,
) {
  const found = inventory.surfaces.find(
    (candidate) => candidate.path === surfacePath,
  );
  assert.ok(found, surfacePath);
  return found;
}

async function integrationFixture(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-dependency-"));
  await mkdir(path.join(root, "skills", "demo"), { recursive: true });
  await mkdir(path.join(root, "tools", "python", "shared"), {
    recursive: true,
  });
  await writeFile(
    path.join(root, "skills", "demo", "SKILL.md"),
    [
      "---",
      "name: demo",
      "description: Check environments. Use when repository tools need validation.",
      "metadata:",
      '  renma.network-allowed: "false"',
      "---",
      "# Demo",
      "",
      "```sh",
      "node tools/check-node-env.mjs",
      "python tools/python/check.py",
      "```",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "tools", "check-node-env.mjs"),
    'import { run } from "./env-check-helpers.mjs";\nrun();\n',
  );
  await writeFile(
    path.join(root, "tools", "check-unused-env.mjs"),
    'import { run } from "./env-check-helpers.mjs";\nrun();\n',
  );
  await writeFile(
    path.join(root, "tools", "env-check-helpers.mjs"),
    'import worker from "./worker.py";\nexport function run() { return worker; }\n',
  );
  await writeFile(path.join(root, "tools", "worker.py"), "value = 1\n");
  await writeFile(
    path.join(root, "tools", "python", "check.py"),
    "from .helper import run\nfrom .shared.parser import parse\nrun(parse)\n",
  );
  await writeFile(
    path.join(root, "tools", "python", "helper.py"),
    "def run(value):\n    return value\n",
  );
  await writeFile(
    path.join(root, "tools", "python", "shared", "parser.py"),
    "def parse():\n    return True\n",
  );
  return root;
}

function artifact(artifactPath: string, content: string): Artifact {
  return {
    path: artifactPath,
    absolutePath: `/${artifactPath}`,
    kind: artifactPath.includes("/scripts/") ? "script" : "unknown",
    sizeBytes: Buffer.byteLength(content),
    contentClassification: "text",
    markdownParserEligible: artifactPath.endsWith(".md"),
    content,
  };
}

test("candidate collection analyzes only current executable surfaces", () => {
  const artifacts = [
    artifact("tools/check.ts", 'import "./helper.ts";\n'),
    artifact("contexts/not-a-surface.ts", 'import "./helper.ts";\n'),
    artifact("skills/demo/scripts/check.py", "from . import helper\n"),
    artifact("tools/helper.ts", "export {};\n"),
  ];
  const documents = artifacts.map(parseDocument);
  assert.deepEqual(
    collectExecutableDependencyCandidates(artifacts, documents).map(
      (candidate) => candidate.sourcePath,
    ),
    ["skills/demo/scripts/check.py", "tools/check.ts"],
  );
});
