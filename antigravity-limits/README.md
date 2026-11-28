# Antigravity Limits (Orca Plugin)

Displays Antigravity quota usage (**Gemini Models** and **Claude & GPT Models**, both 5-hour and weekly windows) directly in Orca's footer status bar, alongside a detail sidebar panel.

## How it works
- Polls `agy -p /usage --output-format json` locally (`0` tokens consumed) every 120 seconds (configurable in Settings).
- Updates two compact footer status bar items (`G d: XX%, w: YY%` and `C d: XX%, w: YY%`) showing used quota percentages, with Unicode progress bars & reset countdowns in hover tooltips and automatic color tones (`success` < 65%, `warning` ≥ 65%, `danger` ≥ 85%).
- Clicking either footer item refreshes immediately.

## Install on another machine (e.g. local laptop)
Copy this folder to the target machine (where `agy` is signed in) and run:
```bash
orca plugin install /path/to/antigravity-limits
# Re-run with the printed --approve <fingerprint> flag to approve and enable.
```
