# Record function EXECUTE grant changes in work-package fragments

## Why

Independent migration pull requests append to the same security ledger. A file per work package keeps both records when the changes merge.

## What Changes

- Record additions, replacements and drops in the function-grant fragment directory.
- Retain the standing contract table and the historical sections that existing acceptance checks read.
- Validate fragment filenames, headings and table rows in the docs tests.

## Capabilities

### New Capabilities

- `function-grant-records`: the location and shape of migration grant records.

### Modified Capabilities

None.

## Impact

Migration authors, security reviewers and documentation tests use the fragment directory. Database grants and catalog checks keep their existing ownership.
