#!/bin/bash
# usage: tools/_run.sh <shot names...>  -> runs the screenshot harness, prints the log
cd /home/user/GAMS-SUCKS
timeout 280 node tools/render-shot.mjs "$@" 2>&1 | grep -v "vite\]"
