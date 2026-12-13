---
name: review-pagination
description: Use for review of the list pagination change.
metadata:
  renma.id: skill.review-pagination
  renma.version: "1"
  renma.owner: developer-tools
  renma.status: stable
  renma.tags: '["review"]'
  renma.requires-context: '["context.page"]'
  renma.asset-bindings: '[{"alias":"page","target":"context.page","version":"1"}]'
---

# Review Pagination

Compare the public function with the bound decision. Probe the offset immediately below the documented domain. Record the observed result separately from acceptance. If the decision has no negative-offset criterion, ask its owner to choose rejection or normalization and request an example.

Consult the [pagination Context](renma-asset:page).

## Completion criteria

Attach the observed probe, the decision path and the owner question to the review.

## Required inputs

Use the pinned decision, implementation and passing example results.

## Do not use for

Do not use for signing off API changes.

## Verification

Capture the exact probe input and return value so the owner can repeat the observation.
