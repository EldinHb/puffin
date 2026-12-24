#!/bin/sh
cd "$(dirname "$0")"; export SPIKE_DIR=$(mktemp -d /tmp/pfs.XXXX); trap 'rm -rf "$SPIKE_DIR"' EXIT
ask() { node -e 'const s=require("net").connect(process.argv[1]+"/engine.sock",()=>s.write("?"));s.on("data",d=>{process.stdout.write(d);s.end()})' "$SPIKE_DIR"; }
up() { until [ -e "$SPIKE_DIR/ready" ]; do sleep 0.1; done; }
npx electron app.mjs 2>/dev/null; up; echo "app has quit, engine answers: $(ask)"; sleep 1; A=$(ask); echo "still working:               $A"
kill -9 "$(echo "$A" | sed 's/.*"pid":\([0-9]*\).*/\1/')"; rm -f "$SPIKE_DIR/ready" "$SPIKE_DIR/engine.sock"; echo 'engine killed with SIGKILL while writing'
ELECTRON_RUN_AS_NODE=1 ../node_modules/.bin/electron engine.mjs "$SPIKE_DIR" 2>/dev/null & up; B=$(ask); echo "new engine, same database:   $B"; kill "$(echo "$B" | sed 's/.*"pid":\([0-9]*\).*/\1/')"
