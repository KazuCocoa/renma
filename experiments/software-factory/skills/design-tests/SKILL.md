---
name: design-tests
description: Use for test-design of the list pagination change.
metadata:
  renma.id: skill.design-tests
  renma.version: "1"
  renma.owner: developer-tools
  renma.status: stable
  renma.tags: '["test-design"]'
  renma.requires-context: '["context.page"]'
  renma.asset-bindings: '[{"alias":"page","target":"context.page","version":"1"}]'
---

# Design Tests

Consume the examples in the bound decision as test cases. Exercise each one through the public list function. Report case count and failures. Leave unspecified inputs out of the acceptance suite.

Consult the [pagination Context](renma-asset:page).

## Completion criteria

Report the number of decision examples executed and any failing case.

## Required inputs

Use the decision examples and the public list function.

## Do not use for

Do not use for selecting behavior outside the decision.

## Verification

Compare every actual list with its expected list from the same example.
