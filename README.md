# fab-copilot

Run [Fabric](https://github.com/danielmiessler/fabric) patterns on piped text
using the GitHub Copilot SDK.

## Requirements

- Node.js 20.19 or later in the 20.x series, or 22.12 or later.
- Access to GitHub Copilot and a signed-in GitHub Copilot CLI.
- Fabric patterns installed under `~/.config/fabric/patterns/<name>/system.md`.

The SDK includes a platform-specific runtime. If `COPILOT_CLI_PATH` is set, it
must point to a compatible Copilot CLI instead.

## Install

```sh
git clone https://github.com/gokul-t/fab-copilot.git
cd fab-copilot
npm ci
npm link
```

Follow the [Copilot CLI authentication instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) before use.

## Usage

```sh
echo "Text to summarize" | fab-copilot summarize
yt 'https://youtu.be/example' | fab-copilot summarize
fab-copilot --list
fab-copilot --models
fab-copilot --help
```

`yt` is a separate transcript-producing command; it is not included here.
Choose a model with `--model <id>` or set `COPILOT_MODEL`. The default is
`auto`.

The selected pattern and piped text are sent to Copilot for processing. Review
the content and the applicable GitHub Copilot privacy and usage policies before
sending sensitive data. This tool reads the entire input into memory.

## Development

Run `npm test` for the offline CLI tests.

## License

[ISC](LICENSE)
