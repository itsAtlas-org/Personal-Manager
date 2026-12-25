# tidy-notes

[![Build](https://example.org/badge.svg)](https://example.org/build) [![Licence: MIT](https://example.org/mit.svg)](LICENSE)

> Keeps a folder of notes tidy. **Read the caveats** before you point it at anything you love.

## Install

```bash
npm install -g tidy-notes
tidy-notes --version   # 2.4.0 or later
```

## Usage

Run it in a folder:

```console
$ tidy-notes ./notes --dry-run
would rename  "Meeting 3.md" -> "meeting-3.md"
```

| Option       | Default | What it does                         |
| ------------ | :-----: | ------------------------------------ |
| `--dry-run`  |  `off`  | Says what it would do, and does none |
| `--depth <n>`|    3    | How many folders down to look        |
| `--ignore`   |         | A glob, e.g. `*.tmp\|*.bak`          |

### Caveats

* It renames files. It does **not** ask first (see [#12](https://example.org/issues/12)).
* Links between notes are rewritten, but only `[[wiki links]]` and `[text](file.md)`.
* On Windows, `CON` and `NUL` aren't valid names.
  They are left alone.

## Contributing

1. Fork it
2. Create your branch: `git switch -c my-change`
3. Open a pull request

Licensed under the MIT licence. © 2026 Example Authors
