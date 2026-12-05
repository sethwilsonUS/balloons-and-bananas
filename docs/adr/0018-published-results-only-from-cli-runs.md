# Published results come only from committed scripts run via the Colab CLI

v2 can drive Colab either through `google-colab-cli` (`colab run` provisions a VM, runs a script, downloads outputs, and tears down) or through the hosted Colab MCP, which lets an agent create runtimes and execute code interactively. Anything that feeds a ship gate, the locked test set, or a published transcript must come from a committed sethlang script launched through the CLI and logged (commit, GPU type, duration, compute units). Hosted MCP sessions are allowed for exploration and debugging only, and never touch the locked test days. This keeps every published number rerunnable, keeps exploratory peeking away from ADR 0011's open-once rule, and limits forgotten agent-driven runtimes.

## Considered Options

- CLI only: maximally reproducible, but slows the fiddly work of getting GPU libraries running.
- MCP for everything: most hands-off, hardest to reproduce, and the likeliest way to leave runtimes burning.
