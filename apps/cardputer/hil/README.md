# Hardware-in-the-loop tests

Firmware changes should pass on a real Cardputer over the USB cable before they
are merged. The runner and the scenarios live in
`scripts/hil/`. The guide is [`docs/cardputer/hil.md`](../../../docs/cardputer/hil.md).

```sh
node scripts/hil/run.mjs            # flash the m5stack-cardputer-hil env, run every scenario
node scripts/hil/run.mjs --dry-run  # validate the scenarios, no hardware
node scripts/device-attest.mjs      # optional: post the pass as a local/device-hil commit status
```
