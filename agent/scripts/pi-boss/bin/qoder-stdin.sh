#!/bin/bash
set -eu
exec /usr/bin/python3 -I /root/.pi/agent/scripts/pi-boss/bin/runner.py qoder "$@"
